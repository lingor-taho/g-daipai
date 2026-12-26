// content.js - Injected into Yahoo Auction pages

(() => {
const isYahooSyncPage = /\/my\/(?:bidding|won)/.test(window.location.pathname);
if (window.__G_DAIPAI_CONTENT_LOADED__ && !isYahooSyncPage) {
  return;
}
window.__G_DAIPAI_CONTENT_LOADED__ = true;

const API_BASE = 'http://localhost:3034';
const CLIENT_ORIGINS = new Set([
  'http://localhost:3035',
  'http://127.0.0.1:3035',
  'http://localhost:3001',
  'http://127.0.0.1:3001',
  'http://43.165.177.49',
  'http://43.165.177.49:3035'
]);

const MULTI_BID_INPUT_SUBMIT_DELAY_MS = 800;
const MULTI_BID_REBID_SUBMIT_DELAY_MS = 1000;
const MULTI_BID_PAGE_STEP_DELAY_MS = 2000;
const MULTI_BID_REBID_STABLE_DELAY_MS = 6000;
const DIRECT_BID_FINAL_OUTCOME_TIMEOUT_MS = 3000;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function normalizeVisibleText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function getBodyTextWithoutProductDescription() {
  const body = document.body;
  if (!body) return '';
  if (!body.cloneNode) return body.textContent || '';
  const clone = body.cloneNode(true);
  // Yahoo embeds product/seller descriptions in page-state scripts in addition
  // to rendering them in the description container. Neither source is Yahoo
  // status UI and both can contain words such as "system error" as ordinary
  // seller instructions, so exclude them from bid outcome detection.
  clone.querySelectorAll?.(
    'script, style, noscript, template, #description, [id="description"], #itemDescription, [data-testid*="description" i]'
  ).forEach(el => el.remove());
  return clone.textContent || '';
}

function cleanupProductTitle(title, auctionId = '') {
  const cleaned = String(title || '')
    .replace(/^Yahoo![^-\n]*\u30aa\u30fc\u30af\u30b7\u30e7\u30f3\s*-\s*/i, '')
    .replace(/\s*-\s*Yahoo![^-\n]*\u30aa\u30fc\u30af\u30b7\u30e7\u30f3.*$/i, '')
    .trim();
  if (cleaned && !/^Yahoo![^-\n]*\u30aa\u30fc\u30af\u30b7\u30e7\u30f3$/i.test(cleaned)) return cleaned;
  return auctionId ? (`\u5546\u54c1 ${auctionId}`) : '';
}

function findProductMainInfoRoot() {
  const itemTitle = document.querySelector('#itemTitle');
  if (!itemTitle) return null;
  let node = itemTitle;
  while (node && node !== document.body) {
    const labels = node.querySelectorAll ? [...node.querySelectorAll('dt')] : [];
    if (labels.some(label => /^(?:\u73fe\u5728|\u5373\u6c7a)$/.test(normalizeVisibleText(label.textContent)))) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function findProductPriceRow(labelText) {
  const root = findProductMainInfoRoot();
  if (!root?.querySelectorAll) return null;
  const label = [...root.querySelectorAll('dt')]
    .find(candidate => normalizeVisibleText(candidate.textContent) === labelText);
  const value = label?.nextElementSibling || null;
  return value ? { label, value, text: normalizeVisibleText(value.textContent) } : null;
}

function extractProductPriceByLabel(labelText) {
  return parseYen(findProductPriceRow(labelText)?.text || '');
}

if (false && CLIENT_ORIGINS.has(window.location.origin)) {
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== 'g-daipai-client' || msg.type !== 'GET_PRODUCT_INFO') return;

    chrome.runtime.sendMessage(
      { type: 'FETCH_PRODUCT_REMOVED', auctionId: msg.auctionId, url: msg.url },
      (response) => {
        window.postMessage({
          source: 'g-daipai-extension',
          type: 'PRODUCT_INFO_RESULT',
          requestId: msg.requestId,
          data: response?.data || null,
          error: response?.error || null
        }, window.location.origin);
      }
    );
  });
}

// Extract product data from the Yahoo auction page
function extractProductData() {
  function getPageDataItems() {
    for (const script of document.querySelectorAll('script')) {
      const text = script.textContent || '';
      const pageDataJson = text.match(/var\s+pageData\s*=\s*(\{[\s\S]*?\});/)?.[1];
      if (!pageDataJson) continue;
      try {
        return JSON.parse(pageDataJson)?.items || null;
      } catch (_) {}
    }
    return null;
  }

  function getNextDataItem() {
    const script = document.querySelector('script#__NEXT_DATA__');
    if (!script?.textContent) return null;
    try {
      const data = JSON.parse(script.textContent);
      return data?.props?.pageProps?.initialState?.item?.detail?.item ||
        data?.props?.initialState?.item?.detail?.item ||
        data?.props?.pageProps?.initialState?.detail?.item ||
        null;
    } catch (_) {
      return null;
    }
  }

  function getPrice() {
    const pageDataPrice = parseYen(getPageDataItems()?.price);
    if (pageDataPrice > 0) return pageDataPrice;
    return extractProductPriceByLabel('\u73fe\u5728') || extractProductPriceByLabel('\u5373\u6c7a');
  }

  function getBuyoutPrice() {
    const pageDataItems = getPageDataItems();
    if (pageDataItems && Object.prototype.hasOwnProperty.call(pageDataItems, 'winPrice')) {
      const value = parseYen(pageDataItems.winPrice);
      return getTaxType() === 'tax_included' && value >= 10 ? Math.round(value * 1.1) : value;
    }

    return extractProductPriceByLabel('\u5373\u6c7a');
  }

  function getTaxType() {
    const text = [findProductPriceRow('\u73fe\u5728')?.text, findProductPriceRow('\u5373\u6c7a')?.text]
      .filter(Boolean)
      .join(' ');
    if (/\uff08\s*\u7a0e\s*0\s*\u5186\s*\uff09|\(\s*\u7a0e\s*0\s*\u5186\s*\)/.test(text)) return 'tax_zero';
    if (/\uff08\s*\u7a0e\u8fbc\s*\uff09|\(\s*\u7a0e\u8fbc\s*\)/.test(text)) return 'tax_included';
    return 'tax_zero';
  }

  function getShippingFeeText() {
    const nextDataItem = getNextDataItem();
    const postageText = document.querySelector('#itemPostage')?.textContent || '';
    const shippingInput = String(nextDataItem?.shippingInput || '');
    const shippingCharge = String(nextDataItem?.chargeForShipping || '');
    const bodyText = getBodyTextWithoutProductDescription();
    const postageIndex = bodyText.search(/\u9001\u6599|\u9001\u6599\u8ca0\u62c5|\u914d\u9001\u65b9\u6cd5/);
    const fallbackText = !shippingInput && !shippingCharge && postageIndex >= 0
      ? bodyText.slice(postageIndex, postageIndex + 300)
      : '';
    const sourceText = `${postageText} ${fallbackText}`;
    const labelText = `${postageText} ${fallbackText} ${shippingInput} ${shippingCharge}`;
    const arrivalShipping = !/seller/i.test(shippingCharge) && [shippingInput, nextDataItem?.shippingUlt?.shippingInputCode]
      .some(value => /^arrival$/i.test(String(value || '').trim()));
    if (arrivalShipping) return '\u7740\u6255\u3044';
    const priceMatch = sourceText.match(/\u9001\u6599[^\d]{0,40}([\d,]+)\s*\u5186/);
    if (priceMatch?.[1]) return priceMatch[1].replace(/,/g, '') + '\u5186';
    if (/\u7740\u6255\u3044/.test(labelText)) return '\u7740\u6255\u3044';
    if (/seller/i.test(shippingCharge)) return '\u7121\u6599';
    if (/\u7121\u6599/.test(labelText)) return '\u7121\u6599';
    if (/\u843d\u672d\u8005\u8ca0\u62c5|winner/i.test(labelText)) return '\u843d\u672d\u8005\u8ca0\u62c5';
    return '';
  }

  function getEndTime() {
    const metaEnd = document.querySelector('[itemprop="endDate"][content], meta[property="product:expiration_time"][content]');
    if (metaEnd?.content) return metaEnd.content.trim();

    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(script.textContent || '{}');
        const nodes = Array.isArray(data) ? data : [data];
        for (const node of nodes) {
          const offers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
          if (offers?.priceValidUntil) return String(offers.priceValidUntil).trim();
        }
      } catch (_) {}
    }

    const timeEl = document.querySelector('time[datetime]');
    if (timeEl?.dateTime) return timeEl.dateTime.trim();

    const dataEndEl = document.querySelector('[data-end-time]');
    const dataEndTime = dataEndEl?.getAttribute('data-end-time');
    if (dataEndTime) return dataEndTime.trim();

    const el = document.querySelector('[class*="endedTime"]') ||
               document.querySelector('[class*="endTime"]') ||
               document.querySelector('[class*="countdown"]') ||
               document.querySelector('[class*="closeTime"]');
    const text = el?.textContent?.trim() || '';
    const dateMatch = text.match(/\d{4}[\/-]\d{1,2}[\/-]\d{1,2}\s*[\d:]+/);
    if (dateMatch) {
      return dateMatch[0];
    }
    return '';
  }

  function getImage() {
    const el = document.querySelector('[class*="mainImage"] img') ||
               document.querySelector('[class*="productMainImage"]') ||
               document.querySelector('#mainImage') ||
               document.querySelector('[class*="productImage"] img') ||
               document.querySelector('[data-product-image]') ||
               document.querySelector('meta[property="og:image"]');
    if (el) {
      return el.src || el.content || '';
    }
    return '';
  }

  function getTitle() {
    const fallbackTitle = cleanupProductTitle('', auctionId);
    const pageDataTitle = cleanupProductTitle(getPageDataItems()?.productName, auctionId);
    if (pageDataTitle && pageDataTitle !== fallbackTitle) return pageDataTitle;

    const nextDataItem = getNextDataItem();
    const nextDataTitle = cleanupProductTitle(
      nextDataItem?.productName || nextDataItem?.title || nextDataItem?.name,
      auctionId
    );
    if (nextDataTitle && nextDataTitle !== fallbackTitle) return nextDataTitle;

    const el = document.querySelector('#itemTitle h1') ||
               document.querySelector('meta[property="og:title"]');
    if (el) {
      return cleanupProductTitle(el.textContent || el.content || '', auctionId);
    }
    return cleanupProductTitle(document.title, auctionId);
  }

  const url = window.location.href;
  const match = url.match(/[a-zA-Z]?\d{8,10}/);
  const auctionId = match ? match[0].toLowerCase() : '';

  return {
    auctionId,
    url: window.location.href,
    title: getTitle(),
    currentPrice: getPrice(),
    buyoutPrice: getBuyoutPrice(),
    taxType: getTaxType(),
    shippingFeeText: getShippingFeeText(),
    endTime: getEndTime(),
    imageUrl: getImage()
  };
}

function parseYen(text) {
  const match = String(text || '').match(/([\d,]+)\s*(?:\u5186|JPY)?/);
  return match ? parseInt(match[1].replace(/,/g, ''), 10) || 0 : 0;
}

function extractPageDataCurrentPriceFromScripts() {
  for (const script of document.querySelectorAll('script')) {
    const text = script.textContent || '';
    const pageDataMatch = text.match(/var\s+pageData\s*=\s*(\{[\s\S]*?\});\s*<\/?script?/);
    const pageDataJson = pageDataMatch?.[1] || text.match(/var\s+pageData\s*=\s*(\{[\s\S]*?\});/)?.[1];
    if (pageDataJson) {
      try {
        const pageData = JSON.parse(pageDataJson);
        const price = parseYen(pageData?.items?.price);
        if (price > 0) return price;
      } catch (_) {}
    }
  }
  return 0;
}

function extractStructuredDataCurrentPriceFromScripts() {
  for (const script of document.querySelectorAll('script')) {
    const text = script.textContent || '';
    if (script.type === 'application/ld+json') {
      try {
        const data = JSON.parse(text || '{}');
        const nodes = Array.isArray(data) ? data : [data];
        for (const node of nodes) {
          const offers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
          const price = parseYen(offers?.price);
          if (price > 0) return price;
        }
      } catch (_) {}
    }
  }
  return 0;
}

function extractCurrentPriceFromScripts() {
  // pageData belongs to the auction being viewed and uses the amount accepted by
  // Yahoo's bid form. JSON-LD may expose a tax-included display price, so only use
  // it when the auction-specific pageData is unavailable.
  return extractPageDataCurrentPriceFromScripts() || extractStructuredDataCurrentPriceFromScripts();
}

function extractCurrentAuctionPrice() {
  const fromScripts = extractCurrentPriceFromScripts();
  if (fromScripts > 0) return fromScripts;
  return extractProductPriceByLabel('\u73fe\u5728') || extractProductPriceByLabel('\u5373\u6c7a');
}

function getBodyText() {
  return getBodyTextWithoutProductDescription();
}

function isTaxIncludedPriceText(text) {
  return /\u7a0e\u8fbc|\uff08\s*\u7a0e\u8fbc\s*\uff09|\(\s*\u7a0e\u8fbc\s*\)/.test(String(text || ''));
}

function toTaxExcludedBidPrice(price, text, taxType) {
  const value = Number(price || 0);
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (taxType === 'tax_included' && value >= 10 && isTaxIncludedPriceText(text)) {
    return Math.floor((value / 1.1) + 1e-6);
  }
  return value;
}

function extractCurrentAuctionVisibleTaxExcludedPriceForBid(taxType) {
  const row = findProductPriceRow('\u73fe\u5728') || findProductPriceRow('\u5373\u6c7a');
  const productPrice = toTaxExcludedBidPrice(parseYen(row?.text || ''), row?.text || '', taxType);
  if (productPrice > 0) return productPrice;
  if (!isRebidRequiredText()) return 0;

  // A rebid dialog can render outside the product summary. This fallback is only
  // active after Yahoo explicitly asks for a rebid; it never scans page text.
  const selectors = [
    '[class*="priceValue"]',
    '[class*="PriceValue"]',
    '[class*="currentPrice"]',
    '[class*="CurrentPrice"]',
    '[data-price]',
    '[itemprop="price"]'
  ];
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (!el) continue;
    const text = el.textContent || '';
    const fromAttr = parseInt(String(el.getAttribute('data-price') || el.getAttribute('content') || '').replace(/,/g, ''), 10);
    const amount = fromAttr > 0 ? fromAttr : parseYen(text);
    if (amount > 0) return toTaxExcludedBidPrice(amount, text, taxType);
  }
  return 0;
}

function extractCurrentAuctionTaxExcludedPriceForBid(taxType, options = {}) {
  if (options.preferVisibleCurrentPrice) {
    const fromVisible = extractCurrentAuctionVisibleTaxExcludedPriceForBid(taxType);
    if (fromVisible > 0) return fromVisible;
  }

  const fromScripts = extractCurrentPriceFromScripts();
  if (fromScripts > 0) return fromScripts;

  return extractCurrentAuctionVisibleTaxExcludedPriceForBid(taxType);
}

function isYahooLoginPageUrl(href = window.location.href || '') {
  return /login\.yahoo\.co\.jp|account\.edit\.yahoo\.co\.jp/i.test(href);
}

function detectYahooLoginStatus() {
  const href = window.location.href;
  const isLoginUrl = isYahooLoginPageUrl(href);
  if (isLoginUrl) {
    return { status: 'failed', message: 'Yahoo login required' };
  }
  return { status: 'ok', message: '' };
}

function hasExplicitOutbidText(text = getBodyText()) {
  return /\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u306f\u3042\u308a\u307e\u305b\u3093/.test(text);
}

function isOutbidText(text = getBodyText()) {
  return hasExplicitOutbidText(text);
}

function isRebidRequiredText(text = getBodyText()) {
  return /\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059/.test(text);
}

function isYahooSystemBidFailureText(text = getBodyText()) {
  return /\u30b7\u30b9\u30c6\u30e0\u30a8\u30e9\u30fc|\u30a8\u30e9\u30fc\u304c\u767a\u751f\u3057\u307e\u3057\u305f|\u6b63\u5e38\u306b\u51e6\u7406\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f/.test(text) ||
    /\u3057\u3070\u3089\u304f\u6642\u9593\u3092\u304a\u3044\u3066|\u6642\u9593\u3092\u304a\u3044\u3066\u304b\u3089|\u6df7\u307f\u5408\u3063\u3066|\u3082\u3046\u4e00\u5ea6[^\u3002\uff01\uff1f!?]{0,30}\u304a\u8a66\u3057|\u30da\u30fc\u30b8\u3092\u8868\u793a\u3067\u304d\u307e\u305b\u3093/.test(text);
}

function isYahooBidAccessFailureText(text = getBodyText()) {
  return /\u5165\u672d\u306b\u5931\u6557\u3057\u307e\u3057\u305f|\u30aa\u30fc\u30af\u30b7\u30e7\u30f3\u306b\u30a2\u30af\u30bb\u30b9\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f/.test(text) ||
    isYahooSystemBidFailureText(text);
}

function isSellerBlacklistBidFailureText(text = getBodyText()) {
  if (!/\u5165\u672d\u306b\u5931\u6557\u3057\u307e\u3057\u305f/.test(text)) return false;
  return /\u51fa\u54c1\u8005\u306e\u30d6\u30e9\u30c3\u30af\u30ea\u30b9\u30c8\u306b\u767b\u9332\u3055\u308c\u3066\u3044\u308b\u305f\u3081[\s\S]{0,40}\u5165\u672d\u3067\u304d\u307e\u305b\u3093/.test(text) ||
    /\u3053\u306e\u51fa\u54c1\u8005\u306f\u3042\u306a\u305f\u306e\u30d6\u30e9\u30c3\u30af\u30ea\u30b9\u30c8\u306b\u767b\u9332\u3055\u308c\u3066\u3044\u308b\u305f\u3081[\s\S]{0,40}\u5165\u672d\u3067\u304d\u307e\u305b\u3093/.test(text);
}

