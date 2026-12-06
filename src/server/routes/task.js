const { getProductItemUrl } = require('../../shared/productUrl.cjs');
const express = require('express');
const router = express.Router();
const { isFleamarketProduct, isStoredFleamarketProduct, getStoredProductType, FLEAMARKET_BATCH_UNSUPPORTED_MESSAGE } = require('../../shared/fleamarket.cjs');
const { assertPinUnlocked, assertPurchaseSubmissionAllowed } = require('../services/fleamarketPurchase');
const { auctionEndMs, isAuctionEnded, isAuctionClosedStatus } = require('../../shared/auctionDeadline.cjs');
const { withEndedTaskReason } = require('../services/endedTaskReason');
const db = require('../models');
const authMiddleware = require('../middleware/auth');
const { productService } = require('./proxy');
const { actingUserMiddleware, resolveActingUserId, getClientUser } = require('../services/actingUser');
const { createBatchTaskQueue } = require('../services/batchTaskQueue');
const { getWebsiteRate } = require('../services/websiteRate');
const { getCaptchaChallenge } = require('../services/manualCaptcha');
const { getFailureAnalysis } = require('../services/failureAnalysis');
const { hasWinningOrderSql, auctionEndTimeSql } = require('../services/productAuctionTime');
const { getTaskSubmissionHistory } = require('../services/taskSubmissionHistory');
const {
  normalizeTaxType,
  normalizeProductType,
  taxIncludedToTaxExcluded,
  taxExcludedToTaxIncluded
} = require('../../shared/priceRules.cjs');
const {
  DEFAULT_MULTI_BID_MIN_PRICE,
  YAHOO_LOW_PRICE_INITIAL_BID,
  getMinBidIncrement,
  getRequiredBidMaxPrice,
  resolveBuyoutTaskPrices,
  shouldSplitDirectBidByYahooLowPriceRule
} = require('../../shared/biddingRules.cjs');
const {
  BID_STRATEGY_SCOPE_ALL,
  BID_STRATEGY_SCOPE_DIRECT_ONLY,
  BID_STRATEGY_SCOPE_BLOCKED
} = require('../../shared/domainConstants.cjs');
const { upsertProductSnapshot } = require('../services/productRepository');
const { verifiedPrice } = require('../services/fleamarketPriceCheck');
const { setOrderPaused } = require('../services/orderPause');
router.use(authMiddleware);
router.use(actingUserMiddleware);

router.get('/auction-history/:productId', async (req,res) => {
  const productId = String(req.params.productId);
  if (!/^[a-zA-Z]?\d{8,10}$/.test(productId)) return res.status(400).json({error:'商品ID无效'});
  if (req.query.format === 'chart') {
    const product = await db.getOne(`SELECT p.auction_history_data, ${auctionEndTimeSql} AS end_time,
      ${hasWinningOrderSql} AS ended_by_win FROM products p WHERE p.product_id=?`,[productId]);
    return res.json({data:product?.auction_history_data || '',end_time:product?.end_time || '',ended_by_win:product?.ended_by_win || 0});
  }
  const product = await db.getOne('SELECT auction_history_html FROM products WHERE product_id=?',[productId]);
  res.json({html:product?.auction_history_html || '', expired:product?.auction_history_html === '数据已过期'});
});

/**
 * 从任意 URL 中提取 Yahoo Auction ID
 * 格式: https://auctions.yahoo.co.jp/jp/auction/u1192398549
 * 商品 ID 正则: [a-zA-Z]?\d{8,10}
 */
function extractAuctionId(input) {
  const match = String(input || '').match(/[a-zA-Z]?\d{8,10}/);
  if (!match) throw new Error('无法从 URL 中提取商品 ID');
  return match[0].toLowerCase();
}

function buildSubmitTaskInput(user, body) {
  if (!user?.id) throw new Error('not logged in');
  const { product_url, max_price, bid_mode, buyout_only } = body;
  if (!product_url || !max_price) {
    const error = new Error('product_url, max_price are required');
    error.statusCode = 400;
    throw error;
  }

  const productId = extractAuctionId(product_url);
  const fleamarketProduct = isFleamarketProduct(body);
  return {
    userId: user.id,
    productId,
    standardUrl: fleamarketProduct
      ? `https://paypayfleamarket.yahoo.co.jp/item/${productId}`
      : `https://auctions.yahoo.co.jp/jp/auction/${productId}`,
    maxPrice: parseInt(max_price, 10),
    bidMode: fleamarketProduct || bid_mode === 'buyout' || buyout_only === true || buyout_only === 'true' ? 'buyout' : 'bid'
  };
}

function buildSubmitProductSnapshot({
  input,
  productInfo,
  productTitle,
  productImageUrl,
  currentPrice,
  buyoutPrice,
  bidCount,
  resolvedTaxType,
  resolvedProductType,
  shippingFeeText,
  endTime
}) {
  return {
    product_id: input.productId,
    product_url: input.standardUrl,
    product_title: productTitle || productInfo?.title || null,
    product_image_url: productImageUrl || productInfo?.imageUrl || null,
    current_price: currentPrice || productInfo?.currentPrice || null,
    buyout_price: buyoutPrice || null,
    bid_count: bidCount,
    tax_type: resolvedTaxType,
    product_type: resolvedProductType,
    shipping_fee_text: shippingFeeText,
    end_time: endTime
  };
}

const calculateBidMaxPrice = taxIncludedToTaxExcluded;
const getTaxIncludedPrice = taxExcludedToTaxIncluded;

async function getMultiBidMinPrice(database = db) {
  const row = await database.getOne("SELECT value FROM config WHERE key = 'multi_bid_min_price'");
  const value = Number(row?.value || DEFAULT_MULTI_BID_MIN_PRICE);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_MULTI_BID_MIN_PRICE;
}

function validateMultiBidUserMaxPrice(strategy, userMaxPrice, minPrice = DEFAULT_MULTI_BID_MIN_PRICE) {
  if (strategy !== 'multi_bid') return;
  const minimum = Number(minPrice || DEFAULT_MULTI_BID_MIN_PRICE);
  if (Number(userMaxPrice || 0) < minimum) {
    const error = new Error(`多次出价最高价不能低于${minimum}円`);
    error.statusCode = 400;
    throw error;
  }
}

const getMinMultiBidIncrement = getMinBidIncrement;

function validateSubmitMeetsMinimumBidPrice({ bidMode, bidMaxPrice, currentPrice, bidCount }) {
  if (bidMode === 'buyout') return;
  const required = getRequiredBidMaxPrice(currentPrice, bidCount);
  if (required <= 0) return;
  const submitted = Number(bidMaxPrice || 0);
  if (Number.isFinite(submitted) && submitted >= required) return;
  const increment = Number(bidCount || 0) > 0 ? getMinMultiBidIncrement(currentPrice) : 0;
  const error = new Error(increment > 0
    ? `最高出价不满足Yahoo最低加价规则：当前价${currentPrice}円，最低加价${increment}円，最低需出到${required}円`
    : `最高出价不能低于当前价格：最低需出到${required}円`);
  error.statusCode = 400;
  throw error;
}

function getDefaultMultiBidIncrement(userMaxPrice) {
  return getMinMultiBidIncrement(userMaxPrice);
}

function validateMultiBidIncrement(strategy, userMaxPrice, increment) {
  if (strategy !== 'multi_bid') return null;
  const minIncrement = getMinMultiBidIncrement(userMaxPrice);
  const value = Number(increment || 0);
  if (!Number.isFinite(value) || value < minIncrement) {
    const error = new Error(`多次出价每次加价额度不能低于${minIncrement}円`);
    error.statusCode = 400;
    throw error;
  }
  return Math.floor(value);
}

