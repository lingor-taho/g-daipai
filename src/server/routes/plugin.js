const { getProductItemUrl } = require('../../shared/productUrl.cjs');
const express = require('express');
const router = express.Router();
const { isStoredFleamarketProduct: isFleamarketProduct, getStoredProductType } = require('../../shared/fleamarket.cjs');
const fleamarketPurchase = require('../services/fleamarketPurchase');
const fleamarketNegotiation = require('../services/fleamarketNegotiation');
const fleamarketPriceCheck = require('../services/fleamarketPriceCheck');
const { normalizeYahooWonTimeText } = require('../services/yahooWonTime');
const { ENDED_REASON } = require('../services/endedTaskReason');
const { execFile } = require('child_process');
const db = require('../models');
const packing = require('../services/packing');
const yahooAccounts = require('../services/yahooAccounts');
const accountScope = require('../services/yahooAccountContext');
const foreground = require('../services/yahooForeground');
const { selectGooglePasskey } = require('../services/manualPasskey');

router.get('/binding/bootstrap', (req, res) => {
  const accounts = yahooAccounts.list(db, Date.now(), true);
  if (accounts.length !== 1) return res.status(409).json({ error: '请在插件设置中绑定对应 Yahoo 账号' });
  const a = accounts[0];
  res.json({ accountId: a.id, token: a.binding_token, name: a.account_name });
});
router.use((req, res, next) => {
  try {
    const value = yahooAccounts.authenticate(db, {
      accountId: req.get('X-Yahoo-Account'), token: req.get('X-Yahoo-Token'), instanceId: req.get('X-Yahoo-Instance')
    });
    accountScope.run(value, () => {
      const match = req.path.match(/^\/task\/(\d+)\//);
      if (match) {
        const task = db.raw.prepare('SELECT t.id,t.account_id,t.status,t.claim_token,t.claim_instance,t.strategy,t.max_price,t.product_id,t.execution_unknown,p.product_type FROM tasks t LEFT JOIN products p ON p.product_id=t.product_id WHERE t.id=? AND t.account_id=?').get(Number(match[1]), value.accountId);
        if (!task || task.status === 'cancelled') return res.status(409).json({ error: '任务不属于当前账号或已终止' });
        if (!(req.path.endsWith('/status') && req.body?.status === 'processing') &&
          (!task.claim_token || task.claim_token !== req.get('X-Yahoo-Claim') || task.claim_instance !== value.instanceId)) {
          return res.status(409).json({ error: '任务领取已失效，停止当前操作' });
        }
        if (!getStoredProductType(task)) return res.status(409).json({error:'商品类型缺失，停止任务执行'});
        req.yahooTask = task;
      }
      const orderId=Number(req.body?.orderId || req.body?.order_id || 0);
      if(orderId && !db.raw.prepare('SELECT 1 FROM orders WHERE id=? AND account_id=?').get(orderId,value.accountId)) return res.status(409).json({error:'订单不属于当前 Yahoo 账号'});
      const workflow=req.path.match(/^\/(transaction-start|scan|payment|confirm-receipt|manual-order-import)\/(jobs|status)$/);
      const sendJson=res.json.bind(res);
      if(workflow) {
        const kind=workflow[1];
        if(workflow[2]==='jobs') {
          // Authentication fences the old instance before the new one can resume
          // the original order workflow. A reload must not require admin approval.
          db.raw.transaction(()=>{
            const abandoned=db.raw.prepare('SELECT object_id FROM yahoo_work_claims WHERE account_id=? AND kind=? AND instance_id<>?').all(value.accountId,kind,value.instanceId);
            if(kind==='manual-order-import') for(const row of abandoned) db.raw.prepare("UPDATE manual_order_import_batches SET status='requested' WHERE id=? AND account_id=? AND status='scanning'").run(row.object_id,value.accountId);
            db.raw.prepare('DELETE FROM yahoo_work_claims WHERE account_id=? AND kind=? AND instance_id<>?').run(value.accountId,kind,value.instanceId);
          })();
        }
        const objectId=kind==='manual-order-import' ? Number(req.body?.batchId) : Number(req.body?.claim_order_id || orderId);
        for(const id of req.body?.orderIds || []) if(!db.raw.prepare('SELECT 1 FROM orders WHERE id=? AND account_id=?').get(Number(id),value.accountId)) return res.status(409).json({error:'同捆包含其他 Yahoo 账号的订单'});
        if(workflow[2]==='status' && !objectId && !req.body?.empty) return res.status(400).json({error:'订单流程缺少领取标识'});
        if(workflow[2]==='status' && objectId) {
          const claim=db.raw.prepare('SELECT * FROM yahoo_work_claims WHERE account_id=? AND kind=? AND object_id=?').get(value.accountId,kind,objectId);
          if(!claim || claim.instance_id!==value.instanceId || claim.token!==req.body?.claim_token) return res.status(409).json({error:'订单流程领取已失效'});
        }
        res.json=(data)=>{
          if(res.statusCode<400 && workflow[2]==='jobs') {
            const jobs=data.jobs || (data.job ? [data.job] : []);
            const claimed=[];
            for(const job of jobs) {
              const id=Number(job.orderId || job.order_id || job.batchId);
              if(!id) continue;
              const token=yahooAccounts.randomUUID();
              const inserted=db.raw.prepare('INSERT OR IGNORE INTO yahoo_work_claims VALUES(?,?,?,?,?,?)').run(value.accountId,kind,id,value.instanceId,token,Date.now());
              if (!inserted.changes) continue;
              const { packingEntries, ...work } = job;
              if (kind === 'confirm-receipt' && packingEntries) {
                try {
                  db.raw.prepare(`INSERT INTO receipt_box_candidates(account_id,kind,object_id,entries)
                    VALUES(?,?,?,?)`).run(value.accountId, kind, id, JSON.stringify(packingEntries));
                } catch (error) {
                  console.warn('[Packing] 暂存箱号失败', id, error.message);
                }
              }
              claimed.push({...work,claimToken:token,account_id:value.accountId});
            }
            data={...data,...(data.jobs ? {jobs:claimed,total:claimed.length} : {job:claimed[0] || null})};
          } else if(res.statusCode<400 && workflow[2]==='status' && objectId) {
            db.raw.prepare('DELETE FROM yahoo_work_claims WHERE account_id=? AND kind=? AND object_id=? AND token=?').run(value.accountId,kind,objectId,req.body.claim_token);
            const affected=new Set((req.body.orderIds || []).map(Number));
            for(const productId of req.body.productIds || []) for(const row of db.raw.prepare('SELECT id FROM orders WHERE account_id=? AND product_id=?').all(value.accountId,productId)) affected.add(row.id);
            for(const id of affected) db.raw.prepare('DELETE FROM yahoo_work_claims WHERE account_id=? AND kind=? AND object_id=? AND instance_id=?').run(value.accountId,kind,id,value.instanceId);
          }
          return sendJson(data);
        };
      }
      next();
    });
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});
const auctionHistory = require('../services/auctionHistory');
// Claims fence an active batch, not the original workflow's retry/continue rules.
router.post('/work/check', (req,res)=>{
  const ctx=accountScope.context();
  const claim=db.raw.prepare('SELECT 1 FROM yahoo_work_claims WHERE account_id=? AND kind=? AND object_id=? AND instance_id=? AND token=?')
    .get(ctx.accountId,req.body?.kind,Number(req.body?.orderId),ctx.instanceId,req.body?.claimToken);
  res.status(claim?200:409).json({success:!!claim});
});
router.post('/work/release', (req, res) => {
  const { kind, jobs } = req.body || {};
  if (!['transaction-start','scan','payment','confirm-receipt'].includes(kind) ||
      !Array.isArray(jobs) || jobs.length > 1000 || jobs.some(j => !Number.isInteger(j.orderId) || !j.claimToken)) {
    return res.status(400).json({error:'invalid work release'});
  }
  const ctx=accountScope.context();
  const released=db.raw.transaction(() => {
    const remove=db.raw.prepare('DELETE FROM yahoo_work_claims WHERE account_id=? AND kind=? AND object_id=? AND instance_id=? AND token=?');
    return jobs.reduce((count,j)=>count+remove.run(ctx.accountId,kind,j.orderId,ctx.instanceId,j.claimToken).changes,0);
  })();
  res.json({success:true,released});
});
router.post('/foreground/acquire',(req,res)=>{try{res.json(foreground.acquire(db.raw));}catch(e){res.status(e.statusCode||500).json({error:e.message});}});
router.post('/foreground/release',(req,res)=>{try{res.json(foreground.release(db.raw,req.body?.token));}catch(e){res.status(e.statusCode||500).json({error:e.message});}});
const { isYahooLoginError } = require('../services/yahooLoginStatus');
const {
  getOrderStatusAuditRows,
  writeOrderStatusAuditLogs
} = require('../services/orderStatusAudit');
const {
  appendRows: appendGoogleSheetRows,
  applyGoogleSheetsConfigFromDb,
  findRowsByProductIdsWithAnyColor,
  isGoogleSheetsConfigured,
  updateRowsByProductId
} = require('../services/googleSheets');
const {
  saveCaptchaChallenge,
  getCaptchaChallenge,
  claimEmailVerification,
  closeCaptchaChallenge
} = require('../services/manualCaptcha');
const {
  ORDER_STATUS_PENDING_PAYMENT,
  ORDER_STATUS_WAITING_SHIPPING,
  ORDER_STATUS_PENDING_BUNDLE,
  ORDER_STATUS_BUNDLE_COMPLETED,
  ORDER_STATUS_PENDING_SETTLEMENT,
  ORDER_STATUS_PENDING_SHIPMENT,
  ORDER_STATUS_PENDING_RECEIPT,
  ORDER_STATUS_CANCELLED,
  ORDER_STATUS_COMPLETED,
  DEFAULT_MULTI_BID_MIN_PRICE,
  YAHOO_LOW_PRICE_THRESHOLD,
  YAHOO_LOW_PRICE_BID_LIMIT,
  YAHOO_LOW_PRICE_INITIAL_BID,
  YAHOO_LOW_PRICE_FOLLOWUP_THRESHOLD
} = require('../../shared/domainConstants.cjs');
const {
  taxExcludedToTaxIncluded
} = require('../../shared/priceRules.cjs');
const {
  shouldSplitDirectBidByYahooLowPriceRule
} = require('../../shared/biddingRules.cjs');
const {
  normalizeShippingFeeText,
  parseShippingFeeToNumber,
  getEffectiveShippingFeeText
} = require('../../shared/shippingRules.cjs');
const {
  calculateSheetPayable,
  applySheetUserFinance
} = require('../../shared/payableRules.cjs');
const { upsertProductSnapshot } = require('../services/productRepository');
const { expirePausedOrders, checkTransactionStartEligibility } = require('../services/orderPause');

const DEFAULT_MULTI_BID_START_HOURS = 0.5;
const DEFAULT_MULTI_BID_INTERVAL_MINUTES = 5;
const DEFAULT_IDLE_SYNC_INTERVAL_MINUTES = 5;
const DEFAULT_BID_CONCURRENCY_LIMIT = 2;
const DEFAULT_TRANSACTION_START_HOUR = 1;
const TRANSACTION_START_DELAY_MINUTES = 1;
const DEFAULT_CONFIRM_RECEIPT_HOUR = 18;
const DEFAULT_CONFIRM_RECEIPT_COLOR = '#ffff00';
const DEFAULT_SCAN_START_HOUR = 1;
const DEFAULT_SCAN_END_HOUR = 20;
const DEFAULT_SCAN_EVERY_IDLE_RUNS = 5;
const DEFAULT_PAYMENT_JOB_LIMIT = 3;
const DEFAULT_PAYMENT_PAGE_STAY_SECONDS = 3;
const SHIPMENT_ALERTS_CONFIG_KEY = 'shipment_alerts';
const GOOGLE_SHEET_ALERTS_CONFIG_KEY = 'google_sheet_alerts';
const GOOGLE_SHEET_STATUS_PENDING_RECEIPT = '待收货';
const BUNDLE_SHEET_COLORS = [
  { red: 0.93, green: 0.97, blue: 1 },
  { red: 1, green: 0.95, blue: 0.88 },
  { red: 0.93, green: 1, blue: 0.92 },
  { red: 1, green: 0.92, blue: 0.95 },
  { red: 0.96, green: 0.94, blue: 1 }
];

function parseTimeMs(value) {
  let input = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(input)) {
    input = input.replace(' ', 'T') + 'Z';
  }
  const time = Date.parse(input);
  return Number.isFinite(time) ? time : null;
}

function normalizeManualPinCode(value) {
  return String(value || '').replace(/\D/g, '').slice(0, 12);
}

function quotePowerShellString(value) {
  return `'${String(value || '').replace(/'/g, "''")}'`;
}

function buildWindowsSendKeysScript(pinCode, options = {}) {
  const pin = normalizeManualPinCode(pinCode);
  const windowTitle = String(options.windowTitle || '').trim().slice(0, 200);
  const preferredTitles = options.strictWindow ? [windowTitle].filter(Boolean) : [
    windowTitle,
    '再認証 - Yahoo! JAPAN',
    'Yahoo! JAPAN',
    'Google 密码管理工具',
    'Google Password Manager',
    'Chrome'
  ].filter(Boolean);
  const nativeInputType = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class GDaipaiNativeInput {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extraInfo);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
}
'@`;
  return [
    "$ErrorActionPreference = 'Stop'",
    nativeInputType,
    '$shell = New-Object -ComObject WScript.Shell',
    `$targetTitle = ${quotePowerShellString(windowTitle)}`,
    `$titleCandidates = @(${preferredTitles.map(quotePowerShellString).join(', ')})`,
    '$chromeWindows = @(Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })',
    '$targetWindow = $null',
    "if ($targetTitle) { $targetWindow = $chromeWindows | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.Contains($targetTitle) } | Select-Object -First 1 }",
    options.strictWindow ? "if (-not $targetWindow) { throw 'Exact Yahoo account window was not found' }" : "if (-not $targetWindow) { $targetWindow = $chromeWindows | Where-Object { $_.MainWindowTitle -match 'Yahoo|再認証|Chrome' } | Sort-Object StartTime -Descending | Select-Object -First 1 }",
    '$matchedTitle = if ($targetWindow) { $targetWindow.MainWindowTitle } else { "" }',
    '$activated = $false',
    'if ($targetWindow) { [GDaipaiNativeInput]::SetForegroundWindow($targetWindow.MainWindowHandle) | Out-Null; $activated = $true }',
    'foreach ($title in $titleCandidates) { if (-not $activated -and $title) { $activated = $shell.AppActivate($title) } }',
    "if (-not $activated) { throw 'Chrome window activation failed before PIN input' }",
    'Start-Sleep -Milliseconds 600',
    '$handle = [GDaipaiNativeInput]::GetForegroundWindow()',
    options.strictWindow ? "$activeTitle = New-Object System.Text.StringBuilder 512; [GDaipaiNativeInput]::GetWindowText($targetWindow.MainWindowHandle, $activeTitle, 512) | Out-Null; if ([GDaipaiNativeInput]::GetForegroundWindow() -ne $targetWindow.MainWindowHandle -or -not $activeTitle.ToString().Contains($targetTitle)) { throw 'Yahoo account tab lost focus during PIN input' };" : '',
    '$rect = New-Object GDaipaiNativeInput+RECT',
    '$clicked = $false',
    'if ([GDaipaiNativeInput]::GetWindowRect($handle, [ref]$rect)) { $width = [Math]::Max(1, $rect.Right - $rect.Left); $x = [int]($rect.Left + ($width / 2) - 160); $y = [int]($rect.Top + 220); [GDaipaiNativeInput]::SetCursorPos($x, $y) | Out-Null; Start-Sleep -Milliseconds 120; [GDaipaiNativeInput]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 80; [GDaipaiNativeInput]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero); $clicked = $true }',
    'Start-Sleep -Milliseconds 250',
    `$pin = ${quotePowerShellString(pin)}`,
    `foreach ($char in $pin.ToCharArray()) { ${options.strictWindow ? "$activeTitle = New-Object System.Text.StringBuilder 512; [GDaipaiNativeInput]::GetWindowText($targetWindow.MainWindowHandle, $activeTitle, 512) | Out-Null; if ([GDaipaiNativeInput]::GetForegroundWindow() -ne $targetWindow.MainWindowHandle -or -not $activeTitle.ToString().Contains($targetTitle)) { throw 'Yahoo account tab lost focus during PIN input' };" : ''} $vk = [byte][int][char]$char; [GDaipaiNativeInput]::keybd_event($vk, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [GDaipaiNativeInput]::keybd_event($vk, 0, 0x0002, [UIntPtr]::Zero); Start-Sleep -Milliseconds 120 }`,
    'Start-Sleep -Milliseconds 700',
    "Write-Output ('typed=' + $pin.Length + '; clicked=' + $clicked + '; activated=' + $activated + '; matchedTitle=' + $matchedTitle + '; foregroundHandle=' + $handle)"
  ].join('\n');
}

function typeManualPinWithSystemKeyboard(pinCode, options = {}) {
  const pin = normalizeManualPinCode(pinCode);
  if (!pin) {
    const error = new Error('valid pin is required');
    error.statusCode = 400;
    return Promise.reject(error);
  }
  const platform = options.platform || process.platform;
  if (platform !== 'win32') {
    const error = new Error('system keyboard PIN input is only supported on Windows');
    error.statusCode = 400;
    return Promise.reject(error);
  }
  const execFileImpl = options.execFileImpl || execFile;
  const script = buildWindowsSendKeysScript(pin, { windowTitle: options.windowTitle,strictWindow:options.strictWindow });
  const args = ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script];
  return new Promise((resolve, reject) => {
    execFileImpl('powershell.exe', args, {
      windowsHide: true,
      timeout: Number(options.timeoutMs || 8000)
    }, (error, stdout, stderr) => {
      if (error) {
        const wrapped = new Error(stderr || error.message || 'system keyboard PIN input failed');
        wrapped.statusCode = 500;
        reject(wrapped);
        return;
      }
      resolve({
        success: true,
        digits: pin.length,
        windowTitle: String(options.windowTitle || '').trim().slice(0, 200),
        stdout: String(stdout || '').trim()
      });
    });
  });
}

function getStrategyLeadMs(task) {
  if (isMultiBidTask(task)) return getMultiBidStartMs(task);
  if (!task?.strategy || task.strategy === 'direct') return 0;
  const minutesFromColumn = Number(task.start_minutes_before || 0);
  const secondsFromColumn = Number(task.start_seconds_before || 0);
  if (minutesFromColumn || secondsFromColumn) {
    return minutesFromColumn * 60 * 1000 + secondsFromColumn * 1000;
  }
  const match = String(task.strategy).match(/^(\d+)min$/);
  return match ? Number(match[1]) * 60 * 1000 : 0;
}

function isMultiBidTask(task) {
  return task?.strategy === 'multi_bid';
}

function getMultiBidStartMs(config = {}) {
  const hours = Number(config.multiBidStartHours ?? config.multi_bid_start_hours ?? DEFAULT_MULTI_BID_START_HOURS);
  return Math.max(hours > 0 ? hours : DEFAULT_MULTI_BID_START_HOURS, 0.01) * 60 * 60 * 1000;
}

function getMultiBidIntervalMs(config = {}) {
  const minutes = Number(config.multiBidIntervalMinutes ?? config.multi_bid_interval_minutes ?? DEFAULT_MULTI_BID_INTERVAL_MINUTES);
  return Math.max(minutes > 0 ? minutes : DEFAULT_MULTI_BID_INTERVAL_MINUTES, 1) * 60 * 1000;
}

function isMultiBidIntervalReady(task, nowMs, config = {}) {
  if (!isMultiBidTask(task)) return true;
  const referenceTime = task.last_bid_at || (task.status === 'bidding' ? task.updated_at || task.created_at : null);
  const lastBidMs = parseTimeMs(referenceTime);
  if (!lastBidMs) return true;
  return nowMs - lastBidMs >= getMultiBidIntervalMs(config);
}

function isDirectTask(task) {
  return !isMultiBidTask(task) && (!task?.strategy || task.strategy === 'direct' || getStrategyLeadMs(task) <= 0);
}

function isTaskNeedingEndTimeRefresh(task) {
  return !isDirectTask(task) && !parseTimeMs(task?.end_time);
}

function isTaskReadyForDispatch(task, nowMs = Date.now(), config = {}) {
  const endMs = parseTimeMs(task.end_time);
  // Cached end times can precede a Yahoo automatic extension. Verify in the plugin.
  if (isMultiBidTask(task)) {
    const currentPrice = Number(task.current_price || 0);
    const maxPrice = Number(task.max_price || 0);
    const submittedBidLimit = Number(task.highest_submitted_bid_price || 0);
    if (maxPrice > 0 && submittedBidLimit >= maxPrice) return false;
    if (Number(task.is_highest_bidder) === 1 && maxPrice > 0 && currentPrice >= maxPrice) return false;
  }
  if (isMultiBidTask(task) && !isMultiBidIntervalReady(task, nowMs, config)) {
    return false;
  }
  if (isDirectTask(task)) return true;
  if (!endMs) return true;
  if (endMs - nowMs > getStrategyLeadMs({ ...task, ...config })) return false;
  return isMultiBidIntervalReady(task, nowMs, config);
}

