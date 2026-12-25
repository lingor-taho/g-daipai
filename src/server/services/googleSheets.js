const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_SPREADSHEET_ID = '1NFDVdBAdi3S6RzS3u7LEd0jX-etlyATioVfghXm-GB4';
const DEFAULT_SHEET_NAME = '-Ygao-';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const DEFAULT_HEADERS = ['落札日期', '用户名', '商品链接', '商品标题', '落札价', '运费', '同捆运费', '总价', '物流', '单号'];
const REMARK_HEADER = '备注';
const SHEET_BASE_COLUMN_COUNT = 10;
const SHEET_REMARK_COLUMN_COUNT = 11;
const REMARK_COLUMN_INDEX = 10;
const DEFAULT_COLUMN_WIDTHS = [96, 110, 210, 360, 90, 100, 110, 90, 120, 150, 160];
const DEFAULT_APPEND_TEXT_COLOR = { red: 0, green: 0, blue: 0 };
const DEFAULT_APPEND_BACKGROUND_COLOR = { red: 1, green: 1, blue: 1 };

let cachedToken = null;
let runtimeConfig = {
  googleSheetId: '',
  googleCredentialPath: '',
  googleSheetName: ''
};
const GOOGLE_SHEETS_RETRY_DELAY_MS = 1000;
const DEFAULT_GOOGLE_SHEETS_TIMEOUT_MS = 8000;

function getGoogleSheetsTimeoutMs() {
  const configured = Number(process.env.GOOGLE_SHEETS_TIMEOUT_MS);
  if (!Number.isFinite(configured) || configured <= 0) return DEFAULT_GOOGLE_SHEETS_TIMEOUT_MS;
  return Math.max(1000, Math.min(60000, Math.floor(configured)));
}