function buildSellerBlacklistBidFailure(stage) {
  return {
    success: false,
    error: '\u5931\u8d25\uff1a\u5356\u5bb6\u9ed1\u540d\u5355',
    errorCode: /出品者のブラックリストに登録されているため/.test(getBodyText()) ? 'SELLER_BLACKLIST' : 'LOCAL_SELLER_BLACKLIST',
    resultUnknown: false,
    closeTab: true,
    ...buildBidPageDiagnostics(stage)
  };
}

function buildBidPageDiagnostics(stage) {
  const body = getBodyText().replace(/\s+/g, ' ').trim().slice(0, 1200);
  const href = window.location.href || '';
  const title = document.title || '';
  return {
    url: href,
    diagnostics: [
      `stage=${stage || ''}`,
      `url=${href}`,
      `title=${title}`,
      `body=${body}`
    ].join(',')
  };
}

function buildYahooSystemBidFailure(stage) {
  return {
    success: false,
    error: 'Yahoo bid failed: Yahoo system error page',
    closeTab: true,
    ...buildBidPageDiagnostics(stage)
  };
}

function hasBidSuccessText(text = getBodyText()) {
  return /\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f|\u5165\u672d\u3092\u53d7\u3051\u4ed8\u3051\u307e\u3057\u305f|\u5165\u672d\u3057\u307e\u3057\u305f|\u843d\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f|\u843d\u672d\u3057\u307e\u3057\u305f|\u843d\u672d\u3092\u53d7\u3051\u4ed8\u3051\u307e\u3057\u305f|\u3053\u306e\u5546\u54c1\u3092\u843d\u672d\u3057\u307e\u3057\u305f\u304c|\u307e\u3060\u8cfc\u5165\u624b\u7d9a\u304d\u304c\u5b8c\u4e86\u3057\u3066\u3044\u307e\u305b\u3093/.test(text) ||
    /\u8cfc\u5165\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f|\u3054\u8cfc\u5165\u3042\u308a\u304c\u3068\u3046\u3054\u3056\u3044\u307e\u3059/.test(text);
}

function isBuyoutThankYouPage(pathname = window.location.pathname) {
  return /\/order\/thank-you\b/.test(pathname);
}

function isBidDonePage(pathname = window.location.pathname) {
  return /\/jp\/auction\/[a-zA-Z]?\d{8,10}\/bid\/done\b/.test(pathname);
}

function markFinalBidSubmissionStarted() {
  window.__G_DAIPAI_FINAL_BID_SUBMITTED__ = true;
  window.__G_DAIPAI_SUCCESS_TEXT_BEFORE_FINAL_BID__ = hasBidSuccessText();
}

function isHighestBidderText(text = getBodyText(), pathname = window.location.pathname) {
  if (isBuyoutThankYouPage(pathname)) return true;

  // Product descriptions, store notices, and seller messages can contain phrases
  // such as "bid completed" as instructions. A Yahoo completion URL is authoritative.
  if (isBidDonePage(pathname)) {
    // Yahoo can leave hidden/recommended UI text such as "rebid required" or a
    // generic system-error notice in the document after a successful navigation.
    // The account-specific highest-bidder sentence on /bid/done is stronger
    // evidence than those unrelated strings. A real explicit outbid sentence
    // remains authoritative.
    if (hasExplicitOutbidText(text)) return false;
    if (/\u3042\u306a\u305f\u304c\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u3059!?/.test(text)) return true;
    if (isRebidRequiredText(text)) return false;
    return hasBidSuccessText(text);
  }

  if (hasExplicitOutbidText(text)) return false;
  if (isRebidRequiredText(text)) return false;

  // Some Yahoo purchase flows update in place without changing the URL. In that
  // case, accept success text only when it appeared after this script clicked the
  // final submit action and was not already present in seller-provided page text.
  return window.__G_DAIPAI_FINAL_BID_SUBMITTED__ === true &&
    window.__G_DAIPAI_SUCCESS_TEXT_BEFORE_FINAL_BID__ === false &&
    hasBidSuccessText(text);
}

function isOutbidPage() {
  return isOutbidText();
}

function isHighestBidderPage() {
  return isHighestBidderText();
}