function getDispatchPriority(task) {
  if (isDirectTask(task)) return 0;
  if (isTaskNeedingEndTimeRefresh(task)) return 2;
  return 1;
}

function chooseNextPluginTask(tasks, nowMs = Date.now(), config = {}) {
  const readyTasks = tasks.filter(task => isTaskReadyForDispatch(task, nowMs, config));
  readyTasks.sort((a, b) => {
    const aPriority = getDispatchPriority(a);
    const bPriority = getDispatchPriority(b);
    if (aPriority !== bPriority) return aPriority - bPriority;
    const aEnd = parseTimeMs(a.end_time) || Number.MAX_SAFE_INTEGER;
    const bEnd = parseTimeMs(b.end_time) || Number.MAX_SAFE_INTEGER;
    if (aEnd !== bEnd) return aEnd - bEnd;
    return new Date(a.created_at || 0) - new Date(b.created_at || 0);
  });
  return readyTasks[0] || null;
}

async function failPricedOutPendingTasks(database = db) {
  // current_price 和 max_price 都是税前口径，user_max_price 是税后口径。
  // 这里要做"当前价已超过你愿意出的税前金额"的判断，应该用 max_price（税前）作比较基准。
  const result = await database.query(
    `UPDATE tasks
     SET status = 'failed',
         is_highest_bidder = 0,
         error_msg = ?,
         updated_at = CURRENT_TIMESTAMP
      WHERE (
          status = 'pending'
          OR (status = 'bidding' AND strategy = 'multi_bid')
        )
        AND max_price IS NOT NULL
        AND max_price > 0
        AND COALESCE(bid_mode, 'bid') <> 'buyout'
        AND EXISTS (
          SELECT 1
          FROM products p
          WHERE p.product_id = tasks.product_id
            AND p.current_price IS NOT NULL
            AND p.current_price > 0
            AND p.current_price > tasks.max_price
        )`,
    ['Current price is above max price before execution']
  );
  return result.rowCount || 0;
}

async function resetStaleProcessingTasks(database = db, nowMs = Date.now()) {
  const cutoffIso = new Date(nowMs - 60 * 1000).toISOString();
  if (database.raw) database.raw.prepare(`UPDATE tasks SET status='failed',
    error_msg='フリマ購入执行超时',updated_at=CURRENT_TIMESTAMP
    WHERE status='processing' AND execution_unknown=1 AND datetime(updated_at)<=datetime(?)
    AND (? IS NULL OR account_id=?)
    AND product_id IN (SELECT product_id FROM products WHERE product_type='fleamarket')`)
    .run(cutoffIso,accountScope.accountId() || null,accountScope.accountId() || null);
  const result = await database.query(
    `UPDATE tasks
     SET status = 'pending',
         error_msg = NULL,${database.raw ? ' claim_token=NULL, claim_instance=NULL, execution_unknown=0,' : ''}
         updated_at = CURRENT_TIMESTAMP
     WHERE status = 'processing'
       AND datetime(updated_at) <= datetime(?)${database.raw ? " AND product_id IN (SELECT product_id FROM products WHERE product_type IN ('normal','store'))" : ''}`,
    [cutoffIso]
  );
  return result.rowCount || 0;
}

async function claimTaskForProcessing(taskId, database = db, {allowExisting=false} = {}) {
  const ctx = accountScope.context();
  if (ctx && database.raw) {
    return database.raw.transaction(() => {
      const current = database.raw.prepare('SELECT id,user_id,account_id,status,claim_token,claim_instance,strategy,max_price,product_id,execution_unknown FROM tasks WHERE id=? AND account_id=?').get(taskId,ctx.accountId);
      if (!current || !database.raw.prepare('SELECT 1 FROM yahoo_product_assignments WHERE product_id=? AND account_id=? AND user_id=?').get(current.product_id,ctx.accountId,current.user_id)) return {success:false};
      if (allowExisting && current?.status === 'processing' && current.claim_instance === ctx.instanceId && current.claim_token) return { success: true, claim_token: current.claim_token };
      if (!getStoredProductType(database.raw.prepare('SELECT product_type FROM products WHERE product_id=?').get(current.product_id))) return {success:false};
      if (!['pending','bidding'].includes(current.status) || (current.status==='bidding' && current.strategy!=='multi_bid')) return {success:false};
      if(database.raw.prepare("SELECT 1 FROM tasks WHERE account_id=? AND product_id=? AND status='processing' AND id<>? LIMIT 1").get(ctx.accountId,current.product_id,current.id)) return {success:false};
      if (current.strategy==='multi_bid' && database.raw.prepare("SELECT 1 FROM bid_logs WHERE task_id=? AND result='bidding' AND bid_price>=? LIMIT 1").get(taskId,current.max_price)) return {success:false};
      const limit=Math.max(1,Math.min(10,Number(database.raw.prepare("SELECT value FROM config WHERE key='bid_concurrency_limit'").get()?.value || 2)));
      if(database.raw.prepare("SELECT COUNT(*) n FROM tasks WHERE account_id=? AND status='processing'").get(ctx.accountId).n>=limit) return {success:false};
      const token=yahooAccounts.randomUUID();
      database.raw.prepare("UPDATE tasks SET status='processing',error_msg=NULL,execution_unknown=0,claim_token=?,claim_instance=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND account_id=?").run(token,ctx.instanceId,taskId,ctx.accountId);
      return {success:true,claim_token:token};
    })();
  }
  const result = await database.query(
    `UPDATE tasks
     SET status = 'processing',
         error_msg = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND (
         status = 'pending'
         OR (status = 'bidding' AND strategy = 'multi_bid')
       )
       AND (
         COALESCE(strategy, 'direct') <> 'multi_bid'
         OR NOT EXISTS (
           SELECT 1
           FROM bid_logs completed_bl
           WHERE completed_bl.task_id = tasks.id
             AND completed_bl.result = 'bidding'
             AND completed_bl.bid_price >= tasks.max_price
         )
       )`,
    [taskId]
  );
  let claimToken;
  if (result.rowCount && ctx && database.raw) {
    claimToken = yahooAccounts.randomUUID();
    await database.query('UPDATE tasks SET claim_token=?,claim_instance=? WHERE id=?', [claimToken, ctx.instanceId, taskId]);
  }
  return { success: (result.rowCount || 0) > 0, ...(claimToken ? { claim_token: claimToken } : {}) };
}

async function getPluginTaskCandidates(database = db) {
  return database.getAll(
    `SELECT t.id,
            t.user_id,
            t.product_id,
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
            (SELECT MAX(bl.bid_price)
               FROM bid_logs bl
              WHERE bl.task_id = t.id
                AND bl.result = 'bidding') AS highest_submitted_bid_price,
            t.error_msg,
            t.created_at,
            t.updated_at,
            t.client_request_id,
            t.pending_followup_max_price,
            t.force_orders_resync,
            t.buyout_auto_paid,
            p.product_url,
            p.product_title,
            p.product_image_url,
            p.current_price,
            p.buyout_price,
            p.bid_count,
            p.tax_type,
            p.product_type,
            p.shipping_fee_text,
            p.end_time
     FROM tasks t
     LEFT JOIN products p ON p.product_id = t.product_id
     WHERE (
          t.status = 'pending'
          OR (t.status = 'bidding' AND t.strategy = 'multi_bid')
        )
       AND (
          COALESCE(t.strategy, 'direct') <> 'multi_bid'
          OR NOT EXISTS (
            SELECT 1
              FROM bid_logs completed_bl
             WHERE completed_bl.task_id = t.id
               AND completed_bl.result = 'bidding'
               AND completed_bl.bid_price >= t.max_price
          )
       )
     ORDER BY t.created_at ASC
     LIMIT 100`
  );
}

async function claimReadyPluginTasks(limit = 1, database = db, nowMs = Date.now(), config = null) {
  let safeLimit = Math.max(1, Math.min(10, Math.floor(Number(limit || 1))));
  const multiBidConfig = config || await getMultiBidConfig(database);
  const ctx=accountScope.context();
  if(ctx && database.raw) {
    const active=database.raw.prepare("SELECT COUNT(*) n FROM tasks WHERE account_id=? AND claim_instance=? AND status='processing'").get(ctx.accountId,ctx.instanceId).n;
    safeLimit=Math.min(safeLimit,Math.max(0,multiBidConfig.bidConcurrencyLimit-active));
  }
  let remaining = await getPluginTaskCandidates(database);
  const claimed = [];
  while (claimed.length < safeLimit) {
    const task = chooseNextPluginTask(remaining, nowMs, multiBidConfig);
    if (!task) break;
    remaining = remaining.filter(item => Number(item.id) !== Number(task.id));
    const result = await claimTaskForProcessing(task.id, database);
    if (result?.success) {
      claimed.push(withMultiBidDispatchConfig({ ...task, ...(result.claim_token ? { claim_token: result.claim_token, account_id: accountScope.accountId() } : {}) }, multiBidConfig));
    }
  }
  return claimed;
}

async function sweepPendingTasks(database = db, nowMs = Date.now()) {
  const pricedOut = await failPricedOutPendingTasks(database);
  const processingReset = await resetStaleProcessingTasks(database, nowMs);
  return { pricedOut, processingReset, total: pricedOut + processingReset };
}

async function getMultiBidConfig(database = db) {
  const rows = await database.getAll(
    "SELECT key, value FROM config WHERE key IN ('multi_bid_start_hours', 'multi_bid_interval_minutes', 'idle_sync_interval_minutes', 'multi_bid_min_price', 'bid_concurrency_limit', 'transaction_start_hour', 'scan_start_hour', 'scan_end_hour', 'scan_every_idle_runs')"
  );
  const values = Object.fromEntries(rows.map(row => [row.key, row.value]));
  return {
    multiBidStartHours: Number(values.multi_bid_start_hours || DEFAULT_MULTI_BID_START_HOURS),
    multiBidIntervalMinutes: Number(values.multi_bid_interval_minutes || DEFAULT_MULTI_BID_INTERVAL_MINUTES),
    idleSyncIntervalMinutes: Number(values.idle_sync_interval_minutes || DEFAULT_IDLE_SYNC_INTERVAL_MINUTES),
    multiBidMinPrice: Number(values.multi_bid_min_price || DEFAULT_MULTI_BID_MIN_PRICE),
    bidConcurrencyLimit: Math.max(1, Math.min(10, Math.floor(Number(values.bid_concurrency_limit || DEFAULT_BID_CONCURRENCY_LIMIT)))),
    transactionStartHour: Number(values.transaction_start_hour ?? DEFAULT_TRANSACTION_START_HOUR),
    scanStartHour: Number(values.scan_start_hour ?? DEFAULT_SCAN_START_HOUR),
    scanEndHour: Number(values.scan_end_hour ?? DEFAULT_SCAN_END_HOUR),
    scanEveryIdleRuns: Number(values.scan_every_idle_runs ?? DEFAULT_SCAN_EVERY_IDLE_RUNS)
  };
}

function withMultiBidDispatchConfig(task, config) {
  if (!task || !isMultiBidTask(task)) return task;
  return {
    ...task,
    multi_bid_start_hours: config.multiBidStartHours,
    multi_bid_interval_minutes: config.multiBidIntervalMinutes,
    start_minutes_before: Math.round(config.multiBidStartHours * 60),
    start_seconds_before: 0
  };
}

async function setYahooLoginStatus(status, message = '') {
  await db.query(
    `INSERT OR REPLACE INTO config (key, value, updated_at)
     VALUES ('yahoo_login_status', ?, CURRENT_TIMESTAMP)`,
    [status]
  );
  await db.query(
    `INSERT OR REPLACE INTO config (key, value, updated_at)
     VALUES ('yahoo_login_message', ?, CURRENT_TIMESTAMP)`,
    [message || '']
  );
}