function isAutomaticStrategy(strategy) {
  return Boolean(strategy && strategy !== 'direct' && strategy !== 'buyout');
}

function normalizeBidStrategyScope(value) {
  if (value === BID_STRATEGY_SCOPE_DIRECT_ONLY) return BID_STRATEGY_SCOPE_DIRECT_ONLY;
  if (value === BID_STRATEGY_SCOPE_BLOCKED) return BID_STRATEGY_SCOPE_BLOCKED;
  return BID_STRATEGY_SCOPE_ALL;
}

function isClientAdminUser(user) {
  return Number(user?.user_level || 1) >= 3;
}

function buildClientManualVerificationAlert(user, challenge) {
  if (!isClientAdminUser(user) || challenge?.type !== 'pin') {
    return { show: false, message: '', type: '' };
  }
  return { show: true, message: '后端有事情要处理！', type: 'pin' };
}

async function getClientSiteConfig(database = db) {
  const rows = await database.getAll(
    "SELECT key, value FROM config WHERE key IN ('client_notice_text', 'client_notice_marquee')"
  );
  const values = Object.fromEntries((rows || []).map(row => [row.key, row.value]));
  return {
    noticeText: String(values.client_notice_text || ''),
    noticeMarquee: Number(values.client_notice_marquee || 0) === 1
  };
}

function assertBidStrategyAllowed(context, strategy) {
  const loginUser = context?.loginUser || null;
  const actingUser = context?.actingUser || context;
  const scope = normalizeBidStrategyScope(actingUser?.bid_strategy_scope);
  if (scope === BID_STRATEGY_SCOPE_BLOCKED) {
    const error = new Error('出价功能被一时限制，请联系管理员。');
    error.statusCode = 403;
    throw error;
  }
  if (isClientAdminUser(loginUser)) return;
  if (scope !== BID_STRATEGY_SCOPE_DIRECT_ONLY) return;
  if ((strategy || 'direct') === 'direct') return;
  const error = new Error('该用户只能使用即时拍策略');
  error.statusCode = 403;
  throw error;
}

function isActiveAutomaticStrategy(task) {
  if (!task || !isAutomaticStrategy(task.strategy)) return false;
  if (task.status === 'pending' || task.status === 'processing') return true;
  return task.status === 'bidding' && task.strategy === 'multi_bid';
}

function canCancelTask(task) {
  if (!task || !isAutomaticStrategy(task.strategy)) return false;
  if (task.status === 'pending') return true;
  return task.status === 'bidding' && task.strategy === 'multi_bid';
}

function assertNoActiveAutomaticStrategy(existingTask) {
  if (!isActiveAutomaticStrategy(existingTask)) return;
  const error = new Error('该商品已有生效策略，请先终止后再提交新任务');
  error.statusCode = 409;
  throw error;
}

function assertProductSubmissionOwner(existingTask, userId) {
  if (!existingTask) return;
  if (Number(existingTask.user_id) === Number(userId)) return;
  const error = new Error('该商品已由其他用户提交，请联系管理员！');
  error.statusCode = 400;
  throw error;
}

async function findTaskByClientRequestId(database, userId, clientRequestId) {
  const value = String(clientRequestId || '').trim();
  if (!value) return null;
  return database.getOne(
    'SELECT id, product_id FROM tasks WHERE user_id = ? AND client_request_id = ? ORDER BY id DESC LIMIT 1',
    [userId, value]
  );
}

function normalizePagination(query = {}, defaultLimit = 10) {
  const limit = Math.min(Math.max(parseInt(query.limit || String(defaultLimit), 10) || defaultLimit, 1), 100);
  const page = Math.max(parseInt(query.page || '1', 10) || 1, 1);
  return { limit, page, offset: (page - 1) * limit };
}

function buildTaskListInput(user, query = {}) {
  if (!user?.id) throw new Error('not logged in');
  return { userId: user.id, ...normalizePagination(query, 10) };
}

function buildWonTaskListInput(user, query = {}) {
  if (!user?.id) throw new Error('not logged in');
  return {
    userId: user.id,
    ...normalizePagination(query, 10),
    search: String(query.search || '').trim().slice(0, 200)
  };
}

function buildWonTaskSearchFilter(search) {
  const normalizedSearch = String(search || '').trim();
  if (!normalizedSearch) return { sql: '', params: [] };
  const escapedSearch = normalizedSearch.replace(/[\\%_]/g, match => `\\${match}`);
  const pattern = `%${escapedSearch}%`;
  return {
    sql: `AND (
      LOWER(COALESCE(won_task.product_id, '')) LIKE LOWER(?) ESCAPE '\\'
      OR LOWER(COALESCE(p.product_title, '')) LIKE LOWER(?) ESCAPE '\\'
    )`,
    params: [pattern, pattern]
  };
}