function getCurrentBidderStatusText() {
  const isCurrentHighestText = text => /\u3042\u306a\u305f\u304c\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u3059!?/.test(text);
  const readText = node => normalizeVisibleText(node?.innerText || node?.textContent || '');
  const isVisible = node => {
    if (!node || node.hidden || node.getAttribute?.('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle?.(node);
    return !style || (style.display !== 'none' && style.visibility !== 'hidden');
  };
  const explicitRegionSelector = '#itemStatus,[role="status"],[aria-live="polite"],[aria-live="assertive"]';
  for (const region of document.querySelectorAll(explicitRegionSelector)) {
    if (!isVisible(region)) continue;
    const text = readText(region);
    if (isCurrentHighestText(text)) return text;
  }

  // The highest-bidder banner sits above the product summary. Anchor on its exact
  // sentence and walk only nearby ancestors so seller text/recommendations cannot match.
  for (const label of document.querySelectorAll('p,span,strong,div')) {
    if (!isVisible(label)) continue;
    const labelText = readText(label);
    if (!/^\u3042\u306a\u305f\u304c\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u3059!?/.test(labelText)) continue;
    if (/\u81ea\u52d5\u5165\u672d\u4e0a\u9650/.test(labelText)) return labelText;
    let node = label.parentElement;
    for (let depth = 0; node && node !== document.body && depth < 5; depth += 1, node = node.parentElement) {
      const text = readText(node);
      if (isCurrentHighestText(text) && /\u81ea\u52d5\u5165\u672d\u4e0a\u9650/.test(text)) return text;
    }
    return labelText;
  }
  return '';
}

function hasCurrentHighestBidderNotice(text = getCurrentBidderStatusText()) {
  return /\u3042\u306a\u305f\u304c\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u3059!?/.test(text);
}

function extractAutoBidLimit(text = getCurrentBidderStatusText()) {
  const match = String(text || '').match(/\u81ea\u52d5\u5165\u672d\u4e0a\u9650[^\d]{0,30}([\d,]+)\s*\u5186?/);
  return match ? parseInt(match[1].replace(/,/g, ''), 10) || 0 : 0;
}

function hasRaiseBidPrompt() {
  const text = getBodyText();
  return /\u5024\u6bb5\u3092\u4e0a\u3052\u3066\u5165\u672d/.test(text);
}

function getBidActionRegionText() {
  const regionSelector = [
    '[role="dialog"]',
    '[aria-modal="true"]',
    '.ReactModal__Content',
    'form[action*="bid" i]',
    'form[action*="auction" i]',
    'form'
  ].join(',');
  const priceInputSelectors = [
    'input[name="bid"]',
    'input[name="Bid"]',
    'input[name*="price" i]',
    'input[id*="price" i]',
    'input[type="number"]'
  ];
  const isBidRegionText = text => /\u7a0e\u8fbc\u5408\u8a08\u91d1\u984d/.test(text) && /\u78ba\u8a8d\u3059\u308b|\u78ba\u8a8d|\u5165\u672d\u3059\u308b/.test(text);
  const readRegionText = region => normalizeVisibleText(region?.innerText || region?.textContent || '');

  const priceInput = priceInputSelectors.map(selector => document.querySelector(selector)).find(Boolean) || null;
  const inputRegion = priceInput?.closest?.(regionSelector) || null;
  const inputRegionText = readRegionText(inputRegion);
  if (isBidRegionText(inputRegionText)) return inputRegionText;

  for (const region of document.querySelectorAll(regionSelector)) {
    const text = readRegionText(region);
    if (isBidRegionText(text)) return text;
  }

  // Yahoo may render the bid panel without a form/dialog wrapper. Anchor on the
  // exact total label and walk only its nearby ancestors; never fall back to body.
  const labelSelector = 'dt,th,label,p,span,strong';
  for (const label of document.querySelectorAll(labelSelector)) {
    if (!/^\u7a0e\u8fbc\u5408\u8a08\u91d1\u984d(?:\s|\uff1a|:|$)/.test(normalizeVisibleText(label.textContent))) continue;
    let node = label.parentElement;
    for (let depth = 0; node && node !== document.body && depth < 6; depth += 1, node = node.parentElement) {
      const text = readRegionText(node);
      if (isBidRegionText(text)) return text;
    }
  }
  return '';
}

function extractTaxIncludedTotal() {
  const match = getBidActionRegionText().match(/\u7a0e\u8fbc\u5408\u8a08\u91d1\u984d[^\d]{0,30}([\d,]+)\s*\u5186?/);
  return match ? parseInt(match[1].replace(/,/g, ''), 10) || 0 : 0;
}

function isBidInputPage() {
  return Boolean(getBidActionRegionText());
}

function getTaxIncludedBidPrice(bidPrice, taxType) {
  const value = Number(bidPrice || 0);
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (taxType !== 'tax_included' || value < 10) return Math.floor(value);
  return Math.floor(value * 1.1);
}

function getYahooMinBidIncrement(currentPrice) {
  const value = Number(currentPrice || 0);
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value < 1000) return 10;
  if (value < 5000) return 100;
  if (value < 10000) return 250;
  if (value < 50000) return 500;
  return 1000;
}

function inferCurrentPriceFromYahooDefaultBidPrice(defaultBidPrice) {
  const value = Number(defaultBidPrice || 0);
  if (!Number.isFinite(value) || value <= 0) return 0;
  const increments = [10, 100, 250, 500, 1000];
  for (const increment of increments) {
    const current = value - increment;
    if (current > 0 && getYahooMinBidIncrement(current) === increment) {
      return current;
    }
  }
  return 0;
}

function resolveThreeStageMultiBidPrice({ currentPrice, maxPrice, increment }) {
  const current = Number(currentPrice || 0);
  const max = Number(maxPrice || 0);
  const step = Number(increment || 0);
  if (!current || !max || !step) return 0;

  const minIncrement = getYahooMinBidIncrement(current);
  const minimumValidBid = current + Math.max(minIncrement, 1);
  const firstTarget = Math.ceil(max * 0.5);
  const finalStart = Math.floor(max - (step * 10));
  if (firstTarget >= finalStart) {
    return current + step;
  }

  if (current >= finalStart) {
    return current + step;
  }

  const middleSpan = finalStart - firstTarget;
  const middleStepCount = Math.max(1, Math.min(5, Math.floor(middleSpan / step)));
  const middleStep = Math.max(step, Math.ceil(middleSpan / middleStepCount));
  const candidates = [firstTarget];
  for (let target = firstTarget + middleStep; target < finalStart; target += middleStep) {
    candidates.push(target);
  }
  candidates.push(finalStart);

  const stagedCandidate = candidates.find(candidate => candidate >= minimumValidBid);
  return stagedCandidate || (current + step);
}

function resolveMultiBidNextBidPrice({ currentPrice, maxPrice, userMaxPrice, increment, taxType }) {
  const current = Number(currentPrice || 0);
  const max = Number(maxPrice || 0);
  const userMax = Number(userMaxPrice || 0);
  const step = Number(increment || 0);
  if (!current || !max || !userMax || !step) {
    return { success: false, error: 'multi bid price data missing', closeTab: true };
  }

  const minIncrement = getYahooMinBidIncrement(current);
  const nextBidPrice = resolveThreeStageMultiBidPrice({ currentPrice: current, maxPrice: max, increment: step }) || (current + step);
  const nextBidTaxIncludedPrice = getTaxIncludedBidPrice(nextBidPrice, taxType);
  const maxBidTaxIncludedPrice = getTaxIncludedBidPrice(max, taxType);
  const canBidAtMax = max - current >= minIncrement && maxBidTaxIncludedPrice <= userMax;
  const shouldCapToMax = nextBidTaxIncludedPrice > userMax ||
    current + minIncrement * 2 + step > max;

  if (shouldCapToMax && canBidAtMax) {
    return {
      success: true,
      bidPrice: Math.floor(max),
      cappedToMax: true,
      minIncrement
    };
  }

  if (nextBidTaxIncludedPrice > userMax) {
    return {
      success: false,
      error: `bid amount ${nextBidTaxIncludedPrice} JPY \u5df2\u9ad8\u4e8e\u6700\u9ad8\u4ef7 ${userMax} JPY; stop bidding`,
      currentPrice: nextBidTaxIncludedPrice,
      maxPrice: userMax,
      closeTab: true
    };
  }

  return {
    success: true,
    bidPrice: Math.floor(nextBidPrice),
    minIncrement
  };
}

function isFinalAgreeButtonText(text) {
  return /\u540c\u610f.*(?:\u5165\u672d|\u843d\u672d)|\u4e0a\u8a18.*(?:\u5165\u672d|\u843d\u672d)/.test(text);
}

function isConfirmButtonText(text) {
  return /\u78ba\u8a8d|\u78ba\u8a8d\u753b\u9762|\u5165\u672d\u5185\u5bb9|\u6b21\u3078/.test(text);
}

function isInstantBuyButtonText(text) {
  return /\u4eca\u3059\u3050\u843d\u672d/.test(text);
}

function isStorePurchaseButtonText(text) {
  return /\u8cfc\u5165\u624b\u7d9a\u304d\u3078/.test(text);
}

function isBidEntryButtonText(text, bidMode = 'bid') {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (bidMode === 'buyout') {
    return /\u4eca\u3059\u3050\u843d\u672d/.test(normalized) || isStorePurchaseButtonText(normalized);
  }
  return /(?:^| )\u5165\u672d\u3059\u308b(?: |$)|\u5024\u6bb5\u3092\u4e0a\u3052\u3066\u5165\u672d/.test(normalized);
}

function buildPriceTooHighResult(currentPrice, maxPrice) {
  return {
    success: false,
    error: `current price ${currentPrice} JPY \u5df2\u9ad8\u4e8e\u6700\u9ad8\u4ef7 ${maxPrice} JPY; stop bidding`,
    currentPrice,
    maxPrice,
    closeTab: true
  };
}

function validateUserMaxBidLimit(taxTotal, bidPrice, userMaxPrice, taxType) {
  const numericTaxTotal = Number(taxTotal || 0);
  const numericUserMaxPrice = Number(userMaxPrice || 0);
  const plannedTaxIncludedPrice = getTaxIncludedBidPrice(bidPrice, taxType);

  if (numericTaxTotal > 0 && numericTaxTotal > numericUserMaxPrice) {
    return {
      success: false,
      error: `tax included total ${numericTaxTotal} JPY \u5df2\u9ad8\u4e8e\u6700\u9ad8\u4ef7 ${numericUserMaxPrice} JPY; stop bidding`,
      currentPrice: numericTaxTotal,
      maxPrice: numericUserMaxPrice,
      closeTab: true
    };
  }

  if (plannedTaxIncludedPrice > numericUserMaxPrice) {
    return {
      success: false,
      error: `bid amount ${plannedTaxIncludedPrice} JPY \u5df2\u9ad8\u4e8e\u6700\u9ad8\u4ef7 ${numericUserMaxPrice} JPY; stop bidding`,
      currentPrice: plannedTaxIncludedPrice,
      maxPrice: numericUserMaxPrice,
      closeTab: true
    };
  }

  return null;
}
async function waitForBidOutcome(timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let sawRebidRequiredAt = 0;
  while (Date.now() < deadline) {
    if (isHighestBidderPage() ||
      (window.__G_DAIPAI_FINAL_BID_SUBMITTED__ === true && hasCurrentHighestBidderNotice())) {
      return { success: true };
    }
    if (isYahooSystemBidFailureText()) {
      return buildYahooSystemBidFailure('wait-outcome-system-error');
    }
    if (isSellerBlacklistBidFailureText()) {
      return buildSellerBlacklistBidFailure('wait-outcome-seller-blacklist');
    }
    if (isYahooBidAccessFailureText()) {
      return { success: false, error: 'Yahoo bid access failed', closeTab: true };
    }
    if (isOutbidPage()) {
      return { success: false, error: 'outbid after bid', outbid: true, closeTab: true };
    }
    if (isRebidRequiredText()) {
      if (!sawRebidRequiredAt) sawRebidRequiredAt = Date.now();
      if (Date.now() - sawRebidRequiredAt >= MULTI_BID_REBID_STABLE_DELAY_MS) {
        return { success: false, rebidRequired: true, error: 'Rebid required: current bid is not high enough', closeTab: true };
      }
    } else {
      sawRebidRequiredAt = 0;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (sawRebidRequiredAt) {
    return { success: false, rebidRequired: true, error: 'Rebid required: current bid is not high enough', closeTab: true };
  }
  return { success: false, error: 'bid result confirmation timeout', closeTab: true };
}

async function getTaskData() {
  const result = await chrome.storage.session.get(['currentTask']);
  return result.currentTask || null;
}

async function executeBidV3(maxPrice, options = {}) {
  const numericMaxPrice = Number(maxPrice);
  const numericUserMaxPrice = Number(options.userMaxPrice || maxPrice);
  const numericCurrentPrice = Number(options.currentPrice || 0);
  const numericMultiBidIncrement = Number(options.multiBidIncrement || 0);
  const taxType = options.taxType === 'tax_included' ? 'tax_included' : 'tax_zero';
  const bidMode = options.bidMode === 'buyout' ? 'buyout' : 'bid';
  const productType = options.productType === 'store' ? 'store' : 'normal';
  const storeConfirmationHandled = options.storeConfirmationHandled === true;
  const strategy = options.strategy || 'direct';
  const taskId = options.taskId || null;
  const bodyText = getBodyText();
  const visibleBodyText = normalizeVisibleText(document.body?.innerText || bodyText);

  // A normal bid submit can navigate to /bid/done and close the original
  // extension message channel. If background reinjects this script, recognize
  // the completed state before evaluating broad page text and never submit twice.
  if (isBidDonePage() &&
    isHighestBidderText(visibleBodyText) &&
    /\u3042\u306a\u305f\u304c\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u3059!?/.test(visibleBodyText)) {
    return {
      success: true,
      noBid: true,
      closeTab: true,
      bidPrice: numericMaxPrice,
      stage: 'bid-done-highest'
    };
  }

  if (isYahooSystemBidFailureText(bodyText)) {
    return buildYahooSystemBidFailure('execute-start-system-error');
  }

  if (isSellerBlacklistBidFailureText(bodyText)) {
    return buildSellerBlacklistBidFailure('execute-start-seller-blacklist');
  }

  if (isYahooLoginPageUrl()) {
    return { success: false, error: 'Yahoo login required' };
  }

  if (isYahooBidAccessFailureText(bodyText)) {
    return { success: false, error: 'Yahoo bid failed: \u30aa\u30fc\u30af\u30b7\u30e7\u30f3\u306b\u30a2\u30af\u30bb\u30b9\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f', closeTab: true };
  }

  if (bidMode === 'buyout' && Number(extractProductData()?.buyoutPrice || numericMaxPrice || 0) <= 0) {
    return { success: false, error: 'buyout price not found', closeTab: true };
  }

  if (strategy !== 'multi_bid' && isOutbidPage()) {
    return { success: false, error: 'outbid after bid', outbid: true, closeTab: true };
  }

  if (strategy !== 'multi_bid' && isRebidRequiredText()) {
    return {
      success: false,
      error: 'Rebid required: current bid is not high enough',
      outbid: true,
      closeTab: true
    };
  }

  function textOf(el) {
    return `${el.textContent || ''} ${el.value || ''} ${el.getAttribute('aria-label') || ''} ${el.title || ''}`
      .replace(/\s+/g, ' ')
      .trim();
  }

  function clickableSelector() {
    return [
      'a',
      'button',
      'input[type="button"]',
      'input[type="submit"]',
      'input[type="image"]',
      '[role="button"]',
      '[onclick]'
    ].join(',');
  }

  function isUnsafeClickableTarget(el) {
    const href = el?.href || el?.getAttribute?.('href') || '';
    return /support\.yahoo-net\.jp|\/PccAuctions\/|\/jp\/auction\/[a-zA-Z]?\d{8,10}/i.test(href);
  }

  function findClickable(patterns) {
    const selector = clickableSelector();
    const modal = findActiveDialog();
    const modalMatch = findClickableWithin(modal, selector, patterns);
    if (modalMatch) return modalMatch;

    const direct = [...document.querySelectorAll(selector)].find(el => {
      return isClickableElement(el) &&
        patterns.some(pattern => pattern.test(textOf(el)));
    });
    if (direct) return direct;

    const textNodeOwner = [...document.querySelectorAll('body *')]
      .find(el => patterns.some(pattern => pattern.test(textOf(el))));
    const closest = textNodeOwner?.closest(selector) || null;
    return closest && isClickableElement(closest) ? closest : null;
  }

  function findBuyoutReviewConfirmButton() {
    const selector = clickableSelector();
    const isExactConfirm = el => /^\s*\u78ba\u8a8d\u3059\u308b\s*$/.test(textOf(el));
    const controls = [...document.querySelectorAll(selector)]
      .filter(el => isClickableElement(el) && isExactConfirm(el));
    return controls.find(el => /_cl_link:confirm/.test(String(el.getAttribute?.('data-cl-params') || ''))) ||
      controls.find(el => String(el.tagName || '').toUpperCase() === 'A') ||
      controls[0] ||
      null;
  }

  function isBuyoutFinalPurchaseButton(el) {
    return /\u8cfc\u5165\u3092\u78ba\u5b9a\u3059\u308b/.test(textOf(el));
  }

  function findBuyoutFinalPurchaseButton() {
    const selector = clickableSelector();
    const modal = findActiveDialog();
    const modalMatch = modal?.querySelectorAll
      ? [...modal.querySelectorAll(selector)].find(el => isClickableElement(el) && isBuyoutFinalPurchaseButton(el))
      : null;
    if (modalMatch) return modalMatch;

    return [...document.querySelectorAll(selector)]
      .find(el => isClickableElement(el) && isBuyoutFinalPurchaseButton(el)) || null;
  }

  function hasStoreConfirmationSectionForBuyout() {
    const block = document.querySelector('#cartopt');
    if (!block || !isClickableElement(block)) return false;
    const title = [...block.querySelectorAll('h1,h2,h3,h4,th,dt,div,section,p,span')]
      .find(el => /^\s*\u30b9\u30c8\u30a2\u304b\u3089\u306e\u78ba\u8a8d\u4e8b\u9805\s*$/.test(textOf(el)) && isClickableElement(el));
    const change = block.querySelector('a[data-cl-params*="_cl_link:cartopt"], a');
    return Boolean(title && change && isClickableElement(change));
  }

  function findActiveDialog() {
    const dialogs = [
      ...document.querySelectorAll('[role="dialog"], [aria-modal="true"], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]')
    ].filter(el => isClickableElement(el));
    return dialogs.find(el => /\u5165\u672d|\u843d\u672d|\u78ba\u8a8d|\u5165\u672d\u984d/.test(textOf(el))) || null;
  }

  function findClickableWithin(container, selector, patterns) {
    if (!container?.querySelectorAll) return null;
    return [...container.querySelectorAll(selector)].find(el => {
      return isClickableElement(el) &&
        patterns.some(pattern => pattern.test(textOf(el)));
    }) || null;
  }

  function findRebidRequiredDialog() {
    const dialogs = [
      ...document.querySelectorAll('[role="dialog"], [aria-modal="true"], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]')
    ].filter(el => isClickableElement(el));
    const matchedDialog = dialogs.find(el => /\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059/.test(textOf(el)));
    if (matchedDialog) return matchedDialog;
    return [...document.querySelectorAll('body *')]
      .filter(el => isClickableElement(el))
      .find(el => /\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059/.test(textOf(el))) || null;
  }

  function findRebidSubmitButton(container) {
    const selector = clickableSelector();
    const controls = container?.querySelectorAll
      ? [...container.querySelectorAll(selector)]
      : [];
    const exactContainerButton = controls.find(el => {
      const text = textOf(el);
      return isClickableElement(el) && /^\s*\u5165\u672d\u3059\u308b\s*$/.test(text);
    });
    if (exactContainerButton) return exactContainerButton;

    return [...document.querySelectorAll(selector)].find(el => {
      const text = textOf(el);
      const clParams = String(el.getAttribute?.('data-cl-params') || '');
      return isClickableElement(el) &&
        /^\s*\u5165\u672d\u3059\u308b\s*$/.test(text) &&
        /(?:^|;)_cl_vmodule:rebid(?:;|$)/.test(clParams) &&
        /(?:^|;)_cl_link:cnfbtn(?:;|$)/.test(clParams);
    }) || null;
  }

  function fillBidPriceInput(bidPrice) {
    const priceInput = findPriceInput();
    if (!priceInput) {
      return { success: false, error: 'price input not found' };
    }
    priceInput.focus();
    priceInput.value = String(bidPrice);
    priceInput.dispatchEvent(new Event('input', { bubbles: true }));
    priceInput.dispatchEvent(new Event('change', { bubbles: true }));
    return { success: true, input: priceInput };
  }

  function reportBidProgress(stage) {
    if (strategy !== 'multi_bid' || !taskId) return;
    try {
      chrome.runtime.sendMessage({ type: 'BID_PROGRESS', taskId, stage });
    } catch (_) {}
  }

  function resolveNextMultiBidPrice() {
    const isRebid = isRebidRequiredText();
    const pageCurrentTaxExcludedPrice = extractCurrentAuctionTaxExcludedPriceForBid(taxType, {
      preferVisibleCurrentPrice: isRebidRequiredText()
    }) || numericCurrentPrice;
    const defaultInputCurrentPrice = isRebid
      ? inferCurrentPriceFromYahooDefaultBidPrice(parseYen(findPriceInput()?.value || ''))
      : 0;
    const currentTaxExcludedPrice = defaultInputCurrentPrice || pageCurrentTaxExcludedPrice || 0;
    return resolveMultiBidNextBidPrice({
      currentPrice: currentTaxExcludedPrice,
      maxPrice: numericMaxPrice,
      userMaxPrice: numericUserMaxPrice,
      increment: numericMultiBidIncrement,
      taxType
    });
  }

  function findBidEntryButton(mode = 'bid') {
    const selector = clickableSelector();
    return [...document.querySelectorAll(selector)].find(el => {
      return isClickableElement(el) &&
        isBidEntryButtonText(textOf(el), mode);
    }) || null;
  }

  function findBulkPurchaseCheckbox() {
    if (!/\u3053\u306e\u51fa\u54c1\u8005\u306e\u4ed6\u306e\u5546\u54c1\u3068\u307e\u3068\u3081\u3066\u8cfc\u5165\u3059\u308b/.test(getBodyText())) {
      return null;
    }
    const cssEscape = value => {
      try {
        if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(String(value));
      } catch (_) {}
      return String(value).replace(/["\\]/g, '\\$&');
    };
    const checkboxes = [
      ...document.querySelectorAll('input[type="checkbox"], [role="checkbox"]')
    ];
    const matched = checkboxes.find(el => {
      const forLabel = el.id ? document.querySelector?.(`label[for="${cssEscape(el.id)}"]`) : null;
      const labelText = [
        textOf(el),
        el.closest?.('label')?.textContent || '',
        forLabel?.textContent || '',
        el.parentElement?.textContent || ''
      ].join(' ');
      return /\u3053\u306e\u51fa\u54c1\u8005.*\u4ed6\u306e\u5546\u54c1.*\u307e\u3068\u3081\u3066\u8cfc\u5165/.test(labelText);
    });
    return matched || (checkboxes.length === 1 ? checkboxes[0] : null);
  }

  function hasBulkPurchasePrompt() {
    return /\u3053\u306e\u51fa\u54c1\u8005\u306e\u4ed6\u306e\u5546\u54c1\u3068\u307e\u3068\u3081\u3066\u8cfc\u5165\u3059\u308b/.test(getBodyText());
  }

  function isBulkPurchaseCheckboxChecked(el) {
    return el?.checked === true || el?.getAttribute?.('aria-checked') === 'true';
  }

  function findBulkPurchaseClickTarget(el) {
    const cssEscape = value => {
      try {
        if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(String(value));
      } catch (_) {}
      return String(value).replace(/["\\]/g, '\\$&');
    };
    const closestLabel = el?.closest?.('label');
    const forLabel = el?.id ? document.querySelector?.(`label[for="${cssEscape(el.id)}"]`) : null;
    const parent = el?.parentElement || null;
    return [closestLabel, forLabel, parent, el].find(candidate => candidate && isClickableElement(candidate)) || el;
  }

  function forceCheckCheckbox(el) {
    if (!el) return;
    try {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked');
      if (descriptor?.set && el instanceof HTMLInputElement) descriptor.set.call(el, true);
      else el.checked = true;
    } catch (_) {
      el.checked = true;
    }
    el.setAttribute?.('aria-checked', 'true');
    el.dispatchEvent?.(new Event('input', { bubbles: true }));
    el.dispatchEvent?.(new Event('change', { bubbles: true }));
  }

  function findBulkPurchaseInstantBuyButton() {
    const selector = clickableSelector();
    return [...document.querySelectorAll(selector)].find(el => {
      return isClickableElement(el) && /\u4eca\u3059\u3050\u843d\u672d/.test(textOf(el));
    }) || null;
  }

  async function waitForBulkPurchaseInstantBuyButton(timeoutMs = 2500) {
    const deadline = Date.now() + timeoutMs;
    let button = findBulkPurchaseInstantBuyButton();
    while (!button && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
      button = findBulkPurchaseInstantBuyButton();
    }
    return button;
  }

  function isClickableElement(el) {
    if (!el || el.disabled || isUnsafeClickableTarget(el)) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }

  async function waitForClickable(patterns, timeoutMs = 1500) {
    const deadline = Date.now() + timeoutMs;
    let found = findClickable(patterns);
    while (!found && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
      found = findClickable(patterns);
    }
    return found;
  }

  function clickElement(el) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    el.focus?.();
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, view: window }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, view: window }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
    if (el.type === 'submit') {
      try {
        el.closest?.('form')?.requestSubmit?.(el);
      } catch (_) {}
    }
    el.click();
  }

  async function executeMultiBidLoop(attempt = 0) {
    if (attempt > 20) {
      return { success: false, error: 'multi bid retry limit exceeded', closeTab: true };
    }

    if (isHighestBidderPage()) {
      return { success: true, noBid: true, stage: 'already-highest' };
    }

    const autoBidLimit = extractAutoBidLimit();
    if (hasCurrentHighestBidderNotice() && autoBidLimit) {
      if (autoBidLimit >= numericMaxPrice) {
        return {
          success: true,
          noBid: true,
          closeTab: true,
          autoBidLimit,
          bidPrice: autoBidLimit,
          stage: 'multi-max-already-set'
        };
      }
      const currentTaxExcludedPrice = extractCurrentAuctionTaxExcludedPriceForBid(taxType) || numericCurrentPrice;
      const plannedBidPrice = currentTaxExcludedPrice && numericMultiBidIncrement
        ? currentTaxExcludedPrice + numericMultiBidIncrement
        : numericMaxPrice;
      const skipResult = buildSkipWhenWithinAutoBidLimit(plannedBidPrice);
      if (skipResult) return skipResult;
    }

    if (isRebidRequiredText()) {
      const rebidDialog = findRebidRequiredDialog();
      const rebidSubmitButton = findRebidSubmitButton(rebidDialog);
      if (rebidSubmitButton) {
        const nextBid = resolveNextMultiBidPrice();
        if (!nextBid.success) return nextBid;
        const inputResult = fillBidPriceInput(nextBid.bidPrice);
        if (!inputResult.success) return inputResult;
        reportBidProgress('rebid-price-filled');
        await sleep(MULTI_BID_REBID_SUBMIT_DELAY_MS);
        markFinalBidSubmissionStarted();
        clickElement(rebidSubmitButton);
        reportBidProgress('rebid-submitted');
        const outcome = await waitForBidOutcome();
        if (!outcome.success && outcome.rebidRequired) {
          await sleep(MULTI_BID_PAGE_STEP_DELAY_MS);
          return executeMultiBidLoop(attempt + 1);
        }
        if (!outcome.success && outcome.outbid) {
          return { success: true, noBid: true, notHighest: true, closeTab: true, stage: 'multi-not-highest-stop' };
        }
        if (!outcome.success) return outcome;
        return { success: true, bidPrice: nextBid.bidPrice, stage: 'multi-rebid-submitted' };
      }
      return { success: false, error: 'rebid submit button not found in active dialog', closeTab: true };
    }

    const finalAgreeBtn = findClickable([/\u540c\u610f.*\u5165\u672d/, /\u4e0a\u8a18.*\u5165\u672d/]);
    if (finalAgreeBtn) {
      markFinalBidSubmissionStarted();
      clickElement(finalAgreeBtn);
      reportBidProgress('final-agree-submitted');
      const outcome = await waitForBidOutcome();
      if (!outcome.success && outcome.rebidRequired) {
        await sleep(MULTI_BID_PAGE_STEP_DELAY_MS);
        return executeMultiBidLoop(attempt + 1);
      }
      if (!outcome.success && outcome.outbid) {
        return { success: true, noBid: true, notHighest: true, closeTab: true, stage: 'multi-not-highest-stop' };
      }
      if (!outcome.success) return outcome;
      return { success: true, bidPrice: numericMaxPrice, stage: 'multi-final-submitted' };
    }

    if (isBidInputPage()) {
      const taxTotal = extractTaxIncludedTotal();
      if (taxTotal > 0 && taxTotal > numericUserMaxPrice) {
        return {
          success: false,
          error: `tax included total ${taxTotal} JPY \u5df2\u9ad8\u4e8e\u6700\u9ad8\u4ef7 ${numericUserMaxPrice} JPY; stop bidding`,
          currentPrice: taxTotal,
          maxPrice: numericUserMaxPrice,
          closeTab: true
        };
      }
      const nextBid = resolveNextMultiBidPrice();
      if (!nextBid.success) return nextBid;
      const inputResult = fillBidPriceInput(nextBid.bidPrice);
      if (!inputResult.success) return inputResult;
      reportBidProgress('bid-price-filled');
      const confirmBtn = await waitForClickable([/\u78ba\u8a8d\u3059\u308b/, /\u78ba\u8a8d/]);
      if (!confirmBtn) {
        return { success: false, error: 'confirm button not found' };
      }
      await sleep(MULTI_BID_INPUT_SUBMIT_DELAY_MS);
      markFinalBidSubmissionStarted();
      clickElement(confirmBtn);
      reportBidProgress('confirm-clicked');
      await sleep(MULTI_BID_PAGE_STEP_DELAY_MS);
      return executeMultiBidLoop(attempt + 1);
    }

    const bidEntryBtn = findBidEntryButton('bid');
    if (!bidEntryBtn) {
      return { success: false, error: 'bid button not found' };
    }
    clickElement(bidEntryBtn);
    reportBidProgress('bid-entry-clicked');
    await sleep(MULTI_BID_PAGE_STEP_DELAY_MS);
    return executeMultiBidLoop(attempt + 1);
  }

  function findPriceInput() {
    const direct = document.querySelector('input[name="bid"]') ||
      document.querySelector('input[name="Bid"]') ||
      document.querySelector('input[name*="price" i]') ||
      document.querySelector('input[id*="price" i]') ||
      document.querySelector('input[type="number"]');
    if (direct) return direct;

    return [...document.querySelectorAll('input[type="text"], input:not([type])')]
      .find(el => {
        const text = `${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''} ${el.closest('label')?.textContent || ''}`;
        return !el.disabled && !el.readOnly && /bid|price|\u5165\u672d|\u91d1\u984d|\u6700\u9ad8|\u5186/i.test(text);
      });
  }

  function validateCurrentPrice() {
    if (bidMode === 'buyout') return null;
    // Use auction-scoped pageData first. Broad visible-price selectors can match
    // recommendation cards, while JSON-LD can expose a tax-included display price.
    // The server snapshot is already normalized to the bid form's tax-excluded yen.
    const currentPrice = extractPageDataCurrentPriceFromScripts() || numericCurrentPrice;
    if (currentPrice > 0 && currentPrice > numericMaxPrice) {
      return buildPriceTooHighResult(currentPrice, numericMaxPrice);
    }
    return null;
  }

  function validateUserMaxBeforeSubmit(bidPrice = numericMaxPrice) {
    if (bidMode === 'buyout') return null;
    const taxTotal = extractTaxIncludedTotal();
    return validateUserMaxBidLimit(taxTotal, bidPrice, numericUserMaxPrice, taxType);
  }

  function buildSkipWhenWithinAutoBidLimit(plannedBidPrice) {
    const autoBidLimit = extractAutoBidLimit();
    if (!hasCurrentHighestBidderNotice() || !autoBidLimit) return null;
    if (Number(plannedBidPrice || 0) <= autoBidLimit) {
      return {
        success: true,
        noBid: true,
        noStatus: true,
        closeTab: true,
        autoBidLimit,
        bidPrice: plannedBidPrice,
        stage: 'skip-within-auto-bid-limit'
      };
    }
    return null;
  }

  if (strategy === 'multi_bid') {
    return executeMultiBidLoop();
  }

  const isDirectNormalBid = strategy === 'direct' && bidMode === 'bid' && productType === 'normal';
  if (isDirectNormalBid || /^\d+min$/.test(strategy)) {
    const autoBidLimit = extractAutoBidLimit();
    const canSkipBid = isDirectNormalBid ? autoBidLimit === numericMaxPrice : autoBidLimit >= numericMaxPrice;
    if (hasCurrentHighestBidderNotice() && canSkipBid) {
      return {
        success: true,
        noBid: true,
        closeTab: true,
        autoBidLimit,
        bidPrice: autoBidLimit,
        stage: isDirectNormalBid ? 'direct-max-already-set' : 'timed-max-already-set'
      };
    }
  }

  if (isHighestBidderPage()) {
    return { success: true, bidPrice: numericMaxPrice, stage: 'highest-bidder' };
  }

  if (bidMode === 'buyout') {
    const bulkPurchaseCheckbox = findBulkPurchaseCheckbox();
    const checked = isBulkPurchaseCheckboxChecked(bulkPurchaseCheckbox);
    if (bulkPurchaseCheckbox && !checked) {
      clickElement(findBulkPurchaseClickTarget(bulkPurchaseCheckbox));
      if (!isBulkPurchaseCheckboxChecked(bulkPurchaseCheckbox)) forceCheckCheckbox(bulkPurchaseCheckbox);
      const instantBuyButton = await waitForBulkPurchaseInstantBuyButton(10000);
      if (!instantBuyButton) {
        return { success: false, error: 'bulk purchase instant buy button did not appear after checkbox click', closeTab: true };
      }
      clickElement(instantBuyButton);
      await new Promise(resolve => setTimeout(resolve, 1200));
      return executeBidV3(numericMaxPrice, options);
    }
    if (hasBulkPurchasePrompt() &&
      !findBuyoutFinalPurchaseButton() &&
      !findBulkPurchaseInstantBuyButton()) {
      return { success: false, error: 'bulk purchase flow did not activate', closeTab: true };
    }
    if (productType === 'store' && !storeConfirmationHandled && hasStoreConfirmationSectionForBuyout()) {
      return {
        success: true,
        storeConfirmationRequired: true,
        stage: 'buyout-store-confirmation-required'
      };
    }
  }

  const finalAgreeBtn = bidMode === 'buyout'
    ? (findBuyoutFinalPurchaseButton() || findClickable([/\u540c\u610f.*\u843d\u672d/, /\u4e0a\u8a18.*\u843d\u672d/]))
    : findClickable([/\u540c\u610f.*\u5165\u672d/, /\u4e0a\u8a18.*\u5165\u672d/]);
  if (finalAgreeBtn) {
    const isBuyoutFinalPurchase = bidMode === 'buyout' && isBuyoutFinalPurchaseButton(finalAgreeBtn);
    if (isBuyoutFinalPurchase && window.__G_DAIPAI_BUYOUT_FINAL_CLICKED__) {
      const pendingOutcome = await waitForBidOutcome(10000);
      return pendingOutcome.success
        ? { success: true, bidPrice: numericMaxPrice, stage: 'buyout-final-completed-after-wait' }
        : { success: true, bidPrice: numericMaxPrice, pendingFinal: true, stage: 'buyout-final-waiting' };
    }
    const priceError = validateCurrentPrice();
    if (priceError) return priceError;
    const userMaxError = validateUserMaxBeforeSubmit();
    if (userMaxError) return userMaxError;
    if (isBuyoutFinalPurchase) window.__G_DAIPAI_BUYOUT_FINAL_CLICKED__ = true;
    markFinalBidSubmissionStarted();
    clickElement(finalAgreeBtn);
    const outcome = await waitForBidOutcome(
      isBuyoutFinalPurchase ? 10000 : DIRECT_BID_FINAL_OUTCOME_TIMEOUT_MS
    );
    if (isBuyoutFinalPurchase && !outcome.success) {
      return { success: true, bidPrice: numericMaxPrice, pendingFinal: true, stage: 'buyout-final-waiting' };
    }
    if (!outcome.success) return outcome;
    return { success: true, bidPrice: numericMaxPrice, stage: 'final-submitted' };
  }

  const priceInput = bidMode === 'buyout' ? null : findPriceInput();
  if (priceInput) {
    const priceError = validateCurrentPrice();
    if (priceError) return priceError;
    const userMaxError = validateUserMaxBeforeSubmit();
    if (userMaxError) return userMaxError;

    priceInput.focus();
    priceInput.value = String(numericMaxPrice);
    priceInput.dispatchEvent(new Event('input', { bubbles: true }));
    priceInput.dispatchEvent(new Event('change', { bubbles: true }));

    const confirmBtn = await waitForClickable([
      /\u78ba\u8a8d/,
      /\u78ba\u8a8d\u753b\u9762/,
      /\u5165\u672d\u5185\u5bb9/,
      /\u6b21\u3078/
    ]);
    if (!confirmBtn) {
      return { success: false, error: 'confirm button not found' };
    }
    markFinalBidSubmissionStarted();
    clickElement(confirmBtn);
    return { success: true, bidPrice: numericMaxPrice, pendingFinal: true, stage: 'confirm-clicked' };
  }

  const standaloneConfirmBtn = bidMode === 'buyout' ? findBuyoutReviewConfirmButton() : null;
  if (standaloneConfirmBtn) {
    clickElement(standaloneConfirmBtn);
    await new Promise(resolve => setTimeout(resolve, 1200));
    return executeBidV3(numericMaxPrice, options);
  }

  const priceError = validateCurrentPrice();
  if (priceError) return priceError;
  const userMaxError = validateUserMaxBeforeSubmit();
  if (userMaxError) return userMaxError;

  const bidEntryBtn = findBidEntryButton(bidMode);
  if (!bidEntryBtn) {
    return { success: false, error: bidMode === 'buyout' ? 'buyout button not found' : 'bid button not found' };
  }

  markFinalBidSubmissionStarted();
  clickElement(bidEntryBtn);
  await new Promise(resolve => setTimeout(resolve, 1200));
  return executeBidV3(numericMaxPrice, options);
}

function extractOrderHistory() {
  function extractAuctionIdFromHref(value) {
    const match = String(value || '').match(/[?&](?:aid|auctionId|aID)=([a-zA-Z]?\d{8,10})|\/jp\/auction\/([a-zA-Z]?\d{8,10})/);
    return match ? String(match[1] || match[2] || '').toLowerCase() : '';
  }

  function extractVisibleProductIds(text) {
    return [...String(text || '').matchAll(/\u5546\u54c1ID\s*[:\uff1a]\s*([a-zA-Z]?\d{8,10})/g)]
      .map(match => match[1].toLowerCase());
  }

  function getYahooWonRows() {
    const root = document.querySelector?.('#itm');
    if (root?.querySelectorAll) {
      const directRows = [
        ...root.querySelectorAll(':scope > ul > li'),
        ...root.querySelectorAll('ul > li')
      ].filter((row, index, rows) => rows.indexOf(row) === index);
      if (directRows.length) return directRows;
      const rootRows = [...root.querySelectorAll('li, article, tr')]
        .filter(row => row.querySelectorAll?.('a[href*="/jp/auction/"]')?.length);
      if (rootRows.length) return rootRows;
      const compatibilityRows = [...root.querySelectorAll('li, article, tr, div')]
        .filter(row => row.querySelectorAll?.('a[href*="/jp/auction/"]')?.length);
      if (compatibilityRows.length) return compatibilityRows;
    }
    return [...document.querySelectorAll('li, article, tr, div')];
  }

  function findContactLink(row, productId = '') {
    const links = row.querySelectorAll ? [...row.querySelectorAll('a')] : [];
    const contactLinks = links.filter(a => {
      const href = String(a.href || a.getAttribute?.('href') || '');
      return /contact\.auctions\.yahoo\.co\.jp|buy\.auctions\.yahoo\.co\.jp\/order/i.test(href) ||
        /\u53d6\u5f15\u9023\u7d61/.test(normalizeVisibleText(a.textContent));
    });
    if (!contactLinks.length) return null;
    if (productId) {
      const matched = contactLinks.find(a => {
        const href = String(a.href || a.getAttribute?.('href') || '');
        return extractAuctionIdFromHref(href) === productId || href.toLowerCase().includes(productId);
      });
      if (matched) return matched;
    }
    return contactLinks[0] || null;
  }

  function findInfoContainer(row, productId = '') {
    const candidates = row.querySelectorAll ? [...row.querySelectorAll('div')] : [];
    const matching = candidates.find(candidate => {
      const text = candidate.textContent || '';
      const visibleIds = extractVisibleProductIds(text);
      return productId
        ? visibleIds.includes(productId)
        : visibleIds.length === 1 && /\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}/.test(text);
    });
    return matching || row;
  }

  function findPriceElementText(container) {
    const candidates = container.querySelectorAll
      ? container.querySelectorAll('span, li, dd, td, p, strong, b')
      : [];
    for (const el of candidates) {
      const text = String(el.textContent || '').replace(/\s+/g, '').trim();
      const labeledMatch = text.match(/^(\d{1,3}(?:,\d{3})+|\d+)\s*(?:\u5186|JPY)$/i);
      if (labeledMatch) return labeledMatch[1];
    }
    return '';
  }

  function extractOrderPrice(text, container) {
    const value = String(text || '');
    const labeledPatterns = [
      /(?:\u843d\u672d\u4fa1\u683c|\u843d\u672d\u984d|\u843d\u672d\u91d1\u984d|\u652f\u6255\u91d1\u984d|\u5408\u8a08\u91d1\u984d)[^\d]{0,40}([\d,]+)\s*(?:\u5186|JPY)/i,
      /(?:winning\s*bid|winning\s*price|final\s*price|total)[^\d]{0,40}([\d,]+)\s*(?:\u5186|JPY)/i
    ];
    for (const pattern of labeledPatterns) {
      const match = value.match(pattern);
      if (match?.[1]) return match[1];
    }

    if (container) {
      const fromDom = findPriceElementText(container);
      if (fromDom) return fromDom;
    }

    const lines = value
      .split(/\n+|\r+|\s{2,}/)
      .map(line => line.trim())
      .filter(Boolean);
    for (const line of lines) {
      const match = line.match(/^([\d,]+)\s*(?:\u5186|JPY)$/i);
      if (match?.[1]) return match[1];
    }

    const safeYenAmount = value.match(/(\d{1,3}(?:,\d{3})+|\b\d{1,7})\s*(?:\u5186|JPY)/i);
    if (safeYenAmount?.[1]) return safeYenAmount[1];

    return '';
  }

  function extractWonTimeText(text) {
    const match = String(text || '').match(/(\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2})/);
    return match?.[1] || '';
  }

  function extractOrderShippingFeeText(text) {
    const value = String(text || '');
    if (/\u9001\u6599[^\n\r]{0,40}\u7740\u6255\u3044/.test(value)) return '\u7740\u6255\u3044';
    if (/\u9001\u6599[^\n\r]{0,40}\u7121\u6599/.test(value)) return '\u7121\u6599';
    if (/\u9001\u6599[^\n\r]{0,40}\u843d\u672d\u8005\u8ca0\u62c5/.test(value)) return '\u843d\u672d\u8005\u8ca0\u62c5';
    const match = value.match(/\u9001\u6599[^\d]{0,20}([\d,]+)\s*(?:\u5186|JPY)/i);
    return match?.[1] ? `${match[1].replace(/,/g, '')}\u5186` : '';
  }

  function extractOrderProductType(row) {
    const candidates = row.querySelectorAll
      ? [...row.querySelectorAll('span, li, dd, td, p, strong, b')]
      : [];
    if (candidates.some(el => normalizeVisibleText(el.textContent) === '\u30b9\u30c8\u30a2')) return 'store';
    const lines = String(row.textContent || '')
      .split(/\n+|\r+|\s{2,}/)
      .map(line => normalizeVisibleText(line))
      .filter(Boolean);
    return lines.some(line => line === '\u30b9\u30c8\u30a2') ? 'store' : 'normal';
  }

  const containers = getYahooWonRows();
  const seen = new Set();
  const orders = [];
  for (const item of containers) {
    if (!item?.querySelectorAll) continue;
    const rowText = item.textContent || '';
    const rowVisibleIds = [...new Set(extractVisibleProductIds(rowText))];
    if (rowVisibleIds.length > 1) continue;
    const rowAuctionLinks = [...item.querySelectorAll('a[href*="/jp/auction/"]')]
      .filter(a => extractAuctionIdFromHref(a.href));
    const rowAuctionIds = [...new Set(rowAuctionLinks.map(a => extractAuctionIdFromHref(a.href)).filter(Boolean))];
    if (rowAuctionIds.length > 1 && rowVisibleIds.length !== 1) continue;
    const contactLink = findContactLink(item, rowVisibleIds[0] || '');
    if (!contactLink?.href) continue;
    const contactProductId = extractAuctionIdFromHref(contactLink.href);
    const productId = rowVisibleIds[0] || contactProductId || (rowAuctionIds.length === 1 ? rowAuctionIds[0] : '');
    if (!productId) continue;
    const infoContainer = findInfoContainer(item, productId);
    const text = infoContainer.textContent || rowText;
    const link = [...infoContainer.querySelectorAll?.('a[href*="/jp/auction/"]') || []]
      .find(a => extractAuctionIdFromHref(a.href) === productId) ||
      rowAuctionLinks.find(a => extractAuctionIdFromHref(a.href) === productId) ||
      rowAuctionLinks[0];
    if (!link) continue;
    if (seen.has(productId)) continue;
    seen.add(productId);
    const trackingMatch = text.match(/(?:\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7|\u8ffd\u8de1\u756a\u53f7|\u53d7\u4ed8\u756a\u53f7|\u4f1d\u7968\u756a\u53f7|tracking)[^\dA-Z]{0,20}([A-Z0-9-]{8,})/i);
    orders.push({
      productId,
      title: link.textContent?.trim() || '',
      price: extractOrderPrice(text, item),
      wonTimeText: extractWonTimeText(text),
      url: `https://auctions.yahoo.co.jp/jp/auction/${productId}`,
      transactionUrl: contactLink?.href || '',
      trackingNumber: trackingMatch?.[1] || '',
      productType: extractOrderProductType(item)
    });
  }
  return orders;
}

function findWonHistoryNextPageUrl() {
  const links = [...document.querySelectorAll('a[href]')];
  const next = links.find(a => {
    if (String(a.getAttribute('rel') || '').toLowerCase() === 'next') return true;
    const text = normalizeVisibleText(a.textContent || a.getAttribute('aria-label') || a.title || '');
    if (!/\u6b21|\u6b21\u3078|next/i.test(text)) return false;
    return /\/my\/won/.test(a.href) || /auctions\.yahoo\.co\.jp/.test(a.href);
  });
  return next?.href || '';
}

function findBiddingNextPageUrl() {
  const links = [...document.querySelectorAll('a[href]')];
  const next = links.find(a => {
    const href = String(a.href || a.getAttribute('href') || '');
    if (!/\/my\/bidding(?:[?#]|$)/.test(href)) return false;
    const params = String(a.getAttribute('data-cl-params') || '').toLowerCase();
    if (/(?:^|;)_cl_link:next(?:;|$)/.test(params)) return true;
    if (String(a.getAttribute('rel') || '').toLowerCase() === 'next') return true;
    const text = normalizeVisibleText(a.textContent || a.getAttribute('aria-label') || a.title || '');
    return /\u6b21|\u6b21\u3078|next/i.test(text);
  });
  return next?.href || '';
}

function extractOrderImportHistory() {
  function extractAuctionIdFromHref(value) {
    const match = String(value || '').match(/[?&](?:aid|auctionId|aID)=([a-zA-Z]?\d{8,10})|\/jp\/auction\/([a-zA-Z]?\d{8,10})/);
    return match ? String(match[1] || match[2] || '').toLowerCase() : '';
  }

  function getYahooWonRows() {
    const root = document.querySelector?.('#itm');
    if (!root?.querySelectorAll) return [];
    const directRows = [
      ...root.querySelectorAll(':scope > ul > li'),
      ...root.querySelectorAll('ul > li')
    ].filter((row, index, rows) => rows.indexOf(row) === index);
    if (directRows.length) return directRows;
    const rootRows = [...root.querySelectorAll('li, article, tr')]
      .filter(row => row.querySelectorAll?.('a[href*="/jp/auction/"]')?.length);
    if (rootRows.length) return rootRows;
    return [...root.querySelectorAll('li, article, tr, div')]
      .filter(row => row.querySelectorAll?.('a[href*="/jp/auction/"]')?.length);
  }

  function findImportPriceElementText(container) {
    const candidates = container.querySelectorAll
      ? container.querySelectorAll('span, li, dd, td, p, strong, b')
      : [];
    for (const el of candidates) {
      const text = String(el.textContent || '').replace(/\s+/g, '').trim();
      const match = text.match(/^(\d{1,3}(?:,\d{3})+|\d+)\s*(?:\u5186|JPY)$/i);
      if (match) return match[1];
    }
    return '';
  }

  function extractImportPrice(text, container) {
    const fromDom = findImportPriceElementText(container);
    if (fromDom) return fromDom;
    const match = String(text || '').match(/(\d{1,3}(?:,\d{3})+|\b\d{1,7})\s*(?:\u5186|JPY)/i);
    return match?.[1] || '';
  }

  function extractImportWonTimeText(text) {
    const match = String(text || '').match(/(\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2})/);
    return match?.[1] || '';
  }

  function extractVisibleProductIds(text) {
    return [...String(text || '').matchAll(/\u5546\u54c1ID\s*[:\uff1a]\s*([a-zA-Z]?\d{8,10})/g)]
      .map(match => match[1].toLowerCase());
  }

  function findImportInfoContainer(row, productId = '') {
    const candidates = row.querySelectorAll ? [...row.querySelectorAll('div')] : [];
    const matching = candidates.find(candidate => {
      const text = candidate.textContent || '';
      const visibleIds = extractVisibleProductIds(text);
      return productId
        ? visibleIds.includes(productId)
        : visibleIds.length === 1 && /\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}/.test(text);
    });
    return matching || row;
  }

  function extractImportProductType(row) {
    const candidates = row.querySelectorAll
      ? [...row.querySelectorAll('span, li, dd, td, p, strong, b')]
      : [];
    if (candidates.some(el => normalizeVisibleText(el.textContent) === '\u30b9\u30c8\u30a2')) return 'store';
    const lines = String(row.textContent || '')
      .split(/\n+|\r+|\s{2,}/)
      .map(line => normalizeVisibleText(line))
      .filter(Boolean);
    return lines.some(line => line === '\u30b9\u30c8\u30a2') ? 'store' : 'normal';
  }

  const rows = getYahooWonRows();
  const seen = new Set();
  const orders = [];
  for (const row of rows) {
    if (!row?.querySelectorAll) continue;
    const rowText = row.textContent || '';
    const rowVisibleIds = [...new Set(extractVisibleProductIds(rowText))];
    if (rowVisibleIds.length > 1) continue;
    const auctionLinks = [...row.querySelectorAll('a[href*="/jp/auction/"]')]
      .filter(a => extractAuctionIdFromHref(a.href));
    const uniqueProductIds = [...new Set(auctionLinks
      .map(a => extractAuctionIdFromHref(a.href))
      .filter(Boolean))];
    const productId = rowVisibleIds.length === 1
      ? rowVisibleIds[0]
      : (uniqueProductIds.length === 1 ? uniqueProductIds[0] : '');
    if (!productId || seen.has(productId)) continue;
    const infoContainer = findImportInfoContainer(row, productId);
    const text = infoContainer.textContent || rowText;
    const link = auctionLinks.find(a => String(a.href || '').toLowerCase().includes(productId)) || auctionLinks[0];
    const contactLink = [...row.querySelectorAll('a')]
      .find(a => {
        const href = String(a.href || a.getAttribute?.('href') || '');
        if (!/contact\.auctions\.yahoo\.co\.jp|buy\.auctions\.yahoo\.co\.jp\/order/i.test(href) && !/\u53d6\u5f15\u9023\u7d61/.test(normalizeVisibleText(a.textContent))) {
          return false;
        }
        const contactProductId = extractAuctionIdFromHref(href);
        return !contactProductId || contactProductId === productId || href.toLowerCase().includes(productId);
      });
    if (!link || !contactLink?.href) continue;
    seen.add(productId);
    orders.push({
      productId,
      title: link.textContent?.trim() || '',
      price: extractImportPrice(text, row),
      wonTimeText: extractImportWonTimeText(text),
      url: `https://auctions.yahoo.co.jp/jp/auction/${productId}`,
      transactionUrl: contactLink.href || '',
      trackingNumber: '',
      productType: extractImportProductType(row)
    });
  }
  return orders;
}

function extractBiddingItems() {
  function isBiddingStatusText(value) {
    return /\u6700\u9ad8\u984d\u3067\u5165\u672d\u4e2d|\u9ad8\u5024\u66f4\u65b0|\u518d\u5165\u672d\u3059\u308b/.test(String(value || ''));
  }

  function cleanupBiddingTitle(value, productId = '') {
    const lines = String(value || '')
      .replace(/\u6700\u9ad8\u984d\u3067\u5165\u672d\u4e2d|\u9ad8\u5024\u66f4\u65b0|\u518d\u5165\u672d\u3059\u308b/g, '\n')
      .replace(/[\d,]+\s*(?:\u5186|JPY)/gi, '\n')
      .split(/\s*\n+\s*|\s{2,}/)
      .map(line => line.trim())
      .filter(Boolean)
      .filter(line => !isBiddingStatusText(line))
      .filter(line => !/^[\d,]+\s*(?:\u5186|JPY)$/i.test(line))
      .filter(line => !/^\d+\s*$/.test(line))
      .filter(line => line.toLowerCase() !== String(productId || '').toLowerCase());

    return lines.find(line => line.length >= 4) || lines[0] || '';
  }

  function extractBiddingPrice(text) {
    const value = String(text || '');
    const currentMatch = value.match(/\u73fe\u5728[\s\S]{0,120}?([\d,]+)\s*(?:\u5186|JPY)/i);
    if (currentMatch) {
      return currentMatch[1].replace(/,/g, '');
    }

    const matches = [...value.matchAll(/([\d,]+)\s*(?:\u5186|JPY)/gi)]
      .map(match => parseInt(match[1].replace(/,/g, ''), 10))
      .filter(amount => Number.isFinite(amount) && amount > 0);
    return matches.length ? String(matches[0]) : '';
  }

  function extractRemainingTimeText(item, text) {
    const candidates = [...item.querySelectorAll('div, span, p, li')];
    for (const candidate of candidates) {
      if (!candidate.querySelector?.('svg[aria-label="\u6b8b\u308a\u6642\u9593"]')) continue;
      const value = normalizeVisibleText(candidate.textContent || '');
      if (/^\d+\s*(?:\u5206|\u6642\u9593|\u65e5)$/.test(value)) return value.replace(/\s+/g, '');
    }
    const match = normalizeVisibleText(text).match(/(?:^|\s)(\d+\s*(?:\u5206|\u6642\u9593|\u65e5))(?:\s|$)/);
    return match ? match[1].replace(/\s+/g, '') : '';
  }

  const seen = new Set();
  const items = [];
  const links = [...document.querySelectorAll('a[href*="/jp/auction/"]')]
    .filter(a => /[a-zA-Z]?\d{8,10}/.test(a.href));

  for (const link of links) {
    const match = link.href.match(/[a-zA-Z]?\d{8,10}/);
    if (!match) continue;
    const productId = match[0].toLowerCase();
    if (seen.has(productId)) continue;

    let item = link;
    let matchedItem = null;
    let depth = 0;
    while (item && item !== document.body && depth < 10) {
      const candidateText = item.textContent || '';
      if (/\u6700\u9ad8\u984d\u3067\u5165\u672d\u4e2d|\u9ad8\u5024\u66f4\u65b0|\u518d\u5165\u672d\u3059\u308b/.test(candidateText)) {
        matchedItem = item;
        if (/\u73fe\u5728[\s\S]{0,120}?[\d,]+(?:\s|\u00a0)*(?:\u5186|JPY)/i.test(candidateText)) {
          break;
        }
      }
      item = item.parentElement;
      depth += 1;
    }
    item = matchedItem;
    if (!item || item === document.body) continue;

    const text = item.textContent || '';
    const hasHighestMark = /\u6700\u9ad8\u984d\u3067\u5165\u672d\u4e2d/.test(text);
    const hasOutbidMark = /\u9ad8\u5024\u66f4\u65b0/.test(text);
    const hasRebidButton = /\u518d\u5165\u672d\u3059\u308b/.test(text);
    if (!hasHighestMark && !hasOutbidMark) continue;

    seen.add(productId);
    const image = item.querySelector('img');
    const title = cleanupBiddingTitle(image?.alt, productId) ||
      cleanupBiddingTitle(link.textContent, productId) ||
      cleanupBiddingTitle(text, productId);
    items.push({
      productId,
      title,
      price: extractBiddingPrice(text),
      remainingTimeText: extractRemainingTimeText(item, text),
      url: `https://auctions.yahoo.co.jp/jp/auction/${productId}`,
      imageUrl: image?.src || '',
      status: hasHighestMark && !hasRebidButton ? 'highest' : 'outbid'
    });
  }
  return items;
}

function extractBundleTransactionInfo() {
  const bodyText = document.body?.textContent || '';
  const legacyQuantityMatch = bodyText.match(/(\d+)\s*\u4ef6\s*[\uff08(]\s*\u843d\u672d\u6570\u91cf\s*[:\uff1a]\s*(\d+)\s*[\uff09)]/);
  const redesignedQuantityMatch = bodyText.match(/(\d+)\s*\u4ef6\s*[\uff08(]\s*\u6570\u91cf\s*[:\uff1a]\s*(\d+)\s*[\uff09)]/);
  const quantityMatch = legacyQuantityMatch || redesignedQuantityMatch;
  const expectedCount = quantityMatch
    ? Math.max(Number(quantityMatch[1] || 0), Number(quantityMatch[2] || 0))
    : 0;
  const productIds = [];
  const seen = new Set();
  for (const link of [...document.querySelectorAll('a[href*="/jp/auction/"]')]) {
    const match = String(link.href || '').match(/[a-zA-Z]?\d{8,10}/);
    if (!match) continue;
    const productId = match[0].toLowerCase();
    if (seen.has(productId)) continue;
    seen.add(productId);
    productIds.push(productId);
  }
  const hasBundleText = /\u307e\u3068\u3081\u3066\u53d6\u5f15/.test(bodyText);
  const available = hasBundleText && (expectedCount > 1 || productIds.length > 1);
  return {
    available,
    expectedCount,
    productIds,
    quantityMatched: expectedCount > 0 && productIds.length === expectedCount
  };
}

function detectBundleAvailable() {
  return extractBundleTransactionInfo().available;
}

function detectBundleRequestedComplete() {
  return /\u307e\u3068\u3081\u3066\u53d6\u5f15\u3092\u4f9d\u983c\u4e2d\u3067\u3059\u3002?\s*\u51fa\u54c1\u8005\u304b\u3089\u306e\u9023\u7d61\u3092\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002?/.test(document.body?.textContent || '');
}

function findTransactionContactForProduct(productId) {
  const target = String(productId || '').toLowerCase();
  if (!target) return null;
  const candidates = [...document.querySelectorAll('li, article, tr, div')]
    .filter(item => {
      const text = item.textContent || '';
      return text.toLowerCase().includes(target) ||
        [...item.querySelectorAll('a[href*="/jp/auction/"]')]
          .some(a => String(a.href || '').toLowerCase().includes(target));
    })
    .sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
  for (const item of candidates) {
    const text = item.textContent || '';
    const textHasProduct = text.toLowerCase().includes(target);
    const linkHasProduct = [...item.querySelectorAll('a[href*="/jp/auction/"]')]
      .some(a => String(a.href || '').toLowerCase().includes(target));
    if (!textHasProduct && !linkHasProduct) continue;
    const contact = [...item.querySelectorAll('a, button, input[type="button"], input[type="submit"]')]
      .find(el => /\u53d6\u5f15\u9023\u7d61/.test(`${el.textContent || ''} ${el.value || ''}`.replace(/\s+/g, ' ').trim()));
    if (contact) return contact;
  }
  return null;
}

function clickTransactionContactForProduct(productId) {
  const contact = findTransactionContactForProduct(productId);
  if (!contact) return { success: false, error: 'transaction contact button not found' };
  const href = contact.href || contact.getAttribute?.('href') || '';
  if (!href) contact.click();
  return { success: true, href, clicked: !href };
}

function getClickableText(el) {
  return [
    el.textContent,
    el.value,
    el.title,
    el.getAttribute?.('aria-label')
  ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

function resolveClickableElement(el) {
  return el.closest?.('button, a, input[type="button"], input[type="submit"], [role="button"], [onclick], [tabindex], [data-cl-params]') || el;
}

function isElementClickable(el) {
  const target = resolveClickableElement(el);
  if (!target || target.disabled) return false;
  const style = window.getComputedStyle ? window.getComputedStyle(target) : null;
  return !(style && (style.display === 'none' || style.visibility === 'hidden'));
}

function isNativeClickableElement(el) {
  return /^(BUTTON|A|INPUT)$/i.test(el?.tagName || '');
}

function isClickableLikeElement(el) {
  return isNativeClickableElement(el) ||
    el?.getAttribute?.('role') === 'button' ||
    typeof el?.onclick === 'function' ||
    el?.hasAttribute?.('onclick') ||
    el?.hasAttribute?.('tabindex') ||
    el?.hasAttribute?.('data-cl-params');
}

function clickElement(el) {
  const target = resolveClickableElement(el);
  target.scrollIntoView?.({ block: 'center', inline: 'center' });
  
  try {
    target.focus();
    
    target.dispatchEvent(new FocusEvent('focusin', { bubbles: true, cancelable: true }));
    
    const enterKeyDown = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true
    });
    
    const enterKeyPress = new KeyboardEvent('keypress', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true
    });
    
    const enterKeyUp = new KeyboardEvent('keyup', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true
    });
    
    target.dispatchEvent(enterKeyDown);
    target.dispatchEvent(enterKeyPress);
    target.dispatchEvent(enterKeyUp);
    
    console.log('[Yahoo Bid] Keyboard Enter simulation completed');
  } catch (e) {
    console.warn('[Yahoo Bid] Keyboard simulation failed:', e);
  }
  
  if (target.type === 'submit') {
    const form = target.closest('form');
    if (form) {
      try {
        if (form.requestSubmit) {
          form.requestSubmit(target);
          return;
        } else {
          form.submit();
          return;
        }
      } catch (e) {
        console.warn('[Yahoo Bid] Form submit failed:', e);
      }
    }
  }
  
  const rect = target.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  
  const eventOptions = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    button: 0,
    buttons: 1
  };
  
  target.dispatchEvent(new PointerEvent('pointerdown', eventOptions));
  target.dispatchEvent(new MouseEvent('mousedown', eventOptions));
  target.dispatchEvent(new PointerEvent('pointerup', eventOptions));
  target.dispatchEvent(new MouseEvent('mouseup', eventOptions));
  target.dispatchEvent(new MouseEvent('click', eventOptions));
  
  target.click();
}