async function fetchWithGoogleSheetsTimeout(url, options = {}, label = 'Google Sheets request', dependencies = {}) {
  const timeoutMs = Number.isFinite(Number(dependencies.timeoutMs))
    ? Math.max(1, Number(dependencies.timeoutMs))
    : getGoogleSheetsTimeoutMs();
  const fetchFn = dependencies.fetch || fetch;
  const setTimer = dependencies.setTimeout || setTimeout;
  const clearTimer = dependencies.clearTimeout || clearTimeout;
  const controller = new AbortController();
  const upstreamSignal = options.signal;
  let timedOut = false;
  const abortFromUpstream = () => controller.abort(upstreamSignal?.reason);
  if (upstreamSignal?.aborted) abortFromUpstream();
  else upstreamSignal?.addEventListener?.('abort', abortFromUpstream, { once: true });
  const timer = setTimer(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetchFn(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (timedOut) {
      const timeoutError = new Error(`${label} timed out after ${timeoutMs}ms`);
      timeoutError.code = 'GOOGLE_SHEETS_TIMEOUT';
      timeoutError.googleSheetsTimeout = true;
      timeoutError.googleSheetsNetworkError = true;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimer(timer);
    upstreamSignal?.removeEventListener?.('abort', abortFromUpstream);
  }
}

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function isGoogleSheetsConfigured() {
  return Boolean(
    process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON ||
    runtimeConfig.googleCredentialPath ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    process.env.GOOGLE_SHEETS_CLIENT_EMAIL
  );
}

function getSheetConfig() {
  return {
    spreadsheetId: runtimeConfig.googleSheetId || process.env.GOOGLE_SHEETS_SPREADSHEET_ID || DEFAULT_SPREADSHEET_ID,
    sheetName: normalizeGoogleSheetName(runtimeConfig.googleSheetName) ||
      normalizeGoogleSheetName(process.env.GOOGLE_SHEETS_SHEET_NAME) ||
      DEFAULT_SHEET_NAME
  };
}

function isMojibakeGoogleSheetName(value) {
  const text = String(value || '');
  return /\uFFFD|\uFFFD\uFFFD\uFFFD|\u951f\u65a4\u62f7|\u6d60\uff46\u5abf|\u6d60\uff46\u5abf\u741b|\u9480\u82a5\u6e71|\u9422\u3126\u57db|\u935f\u55d7\u6427/.test(text);
}

function normalizeGoogleSheetName(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  return isMojibakeGoogleSheetName(text) ? '' : text;
}

function getGoogleSheetsCredentialPath() {
  const value = String(runtimeConfig.googleCredentialPath || process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  return value ? path.resolve(value) : '';
}

function extractSpreadsheetId(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const match = text.match(/\/spreadsheets\/d\/([^/]+)/);
  return (match ? match[1] : text).trim();
}

function applyGoogleSheetsConfig(config = {}) {
  const nextSheetId = extractSpreadsheetId(config.googleSheetId || config.spreadsheetId || config.googleSheetUrl || '');
  const nextCredentialPath = String(config.googleCredentialPath || config.credentialPath || '').trim();
  const nextSheetName = String(config.googleSheetName || config.sheetName || '').trim();
  const credentialChanged = nextCredentialPath !== runtimeConfig.googleCredentialPath;
  runtimeConfig = {
    googleSheetId: nextSheetId,
    googleCredentialPath: nextCredentialPath,
    googleSheetName: normalizeGoogleSheetName(nextSheetName)
  };
  if (credentialChanged) cachedToken = null;
  return { ...runtimeConfig };
}

async function applyGoogleSheetsConfigFromDb(database) {
  if (!database?.getAll) return { ...runtimeConfig };
  const rows = await database.getAll(
    "SELECT key, value FROM config WHERE key IN ('google_sheets_spreadsheet_id', 'google_application_credentials', 'google_sheets_sheet_name')"
  );
  const values = Object.fromEntries((rows || []).map(row => [row.key, row.value]));
  return applyGoogleSheetsConfig({
    googleSheetId: values.google_sheets_spreadsheet_id || '',
    googleCredentialPath: values.google_application_credentials || '',
    googleSheetName: values.google_sheets_sheet_name || ''
  });
}

function readServiceAccount() {
  if (process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON) {
    return JSON.parse(process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON);
  }
  const credentialPath = getGoogleSheetsCredentialPath();
  if (credentialPath) {
    return JSON.parse(fs.readFileSync(credentialPath, 'utf8'));
  }
  if (process.env.GOOGLE_SHEETS_CLIENT_EMAIL && process.env.GOOGLE_SHEETS_PRIVATE_KEY) {
    return {
      client_email: process.env.GOOGLE_SHEETS_CLIENT_EMAIL,
      private_key: process.env.GOOGLE_SHEETS_PRIVATE_KEY.replace(/\\n/g, '\n')
    };
  }
  return null;
}

async function getAccessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60000) return cachedToken.token;
  const account = readServiceAccount();
  if (!account?.client_email || !account?.private_key) {
    throw new Error('Google Sheets service account is not configured');
  }
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const claim = {
    iss: account.client_email,
    scope: SCOPE,
    aud: TOKEN_URL,
    exp: now + 3600,
    iat: now
  };
  const unsigned = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claim))}`;
  const signature = crypto
    .createSign('RSA-SHA256')
    .update(unsigned)
    .sign(account.private_key);
  const assertion = `${unsigned}.${base64Url(signature)}`;
  let response;
  try {
    response = await fetchWithGoogleSheetsTimeout(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
      })
    }, 'Google OAuth token request');
  } catch (error) {
    error.googleSheetsNetworkError = true;
    throw error;
  }
  const json = await response.json().catch(() => ({}));
  if (!response.ok || !json.access_token) {
    const error = new Error(`Google token request failed: ${json.error_description || json.error || response.status}`);
    error.googleSheetsStatus = response.status;
    throw error;
  }
  cachedToken = {
    token: json.access_token,
    expiresAt: Date.now() + (Number(json.expires_in || 3600) * 1000)
  };
  return cachedToken.token;
}

function isRetryableGoogleSheetsError(error) {
  if (error?.googleSheetsTimeout === true) return false;
  if (error?.googleSheetsNetworkError === true) return true;
  if (error?.name === 'TypeError') return true;
  const status = Number(error?.googleSheetsStatus || 0);
  return status === 429 || (status >= 500 && status <= 599);
}

async function waitForGoogleSheetsRetry(delayMs = GOOGLE_SHEETS_RETRY_DELAY_MS) {
  await new Promise(resolve => setTimeout(resolve, delayMs));
}

async function executeGoogleSheetsRequestWithRetry(operation, options = {}) {
  const wait = options.wait || waitForGoogleSheetsRetry;
  try {
    return await operation();
  } catch (error) {
    if (!isRetryableGoogleSheetsError(error) || (options.skipQuotaRetry && error.googleSheetsStatus === 429)) throw error;
    await wait(GOOGLE_SHEETS_RETRY_DELAY_MS);
    return operation();
  }
}

async function googleRequestOnce(path, options = {}) {
  const token = await getAccessToken();
  let response;
  try {
    response = await fetchWithGoogleSheetsTimeout(`${SHEETS_API}/${path}`, {
      ...options,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(options.headers || {})
      }
    }, 'Google Sheets API request');
  } catch (error) {
    error.googleSheetsNetworkError = true;
    throw error;
  }
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`Google Sheets request failed: ${json.error?.message || response.status}`);
    error.googleSheetsStatus = response.status;
    throw error;
  }
  return json;
}

async function googleRequest(path, options = {}, retryOptions = {}) {
  return executeGoogleSheetsRequestWithRetry(() => googleRequestOnce(path, options), retryOptions);
}

async function getSheetId(spreadsheetId, sheetName) {
  const data = await googleRequest(`${spreadsheetId}?fields=sheets.properties`);
  const sheet = (data.sheets || []).find(item => item.properties?.title === sheetName);
  if (!sheet) throw new Error(`Google sheet tab not found: ${sheetName}`);
  return sheet.properties.sheetId;
}

function toColumnLetters(index) {
  let value = Number(index || 0);
  let letters = '';
  while (value >= 0) {
    letters = String.fromCharCode((value % 26) + 65) + letters;
    value = Math.floor(value / 26) - 1;
  }
  return letters;
}

function buildAppendRowsFormatRequest({ sheetId, startRowIndex, endRowIndex, backgroundColor = null }) {
  const userEnteredFormat = {
    backgroundColor: backgroundColor || DEFAULT_APPEND_BACKGROUND_COLOR,
    textFormat: {
      foregroundColor: DEFAULT_APPEND_TEXT_COLOR
    }
  };
  const fields = [
    'userEnteredFormat.backgroundColor',
    'userEnteredFormat.textFormat.foregroundColor'
  ];
  return {
    repeatCell: {
      range: {
        sheetId,
        startRowIndex,
        endRowIndex,
        startColumnIndex: 0,
        endColumnIndex: SHEET_REMARK_COLUMN_COUNT
      },
      cell: {
        userEnteredFormat
      },
      fields: fields.join(',')
    }
  };
}

function buildEnsureRemarkColumnRequest({ sheetId }) {
  return {
    insertDimension: {
      range: {
        sheetId,
        dimension: 'COLUMNS',
        startIndex: REMARK_COLUMN_INDEX,
        endIndex: REMARK_COLUMN_INDEX + 1
      },
      inheritFromBefore: true
    }
  };
}

async function getSheetValues(spreadsheetId, range) {
  const data = await googleRequest(`${spreadsheetId}/values/${encodeURIComponent(range)}?majorDimension=ROWS`);
  return Array.isArray(data.values) ? data.values : [];
}

async function ensureRemarkColumn(spreadsheetId, sheetName) {
  const headerRows = await getSheetValues(spreadsheetId, `${sheetName}!A1:K1`);
  const firstRow = headerRows[0] || [];
  const currentJ = String(firstRow[9] || '').trim();
  const currentK = String(firstRow[10] || '').trim();
  if (currentK === REMARK_HEADER) return { updated: false, inserted: false };

  const kColumnRows = await getSheetValues(spreadsheetId, `${sheetName}!K1:K50`);
  const kColumnHasData = kColumnRows.some((row, index) => index > 0 && String(row?.[0] || '').trim());
  const shouldInsert = currentJ === DEFAULT_HEADERS[9] && (Boolean(currentK) || kColumnHasData);
  if (shouldInsert) {
    const sheetId = await getSheetId(spreadsheetId, sheetName);
    await googleRequest(`${spreadsheetId}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({
        requests: [buildEnsureRemarkColumnRequest({ sheetId })]
      })
    });
  }

  await googleRequest(`${spreadsheetId}/values/${encodeURIComponent(`${sheetName}!K1`)}?valueInputOption=USER_ENTERED`, {
    method: 'PUT',
    body: JSON.stringify({ values: [[REMARK_HEADER]] })
  });
  return { updated: true, inserted: shouldInsert };
}