function normalizeUserRemark(value) {
  return String(value ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim().slice(0, 1000);
}

async function updateUserOrderRemark(database, { orderId, userId, remark, allowEmpty = false }) {
  const normalizedOrderId = Number(orderId);
  const normalizedUserId = Number(userId);
  if (!Number.isInteger(normalizedOrderId) || normalizedOrderId <= 0) {
    const error = new Error('valid order id is required');
    error.statusCode = 400;
    throw error;
  }
  if (!Number.isInteger(normalizedUserId) || normalizedUserId <= 0) {
    const error = new Error('not logged in');
    error.statusCode = 401;
    throw error;
  }
  const normalizedRemark = normalizeUserRemark(remark);
  if (!allowEmpty && !normalizedRemark) {
    const error = new Error('请输入备注内容');
    error.statusCode = 400;
    throw error;
  }
  const storedRemark = normalizedRemark || null;
  const result = await database.query(
    `UPDATE orders
     SET user_remark = ?,
         user_remark_updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND EXISTS (
         SELECT 1
         FROM tasks owner_task
         WHERE owner_task.id = orders.task_id
           AND owner_task.user_id = ?
       )`,
    [storedRemark, normalizedOrderId, normalizedUserId]
  );
  if (!result?.rowCount) {
    const error = new Error('order not found');
    error.statusCode = 404;
    throw error;
  }
  return { order_id: normalizedOrderId, user_remark: storedRemark };
}

function buildActiveBiddingTaskListInput(user, query = {}) {
  if (!user?.id) throw new Error('not logged in');
  return { userId: user.id, ...normalizePagination(query, 10) };
}

function buildWonStatsInput(user, query = {}) {
  if (!user?.id) throw new Error('not logged in');
  const days = Math.min(Math.max(parseInt(query.days || '90', 10) || 90, 1), 90);
  return { userId: user.id, days };
}

function buildWonStatsSummaryQuery(input) {
  return {
    sql: `SELECT
         date(COALESCE(o.won_at, t.updated_at), 'localtime') AS won_date,
         SUM(COALESCE(o.final_price, 0)) AS total_amount,
         COUNT(*) AS item_count
       FROM tasks t
       INNER JOIN orders o ON o.task_id = t.id
       WHERE t.user_id = ?
         AND t.status = 'success'
         AND date(COALESCE(o.won_at, t.updated_at), 'localtime') >= date('now', 'localtime', '-' || (? - 1) || ' days')
       GROUP BY won_date
       ORDER BY won_date ASC`,
    params: [input.userId, input.days]
  };
}

function buildWonStatsTaskDailyQuery(input) {
  return {
    sql: `SELECT date(t.created_at, 'localtime') AS task_date, COUNT(*) AS task_count,
                 COUNT(DISTINCT t.product_id) AS bid_product_count
          FROM tasks t
          WHERE t.user_id = ?
            AND date(t.created_at, 'localtime') >= date('now', 'localtime', '-' || (? - 1) || ' days')
          GROUP BY task_date
          ORDER BY task_date ASC`,
    params: [input.userId, input.days]
  };
}

function buildWonStatsEndedDailyQuery(input) {
  return {
    sql: `WITH ended_products AS (
      SELECT p.product_id, COALESCE(
        (SELECT MIN(COALESCE(o.won_at, wt.updated_at)) FROM tasks wt
         INNER JOIN orders o ON o.task_id=wt.id
         WHERE wt.product_id=p.product_id AND wt.user_id=? AND wt.status='success'),
        CASE WHEN p.end_time GLOB '*Z' OR p.end_time GLOB '*z'
               OR p.end_time GLOB '*+??:??' OR p.end_time GLOB '*-??:??'
             THEN p.end_time ELSE REPLACE(p.end_time,' ','T') || '+09:00' END
      ) AS ended_at
      FROM products p WHERE EXISTS(SELECT 1 FROM tasks t WHERE t.product_id=p.product_id AND t.user_id=?)
    ) SELECT date(ended_at,'localtime') AS ended_date, COUNT(DISTINCT product_id) AS ended_product_count
      FROM ended_products
      WHERE julianday(ended_at)<=julianday('now')
        AND date(ended_at,'localtime')>=date('now','localtime','-' || (? - 1) || ' days')
      GROUP BY ended_date ORDER BY ended_date`,
    params:[input.userId,input.userId,input.days]
  };
}

function buildWonStatsDailyRows(days, summaryRows, taskRows, endedRows = [], now = new Date()) {
  const summaryByDate = new Map(summaryRows.map(row => [row.won_date, row]));
  const tasksByDate = new Map(taskRows.map(row => [row.task_date, row]));
  const endedByDate = new Map(endedRows.map(row => [row.ended_date,row]));
  return buildRecentDateKeys(days, now).map(date => {
    const row = summaryByDate.get(date);
    const taskCount = Number(tasksByDate.get(date)?.task_count || 0);
    const bidProductCount = Number(tasksByDate.get(date)?.bid_product_count || 0);
    const wonCount = Number(row?.item_count || 0);
    const endedProductCount = Number(endedByDate.get(date)?.ended_product_count || 0);
    return {
      date,
      total_amount: Number(row?.total_amount || 0),
      item_count: wonCount,
      task_count: taskCount,
      bid_product_count: bidProductCount,
      ended_product_count: endedProductCount,
      harvest_rate: endedProductCount > 0 ? wonCount / endedProductCount : 0
    };
  });
}

function buildWonStatsExportQuery(input) {
  return {
    sql: `SELECT
         t.product_id,
         p.product_title AS product_title,
         o.final_price,
         p.shipping_fee_text AS shipping_fee_text,
         o.won_at,
         o.won_time_text,
         t.updated_at
       FROM tasks t
       INNER JOIN orders o ON o.task_id = t.id
       LEFT JOIN products p ON p.product_id = t.product_id
       WHERE t.user_id = ?
         AND t.status = 'success'
         AND date(COALESCE(o.won_at, t.updated_at), 'localtime') >= date('now', 'localtime', '-' || (? - 1) || ' days')
       ORDER BY datetime(COALESCE(o.won_at, t.updated_at)) DESC, t.id DESC`,
    params: [input.userId, input.days]
  };
}

function buildWonStatsPerformanceQuery(input) {
  return {
    sql: `WITH submitted AS (
             SELECT COUNT(DISTINCT t.product_id) AS bid_product_count,
                    COUNT(*) AS task_count
             FROM tasks t
             WHERE t.user_id = ?
               AND date(t.created_at, 'localtime') >= date('now', 'localtime', '-' || (? - 1) || ' days')
           ),
           won AS (
             SELECT COUNT(DISTINCT t.product_id) AS won_product_count
             FROM tasks t
             INNER JOIN orders o ON o.task_id = t.id
             WHERE t.user_id = ?
               AND t.status = 'success'
               AND date(COALESCE(o.won_at, t.updated_at), 'localtime') >= date('now', 'localtime', '-' || (? - 1) || ' days')
           ),
           top_won AS (
             SELECT t.product_id,
                    o.final_price,
                    COALESCE(o.won_at, t.updated_at) AS won_at
             FROM tasks t
             INNER JOIN orders o ON o.task_id = t.id
             WHERE t.user_id = ?
               AND t.status = 'success'
               AND date(COALESCE(o.won_at, t.updated_at), 'localtime') >= date('now', 'localtime', '-' || (? - 1) || ' days')
             ORDER BY COALESCE(o.final_price, 0) DESC, datetime(COALESCE(o.won_at, t.updated_at)) DESC, t.id DESC
             LIMIT 1
           )
           SELECT submitted.bid_product_count,
                  submitted.task_count,
                  won.won_product_count,
                  top_won.product_id AS top_product_id,
                  p.product_title AS top_product_title,
                  p.product_url AS top_product_url,
                  p.product_type AS top_product_type,
                  top_won.final_price AS top_final_price,
                  top_won.won_at AS top_won_at,
                  (
                    SELECT COUNT(*) AS submitted_task_count
                    FROM tasks same_product
                    WHERE same_product.user_id = ?
                      AND same_product.product_id = top_won.product_id
                      AND date(same_product.created_at, 'localtime') >= date('now', 'localtime', '-' || (? - 1) || ' days')
                  ) AS top_product_task_count
           FROM submitted
           CROSS JOIN won
           LEFT JOIN top_won ON 1 = 1
           LEFT JOIN products p ON p.product_id = top_won.product_id`,
    params: [input.userId, input.days, input.userId, input.days, input.userId, input.days, input.userId, input.days]
  };
}

function formatLocalDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function buildRecentDateKeys(days, now = new Date()) {
  const keys = [];
  for (let offset = days - 1; offset >= 0; offset--) {
    const date = new Date(now);
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - offset);
    keys.push(formatLocalDate(date));
  }
  return keys;
}

function buildActiveBiddingTaskListQuery(input) {
  const remainingTimeSortSql = `CASE
           WHEN bi.remaining_time_text LIKE '%\u5206' THEN CAST(REPLACE(bi.remaining_time_text, '\u5206', '') AS INTEGER)
           WHEN bi.remaining_time_text LIKE '%\u6642\u9593' THEN CAST(REPLACE(bi.remaining_time_text, '\u6642\u9593', '') AS INTEGER) * 60
           WHEN bi.remaining_time_text LIKE '%\u65e5' THEN CAST(REPLACE(bi.remaining_time_text, '\u65e5', '') AS INTEGER) * 1440
           ELSE 999999999
         END`;
  return {
    sql: `SELECT
         t.id, t.account_id,
         bi.product_id,
         p.product_url AS product_url,
         p.product_title AS product_title,
         p.product_image_url AS product_image_url,
         p.current_price AS current_price,
         p.buyout_price AS buyout_price,
         COALESCE(p.tax_type, 'tax_zero') AS tax_type,
         p.product_type AS product_type,
         p.shipping_fee_text AS shipping_fee_text,
         t.max_price,
         t.user_max_price,
         t.strategy,
         t.bid_mode,
         'bidding' AS status,
         bi.status AS bidding_status,
         bi.remaining_time_text,
         ${remainingTimeSortSql} AS remaining_time_sort_minutes,
         p.end_time AS end_time,
         CASE WHEN bi.status = 'highest' THEN 1 ELSE 0 END AS is_highest_bidder,
         t.last_bid_at,
         bi.synced_at AS updated_at
       FROM bidding_items bi
       INNER JOIN tasks t ON t.id = (
         SELECT t2.id
         FROM tasks t2
         WHERE t2.user_id = ?
           AND t2.product_id = bi.product_id AND t2.account_id = bi.account_id
         ORDER BY datetime(t2.created_at) DESC, t2.id DESC
         LIMIT 1
       )
       LEFT JOIN products p ON p.product_id = bi.product_id
       WHERE t.user_id = ?
         AND bi.status IN ('highest', 'outbid')
       ORDER BY remaining_time_sort_minutes ASC, datetime(bi.synced_at) DESC, bi.product_id DESC
       LIMIT ? OFFSET ?`,
    params: [input.userId, input.userId, input.limit, input.offset || 0]
  };
}