function getLocalDateKey(nowMs = Date.now()) {
  const date = new Date(nowMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function clampHour(value, fallback) {
  const hour = Number(value);
  if (!Number.isFinite(hour)) return fallback;
  return Math.min(23, Math.max(0, Math.floor(hour)));
}

function getTransactionStartReadyMs(transactionStartHour, nowMs = Date.now()) {
  const readyAt = new Date(nowMs);
  readyAt.setHours(clampHour(transactionStartHour, DEFAULT_TRANSACTION_START_HOUR), TRANSACTION_START_DELAY_MINUTES, 0, 0);
  return readyAt.getTime();
}

function getTransactionStartSlot(transactionStartHour, nowMs = Date.now(), dateKey = '') {
  return `${dateKey || getLocalDateKey(nowMs)}-${String(clampHour(transactionStartHour, DEFAULT_TRANSACTION_START_HOUR)).padStart(2, '0')}`;
}

function parseSqliteTimestampMs(value) {
  const text = String(value || '').trim();
  if (!text) return 0;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)
    ? `${text.replace(' ', 'T')}Z`
    : text;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

function inferTransactionStartLastRunSlot(config = {}, nowMs = Date.now()) {
  const explicit = String(config.transactionStartLastRunSlot || '').trim();
  if (explicit) return explicit;
  let log = null;
  try {
    log = config.transactionStartLastRunLog
      ? (typeof config.transactionStartLastRunLog === 'string' ? JSON.parse(config.transactionStartLastRunLog) : config.transactionStartLastRunLog)
      : null;
  } catch {
    log = null;
  }
  if (log?.source !== 'auto' || !log.createdAt) return '';
  const logMs = Date.parse(log.createdAt);
  if (!Number.isFinite(logMs) || getLocalDateKey(logMs) !== getLocalDateKey(nowMs)) return '';
  return getTransactionStartSlot(new Date(logMs).getHours(), logMs);
}

function isTransactionStartReady(config = {}, nowMs = Date.now()) {
  if (config.nowHour !== undefined || config.nowMinute !== undefined) {
    const transactionStartHour = clampHour(config.transactionStartHour, DEFAULT_TRANSACTION_START_HOUR);
    const now = new Date(nowMs);
    const nowHour = Number(config.nowHour ?? now.getHours());
    const nowMinute = Number(config.nowMinute ?? (config.nowHour !== undefined ? TRANSACTION_START_DELAY_MINUTES : now.getMinutes()));
    return nowHour > transactionStartHour ||
      (nowHour === transactionStartHour && nowMinute >= TRANSACTION_START_DELAY_MINUTES);
  }
  const readyMs = getTransactionStartReadyMs(config.transactionStartHour, nowMs);
  return nowMs >= readyMs;
}

function shouldAutoRequestTransactionStart(config = {}, nowMs = Date.now()) {
  const transactionStartHour = clampHour(config.transactionStartHour, DEFAULT_TRANSACTION_START_HOUR);
  if (!isTransactionStartReady({ ...config, transactionStartHour }, nowMs)) return false;
  const slot = getTransactionStartSlot(transactionStartHour, nowMs, config.today);
  if (inferTransactionStartLastRunSlot(config, nowMs) === slot) return false;
  const updatedMs = parseSqliteTimestampMs(config.transactionStartHourUpdatedAt);
  const readyMs = getTransactionStartReadyMs(transactionStartHour, nowMs);
  if (updatedMs && updatedMs > readyMs) return false;
  return true;
}

function getConfirmReceiptReadyMs(confirmReceiptHour, nowMs = Date.now()) {
  const readyAt = new Date(nowMs);
  readyAt.setHours(clampHour(confirmReceiptHour, DEFAULT_CONFIRM_RECEIPT_HOUR), TRANSACTION_START_DELAY_MINUTES, 0, 0);
  return readyAt.getTime();
}

function getConfirmReceiptSlot(confirmReceiptHour, nowMs = Date.now(), dateKey = '') {
  return `${dateKey || getLocalDateKey(nowMs)}-${String(clampHour(confirmReceiptHour, DEFAULT_CONFIRM_RECEIPT_HOUR)).padStart(2, '0')}`;
}

function isConfirmReceiptReady(config = {}, nowMs = Date.now()) {
  if (config.nowHour !== undefined || config.nowMinute !== undefined) {
    const confirmReceiptHour = clampHour(config.confirmReceiptHour, DEFAULT_CONFIRM_RECEIPT_HOUR);
    const now = new Date(nowMs);
    const nowHour = Number(config.nowHour ?? now.getHours());
    const nowMinute = Number(config.nowMinute ?? (config.nowHour !== undefined ? TRANSACTION_START_DELAY_MINUTES : now.getMinutes()));
    return nowHour > confirmReceiptHour ||
      (nowHour === confirmReceiptHour && nowMinute >= TRANSACTION_START_DELAY_MINUTES);
  }
  return nowMs >= getConfirmReceiptReadyMs(config.confirmReceiptHour, nowMs);
}

function shouldAutoRequestConfirmReceipt(config = {}, nowMs = Date.now()) {
  const confirmReceiptHour = clampHour(config.confirmReceiptHour, DEFAULT_CONFIRM_RECEIPT_HOUR);
  if (!isConfirmReceiptReady({ ...config, confirmReceiptHour }, nowMs)) return false;
  const slot = getConfirmReceiptSlot(confirmReceiptHour, nowMs, config.today);
  if (String(config.confirmReceiptLastRunSlot || '').trim() === slot) return false;
  const updatedMs = parseSqliteTimestampMs(config.confirmReceiptHourUpdatedAt);
  const readyMs = getConfirmReceiptReadyMs(confirmReceiptHour, nowMs);
  if (updatedMs && updatedMs > readyMs) return false;
  return true;
}

function getNextIdleAction(config = {}, nowMs = Date.now()) {
  const now = new Date(nowMs);
  const nowHour = config.nowHour ?? now.getHours();
  const today = config.today || getLocalDateKey(nowMs);
  if (!config.separateMessages && Number(config.yahooMessagePending || 0) > 0) {
    return { action: 'yahoo_message', today, yahooMessagePending: Number(config.yahooMessagePending || 0) };
  }
  const transactionStartHour = clampHour(config.transactionStartHour, DEFAULT_TRANSACTION_START_HOUR);
  const transactionRequested = Number(config.transactionStartRequested || 0) === 1;
  if (transactionRequested || shouldAutoRequestTransactionStart({ ...config, transactionStartHour }, nowMs)) {
    return { action: 'transaction_start', today };
  }

  const scanStartHour = clampHour(config.scanStartHour, DEFAULT_SCAN_START_HOUR);
  const scanEndHour = clampHour(config.scanEndHour, DEFAULT_SCAN_END_HOUR);
  const scanEvery = Math.max(1, Math.floor(Number(config.scanEveryIdleRuns || DEFAULT_SCAN_EVERY_IDLE_RUNS)));
  const scanCounter = Math.max(0, Math.floor(Number(config.scanIdleCounter || 0)));
  if (Number(config.scanRequested || 0) === 1) {
    return { action: 'scan', today };
  }
  const inScanWindow = scanStartHour <= scanEndHour
    ? Number(nowHour) >= scanStartHour && Number(nowHour) <= scanEndHour
    : Number(nowHour) >= scanStartHour || Number(nowHour) <= scanEndHour;
  if (inScanWindow && scanCounter >= scanEvery) {
    return { action: 'scan', today };
  }
  if (Number(config.paymentRequested || 0) === 1) {
    return { action: 'payment', today };
  }
  const confirmReceiptHour = clampHour(config.confirmReceiptHour, DEFAULT_CONFIRM_RECEIPT_HOUR);
  const confirmReceiptRequested = Number(config.confirmReceiptRequested || 0) === 1;
  if (confirmReceiptRequested || shouldAutoRequestConfirmReceipt({ ...config, confirmReceiptHour }, nowMs)) {
    return { action: 'confirm_receipt', today };
  }
  if (Number(config.manualOrderImportPending || 0) > 0) return { action: 'manual_order_import', today };
  if (Number(config.auctionHistoryRequested || 0) === 1) return { action: 'auction_history', today };
  return { action: 'none', today };
}

function getNextScanIdleCounter(action, config = {}) {
  const scanEvery = Math.max(1, Math.floor(Number(config.scanEveryIdleRuns || DEFAULT_SCAN_EVERY_IDLE_RUNS)));
  const scanCounter = Math.max(0, Math.floor(Number(config.scanIdleCounter || 0)));
  if (action === 'scan') return 0;
  if (scanCounter >= scanEvery) return 0;
  return scanCounter + 1;
}

async function completeIdleAction(action, database = db, nowMs = Date.now()) {
  const config = await getIdleActionConfig(database, nowMs);
  if (action === 'transaction_start') {
    await saveConfigValue(database, 'transaction_start_requested', '0');
    await saveConfigValue(database, 'transaction_start_requested_source', '');
    if (config.transactionStartRequestSource !== 'manual') {
      await saveConfigValue(database, 'transaction_start_last_run_date', config.today);
      await saveConfigValue(
        database,
        'transaction_start_last_run_slot',
        getTransactionStartSlot(config.transactionStartHour, nowMs)
      );
    }
  } else if (action === 'confirm_receipt') {
    await saveConfigValue(database, 'confirm_receipt_requested', '0');
    await saveConfigValue(database, 'confirm_receipt_requested_source', '');
    if (config.confirmReceiptRequestSource !== 'manual') {
      await saveConfigValue(
        database,
        'confirm_receipt_last_run_slot',
        getConfirmReceiptSlot(config.confirmReceiptHour, nowMs)
      );
    }
    await saveConfigValue(database, 'scan_idle_counter', getNextScanIdleCounter(action, config));
  } else if (action === 'scan') {
    await saveConfigValue(database, 'scan_requested', '0');
    await saveConfigValue(database, 'scan_idle_counter', '0');
  } else if (action === 'yahoo_message') {
    // Message reading/sending is an explicit queue and must not consume the D-scan counter.
  } else if (action === 'manual_order_import') {
    await saveConfigValue(database, 'scan_idle_counter', getNextScanIdleCounter(action, config));
  } else {
    await saveConfigValue(database, 'scan_idle_counter', getNextScanIdleCounter(action, config));
  }
  return { success: true };
}

async function getIdleActionConfig(database = db, nowMs = Date.now()) {
  if (database.raw) auctionHistory.schedule(database, nowMs);
  await ensureScheduledTransactionStartRequest(database, nowMs);
  await ensureScheduledConfirmReceiptRequest(database, nowMs);
  const rows = await database.getAll(
    `SELECT key, value, updated_at FROM config
     WHERE key IN (
       'transaction_start_hour',
       'transaction_start_requested',
       'transaction_start_requested_source',
       'transaction_start_last_run_date',
       'transaction_start_last_run_slot',
       'transaction_start_last_run_log',
       'confirm_receipt_hour',
       'confirm_receipt_requested',
       'confirm_receipt_requested_source',
       'confirm_receipt_last_run_slot',
       'confirm_receipt_color',
       'scan_start_hour',
       'scan_end_hour',
       'scan_every_idle_runs',
       'scan_idle_counter',
       'scan_requested',
       'payment_requested',
       'payment_job_limit',
       'payment_page_stay_seconds'
     )`
  );
  const values = Object.fromEntries(rows.map(row => [row.key, row.value]));
  const updatedAt = Object.fromEntries(rows.map(row => [row.key, row.updated_at]));
  let manualOrderImportPending = 0;
  let yahooMessagePending = 0;
  if (typeof database.getOne === 'function') {
    const pendingImport = await database.getOne(
      `SELECT COUNT(*) AS count
       FROM manual_order_import_batches
       WHERE status = 'requested'`
    );
    manualOrderImportPending = Number(pendingImport?.count || 0);
    const pendingMessages = await database.getOne(
      `SELECT COUNT(*) AS count
       FROM yahoo_trade_messages
       WHERE fetch_status = 'pending'
          OR send_status = 'pending'`
    );
    yahooMessagePending = Number(pendingMessages?.count || 0);
  }
  return {
    manualOrderImportPending,
    auctionHistoryRequested: database.raw ? Number(auctionHistory.get(database, 'auction_history_requested', '0')) : 0,
    yahooMessagePending,
    transactionStartHour: Number(values.transaction_start_hour ?? DEFAULT_TRANSACTION_START_HOUR),
    transactionStartHourUpdatedAt: updatedAt.transaction_start_hour || '',
    transactionStartRequested: Number(values.transaction_start_requested || 0),
    transactionStartRequestSource: values.transaction_start_requested_source || '',
    transactionStartLastRunDate: values.transaction_start_last_run_date || '',
    transactionStartLastRunSlot: values.transaction_start_last_run_slot || '',
    transactionStartLastRunLog: values.transaction_start_last_run_log || '',
    confirmReceiptHour: Number(values.confirm_receipt_hour ?? DEFAULT_CONFIRM_RECEIPT_HOUR),
    confirmReceiptHourUpdatedAt: updatedAt.confirm_receipt_hour || '',
    confirmReceiptRequested: Number(values.confirm_receipt_requested || 0),
    confirmReceiptRequestSource: values.confirm_receipt_requested_source || '',
    confirmReceiptLastRunSlot: values.confirm_receipt_last_run_slot || '',
    confirmReceiptColor: values.confirm_receipt_color || DEFAULT_CONFIRM_RECEIPT_COLOR,
    scanStartHour: Number(values.scan_start_hour ?? DEFAULT_SCAN_START_HOUR),
    scanEndHour: Number(values.scan_end_hour ?? DEFAULT_SCAN_END_HOUR),
    scanEveryIdleRuns: Number(values.scan_every_idle_runs ?? DEFAULT_SCAN_EVERY_IDLE_RUNS),
    scanIdleCounter: Number(values.scan_idle_counter || 0),
    scanRequested: Number(values.scan_requested || 0),
    paymentRequested: Number(values.payment_requested || 0),
    paymentJobLimit: parsePositiveInt(values.payment_job_limit, DEFAULT_PAYMENT_JOB_LIMIT),
    paymentPageStaySeconds: parsePositiveInt(values.payment_page_stay_seconds, DEFAULT_PAYMENT_PAGE_STAY_SECONDS),
    today: getLocalDateKey(nowMs),
    nowHour: new Date(nowMs).getHours(),
    transactionStartReady: isTransactionStartReady({
      transactionStartHour: Number(values.transaction_start_hour ?? DEFAULT_TRANSACTION_START_HOUR)
    }, nowMs),
    confirmReceiptReady: isConfirmReceiptReady({
      confirmReceiptHour: Number(values.confirm_receipt_hour ?? DEFAULT_CONFIRM_RECEIPT_HOUR)
    }, nowMs)
  };
}

async function saveConfigValue(database, key, value) {
  await database.query(
    `INSERT OR REPLACE INTO config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)`,
    [key, String(value)]
  );
}

async function ensureScheduledTransactionStartRequest(database = db, nowMs = Date.now()) {
  const rows = await database.getAll(
    `SELECT key, value, updated_at FROM config
     WHERE key IN (
       'transaction_start_hour',
       'transaction_start_requested',
       'transaction_start_requested_source',
       'transaction_start_last_run_date',
       'transaction_start_last_run_slot',
       'transaction_start_last_run_log'
     )`
  );
  const values = Object.fromEntries(rows.map(row => [row.key, row.value]));
  const updatedAt = Object.fromEntries(rows.map(row => [row.key, row.updated_at]));
  const today = getLocalDateKey(nowMs);
  const transactionStartHour = clampHour(values.transaction_start_hour ?? DEFAULT_TRANSACTION_START_HOUR, DEFAULT_TRANSACTION_START_HOUR);
  const transactionStartRequested = Number(values.transaction_start_requested || 0) === 1;
  const transactionStartRequestSource = values.transaction_start_requested_source || '';
  const transactionStartLastRunDate = values.transaction_start_last_run_date || '';
  const transactionStartLastRunSlot = inferTransactionStartLastRunSlot({
    transactionStartLastRunSlot: values.transaction_start_last_run_slot || '',
    transactionStartLastRunLog: values.transaction_start_last_run_log || ''
  }, nowMs);
  const shouldRequest = !transactionStartRequested &&
    shouldAutoRequestTransactionStart({
      transactionStartHour,
      transactionStartHourUpdatedAt: updatedAt.transaction_start_hour || '',
      transactionStartLastRunSlot,
      transactionStartLastRunLog: values.transaction_start_last_run_log || ''
    }, nowMs);

  if (shouldRequest) {
    await saveConfigValue(database, 'transaction_start_requested', '1');
    await saveConfigValue(database, 'transaction_start_requested_source', 'auto');
    return {
      updated: true,
      transactionStartRequested: 1,
      transactionStartRequestSource: 'auto',
      transactionStartHour,
      transactionStartLastRunDate,
      transactionStartLastRunSlot,
      today
    };
  }

  return {
    updated: false,
    transactionStartRequested: transactionStartRequested ? 1 : 0,
    transactionStartRequestSource,
    transactionStartHour,
    transactionStartLastRunDate,
    transactionStartLastRunSlot,
    today
  };
}

async function ensureScheduledConfirmReceiptRequest(database = db, nowMs = Date.now()) {
  const rows = await database.getAll(
    `SELECT key, value, updated_at FROM config
     WHERE key IN (
       'confirm_receipt_hour',
       'confirm_receipt_requested',
       'confirm_receipt_requested_source',
       'confirm_receipt_last_run_slot'
     )`
  );
  const values = Object.fromEntries(rows.map(row => [row.key, row.value]));
  const updatedAt = Object.fromEntries(rows.map(row => [row.key, row.updated_at]));
  const today = getLocalDateKey(nowMs);
  const confirmReceiptHour = clampHour(values.confirm_receipt_hour ?? DEFAULT_CONFIRM_RECEIPT_HOUR, DEFAULT_CONFIRM_RECEIPT_HOUR);
  const confirmReceiptRequested = Number(values.confirm_receipt_requested || 0) === 1;
  const confirmReceiptRequestSource = values.confirm_receipt_requested_source || '';
  const confirmReceiptLastRunSlot = values.confirm_receipt_last_run_slot || '';
  const shouldRequest = !confirmReceiptRequested &&
    shouldAutoRequestConfirmReceipt({
      confirmReceiptHour,
      confirmReceiptHourUpdatedAt: updatedAt.confirm_receipt_hour || '',
      confirmReceiptLastRunSlot
    }, nowMs);

  if (shouldRequest) {
    await saveConfigValue(database, 'confirm_receipt_requested', '1');
    await saveConfigValue(database, 'confirm_receipt_requested_source', 'auto');
    return {
      updated: true,
      confirmReceiptRequested: 1,
      confirmReceiptRequestSource: 'auto',
      confirmReceiptHour,
      confirmReceiptLastRunSlot,
      today
    };
  }

  return {
    updated: false,
    confirmReceiptRequested: confirmReceiptRequested ? 1 : 0,
    confirmReceiptRequestSource,
    confirmReceiptHour,
    confirmReceiptLastRunSlot,
    today
  };
}

function normalizeTransactionStartLogJob(job = {}) {
  return {
    orderId: job.orderId ?? job.order_id ?? null,
    productId: job.productId ?? job.product_id ?? '',
    productType: job.productType ?? job.product_type ?? '',
    shippingFeeText: job.shippingFeeText ?? job.shipping_fee_text ?? '',
    status: job.status || 'queued'
  };
}

async function saveTransactionStartRunLog(database, payload = {}) {
  const log = {
    createdAt: new Date().toISOString(),
    source: payload.source || (payload.includeAfterCutoff ? 'manual' : 'auto'),
    includeAfterCutoff: !!payload.includeAfterCutoff,
    total: Number(payload.total || 0),
    storeUpdated: Number(payload.storeUpdated || 0),
    missingTransactionUrl: Number(payload.missingTransactionUrl || 0),
    jobs: Array.isArray(payload.jobs) ? payload.jobs.map(normalizeTransactionStartLogJob) : [],
    results: Array.isArray(payload.results) ? payload.results : []
  };
  await saveConfigValue(database, 'transaction_start_last_run_log', JSON.stringify(log));
  return log;
}

async function appendTransactionStartRunLogResult(database, result = {}) {
  if (!database || typeof database.getOne !== 'function') return null;
  const row = await database.getOne("SELECT value FROM config WHERE key = 'transaction_start_last_run_log'");
  let log = null;
  try {
    log = row?.value ? JSON.parse(row.value) : null;
  } catch {
    log = null;
  }
  if (!log || typeof log !== 'object') return null;
  const nextResult = {
    at: new Date().toISOString(),
    orderIds: Array.isArray(result.orderIds) ? result.orderIds : [],
    productIds: Array.isArray(result.productIds) ? result.productIds : [],
    status: result.status || null,
    error: result.error || null,
    updated: Number(result.updated || 0)
  };
  log.results = Array.isArray(log.results) ? log.results : [];
  log.results.push(nextResult);
  log.results = log.results.slice(-100);
  await saveConfigValue(database, 'transaction_start_last_run_log', JSON.stringify(log));
  return log;
}

// GET /api/plugin/task
router.get('/task', async (req, res) => {
  const multiBidConfig = await getMultiBidConfig();
  const [task] = await claimReadyPluginTasks(1, db, Date.now(), multiBidConfig);
  res.json({
    task: withMultiBidDispatchConfig(task, multiBidConfig) || null,
    canIdleSync: true,
    bidConcurrencyLimit: multiBidConfig.bidConcurrencyLimit
  });
});

const taskRequestLocks = new Map();
router.get('/tasks', async (req, res) => {
  const key = `${accountScope.accountId()}:${accountScope.context().instanceId}:${req.query.request_id}`;
  const preceding = taskRequestLocks.get(key) || Promise.resolve();
  let release;
  const completion = new Promise(resolve => { release = resolve; });
  taskRequestLocks.set(key,completion);
  await preceding;
  try { await dispatchTaskRequest(req,res); }
  catch(e) { res.status(e.statusCode || 500).json({error:e.message}); }
  finally { release(); if(taskRequestLocks.get(key)===completion) taskRequestLocks.delete(key); }
});
async function dispatchTaskRequest(req,res) {
  const multiBidConfig = await getMultiBidConfig();
  const ctx = accountScope.context();
  const requestId = String(req.query.request_id || '');
  if (!/^[a-zA-Z0-9-]{16,96}$/.test(requestId)) return res.status(400).json({ error: '领取请求标识无效' });
  const previous = db.raw.prepare('SELECT task_ids FROM yahoo_task_requests WHERE account_id=? AND instance_id=? AND request_id=?').get(ctx.accountId, ctx.instanceId, requestId);
  if (previous) {
    const ids = JSON.parse(previous.task_ids);
    const tasks = [];
    for (const id of ids) {
      const task = await db.getOne(`SELECT t.*,p.product_url,p.product_title,p.end_time,p.current_price,p.tax_type,p.product_type,p.shipping_fee_text
        FROM tasks t LEFT JOIN products p ON p.product_id=t.product_id WHERE t.id=? AND t.status='processing' AND t.claim_instance=?`, [id, ctx.instanceId]);
      if (task) tasks.push(withMultiBidDispatchConfig(task, multiBidConfig));
    }
    return res.json({ success: true, tasks, bidConcurrencyLimit: multiBidConfig.bidConcurrencyLimit });
  }
  const tasks = await claimReadyPluginTasks(req.query.limit || 1, db, Date.now(), multiBidConfig);
  db.raw.prepare('INSERT INTO yahoo_task_requests VALUES (?,?,?,?,?)').run(ctx.accountId, ctx.instanceId, requestId, JSON.stringify(tasks.map(t => t.id)), Date.now());
  db.raw.prepare('DELETE FROM yahoo_task_requests WHERE created_at<?').run(Date.now() - 86400000);
  res.json({
    success: true,
    tasks,
    bidConcurrencyLimit: multiBidConfig.bidConcurrencyLimit
  });
}

router.get('/auction-history/jobs', (req, res) => {
  let excluded = [];
  try { excluded = JSON.parse(req.query.exclude || '[]'); } catch (_) {}
  if (!Array.isArray(excluded) || excluded.length > 10 || excluded.some(id=>typeof id!=='string')) return res.status(400).json({error:'invalid history batch'});
  res.json({success:true, job:auctionHistory.next(db,Date.now(),excluded)});
});
router.post('/auction-history/status', (req, res) => {
  try { res.json(auctionHistory.finish(db, req.body)); }
  catch (error) { res.status(400).json({error:error.message}); }
});

router.get('/idle-action/next', async (req, res) => {
  const config = await getIdleActionConfig();
  config.separateMessages = req.query.separateMessages === '1';
  res.json({ success: true, ...getNextIdleAction(config), config });
});

router.post('/idle-action/complete', async (req, res) => {
  const action = String(req.body?.action || 'none');
  res.json(await completeIdleAction(action));
});

// Keep the original one-time plugin retry, with a fresh credential for the new tab.
router.post('/task/:id/retry', (req,res)=>{
  if (isFleamarketProduct(req.yahooTask)) return res.status(409).json({error:'フリマ购买任务不自动重试'});
  const token=yahooAccounts.randomUUID();
  const result=db.raw.prepare("UPDATE tasks SET status='processing',error_msg=NULL,execution_unknown=0,claim_token=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND account_id=? AND status IN ('processing','failed') AND claim_token=? AND claim_instance=? AND NOT EXISTS (SELECT 1 FROM tasks AS other WHERE other.account_id=tasks.account_id AND other.product_id=tasks.product_id AND other.id<>tasks.id AND other.status='processing')")
    .run(token,req.yahooTask.id,accountScope.accountId(),req.yahooTask.claim_token,accountScope.context().instanceId);
  if(!result.changes) return res.status(409).json({error:'任务领取已失效，停止当前操作'});
  res.json({success:true,claim_token:token});
});
router.post('/task/:id/fleamarket/begin', (req, res) => {
  try { res.json(fleamarketPurchase.beginPurchase(db.raw, Number(req.params.id), accountScope.context(), req.get('X-Yahoo-Claim'), req.body)); }
  catch (error) { res.status(error.statusCode || 500).json({error:error.message}); }
});
router.get('/fleamarket/recovery/jobs', (req, res) => {
  try { res.json({success:true,tasks:fleamarketPurchase.claimRecovery(db.raw,accountScope.context(),req.query.limit || 1)}); }
  catch (error) { res.status(error.statusCode || 500).json({error:error.message}); }
});
router.post('/task/:id/fleamarket/complete', (req, res) => {
  try { res.json(fleamarketPurchase.completePurchase(db.raw, Number(req.params.id), accountScope.context(), req.get('X-Yahoo-Claim'), req.body)); }
  catch (error) { res.status(error.statusCode || 500).json({error:error.message}); }
});
router.post('/task/:id/fleamarket/pin-failed', (req, res) => {
  try { res.json(fleamarketPurchase.failForPin(db.raw, Number(req.params.id), accountScope.context(), req.get('X-Yahoo-Claim'))); }
  catch (error) { res.status(error.statusCode || 500).json({ error: error.message }); }
});
// PATCH /api/plugin/task/:id/status
router.patch('/task/:id/status', async (req, res) => {
  const { status, error_msg, bid_price, no_bid, not_highest } = req.body;
  if (isFleamarketProduct(req.yahooTask) && (['success','bidding','pending'].includes(status) || (status==='processing' && req.yahooTask.execution_unknown))) {
    return res.status(409).json({error:'フリマ购买必须通过独立購入完成回写，不可重新入队'});
  }
  if (status === 'processing') {
    const result = await claimTaskForProcessing(req.params.id,db,{allowExisting:true});
    return res.json(result);
  }

  if (!['pending','bidding','success','failed'].includes(status)) return res.status(400).json({ error: 'invalid task status' });
  if(req.yahooTask.status===status) return res.json({success:true,duplicate:true});
  if(req.yahooTask.status!=='processing') return res.status(409).json({error:'任务已结束本次执行，拒绝迟到回写'});
  if (status === 'failed' && req.body.error_code === 'SELLER_BLACKLIST' && req.body.result_unknown===false) {
    const transferred = yahooAccounts.transferTask(db, req.yahooTask, req.body.error_code);
    if (transferred) return res.json({ success: true, ...transferred });
  }
  if (status === 'failed' && req.body.result_unknown !== false) {
    await db.query('UPDATE tasks SET execution_unknown=1 WHERE id=?', [req.params.id]);
  }

  if (isYahooLoginError(error_msg)) {
    await setYahooLoginStatus('failed', error_msg);
  } else if (status === 'bidding') {
    await setYahooLoginStatus('ok');
  }

  if (status === 'bidding') {
    const result = await db.query(
      `UPDATE tasks
       SET status = ?,
           error_msg = ?,
           last_bid_at = CURRENT_TIMESTAMP,
           is_highest_bidder = CASE WHEN ? THEN 0 ELSE 1 END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?
         AND status != 'cancelled'`,
      [status, error_msg || null, not_highest ? 1 : 0, req.params.id]
    );
    if (result.rowCount > 0 && bid_price) {
      await db.query(
        'INSERT INTO bid_logs (task_id, bid_price, result) VALUES (?, ?, ?)',
        [req.params.id, normalizeYenAmount(bid_price), 'bidding']
      );
    }
    return res.json({ success: result.rowCount > 0 });
  } else {
    const result = await db.query(
      `UPDATE tasks
       SET status = ?,
           error_msg = ?,
           is_highest_bidder = CASE WHEN ? = 'failed' THEN 0 ELSE is_highest_bidder END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?
         AND status != 'cancelled'`,
      [status, error_msg || null, status, req.params.id]
    );
    return res.json({ success: result.rowCount > 0 });
  }
});

router.patch('/task/:id/touch', async (req, res) => {
  const allowedStatus = ['pending', 'bidding', 'success'].includes(req.body?.status) ? req.body.status : null;
  const result = await db.query(
    `UPDATE tasks
     SET status = COALESCE(?, status),
         last_bid_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND status IN ('processing','bidding')
       AND execution_unknown = 0
       AND NOT EXISTS (SELECT 1 FROM orders won WHERE won.task_id=tasks.id OR (won.product_id=tasks.product_id AND won.account_id=tasks.account_id))`,
    [allowedStatus, req.params.id]
  );
  if (!result.rowCount) return res.status(409).json({error:'任务已结束本次执行，拒绝迟到回写'});
  res.json({ success: true });
});

async function heartbeatProcessingTask(taskId, database = db) {
  const result = await database.query(
    `UPDATE tasks
     SET updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND status = 'processing'`,
    [taskId]
  );
  return { success: (result.rowCount || 0) > 0 };
}

router.patch('/task/:id/heartbeat', async (req, res) => {
  res.json(await heartbeatProcessingTask(req.params.id));
});

function normalizeYenAmount(value) {
  if (value === null || value === undefined || value === '') return null;
  const amount = Number(String(value).replace(/[^\d]/g, ''));
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function resolveOrderFinalPrice(task, parsedFinalPrice) {
  return normalizeYenAmount(parsedFinalPrice);
}

async function upsertOrderFromTask(taskId, options = {}, database = db) {
  const task = await database.getOne(
    `SELECT t.id,
            t.product_id,
            p.current_price
     FROM tasks t
     LEFT JOIN products p ON p.product_id = t.product_id
     WHERE t.id = ?`,
    [taskId]
  );
  if (!task) return;
  const existing = await database.getOne('SELECT id FROM orders WHERE task_id = ?', [taskId]);
  const existingProductOrder = existing ? null : await database.getOne(
    `SELECT o.id
     FROM orders o
     LEFT JOIN tasks existing_task ON existing_task.id = o.task_id
     WHERE COALESCE(o.product_id, existing_task.product_id) = ?
     ORDER BY datetime(COALESCE(o.won_at, o.updated_at, o.created_at)) DESC, o.id DESC
     LIMIT 1`,
    [task.product_id]
  );
  const targetOrder = existing || existingProductOrder;
  const finalPrice = resolveOrderFinalPrice(task, options.finalPrice);
  const wonTimeText = String(options.wonTimeText || '').trim() || null;
  const wonAt = normalizeYahooWonTimeText(wonTimeText);
  const transactionUrl = String(options.transactionUrl || '').trim() || null;
  if (targetOrder) {
    await database.query(
      `UPDATE orders
       SET product_id = COALESCE(product_id, ?),
           final_price = COALESCE(?, final_price),
           won_at = COALESCE(?, won_at),
           won_time_text = COALESCE(?, won_time_text),
           transaction_url = COALESCE(?, transaction_url),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [task.product_id, finalPrice, wonAt, wonTimeText, transactionUrl, targetOrder.id]
    );
  } else {
    await database.query(
      `INSERT INTO orders (task_id, product_id, final_price, won_at, won_time_text, transaction_url)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [taskId, task.product_id, finalPrice, wonAt, wonTimeText, transactionUrl]
    );
  }
}

function normalizeBiddingStatus(value) {
  return value === 'highest' || value === 'outbid' ? value : null;
}

function isFollowupTaskReady(task, nowMs = Date.now()) {
  if (!task) return false;
  if (!Number(task.pending_followup_max_price || 0)) return false;
  // current_price 是税前价。followup 阈值 1200 留 20% 缓冲，> Yahoo 规则边界 1000。
  const current = Number(task.current_price || 0);
  if (!Number.isFinite(current) || current < YAHOO_LOW_PRICE_FOLLOWUP_THRESHOLD) return false;
  if (!['pending', 'processing', 'bidding'].includes(task.status)) return false;
  const endMs = parseTimeMs(task.end_time);
  if (endMs && endMs <= nowMs) return false;
  return true;
}

async function processPendingFollowupTasks(database = db, nowMs = Date.now()) {
  const candidates = await database.getAll(
    `SELECT t.id,
            t.user_id,
            t.product_id,
            p.product_url,
            p.product_title,
            p.product_image_url,
            p.current_price,
            p.buyout_price,
            p.tax_type,
            p.shipping_fee_text,
            t.pending_followup_max_price,
            t.status,
            p.end_time
     FROM tasks t
     LEFT JOIN products p ON p.product_id = t.product_id
     WHERE t.pending_followup_max_price IS NOT NULL
       AND t.status IN ('pending', 'processing', 'bidding')`
  );
  let created = 0;
  for (const task of candidates) {
    if (!isFollowupTaskReady(task, nowMs)) continue;
    const followupUserMaxPrice = Math.floor(Number(task.pending_followup_max_price));
    // followup 任务的口径与原任务保持一致：
    // - user_max_price 是用户视角（含税商品=含税值）
    // - max_price 是 Yahoo 表单接收的除税值
    const followupBidMaxPrice = task.tax_type === 'tax_included' && followupUserMaxPrice >= 10
      ? Math.floor((followupUserMaxPrice / 1.1) + 1e-6)
      : followupUserMaxPrice;
    const clientRequestId = `followup-${task.id}`;
    // 原子地清空标记，避免被并发触发多次
    const cleared = await database.query(
      `UPDATE tasks
       SET pending_followup_max_price = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?
         AND pending_followup_max_price IS NOT NULL`,
      [task.id]
    );
    if (!cleared.rowCount) continue;
    const existing = await database.getOne(
      'SELECT id FROM tasks WHERE user_id = ? AND client_request_id = ? LIMIT 1',
      [task.user_id, clientRequestId]
    );
    if (existing) continue;
    await database.query(
      `INSERT INTO tasks (
         user_id, product_id, max_price, user_max_price, strategy, bid_mode,
         status, client_request_id
       )
       VALUES (?, ?, ?, ?, 'direct', 'bid', 'pending', ?)`,
      [
        task.user_id,
        task.product_id,
        followupBidMaxPrice,
        followupUserMaxPrice,
        clientRequestId
      ]
    );
    created += 1;
  }
  return created;
}

async function syncBiddingItems(items, database = db) {
  const biddingItems = Array.isArray(items) ? items : [];
  let highest = 0;
  let outbid = 0;

  await database.query(
    `UPDATE bidding_items
     SET status = 'stale',
         updated_at = CURRENT_TIMESTAMP`
  );

  for (const item of biddingItems) {
    const match = String(item.url || item.productId || '').match(/[a-zA-Z]?\d{8,10}/);
    if (!match) continue;
    const productId = match[0].toLowerCase();
    const itemStatus = normalizeBiddingStatus(item.status);
    if (!itemStatus) continue;
    const rawPrice = normalizeYenAmount(item.price);
    // /my/bidding 列表页"現在 ××円"对商城商品是税后值，对普通商品是税前。
    // 数据库 current_price 统一存税前口径，写入前按商品快照的 tax_type 折回税前。
    const taskTaxRow = await database.getOne(
      `SELECT tax_type
       FROM products
       WHERE product_id = ?
       LIMIT 1`,
      [productId]
    );
    const taxType = taskTaxRow?.tax_type === 'tax_included' ? 'tax_included' : 'tax_zero';
    const currentPrice = rawPrice && taxType === 'tax_included' && rawPrice >= 10
      ? Math.floor((rawPrice / 1.1) + 1e-6)
      : rawPrice;
    const remainingTimeText = normalizePlainText(item.remainingTimeText || item.remaining_time_text).slice(0, 32);

    await database.query(
      `INSERT INTO bidding_items (
         product_id,
         product_url,
         product_title,
         product_image_url,
         current_price,
         remaining_time_text,
         status,
         account_id,
         synced_at,
         updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(account_id,product_id) DO UPDATE SET
         product_url = excluded.product_url,
         product_image_url = excluded.product_image_url,
         current_price = excluded.current_price,
         remaining_time_text = excluded.remaining_time_text,
         status = excluded.status,
         synced_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP`,
      [
        productId,
        item.url || `https://auctions.yahoo.co.jp/jp/auction/${productId}`,
        item.title || null,
        item.imageUrl || null,
        currentPrice,
        remainingTimeText || null,
        itemStatus,
        accountScope.accountId() || database.raw?.prepare('SELECT id FROM yahoo_accounts WHERE is_primary=1').get()?.id || 1
      ]
    );
    await upsertProductSnapshot(database, {
      product_id: productId,
      current_price: currentPrice,
      tax_type: taxType
    }, { source: 'scan' });

    if (itemStatus === 'highest') {
      const result = await database.query(
        `UPDATE tasks
         SET status = 'bidding',
             is_highest_bidder = 1,
             error_msg = NULL,
             updated_at = CURRENT_TIMESTAMP
          WHERE product_id = ?
            AND status IN ('bidding', 'success')
            AND NOT EXISTS (SELECT 1 FROM orders won_order WHERE won_order.task_id=tasks.id OR (won_order.product_id=tasks.product_id AND won_order.account_id=tasks.account_id))`,
        [productId]
      );
      highest += 1;
    } else {
      await database.query(
        `UPDATE tasks
         SET is_highest_bidder = 0,
             updated_at = CURRENT_TIMESTAMP
          WHERE product_id = ?
            AND status = 'bidding'`,
        [productId]
      );
      outbid += 1;
    }
  }

  const followupCreated = await processPendingFollowupTasks(database);
  return { highest, outbid, total: highest + outbid, followup: followupCreated };
}

async function getTransactionStartJobs(database = db, options = {}) {
  await expirePausedOrders(database, options.nowMs ?? Date.now());
  const includeAfterCutoff = options.includeAfterCutoff ? 1 : 0;
  const rows = await database.getAll(
    `SELECT o.id AS order_id,
            o.transaction_url,
            t.product_id,
            p.product_url AS product_url,
            p.product_title AS product_title,
            p.product_type AS product_type,
            p.shipping_fee_text AS shipping_fee_text
     FROM orders o
     INNER JOIN tasks t ON o.task_id = t.id
     LEFT JOIN products p ON p.product_id = t.product_id
     WHERE (o.order_status IS NULL OR o.order_status = '')
     ORDER BY datetime(COALESCE(o.won_at, o.created_at)) ASC, o.id ASC`
  );

  const jobs = [];
  const logJobs = [];
  let storeUpdated = 0;
  let missingTransactionUrl = 0;
  for (const row of rows) {
    if (!['normal','store'].includes(getStoredProductType(row))) continue;
    if (row.product_type === 'store') {
      const beforeRows = await getOrderStatusAuditRows(database, [row.order_id]);
      const result = await database.query(
        `UPDATE orders
         SET order_status = ?,
             transaction_started_at = CURRENT_TIMESTAMP,
             transaction_start_error = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
           AND (order_status IS NULL OR order_status = '')`,
        [ORDER_STATUS_PENDING_PAYMENT, row.order_id]
      );
      storeUpdated += result.rowCount || 0;
      if (result.rowCount) {
        await writeOrderStatusAuditLogs(database, beforeRows, {
          status: ORDER_STATUS_PENDING_PAYMENT,
          source: 'transaction_start_jobs_store',
          metadata: {
            productId: row.product_id,
            productType: row.product_type,
            shippingFeeText: row.shipping_fee_text || '',
            includeAfterCutoff: !!includeAfterCutoff
          }
        }).catch(() => null);
      }
      logJobs.push({
        orderId: row.order_id,
        productId: row.product_id,
        productType: row.product_type || 'store',
        shippingFeeText: row.shipping_fee_text || '',
        status: ORDER_STATUS_PENDING_PAYMENT
      });
      continue;
    }
    const job = {
      orderId: row.order_id,
      productId: row.product_id,
      productUrl: row.product_url,
      productTitle: row.product_title,
      productType: row.product_type || '',
      shippingFeeText: row.shipping_fee_text || '',
      transactionUrl: row.transaction_url || ''
    };
    jobs.push(job);
    logJobs.push(job);
  }
  return { jobs, logJobs, storeUpdated, missingTransactionUrl, total: rows.filter(row => ['normal','store'].includes(getStoredProductType(row))).length };
}

function normalizeOrderStatus(value) {
  return [
    ORDER_STATUS_PENDING_PAYMENT,
    ORDER_STATUS_WAITING_SHIPPING,
    ORDER_STATUS_PENDING_BUNDLE,
    ORDER_STATUS_CANCELLED
  ].includes(value) ? value : null;
}

async function updateTransactionStartStatus(payload = {}, database = db) {
  const error = String(payload.error || '').trim();
  const repairingConfirmedBundle = !error && payload.status === ORDER_STATUS_PENDING_BUNDLE;
  let ids = Array.isArray(payload.orderIds)
    ? payload.orderIds
    : (payload.orderId ? [payload.orderId] : []);
  if ((!ids || !ids.length) && Array.isArray(payload.productIds) && payload.productIds.length) {
    const productIds = payload.productIds
      .map(id => String(id || '').trim().toLowerCase())
      .filter(Boolean);
    if (productIds.length) {
      const productPlaceholders = productIds.map(() => '?').join(',');
      const rows = await database.getAll(
        `SELECT o.id
         FROM orders o
         INNER JOIN tasks t ON o.task_id = t.id
         WHERE t.product_id IN (${productPlaceholders})
           AND t.status = 'success'
           AND ${repairingConfirmedBundle
    ? "(o.order_status IS NULL OR o.order_status = '' OR o.order_status IN ('pending_payment', 'waiting_shipping', 'pending_bundle'))"
    : "(o.order_status IS NULL OR o.order_status = '')"}`,
        productIds
      );
      ids = rows.map(row => row.id);
    }
  }
  const orderIds = ids.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0);
  if (!orderIds.length) {
    const err = new Error('orderId is required');
    err.statusCode = 400;
    throw err;
  }
  const placeholders = orderIds.map(() => '?').join(',');
  if (error) {
    const result = await database.query(
      `UPDATE orders
       SET transaction_start_error = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id IN (${placeholders})
         AND (order_status IS NULL OR order_status = '')`,
      [error, ...orderIds]
    );
    await appendTransactionStartRunLogResult(database, {
      orderIds,
      productIds: Array.isArray(payload.productIds) ? payload.productIds : [],
      error,
      updated: result.rowCount || 0
    }).catch(() => null);
    const productIds = Array.isArray(payload.productIds) && payload.productIds.length
      ? payload.productIds
      : [payload.productId || ''];
    for (const productId of productIds) {
      await savePluginDiagnostic(database, {
        type: 'transaction_start',
        level: 'error',
        productId,
        orderId: orderIds[0],
        action: payload.action || '',
        method: payload.method || '',
        message: error,
        diagnostics: payload.diagnostics || error,
        url: payload.url || ''
      }).catch(() => null);
    }
    return { updated: result.rowCount || 0 };
  }

  const status = normalizeOrderStatus(payload.status);
  if (!status) {
    const err = new Error('valid status is required');
    err.statusCode = 400;
    throw err;
  }
  const bundleGroupId = status === ORDER_STATUS_PENDING_BUNDLE
    ? String(payload.bundleGroupId || '').trim()
    : null;
  if (status === ORDER_STATUS_PENDING_BUNDLE && !bundleGroupId) {
    const err = new Error('bundleGroupId is required');
    err.statusCode = 400;
    throw err;
  }
  const hasCashOnDeliveryPaymentShipping = String(payload.paymentShippingMode || '').trim() === 'cash_on_delivery'
    && payload.paymentShippingFeeJpy !== null
    && payload.paymentShippingFeeJpy !== undefined
    && payload.paymentShippingFeeJpy !== ''
    && Number(payload.paymentShippingFeeJpy) === 0;
  const paymentShippingOverrideSql = hasCashOnDeliveryPaymentShipping
    ? ",\n         payment_shipping_mode = 'cash_on_delivery',\n         payment_shipping_fee_jpy = 0"
    : '';
  const beforeRows = await getOrderStatusAuditRows(database, orderIds);
  const result = await database.query(
    `UPDATE orders
     SET order_status = ?,
         bundle_group_id = COALESCE(?, bundle_group_id)${paymentShippingOverrideSql},
         transaction_started_at = CURRENT_TIMESTAMP,
         transaction_start_error = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE id IN (${placeholders})
       AND ${status === ORDER_STATUS_PENDING_BUNDLE
    ? "(order_status IS NULL OR order_status = '' OR order_status IN ('pending_payment', 'waiting_shipping', 'pending_bundle'))"
    : "(order_status IS NULL OR order_status = '')"}`,
    [status, bundleGroupId, ...orderIds]
  );
  if (result.rowCount) {
    await writeOrderStatusAuditLogs(database, beforeRows, {
      status,
      source: 'transaction_start_status',
      metadata: {
        productIds: Array.isArray(payload.productIds) ? payload.productIds : [],
        bundleGroupId,
        payloadStatus: payload.status || ''
      }
    }).catch(() => null);
  }
  await appendTransactionStartRunLogResult(database, {
    orderIds,
    productIds: Array.isArray(payload.productIds) ? payload.productIds : [],
    status,
    updated: result.rowCount || 0
  }).catch(() => null);
  return { updated: result.rowCount || 0 };
}

function normalizePlainText(value, maxLength = 128) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function normalizeShippingCompany(value, maxLength = 128) {
  return normalizePlainText(value, maxLength)
    .replace(/^(?:配送方法|配送業者)\s*[:：]?\s*/, '')
    .replace(/お荷物検索URL[\s\S]*$/, '')
    .replace(/https?:\/\/\S+[\s\S]*$/, '')
    .replace(/お問い合わせ番号[\s\S]*$/, '')
    .trim();
}

function normalizeDiagnosticText(value, maxLength = 2000) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

async function savePluginDiagnostic(database = db, payload = {}) {
  const type = normalizePlainText(payload.type || 'general', 64);
  const levelValue = normalizePlainText(payload.level || 'info', 16).toLowerCase();
  const level = ['debug', 'info', 'warn', 'error'].includes(levelValue) ? levelValue : 'info';
  const productId = normalizePlainText(payload.productId || payload.product_id || '', 32).toLowerCase();
  const orderId = Number(payload.orderId || payload.order_id || 0);
  const action = normalizePlainText(payload.action || '', 64);
  const method = normalizePlainText(payload.method || '', 64);
  const message = normalizeDiagnosticText(payload.message || payload.error || '', 1000);
  const diagnostics = normalizeDiagnosticText(payload.diagnostics || '', 3000);
  const url = normalizeDiagnosticText(payload.url || '', 1000);
  const result = await database.query(
    `INSERT INTO plugin_diagnostics
       (type, level, product_id, order_id, action, method, message, diagnostics, url, created_at)
     VALUES (?, ?, NULLIF(?, ''), NULLIF(?, 0), NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), CURRENT_TIMESTAMP)`,
    [type, level, productId, Number.isInteger(orderId) && orderId > 0 ? orderId : 0, action, method, message, diagnostics, url]
  );
  return { inserted: result.rowCount || 0 };
}

async function getPluginDiagnostics(database = db, filters = {}) {
  const where = [];
  const params = [];
  const productId = normalizePlainText(filters.productId || filters.product_id || '', 32).toLowerCase();
  const orderId = Number(filters.orderId || filters.order_id || 0);
  const type = normalizePlainText(filters.type || '', 64);
  if (productId) {
    where.push('product_id = ?');
    params.push(productId);
  }
  if (Number.isInteger(orderId) && orderId > 0) {
    where.push('order_id = ?');
    params.push(orderId);
  }
  if (type) {
    where.push('type = ?');
    params.push(type);
  }
  const rawLimit = Number(filters.limit || 100);
  const limit = Math.min(500, Math.max(1, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 100));
  const rows = await database.getAll(
    `SELECT id, type, level, product_id, order_id, action, method, message, diagnostics, url, created_at
     FROM plugin_diagnostics
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY datetime(created_at) DESC, id DESC
     LIMIT ?`,
    [...params, limit]
  );
  return { diagnostics: rows, total: rows.length };
}

const getTaxIncludedFinalPrice = taxExcludedToTaxIncluded;

function normalizeNullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

async function getSheetFinanceBaseConfig(database = db) {
  const rows = await database.getAll(
    "SELECT key, value FROM config WHERE key IN ('jpy_to_cny_rate', 'bank_fee_jpy', 'handling_fee_cny', 'large_amount_fee_cny')"
  );
  const values = Object.fromEntries((rows || []).map(row => [row.key, row.value]));
  let rate = Number(values.jpy_to_cny_rate || 0);
  if (!rate && typeof database.getOne === 'function') {
    const latestRate = await database.getOne('SELECT rate FROM exchange_config ORDER BY updated_at DESC LIMIT 1').catch(() => null);
    rate = Number(latestRate?.rate || 0);
  }
  return {
    rate: rate || 0.049,
    bankFeeJpy: Number(values.bank_fee_jpy || 0),
    handlingFeeCny: Number(values.handling_fee_cny || 0),
    largeAmountFeeCny: Number(values.large_amount_fee_cny || 0)
  };
}

function getBundleSheetColor(bundleGroupId) {
  const text = String(bundleGroupId || '');
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash + text.charCodeAt(i)) % BUNDLE_SHEET_COLORS.length;
  return BUNDLE_SHEET_COLORS[hash];
}

function formatSheetDate(value) {
  const text = String(value || '').trim();
  return text ? text.slice(0, 10) : '';
}

function buildDaipaiSheetRow(order = {}, baseConfig = {}) {
  const payable = calculateSheetPayable(order, baseConfig);
  const productId = String(order.product_id || '').trim().toLowerCase();
  const productUrl = getProductItemUrl(order);
  if (!productUrl) throw new Error('商品类型缺失，无法生成Google表格商品链接');
  const productTitle = String(order.product_title || '').trim() || productId;
  return [
    formatSheetDate(order.won_at || order.created_at),
    order.username || '',
    productUrl,
    productTitle,
    Number(order.final_price || 0),
    order.shipping_fee_text || '',
    order.bundle_shipping_fee_text || '',
    payable.totalJpy,
    order.shipping_company || '',
    order.tracking_number || '',
    order.order_remark || ''
  ];
}

async function getOrdersForSheetAppend(orderId, database = db) {
  const target = await database.getOne(
    `SELECT id, bundle_group_id
     FROM orders
     WHERE id = ?`,
    [orderId]
  );
  if (!target) return { orders: [], isBundle: false };
  const hasBundleShipping = target.bundle_group_id
    ? await database.getOne(
      `SELECT 1 AS yes
       FROM orders
       WHERE bundle_group_id = ?
         AND COALESCE(bundle_shipping_fee_text, '') <> ''
       LIMIT 1`,
      [target.bundle_group_id]
    )
    : null;
  const where = hasBundleShipping ? 'o.bundle_group_id = ?' : 'o.id = ?';
  const params = hasBundleShipping ? [target.bundle_group_id] : [orderId];
  const orders = await database.getAll(
    `SELECT o.id,
            o.won_at,
            o.created_at,
            o.final_price,
            o.order_status,
            o.bundle_group_id,
            o.bundle_shipping_fee_text,
            o.google_sheet_appended_at,
            t.product_id,
            p.product_url AS product_url,
            p.product_type AS product_type,
            p.product_title AS product_title,
            p.shipping_fee_text AS shipping_fee_text,
            p.tax_type AS tax_type,
            o.shipping_company,
            o.tracking_number,
            o.order_remark,
            u.username,
            ufo.rate_adjustment AS user_rate_adjustment,
            ufo.bank_fee_jpy AS user_bank_fee_jpy,
            ufo.handling_fee_cny AS user_handling_fee_cny,
            ufo.large_amount_fee_cny AS user_large_amount_fee_cny
     FROM orders o
     INNER JOIN tasks t ON o.task_id = t.id
     LEFT JOIN products p ON p.product_id = t.product_id
     INNER JOIN users u ON t.user_id = u.id
     LEFT JOIN user_finance_overrides ufo ON ufo.user_id = u.id
     WHERE ${where}
       AND o.order_status IN (?, ?)
       AND o.google_sheet_appended_at IS NULL
     ORDER BY o.id ASC`,
    [...params, ORDER_STATUS_PENDING_RECEIPT, ORDER_STATUS_BUNDLE_COMPLETED]
  );
  return { orders, isBundle: Boolean(hasBundleShipping), bundleGroupId: target.bundle_group_id || '' };
}

function getGoogleSheetAlertOrder(orderId, orders = []) {
  return orders.find(order => Number(order.id) === Number(orderId))
    || orders.find(order => order.order_status === ORDER_STATUS_PENDING_RECEIPT)
    || orders[0]
    || null;
}

async function appendPendingReceiptOrderToGoogleSheet(orderId, database = db, sheets = {
  applyConfig: applyGoogleSheetsConfigFromDb,
  isConfigured: isGoogleSheetsConfigured,
  appendRows: appendGoogleSheetRows
}) {
  await sheets.applyConfig(database);
  if (!sheets.isConfigured()) return { skipped: true, reason: 'google sheets not configured' };
  const { orders, isBundle, bundleGroupId } = await getOrdersForSheetAppend(orderId, database);
  if (!orders.length) return { skipped: true, reason: 'no appendable orders' };
  const baseConfig = await getSheetFinanceBaseConfig(database);
  let appendResult;
  try {
    const rows = orders.map(order => buildDaipaiSheetRow(order, baseConfig));
    appendResult = await sheets.appendRows({
      rows,
      productIds: orders.map(order => order.product_id),
      backgroundColor: isBundle ? getBundleSheetColor(bundleGroupId) : null
    });
  } catch (error) {
    const mainOrder = getGoogleSheetAlertOrder(orderId, orders);
    await addGoogleSheetFailureAlert({
      orderId: mainOrder?.id || orderId,
      productId: mainOrder?.product_id || '',
      bundleGroupId,
      error: error?.message || String(error)
    }, database).catch(alertError => {
      console.warn('[Yahoo Bid] Google Sheet failure alert save failed:', alertError.message || alertError);
    });
    throw error;
  }
  if (!appendResult?.skipped) {
    const ids = orders.map(order => order.id);
    const placeholders = ids.map(() => '?').join(',');
    await database.query(
      `UPDATE orders
       SET google_sheet_appended_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id IN (${placeholders})`,
      ids
    );
    // Only resolve alerts after the verified append/existing-row result is persisted.
    try {
      const alerts = await getGoogleSheetAlerts(database);
      const remaining = alerts.filter(alert => !ids.some(id => Number(id) === Number(alert.orderId)));
      if (remaining.length !== alerts.length) await saveGoogleSheetAlerts(database, remaining);
    } catch (error) {
      console.warn('[Google Sheets] completed marker saved, alert cleanup failed:', error.message || error);
    }
  }
  return appendResult;
}

async function getOrderForSheetUpdate(orderId, database = db) {
  return database.getOne(
    `SELECT o.id,
            o.won_at,
            o.created_at,
            o.final_price,
            o.order_status,
            o.bundle_group_id,
            o.bundle_shipping_fee_text,
            t.product_id,
            p.product_url AS product_url,
            p.product_type AS product_type,
            p.product_title AS product_title,
            p.shipping_fee_text AS shipping_fee_text,
            p.tax_type AS tax_type,
            o.shipping_company,
            o.tracking_number,
            o.order_remark,
            u.username,
            ufo.rate_adjustment AS user_rate_adjustment,
            ufo.bank_fee_jpy AS user_bank_fee_jpy,
            ufo.handling_fee_cny AS user_handling_fee_cny,
            ufo.large_amount_fee_cny AS user_large_amount_fee_cny
     FROM orders o
     INNER JOIN tasks t ON o.task_id = t.id
     LEFT JOIN products p ON p.product_id = t.product_id
     INNER JOIN users u ON t.user_id = u.id
     LEFT JOIN user_finance_overrides ufo ON ufo.user_id = u.id
     WHERE o.id = ?
       AND o.order_status IN (?, ?)`,
    [orderId, ORDER_STATUS_PENDING_RECEIPT, ORDER_STATUS_BUNDLE_COMPLETED]
  );
}

async function updatePendingReceiptOrderGoogleSheet(orderId, database = db) {
  await applyGoogleSheetsConfigFromDb(database);
  if (!isGoogleSheetsConfigured()) return { skipped: true, reason: 'google sheets not configured' };
  const order = await getOrderForSheetUpdate(orderId, database);
  if (!order) return { skipped: true, reason: 'order not updateable' };
  const baseConfig = await getSheetFinanceBaseConfig(database);
  const row = buildDaipaiSheetRow(order, baseConfig);
  return updateRowsByProductId(order.product_id, row);
}

async function updateExistingWonOrderFromSync(existingOrder = {}, order = {}, database = db) {
  const orderId = Number(existingOrder.id || 0);
  if (!Number.isInteger(orderId) || orderId <= 0) return { updated: false };
  const trackingNumber = normalizePlainText(order.trackingNumber);
  if (!trackingNumber) return { updated: false };
  if (existingOrder.order_status !== ORDER_STATUS_PENDING_SHIPMENT) {
    await database.query(
      `UPDATE orders
       SET tracking_number = COALESCE(NULLIF(?, ''), tracking_number),
           transaction_url = COALESCE(NULLIF(?, ''), transaction_url),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [trackingNumber, String(order.transactionUrl || '').trim(), orderId]
    );
    return { updated: false };
  }

  const beforeRows = await getOrderStatusAuditRows(database, [orderId]);
  const result = await database.query(
    `UPDATE orders
     SET order_status = ?,
         tracking_number = ?,
         transaction_url = COALESCE(NULLIF(?, ''), transaction_url),
         tracking_rescan_requested = 0,
         shipped_at = COALESCE(shipped_at, CURRENT_TIMESTAMP),
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND order_status = ?`,
    [ORDER_STATUS_PENDING_RECEIPT, trackingNumber, String(order.transactionUrl || '').trim(), orderId, ORDER_STATUS_PENDING_SHIPMENT]
  );
  if (result.rowCount) {
    await autoCloseShipmentAlerts(orderId, database).catch(() => null);
    await writeOrderStatusAuditLogs(database, beforeRows, {
      status: ORDER_STATUS_PENDING_RECEIPT,
      source: 'won_sync_tracking_shipped',
      metadata: { orderId, trackingNumber }
    }).catch(() => null);
    await appendPendingReceiptOrderToGoogleSheet(orderId, database).catch(error => {
      console.warn('[Yahoo Bid] Google Sheet append skipped/failed:', error.message || error);
    });
  }
  return { updated: Boolean(result.rowCount) };
}

function parseShipmentAlerts(value) {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function parseGoogleSheetAlerts(value) {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

async function getGoogleSheetAlerts(database = db) {
  const row = await database.getOne(
    `SELECT value FROM config WHERE key = ?`,
    [GOOGLE_SHEET_ALERTS_CONFIG_KEY]
  );
  return parseGoogleSheetAlerts(row?.value);
}

async function saveGoogleSheetAlerts(database, alerts) {
  await saveConfigValue(database, GOOGLE_SHEET_ALERTS_CONFIG_KEY, JSON.stringify(alerts || []));
}

async function addGoogleSheetFailureAlert(payload = {}, database = db, nowMs = Date.now()) {
  const orderId = Number(payload.orderId || 0);
  const productId = normalizePlainText(payload.productId, 32).toLowerCase();
  const error = normalizePlainText(payload.error || 'Google Sheets write failed', 300);
  if (!Number.isInteger(orderId) || orderId <= 0 || !productId) {
    return { added: false };
  }
  const id = `google-sheet-${orderId}`;
  const alerts = await getGoogleSheetAlerts(database);
  const next = alerts.filter(alert => alert?.id !== id);
  next.push({
    id,
    orderId,
    productId,
    bundleGroupId: normalizePlainText(payload.bundleGroupId, 128),
    error,
    createdAt: new Date(nowMs).toISOString()
  });
  await saveGoogleSheetAlerts(database, next.slice(-100));
  return { added: true, id, productId };
}

async function syncYahooWonOrders(orders = [], database = db) {
  let updated = 0;
  let skippedExisting = 0;
  let forcedResync = 0;
  let missingPrice = 0;
  for (const order of orders) {
    const match = String(order.productId || order.url || '').match(/[a-zA-Z]?\d{8,10}/);
    if (!match) continue;
    const productId = match[0].toLowerCase();
    const savedProduct = await database.getOne('SELECT product_type FROM products WHERE product_id = ?', [productId]);
    if (savedProduct && !getStoredProductType(savedProduct)) continue;
    if (isFleamarketProduct(getStoredProductType(savedProduct) ? savedProduct : order)) continue;
    if(database.raw && accountScope.accountId()) {
      const conflicting=database.raw.prepare('SELECT account_id FROM orders WHERE product_id=? AND account_id<>?').get(productId,accountScope.accountId());
      if(conflicting) throw yahooAccounts.fail('商品已有其他 Yahoo 账号成交记录，需人工核对');
    }
    const wonProductType = String(order.productType || order.product_type || '').trim() === 'store' ? 'store' : '';
    const task = accountScope.accountId() && database.raw
      ? (database.raw.prepare(`SELECT t.id,t.force_orders_resync FROM orders o JOIN tasks t ON t.id=o.task_id
          WHERE COALESCE(o.product_id,t.product_id)=? AND o.account_id=? ORDER BY o.id DESC LIMIT 1`).get(productId,accountScope.accountId()) ||
         database.raw.prepare(`SELECT t.id,t.force_orders_resync FROM tasks t JOIN yahoo_product_assignments own ON own.product_id=t.product_id AND own.account_id=t.account_id AND own.user_id=t.user_id WHERE t.product_id=? AND t.account_id=? ORDER BY t.force_orders_resync DESC,datetime(COALESCE(t.last_bid_at,t.updated_at,t.created_at)) DESC,t.id DESC LIMIT 1`).get(productId,accountScope.accountId()))
      : await database.getOne(
      `SELECT id, force_orders_resync
       FROM tasks
       WHERE product_id = ?
         AND status <> 'cancelled'
       ORDER BY force_orders_resync DESC, datetime(COALESCE(last_bid_at, updated_at, created_at)) DESC, id DESC
       LIMIT 1`,
      [productId]
    );
    if (!task) continue;
    if (wonProductType === 'store') {
      await upsertProductSnapshot(database, {
        productId,
        productType: 'store'
      }, { source: 'won_sync' });
    }
    const isForced = Number(task.force_orders_resync || 0) === 1;
    const existingProductOrder = await database.getOne(
      `SELECT o.id, o.task_id, o.order_status, o.tracking_number
       FROM orders o
       INNER JOIN tasks t ON o.task_id = t.id
       WHERE COALESCE(o.product_id, t.product_id) = ?
       ORDER BY datetime(COALESCE(o.won_at, o.updated_at, o.created_at)) DESC, o.id DESC
       LIMIT 1`,
      [productId]
    );
    if (existingProductOrder && !isForced) {
      const existingUpdate = await updateExistingWonOrderFromSync(existingProductOrder, order, database);
      if (existingUpdate.updated) {
        updated += 1;
        continue;
      }
      skippedExisting += 1;
      continue;
    }
    const existingOrder = await database.getOne('SELECT id, order_status, tracking_number FROM orders WHERE task_id = ?', [task.id]);
    if (existingOrder && !isForced) {
      const existingUpdate = await updateExistingWonOrderFromSync(existingOrder, order, database);
      if (existingUpdate.updated) {
        updated += 1;
        continue;
      }
      skippedExisting += 1;
      continue;
    }
    const finalPrice = normalizeYenAmount(order.price);
    if (!finalPrice) {
      missingPrice += 1;
      continue;
    }
    await database.query(
      `UPDATE tasks
       SET status = 'success',
           execution_unknown=0,
           error_msg = NULL,
           force_orders_resync = 0,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [task.id]
    );
    await upsertOrderFromTask(task.id, {
      finalPrice,
      wonTimeText: order.wonTimeText,
      transactionUrl: order.transactionUrl
    }, database);
    if (order.trackingNumber) {
      await database.query('UPDATE orders SET tracking_number = ?, updated_at = CURRENT_TIMESTAMP WHERE task_id = ?', [order.trackingNumber, task.id]);
    }
    if (isForced) forcedResync += 1;
    updated += 1;
  }
  return { updated, failed: 0, skippedExisting, forcedResync, missingPrice };
}

function normalizeManualImportProductId(value) {
  const match = String(value || '').match(/[a-zA-Z]?\d{8,10}/);
  return match ? match[0].toLowerCase() : '';
}

function normalizeManualImportYenAmount(value) {
  const match = String(value || '').match(/(\d[\d,]*)/);
  return match ? Number(match[1].replace(/,/g, '')) || 0 : 0;
}

function normalizeManualImportDateTime(value) {
  const text = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return text;
  if (/^\d{4}-\d{2}-\d{2} /.test(text)) return text;
  return null;
}

async function getManualOrderImportJob(database = db) {
  const batch = await database.getOne(
    `SELECT *
     FROM manual_order_import_batches
     WHERE status = 'requested'
     ORDER BY datetime(created_at) ASC, id ASC
     LIMIT 1`
  );
  if (!batch) return { job: null };
  const claimed = await database.query(
    `UPDATE manual_order_import_batches
     SET status = 'scanning', error_msg = NULL, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND status = 'requested'`,
    [batch.id]
  );
  if(claimed.rowCount!==1) return {job:null};
  return {
    job: {
      batchId: batch.id,
      startDate: batch.start_date,
      endDate: batch.end_date,
      maxPages: Math.max(1, Math.min(50, Number(batch.max_pages || 10)))
    }
  };
}

let lastYahooMessageClaimMs = 0;

async function getYahooMessageJobs(database = db, limit = 3) {
  const safeLimit = Math.max(1, Math.min(10, Math.floor(Number(limit || 3))));
  // Covers interrupted workers and lost status callbacks. Never resend automatically.
  await database.query(
    `UPDATE yahoo_trade_messages
     SET fetch_status = 'failed', fetch_error = '消息读取超时，请重新读取'
     WHERE fetch_status = 'processing'
       AND (fetch_started_at IS NULL OR datetime(fetch_started_at) <= datetime('now', '-3 minutes'))`
  );
  await database.query(
    `UPDATE yahoo_trade_messages
     SET send_status = 'failed', send_error = '消息发送结果未确认，请先到 Yahoo 核对是否送达，再决定是否重发'
     WHERE send_status = 'processing'
       AND (send_started_at IS NULL OR datetime(send_started_at) <= datetime('now', '-3 minutes'))`
  );
  const jobs = await database.getAll(
    `SELECT m.id AS messageId,
            m.order_id AS orderId,
            COALESCE(m.product_id, o.product_id, t.product_id) AS productId,
            m.fetch_status AS fetchStatus,
            m.send_status AS sendStatus,
            m.send_text AS sendText,
            o.transaction_url AS transactionUrl,
            COALESCE(p.product_type, CASE WHEN COALESCE(p.tax_type, 'tax_zero') = 'tax_included' THEN 'store' ELSE 'normal' END) AS productType
     FROM yahoo_trade_messages m
     INNER JOIN orders o ON o.id = m.order_id
     INNER JOIN tasks t ON t.id = o.task_id
     LEFT JOIN products p ON p.product_id = COALESCE(o.product_id, t.product_id)
     WHERE (m.fetch_status = 'pending' OR m.send_status = 'pending')
       AND COALESCE(m.fetch_status, 'idle') <> 'processing'
       AND COALESCE(m.send_status, 'idle') <> 'processing'
     ORDER BY datetime(COALESCE(m.send_requested_at, m.fetch_requested_at, m.created_at)) ASC, m.id ASC
     LIMIT ?`,
    [safeLimit]
  );
  const claimedJobs = [];
  for (const job of jobs) {
    lastYahooMessageClaimMs = Math.max(Date.now(), lastYahooMessageClaimMs + 1);
    const startedAt = new Date(lastYahooMessageClaimMs).toISOString();
    if (job.sendStatus === 'pending') {
      const claim = await database.query(
        `UPDATE yahoo_trade_messages
         SET send_status = 'processing',
             send_started_at = ?,
             send_error = NULL
         WHERE id = ? AND send_status = 'pending'
           AND COALESCE(fetch_status, 'idle') <> 'processing'`,
        [startedAt, job.messageId]
      );
      if (claim.rowCount !== 1) continue;
      job.jobType = 'send';
    } else {
      const claim = await database.query(
        `UPDATE yahoo_trade_messages
         SET fetch_status = 'processing',
             fetch_started_at = ?,
             fetch_error = NULL
         WHERE id = ? AND fetch_status = 'pending'
           AND COALESCE(send_status, 'idle') <> 'processing'`,
        [startedAt, job.messageId]
      );
      if (claim.rowCount !== 1) continue;
      job.jobType = 'fetch';
    }
    claimedJobs.push({ ...job, startedAt });
  }
  return { jobs: claimedJobs, total: claimedJobs.length };
}

const EMPTY_YAHOO_TRADE_MESSAGE_HTML = '<div class="yahoo-message-empty" data-gdaipai-message-empty="true"></div>';

function normalizeYahooTradeMessageHtml(html = '') {
  const raw = String(html || '').trim();
  if (!raw) return '';
  const text = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const hasTransactionInfo = /取引情報|配送情報|購入日時|注文番号/.test(text);
  const hasYahooMessageMarkup = /id=["']messagelist["']|sc-c46fd2ce-0|sc-5ecc53ec|data-gdaipai-message-(?:empty|v2)/i.test(raw) ||
    /(?:あなた|ストア|出品者|落札者)[\s\S]*<dd\b/i.test(raw);
  if (hasTransactionInfo && !hasYahooMessageMarkup) return EMPTY_YAHOO_TRADE_MESSAGE_HTML;
  return raw;
}

async function updateYahooMessageStatus(payload = {}, database = db) {
  const orderId = Number(payload.orderId || 0);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    const error = new Error('valid orderId is required');
    error.statusCode = 400;
    throw error;
  }
  const jobType = payload.jobType === 'send' ? 'send' : 'fetch';
  const startedAt = String(payload.startedAt || '').trim();
  const claimGuard = startedAt ? ` AND ${jobType}_status = 'processing' AND ${jobType}_started_at = ?` : '';
  const claimParams = startedAt ? [startedAt] : [];
  const errorText = String(payload.error || '').trim();
  if (jobType === 'send') {
    if (errorText) {
      const result = await database.query(
        `UPDATE yahoo_trade_messages
         SET send_status = 'failed',
             send_error = ?,
             updated_at = COALESCE(updated_at, CURRENT_TIMESTAMP)
         WHERE order_id = ?${claimGuard}`,
        [errorText, orderId, ...claimParams]
      );
      return { updated: result.rowCount || 0 };
    }
    const messageHtml = normalizeYahooTradeMessageHtml(payload.messageHtml || '');
    const result = await database.query(
      `UPDATE yahoo_trade_messages
       SET send_status = 'idle',
           send_text = NULL,
           send_error = NULL,
           last_message_sent_at = CURRENT_TIMESTAMP,
           message_html = COALESCE(NULLIF(?, ''), message_html),
           fetch_status = CASE WHEN NULLIF(?, '') IS NULL THEN fetch_status ELSE 'idle' END,
           updated_at = CASE WHEN NULLIF(?, '') IS NULL THEN updated_at ELSE CURRENT_TIMESTAMP END
       WHERE order_id = ?${claimGuard}`,
      [messageHtml, messageHtml, messageHtml, orderId, ...claimParams]
    );
    return { updated: result.rowCount || 0 };
  }
  if (errorText) {
    const result = await database.query(
      `UPDATE yahoo_trade_messages
       SET fetch_status = 'failed',
           fetch_error = ?
       WHERE order_id = ?${claimGuard}`,
      [errorText, orderId, ...claimParams]
    );
    return { updated: result.rowCount || 0 };
  }
  const messageHtml = normalizeYahooTradeMessageHtml(payload.messageHtml || '');
  if (!messageHtml) {
    const error = new Error('messageHtml is required');
    error.statusCode = 400;
    throw error;
  }
  const result = await database.query(
    `UPDATE yahoo_trade_messages
     SET fetch_status = 'idle',
         fetch_error = NULL,
         message_html = ?,
         updated_at = CURRENT_TIMESTAMP
     WHERE order_id = ?${claimGuard}`,
    [messageHtml, orderId, ...claimParams]
  );
  return { updated: result.rowCount || 0 };
}

async function updateManualOrderImportStatus(payload = {}, database = db) {
  const batchId = Number(payload.batchId || payload.batch_id || 0);
  if (!Number.isInteger(batchId) || batchId <= 0) {
    const err = new Error('batchId is required');
    err.statusCode = 400;
    throw err;
  }
  const status = String(payload.status || '').trim();
  const errorMsg = String(payload.error || '').trim();
  if (errorMsg || status === 'failed') {
    await database.query(
      `UPDATE manual_order_import_batches
       SET status = 'failed',
           error_msg = ?,
           scanned_pages = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [errorMsg || 'manual import scan failed', Number(payload.scannedPages || 0), batchId]
    );
    return { failed: true };
  }

  const items = Array.isArray(payload.items) ? payload.items : [];
  let candidateCount = 0;
  let skippedExisting = 0;
  let scannedCount = 0;
  for (const item of items) {
    const productId = normalizeManualImportProductId(item.productId || item.product_id || item.url);
    if (!productId) continue;
    const savedProduct = database.raw?.prepare('SELECT product_type FROM products WHERE product_id=?').get(productId);
    const productType = getStoredProductType(savedProduct || item);
    if (!productType || productType === 'fleamarket') continue;
    scannedCount += 1;
    const existing = await database.getOne(
      `SELECT o.id
       FROM orders o
       INNER JOIN tasks t ON t.id = o.task_id
       WHERE t.product_id = ?
       LIMIT 1`,
      [productId]
    );
    if (existing) {
      skippedExisting += 1;
      continue;
    }
    await database.query(
      `INSERT INTO manual_order_import_items
        (batch_id, product_id, product_url, product_title, product_image_url,
         final_price, won_at, won_time_text, transaction_url,
         shipping_fee_text, tax_type, product_type, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_user', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(batch_id, product_id) DO UPDATE SET
         product_url = excluded.product_url,
         product_title = excluded.product_title,
         product_image_url = excluded.product_image_url,
         final_price = COALESCE(NULLIF(excluded.final_price, 0), manual_order_import_items.final_price),
         won_at = excluded.won_at,
         won_time_text = excluded.won_time_text,
         transaction_url = excluded.transaction_url,
         shipping_fee_text = excluded.shipping_fee_text,
         tax_type = excluded.tax_type,
         product_type = excluded.product_type,
         updated_at = CURRENT_TIMESTAMP`,
      [
        batchId,
        productId,
        getProductItemUrl({product_id:productId,product_type:productType}),
        item.productTitle || item.title || item.product_title || null,
        item.productImageUrl || item.imageUrl || item.product_image_url || '',
        normalizeManualImportYenAmount(item.finalPrice || item.price || item.final_price),
        normalizeManualImportDateTime(item.wonAt || item.won_at),
        item.wonTimeText || item.won_time_text || '',
        item.transactionUrl || item.transaction_url || '',
        item.shippingFeeText || item.shipping_fee_text || '',
        item.taxType || item.tax_type || 'tax_zero',
        productType
      ]
    );
    candidateCount += 1;
  }

  const totalCandidates = await database.getOne(
    `SELECT COUNT(*) AS count FROM manual_order_import_items WHERE batch_id = ? AND status = 'pending_user'`,
    [batchId]
  );
  await database.query(
    `UPDATE manual_order_import_batches
     SET status = 'ready',
         scanned_pages = ?,
         scanned_count = ?,
         candidate_count = ?,
         skipped_existing_count = ?,
         scanned_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
    [
      Number(payload.scannedPages || 0),
      scannedCount,
      Number(totalCandidates?.count || candidateCount),
      skippedExisting,
      batchId
    ]
  );
  return { ready: true, candidateCount: Number(totalCandidates?.count || candidateCount), skippedExisting };
}

async function getShipmentAlerts(database = db) {
  const row = await database.getOne(
    `SELECT value FROM config WHERE key = ?`,
    [SHIPMENT_ALERTS_CONFIG_KEY]
  );
  return parseShipmentAlerts(row?.value);
}

async function saveShipmentAlerts(database, alerts) {
  await saveConfigValue(database, SHIPMENT_ALERTS_CONFIG_KEY, JSON.stringify(alerts || []));
}

function calculateOverdueShipmentDays(sinceValue, nowMs = Date.now()) {
  const sinceMs = parseTimeMs(sinceValue);
  if (!sinceMs) return 0;
  const days = Math.floor((nowMs - sinceMs) / (24 * 60 * 60 * 1000));
  return Number.isFinite(days) && days > 7 ? days : 0;
}

async function refreshPendingShipmentAlerts(database = db, nowMs = Date.now()) {
  // Use the same start time as scan jobs, without depending on Yahoo page parsing.
  const rows = await database.getAll(
    `SELECT o.id AS order_id,
            COALESCE(o.product_id, t.product_id) AS product_id,
            p.product_title,
            COALESCE((
              SELECT MAX(l.created_at)
              FROM order_status_change_logs l
              WHERE l.order_id = o.id AND l.new_status = ?
            ), o.updated_at, o.created_at) AS pending_shipment_since
     FROM orders o
     LEFT JOIN tasks t ON o.task_id = t.id
     LEFT JOIN products p ON p.product_id = COALESCE(o.product_id, t.product_id)
     WHERE o.order_status = ?`,
    [ORDER_STATUS_PENDING_SHIPMENT, ORDER_STATUS_PENDING_SHIPMENT]
  );
  for (const row of rows) {
    const daysOverdue = calculateOverdueShipmentDays(row.pending_shipment_since, nowMs);
    if (!daysOverdue) continue;
    await addPendingShipmentAlert({
      orderId: row.order_id,
      productId: row.product_id,
      productTitle: row.product_title,
      daysOverdue
    }, database, nowMs);
  }
  return getShipmentAlerts(database);
}

async function addPendingShipmentAlert(payload = {}, database = db, nowMs = Date.now()) {
  const orderId = Number(payload.orderId || 0);
  const productId = normalizePlainText(payload.productId, 32);
  const daysOverdue = Number(payload.daysOverdue || 0);
  if (!Number.isInteger(orderId) || orderId <= 0 || !productId || daysOverdue <= 7) {
    return { added: false };
  }
  const id = `shipment-${orderId}-${daysOverdue}`;
  const alerts = await getShipmentAlerts(database);
  if (alerts.some(alert => alert.id === id)) return { added: false, duplicate: true };
  alerts.push({
    id,
    orderId,
    productId,
    productTitle: normalizePlainText(payload.productTitle, 160),
    daysOverdue,
    createdDate: getLocalDateKey(nowMs),
    createdAt: new Date(nowMs).toISOString(),
    closedAt: null,
    autoClosedAt: null
  });
  await saveShipmentAlerts(database, alerts);
  return { added: true, id };
}

async function autoCloseShipmentAlerts(orderId, database = db) {
  const targetOrderId = Number(orderId || 0);
  if (!Number.isInteger(targetOrderId) || targetOrderId <= 0) return { closed: 0 };
  const alerts = await getShipmentAlerts(database);
  let closed = 0;
  const now = new Date().toISOString();
  const next = alerts.map(alert => {
    if (Number(alert.orderId) !== targetOrderId || alert.closedAt || alert.autoClosedAt) return alert;
    closed += 1;
    return { ...alert, autoClosedAt: now };
  });
  if (closed) await saveShipmentAlerts(database, next);
  return { closed };
}

async function getScanJobs(database = db) {
  const rows = await database.getAll(
    `SELECT o.id AS order_id,
            o.order_status,
            o.transaction_url,
            o.bundle_group_id,
            o.tracking_rescan_requested,
            COALESCE((
              SELECT MAX(l.created_at)
              FROM order_status_change_logs l
              WHERE l.order_id = o.id
                AND l.new_status = ?
            ), o.updated_at, o.created_at) AS pending_shipment_since,
            t.product_id,
            p.product_url AS product_url,
            p.product_title AS product_title,
            p.product_type AS product_type,
            p.shipping_fee_text AS shipping_fee_text
     FROM orders o
     INNER JOIN tasks t ON o.task_id = t.id
     LEFT JOIN products p ON p.product_id = t.product_id
     WHERE (o.order_status IN (?, ?, ?)
            OR (o.order_status = ? AND COALESCE(o.tracking_rescan_requested, 0) = 1))
       AND t.status = 'success'
     ORDER BY datetime(COALESCE(o.won_at, o.created_at)) ASC, o.id ASC`,
    [ORDER_STATUS_PENDING_SHIPMENT, ORDER_STATUS_PENDING_SHIPMENT, ORDER_STATUS_WAITING_SHIPPING, ORDER_STATUS_PENDING_BUNDLE, ORDER_STATUS_PENDING_RECEIPT]
  );
  return {
    jobs: rows.map(row => ({
      orderId: row.order_id,
      orderStatus: Number(row.tracking_rescan_requested || 0) === 1 ? ORDER_STATUS_PENDING_SHIPMENT : row.order_status,
      originalOrderStatus: row.order_status,
      trackingRescanRequested: Number(row.tracking_rescan_requested || 0) === 1,
      productId: row.product_id,
      productUrl: row.product_url,
      productTitle: row.product_title,
      productType: row.product_type || '',
      shippingFeeText: row.shipping_fee_text || '',
      bundleGroupId: row.bundle_group_id || '',
      transactionUrl: row.transaction_url || '',
      pendingShipmentSince: row.pending_shipment_since || ''
    })),
    total: rows.length
  };
}

async function recordOrderShipment(database, {
  orderId, shippingCompany, trackingNumber, trackingRescanRequested = false, adminId = null
}) {
  // Only a plugin scan can update an existing shipment through the rescan flag.
  const manual = adminId !== null;
  const beforeRows = await getOrderStatusAuditRows(database, [orderId]);
  const result = await database.query(
    `UPDATE orders
     SET order_status = ?,
         shipping_company = ?,
         tracking_number = ?,
         tracking_rescan_requested = 0,
         shipped_at = COALESCE(shipped_at, CURRENT_TIMESTAMP),
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND (order_status = ? ${manual ? '' : 'OR COALESCE(tracking_rescan_requested, 0) = 1'})`,
    [ORDER_STATUS_PENDING_RECEIPT, shippingCompany || null, trackingNumber, orderId, ORDER_STATUS_PENDING_SHIPMENT]
  );
  if (!result.rowCount) return { updated: 0 };

  await autoCloseShipmentAlerts(orderId, database).catch(() => null);
  await writeOrderStatusAuditLogs(database, beforeRows, {
    status: ORDER_STATUS_PENDING_RECEIPT,
    source: manual ? 'admin_manual_shipment' : 'scan_pending_shipment_shipped',
    metadata: { orderId, shippingCompany, trackingNumber, ...(manual ? { adminId } : {}) }
  }).catch(error => console.warn('[Yahoo Bid] shipment audit failed:', error.message || error));
  try {
    const sheet = trackingRescanRequested
      ? await updatePendingReceiptOrderGoogleSheet(orderId, database)
      : await appendPendingReceiptOrderToGoogleSheet(orderId, database);
    return { updated: result.rowCount, sheet };
  } catch (error) {
    console.warn('[Yahoo Bid] Google Sheet shipment write failed:', error.message || error);
    return { updated: result.rowCount, sheet: { failed: true } };
  }
}

async function updateScanStatus(payload = {}, database = db) {
  const orderId = Number(payload.orderId || 0);
  const shippingFeeText = normalizeShippingFeeText(payload.shippingFeeText);
  const bundleShippingFeeText = normalizeShippingFeeText(payload.bundleShippingFeeText);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    const err = new Error('orderId is required');
    err.statusCode = 400;
    throw err;
  }
  if (payload.cancelled === true) {
    const beforeRows = await getOrderStatusAuditRows(database, [orderId]);
    const result = await database.query(
      `UPDATE orders
       SET order_status = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?
          AND order_status IN (?, ?)`,
      [ORDER_STATUS_CANCELLED, orderId, ORDER_STATUS_PENDING_SHIPMENT, ORDER_STATUS_WAITING_SHIPPING]
    );
    if (result.rowCount) {
      await autoCloseShipmentAlerts(orderId, database).catch(() => null);
      const cancelledFromWaitingShipping = beforeRows.some(row => row.old_status === ORDER_STATUS_WAITING_SHIPPING);
      await writeOrderStatusAuditLogs(database, beforeRows, {
        status: ORDER_STATUS_CANCELLED,
        source: cancelledFromWaitingShipping ? 'scan_waiting_shipping_cancelled' : 'scan_pending_shipment_cancelled',
        metadata: { orderId }
      }).catch(() => null);
    }
    return { updated: result.rowCount || 0, cancelled: true };
  }
  if (payload.shipped === true) {
    const shippingCompany = normalizeShippingCompany(payload.shippingCompany);
    const trackingNumber = normalizePlainText(payload.trackingNumber);
    const trackingRescanRequested = payload.trackingRescanRequested === true;
    if (!trackingNumber) {
      const err = new Error('valid trackingNumber is required');
      err.statusCode = 400;
      throw err;
    }
    const { updated } = await recordOrderShipment(database, {
      orderId, shippingCompany, trackingNumber, trackingRescanRequested
    });
    return { updated, shipped: true, shippingCompany, trackingNumber, trackingRescanRequested };
  }
  if (payload.pendingShipment === true) {
    const daysOverdue = Number(payload.daysOverdue || 0);
    const alertResult = await addPendingShipmentAlert({
      orderId,
      productId: payload.productId,
      productTitle: payload.productTitle,
      daysOverdue
    }, database).catch(() => ({ added: false }));
    return { updated: 0, pendingShipment: true, daysOverdue, alert: alertResult };
  }
  if (payload.bundleRejected === true) {
    const beforeRows = typeof database.getAll === 'function'
      ? await database.getAll(
        `SELECT o.id AS order_id, o.order_status AS old_status, t.product_id
         FROM orders o
         INNER JOIN tasks t ON o.task_id = t.id
         WHERE o.bundle_group_id = (
           SELECT bundle_group_id FROM orders WHERE id = ?
         )
           AND o.bundle_group_id IS NOT NULL`,
        [orderId]
      )
      : [];
    const result = await database.query(
      `UPDATE orders
       SET order_status = NULL,
           bundle_group_id = NULL,
           bundle_shipping_fee_text = NULL,
           transaction_start_error = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE bundle_group_id = (
         SELECT bundle_group_id FROM orders WHERE id = ?
       )
         AND bundle_group_id IS NOT NULL`,
      [orderId]
    );
    if (result.rowCount) {
      await writeOrderStatusAuditLogs(database, beforeRows, {
        status: null,
        source: 'scan_bundle_rejected',
        metadata: { orderId }
      }).catch(() => null);
    }
    return { updated: result.rowCount || 0, bundleRejected: true };
  }
  if (bundleShippingFeeText) {
    const beforeRows = typeof database.getAll === 'function'
      ? await database.getAll(
        `SELECT o.id AS order_id, o.order_status AS old_status, t.product_id
         FROM orders o
         INNER JOIN tasks t ON o.task_id = t.id
         WHERE o.bundle_group_id = (
           SELECT bundle_group_id FROM orders WHERE id = ?
         )
           AND o.bundle_group_id IS NOT NULL
           AND o.order_status = ?`,
        [orderId, ORDER_STATUS_PENDING_BUNDLE]
      )
      : [];
    const result = await database.query(
      `UPDATE orders
       SET bundle_shipping_fee_text = CASE WHEN id = ? THEN ? ELSE ? END,
           order_status = CASE WHEN id = ? THEN ? ELSE ? END,
           updated_at = CURRENT_TIMESTAMP
       WHERE bundle_group_id = (
         SELECT bundle_group_id FROM orders WHERE id = ?
       )
         AND bundle_group_id IS NOT NULL
         AND order_status = ?`,
      [
        orderId,
        bundleShippingFeeText,
        '0円',
        orderId,
        ORDER_STATUS_PENDING_PAYMENT,
        ORDER_STATUS_BUNDLE_COMPLETED,
        orderId,
        ORDER_STATUS_PENDING_BUNDLE
      ]
    );
    if (result.rowCount) {
      const statusesByOrderId = Object.fromEntries(
        beforeRows.map(row => [
          row.order_id,
          Number(row.order_id) === orderId ? ORDER_STATUS_PENDING_PAYMENT : ORDER_STATUS_BUNDLE_COMPLETED
        ])
      );
      await writeOrderStatusAuditLogs(database, beforeRows, {
        statusesByOrderId,
        source: 'scan_bundle_shipping',
        metadata: { orderId, bundleShippingFeeText }
      }).catch(() => null);
    }
    return { updated: result.rowCount || 0, bundleShippingFeeText };
  }
  if (payload.pending === true) {
    const beforeRows = await getOrderStatusAuditRows(database, [orderId]);
    const result = await database.query(
      `UPDATE orders
       SET order_status = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [ORDER_STATUS_WAITING_SHIPPING, orderId]
    );
    if (result.rowCount) {
      await writeOrderStatusAuditLogs(database, beforeRows, {
        status: ORDER_STATUS_WAITING_SHIPPING,
        source: 'scan_waiting_shipping_pending',
        metadata: { orderId }
      }).catch(() => null);
    }
    return { updated: result.rowCount || 0, pending: true };
  }
  if (!shippingFeeText) {
    const err = new Error('valid shippingFeeText is required');
    err.statusCode = 400;
    throw err;
  }

  const taskSnapshot = typeof database.getOne === 'function'
    ? await database.getOne(
      `SELECT t.product_id,
              p.product_url AS product_url,
              p.product_title AS product_title,
              p.product_image_url AS product_image_url,
              p.current_price AS current_price,
              p.buyout_price AS buyout_price,
              p.bid_count AS bid_count,
              p.tax_type AS tax_type,
              p.product_type AS product_type,
              p.end_time AS end_time
       FROM tasks t
       INNER JOIN orders o ON o.task_id = t.id
       LEFT JOIN products p ON p.product_id = t.product_id
       WHERE o.id = ?
         AND o.order_status = ?
       LIMIT 1`,
      [orderId, ORDER_STATUS_WAITING_SHIPPING]
    )
    : null;

  if (taskSnapshot?.product_id) {
    await upsertProductSnapshot(database, {
      ...taskSnapshot,
      shipping_fee_text: shippingFeeText
    }, { source: 'fetch' });
  }
  const beforeRows = await getOrderStatusAuditRows(database, [orderId]);
  const result = await database.query(
    `UPDATE orders
     SET order_status = ?,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND order_status = ?`,
    [ORDER_STATUS_PENDING_PAYMENT, orderId, ORDER_STATUS_WAITING_SHIPPING]
  );
  if (result.rowCount) {
    await writeOrderStatusAuditLogs(database, beforeRows, {
      status: ORDER_STATUS_PENDING_PAYMENT,
      source: 'scan_waiting_shipping_resolved',
      metadata: { orderId, shippingFeeText }
    }).catch(() => null);
  }
  return { updated: result.rowCount || 0, shippingFeeText };
}

function parsePositiveInt(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const intValue = Math.floor(parsed);
  return intValue > 0 ? intValue : fallback;
}

function randomIntInclusive(min, max, randomFn = Math.random) {
  const low = Math.ceil(Number(min));
  const high = Math.floor(Number(max));
  if (!Number.isFinite(low) || !Number.isFinite(high)) return 0;
  if (high <= low) return low;
  const raw = Number(randomFn());
  const randomValue = Number.isFinite(raw) ? Math.min(0.999999999, Math.max(0, raw)) : Math.random();
  return low + Math.floor(randomValue * (high - low + 1));
}

function getPaymentJobLimitRange(values = {}) {
  const legacyLimit = parsePositiveInt(values.payment_job_limit, DEFAULT_PAYMENT_JOB_LIMIT);
  const minValue = parsePositiveInt(values.payment_job_limit_min, legacyLimit);
  const maxValue = parsePositiveInt(values.payment_job_limit_max, legacyLimit);
  return {
    min: Math.min(minValue, maxValue),
    max: Math.max(minValue, maxValue)
  };
}

function normalizeReceiptColorConfig(value, fallback = DEFAULT_CONFIRM_RECEIPT_COLOR) {
  const text = String(value || '').trim().toLowerCase();
  const hex = text.startsWith('#') ? text : `#${text}`;
  return /^#[0-9a-f]{6}$/.test(hex) ? hex : fallback;
}

function waitMs(ms) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

async function getConfirmReceiptJobs(database = db, options = {}) {
  const configRows = await database.getAll(
    "SELECT key, value FROM config WHERE key IN ('confirm_receipt_color')"
  );
  const values = Object.fromEntries((configRows || []).map(row => [row.key, row.value]));
  const colorHex = normalizeReceiptColorConfig(values.confirm_receipt_color || DEFAULT_CONFIRM_RECEIPT_COLOR);
  const rows = await database.getAll(
    `SELECT o.id AS order_id,
            o.order_status,
            o.transaction_url,
            o.bundle_group_id,
            t.product_id,
            p.product_url AS product_url,
            p.product_title AS product_title,
            p.product_type AS product_type
     FROM orders o
     INNER JOIN tasks t ON o.task_id = t.id
     LEFT JOIN products p ON p.product_id = t.product_id
     WHERE o.order_status IN (?, ?, ?)
       AND t.status = 'success'
     ORDER BY datetime(COALESCE(o.won_at, o.created_at)) ASC, o.id ASC`,
    [ORDER_STATUS_PENDING_RECEIPT, ORDER_STATUS_PENDING_PAYMENT, ORDER_STATUS_PENDING_SETTLEMENT]
  );
  const receiptIds = rows.filter(row => row.order_status === ORDER_STATUS_PENDING_RECEIPT).map(row => row.product_id);
  const packingNumbers = new Map();
  let sheetMatches = {};
  if (receiptIds.length) {
    try {
      if (!options.findRowsByProductIdsWithAnyColor) await applyGoogleSheetsConfigFromDb(database);
      const resolver = options.findRowsByProductIdsWithAnyColor || findRowsByProductIdsWithAnyColor;
      sheetMatches = await resolver(receiptIds, colorHex, { packingNumbers });
    } catch (error) {
      const sheetQueryError = new Error(`Google 表格查询失败：商品ID ${receiptIds[0]}，原因：${error.message || String(error)}`);
      sheetQueryError.statusCode = error.googleSheetsTimeout ? 504 : (error.googleSheetsStatus === 429 ? 429 : 502);
      sheetQueryError.productId = receiptIds[0];
      sheetQueryError.googleSheetsTimeout = error.googleSheetsTimeout === true;
      throw sheetQueryError;
    }
  }
  const jobs = [];
  for (const row of rows) {
    const orderStatus = row.order_status || '';
    const isReceiptJob = orderStatus === ORDER_STATUS_PENDING_RECEIPT;
    let sheetMatched = !isReceiptJob;
    let sheetError = '';
    if (isReceiptJob) {
      sheetMatched = sheetMatches[row.product_id]?.matched === true;
    }
    if (!sheetMatched) continue;
    if (!isReceiptJob && !row.transaction_url) continue;
    jobs.push({
      orderId: row.order_id,
      orderStatus,
      productId: row.product_id,
      productUrl: row.product_url,
      productTitle: row.product_title,
      productType: row.product_type || '',
      transactionUrl: row.transaction_url || '',
      bundleGroupId: row.bundle_group_id || '',
      receiptColor: colorHex,
      jobType: isReceiptJob ? 'confirm_receipt' : 'cancel_check',
      sheetMatched: true,
      sheetError
    });
  }
  await packing.receiptCandidates(database, jobs, packingNumbers)
    .catch(error => console.warn('[Packing] 获取装箱商品失败', error.message));
  return {
    jobs,
    total: jobs.length,
    scanned: rows.length,
    receiptColor: colorHex
  };
}

async function updateConfirmReceiptStatus(payload = {}, database = db) {
  if (payload.empty === true) {
    await saveConfigValue(database, 'confirm_receipt_requested', '0');
    await saveConfigValue(database, 'confirm_receipt_alert_message', '');
    return { confirmReceiptRequested: 0 };
  }
  const error = String(payload.error || '').trim();
  if (error) {
    await saveConfigValue(database, 'confirm_receipt_requested', '0');
    await saveConfigValue(database, 'confirm_receipt_alert_message', `确认收货失败：商品ID ${String(payload.productId || '-')}，原因：${error}`);
    return { confirmReceiptRequested: 0 };
  }
  const orderId = Number(payload.orderId || 0);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    const err = new Error('orderId is required');
    err.statusCode = 400;
    throw err;
  }
  const status = String(payload.status || '').trim();
  if (status === 'cancelled') {
    const beforeRows = await getOrderStatusAuditRows(database, [orderId]);
    const result = await database.query(
      `UPDATE orders
       SET order_status = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?
         AND order_status IN (?, ?, ?)`,
      [
        ORDER_STATUS_CANCELLED,
        orderId,
        ORDER_STATUS_PENDING_PAYMENT,
        ORDER_STATUS_PENDING_SETTLEMENT,
        ORDER_STATUS_PENDING_RECEIPT
      ]
    );
    if (result.rowCount) {
      await saveConfigValue(database, 'confirm_receipt_alert_message', '');
      await writeOrderStatusAuditLogs(database, beforeRows, {
        status: ORDER_STATUS_CANCELLED,
        source: 'confirm_receipt_cancel_check',
        metadata: { orderId, productId: payload.productId || '' }
      }).catch(() => null);
    }
    return { updated: result.rowCount || 0, cancelled: true };
  }
  if (status === ORDER_STATUS_PENDING_SHIPMENT || status === 'pending_shipment') {
    const beforeRows = await getOrderStatusAuditRows(database, [orderId]);
    const result = await database.query(
      `UPDATE orders
       SET order_status = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?
         AND order_status IN (?, ?)`,
      [
        ORDER_STATUS_PENDING_SHIPMENT,
        orderId,
        ORDER_STATUS_PENDING_PAYMENT,
        ORDER_STATUS_PENDING_SETTLEMENT
      ]
    );
    if (result.rowCount) {
      await saveConfigValue(database, 'confirm_receipt_alert_message', '');
      await writeOrderStatusAuditLogs(database, beforeRows, {
        status: ORDER_STATUS_PENDING_SHIPMENT,
        source: 'confirm_receipt_paid_or_shipped_check',
        metadata: { orderId, productId: payload.productId || '' }
      }).catch(() => null);
    }
    return { updated: result.rowCount || 0, pendingShipment: true };
  }
  if (status !== 'success' && status !== 'already_completed') {
    const err = new Error('valid confirm receipt status is required');
    err.statusCode = 400;
    throw err;
  }
  const bundleGroupId = String(payload.bundleGroupId || '').trim();
  let beforeRows = [];
  let result;
  if (bundleGroupId) {
    beforeRows = typeof database.getAll === 'function'
      ? await database.getAll(
        `SELECT o.id AS order_id, o.order_status AS old_status, t.product_id
         FROM orders o
         INNER JOIN tasks t ON o.task_id = t.id
         WHERE o.bundle_group_id = ?
           AND o.order_status IN (?, ?)`,
        [bundleGroupId, ORDER_STATUS_PENDING_RECEIPT, ORDER_STATUS_BUNDLE_COMPLETED]
      )
      : [];
    result = await database.query(
      `UPDATE orders
       SET order_status = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE bundle_group_id = ?
         AND order_status IN (?, ?)`,
      [ORDER_STATUS_COMPLETED, bundleGroupId, ORDER_STATUS_PENDING_RECEIPT, ORDER_STATUS_BUNDLE_COMPLETED]
    );
  } else {
    beforeRows = await getOrderStatusAuditRows(database, [orderId]);
    result = await database.query(
      `UPDATE orders
       SET order_status = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?
         AND order_status = ?`,
      [ORDER_STATUS_COMPLETED, orderId, ORDER_STATUS_PENDING_RECEIPT]
    );
  }
  if (result.rowCount) {
    if (payload.claim_token && database.raw) {
      try {
        packing.completeReceipt(database.raw, accountScope.accountId(), orderId, payload.claim_token, beforeRows);
      } catch (error) {
        console.warn('[Packing] 自动装箱失败，请在查询订单中核对箱号', orderId, error.message);
      }
    }
    await saveConfigValue(database, 'confirm_receipt_alert_message', '');
    await writeOrderStatusAuditLogs(database, beforeRows, {
      status: ORDER_STATUS_COMPLETED,
      source: 'confirm_receipt_status',
      metadata: { orderId, bundleGroupId, status }
    }).catch(() => null);
  }
  return { updated: result.rowCount || 0 };
}

async function getPaymentJobs(database = db, options = {}) {
  const configRows = await database.getAll(
    "SELECT key, value FROM config WHERE key IN ('payment_job_limit', 'payment_job_limit_min', 'payment_job_limit_max')"
  );
  const values = Object.fromEntries((configRows || []).map(row => [row.key, row.value]));
  const range = getPaymentJobLimitRange(values);
  const limit = randomIntInclusive(range.min, range.max, options.random || Math.random);
  const rows = await database.getAll(
    `SELECT o.id AS order_id,
            o.transaction_url,
            o.total_amount_cny,
            o.final_price,
            CASE
              WHEN COALESCE(o.bundle_group_id, '') <> '' THEN COALESCE((
                SELECT SUM(og.final_price)
                FROM orders og
                INNER JOIN tasks tg ON og.task_id = tg.id
                WHERE og.bundle_group_id = o.bundle_group_id
                  AND og.order_status IN (?, ?)
                  AND tg.status = 'success'
              ), o.final_price)
              ELSE o.final_price
            END AS payment_final_price,
            o.bundle_shipping_fee_text,
            o.payment_shipping_mode,
            o.payment_shipping_fee_jpy,
            o.bundle_group_id,
            t.product_id,
            p.product_url AS product_url,
            p.product_title AS product_title,
            p.product_type AS product_type,
            p.shipping_fee_text AS shipping_fee_text
     FROM orders o
     INNER JOIN tasks t ON o.task_id = t.id
     LEFT JOIN products p ON p.product_id = t.product_id
     WHERE o.order_status = ?
       AND o.total_amount_cny IS NOT NULL
       AND t.status = 'success'
       AND p.product_type IN ('normal','store')
     ORDER BY datetime(COALESCE(o.won_at, o.created_at)) ASC, o.id ASC
     LIMIT ?`,
    [ORDER_STATUS_PENDING_SETTLEMENT, ORDER_STATUS_BUNDLE_COMPLETED, ORDER_STATUS_PENDING_SETTLEMENT, limit]
  );
  return {
    jobs: rows.filter(row => !isFleamarketProduct(row)).map(row => ({
      orderId: row.order_id,
      productId: row.product_id,
      productUrl: row.product_url,
      productTitle: row.product_title,
      productType: row.product_type || '',
      transactionUrl: row.transaction_url || '',
      payableCny: row.total_amount_cny,
      finalPrice: row.final_price,
      paymentFinalPrice: row.payment_final_price,
      paymentShippingMode: row.payment_shipping_mode || '',
      paymentShippingFeeJpy: row.payment_shipping_fee_jpy,
      effectiveShippingFeeText: getEffectiveShippingFeeText(row),
      bundleGroupId: row.bundle_group_id || ''
    })),
    total: rows.filter(row => ['normal','store'].includes(getStoredProductType(row))).length,
    limit,
    limitMin: range.min,
    limitMax: range.max
  };
}

async function savePaymentConfigValue(database, key, value) {
  await database.query(
    `INSERT OR REPLACE INTO config (key, value, updated_at)
     VALUES (?, ?, CURRENT_TIMESTAMP)`,
    [key, String(value)]
  );
}

function getPaymentActionLabel(errorText) {
  const match = String(errorText || '').match(/(?:^|;\s*)action=([^;]+)/i);
  const action = match ? match[1].trim().toLowerCase() : '';
  if (!action) return '';
  if (action.includes('review')) return '确认付款';
  if (action.includes('final')) return '提交支付';
  if (action.includes('shipping')) return '选择运费';
  if (action.includes('transaction')) return '填写交易信息';
  if (action.includes('payment') || action.includes('purchase')) return '进入付款流程';
  return '';
}

function summarizePaymentError(errorText) {
  const text = String(errorText || '').replace(/\s+/g, ' ').trim();
  if (!text) return '付款失败';

  const actionLabel = getPaymentActionLabel(text);
  if (/payment next page did not appear/i.test(text)) {
    return actionLabel ? `${actionLabel}后页面未跳转` : '点击确认后页面未跳转';
  }
  if (/payment completion page did not appear/i.test(text)) return '提交支付后未出现完成页';
  if (/store confirmation change button not found/i.test(text)) return '店铺确认事项：未找到変更按钮';
  if (/store confirmation apply button not found/i.test(text)) return '店铺确认事项：未找到変更する按钮';
  if (/store confirmation edit page did not appear/i.test(text)) return '店铺确认事项：点击変更后未进入编辑页';
  if (/store confirmation review page did not return/i.test(text)) return '店铺确认事项：点击変更する后未返回付款确认页';
  if (/store confirmation .*click point not found/i.test(text)) return '店铺确认事项：未找到真实点击位置';
  if (/store payment shipping change page did not appear/i.test(text)) return '店铺配送方法：点击変更后未进入运费选择页';
  if (/store payment shipping option selection was not applied/i.test(text)) return '店铺配送方法：目标运费选择未生效';
  if (/store payment shipping review page did not return with expected amount/i.test(text)) return '店铺配送方法：点击変更する后应付金额未更新';
  if (/payment expected amount unavailable/i.test(text)) return '未识别到页面应付金额';
  const amountMismatch = text.match(/payment amount mismatch:\s*expected\s*([^,;]+),\s*found\s*([^,;]+)/i);
  if (amountMismatch) return `付款金额不一致（应付 ${amountMismatch[1].trim()}，页面 ${amountMismatch[2].trim()}）`;
  if (/payment amount mismatch/i.test(text)) return '付款金额不一致';
  if (/payment review button not found/i.test(text)) return '未找到付款确认按钮';
  if (/payment finalize button not found/i.test(text)) return '未找到最终支付按钮';
  if (/shipping option .* not selectable/i.test(text)) return '未能选择匹配的运费选项';
  if (/transaction info input flow failed/i.test(text)) return '交易信息输入流程失败';
  if (/button not found/i.test(text)) return actionLabel ? `${actionLabel}按钮未找到` : '页面按钮未找到';

  const compact = text
    .replace(/;\s*(?:url|controls|candidates|rect|html|body|pageSample|visibleState|options|stateSummary|candidateSummary)=.*$/i, '')
    .replace(/(?:^|;\s*)(?:synthetic|trusted)=[^;]*/gi, '')
    .replace(/(?:^|;\s*)action=([^;]+)/i, (_match, action) => {
      const label = getPaymentActionLabel(`action=${action}`);
      return label ? `${label}：` : '';
    })
    .replace(/[;；]\s*/g, '，')
    .replace(/，+/g, '，')
    .replace(/^，|，$/g, '')
    .trim();

  if (!compact) return '付款失败';
  return compact.length > 60 ? `${compact.slice(0, 60)}...` : compact;
}

async function updatePaymentStatus(payload = {}, database = db) {
  if (payload.empty === true) {
    await savePaymentConfigValue(database, 'payment_requested', '0');
    return { paymentRequested: 0 };
  }

  const error = String(payload.error || '').trim();
  if (error) {
    const productId = String(payload.productId || '').trim() || '-';
    const reason = summarizePaymentError(error);
    await savePaymentConfigValue(database, 'payment_requested', '0');
    await savePaymentConfigValue(database, 'payment_alert_message', `付款失败：商品ID ${productId}，原因：${reason}`);
    await savePluginDiagnostic(database, {
      type: 'payment',
      level: 'error',
      productId,
      orderId: payload.orderId,
      action: payload.action || '',
      method: payload.method || '',
      message: error,
      diagnostics: payload.diagnostics || error,
      url: payload.url || ''
    }).catch(() => null);
    return { paymentRequested: 0 };
  }

  const orderId = Number(payload.orderId || 0);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    const err = new Error('orderId is required');
    err.statusCode = 400;
    throw err;
  }
  const paymentStatus = String(payload.status || '').trim();
  if (paymentStatus === 'cancelled') {
    const beforeRows = await getOrderStatusAuditRows(database, [orderId]);
    const result = await database.query(
      `UPDATE orders
       SET order_status = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?
         AND order_status IN (?, ?, ?)`,
      [
        ORDER_STATUS_CANCELLED,
        orderId,
        ORDER_STATUS_PENDING_PAYMENT,
        ORDER_STATUS_PENDING_SETTLEMENT,
        ORDER_STATUS_PENDING_RECEIPT
      ]
    );
    if (result.rowCount) {
      await savePaymentConfigValue(database, 'payment_alert_message', '');
      await writeOrderStatusAuditLogs(database, beforeRows, {
        status: ORDER_STATUS_CANCELLED,
        source: 'payment_cancelled_page',
        metadata: { orderId, productId: payload.productId || '' }
      }).catch(() => null);
    }
    return { updated: result.rowCount || 0, cancelled: true };
  }
  const isSuccessfulPayment = paymentStatus === 'success'
    || paymentStatus === 'already_paid'
    || payload.alreadyPaid === true;
  if (!isSuccessfulPayment) {
    const err = new Error('valid payment status is required');
    err.statusCode = 400;
    throw err;
  }
  const beforeRows = await getOrderStatusAuditRows(database, [orderId]);
  const result = await database.query(
    `UPDATE orders
     SET order_status = 'pending_shipment',
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND order_status = 'pending_settlement'`,
    [orderId]
  );
  if (result.rowCount) {
    await writeOrderStatusAuditLogs(database, beforeRows, {
      status: ORDER_STATUS_PENDING_SHIPMENT,
      source: 'payment_status',
      metadata: {
        paymentStatus,
        alreadyPaid: payload.alreadyPaid === true
      }
    }).catch(() => null);
  }
  return { updated: result.rowCount || 0 };
}

router.post('/bidding/sync', async (req, res) => {
  const incomingItems = req.body?.items || req.body?.bidding || [];
  const result = await syncBiddingItems(incomingItems);
  await db.query(
    `INSERT OR REPLACE INTO config (key, value, updated_at)
     VALUES ('last_bidding_sync_count', ?, CURRENT_TIMESTAMP)`,
    [String(Array.isArray(incomingItems) ? incomingItems.length : 0)]
  );
  await setYahooLoginStatus('ok');
  res.json({ success: true, ...result });
});

router.post('/orders/sync', async (req, res) => {
  try {
  const orders = Array.isArray(req.body?.orders) ? req.body.orders : [];
  const result = await syncYahooWonOrders(orders, db);
  await setYahooLoginStatus('ok');
  res.json({ success: true, ...result });
  } catch(error) { res.status(error.statusCode || 500).json({error:error.message}); }
});

router.post('/diagnostics', async (req, res) => {
  try {
    const result = await savePluginDiagnostic(db, req.body || {});
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, error: error.message || 'diagnostic save failed' });
  }
});