function productIdsFromSheetCell(cell = {}) {
  const texts = [cell.formattedValue, cell.userEnteredValue?.stringValue,
    cell.userEnteredValue?.numberValue, cell.userEnteredValue?.formulaValue,
    cell.effectiveValue?.stringValue, cell.effectiveValue?.numberValue, cell.hyperlink,
    ...(cell.textFormatRuns || []).map(run => run.format?.link?.uri)];
  const ids = new Set();
  for (const value of texts) {
    const text = String(value ?? '').trim().toLowerCase();
    if (/^[a-z]?\d{8,10}$/.test(text)) ids.add(text);
    for (const match of text.matchAll(/https?:\/\/(?:page\.)?auctions\.yahoo\.co\.jp\/jp\/auction\/([a-z]?\d{8,10})(?=[/?#\s"'&)]|$)/g)) ids.add(match[1]);
    for (const match of text.matchAll(/https?:\/\/paypayfleamarket\.yahoo\.co\.jp\/item\/(z\d{8,10})(?=[/?#\s"'&)]|$)/g)) ids.add(match[1]);
  }
  return ids;
}

const sheetAppendLocks = new Map();
async function appendRows(payload, options = {}) {
  if (!options.request && !isGoogleSheetsConfigured()) return { skipped: true, reason: 'google sheets not configured' };
  const config = options.config || getSheetConfig();
  const key = JSON.stringify([config.spreadsheetId, config.sheetName]);
  const previous = sheetAppendLocks.get(key) || Promise.resolve();
  const pending = previous.catch(() => {}).then(() => appendRowsChecked(payload, config, options));
  sheetAppendLocks.set(key, pending);
  try { return await pending; } finally {
    if (sheetAppendLocks.get(key) === pending) sheetAppendLocks.delete(key);
  }
}

async function appendRowsChecked({ rows, productIds, backgroundColor = null }, config, options) {
  if (!Array.isArray(rows) || !rows.length) return { skipped: true, reason: 'no rows' };
  const ids = (productIds || []).map(id => String(id || '').trim().toLowerCase());
  if (ids.length !== rows.length || ids.some((id, index) =>
    !/^[a-z]?\d{8,10}$/.test(id) || !productIdsFromSheetCell({ userEnteredValue: { stringValue: rows[index][2] } }).has(id))) {
    throw new Error('Google Sheets append requires a valid matching product ID for every row');
  }
  const { spreadsheetId, sheetName } = config;
  const request = options.request || googleRequest;
  const range = `'${sheetName.replace(/'/g, "''")}'!C:C`;
  const data = await request(`${spreadsheetId}?includeGridData=true&ranges=${encodeURIComponent(range)}&fields=sheets(data(rowData(values(formattedValue,userEnteredValue,effectiveValue,hyperlink,textFormatRuns))))`, {}, { skipQuotaRetry: true });
  if (!Array.isArray(data.sheets) || !data.sheets.length) throw new Error('Google Sheets duplicate check returned no sheet data');
  const existing = new Set();
  for (const sheet of data.sheets) for (const grid of sheet.data || []) {
    for (const row of grid.rowData || []) for (const id of productIdsFromSheetCell(row.values?.[0])) existing.add(id);
  }
  const existingRows = ids.filter(id => existing.has(id)).length;
  const seen = new Set(existing);
  const missingRows = rows.filter((row, index) => {
    if (seen.has(ids[index])) return false;
    seen.add(ids[index]);
    return true;
  });
  if (!missingRows.length) return {
    skipped: false, alreadyExists: true, existingRows, appendedRows: 0,
    reason: '已有数据，未重复追加，已完成补表格标记'
  };
  if (options.prepareSheet) await options.prepareSheet();
  else {
    await ensureHeaderRow(spreadsheetId, sheetName);
    await applySheetBaseStyle(spreadsheetId, sheetName).catch(error => {
      console.warn('[Google Sheets] apply style skipped:', error.message || error);
    });
  }
  // Appends are not idempotent: an uncertain failure must be checked before another attempt.
  const appendRequest = options.appendRequest || googleRequestOnce;
  const appendResult = await appendRequest(
    `${spreadsheetId}/values/${encodeURIComponent(`${sheetName}!A:K`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS&includeValuesInResponse=false`,
    {
      method: 'POST',
      body: JSON.stringify({ values: missingRows })
    }
  );
  if (Number(appendResult.updates?.updatedRows) !== missingRows.length) {
    throw new Error('Google Sheets append result uncertain; run backfill to check existing rows');
  }
  let formatWarning = '';
  try {
    const updatedRange = appendResult.updates?.updatedRange || '';
    const match = updatedRange.match(/![A-Z]+(\d+):[A-Z]+(\d+)/);
    if (match) {
      const startRowIndex = Number(match[1]) - 1;
      const endRowIndex = Number(match[2]);
      const sheetId = await (options.getSheetId || getSheetId)(spreadsheetId, sheetName);
      await request(`${spreadsheetId}:batchUpdate`, {
        method: 'POST',
        body: JSON.stringify({
          requests: [buildAppendRowsFormatRequest({ sheetId, startRowIndex, endRowIndex, backgroundColor })]
        })
      });
    }
  } catch (error) {
    formatWarning = `数据已写入，但格式设置失败：${error.message || error}`;
    console.warn('[Google Sheets]', formatWarning);
  }
  return {
    skipped: false,
    updatedRange: appendResult.updates?.updatedRange || '',
    appendedRows: missingRows.length,
    existingRows,
    formatWarning,
    reason: [existingRows ? `已有 ${existingRows} 条，跳过重复追加` : '', formatWarning].filter(Boolean).join('；'),
    lastColumn: toColumnLetters(REMARK_COLUMN_INDEX)
  };
}

function normalizeHexColor(value) {
  const text = String(value || '').trim().toLowerCase();
  const hex = text.startsWith('#') ? text : `#${text}`;
  return /^#[0-9a-f]{6}$/.test(hex) ? hex : '';
}

function googleColorToHex(color = {}) {
  if (!color || typeof color !== 'object') return '';
  const toByte = value => {
    const number = Number(value ?? 0);
    if (!Number.isFinite(number)) return 0;
    return Math.max(0, Math.min(255, Math.round(number * 255)));
  };
  const red = toByte(color.red).toString(16).padStart(2, '0');
  const green = toByte(color.green).toString(16).padStart(2, '0');
  const blue = toByte(color.blue).toString(16).padStart(2, '0');
  return `#${red}${green}${blue}`;
}

function extractCellText(cell = {}) {
  if (cell.formattedValue !== undefined) return String(cell.formattedValue || '');
  const value = cell.userEnteredValue || cell.effectiveValue || {};
  return String(value.stringValue ?? value.numberValue ?? value.formulaValue ?? value.boolValue ?? '');
}

function rowMatchesProductId(rowData = {}, productId = '') {
  const target = String(productId || '').trim().toLowerCase();
  if (!target) return false;
  const cells = Array.isArray(rowData.values) ? rowData.values.slice(0, SHEET_BASE_COLUMN_COUNT) : [];
  return cells.some(cell => String(extractCellText(cell)).toLowerCase().includes(target));
}

function rowMatchesAnyBackgroundColor(rowData = {}, targetHex = '') {
  const normalizedTarget = normalizeHexColor(targetHex);
  if (!normalizedTarget) return false;
  const cells = Array.isArray(rowData.values) ? rowData.values.slice(0, SHEET_BASE_COLUMN_COUNT) : [];
  return cells.some(cell => {
    const color = cell.userEnteredFormat?.backgroundColor || cell.effectiveFormat?.backgroundColor;
    return googleColorToHex(color) === normalizedTarget;
  });
}

function parseBoxNumber(cell) {
  const text = extractCellText(cell).trim();
  const number = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(number) && number > 0 ? number : null;
}

// C and K are separate GridData ranges. Grid lengths can differ, so pair by absolute row.
function collectPackingNumbers(data, numbers) {
  for (const sheet of data.sheets || []) {
    const byRow = new Map();
    for (const grid of sheet.data || []) {
      if (grid.startColumn !== REMARK_COLUMN_INDEX) continue;
      for (const [i, row] of (grid.rowData || []).entries()) {
        const number = parseBoxNumber(row.values?.[0]);
        if (number) byRow.set((grid.startRow || 0) + i, number);
      }
    }
    for (const grid of sheet.data || []) {
      if (grid.startColumn !== 2) continue;
      for (const [i, row] of (grid.rowData || []).entries()) {
        const number = byRow.get((grid.startRow || 0) + i);
        if (!number) continue;
        const ids = productIdsFromSheetCell(row.values?.[0]);
        if (ids.size !== 1) continue;
        const [id] = ids;
        numbers.set(id, numbers.has(id) && numbers.get(id) !== number ? null : number);
      }
    }
  }
}

async function readPackingNumbers(options = {}) {
  const path = buildFindRowsByProductIdWithAnyColorPath(options.config || getSheetConfig(), true, false);
  const data = await (options.request || googleRequest)(path);
  const numbers = new Map();
  collectPackingNumbers(data, numbers);
  return numbers;
}

// Only quota failures are retained; successful sheet data is fresh on every batch.
const receiptReadCooldowns = new Map();
async function findRowsByProductIdsWithAnyColor(productIds, targetHex, options = {}) {
  const ids = [...new Set(productIds.map(id => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return {};
  if (!options.request && !isGoogleSheetsConfigured()) return {};
  const requestPath = buildFindRowsByProductIdWithAnyColorPath(options.config || getSheetConfig());
  const now = options.now || Date.now;
  const cooldown = receiptReadCooldowns.get(requestPath);
  if (cooldown && cooldown.until > now()) throw cooldown.error;
  receiptReadCooldowns.delete(requestPath);
  let data;
  try {
    const request = options.request || (path => googleRequest(path, {}, { skipQuotaRetry: true }));
    try {
      data = await request(requestPath);
    } catch (error) {
      // Older tabs may only have ten columns. Keep the original receipt check available.
      if (error.googleSheetsStatus !== 400) throw error;
      data = await request(buildFindRowsByProductIdWithAnyColorPath(options.config || getSheetConfig(), false));
    }
  } catch (error) {
    if (error.googleSheetsStatus === 429) {
      error.googleSheetsRetryAt = now() + 60000;
      receiptReadCooldowns.set(requestPath, { until: error.googleSheetsRetryAt, error });
    }
    throw error;
  }
  if (options.packingNumbers) {
    try {
      collectPackingNumbers(data, options.packingNumbers);
    } catch (error) {
      options.packingNumbers.clear();
      console.warn('[Packing] 读取箱号失败', error.message);
    }
  }
  const result = Object.fromEntries(ids.map(id => [id, { matched: false, rows: [] }]));
  for (const sheet of data.sheets || []) {
    for (const grid of sheet.data || []) {
      if ((grid.startColumn ?? 2) !== 2) continue;
      const startRow = Number(grid.startRow || 0);
      for (const [index, rowData] of (grid.rowData || []).entries()) {
        if (!rowMatchesAnyBackgroundColor(rowData, targetHex)) continue;
        for (const id of ids) {
          if (!rowMatchesProductId(rowData, id)) continue;
          result[id].matched = true;
          result[id].rows.push({ rowNumber: startRow + index + 1 });
        }
      }
    }
  }
  return result;
}

function buildFindRowsByProductIdWithAnyColorPath(config = {}, includeRemarks = true, includeColor = true) {
  const spreadsheetId = config.spreadsheetId || '';
  const sheetName = config.sheetName || DEFAULT_SHEET_NAME;
  const ranges = (includeRemarks ? ['C:C', 'K:K'] : ['C:C'])
    .map(range => `ranges=${encodeURIComponent(sheetName + '!' + range)}`).join('&');
  const color = includeColor ? ',userEnteredFormat/backgroundColor,effectiveFormat/backgroundColor' : '';
  return `${spreadsheetId}?includeGridData=true&${ranges}&fields=sheets(data(startColumn,startRow,rowData(values(formattedValue,userEnteredValue,effectiveValue,hyperlink${color}))))`;
}

async function findRowsByProductId(productId) {
  if (!isGoogleSheetsConfigured()) return { skipped: true, reason: 'google sheets not configured', matched: false, rows: [] };
  const { spreadsheetId, sheetName } = getSheetConfig();
  const range = `${sheetName}!A:K`;
  const data = await googleRequest(
    `${spreadsheetId}?includeGridData=true&ranges=${encodeURIComponent(range)}&fields=sheets(data(startRow,rowData(values(formattedValue,userEnteredValue,effectiveValue))))`
  );
  const matches = [];
  for (const sheet of data.sheets || []) {
    for (const grid of sheet.data || []) {
      const startRow = Number(grid.startRow || 0);
      const rows = Array.isArray(grid.rowData) ? grid.rowData : [];
      rows.forEach((rowData, index) => {
        if (!rowMatchesProductId(rowData, productId)) return;
        matches.push({ rowNumber: startRow + index + 1, keepBox: !!parseBoxNumber(rowData.values?.[REMARK_COLUMN_INDEX]) });
      });
    }
  }
  return { matched: matches.length > 0, rows: matches };
}

function buildRowUpdate(sheetName, match, values) {
  const lastColumn = match.keepBox ? 'J' : 'K';
  return {
    range: `${sheetName}!A${match.rowNumber}:${lastColumn}${match.rowNumber}`,
    values: [match.keepBox ? values.slice(0, REMARK_COLUMN_INDEX) : values]
  };
}

async function updateRowsByProductId(productId, row) {
  if (!isGoogleSheetsConfigured()) return { skipped: true, reason: 'google sheets not configured', updatedRows: 0 };
  if (!productId) return { skipped: true, reason: 'missing product id', updatedRows: 0 };
  if (!Array.isArray(row) || !row.length) return { skipped: true, reason: 'missing row data', updatedRows: 0 };
  const { spreadsheetId, sheetName } = getSheetConfig();
  const found = await findRowsByProductId(productId);
  if (found.skipped) return { ...found, updatedRows: 0 };
  if (!found.rows.length) return { skipped: true, reason: 'google sheet row not found', matched: false, updatedRows: 0 };
  await ensureRemarkColumn(spreadsheetId, sheetName);
  const values = row.slice(0, SHEET_REMARK_COLUMN_COUNT);
  while (values.length < SHEET_REMARK_COLUMN_COUNT) values.push('');
  const data = found.rows.map(match => buildRowUpdate(sheetName, match, values));
  await googleRequest(`${spreadsheetId}/values:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      valueInputOption: 'USER_ENTERED',
      data
    })
  });
  return {
    skipped: false,
    matched: true,
    updatedRows: data.length,
    rows: found.rows
  };
}

async function ensureHeaderRow(spreadsheetId, sheetName) {
  const range = encodeURIComponent(`${sheetName}!A1:J1`);
  const data = await googleRequest(`${spreadsheetId}/values/${range}?majorDimension=ROWS`);
  const firstRow = data.values?.[0] || [];
  const hasAnyHeader = firstRow.some(value => String(value || '').trim());
  const headerMatches = DEFAULT_HEADERS.every((header, index) => String(firstRow[index] || '').trim() === header);
  if (hasAnyHeader && headerMatches) {
    await ensureRemarkColumn(spreadsheetId, sheetName);
    return { updated: false };
  }
  await googleRequest(`${spreadsheetId}/values/${range}?valueInputOption=USER_ENTERED`, {
    method: 'PUT',
    body: JSON.stringify({ values: [DEFAULT_HEADERS] })
  });
  await ensureRemarkColumn(spreadsheetId, sheetName);
  return { updated: true };
}

async function applySheetBaseStyle(spreadsheetId, sheetName) {
  const sheetId = await getSheetId(spreadsheetId, sheetName);
  const columnWidthRequests = DEFAULT_COLUMN_WIDTHS.map((pixelSize, index) => ({
    updateDimensionProperties: {
      range: {
        sheetId,
        dimension: 'COLUMNS',
        startIndex: index,
        endIndex: index + 1
      },
      properties: { pixelSize },
      fields: 'pixelSize'
    }
  }));
  await googleRequest(`${spreadsheetId}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: [
        {
          updateSheetProperties: {
            properties: {
              sheetId,
              gridProperties: {
                frozenRowCount: 1
              }
            },
            fields: 'gridProperties.frozenRowCount'
          }
        },
        {
          repeatCell: {
            range: {
              sheetId,
              startRowIndex: 0,
              endRowIndex: 1,
              startColumnIndex: 0,
              endColumnIndex: SHEET_REMARK_COLUMN_COUNT
            },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 0.90, green: 0.94, blue: 0.99 },
                horizontalAlignment: 'CENTER',
                verticalAlignment: 'MIDDLE',
                wrapStrategy: 'WRAP',
                textFormat: {
                  foregroundColor: { red: 0.08, green: 0.13, blue: 0.20 },
                  fontSize: 10,
                  bold: true
                }
              }
            },
            fields: 'userEnteredFormat(backgroundColor,horizontalAlignment,verticalAlignment,wrapStrategy,textFormat)'
          }
        },
        {
          repeatCell: {
            range: {
              sheetId,
              startRowIndex: 1,
              startColumnIndex: 0,
              endColumnIndex: SHEET_REMARK_COLUMN_COUNT
            },
            cell: {
              userEnteredFormat: {
                verticalAlignment: 'MIDDLE',
                wrapStrategy: 'CLIP',
                textFormat: {
                  fontSize: 10
                }
              }
            },
            fields: 'userEnteredFormat(verticalAlignment,wrapStrategy,textFormat.fontSize)'
          }
        },
        {
          updateDimensionProperties: {
            range: {
              sheetId,
              dimension: 'ROWS',
              startIndex: 0,
              endIndex: 1
            },
            properties: {
              pixelSize: 34
            },
            fields: 'pixelSize'
          }
        },
        ...columnWidthRequests
      ]
    })
  });
}

module.exports = {
  buildRowUpdate,
  parseBoxNumber,
  readPackingNumbers,
  productIdsFromSheetCell,
  appendRows,
  applyGoogleSheetsConfig,
  applyGoogleSheetsConfigFromDb,
  applySheetBaseStyle,
  buildEnsureRemarkColumnRequest,
  buildFindRowsByProductIdWithAnyColorPath,
  buildAppendRowsFormatRequest,
  ensureRemarkColumn,
  ensureHeaderRow,
  executeGoogleSheetsRequestWithRetry,
  extractSpreadsheetId,
  fetchWithGoogleSheetsTimeout,
  findRowsByProductId,
  findRowsByProductIdsWithAnyColor,
  getGoogleSheetsCredentialPath,
  getGoogleSheetsTimeoutMs,
  getSheetConfig,
  googleColorToHex,
  isGoogleSheetsConfigured,
  isRetryableGoogleSheetsError,
  normalizeGoogleSheetName,
  updateRowsByProductId
};