const { withProductSubmissionLock } = require('../services/productSubmissionLock');

function submitError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function fetchBatchProduct(fetchProduct, url, timeoutMs = 75000) {
  let timer;
  try {
    return await Promise.race([
      fetchProduct(url),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(submitError('商品信息获取超时，请稍后重试', 504)), timeoutMs);
      })
    ]);
  } catch (error) {
    if (error.statusCode === 404 || error.statusCode === 504) throw error;
    throw submitError('无法获取商品信息，商品可能不存在或 Yahoo 暂时不可访问，请核对后重试', 502);
  } finally { clearTimeout(timer); }
}

function validateBatchProduct(result, productId, nowMs = Date.now()) {
  const product = result?.data;
  if (!result?.success || result.source === 'cache-fallback' || product?.auctionId !== productId) {
    throw submitError('无法确认最新商品信息，请稍后重试', 502);
  }
  if (isStoredFleamarketProduct(product)) throw submitError(FLEAMARKET_BATCH_UNSUPPORTED_MESSAGE);
  if (isAuctionClosedStatus(product.auctionStatus) || Date.parse(product.endTime) <= nowMs) {
    throw submitError('商品已结束或已取消，不能提交');
  }
  if (product.auctionStatus !== 'open' || !Number.isFinite(Date.parse(product.endTime)) ||
      !product.title || product.title === `商品 ${productId}` ||
      !Number.isFinite(Number(product.currentPrice)) || Number(product.currentPrice) <= 0 ||
      !['tax_zero', 'tax_included'].includes(product.taxType) ||
      !['normal', 'store'].includes(product.productType)) {
    throw submitError('商品信息不完整或无法确认可出价状态，请核对后重试');
  }
  if (product.buyoutOnly) throw submitError('该商品仅支持即决购买，请使用单商品入口');
  return product;
}