function findClickableByText(pattern, options = {}) {
  const priority = [...document.querySelectorAll('button, a, input[type="button"], input[type="submit"], [role="button"], [onclick], [tabindex], [data-cl-params]')];
  const broad = [...document.querySelectorAll('*')];
  const candidates = [...priority, ...broad]
    .filter(el => pattern.test(getClickableText(el)) && isElementClickable(el))
    .filter(el => {
      const target = resolveClickableElement(el);
      if (isClickableLikeElement(target)) return true;
      if (options.nativeOnly) return false;
      return false;
    })
    .sort((a, b) => {
      const aNative = isNativeClickableElement(resolveClickableElement(a)) ? 0 : 1;
      const bNative = isNativeClickableElement(resolveClickableElement(b)) ? 0 : 1;
      if (aNative !== bNative) return aNative - bNative;
      return getClickableText(a).length - getClickableText(b).length;
    });
  return candidates[0] || null;
}

// The redesigned trade entry is transaction information, while buyer purchase
// entries belong to the existing payment workflow.
function findSingleTransactionStartButton() {
  const legacy = findClickableByText(/^\s*\u53d6\u5f15\u3092\u306f\u3058\u3081\u308b\s*$/);
  if (legacy) return legacy;
  if (!/^\/trade\/top(?:[/?#]|$)/i.test(window.location.pathname)) return null;
  const button = findClickableByText(/^\s*\u8cfc\u5165\u624b\u7d9a\u304d(?:\u3092)?\u3059\u308b\s*$/);
  return button && !/\/buyer\/payment(?:[/?#]|$)/i.test(button.href || button.form?.action || '') ? button : null;
}

function clickBundleTransactionAction(action) {
  if (/^\/buyer\/payment(?:[/?#]|$)/i.test(window.location.pathname)) {
    return { success: false, error: 'payment page is outside transaction-start actions' };
  }
  const patterns = {
    close: /\u9589\u3058\u308b/,
    start: /^\s*\u307e\u3068\u3081\u3066\u53d6\u5f15\u3092(?:\u306f\u3058\u3081\u308b|\u4f9d\u983c\u3059\u308b)\s*$/,
    singleStart: /^\s*(?:\u53d6\u5f15\u3092\u306f\u3058\u3081\u308b|\u8cfc\u5165\u624b\u7d9a\u304d(?:\u3092)?\u3059\u308b)\s*$/,
    input: /\u53d6\u5f15\s*\u60c5\u5831\s*\u3092\s*\u5165\u529b\s*\u3059\u308b/,
    placementOk: /^\s*OK\s*$/,
    decide: /^\s*(?:\u6c7a\u5b9a\u3059\u308b|\u78ba\u8a8d\u3059\u308b)\s*$/,
    confirm: /^\s*\u78ba\u5b9a\u3059\u308b\s*$/
  };
  const pattern = patterns[action];
  if (!pattern) return { success: false, error: 'unknown bundle action' };
  const button = action === 'singleStart' ? findSingleTransactionStartButton() : findClickableByText(pattern);
  if (!button) return { success: false, error: `bundle ${action} button not found` };
  clickElement(button);
  return { success: true };
}

function detectWaitingShippingPaymentAmount(text = getBodyText()) {
  return /\u652f\u6255\u3044\u91d1\u984d[\s\S]{0,80}\u9001\u6599\u6c7a\u5b9a\u5f8c[\s\S]{0,20}\u78ba\u5b9a\u3057\u307e\u3059/.test(String(text || ''));
}

function detectPlacementDefaultModal(text = getBodyText()) {
  const source = String(text || '');
  return /\u7f6e\u304d\u914d\u5834\u6240[\s\S]{0,40}\u521d\u671f\u8a2d\u5b9a\u3055\u308c\u307e\u3057\u305f/.test(source) &&
    !!findClickableByText(/^\s*OK\s*$/);
}

function isTransactionLifecycleStatusText(text = '') {
  const source = String(text || '');
  return /\u843d\u672d\u304a\u3081\u3067\u3068\u3046\u3054\u3056\u3044\u307e\u3059/.test(source) ||
    /\u8cfc\u5165\u624b\u7d9a\u304d\u3092\u884c\u3063\u3066\u304f\u3060\u3055\u3044/.test(source) ||
    /\u3054\u8cfc\u5165\u3042\u308a\u304c\u3068\u3046\u3054\u3056\u3044\u307e\u3059/.test(source) ||
    /\u51fa\u54c1\u8005\u306b\u652f\u6255\u3044\u5b8c\u4e86\u306e\u9023\u7d61\u3092\u3057\u307e\u3057\u305f/.test(source) ||
    /\u5546\u54c1\u306e\u767a\u9001\u9023\u7d61\u3092\u304a\u5f85\u3061\u304f\u3060\u3055\u3044/.test(source) ||
    /\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f/.test(source) ||
    /\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f/.test(source) ||
    /\u843d\u672d\u8005\u524a\u9664/.test(source) ||
    /\u53d6\u5f15\u304c\u30ad\u30e3\u30f3\u30bb\u30eb\u3055\u308c\u307e\u3057\u305f/.test(source) ||
    /\u30ad\u30e3\u30f3\u30bb\u30eb\u3055\u308c\u307e\u3057\u305f/.test(source) ||
    /\u3059\u3079\u3066\u306e\u53d6\u5f15\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f/.test(source) ||
    /\u5168\u3066\u306e\u53d6\u5f15\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f/.test(source);
}

function extractPrimaryTransactionStatusText() {
  const normalStatus = Array.from(document.querySelectorAll('.acMdStatusCmt .elAdvnc p.fntB') || [])
    .map(element => normalizeTextValue(getRenderedText(element), 240))
    .filter(Boolean);
  if (normalStatus.length) return normalStatus.join('\n');

  const storeStatus = Array.from(document.querySelectorAll('main header p.sc-5968173-0 span, main header p.sc-5968173-0') || [])
    .map(element => normalizeTextValue(getRenderedText(element), 240))
    .find(text => text && isTransactionLifecycleStatusText(text));
  if (storeStatus) return storeStatus;

  const purchaseAction = document.querySelector('#pap');
  let node = purchaseAction?.previousElementSibling || null;
  let depth = 0;
  while (node && depth < 8) {
    const text = normalizeTextValue(getRenderedText(node), 240);
    if (text && isTransactionLifecycleStatusText(text)) return text;
    node = node.previousElementSibling;
    depth += 1;
  }
  return '';
}

function extractTransactionStatusPrefixText(text = getBodyText()) {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  if (!source) return '';
  const markerMatch = source.search(/(?:\u30e1\u30c3\u30bb\u30fc\u30b8|\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8|\u53d6\u5f15\u60c5\u5831|\u304a\u5c4a\u3051\u60c5\u5831|\u914d\u9001\u60c5\u5831|\u304a\u652f\u6255\u3044\u60c5\u5831|\u30b9\u30c8\u30a2\u60c5\u5831|\u51fa\u54c1\u8005\u60c5\u5831)/);
  const head = (markerMatch >= 0 ? source.slice(0, markerMatch) : source).slice(0, 400);
  return isTransactionLifecycleStatusText(head) ? head : '';
}

function getTransactionLifecycleStatusText(text = getBodyText()) {
  return extractPrimaryTransactionStatusText() || extractTransactionStatusPrefixText(text);
}

function isYahooTransactionCancelledText(text = '') {
  const source = String(text || '');
  return /\u843d\u672d\u8005\u524a\u9664[\s\S]{0,80}\u53d6\u5f15\u306f\u3067\u304d\u307e\u305b\u3093/.test(source) ||
    /\u53d6\u5f15\u304c\u4e2d\u6b62\u3055\u308c\u307e\u3057\u305f/.test(source) ||
    /\u53d6\u5f15\u304c\u30ad\u30e3\u30f3\u30bb\u30eb\u3055\u308c\u307e\u3057\u305f/.test(source) ||
    /\u30ad\u30e3\u30f3\u30bb\u30eb\u3055\u308c\u307e\u3057\u305f/.test(source);
}

function hasVisibleStoppedTransactionDialog() {
  const candidates = Array.from(document.querySelectorAll(
    '[role="dialog"], [aria-modal="true"], [class*="modal" i], [class*="dialog" i], [id*="modal" i], [id*="dialog" i], div, section, aside, table'
  ) || []);
  return candidates.some(candidate => {
    const style = window.getComputedStyle?.(candidate);
    if (style && (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0)) return false;
    const rect = candidate.getBoundingClientRect?.();
    if (rect && (rect.width <= 0 || rect.height <= 0)) return false;
    const text = getRenderedText(candidate);
    if (!/\u53d6\u5f15\u304c\u4e2d\u6b62\u3055\u308c\u307e\u3057\u305f/.test(text)) return false;
    return Array.from(candidate.querySelectorAll?.('button, a, input[type="button"], input[type="submit"], [role="button"]') || [])
      .some(control => /^\s*\u9589\u3058\u308b\s*$/.test(getRenderedText(control) || String(control?.value || '')));
  });
}

function detectBuyerDeletedCancellation(text = getBodyText()) {
  return hasVisibleStoppedTransactionDialog() ||
    isYahooTransactionCancelledText(getTransactionLifecycleStatusText(text));
}

function normalizeYenText(value) {
  const amount = String(value || '').replace(/[^\d]/g, '');
  return amount ? `${amount}\u5186` : '';
}

function extractWaitingShippingScanResult(text = getBodyText()) {
  const source = String(text || '');
  const lifecycleStatusText = getTransactionLifecycleStatusText(source);
  if (isYahooTransactionCancelledText(lifecycleStatusText)) {
    return { type: 'cancelled' };
  }
  const shippingMatch = source.match(/\u652f\u6255\u3044\u91d1\u984d[\s\S]{0,200}\u9001\u6599\s*[:\uff1a]\s*([\d,]+)\s*\u5186/);
  if (shippingMatch) {
    return {
      hasShippingFee: true,
      shippingFeeText: normalizeYenText(shippingMatch[1]),
      pending: false
    };
  }
  return {
    hasShippingFee: false,
    shippingFeeText: '',
    pending: detectWaitingShippingPaymentAmount(source)
  };
}

function extractBundleShippingFeeText(text = getBodyText()) {
  const source = String(text || '');
  const paymentMatch = source.match(/\u652f\u6255\u3044\u91d1\u984d[\s\S]{0,240}\u9001\u6599\s*[:\uff1a]\s*([\d,]+)\s*\u5186/);
  if (paymentMatch) return normalizeYenText(paymentMatch[1]);
  const paymentTextShippingMatch = source.match(/\u652f\u6255\u3044\u91d1\u984d[\s\S]{0,240}\u9001\u6599\s*[:\uff1a]\s*(\u51fa\u54c1\u8005\u8ca0\u62c5|\u7121\u6599|\u7740\u6255\u3044)/);
  if (paymentTextShippingMatch) return paymentTextShippingMatch[1];
  const deliveryMatch = source.match(/\u914d\u9001\u65b9\u6cd5[\s\S]{0,160}[\uff08(]\s*([\d,]+)\s*\u5186\s*[\uff09)]/);
  if (deliveryMatch) return normalizeYenText(deliveryMatch[1]);
  return '';
}

// Read current notices, not hidden popup templates or transaction message history.
function getBundleNoticeText(fallbackText = '') {
  const isVisible = element => {
    for (let node = element; node; node = node.parentElement) {
      const style = window.getComputedStyle?.(node);
      if (node.hidden || node.getAttribute?.('aria-hidden') === 'true' ||
          style?.display === 'none' || style?.visibility === 'hidden' ||
          Number(style?.opacity ?? 1) === 0) return false;
    }
    const rect = element.getBoundingClientRect?.();
    return !rect || (rect.width > 0 && rect.height > 0);
  };
  const outsideMessages = element => !element.closest?.('#messagelist, .acMdMessage, [data-gdaipai-message-v2], [data-gdaipai-message-empty]');
  const candidates = Array.from(document.querySelectorAll(
    '.acMdStatusCmt, [role="dialog"], [aria-modal="true"], [class*="modal" i], [class*="dialog" i], [id*="modal" i], [id*="dialog" i]'
  ) || []);
  // Legacy Yahoo notices may have no dialog role. Locate their close control.
  for (const control of document.querySelectorAll('button, a, input[type="button"], input[type="submit"]') || []) {
    if (!/^\s*閉じる\s*$/.test(getRenderedText(control) || String(control.value || '')) || !isVisible(control)) continue;
    let node = control.parentElement;
    for (let depth = 0; node && node !== document.body && depth < 6; depth++, node = node.parentElement) {
      if (/出品者が単品での取引を希望した|この商品を含めたまとめて取引に同意しました/.test(getRenderedText(node))) {
        candidates.push(node);
        break;
      }
    }
  }
  const texts = candidates.filter(element => isVisible(element) && outsideMessages(element))
    .map(getRenderedText).filter(Boolean);
  if (texts.length) return texts.join('\n');
  // innerText excludes hidden descendants; text-only input remains supported.
  const visibleText = document.body && 'innerText' in document.body
    ? document.body.innerText : fallbackText;
  return String(visibleText || '').split(/取引メッセージ|メッセージ|お届け情報|お支払い情報/)[0];
}

function hasMultipleBundleShippingMethods(source) {
  const json = document.querySelector('script#__NEXT_DATA__')?.textContent;
  if (json) {
    try {
      const { props } = JSON.parse(json);
      const top = props?.pageProps?.initialState?.top || props?.initialState?.top;
      const methods = top?.tradeInfo?.bundleInfo?.shipMethods;
      if (Array.isArray(methods) && methods.length > 1) return true;
    } catch { /* Older trade pages only expose the delivery list. */ }
  }
  const delivery = source.split(/取引メッセージ|メッセージ履歴/)[0].split('配送方法').slice(1).join(' ');
  const list = delivery.split(/お支払い情報|支払い金額|商品情報|お届け情報/)[0];
  return (list.match(/[（(]\s*[\d,]+\s*円\s*[）)]/g) || []).length > 1;
}

function getConfirmedBundleShippingFee(source) {
  // A list of candidate prices can remain in the DOM even after confirmation.
  const rows = [...document.querySelectorAll('tr')].filter(row =>
    row.querySelector?.('th')?.textContent?.trim() === '支払い金額' && row.getClientRects()?.length &&
    !row.closest('#messagelist, .acMdMessage, [data-gdaipai-message-v2]')
  );
  const payment = rows.length
    ? rows.map(row => row.innerText).join('\n')
    : source.split(/取引メッセージ|メッセージ履歴|商品情報/)[0]
      .split('支払い金額')[1]?.split(/配送方法|お届け情報|支払い方法/)[0] || '';
  const matches = [...payment.matchAll(/送料\s*[:：]\s*([\d,]+\s*円|出品者負担|無料|着払い)/g)];
  if (matches.length !== 1) return '';
  return normalizeYenText(matches[0][1]) || matches[0][1];
}

function extractBundleScanResult(text = getBodyText(), requireConfirmedFee = false) {
  const source = String(text || '');
  const noticeText = getBundleNoticeText(source);
  if (detectBundleRejected(noticeText)) {
    return { type: 'bundle_rejected' };
  }
  if (/\u3053\u306e\u5546\u54c1\u3092\u542b\u3081\u305f\u307e\u3068\u3081\u3066\u53d6\u5f15\u306b\u540c\u610f\u3057\u307e\u3057\u305f/.test(noticeText)) {
    return { type: 'child_agreed' };
  }
  if (requireConfirmedFee || hasMultipleBundleShippingMethods(source)) {
    const state = getBundleTransactionActionState();
    const needsInput = state.canInputTransaction || state.canPlacementOk || state.canDecide || state.canConfirm;
    if (!needsInput && !state.waitingShipping) {
      const fee = getConfirmedBundleShippingFee(document.body?.innerText || source);
      if (fee) return { type: 'shipping_ready', bundleShippingFeeText: fee };
    }
    if (!needsInput && state.canCloseBundleNotice && /出品者がまとめて取引に同意しました/.test(source)) {
      return { type: 'main_agreed', multipleShippingMethods: true };
    }
    return { type: needsInput ? 'input_required' : 'shipping_pending', multipleShippingMethods: true };
  }
  const bundleShippingFeeText = extractBundleShippingFeeText(source);
  if (bundleShippingFeeText) {
    return { type: 'shipping_ready', bundleShippingFeeText };
  }
  const canInputTransaction = !!findClickableByText(/\u53d6\u5f15\s*\u60c5\u5831\s*\u3092\s*\u5165\u529b\s*\u3059\u308b/);
  if (/\u51fa\u54c1\u8005\u304c\u307e\u3068\u3081\u3066\u53d6\u5f15\u306b\u540c\u610f\u3057\u307e\u3057\u305f/.test(source) &&
      canInputTransaction &&
      (/\u914d\u9001\u65b9\u6cd5\u306e\u9023\u7d61\u304c\u5c4a\u3044\u3066\u3044\u307e\u3059/.test(source) ||
       /\u914d\u9001\u65b9\u6cd5\u3092\u78ba\u8a8d\u3057\s*\u53d6\u5f15\s*\u60c5\u5831\s*\u3092\s*\u5165\u529b\u3057\u3066\u304f\u3060\u3055\u3044/.test(source))) {
    return { type: 'input_required' };
  }
  if (/\u51fa\u54c1\u8005\u304c\u307e\u3068\u3081\u3066\u53d6\u5f15\u306b\u540c\u610f\u3057\u307e\u3057\u305f/.test(source) &&
      /\u914d\u9001\u65b9\u6cd5\u306e\u9023\u7d61\u304c\u5c4a\u3044\u3066\u3044\u307e\u3059/.test(source)) {
    return { type: 'main_agreed' };
  }
  if (/\u51fa\u54c1\u8005\u304c\u307e\u3068\u3081\u3066\u53d6\u5f15\u306b\u540c\u610f\u3057\u307e\u3057\u305f/.test(source) &&
      /\u914d\u9001\u65b9\u6cd5\u3092\u78ba\u8a8d\u3057\s*\u53d6\u5f15\s*\u60c5\u5831\s*\u3092\s*\u5165\u529b\u3057\u3066\u304f\u3060\u3055\u3044/.test(source)) {
    return { type: 'input_required' };
  }
  if (detectBundleRequestedComplete()) {
    return { type: 'waiting_agreement' };
  }
  if (detectWaitingShippingPaymentAmount(source)) {
    return { type: 'shipping_pending' };
  }
  return { type: 'unknown' };
}

function detectBundleRejected(text = getBodyText()) {
  return /\u51fa\u54c1\u8005\u304c\u5358\u54c1\u3067\u306e\u53d6\u5f15\u3092\u5e0c\u671b\u3057\u305f/.test(String(text || ''));
}

function normalizeTextValue(value, maxLength = 128) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

const SHIPMENT_LABELS = [
  '\u914d\u9001\u696d\u8005',
  '\u914d\u9001\u65b9\u6cd5',
  '\u4f1d\u7968\u756a\u53f7',
  '\u8ffd\u8de1\u756a\u53f7',
  '\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7',
  '\u304a\u5c4a\u3051\u756a\u53f7',
  '\u914d\u9001\u5e0c\u671b\u65e5',
  '\u914d\u9001\u5e0c\u671b\u6642\u9593',
  '\u8cfc\u5165\u65e5\u6642',
  '\u6ce8\u6587\u756a\u53f7'
];

function buildFlexibleLabelPattern(label) {
  return String(label || '')
    .split('')
    .map(char => char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s*');
}

function valueAfterLabel(text, labels) {
  return valuesAfterLabels(text, labels)[0] || '';
}

function valuesAfterLabels(text, labels) {
  const source = String(text || '');
  const values = [];
  for (const label of labels) {
    const pattern = new RegExp(buildFlexibleLabelPattern(label), 'g');
    let match;
    while ((match = pattern.exec(source)) !== null) {
      let value = source.slice(match.index + match[0].length).replace(/^\s*[:\uff1a]?\s*/, '');
      let stopAt = value.length;
      for (const stopLabel of SHIPMENT_LABELS) {
        const stopIndex = value.indexOf(stopLabel);
        if (stopIndex > 0 && stopIndex < stopAt) stopAt = stopIndex;
      }
      value = value.slice(0, stopAt).split(/[\n\r]/)[0];
      const normalized = normalizeTextValue(value);
      if (normalized) values.push(normalized);
      if (match[0].length === 0) pattern.lastIndex += 1;
    }
  }
  return values;
}

function extractLabeledValue(labels, text = getBodyText()) {
  const selectors = 'tr, dl, div, li, p';
  const elements = Array.from(document.querySelectorAll(selectors) || []);
  for (const element of elements) {
    const value = valueAfterLabel(element?.textContent || '', labels);
    if (value) return value;
  }
  return valueAfterLabel(text, labels);
}

function extractSellerName(text = getBodyText()) {
  const source = String(text || '');
  const match = source.match(/\u51fa\u54c1\u8005\s*[:\uff1a]\s*([^\n\r\uff1a]+)/);
  return normalizeTextValue(String(match?.[1] || '').replace(/[\uff08(][\s\S]*$/, ''));
}

function normalizeNameValue(value, maxLength = 128) {
  return String(value || '').replace(/[ \t\r\n\f]+/g, ' ').trim().slice(0, maxLength);
}

function extractNameValueFromSellerInfoBlock(value) {
  const source = String(value || '');
  const match = source.match(/\u6c0f\u540d\s*[:\uff1a]?\s*([^\n\r]+)/);
  if (!match?.[1]) return '';
  return normalizeNameValue(match[1].replace(/\s*(?:\u4f4f\u6240|\u51fa\u54c1\u8005\u60c5\u5831\u3092\u78ba\u8a8d\u3059\u308b)[\s\S]*$/, ''));
}

function extractSellerInfoSectionText(value) {
  const source = String(value || '');
  const sellerInfoLabel = '\u51fa\u54c1\u8005\u60c5\u5831';
  const sellerInfoIndex = source.indexOf(sellerInfoLabel);
  if (sellerInfoIndex < 0) return '';
  let section = source.slice(sellerInfoIndex);
  const nextSection = section.slice(sellerInfoLabel.length).search(/(?:\u304a\u5c4a\u3051\u60c5\u5831|\u304a\u652f\u6255\u3044\u60c5\u5831|\u843d\u672d\u8005\u60c5\u5831|\u304a\u5c4a\u3051\u5148)/);
  if (nextSection >= 0) {
    section = section.slice(0, sellerInfoLabel.length + nextSection);
  }
  return section;
}

function extractSellerInfoName(text = getBodyText()) {
  const elements = Array.from(document.querySelectorAll('tr, dl, div, li, p') || []);
  let inSellerInfo = false;
  for (const element of elements) {
    const rawText = String(element?.textContent || '');
    const normalized = normalizeTextValue(rawText, 512);
    if (/\u51fa\u54c1\u8005\u60c5\u5831/.test(normalized)) {
      inSellerInfo = true;
    } else if (inSellerInfo && /(?:\u304a\u5c4a\u3051\u60c5\u5831|\u304a\u652f\u6255\u3044\u60c5\u5831|\u843d\u672d\u8005\u60c5\u5831|\u304a\u5c4a\u3051\u5148)/.test(normalized)) {
      inSellerInfo = false;
    }
    if (!inSellerInfo && !/\u51fa\u54c1\u8005\u60c5\u5831/.test(normalized)) continue;
    const name = extractNameValueFromSellerInfoBlock(extractSellerInfoSectionText(rawText) || rawText);
    if (name) return name;
  }
  const source = String(text || '');
  return extractNameValueFromSellerInfoBlock(extractSellerInfoSectionText(source));
}

function extractStoreNameValueFromStoreInfoBlock(value) {
  const source = String(value || '');
  const match = source.match(/\u30b9\u30c8\u30a2\u540d\s*[:\uff1a]?\s*([^\n\r]+)/);
  if (!match?.[1]) return '';
  return normalizeStoreNameValue(match[1]);
}

function normalizeStoreNameValue(value) {
  return normalizeNameValue(String(value || '')
    .replace(/^\s*\u30b9\u30c8\u30a2\u540d\s*[:\uff1a]?\s*/, '')
    .replace(/\s*(?:\u4f4f\u6240|\u30b9\u30c8\u30a2\u60c5\u5831\u3092\u78ba\u8a8d\u3059\u308b)[\s\S]*$/, ''));
}

function extractStoreInfoSectionText(value) {
  const source = String(value || '');
  const storeInfoLabel = '\u30b9\u30c8\u30a2\u60c5\u5831';
  const storeInfoIndex = source.indexOf(storeInfoLabel);
  if (storeInfoIndex < 0) return '';
  let section = source.slice(storeInfoIndex);
  const nextSection = section.slice(storeInfoLabel.length).search(/(?:\u304a\u5c4a\u3051\u60c5\u5831|\u304a\u652f\u6255\u3044\u60c5\u5831|\u843d\u672d\u8005\u60c5\u5831|\u304a\u5c4a\u3051\u5148|\u51fa\u54c1\u8005\u60c5\u5831)/);
  if (nextSection >= 0) {
    section = section.slice(0, storeInfoLabel.length + nextSection);
  }
  return section;
}

function extractStructuredStoreInfoName() {
  const sections = Array.from(document.querySelectorAll('section') || []);
  for (const section of sections) {
    const sectionText = String(section?.textContent || '');
    if (!/\u30b9\u30c8\u30a2\u60c5\u5831/.test(sectionText)) continue;

    const rows = Array.from(section.querySelectorAll?.('dl, li, tr') || []);
    const candidates = rows.length ? rows : [section];
    for (const row of candidates) {
      const rowText = String(row?.textContent || '');
      const labels = Array.from(row.querySelectorAll?.('dt, th') || []);
      const hasStoreNameLabel = labels.some(label => normalizeTextValue(label?.textContent || '') === '\u30b9\u30c8\u30a2\u540d') ||
        /\u30b9\u30c8\u30a2\u540d/.test(rowText);
      if (!hasStoreNameLabel) continue;

      const values = Array.from(row.querySelectorAll?.('dd, td') || []);
      for (const valueElement of values) {
        const name = normalizeStoreNameValue(valueElement?.textContent || '');
        if (name) return name;
      }

      const name = extractStoreNameValueFromStoreInfoBlock(rowText);
      if (name) return name;
    }
  }
  return '';
}

function extractStoreInfoName(text = getBodyText()) {
  const structuredName = extractStructuredStoreInfoName();
  if (structuredName) return structuredName;

  const elements = Array.from(document.querySelectorAll('tr, dl, div, li, p') || []);
  let inStoreInfo = false;
  for (const element of elements) {
    const rawText = String(element?.textContent || '');
    const normalized = normalizeTextValue(rawText, 512);
    if (/\u30b9\u30c8\u30a2\u60c5\u5831/.test(normalized)) {
      inStoreInfo = true;
    } else if (inStoreInfo && /(?:\u304a\u5c4a\u3051\u60c5\u5831|\u304a\u652f\u6255\u3044\u60c5\u5831|\u843d\u672d\u8005\u60c5\u5831|\u304a\u5c4a\u3051\u5148|\u51fa\u54c1\u8005\u60c5\u5831)/.test(normalized)) {
      inStoreInfo = false;
    }
    if (!inStoreInfo && !/\u30b9\u30c8\u30a2\u60c5\u5831/.test(normalized)) continue;
    const name = extractStoreNameValueFromStoreInfoBlock(extractStoreInfoSectionText(rawText) || rawText);
    if (name) return name;
  }
  const source = String(text || '');
  return extractStoreNameValueFromStoreInfoBlock(extractStoreInfoSectionText(source));
}

function hasUnregisteredTrackingNumber(text = getBodyText()) {
  const labeledTrackingNumber = extractLabeledValue(['\u4f1d\u7968\u756a\u53f7', '\u8ffd\u8de1\u756a\u53f7', '\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7'], text);
  if (/\u672a\u767b\u9332|\u53cd\u6620\u3055\u308c\u308b\u307e\u3067\u304a\u5f85\u3061/.test(labeledTrackingNumber)) return true;
  return /(?:\u4f1d\u7968\u756a\u53f7|\u8ffd\u8de1\u756a\u53f7|\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7)\s*[:\uff1a]?\s*\u672a\u767b\u9332/.test(String(text || ''));
}

function getNormalShipmentMessageText(fallbackText = '') {
  const messageList = document.querySelector('#messagelist');
  if (messageList) {
    const bodies = Array.from(messageList.querySelectorAll?.('dd#body') || []);
    if (bodies.length) {
      return bodies
        .map(body => String(body?.innerText || '').trim())
        .filter(Boolean)
        .join('\n');
    }
    return String(messageList.innerText || '').trim();
  }
  return null;
}

function getRenderedText(element) {
  if (!element) return '';
  if ('innerText' in element) return String(element.innerText || '').trim();
  return String(element.textContent || '').trim();
}

function hasStandaloneShipmentLabel(text = '') {
  return /(?:\u914d\u9001\u65b9\u6cd5|\u914d\u9001\u696d\u8005|\u4f1d\u7968\s*\u756a\u53f7|\u8ffd\u8de1\s*\u756a\u53f7(?!\u6709)|\u304a\u554f\u3044\u5408\u308f\u305b\s*\u756a\u53f7)/.test(String(text || ''));
}

function getNormalDeliveryInfoText(text = '') {
  const elements = Array.from(document.querySelectorAll('tr, dl, div, li, p') || []);
  const deliveryRows = [];
  let inDeliveryInfo = false;
  for (const element of elements) {
    const rowText = getRenderedText(element);
    if (!rowText) continue;
    if (/\u304a\u5c4a\u3051\u60c5\u5831/.test(rowText)) {
      inDeliveryInfo = true;
    }
    if (inDeliveryInfo || hasStandaloneShipmentLabel(rowText)) {
      deliveryRows.push(rowText);
    }
    if (inDeliveryInfo && /(?:\u53d6\u5f15\u60c5\u5831|\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8|\u4f55\u304b\u304a\u56f0\u308a)/.test(rowText)) {
      inDeliveryInfo = false;
    }
  }
  if (deliveryRows.length) return deliveryRows.join('\n');

  const source = String(text || '');
  const deliveryIndex = source.indexOf('\u304a\u5c4a\u3051\u60c5\u5831');
  if (deliveryIndex < 0) return '';
  let section = source.slice(deliveryIndex);
  const nextSection = section.slice('\u304a\u5c4a\u3051\u60c5\u5831'.length).search(/(?:\u53d6\u5f15\u60c5\u5831|\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8|\u4f55\u304b\u304a\u56f0\u308a)/);
  if (nextSection >= 0) {
    section = section.slice(0, '\u304a\u5c4a\u3051\u60c5\u5831'.length + nextSection);
  }
  return section;
}

function hasShipmentDetailsRendered(text = '') {
  return /(?:\u304a\u5c4a\u3051\u60c5\u5831|\u914d\u9001\u60c5\u5831|\u914d\u9001\u72b6\u6cc1|\u914d\u9001\u65b9\u6cd5|\u914d\u9001\u696d\u8005|\u4f1d\u7968\u756a\u53f7|\u8ffd\u8de1\u756a\u53f7|\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7|\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8)/.test(String(text || ''));
}

function hasNormalShipmentDetailsRendered(source = '', deliveryInfoText = '', messageText = null) {
  if (messageText !== null) return true;
  const scopedText = String(deliveryInfoText || '');
  return /(?:\u304a\u5c4a\u3051\u60c5\u5831|\u914d\u9001\u72b6\u6cc1|\u4f1d\u7968\s*\u756a\u53f7|\u8ffd\u8de1\s*\u756a\u53f7(?!\u6709)|\u304a\u554f\u3044\u5408\u308f\u305b\s*\u756a\u53f7)/.test(scopedText);
}

function getCurrentAuctionId() {
  const href = String(window.location?.href || '');
  const match = href.match(/[?&](?:aid|auctionId)=([a-zA-Z]?\d{8,10})\b/i) ||
    href.match(/\/jp\/auction\/([a-zA-Z]?\d{8,10})\b/i) ||
    href.match(/\b([a-zA-Z]?\d{8,10})\b/i);
  return match ? String(match[1] || '').toLowerCase() : '';
}

function isOwnProductIdTrackingCandidate(digits, auctionId = getCurrentAuctionId()) {
  const productDigits = String(auctionId || '').replace(/\D/g, '');
  const candidateDigits = String(digits || '').replace(/\D/g, '');
  return Boolean(
    productDigits &&
    candidateDigits &&
    candidateDigits === productDigits
  );
}

function normalizeTrackingNumberCandidate(candidate, options = {}) {
  const digits = String(candidate || '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 12) return '';
  if (digits.startsWith('0')) return '';
  if (isOwnProductIdTrackingCandidate(digits, options.auctionId)) return '';
  return digits;
}

function extractTrackingNumberFromText(text = getBodyText(), options = {}) {
  const includeUnlabeled = options.includeUnlabeled !== false;
  const auctionId = options.auctionId || getCurrentAuctionId();
  const trackingLabels = ['\u4f1d\u7968\u756a\u53f7', '\u8ffd\u8de1\u756a\u53f7', '\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7', '\u304a\u5c4a\u3051\u756a\u53f7'];
  const labeledValues = [];
  if (options.textOnly) {
    labeledValues.push(...valuesAfterLabels(text, trackingLabels));
  } else {
    const elements = Array.from(document.querySelectorAll('tr, dl, div, li, p') || []);
    for (const element of elements) {
      labeledValues.push(...valuesAfterLabels(element?.textContent || '', trackingLabels));
    }
    labeledValues.push(...valuesAfterLabels(text, trackingLabels));
  }
  for (const labeledValue of labeledValues) {
    const labeledMatches = String(labeledValue || '').match(/(?:\d[\s-]*){10,12}/g) || [];
    for (const candidate of labeledMatches) {
      const digits = normalizeTrackingNumberCandidate(candidate, { auctionId });
      if (digits) return digits;
    }
  }
  if (!includeUnlabeled) return '';
  const source = String(text || '');
  const matches = source.match(/(?:\d[\s-]*){10,12}/g) || [];
  for (const candidate of matches) {
    const digits = normalizeTrackingNumberCandidate(candidate, { auctionId });
    if (digits) return digits;
  }
  return '';
}

function extractShippingCompany(text = getBodyText()) {
  const labeledShippingCompany = extractLabeledValue(['\u914d\u9001\u696d\u8005', '\u914d\u9001\u65b9\u6cd5'], text);
  if (labeledShippingCompany) {
    return normalizeTextValue(labeledShippingCompany
      .replace(/[\uff1a:]\s*\u9001\u6599[\s\S]*$/, '')
      .replace(/\s*\u9001\u6599[\s\S]*$/, '')
      .replace(/[\uff08(][\s\S]*$/, ''));
  }
  const source = String(text || '');
  const patterns = [
    /\u914d\u9001(?:\u696d\u8005|\u65b9\u6cd5)\s*[:\uff1a]?\s*([^\n\r]+)/,
    /\u914d\u9001\u65b9\u6cd5\s+([^\n\r:\uff1a]+)/,
    /\u914d\u9001\u696d\u8005\s+([^\n\r:\uff1a]+)/
  ];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match?.[1]) {
      return normalizeTextValue(match[1]
        .replace(/\u8ffd\u8de1\u756a\u53f7[\s\S]*$/, '')
        .replace(/[\uff1a:]\s*\u9001\u6599[\s\S]*$/, '')
        .replace(/\u9001\u6599[\s\S]*$/, '')
        .replace(/[\uff08(][\s\S]*$/, ''));
    }
  }
  return '';
}

function cleanShippingCompanyText(value = '') {
  return normalizeTextValue(String(value || '')
    .replace(/[\uff1a:]\s*\u9001\u6599[\s\S]*$/, '')
    .replace(/\s*\u9001\u6599[\s\S]*$/, '')
    .replace(/[\uff08(][\s\S]*$/, ''));
}

function getNormalV2NextDataShipment() {
  const script = document.querySelector('script#__NEXT_DATA__');
  if (!script?.textContent) return null;
  try {
    const data = JSON.parse(script.textContent);
    const top = data?.props?.pageProps?.initialState?.top ||
      data?.props?.initialState?.top ||
      null;
    if (!top || top.progressStatus !== 'sellerSendDone') return null;
    const sendInfo = top.tradeInfo?.sendInfo || {};
    const trackingInfo = sendInfo.trackingInfo || {};
    const auctionId = normalizeTextValue(top.auctionId);
    const messageText = (Array.isArray(top.message?.messages) ? top.message.messages : [])
      .flatMap(group => Array.isArray(group?.dailyMessages) ? group.dailyMessages : [])
      .map(message => String(message?.body || '').trim())
      .filter(Boolean)
      .join('\n');
    return {
      shipped: true,
      shippingCompany: cleanShippingCompanyText(sendInfo.shipMethod?.name || ''),
      trackingNumber: extractTrackingNumberFromText(
        trackingInfo.trackingNumber || trackingInfo.inquiryNumber || '',
        {
          textOnly: true,
          includeUnlabeled: true,
          auctionId
        }
      ),
      messageTrackingNumber: extractTrackingNumberFromText(messageText, {
        textOnly: true,
        includeUnlabeled: true,
        auctionId
      }),
      sellerInfoName: normalizeNameValue(top.tradeInfo?.sellerInfo?.name || '')
    };
  } catch (_) {
    return null;
  }
}

function findSemanticTableByHeading(heading) {
  const expected = normalizeTextValue(heading);
  const tables = Array.from(document.querySelectorAll('table') || []);
  return tables.find(table => {
    const headingCell = table.querySelector?.('thead th') || table.querySelector?.('tr th');
    return normalizeTextValue(getRenderedText(headingCell)) === expected;
  }) || null;
}

function extractSemanticTableRowValue(table, label) {
  if (!table) return '';
  const expected = normalizeTextValue(label);
  const rows = Array.from(table.querySelectorAll?.('tbody tr, tr') || []);
  for (const row of rows) {
    const headingCell = row.querySelector?.('th');
    if (normalizeTextValue(getRenderedText(headingCell)) !== expected) continue;
    return getRenderedText(row.querySelector?.('td'));
  }
  return '';
}

function getNormalV2DeliveryInfo() {
  const table = findSemanticTableByHeading('\u304a\u5c4a\u3051\u60c5\u5831');
  if (!table) {
    return {
      rendered: false,
      shippingCompany: '',
      trackingNumber: ''
    };
  }
  const shippingMethod = extractSemanticTableRowValue(table, '\u914d\u9001\u65b9\u6cd5');
  const trackingValue = extractSemanticTableRowValue(table, '\u8ffd\u8de1\u756a\u53f7') ||
    extractSemanticTableRowValue(table, '\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7');
  return {
    rendered: true,
    shippingCompany: cleanShippingCompanyText(shippingMethod),
    trackingNumber: extractTrackingNumberFromText(trackingValue, {
      textOnly: true,
      includeUnlabeled: true
    })
  };
}

function extractNormalV2SellerInfoName() {
  const table = findSemanticTableByHeading('\u51fa\u54c1\u8005\u60c5\u5831');
  if (!table) return '';
  return normalizeNameValue(extractSemanticTableRowValue(table, '\u6c0f\u540d'));
}

function clickNormalV2InfoTab() {
  const controls = Array.from(document.querySelectorAll('button, a, [role="button"], [role="tab"]') || []);
  const target = controls.find(control =>
    normalizeTextValue(getClickableText(control)) === '\u60c5\u5831' &&
    isElementClickable(control) &&
    !control.disabled &&
    control.getAttribute?.('disabled') === null &&
    control.getAttribute?.('aria-disabled') !== 'true'
  );
  if (!target) return { success: false, error: 'normal v2 info tab not found' };
  clickElement(target);
  return { success: true };
}

function extractNormalShippingCompanyFromPaymentInfo() {
  const root = getNormalPaymentInfoRoot();
  if (!root) return '';
  const rows = Array.from(root.querySelectorAll?.('tr') || []);
  for (const row of rows) {
    const label = getRenderedText(row.querySelector?.('th'));
    if (!/\u914d\u9001\u65b9\u6cd5/.test(label)) continue;
    const value = cleanShippingCompanyText(getRenderedText(row.querySelector?.('td')));
    if (value) return value;
  }
  return '';
}

function extractStoreShippingCompanyFromShippingInfo() {
  const sections = Array.from(document.querySelectorAll('section') || []);
  for (const section of sections) {
    const sectionText = getRenderedText(section);
    if (!/\u914d\u9001\u60c5\u5831/.test(sectionText)) continue;
    const rows = Array.from(section.querySelectorAll?.('dl') || []);
    for (const row of rows) {
      const label = getRenderedText(row.querySelector?.('dt'));
      if (!/\u914d\u9001\u696d\u8005/.test(label)) continue;
      const value = normalizeTextValue(getRenderedText(row.querySelector?.('dd')));
      if (value) return value;
    }
  }
  return '';
}

function getNormalPaymentInfoRoot() {
  const roots = Array.from(document.querySelectorAll('.acMdPaymentInfo') || []);
  return roots.find(root => /\u304a\u5c4a\u3051\u60c5\u5831/.test(getRenderedText(root))) || null;
}

function getNormalPaymentInfoText() {
  const root = getNormalPaymentInfoRoot();
  if (!root) return '';
  const rows = Array.from(root.querySelectorAll?.('tr') || []);
  const rowTexts = [];
  for (const row of rows) {
    const label = getRenderedText(row.querySelector?.('th'));
    const value = getRenderedText(row.querySelector?.('td'));
    const rowText = `${label} ${value}`.trim();
    if (rowText) rowTexts.push(rowText);
  }
  return rowTexts.length ? rowTexts.join('\n') : getRenderedText(root);
}

function extractPendingShipmentScanResult(text = getBodyText()) {
  const source = String(text || '');
  const lifecycleStatusText = getTransactionLifecycleStatusText(source);
  if (hasVisibleStoppedTransactionDialog() || isYahooTransactionCancelledText(lifecycleStatusText)) {
    return { type: 'cancelled' };
  }

  const normalV2NextData = getNormalV2NextDataShipment();
  const storeShipped = /\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f/.test(lifecycleStatusText);
  const normalV2Shipped = Boolean(normalV2NextData?.shipped) ||
    /\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f[\s\S]{0,160}\u5230\u7740\u5f8c[\s\S]{0,80}\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044/.test(lifecycleStatusText);
  const normalShipped = /\u51fa\u54c1\u8005[\s\S]{0,80}\u5546\u54c1\u767a\u9001[\s\S]{0,80}\u9023\u7d61/.test(lifecycleStatusText);
  if (normalV2Shipped) {
    if (hasUnregisteredTrackingNumber(source)) {
      return { type: 'pending_shipment' };
    }
    const deliveryInfo = getNormalV2DeliveryInfo();
    const shippingCompany = normalV2NextData?.shippingCompany || deliveryInfo.shippingCompany;
    const actualTrackingNumber = normalV2NextData?.trackingNumber || deliveryInfo.trackingNumber;
    const messageTrackingNumber = normalV2NextData?.messageTrackingNumber || '';
    const sellerInfoName = normalV2NextData?.sellerInfoName || '';
    const trackingNumber = actualTrackingNumber || messageTrackingNumber || sellerInfoName;
    return {
      type: 'shipped',
      pageVariant: 'normal_v2',
      shippingCompany,
      trackingNumber,
      shipmentDetailsRendered: Boolean(normalV2NextData?.shipped || deliveryInfo.rendered),
      needsSellerInfoFallback: Boolean(
        (normalV2NextData?.shipped || deliveryInfo.rendered) &&
        !trackingNumber
      ),
      trackingFallback: actualTrackingNumber
        ? ''
        : (messageTrackingNumber
          ? 'normal_v2_next_data_message'
          : (sellerInfoName ? 'normal_v2_next_data_seller_info_name' : ''))
    };
  }
  if (storeShipped) {
    const trackingNumber = extractTrackingNumberFromText(source, { includeUnlabeled: false });
    const storeInfoName = extractStoreInfoName(source);
    const sellerName = extractSellerName(source);
    const shipmentDetailsRendered = Boolean(extractShippingCompany(source) || hasShipmentDetailsRendered(source));
    return {
      type: 'shipped',
      shippingCompany: extractStoreShippingCompanyFromShippingInfo(),
      trackingNumber: trackingNumber || storeInfoName || sellerName,
      shipmentDetailsRendered,
      trackingFallback: trackingNumber
        ? ''
        : (storeInfoName ? 'store_info_name' : (sellerName ? 'seller_name' : ''))
    };
  }
  if (normalShipped) {
    if (hasUnregisteredTrackingNumber(source)) {
      return { type: 'pending_shipment' };
    }
    const paymentInfoText = getNormalPaymentInfoText();
    const deliveryInfoText = paymentInfoText || getNormalDeliveryInfoText(source);
    const deliveryTrackingNumber = deliveryInfoText
      ? extractTrackingNumberFromText(deliveryInfoText, { textOnly: true, includeUnlabeled: false })
      : '';
    const messageText = getNormalShipmentMessageText(source);
    const messageTrackingNumber = messageText
      ? extractTrackingNumberFromText(messageText, { textOnly: true })
      : '';
    const shipmentDetailsRendered = Boolean(paymentInfoText);
    const labeledSourceTrackingNumber = (!deliveryTrackingNumber && !messageTrackingNumber && messageText === null)
      ? extractTrackingNumberFromText(source, { includeUnlabeled: false })
      : '';
    const trackingNumber = deliveryTrackingNumber || messageTrackingNumber || labeledSourceTrackingNumber;
    const sellerInfoName = extractSellerInfoName(source);
    const sellerName = extractSellerName(source);
    return {
      type: 'shipped',
      shippingCompany: extractNormalShippingCompanyFromPaymentInfo(),
      trackingNumber: trackingNumber || sellerInfoName || sellerName,
      shipmentDetailsRendered,
      trackingFallback: trackingNumber
        ? ''
        : (sellerInfoName ? 'seller_info_name' : (sellerName ? 'seller_name' : ''))
    };
  }

  const storePending = /\u3054\u8cfc\u5165\u3042\u308a\u304c\u3068\u3046\u3054\u3056\u3044\u307e\u3059[\s\S]{0,120}\u5546\u54c1\u306e\u767a\u9001\u9023\u7d61\u3092\u304a\u5f85\u3061/.test(lifecycleStatusText);
  const normalPending = /\u51fa\u54c1\u8005\u306b\u652f\u6255\u3044\u5b8c\u4e86\u306e\u9023\u7d61[\s\S]{0,120}\u5546\u54c1\u306e\u767a\u9001\u9023\u7d61\u3092\u304a\u5f85\u3061/.test(lifecycleStatusText);
  if (storePending || normalPending) {
    return { type: 'pending_shipment' };
  }

  return { type: 'unknown' };
}
function getBundleTransactionActionState() {
  const paymentPage = /^\/buyer\/payment(?:[/?#]|$)/i.test(window.location.pathname);
  return {
    canCloseBundleNotice: !!findClickableByText(/^\s*\u9589\u3058\u308b\s*$/),
    canStart: !paymentPage && !!findClickableByText(/^\s*\u307e\u3068\u3081\u3066\u53d6\u5f15\u3092(?:\u306f\u3058\u3081\u308b|\u4f9d\u983c\u3059\u308b)\s*$/),
    canStartSingleTransaction: !paymentPage && !!findSingleTransactionStartButton(),
    canInputTransaction: !paymentPage && !!findClickableByText(/\u53d6\u5f15\s*\u60c5\u5831\s*\u3092\s*\u5165\u529b\s*\u3059\u308b/),
    canPlacementOk: !paymentPage && detectPlacementDefaultModal(),
    canDecide: !paymentPage && !!findClickableByText(/^\s*(?:\u6c7a\u5b9a\u3059\u308b|\u78ba\u8a8d\u3059\u308b)\s*$/),
    canConfirm: !paymentPage && !!findClickableByText(/^\s*\u78ba\u5b9a\u3059\u308b\s*$/),
    paymentReady: !!findClickableByText(/Yahoo!\s*\u304b\u3093\u305f\u3093\u6c7a\u6e08\u3067\u652f\u6255\u3046/),
    waitingShipping: detectWaitingShippingPaymentAmount(),
    cancelled: detectBuyerDeletedCancellation(),
    bundleRejected: detectBundleRejected(),
    complete: detectBundleRequestedComplete(),
    url: window.location.href
  };
}

// Main: read task from storage and execute
if (!CLIENT_ORIGINS.has(window.location.origin)) {
getTaskData().then(taskData => {
  const pageProductData = extractProductData();
  const shouldExecuteBid = taskData?.executeBid &&
    taskData.auctionId &&
    (!pageProductData.auctionId || pageProductData.auctionId === taskData.auctionId);

  if (shouldExecuteBid) {
    executeBidV3(taskData.maxPrice, { taskId: taskData.taskId, bidMode: taskData.bidMode, productType: taskData.productType, strategy: taskData.strategy, userMaxPrice: taskData.userMaxPrice, currentPrice: taskData.currentPrice, taxType: taskData.taxType, multiBidIncrement: taskData.multiBidIncrement })
      .then(result => {
        chrome.runtime.sendMessage({ type: 'BID_RESULT', taskId: taskData.taskId, claimToken: taskData.claimToken, result });
      })
      .catch(err => {
        chrome.runtime.sendMessage({ type: 'BID_RESULT', taskId: taskData.taskId, claimToken: taskData.claimToken, result: { success: false, error: err.message } });
      });
  } else {
// No task - if on auction page, extract and save product data
    if (pageProductData.auctionId) {
      chrome.storage.session.set({ cachedProduct: pageProductData });
      console.log('[Yahoo Bid] Product extracted:', pageProductData);
    } else if (window.location.href.includes('/my/won')) {
      const orders = extractOrderHistory();
      chrome.runtime.sendMessage({ type: 'ORDER_HISTORY', orders, loginStatus: detectYahooLoginStatus() });
      console.log('[Yahoo Bid] Order history:', orders);
    } else if (window.location.href.includes('/my/bidding')) {
      const items = extractBiddingItems();
      const loginStatus = detectYahooLoginStatus();
      chrome.runtime.sendMessage({
        type: 'BIDDING_ITEMS',
        items,
        nextPageUrl: loginStatus.status === 'ok' ? findBiddingNextPageUrl() : '',
        loginStatus
      });
      console.log('[Yahoo Bid] Bidding items:', items);
    }
  }
});
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'GET_PRODUCT_SNAPSHOT') {
    const pageProductData = extractProductData();
    if (!msg.auctionId || (pageProductData.auctionId && pageProductData.auctionId === msg.auctionId)) {
      sendResponse(pageProductData);
    } else {
      sendResponse({ error: 'current page is not the task product page' });
    }
    return true;
  }

  if (msg.type === 'EXTRACT_BIDDING_ITEMS') {
    const loginStatus = detectYahooLoginStatus();
    sendResponse({
      success: loginStatus.status === 'ok',
      items: loginStatus.status === 'ok' ? extractBiddingItems() : [],
      nextPageUrl: loginStatus.status === 'ok' ? findBiddingNextPageUrl() : '',
      loginStatus
    });
    return true;
  }

  if (msg.type === 'EXTRACT_ORDER_HISTORY') {
    const loginStatus = detectYahooLoginStatus();
    sendResponse({ success: loginStatus.status === 'ok', orders: loginStatus.status === 'ok' ? extractOrderHistory() : [], loginStatus });
    return true;
  }

  if (msg.type === 'EXTRACT_ORDER_IMPORT_PAGE') {
    const loginStatus = detectYahooLoginStatus();
    sendResponse({
      success: loginStatus.status === 'ok',
      orders: loginStatus.status === 'ok' ? extractOrderImportHistory() : [],
      nextPageUrl: loginStatus.status === 'ok' ? findWonHistoryNextPageUrl() : '',
      loginStatus
    });
    return true;
  }

  if (msg.type === 'EXTRACT_TRANSACTION_START_INFO') {
    const loginStatus = detectYahooLoginStatus();
    sendResponse({
      success: loginStatus.status === 'ok',
      info: loginStatus.status === 'ok' ? extractBundleTransactionInfo() : null,
      complete: loginStatus.status === 'ok' ? detectBundleRequestedComplete() : false,
      loginStatus
    });
    return true;
  }

  if (msg.type === 'EXTRACT_WAITING_SHIPPING_SCAN') {
    const loginStatus = detectYahooLoginStatus();
    sendResponse({
      success: loginStatus.status === 'ok',
      result: loginStatus.status === 'ok' ? extractWaitingShippingScanResult() : null,
      loginStatus
    });
    return true;
  }

  if (msg.type === 'EXTRACT_BUNDLE_SCAN') {
    const loginStatus = detectYahooLoginStatus();
    sendResponse({
      success: loginStatus.status === 'ok',
      result: loginStatus.status === 'ok' ? extractBundleScanResult(undefined, msg.requireConfirmedFee === true) : null,
      loginStatus
    });
    return true;
  }

  if (msg.type === 'EXTRACT_PENDING_SHIPMENT_SCAN') {
    const loginStatus = detectYahooLoginStatus();
    sendResponse({
      success: loginStatus.status === 'ok',
      result: loginStatus.status === 'ok' ? extractPendingShipmentScanResult() : null,
      loginStatus
    });
    return true;
  }

  if (msg.type === 'CLICK_NORMAL_V2_INFO_TAB') {
    sendResponse(clickNormalV2InfoTab());
    return true;
  }

  if (msg.type === 'EXTRACT_NORMAL_V2_SELLER_INFO') {
    const loginStatus = detectYahooLoginStatus();
    const sellerInfoName = loginStatus.status === 'ok' ? extractNormalV2SellerInfoName() : '';
    sendResponse({
      success: loginStatus.status === 'ok',
      ready: Boolean(sellerInfoName),
      sellerInfoName,
      loginStatus
    });
    return true;
  }

  if (msg.type === 'CLICK_TRANSACTION_CONTACT') {
    sendResponse(clickTransactionContactForProduct(msg.productId));
    return true;
  }

  if (msg.type === 'CLICK_BUNDLE_TRANSACTION_ACTION') {
    sendResponse(clickBundleTransactionAction(msg.action));
    return true;
  }

  if (msg.type === 'GET_BUNDLE_TRANSACTION_ACTION_STATE') {
    sendResponse({ success: true, state: getBundleTransactionActionState() });
    return true;
  }

  if (msg.type !== 'EXECUTE_BID') return;
  const pageProductData = extractProductData();
  if (!msg.auctionId || (pageProductData.auctionId && pageProductData.auctionId !== msg.auctionId)) {
    sendResponse({ success: false, error: 'current page is not the task product page' });
    return true;
  }

  executeBidV3(msg.maxPrice, { taskId: msg.taskId, bidMode: msg.bidMode, productType: msg.productType, strategy: msg.strategy, userMaxPrice: msg.userMaxPrice, currentPrice: msg.currentPrice, taxType: msg.taxType, multiBidIncrement: msg.multiBidIncrement, storeConfirmationHandled: msg.storeConfirmationHandled })
    .then(result => sendResponse(result))
    .catch(err => sendResponse({ success: false, error: err.message }));
  return true;
});

window.__G_DAIPAI_TEST__ = {
  isOutbidText: () => isOutbidText(),
  isRebidRequiredText: () => isRebidRequiredText(),
  isYahooBidAccessFailureText: () => isYahooBidAccessFailureText(),
  isHighestBidderText: () => isHighestBidderText(),
  hasCurrentHighestBidderNotice: () => hasCurrentHighestBidderNotice(),
  extractAutoBidLimit: () => extractAutoBidLimit(),
  extractProductData: () => extractProductData(),
  extractCurrentAuctionPrice: () => extractCurrentAuctionPrice(),
  extractBiddingItems,
  extractBundleTransactionInfo,
  detectBundleAvailable,
  detectBundleRequestedComplete,
  clickTransactionContactForProduct,
  clickBundleTransactionAction,
  getBundleTransactionActionState,
  detectWaitingShippingPaymentAmount,
  extractWaitingShippingScanResult,
  extractBundleScanResult,
  extractPendingShipmentScanResult,
  getNormalV2NextDataShipment,
  getNormalV2DeliveryInfo,
  extractNormalV2SellerInfoName,
  clickNormalV2InfoTab,
  extractSellerInfoName,
  extractTrackingNumberFromText,
  getCurrentAuctionId,
  extractShippingCompany,
  extractSellerName,
  detectYahooLoginStatus,
  extractTaxIncludedTotal: () => extractTaxIncludedTotal(),
  getTaxIncludedBidPrice,
  getYahooMinBidIncrement,
  inferCurrentPriceFromYahooDefaultBidPrice,
  resolveMultiBidNextBidPrice,
  validateUserMaxBidLimit,
  executeBidV3,
  isBidInputPage: () => isBidInputPage(),
  isInstantBuyButtonText,
  isStorePurchaseButtonText,
  isBidEntryButtonText,
  isFinalAgreeButtonText,
  isConfirmButtonText,
  extractOrderHistory,
  extractOrderImportHistory,
  findWonHistoryNextPageUrl,
  findBiddingNextPageUrl
};
})();