router.get('/diagnostics', async (req, res) => {
  try {
    const result = await getPluginDiagnostics(db, req.query || {});
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, error: error.message || 'diagnostic query failed' });
  }
});

router.get('/transaction-start/jobs', async (req, res) => {
  const config = await getIdleActionConfig();
  const includeAfterCutoff = req.query?.includeAfterCutoff === '1';
  const result = await getTransactionStartJobs(db, {
    includeAfterCutoff,
    transactionStartHour: config.transactionStartHour
  });
  await saveTransactionStartRunLog(db, {
    source: includeAfterCutoff ? 'manual' : 'auto',
    includeAfterCutoff,
    total: result.total,
    storeUpdated: result.storeUpdated,
    missingTransactionUrl: result.missingTransactionUrl,
    jobs: result.logJobs || result.jobs
  }).catch(() => null);
  res.json({ success: true, ...result });
});

router.post('/transaction-start/eligibility', async (req, res) => {
  try {
    res.json({ success: true, ...(await checkTransactionStartEligibility(db, req.body || {})) });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || '交易开始状态检查失败' });
  }
});

router.post('/transaction-start/status', async (req, res) => {
  try {
    const result = await updateTransactionStartStatus(req.body || {});
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'update failed' });
  }
});

router.get('/scan/jobs', async (req, res) => {
  const result = await getScanJobs(db);
  res.json({ success: true, ...result });
});