async function submitAuctionTask(context, body, {
  database = db,
  fetchProduct = productService.fetchProduct,
  strictBatch = false
} = {}) {
  if (strictBatch && isFleamarketProduct(body)) throw submitError(FLEAMARKET_BATCH_UNSUPPORTED_MESSAGE);
  if (strictBatch) {
    const { normalizeBatchProduct, normalizeBatchPrice } = require('../../shared/batchBid.cjs');
    let parsed, maxPrice;
    try {
      parsed = normalizeBatchProduct(body.product_url);
      maxPrice = normalizeBatchPrice(body.max_price);
    } catch (error) { throw submitError(error.message); }
    const requestId = String(body.client_request_id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(requestId)) throw submitError('缺少有效的提交标识，请重新打开批量添加');
    // Batch callers cannot supply snapshots, change strategy, or enable buyout.
    body = { product_url: parsed.standardUrl, max_price: maxPrice, client_request_id: requestId, strategy: 'direct', bid_mode: 'bid' };
  }
  const productId = buildSubmitTaskInput(context.user, body).productId;
  return withProductSubmissionLock(productId, async () => {
    if (strictBatch && database.raw) {
      const queued = String(body.client_request_id || '').match(/^batch-queue-(\d+)-(\d+)$/);
      if (queued && !database.raw.prepare("SELECT 1 FROM batch_task_submission_items WHERE batch_id=? AND line_number=? AND product_id=? AND status='processing'").get(Number(queued[1]),Number(queued[2]),productId)) {
        throw submitError('商品批量记录已删除或已结束，停止旧提交',409);
      }
    }
    const savedType = database.raw ? getStoredProductType(database.raw.prepare('SELECT product_type FROM products WHERE product_id=?').get(productId)) : '';
    if (savedType) body = {...body, product_type:savedType};
    const { strategy, start_minutes_before, start_seconds_before, end_time, product_title, product_image_url, current_price, buyout_price, bid_count, tax_type, product_type, shipping_fee_text, multi_bid_increment, client_request_id, pending_followup_max_price } = body;
    const input = buildSubmitTaskInput(context.user, body);
    const fleamarketProduct = savedType ? isStoredFleamarketProduct(body) : isFleamarketProduct(input);
    if (savedType) {
      input.standardUrl = getProductItemUrl({product_id:input.productId,product_type:savedType});
      input.bidMode = fleamarketProduct || body.bid_mode === 'buyout' || body.buyout_only === true || body.buyout_only === 'true' ? 'buyout' : 'bid';
    }
    input.userId = context.actingUser.id;
    const batchTaxExcludedMaxPrice = strictBatch ? input.maxPrice : null;
    const clientRequestId = String(client_request_id || '').trim() || null;
    const existingRequest = await findTaskByClientRequestId(database, input.userId, clientRequestId);
    if (existingRequest) {
      if (existingRequest.product_id !== input.productId) throw submitError('提交标识已用于其他商品，请重新提交', 409);
      return { success: true, task_id: existingRequest.id, product_id: existingRequest.product_id, duplicate: true };
    }
    const incomingStrategy = input.bidMode === 'buyout' ? 'direct' : (strategy || 'direct');
    assertBidStrategyAllowed({ loginUser: context.user, actingUser: context.actingUser }, incomingStrategy);
    if (!database.raw) {
      const legacyOwner=await database.getOne('SELECT user_id,status FROM tasks WHERE product_id=? ORDER BY id DESC LIMIT 1',[input.productId]);
      assertProductSubmissionOwner(legacyOwner,input.userId);
    }
    // A product may serve different users through different Yahoo accounts.
    // Reserve the account atomically only after validation/fetching succeeds.
    const activeAutomaticTask = await database.getOne(
      `SELECT id, strategy, status
       FROM tasks
       WHERE product_id = ?
         AND user_id = ?
         AND (
           (strategy != 'direct' AND status IN ('pending', 'processing'))
           OR (strategy = 'multi_bid' AND status = 'bidding')
         )
       ORDER BY id DESC
       LIMIT 1`,
      [input.productId, input.userId]
    );
    assertNoActiveAutomaticStrategy(activeAutomaticTask);

    let productInfo = null;
    let verifiedBuyoutPrice = null;
    const priceCheckId = fleamarketProduct ? body.price_check_id : null;
    if (strictBatch) {
      const pending = await database.getOne(
        "SELECT id FROM tasks WHERE product_id = ? AND user_id = ? AND status IN ('pending', 'processing') LIMIT 1",
        [input.productId, input.userId]
      );
      if (pending) throw submitError('该商品已有排队中或执行中的任务，请等待结果', 409);
      productInfo = validateBatchProduct(await fetchBatchProduct(fetchProduct, input.standardUrl), input.productId);
      // Keep Yahoo's pretax bid exactly equal to the batch input, even for non-round prices.
      input.maxPrice = productInfo.taxType === 'tax_included' && input.maxPrice >= 10
        ? Math.ceil(input.maxPrice * 1.1 - 1e-6)
        : input.maxPrice;
    } else if (fleamarketProduct) {
      if (database.raw) assertPurchaseSubmissionAllowed(database.raw, input.productId);
      if (priceCheckId) verifiedBuyoutPrice = verifiedPrice(database.raw, context.user.id, input.productId, priceCheckId);
      // A previous failure may have occurred after final confirmation.
      // For a resubmission, read the live purchase button instead of using the old snapshot.
      const previousFailure = database.raw?.prepare("SELECT 1 FROM tasks WHERE product_id=? AND status='failed'").get(input.productId);
      const hasProductSnapshot = !previousFailure && product_title && product_image_url && Number(current_price) > 0 &&
        Number(buyout_price) > 0 && tax_type && product_type && shipping_fee_text;
      const result = hasProductSnapshot ? {
        success: true,
        data: {
          auctionId: input.productId, productType: 'fleamarket', taxType: tax_type,
          title: product_title, imageUrl: product_image_url, currentPrice: Number(current_price),
          buyoutPrice: Number(buyout_price), shippingFeeText: shipping_fee_text, endTime: null
        }
      } : await fetchProduct(input.standardUrl, {recordedProductType:savedType || undefined});
      productInfo = result?.data;
      if (!result?.success || result.source === 'cache-fallback' || productInfo?.auctionId !== input.productId ||
          !isStoredFleamarketProduct(productInfo) || !(Number(productInfo?.buyoutPrice) > 0)) {
        throw submitError('无法确认フリマ商品信息，请重新获取后提交');
      }
      if (productInfo.auctionStatus === 'ended') throw submitError('商品已结束，不能提交任务');
      if (!hasProductSnapshot && productInfo.auctionStatus !== 'open') throw submitError('无法确认フリマ商品可购买，请重新获取后提交');
      if ((verifiedBuyoutPrice ?? Number(productInfo.buyoutPrice)) !== input.maxPrice) {
        throw submitError(priceCheckId ? '任务价格与核验价不一致，请重新核验' : '商品即决价格已变化，请重新获取商品信息后提交');
      }
    } else {
      const completeSnapshot = end_time && product_title && product_image_url && Number(current_price) > 0 &&
        tax_type && product_type && shipping_fee_text;
      productInfo = completeSnapshot ? productService.getCachedAuctionProduct(input.productId, savedType || product_type) : null;
      const mustRefresh = isAuctionEnded(end_time) || isAuctionEnded(productInfo?.endTime) ||
        isAuctionClosedStatus(productInfo?.auctionStatus);
      if (!productInfo || mustRefresh) {
        const result = await fetchProduct(input.standardUrl, {recordedProductType:savedType || undefined});
        productInfo = result?.data;
        if (result?.source === 'cache-fallback' && (mustRefresh || isAuctionEnded(productInfo?.endTime) ||
            isAuctionClosedStatus(productInfo?.auctionStatus))) {
          throw submitError('无法确认最新商品状态和截止时间，请稍后重试', 502);
        }
      }
      if (productInfo?.auctionId !== input.productId ||
          !['normal', 'store'].includes(productInfo.productType) ||
          !productInfo.title || productInfo.title === `商品 ${input.productId}` ||
          !(Number(productInfo.currentPrice) > 0 || Number(productInfo.buyoutPrice) > 0)) {
        throw submitError('无法确认商品信息，请重新获取后提交');
      }
      if (isAuctionEnded(productInfo.endTime) || isAuctionClosedStatus(productInfo.auctionStatus)) {
        throw Object.assign(submitError('商品已结束，不能提交任务'), { code: 'AUCTION_ENDED' });
      }
      if (mustRefresh && (productInfo.auctionStatus !== 'open' || !Number.isFinite(auctionEndMs(productInfo.endTime)))) {
        throw submitError('无法确认最新商品状态和截止时间，请稍后重试', 502);
      }
    }
    const endTime = productInfo?.endTime || (fleamarketProduct ? null : end_time || null);
    if (isAuctionEnded(endTime) || isAuctionEnded(productInfo?.endTime)) throw submitError('商品已结束，不能提交任务');
    const resolvedTaxType = normalizeTaxType(fleamarketProduct ? productInfo?.taxType : tax_type || productInfo?.taxType);
    const resolvedProductType = fleamarketProduct ? 'fleamarket' : normalizeProductType(product_type || productInfo?.productType, resolvedTaxType);
    const fetchedBuyoutPrice = Number(productInfo?.buyoutPrice || 0) || 0;
    const submittedBuyoutPrice = Number(buyout_price || 0) || 0;
    const buyoutPrices = resolveBuyoutTaskPrices({
      fetchedBuyoutPrice: verifiedBuyoutPrice ?? fetchedBuyoutPrice,
      submittedBuyoutPrice: verifiedBuyoutPrice ?? submittedBuyoutPrice,
      inputMaxPrice: input.maxPrice,
      taxType: resolvedTaxType
    });
    const userMaxPrice = input.bidMode === 'buyout'
      ? buyoutPrices.userMaxPrice
      : input.maxPrice;
    const bidMaxPrice = strictBatch ? batchTaxExcludedMaxPrice : input.bidMode === 'buyout'
      ? buyoutPrices.bidMaxPrice
      : calculateBidMaxPrice(userMaxPrice, resolvedTaxType);
    const multiBidMinPrice = await getMultiBidMinPrice(database);
    validateMultiBidUserMaxPrice(incomingStrategy, userMaxPrice, multiBidMinPrice);
    const multiBidIncrement = validateMultiBidIncrement(incomingStrategy, userMaxPrice, multi_bid_increment);
    if (input.bidMode === 'buyout' && buyoutPrices.buyoutPrice <= 0) {
      const error = new Error('出价失败：该商品没有即決价格');
      error.statusCode = 400;
      throw error;
    }
    const buyoutPrice = input.bidMode === 'buyout'
      ? buyoutPrices.buyoutPrice
      : (submittedBuyoutPrice || fetchedBuyoutPrice || null);
    const shippingFeeText = (fleamarketProduct ? productInfo?.shippingFeeText : shipping_fee_text || productInfo?.shippingFeeText) || null;
    const bidCountValue = fleamarketProduct ? 0 : Number(bid_count ?? productInfo?.bidCount ?? productInfo?.bid_count ?? 0);
    const bidCount = Number.isFinite(bidCountValue) && bidCountValue >= 0 ? Math.floor(bidCountValue) : 0;
    const followupMaxPriceRaw = Number(pending_followup_max_price || 0);
    let followupMaxPrice = !fleamarketProduct && Number.isFinite(followupMaxPriceRaw) && followupMaxPriceRaw > userMaxPrice
      ? Math.floor(followupMaxPriceRaw)
      : null;

    // 服务端兜底：旧客户端、API 直连等场景下，命中 Yahoo 低价规则时自动拆分。
    let finalUserMaxPrice = userMaxPrice;
    let finalBidMaxPrice = bidMaxPrice;
    const productCurrentPrice = Number(current_price || productInfo?.currentPrice || 0);
    validateSubmitMeetsMinimumBidPrice({
      bidMode: input.bidMode,
      bidMaxPrice,
      currentPrice: productCurrentPrice,
      bidCount
    });
    if (
      !followupMaxPrice &&
      shouldSplitDirectBidByYahooLowPriceRule({
        strategy: incomingStrategy,
        bidMode: input.bidMode,
        currentPrice: productCurrentPrice,
        submitMaxPrice: userMaxPrice,
        taxType: resolvedTaxType
      })
    ) {
      followupMaxPrice = userMaxPrice;
      // 想让 Yahoo 实际收到 9000，对含税商品要把 user_max_price 折成含税值（9000×1.1）。
      finalUserMaxPrice = resolvedTaxType === 'tax_included'
        ? Math.floor(YAHOO_LOW_PRICE_INITIAL_BID * 1.1)
        : YAHOO_LOW_PRICE_INITIAL_BID;
      finalBidMaxPrice = YAHOO_LOW_PRICE_INITIAL_BID;
    }

    await upsertProductSnapshot(database, buildSubmitProductSnapshot({
      input,
      productInfo,
      productTitle: fleamarketProduct ? productInfo?.title : product_title,
      productImageUrl: fleamarketProduct ? productInfo?.imageUrl : product_image_url,
      currentPrice: fleamarketProduct ? productInfo?.currentPrice : current_price,
      buyoutPrice: verifiedBuyoutPrice ? productInfo.buyoutPrice : buyoutPrice,
      bidCount,
      resolvedTaxType,
      resolvedProductType,
      shippingFeeText,
      endTime
    }), { source: 'fetch' });

    const taskInsertSql =
      `INSERT INTO tasks (user_id, product_id, max_price, user_max_price, multi_bid_increment, strategy, bid_mode, start_minutes_before, start_seconds_before, status, client_request_id, pending_followup_max_price)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?) RETURNING id, product_id`;
    const taskInsertParams = [
        input.userId,
        input.productId,
        finalBidMaxPrice,
        finalUserMaxPrice,
        multiBidIncrement,
        incomingStrategy,
        input.bidMode,
        fleamarketProduct ? null : start_minutes_before || null,
        fleamarketProduct ? null : start_seconds_before || null,
        clientRequestId,
        followupMaxPrice
      ];
    const inserted = database.raw
      ? database.raw.transaction(() => {
          if (fleamarketProduct) assertPurchaseSubmissionAllowed(database.raw, input.productId);
          if (priceCheckId) verifiedPrice(database.raw, context.user.id, input.productId, priceCheckId);
          require('../services/agentProductPolicy').assertSubmissionAllowed(database.raw,input.userId,input.productId);
          const task = require('../services/yahooAccounts').createAssignedTask(database, input, taskInsertSql, taskInsertParams);
          if (!fleamarketProduct) require('../services/auctionHistory').resetAfterSubmission(database,input.productId);
          return task;
        }).immediate()
      : await database.getOne(taskInsertSql, taskInsertParams);
    return { success: true, task_id: inserted.id, product_id: inserted.product_id, account_id: inserted.account_id };
  });
}

