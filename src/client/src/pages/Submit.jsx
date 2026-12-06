import productUrls from '../../../shared/productUrl.cjs';
import { allowAgentSubmission } from '../utils/agentProductPolicy';
import { getBatchClientContext, isBatchContextCurrent } from '../utils/batchSubmit';
﻿import { useEffect, useState } from 'react';
import { Input, Button, Toast, List, Picker, Checkbox, Dialog, Radio } from 'antd-mobile';
import { useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { checkFleamarketSubmitLock, getApiErrorMessage, getClientBidConfig, getFleamarketPriceCheck, getProductInfo, getProductSearchResults, getTaskList, getWebsiteRate, requestFleamarketPriceCheck, submitTask } from '../utils/api';
import { formatCnyAmount, getActualBidDisplay, getBidInputYenPrice, getBuyoutPrice, getBuyoutSubmitPrice, getMinimumBidComparableInputPrice, getMinimumBidInputRequirement, getSubmitMaxPrice, getSubmitTaxType, getYenAsCnyAmount, isBuyoutOnlyProduct, isStoreProduct } from '../utils/bidPrice';
import ProductCard from '../components/ProductCard';
import auctionDeadline from '../../../shared/auctionDeadline.cjs';
import fleamarket from '../../../shared/fleamarket.cjs';
import useProductFavorites from '../utils/useProductFavorites';
import ProductSearchPopup from '../components/ProductSearchPopup';
import BatchSubmitPopup from '../components/BatchSubmitPopup';
import TaskList from './TaskList';
import { appendUniqueItems } from '../utils/pagedList';
import { runDeduped } from '../utils/requestDedupe';
import { cardStyle, colors, inputBoxStyle, listStyle, outlineButtonStyle, primaryButtonStyle, sectionTitleStyle } from '../styles';
const { auctionEndMs, isAuctionEnded, isAuctionClosedStatus } = auctionDeadline;
const { isStoredFleamarketProduct: isFleamarketProduct, getStoredProductType } = fleamarket;

function extractAuctionId(input) {
  const match = input.match(/[a-zA-Z]?\d{8,10}/);
  if (!match) return null;
  return match[0].toLowerCase();
}

const STRATEGY_OPTIONS = [
  [
    { label: '即时拍（立即）', value: 'direct' },
    { label: '多次出价', value: 'multi_bid' },
    { label: '结束前 1 分钟', value: '1min' },
    { label: '结束前 2 分钟', value: '2min' },
    { label: '结束前 5 分钟', value: '5min' },
    { label: '结束前 10 分钟', value: '10min' },
  ]
];

const DIRECT_ONLY_STRATEGY_OPTIONS = [
  [
    { label: '即时拍（立即）', value: 'direct' }
  ]
];

function getDisplayPrice(price, taxType) {
  const value = Number(price || 0);
  if (taxType !== 'tax_included' || value < 10) return value;
  return Math.floor(value * 1.1);
}

const YAHOO_LOW_PRICE_THRESHOLD = 1000;
const YAHOO_LOW_PRICE_BID_LIMIT = 10000;
const YAHOO_LOW_PRICE_INITIAL_BID = 9000;
const WEBSITE_RATE_CACHE_KEY = 'websiteBidRateCache';
const WEBSITE_RATE_CACHE_TTL_MS = 3 * 60 * 60 * 1000;

// 把含税值折回税前（Yahoo 内部口径）。普通商品税前=原值。
function toTaxExcludedYen(value, taxType) {
  const v = Number(value || 0);
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (taxType !== 'tax_included' || v < 10) return Math.floor(v);
  return Math.floor((v / 1.1) + 1e-6);
}

/**
 * Yahoo 出价规则：商品税前价不足 1000 时，单次税前出价不能超过 10000。
 * 口径：
 * - submitMaxPrice 是税后值，需折回税前再比较 10000
 * - currentPrice 来自 proxy 抓的 HTML price 字段，本身就是税前，直接比较 1000
 */
function shouldSplitDirectBidByYahooLowPriceRule({ strategy, bidMode, currentPrice, submitMaxPrice, taxType }) {
  if (strategy !== 'direct') return false;
  if (bidMode !== 'bid') return false;
  const submitTaxExcluded = toTaxExcludedYen(submitMaxPrice, taxType);
  if (submitTaxExcluded <= YAHOO_LOW_PRICE_BID_LIMIT) return false;
  const currentTaxExcluded = Number(currentPrice || 0);
  if (!Number.isFinite(currentTaxExcluded) || currentTaxExcluded <= 0) return true;
  return currentTaxExcluded < YAHOO_LOW_PRICE_THRESHOLD;
}

function getMinMultiBidIncrement(maxPrice) {
  const value = Number(maxPrice || 0);
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value < 1000) return 10;
  if (value < 5000) return 100;
  if (value < 10000) return 250;
  if (value < 50000) return 500;
  return 1000;
}

function getDefaultMultiBidIncrement(maxPrice) {
  return getMinMultiBidIncrement(maxPrice);
}

function getWebsiteRateCacheKey() {
  return `${WEBSITE_RATE_CACHE_KEY}:${localStorage.getItem('actingUserId') || 'self'}`;
}