router.get('/manual-order-import/jobs', async (req, res) => {
  try {
    const result = await getManualOrderImportJob(db);
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'manual import jobs failed' });
  }
});

router.post('/manual-order-import/status', async (req, res) => {
  try {
    const result = await updateManualOrderImportStatus(req.body || {}, db);
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'manual import update failed' });
  }
});

const shippingJobs = require('../services/shippingJobs');
const shippingHttp = require('./shipping');
router.post('/shipping/status', shippingHttp.endpoint(req =>
  shippingJobs.update(db.raw, accountScope.context(), req.body)));
router.post('/shipping/:id/pdf', shippingHttp.pdfBody, shippingHttp.endpoint(req =>
  shippingJobs.upload(db.raw, accountScope.context(), Number(req.params.id), req.get('X-Yahoo-Claim'),req.query.tracking,req.body)));

router.get('/yahoo-messages/jobs', async (req, res) => {
  try {
    // Earlier workers require explicit category and payment fields and would overwrite postal defaults.
    const canShip = req.query.shipping === '1' && req.query.postalDefaults === '1';
    const claimShipment = () => shippingJobs.claim(db.raw, {
      ...accountScope.context(), supportsDispatchDate: req.query.dispatchDate === '1'
    });
    if (canShip && req.query.preferShipping === '1') {
      const job = claimShipment();
      if (job) return res.json({success:true,jobs:[job]});
    }
    const includeNegotiation = req.query.includeNegotiation === '1';
    const includePriceCheck = req.query.includePriceCheck === '1';
    const includeFleamarket = includeNegotiation || includePriceCheck;
    const preferFleamarket = req.query.preferNegotiation === '1';
    const claimFleamarketJob = () =>
      (includePriceCheck && fleamarketPriceCheck.claim(db.raw, accountScope.context())) ||
      (includeNegotiation && fleamarketNegotiation.claim(db.raw, accountScope.context()));
    if (includeFleamarket && preferFleamarket) {
      const job = claimFleamarketJob();
      if (job) return res.json({ success: true, jobs: [job] });
    }
    const result = await getYahooMessageJobs(db, includeFleamarket ? 1 : req.query.limit || 3);
    if (includeFleamarket && !result.jobs.length && !preferFleamarket) {
      const job = claimFleamarketJob();
      if (job) return res.json({ success: true, jobs: [job] });
    }
    if (canShip && !result.jobs.length && req.query.preferShipping !== '1') {
      const job = claimShipment();
      if (job) return res.json({success:true,jobs:[job]});
    }
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'message jobs failed' });
  }
});