// POST /api/task/submit - 提交竞拍任务
async function readBatchSubmissionContext(loginUserId, actingUserId, database = db) {
  const user = await getClientUser(loginUserId, database);
  const resolved = await resolveActingUserId(loginUserId, actingUserId, database);
  return { user, actingUser: resolved.actingUser };
}

const batchTaskQueue = createBatchTaskQueue({
  raw: db.raw,
  onItemProcessed: ({ batchId, line, outcome, elapsedMs }) => {
    console.log(`[Batch preparation] batch=${batchId} line=${line} outcome=${outcome} elapsedMs=${elapsedMs}`);
  },
  submitTask: (context, body) => submitAuctionTask(context, body, { strictBatch: true }),
  readContext: readBatchSubmissionContext
});

router.post('/batch-submit', (req, res) => {
  try {
    assertBidStrategyAllowed({ loginUser: req.user, actingUser: req.actingUser }, 'direct');
    res.json(batchTaskQueue.enqueue({ user: req.user, actingUser: req.actingUser }, req.body));
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

router.get('/batch-results', (req, res) => {
  try { res.json({ success: true, data: batchTaskQueue.listResults(req.actingUser.id) }); }
  catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

router.post('/batch-results/:id/dismiss', (req, res) => {
  try { res.json(batchTaskQueue.dismiss(req.actingUser.id, Number(req.params.id))); }
  catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

router.post('/submit', async (req, res) => {
  try {
    res.json(await submitAuctionTask({ user: req.user, actingUser: req.actingUser }, req.body));
  } catch (err) {
    res.status(err.statusCode || 500).json({
      error: err.message,
      ...(err.code === 'AUCTION_ENDED' ? { code: err.code } : {})
    });
  }
});

router.get('/fleamarket-submit-lock', (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    assertPinUnlocked(db.raw);
    res.json({ success: true });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});

// Each batch row has its own outcome; product details stay on the server.
router.post('/batch-submit-item', async (req, res) => {
  try {
    res.json(await submitAuctionTask({ user: req.user, actingUser: req.actingUser }, req.body, { strictBatch: true }));
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// GET /api/task/list - 用户任务列表
router.get('/list', async (req, res) => {
  try {
    const input = buildTaskListInput(req.user, req.query);
    input.userId = req.actingUser.id;
    const totalRow = await db.getOne('SELECT COUNT(*) AS total FROM tasks WHERE user_id = ?', [input.userId]);
    const tasks = await db.getAll(
      `SELECT t.id, t.account_id,
              t.product_id,
              p.product_url AS product_url,
              p.product_title AS product_title,
              p.current_price AS current_price,
              p.buyout_price AS buyout_price,
              p.bid_count AS bid_count,
              COALESCE(p.tax_type, 'tax_zero') AS tax_type,
              p.product_type AS product_type,
              p.shipping_fee_text AS shipping_fee_text,
              t.max_price,
              t.user_max_price,
              t.multi_bid_increment,
              t.strategy,
              t.bid_mode,
              t.status,
              t.error_msg,
              p.end_time AS end_time,
              t.is_highest_bidder,
              t.created_at
       FROM tasks t
       LEFT JOIN products p ON p.product_id = t.product_id
       WHERE t.user_id = ?
       ORDER BY t.created_at DESC
       LIMIT ? OFFSET ?`,
      [input.userId, input.limit, input.offset]
    );
    res.json({ success: true, data: withEndedTaskReason(tasks,db), total: totalRow?.total || 0, page: input.page, limit: input.limit });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/stats', async (req, res) => {
  try {
    const rows = await db.getAll(
      'SELECT status, COUNT(*) AS count FROM tasks WHERE user_id = ? GROUP BY status',
      [req.actingUser.id]
    );
    const stats = {
      total: 0,
      pending: 0,
      processing: 0,
      bidding: 0,
      success: 0,
      failed: 0,
      cancelled: 0
    };
    for (const row of rows) {
      stats[row.status] = row.count;
      stats.total += row.count;
    }
    res.json(stats);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/manual-verification-alert', async (req, res) => {
  try {
    const challenge = await getCaptchaChallenge(db);
    res.json(buildClientManualVerificationAlert(req.user, challenge));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/website-rate', async (req, res) => {
  try {
    const rate = await getWebsiteRate({ userId: req.actingUser?.id });
    res.json({
      success: true,
      rate: rate.rate,
      sourceRate: rate.sourceRate,
      sourceName: rate.sourceName,
      rawRate: rate.rawRate,
      baseAdjustment: rate.baseAdjustment,
      baseRate: rate.baseRate,
      userAdjustment: rate.userAdjustment,
      hasUserOverride: rate.hasUserOverride,
      fetchedAt: rate.fetchedAt,
      expiresAt: rate.expiresAt,
      cacheHit: rate.cacheHit
    });
  } catch (err) {
    res.status(503).json({ error: err.message || 'failed to fetch website rate' });
  }
});

router.get('/site-config', async (req, res) => {
  try {
    res.json(await getClientSiteConfig());
  } catch (e) {
    res.status(500).json({ error: e.message || '获取配置失败' });
  }
});

// The client uses user authentication, never the extension's account credentials.
// Read the existing shared config so displayed bidding rules match the plugin.
router.get('/bid-config', async (req, res) => {
  try {
    const config = await require('./plugin').getMultiBidConfig();
    res.json({
      multiBidStartHours: config.multiBidStartHours,
      multiBidIntervalMinutes: config.multiBidIntervalMinutes,
      multiBidMinPrice: config.multiBidMinPrice
    });
  } catch (e) {
    res.status(500).json({ error: e.message || '获取出价配置失败' });
  }
});

// GET /api/task/won-stats - 近 N 天落札统计和导出明细
router.get('/won-stats', async (req, res) => {
  try {
    const input = buildWonStatsInput(req.user, req.query);
    input.userId = req.actingUser.id;
    const summaryQuery = buildWonStatsSummaryQuery(input);
    const exportQuery = buildWonStatsExportQuery(input);
    const performanceQuery = buildWonStatsPerformanceQuery(input);
    const taskDailyQuery = buildWonStatsTaskDailyQuery(input);
    const endedDailyQuery = buildWonStatsEndedDailyQuery(input);
    const [summaryRows, exportRows, performanceRow, taskRows, endedRows] = await Promise.all([
      db.getAll(summaryQuery.sql, summaryQuery.params),
      db.getAll(exportQuery.sql, exportQuery.params),
      db.getOne(performanceQuery.sql, performanceQuery.params),
      db.getAll(taskDailyQuery.sql, taskDailyQuery.params),
      db.getAll(endedDailyQuery.sql, endedDailyQuery.params)
    ]);

    const daily = buildWonStatsDailyRows(input.days, summaryRows, taskRows, endedRows);

    const bidProductCount = Number(performanceRow?.bid_product_count || 0);
    const wonProductCount = Number(performanceRow?.won_product_count || 0);
    const taskCount = Number(performanceRow?.task_count || 0);
    res.json({
      success: true,
      data: {
        days: input.days,
        daily,
        items: exportRows,
        performance: {
          bidProductCount,
          wonProductCount,
          taskCount,
          winRate: bidProductCount > 0 ? wonProductCount / bidProductCount : 0,
          effectiveBidRate: taskCount > 0 ? wonProductCount / taskCount : 0,
          topProduct: performanceRow?.top_product_id ? {
            productId: performanceRow.top_product_id,
            productType: performanceRow.top_product_type,
            title: performanceRow.top_product_title || performanceRow.top_product_id,
            url: getProductItemUrl({ product_id: performanceRow.top_product_id, product_type: performanceRow.top_product_type }),
            finalPrice: Number(performanceRow.top_final_price || 0),
            wonAt: performanceRow.top_won_at || null,
            taskCount: Number(performanceRow.top_product_task_count || 0)
          } : null
        }
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/task/won - 用户落札商品列表
router.get('/won', async (req, res) => {
  try {
    const input = buildWonTaskListInput(req.user, req.query);
    input.userId = req.actingUser.id;
    const loginUser = await getClientUser(req.user.id);
    const visibilityFilter = Number(loginUser?.user_level) === 3 ? '' : 'AND o.user_deleted_at IS NULL';
    const searchFilter = buildWonTaskSearchFilter(input.search);
    const totalRow = await db.getOne(
      `SELECT COUNT(*) AS total
       FROM tasks won_task
       LEFT JOIN orders o ON o.task_id = won_task.id
       LEFT JOIN products p ON p.product_id = won_task.product_id
       WHERE won_task.user_id = ?
         AND won_task.status = 'success'
         ${visibilityFilter}
         ${searchFilter.sql}`,
      [input.userId, ...searchFilter.params]
    );
    const tasks = await db.getAll(
      `SELECT
         t.id,
         o.id AS order_id, o.account_id,
         won_task.product_id,
         p.product_url AS product_url,
         p.product_title AS product_title,
         p.product_image_url AS product_image_url,
         CASE WHEN LENGTH(COALESCE(p.auction_history_data, '')) > 0 THEN 1 ELSE 0 END AS has_auction_history,
         p.current_price AS current_price,
         p.buyout_price AS buyout_price,
         COALESCE(p.tax_type, 'tax_zero') AS tax_type,
         p.product_type AS product_type,
         p.shipping_fee_text AS shipping_fee_text,
         t.max_price,
         t.user_max_price,
         t.strategy,
         t.bid_mode,
         t.status,
         p.end_time AS end_time,
         t.updated_at,
         o.final_price,
         o.won_at,
         o.won_time_text,
         o.total_amount_cny,
         o.handling_fee,
         o.jpy_to_cny_rate,
         o.order_status,
         o.paused_at,
         o.shipping_company,
         o.shipped_at,
         o.tracking_number,
         o.user_remark,
         o.user_remark_updated_at,
         o.user_deleted_at,
         CASE WHEN m.message_html IS NOT NULL AND TRIM(m.message_html) <> '' THEN m.message_html ELSE NULL END AS seller_message_html,
         m.updated_at AS seller_message_updated_at
       FROM tasks won_task
       LEFT JOIN orders o ON o.task_id = won_task.id
       INNER JOIN tasks t ON t.id = (
         SELECT t2.id
         FROM tasks t2
         WHERE t2.user_id = ?
           AND t2.product_id = won_task.product_id
         ORDER BY datetime(t2.created_at) DESC, t2.id DESC
         LIMIT 1
       )
       LEFT JOIN products p ON p.product_id = won_task.product_id
       LEFT JOIN yahoo_trade_messages m ON m.order_id = o.id
       WHERE won_task.user_id = ?
         AND won_task.status = 'success'
         ${visibilityFilter}
         ${searchFilter.sql}
       ORDER BY datetime(COALESCE(o.won_at, won_task.updated_at)) DESC, won_task.id DESC
       LIMIT ? OFFSET ?`,
      [input.userId, input.userId, ...searchFilter.params, input.limit, input.offset]
    );
    const histories = await getTaskSubmissionHistory(db, input.userId, [...new Set(tasks.map(task => task.product_id))]);
    const data = tasks.map(task => ({ ...task, bid_history: histories.get(task.product_id) || [] }));
    res.set('Cache-Control', 'no-store').json({ success: true, data, total: totalRow?.total || 0, page: input.page, limit: input.limit });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/task/won/:orderId - 隐藏当前所选用户完了或取消的订单
router.delete('/won/:orderId', async (req, res) => {
  const orderId = Number(req.params.orderId);
  if (!Number.isSafeInteger(orderId) || orderId <= 0) {
    return res.status(400).json({ error: '无效的订单编号' });
  }
  try {
    const order = await db.getOne(
      `UPDATE orders
       SET user_deleted_at = COALESCE(user_deleted_at, CURRENT_TIMESTAMP)
       WHERE id = ? AND order_status IN ('completed', 'cancelled')
         AND EXISTS (
           SELECT 1 FROM tasks owner_task
           WHERE owner_task.id = orders.task_id AND owner_task.user_id = ?
         )
       RETURNING id AS order_id`,
      [orderId, req.actingUser.id]
    );
    if (!order) return res.status(404).json({ error: '找不到可删除的订单' });
    res.json({ success: true, ...order });
  } catch (err) {
    res.status(500).json({ error: '订单删除失败' });
  }
});

// POST /api/task/won/:orderId/restore - 用户端管理员恢复订单显示
router.post('/won/:orderId/restore', async (req, res) => {
  const orderId = Number(req.params.orderId);
  if (!Number.isSafeInteger(orderId) || orderId <= 0) {
    return res.status(400).json({ error: '无效的订单编号' });
  }
  try {
    const loginUser = await getClientUser(req.user.id);
    if (Number(loginUser?.user_level) !== 3) {
      return res.status(403).json({ error: '只有管理员可以恢复显示订单' });
    }
    const order = await db.getOne(
      `UPDATE orders
       SET user_deleted_at = NULL
       WHERE id = ? AND EXISTS (
         SELECT 1 FROM tasks owner_task
         WHERE owner_task.id = orders.task_id AND owner_task.user_id = ?
       )
       RETURNING id AS order_id`,
      [orderId, req.actingUser.id]
    );
    if (!order) return res.status(404).json({ error: '找不到该订单' });
    res.json({ success: true, ...order });
  } catch (err) {
    res.status(500).json({ error: '订单恢复显示失败' });
  }
});

// POST /api/task/won/:orderId/resume - 当前用户恢复自己暂停的落札订单
router.post('/won/:orderId/resume', async (req, res) => {
  try {
    res.json({ success: true, ...(await setOrderPaused(db, {
      orderId: req.params.orderId,
      pause: false,
      userId: req.actingUser.id,
      source: 'user_order_resume'
    })) });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || '订单恢复失败' });
  }
});

// PUT /api/task/won/:orderId/remark - 保存当前用户的落札商品备注
router.put('/won/:orderId/remark', async (req, res) => {
  try {
    const result = await updateUserOrderRemark(db, {
      orderId: req.params.orderId,
      userId: req.actingUser.id,
      remark: req.body?.remark
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || '备注保存失败' });
  }
});

// DELETE /api/task/won/:orderId/remark - 删除当前用户的落札商品备注
router.delete('/won/:orderId/remark', async (req, res) => {
  try {
    const result = await updateUserOrderRemark(db, {
      orderId: req.params.orderId,
      userId: req.actingUser.id,
      remark: '',
      allowEmpty: true
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || '备注删除失败' });
  }
});

// GET /api/task/bidding - 用户入札中商品列表
router.get('/bidding', async (req, res) => {
  try {
    const input = buildActiveBiddingTaskListInput(req.user, req.query);
    input.userId = req.actingUser.id;
    const totalRow = await db.getOne(
      `SELECT COUNT(DISTINCT bi.product_id) AS total
       FROM bidding_items bi
       INNER JOIN tasks t ON t.product_id = bi.product_id AND t.account_id = bi.account_id
       WHERE t.user_id = ?
         AND bi.status IN ('highest', 'outbid')`,
      [input.userId]
    );
    const query = buildActiveBiddingTaskListQuery(input);
    const tasks = await db.getAll(query.sql, query.params);
    res.json({ success: true, data: tasks, total: totalRow?.total || 0, page: input.page, limit: input.limit });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Expired submitted products absent from this user's won and active bidding lists.
router.get('/bidding-analysis', async (req, res) => {
  try {
    const input = buildActiveBiddingTaskListInput(req.user, req.query);
    input.userId = req.actingUser.id;
    res.json(await getFailureAnalysis(db, input));
  } catch (error) {
    res.status(500).json({ error: error.message || '失败分析加载失败' });
  }
});

// GET /api/task/:id - 任务详情
router.get('/:id', async (req, res) => {
  try {
    const task = await db.getOne(
      `SELECT t.id, t.account_id,
              t.user_id,
              t.product_id,
              p.product_url AS product_url,
              p.product_title AS product_title,
              p.product_image_url AS product_image_url,
              p.current_price AS current_price,
              p.buyout_price AS buyout_price,
              p.bid_count AS bid_count,
              COALESCE(p.tax_type, 'tax_zero') AS tax_type,
              p.product_type AS product_type,
              p.shipping_fee_text AS shipping_fee_text,
              p.end_time AS end_time,
              t.max_price,
              t.user_max_price,
              t.multi_bid_increment,
              t.strategy,
              t.bid_mode,
              t.start_minutes_before,
              t.start_seconds_before,
              t.status,
              t.is_highest_bidder,
              t.last_bid_at,
              t.error_msg,
              t.created_at,
              t.updated_at,
              t.client_request_id,
              t.pending_followup_max_price,
              t.force_orders_resync,
              t.buyout_auto_paid
       FROM tasks t
       LEFT JOIN products p ON p.product_id = t.product_id
       WHERE t.id = ? AND t.user_id = ?`,
      [req.params.id, req.actingUser.id]
    );
    if (!task) return res.status(404).json({ error: 'task not found' });
    res.json({ success: true, data: withEndedTaskReason([task],db)[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/task/:id/max_price - 修改最高价
router.patch('/:id/max_price', async (req, res) => {
  const { max_price } = req.body;
  try {
    await db.query(
      'UPDATE tasks SET max_price = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?',
      [max_price, req.params.id, req.actingUser.id]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/task/:id/cancel - 终止还未完成的自动策略
router.patch('/:id/cancel', async (req, res) => {
  try {
    const task = await db.getOne(
      'SELECT id, strategy, status FROM tasks WHERE id = ? AND user_id = ?',
      [req.params.id, req.actingUser.id]
    );
    if (!task) return res.status(404).json({ error: 'task not found' });
    if (!canCancelTask(task)) {
      return res.status(400).json({ error: '该任务当前状态不能终止' });
    }
    await db.query(
      `UPDATE tasks
       SET status = 'cancelled',
           error_msg = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?
         AND user_id = ?
         AND (
           (strategy != 'direct' AND status = 'pending')
           OR (strategy = 'multi_bid' AND status = 'bidding')
         )`,
      [req.params.id, req.actingUser.id]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
module.exports.buildSubmitTaskInput = buildSubmitTaskInput;
module.exports.buildSubmitProductSnapshot = buildSubmitProductSnapshot;
module.exports.buildTaskListInput = buildTaskListInput;
module.exports.buildActiveBiddingTaskListInput = buildActiveBiddingTaskListInput;
module.exports.buildActiveBiddingTaskListQuery = buildActiveBiddingTaskListQuery;
module.exports.buildWonTaskListInput = buildWonTaskListInput;
module.exports.buildWonTaskSearchFilter = buildWonTaskSearchFilter;
module.exports.normalizeUserRemark = normalizeUserRemark;
module.exports.updateUserOrderRemark = updateUserOrderRemark;
module.exports.buildWonStatsInput = buildWonStatsInput;
module.exports.buildWonStatsSummaryQuery = buildWonStatsSummaryQuery;
module.exports.buildWonStatsTaskDailyQuery = buildWonStatsTaskDailyQuery;
module.exports.buildWonStatsEndedDailyQuery = buildWonStatsEndedDailyQuery;
module.exports.buildWonStatsDailyRows = buildWonStatsDailyRows;
module.exports.buildWonStatsExportQuery = buildWonStatsExportQuery;
module.exports.buildWonStatsPerformanceQuery = buildWonStatsPerformanceQuery;
module.exports.buildRecentDateKeys = buildRecentDateKeys;
module.exports.normalizePagination = normalizePagination;
module.exports.calculateBidMaxPrice = calculateBidMaxPrice;
module.exports.normalizeProductType = normalizeProductType;
module.exports.getTaxIncludedPrice = getTaxIncludedPrice;
module.exports.resolveBuyoutTaskPrices = resolveBuyoutTaskPrices;
module.exports.getMultiBidMinPrice = getMultiBidMinPrice;
module.exports.validateMultiBidUserMaxPrice = validateMultiBidUserMaxPrice;
module.exports.getMinMultiBidIncrement = getMinMultiBidIncrement;
module.exports.getDefaultMultiBidIncrement = getDefaultMultiBidIncrement;
module.exports.validateMultiBidIncrement = validateMultiBidIncrement;
module.exports.getRequiredBidMaxPrice = getRequiredBidMaxPrice;
module.exports.validateSubmitMeetsMinimumBidPrice = validateSubmitMeetsMinimumBidPrice;
module.exports.assertProductSubmissionOwner = assertProductSubmissionOwner;
module.exports.isAutomaticStrategy = isAutomaticStrategy;
module.exports.isActiveAutomaticStrategy = isActiveAutomaticStrategy;
module.exports.canCancelTask = canCancelTask;
module.exports.assertNoActiveAutomaticStrategy = assertNoActiveAutomaticStrategy;
module.exports.findTaskByClientRequestId = findTaskByClientRequestId;
module.exports.normalizeBidStrategyScope = normalizeBidStrategyScope;
module.exports.assertBidStrategyAllowed = assertBidStrategyAllowed;
module.exports.buildClientManualVerificationAlert = buildClientManualVerificationAlert;
module.exports.getClientSiteConfig = getClientSiteConfig;
module.exports.submitAuctionTask = submitAuctionTask;
module.exports.validateBatchProduct = validateBatchProduct;
module.exports.fetchBatchProduct = fetchBatchProduct;
module.exports.batchTaskQueue = batchTaskQueue;
module.exports.readBatchSubmissionContext = readBatchSubmissionContext;