function readWebsiteRateCache(nowMs = Date.now()) {
  try {
    const parsed = JSON.parse(localStorage.getItem(getWebsiteRateCacheKey()) || 'null');
    if (!parsed || Number(parsed.rate || 0) <= 0 || Number(parsed.expiresAtMs || 0) <= nowMs) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function writeWebsiteRateCache(data, nowMs = Date.now()) {
  const rate = Number(data?.rate || 0);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const cached = {
    rate,
    sourceRate: Number(data?.sourceRate || 0) || null,
    baseRate: Number(data?.baseRate || 0) || null,
    userAdjustment: data?.userAdjustment === null ? null : (Number(data?.userAdjustment || 0) || 0),
    fetchedAt: data?.fetchedAt || new Date(nowMs).toISOString(),
    expiresAtMs: nowMs + WEBSITE_RATE_CACHE_TTL_MS
  };
  localStorage.setItem(getWebsiteRateCacheKey(), JSON.stringify(cached));
  return cached;
}

function hasDirectBiddingRecord(tasks, auctionId) {
  const normalizedAuctionId = String(auctionId || '').toLowerCase();
  return tasks.some(task => {
    const taskAuctionId = String(task.product_id || task.product_url?.match(/[a-zA-Z]?\d{8,10}/)?.[0] || '').toLowerCase();
    return taskAuctionId === normalizedAuctionId &&
      task.strategy === 'direct' &&
      task.status === 'bidding';
  });
}

export default function Submit() {
  const favoriteProps = useProductFavorites();
  const [favoritesVisible, setFavoritesVisible] = useState(false);
  const [searchParams] = useSearchParams();
  const [url, setUrl] = useState('');
  const [product, setProduct] = useState(null);
  const productEnded = Boolean(product?.endedAtRead);
  const [maxPrice, setMaxPrice] = useState('');
  const [strategy, setStrategy] = useState('direct');
  const [multiBidIncrement, setMultiBidIncrement] = useState('');
  const [buyoutSelected, setBuyoutSelected] = useState(false);
  const [strategyPickerVisible, setStrategyPickerVisible] = useState(false);
  const [bidStrategyScope, setBidStrategyScope] = useState(localStorage.getItem('actingUserBidStrategyScope') || 'all');
  const [fetching, setFetching] = useState(false);
  const priceCheckRequest = useRef(null);
  const [priceCheckFeedback, setPriceCheckFeedback] = useState(null);
  const currentPriceCheckFeedback = priceCheckFeedback?.product === product ? priceCheckFeedback : null;
  const checkingPrice = currentPriceCheckFeedback?.pending === true;
  useEffect(() => () => {
    const active = priceCheckRequest.current;
    if (active && active.product === product) {
      active.controller.abort();
      priceCheckRequest.current = null;
    }
  }, [product]);
  const [submitting, setSubmitting] = useState(false);
  const [deadlineCheck, setDeadlineCheck] = useState(null);
  const deadlineUnconfirmed = deadlineCheck?.product === product;
  useEffect(() => {
    if (!product || productEnded || fetching || isFleamarketProduct(product)) return;
    const endMs = auctionEndMs(product.endTime);
    if (!Number.isFinite(endMs)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const userContext = getBatchClientContext();
    let timer;

    function scheduleCheck() {
      const delay = endMs - Date.now() + 1;
      timer = setTimeout(delay > 0x7fffffff ? scheduleCheck : refreshDeadline, Math.min(0x7fffffff, Math.max(0, delay)));
    }

    async function refreshDeadline() {
      if (!isBatchContextCurrent(userContext)) return;
      setDeadlineCheck({ product, pending: true });
      try {
        const { data: result } = await getProductInfo(product.auctionId, product.productType, { signal });
        if (signal.aborted || !isBatchContextCurrent(userContext)) return;
        const latest = result?.data;
        if (latest?.auctionId !== product.auctionId || result.source === 'cache-fallback') {
          throw new Error('无法确认商品最新截止时间，请重新获取商品信息');
        }
        const ended = isAuctionClosedStatus(latest.auctionStatus) || isAuctionEnded(latest.endTime);
        if (!ended && (latest.auctionStatus !== 'open' || !Number.isFinite(auctionEndMs(latest.endTime)))) {
          throw new Error('无法确认商品最新截止时间，请重新获取商品信息');
        }
        setProduct(current => current === product ? {
          ...current,
          endTime: latest.endTime || current.endTime,
          endedAtRead: ended,
          currentPrice: latest.currentPrice ?? current.currentPrice,
          buyoutPrice: latest.buyoutPrice ?? current.buyoutPrice,
          bidCount: latest.bidCount ?? current.bidCount
        } : current);
        setDeadlineCheck(current => current?.product === product ? null : current);
      } catch (error) {
        if (signal.aborted || !isBatchContextCurrent(userContext)) return;
        if (error.response?.status === 404) {
          setProduct(current => current === product ? null : current);
        }
        setDeadlineCheck({ product, pending: false });
        Toast.show({ content: getApiErrorMessage(error, '无法确认商品最新截止时间，请重新获取商品信息') });
      }
    }

    scheduleCheck();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [product, productEnded, fetching]);
  const [storeBidPriceMode, setStoreBidPriceMode] = useState('tax_before');
  const [bidCurrency, setBidCurrency] = useState('jpy');
  const [websiteRate, setWebsiteRate] = useState(null);
  const [websiteRateLoading, setWebsiteRateLoading] = useState(false);
  const [websiteRateError, setWebsiteRateError] = useState('');
  const [websiteRateReloadKey, setWebsiteRateReloadKey] = useState(0);
  const [lastFetchedUrl, setLastFetchedUrl] = useState('');
  const [taskListVersion, setTaskListVersion] = useState(0);
  const [batchSubmitVisible, setBatchSubmitVisible] = useState(false);
  const closeBatchSubmit = useCallback(() => setBatchSubmitVisible(false), []);
  const refreshBatchTasks = useCallback(() => setTaskListVersion(version => version + 1), []);
  const [productSearchVisible, setProductSearchVisible] = useState(false);
  const [productSearchKeyword, setProductSearchKeyword] = useState('');
  const [productSearchItems, setProductSearchItems] = useState([]);
  const [productSearchNextPage, setProductSearchNextPage] = useState(2);
  const [productSearchHasMore, setProductSearchHasMore] = useState(false);
  const [productSearchLoadingMore, setProductSearchLoadingMore] = useState(false);
  const [singleProductDetailVisible, setSingleProductDetailVisible] = useState(false);
  const productFetchInFlightRef = useRef(false);
  const productSearchGenerationRef = useRef(0);
  const productSearchLoadKeyRef = useRef('');
  const [multiBidConfig, setMultiBidConfig] = useState({
    startHours: 0.5,
    intervalMinutes: 5,
    minPrice: 5000
  });
  const fleamarketProduct = isFleamarketProduct(product);
  const buyoutOnly = fleamarketProduct || isBuyoutOnlyProduct(product);
  const isLoginClientAdmin = Number(localStorage.getItem('userLevel') || 1) >= 3;
  const isDirectOnlyUser = !isLoginClientAdmin && bidStrategyScope === 'direct_only';
  const isBidBlockedUser = bidStrategyScope === 'bid_blocked';
  const availableStrategyOptions = isDirectOnlyUser ? DIRECT_ONLY_STRATEGY_OPTIONS : STRATEGY_OPTIONS;

  useEffect(() => {
    runDeduped('Submit:getClientBidConfig', getClientBidConfig)
      .then(res => {
        setMultiBidConfig({
          startHours: Number(res.data?.multiBidStartHours || 0.5),
          intervalMinutes: Number(res.data?.multiBidIntervalMinutes || 5),
          minPrice: Number(res.data?.multiBidMinPrice || 5000)
        });
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const cached = readWebsiteRateCache();
    if (cached) {
      setWebsiteRate(cached);
      return;
    }
    setWebsiteRateLoading(true);
    runDeduped(`Submit:getWebsiteRate:${getWebsiteRateCacheKey()}`, getWebsiteRate)
      .then(res => {
        const nextRate = writeWebsiteRateCache(res.data);
        if (nextRate) {
          setWebsiteRate(nextRate);
          setWebsiteRateError('');
        } else {
          setWebsiteRateError('人民币出价暂不可用');
        }
      })
      .catch(() => {
        setWebsiteRateError('人民币出价暂不可用');
      })
      .finally(() => {
        setWebsiteRateLoading(false);
      });
  }, [websiteRateReloadKey]);

  useEffect(() => {
    const prefillUrl = String(searchParams.get('url') || '').trim();
    if (!prefillUrl) return;
    setUrl(prefillUrl);
    handleFetch(prefillUrl, { skipIfFetched: true, productType:searchParams.get('productType') || undefined });
  }, []);

  useEffect(() => {
    function handleActingUserChange(event) {
      setFavoritesVisible(false);
      const nextScope = event?.detail?.bid_strategy_scope || localStorage.getItem('actingUserBidStrategyScope') || 'all';
      setBidStrategyScope(nextScope);
      setUrl('');
      setProduct(null);
      setMaxPrice('');
      setStrategy('direct');
      setMultiBidIncrement('');
      setBuyoutSelected(false);
      setStoreBidPriceMode('tax_before');
      setBidCurrency('jpy');
      setWebsiteRate(null);
      setWebsiteRateError('');
      setWebsiteRateReloadKey(key => key + 1);
      setLastFetchedUrl('');
      productSearchGenerationRef.current += 1;
      setProductSearchVisible(false);
      setProductSearchKeyword('');
      setProductSearchItems([]);
      setProductSearchNextPage(2);
      setProductSearchHasMore(false);
      setProductSearchLoadingMore(false);
      setSingleProductDetailVisible(false);
      productSearchLoadKeyRef.current = '';
      setTaskListVersion(version => version + 1);
    }
    window.addEventListener('acting-user-change', handleActingUserChange);
    return () => window.removeEventListener('acting-user-change', handleActingUserChange);
  }, []);

  useEffect(() => {
    if (isDirectOnlyUser && strategy !== 'direct') {
      setStrategy('direct');
      setMultiBidIncrement('');
    }
  }, [isDirectOnlyUser, strategy]);

  async function handleFetch(targetUrl = url, options = {}) {
    const normalizedInput = String(targetUrl || '').trim();
    if (!normalizedInput || productFetchInFlightRef.current) return;
    if (options.skipIfFetched && normalizedInput === lastFetchedUrl) return;
    setSingleProductDetailVisible(false);
    const inputAuctionId = extractAuctionId(normalizedInput);

    productFetchInFlightRef.current = true;
    setFetching(true);
    try {
      if (!inputAuctionId) {
        const generation = productSearchGenerationRef.current + 1;
        productSearchGenerationRef.current = generation;
        productSearchLoadKeyRef.current = '';
        const searchRes = await getProductSearchResults(normalizedInput, 1);
        if (productSearchGenerationRef.current !== generation) return;
        const searchData = searchRes.data?.data || {};
        const searchItems = Array.isArray(searchData.items) ? searchData.items : [];
        if (!searchItems.length) {
          setProduct(null);
          setProductSearchVisible(false);
          Toast.show({ content: '未找到相关商品' });
          return;
        }
        if (searchItems.length === 1 && !searchData.hasMore) {
          const onlyItem = searchItems[0];
          const productUrl = productUrls.getProductItemUrl(onlyItem);
          if (!productUrl) throw new Error('商品类型缺失，请重新搜索');
          setUrl(productUrl);
          await fetchAndSetProduct(productUrl, onlyItem.auctionId, getStoredProductType(onlyItem));
          return;
        }
        setProduct(null);
        setProductSearchKeyword(normalizedInput);
        setProductSearchItems(searchItems);
        setProductSearchNextPage(Number(searchData.nextPage || 2));
        setProductSearchHasMore(Boolean(searchData.hasMore));
        setProductSearchVisible(true);
        return;
      }

      await fetchAndSetProduct(normalizedInput, inputAuctionId, options.productType);
    } catch (e) {
      setProduct(null);
      if (!inputAuctionId) setProductSearchVisible(false);
      Toast.show({ content: e.response?.data?.error || '服务器网络问题，请稍后重试！' });
    } finally {
      productFetchInFlightRef.current = false;
      setFetching(false);
    }
  }

  async function fetchAndSetProduct(normalizedInput, inputAuctionId, productType) {
    const res = await getProductInfo(normalizedInput, productType);
    const data = res.data?.data;
    const auctionId = data?.auctionId || inputAuctionId;
    if (!auctionId) {
      setProduct(null);
      Toast.show({ content: '服务器网络问题，请稍后重试！' });
      return;
    }
    if (data?.title && data.title !== '商品 ' + auctionId) {
      const nextProduct = {
        auctionId,
        standardUrl: data.standardUrl,
        isFleamarket: Boolean(data.isFleamarket),
        title: data.title || ('商品 ' + auctionId),
        currentPrice: data.currentPrice || 0,
        buyoutPrice: data.buyoutPrice ?? data.buyout_price ?? 0,
        bidCount: Number(data.bidCount ?? data.bid_count ?? 0),
        buyoutOnly: Boolean(data.buyoutOnly || data.buyout_only),
        canNegotiate: data.canNegotiate === true && res.data?.source !== 'cache-fallback',
        taxType: data.taxType || 'tax_zero',
        productType: data.productType || data.product_type || (data.taxType === 'tax_included' ? 'store' : 'normal'),
        shippingFeeText: data.shippingFeeText || data.shipping_fee_text || '',
        imageUrl: data.imageUrl || '',
        endTime: data.endTime || '',
        endedAtRead: isFleamarketProduct(data)
          ? isAuctionEnded(data.endTime) || data.auctionStatus === 'ended'
          : res.data?.source !== 'cache-fallback' &&
            (isAuctionEnded(data.endTime) || isAuctionClosedStatus(data.auctionStatus))
      };
      setProduct(nextProduct);
      favoriteProps.onRefreshFavorite(nextProduct);
      const resolvedUrl = productType ? productUrls.getProductItemUrl(nextProduct) : '';
      if (resolvedUrl) setUrl(resolvedUrl);
      setStoreBidPriceMode('tax_before');
      if (isBuyoutOnlyProduct(nextProduct)) {
        setBuyoutSelected(true);
        const buyoutSubmitPrice = getBuyoutSubmitPrice(nextProduct) || 0;
        setMaxPrice(bidCurrency === 'cny' && websiteRate?.rate
          ? formatCnyAmount(getYenAsCnyAmount(buyoutSubmitPrice, websiteRate.rate))
          : String(buyoutSubmitPrice || ''));
        setStrategy('direct');
      } else {
        setBuyoutSelected(false);
      }
      setLastFetchedUrl(resolvedUrl || normalizedInput);
      Toast.show({ content: '已获取商品信息' });
    } else {
      setProduct(null);
      Toast.show({ content: '服务器网络问题，请稍后重试！' });
    }
  }

  function closeProductSearch() {
    productSearchGenerationRef.current += 1;
    productSearchLoadKeyRef.current = '';
    setProductSearchVisible(false);
    setProductSearchLoadingMore(false);
  }

  async function loadMoreProductSearchResults() {
    if (!productSearchVisible || productSearchLoadKeyRef.current || !productSearchHasMore) return;
    const keyword = productSearchKeyword;
    const page = productSearchNextPage;
    const generation = productSearchGenerationRef.current;
    const loadKey = `${generation}:${page}`;
    productSearchLoadKeyRef.current = loadKey;
    setProductSearchLoadingMore(true);
    try {
      const res = await getProductSearchResults(keyword, page);
      if (productSearchGenerationRef.current !== generation) return;
      const data = res.data?.data || {};
      setProductSearchItems(current => appendUniqueItems(current, data.items || [], 'auctionId'));
      setProductSearchNextPage(Number(data.nextPage || (page + 1)));
      setProductSearchHasMore(Boolean(data.hasMore));
    } catch (e) {
      if (productSearchGenerationRef.current === generation) {
        Toast.show({ content: getApiErrorMessage(e, '更多商品加载失败，请稍后重试') });
      }
    } finally {
      if (productSearchLoadKeyRef.current === loadKey) {
        productSearchLoadKeyRef.current = '';
        setProductSearchLoadingMore(false);
      }
    }
  }

  function handleRebid(productUrl, productType) {
    setUrl(productUrl);
    handleFetch(productUrl, {productType});
  }

  async function loadSearchProductDetail(item) {
    try {
      const res = await getProductInfo(productUrls.getProductItemUrl(item) || item.auctionId, getStoredProductType(item), {resolveStoredType:true});
      const data = res.data?.data;
      if (!data?.auctionId) throw new Error('商品详情数据不完整');
      if (data.auctionId !== String(item.auctionId || '').toLowerCase()) throw new Error('商品详情与所选商品不匹配');
      return data;
    } catch (error) {
      throw new Error(getApiErrorMessage(error, '商品详情加载失败，请稍后重试'));
    }
  }

  async function handleSearchBid(item) {
    try {
      // Old favorites have no type. Resolve details first, without guessing a URL.
      const resolved = getStoredProductType(item) ? item : await loadSearchProductDetail(item);
      const productUrl = productUrls.getProductItemUrl(resolved);
      if (!productUrl) throw new Error('商品类型缺失，请重新获取商品信息后收藏');
      favoriteProps.onRefreshFavorite(resolved);
      setFavoritesVisible(false);
      closeProductSearch();
      handleRebid(productUrl, getStoredProductType(resolved));
    } catch (error) { Toast.show({content:error.message || '商品信息加载失败'}); }
  }

  function handleUrlChange(value) {
    setUrl(value);
    if (String(value || '').trim() !== lastFetchedUrl) {
      setSingleProductDetailVisible(false);
      setProduct(null);
    }
  }

  function handleUrlBlur() {
    handleFetch(url, { skipIfFetched: true, silentInvalid: true });
  }

  function getInputYenPrice(value = maxPrice, currency = bidCurrency) {
    return getBidInputYenPrice(value, currency, websiteRate?.rate || 0);
  }

  function getDisplayedInputValue() {
    if (!(buyoutSelected || buyoutOnly)) return maxPrice;
    const buyoutSubmitPrice = getBuyoutSubmitPrice(product) || 0;
    if (bidCurrency === 'cny' && websiteRate?.rate) {
      return formatCnyAmount(getYenAsCnyAmount(buyoutSubmitPrice, websiteRate.rate));
    }
    return String(buyoutSubmitPrice || '');
  }

  function getActualBidSourceInput() {
    if (!(buyoutSelected || buyoutOnly)) return maxPrice;
    return getDisplayedInputValue();
  }

  function updateMultiBidIncrementForInput(value, currency = bidCurrency, priceMode = storeBidPriceMode) {
    if (strategy !== 'multi_bid') return;
    const inputYenPrice = getBidInputYenPrice(value, currency, websiteRate?.rate || 0);
    const nextEffectiveMaxPrice = getSubmitMaxPrice(inputYenPrice, product, priceMode);
    const nextDefault = getDefaultMultiBidIncrement(nextEffectiveMaxPrice);
    setMultiBidIncrement(String(nextDefault || ''));
  }

  function handleCurrencyChange(nextCurrency) {
    if (nextCurrency === bidCurrency) return;
    if (nextCurrency === 'cny' && !websiteRate?.rate) {
      Toast.show({ content: websiteRateLoading ? '人民币出价准备中' : (websiteRateError || '人民币出价暂不可用') });
      return;
    }

    const currentYen = getInputYenPrice();
    let nextValue = maxPrice;
    if (currentYen > 0) {
      nextValue = nextCurrency === 'cny'
        ? formatCnyAmount(getYenAsCnyAmount(currentYen, websiteRate.rate))
        : String(currentYen);
      setMaxPrice(nextValue);
    }
    setBidCurrency(nextCurrency);
    updateMultiBidIncrementForInput(nextValue, nextCurrency);
  }

  function renderActualBidText() {
    const sourceInput = getActualBidSourceInput();
    const actualPriceMode = (buyoutSelected || buyoutOnly) ? 'tax_after' : storeBidPriceMode;
    const display = getActualBidDisplay(sourceInput, product, actualPriceMode, bidCurrency, websiteRate?.rate || 0);
    if (!display.actualYenPrice) {
      return bidCurrency === 'cny'
        ? '实际出价：0人民币 ≈0日元'
        : '实际出价：0日元';
    }
    if (bidCurrency === 'cny') {
      return `实际出价：${formatCnyAmount(display.actualCnyAmount)}人民币 ≈${display.actualYenPrice.toLocaleString('ja-JP')}日元`;
    }
    return `实际出价：${display.actualYenPrice.toLocaleString('ja-JP')}日元`;
  }

  async function handlePriceCheck() {
    if (priceCheckRequest.current || submitting || fetching || !fleamarketProduct || productEnded) return;
    const auctionId = product.auctionId;
    const userContext = getBatchClientContext();
    const controller = new AbortController();
    const { signal } = controller;
    const active = { product, controller };
    priceCheckRequest.current = active;
    setPriceCheckFeedback({ product, pending: true });
    try {
      const { data: request } = await requestFleamarketPriceCheck(auctionId, signal);
      const deadline = Date.now() + 95_000;
      while (!signal.aborted && isBatchContextCurrent(userContext) && Date.now() < deadline) {
        const { data } = await getFleamarketPriceCheck(auctionId, request.requestId, signal);
        if (signal.aborted || !isBatchContextCurrent(userContext)) return;
        if (data.state === 'verified' && Number.isSafeInteger(data.price) && data.price > 0 && data.expiresAt > Date.now()) {
          setProduct(current => current === product ? {
            ...current, currentPrice: data.price, buyoutPrice: data.price,
            priceCheck: {
              requestId: data.requestId, expiresAt: data.expiresAt,
              publicCurrentPrice: current.priceCheck?.publicCurrentPrice ?? current.currentPrice,
              publicBuyoutPrice: current.priceCheck?.publicBuyoutPrice ?? current.buyoutPrice
            }
          } : current);
          return;
        }
        if (data.state !== 'pending') throw new Error('未能读取 Yahoo 商品现价，请重试');
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
      if (!signal.aborted && isBatchContextCurrent(userContext)) throw new Error('价格核验超时，请重试');
    } catch (error) {
      if (!signal.aborted && isBatchContextCurrent(userContext)) {
        setPriceCheckFeedback({ product, message: getApiErrorMessage(error, error.message || '价格核验失败') });
      }
    } finally {
      if (priceCheckRequest.current === active) priceCheckRequest.current = null;
      setPriceCheckFeedback(current => current?.product === product && current.pending ? null : current);
    }
  }

  async function handleSubmit() {
    if (deadlineUnconfirmed || checkingPrice || priceCheckRequest.current?.product === product) return;
    if (product?.priceCheck && product.priceCheck.expiresAt <= Date.now()) {
      Toast.show({ content: '核验价已失效，请重新获取商品信息后核验' });
      return;
    }
    if (submitting) return;
    if (isBidBlockedUser) {
      Toast.show({ content: '出价功能被一时限制，请联系管理员。' });
      return;
    }
    if (productEnded) {
      Toast.show({ content: '商品已结束，不能提交任务' });
      return;
    }
    const submitTaxType = getSubmitTaxType(product, storeBidPriceMode);
    const buyoutPrice = getBuyoutPrice(product);
    const inputYenPrice = getInputYenPrice();
    const effectiveMaxPrice = (buyoutSelected || buyoutOnly)
      ? getBuyoutSubmitPrice(product)
      : getSubmitMaxPrice(inputYenPrice, product, storeBidPriceMode);
    if ((buyoutSelected || buyoutOnly) && buyoutPrice <= 0) {
      Toast.show({ content: '出价失败：该商品没有即決价格' });
      return;
    }
    if (!effectiveMaxPrice) {
      Toast.show({ content: '请输入最高出价' });
      return;
    }
    // 拍卖次数为 0 可按当前价提交；已有入札时必须满足 Yahoo 最低加价。
    const submitTaxExcludedPrice = toTaxExcludedYen(effectiveMaxPrice, submitTaxType);
    const inputRequirement = getMinimumBidInputRequirement(product, storeBidPriceMode);
    const inputPriceForRequirement = getMinimumBidComparableInputPrice({
      inputYenPrice,
      submitTaxExcludedPrice,
      product,
      storeBidPriceMode
    });
    if (!buyoutSelected && !buyoutOnly && inputPriceForRequirement < inputRequirement.requiredPrice) {
      const reason = inputRequirement.increment > 0
        ? `${inputRequirement.currentLabel}${inputRequirement.currentPrice.toLocaleString('ja-JP')}円+最低加价${inputRequirement.increment.toLocaleString('ja-JP')}円=最低${inputRequirement.requiredPrice.toLocaleString('ja-JP')}円`
        : `${inputRequirement.currentLabel}${inputRequirement.currentPrice.toLocaleString('ja-JP')}円`;
      Toast.show({ content: `最高出价不能低于最低可出价（${reason}）` });
      return;
    }
    const selectedStrategy = (buyoutSelected || buyoutOnly) ? 'direct' : (strategy || 'direct');
    if (isDirectOnlyUser && selectedStrategy !== 'direct') {
      Toast.show({ content: '当前账号只能使用即时拍策略' });
      setStrategy('direct');
      return;
    }
    if (selectedStrategy === 'multi_bid' && effectiveMaxPrice < multiBidConfig.minPrice) {
      Toast.show({ content: `多次出价最高价不能低于${multiBidConfig.minPrice}円` });
      return;
    }
    const minMultiBidIncrement = getMinMultiBidIncrement(effectiveMaxPrice);
    const effectiveMultiBidIncrement = Number(multiBidIncrement || 0);
    if (selectedStrategy === 'multi_bid' && effectiveMultiBidIncrement < minMultiBidIncrement) {
      Toast.show({ content: `每次加价额度不能低于${minMultiBidIncrement}日元` });
      return;
    }
    setSubmitting(true);
    try {
      const submitContext = getBatchClientContext();
      const standardUrl = productUrls.getProductItemUrl(product);
      if (!standardUrl) throw new Error('商品类型缺失，请重新获取商品信息');
      const auctionId = product?.auctionId || extractAuctionId(standardUrl);
      if (fleamarketProduct) await checkFleamarketSubmitLock();
      if (!await allowAgentSubmission([auctionId], submitContext)) return;
      if (selectedStrategy !== 'direct' && auctionId) {
        const taskRes = await getTaskList({ limit: 100 });
        const tasks = taskRes.data?.data || [];
        if (hasDirectBiddingRecord(tasks, auctionId)) {
          const confirmed = await Dialog.confirm({
            title: '已有即时拍出价',
            content: '该商品已有“即时拍”出价，是否继续提交新的策略？',
            confirmText: '继续提交',
            cancelText: '取消'
          });
          if (!confirmed) return;
        }
      }
      // Yahoo 出价规则：商品当前价不足 1000 时，单次出价不能超过 10000。
      // 仅对 direct + bid 模式生效，需要先拆分出 9000 的初始即时拍。
      const bidMode = (buyoutSelected || buyoutOnly) ? 'buyout' : 'bid';
      let submittedMaxPrice = effectiveMaxPrice;
      let pendingFollowupMaxPrice = null;
      if (shouldSplitDirectBidByYahooLowPriceRule({
        strategy: selectedStrategy,
        bidMode,
        currentPrice: product?.currentPrice,
        submitMaxPrice: effectiveMaxPrice,
        taxType: submitTaxType
      })) {
        // 弹窗里显示用户原本输入的最高价和价格类型（税前/税后），避免与"实际出价"混淆。
        const userTypedMaxPrice = Math.floor(Number(inputYenPrice || 0));
        const isStore = isStoreProduct(product);
        const priceTypeLabel = isStore
          ? (storeBidPriceMode === 'tax_before' ? '税前最高价' : '税后最高价')
          : '最高价';
        const confirmed = await Dialog.confirm({
          title: 'Yahoo 出价规则提示',
          content: `商品目前价格不足${YAHOO_LOW_PRICE_THRESHOLD}円，单次出价不能超过${YAHOO_LOW_PRICE_BID_LIMIT}円。本次出价将分两步：\n\n1. 先以 ${YAHOO_LOW_PRICE_INITIAL_BID.toLocaleString('ja-JP')}円 提交即时拍\n2. 当商品价格突破 ${YAHOO_LOW_PRICE_THRESHOLD}円 后，自动以原${priceTypeLabel} ${userTypedMaxPrice.toLocaleString('ja-JP')}円 再次提交即时拍`,
          confirmText: '继续提交',
          cancelText: '取消'
        });
        if (!confirmed) return;
        // 服务端会按 tax_type 再做一次税前换算（max_price = user_max_price / 1.1）。
        // 想让 Yahoo 实际收到 9000，对于含税商品要传 9900 给服务端。
        submittedMaxPrice = isStore
          ? Math.floor(YAHOO_LOW_PRICE_INITIAL_BID * 1.1)
          : YAHOO_LOW_PRICE_INITIAL_BID;
        pendingFollowupMaxPrice = effectiveMaxPrice;
      }
      // Include product data so server can save title/image_url
      if (!isBatchContextCurrent(submitContext)) return;
      await submitTask({
        product_url: standardUrl,
        max_price: submittedMaxPrice,
        strategy: selectedStrategy,
        bid_mode: bidMode,
        buyout_only: buyoutOnly,
        product_title: product?.title || null,
        product_image_url: product?.imageUrl || null,
        current_price: (product?.priceCheck?.publicCurrentPrice ?? product?.currentPrice) || null,
        buyout_price: (product?.priceCheck?.publicBuyoutPrice ?? buyoutPrice) || null,
        ...(product?.priceCheck ? { price_check_id: product.priceCheck.requestId } : {}),
        bid_count: product?.bidCount ?? product?.bid_count ?? 0,
        tax_type: submitTaxType,
        product_type: product?.productType || product?.product_type || (submitTaxType === 'tax_included' ? 'store' : 'normal'),
        shipping_fee_text: product?.shippingFeeText || null,
        multi_bid_increment: selectedStrategy === 'multi_bid' ? effectiveMultiBidIncrement : null,
        end_time: product?.endTime || null,
        pending_followup_max_price: pendingFollowupMaxPrice
      });
      Toast.show({ content: '任务已提交' });
      setUrl('');
      setProduct(null);
      setMaxPrice('');
      setStrategy('direct');
      setMultiBidIncrement('');
      setBuyoutSelected(false);
      setStoreBidPriceMode('tax_before');
      setLastFetchedUrl('');
      setTaskListVersion(version => version + 1);
    } catch (e) {
      if (e.response?.data?.code === 'AUCTION_ENDED') {
        setProduct(current => current === product ? { ...current, endedAtRead: true } : current);
      }
      Toast.show({ content: getApiErrorMessage(e, '提交失败') });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <div style={{ ...cardStyle, padding: 14 }}>
        <div style={{ ...sectionTitleStyle, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
          商品ID / 商品链接 / 商品名称
          {favoriteProps.favorites.length > 0 && (
            <button type="button" aria-label="打开商品收藏" onClick={() => setFavoritesVisible(true)}
              style={{ width: 32, height: 32, padding: 0, border: 0, background: 'transparent', color: colors.accent, fontSize: 26, cursor: 'pointer' }}>+</button>
          )}
          <Button size="small" fill="outline" color="primary" onClick={() => setBatchSubmitVisible(true)}
            style={{ marginLeft: 'auto', flexShrink: 0, whiteSpace: 'nowrap' }}>批量添加</Button>
        </div>
        <div style={{ ...inputBoxStyle, display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Input
              placeholder="粘贴 Yahoo 拍卖商品链接或输入商品名称"
              value={url}
              onChange={handleUrlChange}
              onBlur={handleUrlBlur}
              onEnterPress={() => handleFetch(url)}
              clearable
            />
          </div>
        </div>
        <Button
          onClick={() => handleFetch(url)}
          disabled={fetching}
          loading={fetching}
          color="primary"
          fill="outline"
          block
          style={{ ...outlineButtonStyle, marginTop: 12 }}
        >
          {fetching ? '获取中...' : '获取商品信息'}
        </Button>
      </div>

      <BatchSubmitPopup visible={batchSubmitVisible} onClose={closeBatchSubmit} onSubmitted={refreshBatchTasks} bidBlocked={isBidBlockedUser} />

      <ProductSearchPopup
        {...favoriteProps}
        visible={productSearchVisible}
        keyword={productSearchKeyword}
        items={productSearchItems}
        hasMore={productSearchHasMore}
        loadingMore={productSearchLoadingMore}
        onClose={closeProductSearch}
        onLoadMore={loadMoreProductSearchResults}
        onLoadDetail={loadSearchProductDetail}
        onBid={handleSearchBid}
      />

      <ProductSearchPopup
        {...favoriteProps}
        visible={favoritesVisible}
        favoritesOnly
        keyword="收藏"
        items={favoriteProps.favorites}
        hasMore={false}
        loadingMore={false}
        onClose={() => setFavoritesVisible(false)}
        onBid={handleSearchBid}
      />

      {product && (
        <ProductCard key={product.auctionId} product={product} ended={productEnded}
          onOpenDetail={() => setSingleProductDetailVisible(true)}
          onVerifyPrice={handlePriceCheck} checkingPrice={checkingPrice} priceCheckDisabled={submitting || fetching}
          priceCheckMessage={currentPriceCheckFeedback?.message || (product.priceCheck ? '已核验 Yahoo 现价' : '')} />
      )}

      {product && (
        <ProductSearchPopup
          {...favoriteProps}
          visible={singleProductDetailVisible}
          keyword=""
          items={[]}
          hasMore={false}
          loadingMore={false}
          onClose={() => setSingleProductDetailVisible(false)}
          onLoadMore={() => {}}
          onLoadDetail={loadSearchProductDetail}
          onBid={handleSearchBid}
          detailOnlyItem={product}
        />
      )}

      {product && !productEnded && (
        <>
          <List style={{ ...listStyle, marginTop: 12 }}>
            {getBuyoutPrice(product) > 0 && (
              <List.Item
                prefix="即決"
                extra={
                  <Checkbox
                    checked={buyoutSelected || buyoutOnly}
                    disabled={buyoutOnly}
                    onChange={(checked) => {
                      if (buyoutOnly) return;
                      setBuyoutSelected(checked);
                      if (checked) {
                        const buyoutSubmitPrice = getBuyoutSubmitPrice(product) || 0;
                        setMaxPrice(bidCurrency === 'cny' && websiteRate?.rate
                          ? formatCnyAmount(getYenAsCnyAmount(buyoutSubmitPrice, websiteRate.rate))
                          : String(buyoutSubmitPrice || ''));
                        setStrategy('direct');
                      }
                    }}
                  />
                }
              >
                <span style={{ color: '#999', fontSize: 12 }}>使用即決价格直接落札</span>
                {buyoutOnly && (
                  <span style={{ color: '#d4380d', fontSize: 12, marginLeft: 8 }}>该商品仅支持即決</span>
                )}
              </List.Item>
            )}
            {isStoreProduct(product) && !buyoutSelected && !buyoutOnly && (
              <List.Item prefix="价格类型">
                <Radio.Group
                  value={storeBidPriceMode}
                  onChange={(value) => {
                    setStoreBidPriceMode(value);
                    updateMultiBidIncrementForInput(maxPrice, bidCurrency, value);
                  }}
                  style={{ display: 'flex', justifyContent: 'flex-end', gap: 18 }}
                >
                  <Radio value="tax_before">税前价</Radio>
                  <Radio value="tax_after">税后价</Radio>
                </Radio.Group>
              </List.Item>
            )}
            <List.Item
              prefix="最高出价"
              extra={
                <Input
                  type="number"
                  value={getDisplayedInputValue()}
                  onChange={(value) => {
                    setMaxPrice(value);
                    updateMultiBidIncrementForInput(value);
                  }}
                  placeholder={bidCurrency === 'cny' ? '人民币' : '日元'}
                  disabled={buyoutSelected || buyoutOnly}
                  style={{ width: 100 }}
                />
              }
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                <button
                  type="button"
                  onClick={() => handleCurrencyChange('jpy')}
                  style={{
                    border: 0,
                    background: 'transparent',
                    padding: 0,
                    color: bidCurrency === 'jpy' ? '#8b1a1a' : '#999',
                    fontWeight: 400
                  }}
                >
                  日元
                </button>
                <span style={{ color: '#d9d9d9' }}>|</span>
                <button
                  type="button"
                  disabled={!websiteRate?.rate}
                  onClick={() => handleCurrencyChange('cny')}
                  style={{
                    border: 0,
                    background: 'transparent',
                    padding: 0,
                    color: bidCurrency === 'cny' ? '#8b1a1a' : '#999',
                    fontWeight: 400,
                    opacity: websiteRate?.rate ? 1 : 0.45
                  }}
                >
                  人民币
                </button>
              </span>
            </List.Item>
            <List.Item>
              <div style={{ textAlign: 'right', color: colors.danger, fontSize: 13, fontWeight: 400 }}>
                {renderActualBidText()}
              </div>
            </List.Item>
          </List>

          <List style={{ ...listStyle, marginTop: 12 }}>
            <List.Item
              prefix="出价策略"
              clickable={!buyoutSelected && !buyoutOnly}
              extra={availableStrategyOptions[0].find(item => item.value === strategy)?.label || '即时拍（立即）'}
              onClick={() => {
                if (!buyoutSelected && !buyoutOnly) setStrategyPickerVisible(true);
              }}
              style={(buyoutSelected || buyoutOnly) ? { opacity: 0.45 } : undefined}
            />
          </List>
          <Picker
            columns={availableStrategyOptions}
            visible={strategyPickerVisible}
            value={[strategy]}
            onClose={() => setStrategyPickerVisible(false)}
            onConfirm={val => {
              const nextStrategy = val[0] || 'direct';
              setStrategy(nextStrategy);
              if (nextStrategy === 'multi_bid') {
                const effectiveMaxPriceForIncrement = getSubmitMaxPrice(getInputYenPrice(), product, storeBidPriceMode);
                setMultiBidIncrement(String(getDefaultMultiBidIncrement(effectiveMaxPriceForIncrement) || ''));
              }
            }}
          />
          {strategy === 'multi_bid' && !buyoutSelected && !buyoutOnly && (
            <>
              <List style={{ ...listStyle, marginTop: 12 }}>
                <List.Item
                  prefix="每次加价额度"
                  extra={
                    <Input
                      type="number"
                      value={multiBidIncrement}
                      onChange={setMultiBidIncrement}
                      placeholder="日元"
                      style={{ width: 100 }}
                    />
                  }
                >
                  <span style={{ color: '#999', fontSize: 12 }}>日元</span>
                </List.Item>
              </List>
              <div style={{ ...cardStyle, marginTop: 10, padding: '10px 12px', color: colors.accent, fontSize: 13, lineHeight: 1.5, background: colors.cardSoft }}>
                多次出价标准：最高价不低于{multiBidConfig.minPrice}日元，商品结束前{multiBidConfig.startHours}小时开始，每{multiBidConfig.intervalMinutes}分钟自动加价。
                <br />
                提示：输入金额应&gt;= {getMinMultiBidIncrement(getSubmitMaxPrice(getInputYenPrice(), product, storeBidPriceMode))}日元
              </div>
            </>
          )}

          <div style={{ padding: '14px 0 16px' }}>
            <Button block color="primary" loading={submitting || (deadlineUnconfirmed && deadlineCheck.pending)} disabled={submitting || checkingPrice || deadlineUnconfirmed} onClick={handleSubmit} style={primaryButtonStyle}>
              {submitting ? '提交中...' : '提交任务'}
            </Button>
          </div>
        </>
      )}

      <TaskList key={taskListVersion} limit={10} embedded onRebid={handleRebid} />
    </>
  );
}