router.post('/fleamarket-price-check/status', (req, res) => {
  try {
    res.json(fleamarketPriceCheck.update(db.raw, accountScope.context(), req.body || {}));
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});

router.post('/fleamarket-negotiation/status', (req, res) => {
  try {
    res.json(fleamarketNegotiation.update(db.raw, accountScope.context(), req.body || {}));
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});

router.post('/yahoo-messages/status', async (req, res) => {
  try {
    const result = await updateYahooMessageStatus(req.body || {}, db);
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'message status update failed' });
  }
});

router.post('/scan/status', async (req, res) => {
  try {
    const result = await updateScanStatus(req.body || {});
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'scan update failed' });
  }
});

router.get('/confirm-receipt/jobs', async (req, res) => {
  try {
    const result = await getConfirmReceiptJobs(db);
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || 'confirm receipt jobs failed',
      productId: error.productId || '',
      timeout: error.googleSheetsTimeout === true
    });
  }
});

router.post('/confirm-receipt/status', async (req, res) => {
  try {
    const result = await updateConfirmReceiptStatus(req.body || {});
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'confirm receipt update failed' });
  }
});

router.get('/payment/jobs', async (req, res) => {
  const config = await getIdleActionConfig();
  const result = await getPaymentJobs(db);
  res.json({
    success: true,
    paymentPageStaySeconds: config.paymentPageStaySeconds,
    ...result
  });
});

router.post('/payment/status', async (req, res) => {
  try {
    const result = await updatePaymentStatus(req.body || {});
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'payment update failed' });
  }
});

router.post('/manual-captcha/challenge', async (req, res) => {
  try {
    const challenge = await saveCaptchaChallenge(db, req.body || {});
    res.json({ success: true, challenge: { ...challenge, imageDataUrl: challenge.imageDataUrl } });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'captcha challenge failed' });
  }
});

router.get('/manual-captcha/answer/:id', async (req, res) => {
  const challenge = await getCaptchaChallenge(db);
  if (!challenge || challenge.id !== String(req.params.id || '')) {
    return res.json({ success: true, found: false, answered: false });
  }
  res.json({
    success: true,
    found: true,
    answered: !!challenge.answer,
    answer: challenge.answer || ''
  });
});

router.get('/manual-captcha/current', async (req, res) => {
  const challenge = await getCaptchaChallenge(db);
  if (!challenge) {
    return res.json({ success: true, found: false, answered: false });
  }
  res.json({
    success: true,
    found: true,
    id: challenge.id,
    type: challenge.type || 'captcha',
    phase: challenge.phase || '',
    message: challenge.message || '',
    tabId: challenge.tabId || null,
    answered: !!challenge.answer,
    answer: challenge.answer || '',
    pageUrl: challenge.pageUrl || '',
    productId: challenge.productId || '',
    source: challenge.source || '',
    createdAt: challenge.createdAt || '',
    answeredAt: challenge.answeredAt || ''
  });
});

router.post('/manual-captcha/email/claim', async (req, res) => {
  try {
    const result = await claimEmailVerification(db, req.body || {});
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'email verification claim failed' });
  }
});

router.post('/manual-captcha/close', async (req, res) => {
  const result = await closeCaptchaChallenge(db, req.body?.id || '');
  res.json({ success: true, ...result });
});

router.post('/manual-passkey/select', async (req,res) => {
  try {
    foreground.check(db.raw,req.body?.foreground_token);
    const expectedTitle = `GDAIPAI-${accountScope.accountId()}-${accountScope.context()?.instanceId}-PASSKEY`;
    if (req.body?.windowTitle !== expectedTitle) throw yahooAccounts.fail('通行密钥窗口账号标识不匹配');
    const result = await selectGooglePasskey({windowTitle:expectedTitle,deadline:Math.min(Number(req.body?.deadline) || Date.now()+8000,Date.now()+8000),previousDialogId:String(req.body?.previousDialogId || '').slice(0,300)});
    res.json(result);
  } catch (error) { res.status(error.statusCode || 500).json({success:false,error:error.message || 'Google 通行密钥选择失败，请人工处理'}); }
});

router.post('/manual-passkey/pin-probe', async (req, res) => {
  try {
    foreground.check(db.raw, req.body?.foreground_token);
    const windowTitle = `GDAIPAI-${accountScope.accountId()}-${accountScope.context()?.instanceId}-PASSKEY`;
    if (req.body?.windowTitle !== windowTitle) throw yahooAccounts.fail('通行密钥窗口账号标识不匹配');
    const state = await selectGooglePasskey({ windowTitle, probeOnly: true });
    res.json({ success: true, pinDetected: state.pinDetected === true });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, error: error.message });
  }
});

router.post('/manual-pin/type', async (req, res) => {
  try {
    foreground.check(db.raw,req.body?.foreground_token);
    if(!String(req.body?.windowTitle || '').startsWith(`GDAIPAI-${accountScope.accountId()}-`)) throw yahooAccounts.fail('PIN 窗口账号标识不匹配');
    const result = await typeManualPinWithSystemKeyboard(req.body?.pin || req.body?.answer || '', {
      windowTitle: req.body?.windowTitle || req.body?.title || '',strictWindow:true
    });
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || 'manual PIN system keyboard input failed'
    });
  }
});

router.post('/yahoo-login/status', async (req, res) => {
  const status = req.body?.status === 'ok' ? 'ok' : 'failed';
  const message = req.body?.message || (status === 'ok' ? '' : '需要登录 Yahoo');
  await setYahooLoginStatus(status, message);
  res.json({ success: true });
});

function buildPluginTaskSnapshotUpdate(payload = {}) {
  return {
    product_title: payload.product_title,
    product_image_url: payload.product_image_url,
    current_price: payload.current_price,
    end_time: payload.end_time
  };
}

router.patch('/task/:id/snapshot', async (req, res) => {
  const { status } = req.body || {};
  // The plugin finishes expired pages through this endpoint before reporting status.
  // Store its known reason atomically; the later duplicate status report stays fenced.
  const pageEndMs = Date.parse(req.body?.end_time || '');
  const endedReason = status === 'failed' && Number.isFinite(pageEndMs) && pageEndMs <= Date.now()
    ? ENDED_REASON : null;
  const result = await db.query(
    `UPDATE tasks
     SET status = COALESCE(?, status),
         error_msg = CASE WHEN COALESCE(error_msg, '') = '' AND ? IS NOT NULL THEN ? ELSE error_msg END,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND status = 'processing'
       AND execution_unknown = 0
       AND NOT EXISTS (SELECT 1 FROM orders won WHERE won.task_id=tasks.id OR (won.product_id=tasks.product_id AND won.account_id=tasks.account_id))`,
    [
      status || null,
      endedReason,
      endedReason,
      req.params.id
    ]
  );
  if (!result.rowCount) return res.status(409).json({error:'任务已结束本次执行，拒绝迟到回写'});
  const task = await db.getOne(
    `SELECT id, product_id
     FROM tasks
     WHERE id = ?`,
    [req.params.id]
  );
  if (task) {
    await upsertProductSnapshot(db, {
      product_id: task.product_id,
      ...buildPluginTaskSnapshotUpdate(req.body || {})
    }, { source: 'plugin' });
  }
  await processPendingFollowupTasks();
  res.json({ success: true });
});

// GET /api/plugin/config - get plugin config
router.get('/config', async (req, res) => {
  const intervalMs = await db.getOne("SELECT value FROM config WHERE key = 'worker_interval_ms'");
  const rate = await db.getOne("SELECT rate FROM exchange_config ORDER BY updated_at DESC LIMIT 1");
  const multiBidConfig = await getMultiBidConfig();
  res.json({
    workerIntervalMs: parseInt(intervalMs?.value || '10000'),
    jpyToCnyRate: parseFloat(rate?.rate || '0.049'),
    multiBidStartHours: multiBidConfig.multiBidStartHours,
    multiBidIntervalMinutes: multiBidConfig.multiBidIntervalMinutes,
    idleSyncIntervalMinutes: multiBidConfig.idleSyncIntervalMinutes,
    multiBidMinPrice: multiBidConfig.multiBidMinPrice,
    bidConcurrencyLimit: multiBidConfig.bidConcurrencyLimit,
    transactionStartHour: multiBidConfig.transactionStartHour,
    scanStartHour: multiBidConfig.scanStartHour,
    scanEndHour: multiBidConfig.scanEndHour,
    scanEveryIdleRuns: multiBidConfig.scanEveryIdleRuns
  });
});

module.exports = router;
module.exports.getStrategyLeadMs = getStrategyLeadMs;
module.exports.normalizeManualPinCode = normalizeManualPinCode;
module.exports.buildWindowsSendKeysScript = buildWindowsSendKeysScript;
module.exports.typeManualPinWithSystemKeyboard = typeManualPinWithSystemKeyboard;
module.exports.getMultiBidStartMs = getMultiBidStartMs;
module.exports.getMultiBidIntervalMs = getMultiBidIntervalMs;
module.exports.isMultiBidTask = isMultiBidTask;
module.exports.isTaskNeedingEndTimeRefresh = isTaskNeedingEndTimeRefresh;
module.exports.isTaskReadyForDispatch = isTaskReadyForDispatch;
module.exports.chooseNextPluginTask = chooseNextPluginTask;
module.exports.getMultiBidConfig = getMultiBidConfig;
module.exports.DEFAULT_MULTI_BID_MIN_PRICE = DEFAULT_MULTI_BID_MIN_PRICE;
module.exports.DEFAULT_PAYMENT_JOB_LIMIT = DEFAULT_PAYMENT_JOB_LIMIT;
module.exports.DEFAULT_PAYMENT_PAGE_STAY_SECONDS = DEFAULT_PAYMENT_PAGE_STAY_SECONDS;
module.exports.DEFAULT_CONFIRM_RECEIPT_HOUR = DEFAULT_CONFIRM_RECEIPT_HOUR;
module.exports.DEFAULT_CONFIRM_RECEIPT_COLOR = DEFAULT_CONFIRM_RECEIPT_COLOR;
module.exports.randomIntInclusive = randomIntInclusive;
module.exports.getPaymentJobLimitRange = getPaymentJobLimitRange;
module.exports.ORDER_STATUS_PENDING_PAYMENT = ORDER_STATUS_PENDING_PAYMENT;
module.exports.ORDER_STATUS_WAITING_SHIPPING = ORDER_STATUS_WAITING_SHIPPING;
module.exports.ORDER_STATUS_PENDING_BUNDLE = ORDER_STATUS_PENDING_BUNDLE;
module.exports.ORDER_STATUS_BUNDLE_COMPLETED = ORDER_STATUS_BUNDLE_COMPLETED;
module.exports.ORDER_STATUS_PENDING_SETTLEMENT = ORDER_STATUS_PENDING_SETTLEMENT;
module.exports.ORDER_STATUS_PENDING_SHIPMENT = ORDER_STATUS_PENDING_SHIPMENT;
module.exports.ORDER_STATUS_PENDING_RECEIPT = ORDER_STATUS_PENDING_RECEIPT;
module.exports.ORDER_STATUS_CANCELLED = ORDER_STATUS_CANCELLED;
module.exports.ORDER_STATUS_COMPLETED = ORDER_STATUS_COMPLETED;
module.exports.getNextIdleAction = getNextIdleAction;
module.exports.getNextScanIdleCounter = getNextScanIdleCounter;
module.exports.completeIdleAction = completeIdleAction;
module.exports.ensureScheduledTransactionStartRequest = ensureScheduledTransactionStartRequest;
module.exports.ensureScheduledConfirmReceiptRequest = ensureScheduledConfirmReceiptRequest;
module.exports.getTransactionStartReadyMs = getTransactionStartReadyMs;
module.exports.getTransactionStartSlot = getTransactionStartSlot;
module.exports.isTransactionStartReady = isTransactionStartReady;
module.exports.shouldAutoRequestTransactionStart = shouldAutoRequestTransactionStart;
module.exports.getConfirmReceiptReadyMs = getConfirmReceiptReadyMs;
module.exports.getConfirmReceiptSlot = getConfirmReceiptSlot;
module.exports.isConfirmReceiptReady = isConfirmReceiptReady;
module.exports.shouldAutoRequestConfirmReceipt = shouldAutoRequestConfirmReceipt;
module.exports.getTransactionStartJobs = getTransactionStartJobs;
module.exports.saveTransactionStartRunLog = saveTransactionStartRunLog;
module.exports.updateTransactionStartStatus = updateTransactionStartStatus;
module.exports.syncYahooWonOrders = syncYahooWonOrders;
module.exports.upsertOrderFromTask = upsertOrderFromTask;
module.exports.getScanJobs = getScanJobs;
module.exports.updateScanStatus = updateScanStatus;
module.exports.recordOrderShipment = recordOrderShipment;
module.exports.getYahooMessageJobs = getYahooMessageJobs;
module.exports.updateYahooMessageStatus = updateYahooMessageStatus;
module.exports.normalizeYahooTradeMessageHtml = normalizeYahooTradeMessageHtml;
module.exports.buildDaipaiSheetRow = buildDaipaiSheetRow;
module.exports.calculateSheetPayable = calculateSheetPayable;
module.exports.getOrdersForSheetAppend = getOrdersForSheetAppend;
module.exports.getGoogleSheetAlertOrder = getGoogleSheetAlertOrder;
module.exports.getOrderForSheetUpdate = getOrderForSheetUpdate;
module.exports.appendPendingReceiptOrderToGoogleSheet = appendPendingReceiptOrderToGoogleSheet;
module.exports.calculateOverdueShipmentDays = calculateOverdueShipmentDays;
module.exports.addPendingShipmentAlert = addPendingShipmentAlert;
module.exports.autoCloseShipmentAlerts = autoCloseShipmentAlerts;
module.exports.getShipmentAlerts = getShipmentAlerts;
module.exports.refreshPendingShipmentAlerts = refreshPendingShipmentAlerts;
module.exports.getGoogleSheetAlerts = getGoogleSheetAlerts;
module.exports.addGoogleSheetFailureAlert = addGoogleSheetFailureAlert;
module.exports.getPaymentJobs = getPaymentJobs;
module.exports.summarizePaymentError = summarizePaymentError;
module.exports.updatePaymentStatus = updatePaymentStatus;
module.exports.savePluginDiagnostic = savePluginDiagnostic;
module.exports.getPluginDiagnostics = getPluginDiagnostics;
module.exports.normalizeReceiptColorConfig = normalizeReceiptColorConfig;
module.exports.getConfirmReceiptJobs = getConfirmReceiptJobs;
module.exports.updateConfirmReceiptStatus = updateConfirmReceiptStatus;
module.exports.failPricedOutPendingTasks = failPricedOutPendingTasks;
module.exports.resetStaleProcessingTasks = resetStaleProcessingTasks;
module.exports.heartbeatProcessingTask = heartbeatProcessingTask;
module.exports.claimTaskForProcessing = claimTaskForProcessing;
module.exports.claimReadyPluginTasks = claimReadyPluginTasks;
module.exports.sweepPendingTasks = sweepPendingTasks;
module.exports.isYahooLoginError = isYahooLoginError;
module.exports.syncBiddingItems = syncBiddingItems;
module.exports.processPendingFollowupTasks = processPendingFollowupTasks;
module.exports.isFollowupTaskReady = isFollowupTaskReady;
module.exports.shouldSplitDirectBidByYahooLowPriceRule = shouldSplitDirectBidByYahooLowPriceRule;
module.exports.YAHOO_LOW_PRICE_THRESHOLD = YAHOO_LOW_PRICE_THRESHOLD;
module.exports.YAHOO_LOW_PRICE_FOLLOWUP_THRESHOLD = YAHOO_LOW_PRICE_FOLLOWUP_THRESHOLD;
module.exports.YAHOO_LOW_PRICE_BID_LIMIT = YAHOO_LOW_PRICE_BID_LIMIT;
module.exports.YAHOO_LOW_PRICE_INITIAL_BID = YAHOO_LOW_PRICE_INITIAL_BID;
module.exports.resolveOrderFinalPrice = resolveOrderFinalPrice;
module.exports.normalizeYahooWonTimeText = normalizeYahooWonTimeText;
module.exports.buildPluginTaskSnapshotUpdate = buildPluginTaskSnapshotUpdate;
module.exports.updateManualOrderImportStatus = updateManualOrderImportStatus;
