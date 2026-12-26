const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadContentForTest(bodyText, pathname = '/jp/auction/x123456789/bid/done', options = {}) {
  const code = fs.readFileSync(path.join(__dirname, 'content.js'), 'utf8');
  const sandbox = {
    console,
    setTimeout: options.setTimeout || setTimeout,
    Date: options.Date || Date,
    Event: class Event {
      constructor(type) {
        this.type = type;
      }
    },
    FocusEvent: class FocusEvent {
      constructor(type) {
        this.type = type;
      }
    },
    KeyboardEvent: class KeyboardEvent {
      constructor(type) {
        this.type = type;
      }
    },
    MouseEvent: class MouseEvent {
      constructor(type) {
        this.type = type;
      }
    },
    PointerEvent: class PointerEvent {
      constructor(type) {
        this.type = type;
      }
    },
    window: {
      location: {
        origin: 'http://localhost:3001',
        get href() {
          const currentPathname = options.getPathname ? options.getPathname() : pathname;
          return options.href || `https://auctions.yahoo.co.jp${currentPathname}`;
        },
        get pathname() {
          return options.getPathname ? options.getPathname() : pathname;
        }
      },
      addEventListener() {},
      getComputedStyle(el) {
        if (options.getComputedStyle) return options.getComputedStyle(el);
        return { display: 'block', visibility: 'visible' };
      }
    },
    document: {
      title: 'Yahoo!オークション - 最高級 イタリア製 OLIVER PEOPLES サングラス',
      body: {
        get innerText() {
          return options.visibleBodyText ?? (options.getBodyText ? options.getBodyText() : bodyText);
        },
        get textContent() {
          return options.getBodyText ? options.getBodyText() : bodyText;
        },
        cloneNode() {
          let cloneText = options.getBodyText ? options.getBodyText() : bodyText;
          return {
            querySelectorAll(selector) {
              const removableNodes = [];
              if (selector.includes('#description') && options.getBodyTextWithoutDescription) {
                removableNodes.push({
                  remove() {
                    cloneText = options.getBodyTextWithoutDescription();
                  }
                });
              }
              if (selector.includes('script') && options.getBodyTextWithoutScripts) {
                removableNodes.push({
                  remove() {
                    cloneText = options.getBodyTextWithoutScripts();
                  }
                });
              }
              return removableNodes;
            },
            get textContent() {
              return cloneText;
            }
          };
        }
      },
      querySelector(selector) {
        return options.querySelector ? options.querySelector(selector) : null;
      },
      querySelectorAll(selector) {
        if (options.querySelectorAll) return options.querySelectorAll(selector);
        if (selector === 'script') {
          return (options.scripts || []).map(textContent => ({ textContent }));
        }
        return [];
      }
    },
    chrome: {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage() {}
      },
      storage: {
        session: {
          async get() { return {}; },
          set() {}
        }
      }
    }
  };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(code, sandbox);
  return sandbox.window.__G_DAIPAI_TEST__;
}

async function loadAndExecuteBidForTest(bodyText, execOptions = {}, pathname = '/jp/auction/x123456789/bid/done', options = {}) {
  const api = loadContentForTest(bodyText, pathname, options);
  return api.executeBidV3(execOptions.maxPrice || 1000, execOptions);
}

function createTestElement(text = '') {
  return {
    textContent: text,
    value: '',
    disabled: false,
    readOnly: false,
    name: '',
    id: '',
    placeholder: '',
    title: '',
    href: '',
    clicked: false,
    focus() {},
    scrollIntoView() {},
    click() { this.clicked = true; },
    closest() { return null; },
    getBoundingClientRect() {
      return { left: 10, top: 20, width: 100, height: 40 };
    },
    parentElement: null,
    checked: false,
    getAttribute(name) {
      if (name === 'aria-label') return '';
      if (name === 'href') return this.href;
      if (name === 'aria-checked') return this.checked ? 'true' : 'false';
      return '';
    },
    dispatchEvent(event) {
      if (this.onDispatch) this.onDispatch(event);
    }
  };
}

function createBidActionRegion(text) {
  return {
    innerText: text,
    textContent: text,
    querySelectorAll() { return []; }
  };
}

function createCurrentBidderStatusRegion(autoBidLimit) {
  return createTestElement(`\u3042\u306a\u305f\u304c\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u3059\uff01 \u81ea\u52d5\u5165\u672d\u4e0a\u9650 ${Number(autoBidLimit).toLocaleString('ja-JP')}\u5186`);
}

function attachBidActionRegion(priceInput, getText) {
  const region = createBidActionRegion('');
  Object.defineProperties(region, {
    innerText: { get: getText },
    textContent: { get: getText }
  });
  priceInput.closest = () => region;
  return region;
}

function createProductMainInfoDom(rows = {}, titleText = '') {
  const labels = Object.entries(rows).map(([labelText, valueText]) => {
    const label = createTestElement(labelText);
    label.nextElementSibling = createTestElement(valueText);
    return label;
  });
  const root = createTestElement('');
  root.querySelectorAll = selector => selector === 'dt' ? labels : [];
  const itemTitle = createTestElement('');
  itemTitle.querySelectorAll = () => [];
  itemTitle.parentElement = root;
  const title = createTestElement(titleText);
  return { itemTitle, root, title };
}

function createPaymentInfoRows(rows = []) {
  const rowElements = rows.map(([label, value]) => ({
    textContent: `${label} ${value}`,
    innerText: `${label} ${value}`,
    querySelector(selector) {
      if (selector === 'th') return { textContent: label, innerText: label };
      if (selector === 'td') return { textContent: value, innerText: value };
      return null;
    }
  }));
  return {
    textContent: ['お届け情報', ...rowElements.map(row => row.textContent)].join('\n'),
    innerText: ['お届け情報', ...rowElements.map(row => row.innerText)].join('\n'),
    querySelectorAll(selector) {
      if (selector === 'tr') return rowElements;
      return [];
    }
  };
}

function createSemanticTable(heading, rows = []) {
  const headingCell = { textContent: heading, innerText: heading };
  const rowElements = rows.map(([label, value]) => ({
    textContent: `${label} ${value}`,
    innerText: `${label} ${value}`,
    querySelector(selector) {
      if (selector === 'th') return { textContent: label, innerText: label };
      if (selector === 'td') return { textContent: value, innerText: value };
      return null;
    }
  }));
  return {
    textContent: [heading, ...rowElements.map(row => row.textContent)].join('\n'),
    innerText: [heading, ...rowElements.map(row => row.innerText)].join('\n'),
    querySelector(selector) {
      if (selector === 'thead th' || selector === 'tr th') return headingCell;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'tbody tr, tr') return rowElements;
      return [];
    }
  };
}

function createNormalV2NextDataScript(top, usePropsInitialState = false) {
  const data = usePropsInitialState
    ? { props: { initialState: { top } } }
    : { props: { pageProps: { initialState: { top } } } };
  return { textContent: JSON.stringify(data) };
}

function createStoreShippingInfoSection(rows = []) {
  const rowElements = rows.map(([label, value]) => ({
    textContent: `${label} ${value}`,
    innerText: `${label} ${value}`,
    querySelector(selector) {
      if (selector === 'dt') return { textContent: label, innerText: label };
      if (selector === 'dd') return { textContent: value, innerText: value };
      return null;
    }
  }));
  return {
    textContent: ['配送情報', ...rowElements.map(row => row.textContent)].join('\n'),
    innerText: ['配送情報', ...rowElements.map(row => row.innerText)].join('\n'),
    querySelectorAll(selector) {
      if (selector === 'dl') return rowElements;
      return [];
    }
  };
}

function createTestAnchor(text, href) {
  return {
    ...createTestElement(text),
    href,
    getAttribute(name) {
      if (name === 'href') return href;
      if (name === 'aria-label') return '';
      return '';
    }
  };
}

function createOrderContainer(text, linkText, href, priceElements = [], extraLinks = undefined) {
  const link = createTestAnchor(linkText, href);
  const contactLinks = extraLinks === undefined
    ? [{ text: '取引連絡', href: `https://contact.auctions.yahoo.co.jp/seller/top?aid=${String(href || '').split('/').pop()}` }]
    : extraLinks;
  const anchors = [link, ...contactLinks.map(item => createTestAnchor(item.text, item.href))];
  return {
    textContent: text,
    querySelectorAll(selector) {
      if (selector === 'a[href*="/jp/auction/"]') return [link];
      if (selector === 'a') return anchors;
      // 模拟 DOM 叶子价格元素查找，对应 extractOrderHistory 的 findPriceElementText。
      if (/span|li|dd|td|p|strong|b/.test(selector)) {
        return priceElements.map(t => ({ textContent: t, querySelectorAll: () => [] }));
      }
      return [];
    }
  };
}

function createYahooWonListRow({ productId, title, priceText, wonTimeText, transactionUrl, statusText = '' }) {
  const productHref = `https://auctions.yahoo.co.jp/jp/auction/${productId}`;
  const productLink = createTestAnchor(title, productHref);
  const contactLink = createTestAnchor('\u53d6\u5f15\u9023\u7d61', transactionUrl || `https://contact.auctions.yahoo.co.jp/buyer/top?aid=${productId}`);
  const infoBlock = {
    textContent: `${statusText}\n${title}\n${priceText}\n${wonTimeText}\n\u5546\u54c1ID\uff1a${productId}`,
    querySelectorAll(selector) {
      if (selector === 'a[href*="/jp/auction/"]') return [productLink];
      if (selector === 'a') return [productLink];
      if (/span|li|dd|td|p|strong|b/.test(selector)) {
        return [
          { textContent: priceText, querySelectorAll: () => [] },
          { textContent: wonTimeText, querySelectorAll: () => [] },
          { textContent: `\u5546\u54c1ID\uff1a${productId}`, querySelectorAll: () => [] }
        ];
      }
      return [];
    }
  };
  return {
    textContent: `${infoBlock.textContent}\n\u53d6\u5f15\u9023\u7d61`,
    infoBlock,
    querySelectorAll(selector) {
      if (selector === 'a[href*="/jp/auction/"]') return [productLink];
      if (selector === 'a') return [productLink, contactLink];
      if (selector === 'span, li, dd, td, p, strong, b') return infoBlock.querySelectorAll(selector);
      if (selector === 'div') return [infoBlock];
      return [];
    }
  };
}

function createBiddingContainer(text, linkText, href, imageSrc = '') {
  const link = createTestAnchor(linkText, href);
  const image = imageSrc ? { src: imageSrc, alt: linkText } : null;
  let parent = null;
  const container = {
    textContent: text,
    parentElement: null,
    querySelector(selector) {
      return selector === 'img' ? image : null;
    },
    querySelectorAll(selector) {
      return selector === 'a[href*="/jp/auction/"]' ? [link] : [];
    }
  };
  parent = container;
  link.parentElement = parent;
  link.closest = () => null;
  return { container, link };
}

function createBiddingTimeElement(label, value) {
  return {
    textContent: value,
    querySelector(selector) {
      if (selector === 'svg[aria-label="\u6b8b\u308a\u6642\u9593"]') {
        return { getAttribute: name => name === 'aria-label' ? label : '' };
      }
      return null;
    },
    querySelectorAll() {
      return [];
    }
  };
}

function testOutbidTextIsNotHighestBidder() {
  const api = loadContentForTest('最高額入札者ではありません。値段を上げて入札してください。');

  assert.equal(api.isOutbidText(), true);
  assert.equal(api.isHighestBidderText(), false);
}

function testRaiseBidButtonTextAloneIsNotOutbidFailure() {
  const api = loadContentForTest('値段を上げて入札');

  assert.equal(api.isOutbidText(), false);
}

function testRebidRequiredIsSeparateFromOutbidFailure() {
  const api = loadContentForTest('再入札が必要です 入札する');

  assert.equal(api.isRebidRequiredText(), true);
  assert.equal(api.isOutbidText(), false);
}

function testRebidRequiredWinsOverBidCompletedText() {
  const api = loadContentForTest('入札が完了しました。再入札が必要です 入札する');

  assert.equal(api.isRebidRequiredText(), true);
  assert.equal(api.isHighestBidderText(), false);
}

async function testRebidRequiredFailsAfterOutcomeWait() {
  const result = await loadAndExecuteBidForTest(
    '\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059 \u5165\u672d\u3059\u308b',
    { maxPrice: 1000, strategy: 'direct' }
  );

  assert.equal(result.success, false);
  assert.equal(result.closeTab, true);
}

function testYahooBidAccessFailureTextIsDetected() {
  const api = loadContentForTest('\u5165\u672d\u306b\u5931\u6557\u3057\u307e\u3057\u305f \u30aa\u30fc\u30af\u30b7\u30e7\u30f3\u306b\u30a2\u30af\u30bb\u30b9\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f \u518d\u8aad\u307f\u8fbc\u307f\u3059\u308b');
  const systemErrorApi = loadContentForTest('\u30b7\u30b9\u30c6\u30e0\u30a8\u30e9\u30fc \u30a8\u30e9\u30fc\u304c\u767a\u751f\u3057\u307e\u3057\u305f\u3002\u3057\u3070\u3089\u304f\u6642\u9593\u3092\u304a\u3044\u3066\u304b\u3089\u3082\u3046\u4e00\u5ea6\u304a\u8a66\u3057\u304f\u3060\u3055\u3044\u3002');

  assert.equal(api.isYahooBidAccessFailureText(), true);
  assert.equal(systemErrorApi.isYahooBidAccessFailureText(), true);
}

function testProductDescriptionRetryTextIsNotYahooSystemError() {
  const api = loadContentForTest(
    '\u3053\u306e\u30a2\u30a4\u30c6\u30e0\u3092\u624b\u306b\u3059\u308c\u3070\u3001\u61d0\u304b\u3057\u306e\u5192\u967a\u304c\u518d\u3073\u8607\u308a\u307e\u3059\u3002' +
    '\u305c\u3072\u3001\u3042\u306e\u9803\u306e\u611f\u52d5\u3092\u3082\u3046\u4e00\u5ea6\u4f53\u9a13\u3057\u3066\u307f\u307e\u305b\u3093\u304b\uff1f ' +
    '\u8d77\u52d5\u3067\u304d\u306a\u3044\u5834\u5408\u306f\u3001\u30ea\u30bb\u30c3\u30c8\u30dc\u30bf\u30f3\u3092\u6570\u56de\u62bc\u4e0b\u3059\u308b\u306a\u3069\u3092\u304a\u8a66\u3057\u304f\u3060\u3055\u3044\u3002'
  );

  assert.equal(api.isYahooBidAccessFailureText(), false);
}

function testProductDescriptionIsExcludedFromBidPageText() {
  const api = loadContentForTest('', '/jp/auction/d1233022997', {
    getBodyText: () => '\u5546\u54c1\u8aac\u660e \u30b7\u30b9\u30c6\u30e0\u30a8\u30e9\u30fc \u30a8\u30e9\u30fc\u304c\u767a\u751f\u3057\u307e\u3057\u305f \u73fe\u5728 480\u5186 \u4eca\u3059\u3050\u843d\u672d',
    getBodyTextWithoutDescription: () => '\u73fe\u5728 480\u5186 \u4eca\u3059\u3050\u843d\u672d'
  });

  assert.equal(api.isYahooBidAccessFailureText(), false);
}

function testEmbeddedSellerMessageIsExcludedFromBidPageText() {
  const visiblePageText = '\u73fe\u5728 480\u5186 \u4eca\u3059\u3050\u843d\u672d';
  const api = loadContentForTest('', '/jp/auction/x1239135207', {
    getBodyText: () =>
      `${visiblePageText} <script>sellerMessage: \u307e\u3068\u3081\u3066\u8cfc\u5165\u3092\u9078\u3070\u306a\u3044\u3067\u304f\u3060\u3055\u3044\u3002` +
      '\u30b7\u30b9\u30c6\u30e0\u30a8\u30e9\u30fc\u306b\u3088\u308a\u3001\u304a\u53d6\u308a\u5f15\u304d\u306e\u7d99\u7d9a\u304c\u3067\u304d\u306a\u304f\u306a\u308a\u307e\u3059\u3002</script>',
    getBodyTextWithoutScripts: () => visiblePageText
  });

  assert.equal(api.isYahooBidAccessFailureText(), false);
}

async function testYahooBidAccessFailureClosesTask() {
  const result = await loadAndExecuteBidForTest(
    '\u5165\u672d\u306b\u5931\u6557\u3057\u307e\u3057\u305f \u30aa\u30fc\u30af\u30b7\u30e7\u30f3\u306b\u30a2\u30af\u30bb\u30b9\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f \u518d\u8aad\u307f\u8fbc\u307f\u3059\u308b',
    { maxPrice: 1000, strategy: 'direct' },
    '/jp/auction/1231265568'
  );

  assert.equal(result.success, false);
  assert.equal(result.closeTab, true);
  assert.match(result.error, /\u30aa\u30fc\u30af\u30b7\u30e7\u30f3\u306b\u30a2\u30af\u30bb\u30b9/);
}

async function testYahooSellerBlacklistFailureClosesTask() {
  const samples = [
    '\u5165\u672d\u5185\u5bb9\u306e\u78ba\u8a8d \u5165\u672d\u306b\u5931\u6557\u3057\u307e\u3057\u305f \u51fa\u54c1\u8005\u306e\u30d6\u30e9\u30c3\u30af\u30ea\u30b9\u30c8\u306b\u767b\u9332\u3055\u308c\u3066\u3044\u308b\u305f\u3081\u3001\u5165\u672d\u3067\u304d\u307e\u305b\u3093\u3002\u8a73\u3057\u304f\u306f\u30d8\u30eb\u30d7\u3092\u3054\u89a7\u304f\u3060\u3055\u3044\u3002',
    '\u5165\u672d\u5185\u5bb9\u306e\u78ba\u8a8d \u5165\u672d\u306b\u5931\u6557\u3057\u307e\u3057\u305f \u3053\u306e\u51fa\u54c1\u8005\u306f\u3042\u306a\u305f\u306e\u30d6\u30e9\u30c3\u30af\u30ea\u30b9\u30c8\u306b\u767b\u9332\u3055\u308c\u3066\u3044\u308b\u305f\u3081\u3001\u5165\u672d\u3067\u304d\u307e\u305b\u3093\u3002\u8a73\u3057\u304f\u306f\u30d8\u30eb\u30d7\u3092\u3054\u89a7\u304f\u3060\u3055\u3044\u3002'
  ];

  for (const text of samples) {
    const result = await loadAndExecuteBidForTest(
      text,
      { maxPrice: 1000, strategy: 'direct' },
      '/jp/auction/s576598449'
    );

    assert.equal(result.success, false);
    assert.equal(result.closeTab, true);
    assert.equal(result.error, '\u5931\u8d25\uff1a\u5356\u5bb6\u9ed1\u540d\u5355');
  }
}

async function testYahooSystemErrorPageReturnsStableBidError() {
  const result = await loadAndExecuteBidForTest(
    '\u30b7\u30b9\u30c6\u30e0\u30a8\u30e9\u30fc \u30a8\u30e9\u30fc\u304c\u767a\u751f\u3057\u307e\u3057\u305f\u3002\u3057\u3070\u3089\u304f\u6642\u9593\u3092\u304a\u3044\u3066\u304b\u3089\u3082\u3046\u4e00\u5ea6\u304a\u8a66\u3057\u304f\u3060\u3055\u3044\u3002',
    { maxPrice: 1000, strategy: 'direct' },
    '/jp/auction/v1233335580/bid'
  );

  assert.equal(result.success, false);
  assert.equal(result.closeTab, true);
  assert.match(result.error, /Yahoo bid failed/);
}

async function testBidDoneHighestBidderWinsOverUnrelatedErrorAndRebidText() {
  const result = await loadAndExecuteBidForTest(
    '\u3042\u306a\u305f\u304c\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u3059\uff01 \u81ea\u52d5\u5165\u672d\u4e0a\u9650 9,800\u5186 ' +
      '\u304a\u3059\u3059\u3081\u60c5\u5831 \u30b7\u30b9\u30c6\u30e0\u30a8\u30e9\u30fc \u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059',
    { maxPrice: 9800, strategy: 'direct' },
    '/jp/auction/n1243150792/bid/done'
  );

  assert.equal(result.success, true);
  assert.equal(result.noBid, true);
  assert.equal(result.closeTab, true);
  assert.equal(result.stage, 'bid-done-highest');
}

function testAcceptedBidTextIsHighestBidder() {
  const api = loadContentForTest('あなたが最高額入札者です。入札を受け付けました。');

  assert.equal(api.isOutbidText(), false);
  assert.equal(api.isHighestBidderText(), true);
}

function testProductPageHighestBidderNoticeDoesNotSkipNewBid() {
  const statusRegion = createCurrentBidderStatusRegion(1000);
  const api = loadContentForTest(
    '',
    '/jp/auction/x123456789',
    {
      querySelectorAll(selector) {
        if (selector.includes('[role="status"]')) return [statusRegion];
        return [];
      }
    }
  );

  assert.equal(api.hasCurrentHighestBidderNotice(), true);
  assert.equal(api.isHighestBidderText(), false);
}

function testSellerHighestBidderWordsDoNotBecomeCurrentBidderStatus() {
  const api = loadContentForTest(
    '\u5546\u54c1\u8aac\u660e\uff1a\u3042\u306a\u305f\u304c\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u3059\uff01 \u81ea\u52d5\u5165\u672d\u4e0a\u9650 9,075\u5186',
    '/jp/auction/x123456789'
  );

  assert.equal(api.hasCurrentHighestBidderNotice(), false);
  assert.equal(api.extractAutoBidLimit(), 0);
}

function testHiddenHighestBidderRegionDoesNotBecomeCurrentStatus() {
  const statusRegion = createCurrentBidderStatusRegion(38000);
  statusRegion.hidden = true;
  const api = loadContentForTest('', '/jp/auction/1243033921', {
    querySelectorAll(selector) {
      if (selector.includes('[role="status"]')) return [statusRegion];
      return [];
    }
  });

  assert.equal(api.hasCurrentHighestBidderNotice(), false);
  assert.equal(api.extractAutoBidLimit(), 0);
}

function testSellerCompletionInstructionsOnProductPageAreNotBidSuccess() {
  const api = loadContentForTest(
    '\u3054\u5e0c\u671b\u5546\u54c1\u306e\u3054\u843d\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f\u3089\u3001\u843d\u672d\u65e5\u304b\u30894\u65e5\u4ee5\u5185\u306b\u3054\u6ce8\u6587\u306e\u78ba\u5b9a\u51e6\u7406\u3092\u304a\u9858\u3044\u3044\u305f\u3057\u307e\u3059\u3002',
    '/jp/auction/e1236735952'
  );

  assert.equal(api.isHighestBidderText(), false);
}

async function testSellerCompletionInstructionsDoNotShortCircuitBidExecution() {
  const result = await loadAndExecuteBidForTest(
    '\u3054\u5e0c\u671b\u5546\u54c1\u306e\u3054\u843d\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f\u3089\u3001\u843d\u672d\u65e5\u304b\u30894\u65e5\u4ee5\u5185\u306b\u3054\u6ce8\u6587\u306e\u78ba\u5b9a\u51e6\u7406\u3092\u304a\u9858\u3044\u3044\u305f\u3057\u307e\u3059\u3002',
    { maxPrice: 95000, userMaxPrice: 104501, strategy: 'direct', taxType: 'tax_included' },
    '/jp/auction/e1236735952'
  );

  assert.equal(result.success, false);
  assert.equal(result.error, 'bid button not found');
}

function testAcceptedBuyoutTextIsSuccess() {
  const api = loadContentForTest('\u843d\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f', '/jp/auction/b1222222222/bid/done');

  assert.equal(api.isOutbidText(), false);
  assert.equal(api.isHighestBidderText(), true);
}

function testStoreBuyoutThankYouPageIsSuccess() {
  const api = loadContentForTest(
    '\u8cfc\u5165\u5185\u5bb9\u306f\u53d6\u5f15\u30ca\u30d3\u3067\u78ba\u8a8d\u3067\u304d\u307e\u3059',
    '/order/thank-you'
  );

  assert.equal(api.isOutbidText(), false);
  assert.equal(api.isHighestBidderText(), true);
}

function testSuccessTextWinsOverGenericOutbidWords() {
  const api = loadContentForTest('\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f\u3002\u9ad8\u5024\u66f4\u65b0\u306e\u901a\u77e5\u8aac\u660e');

  assert.equal(api.isOutbidText(), false);
  assert.equal(api.isHighestBidderText(), true);
}

function testExplicitOutbidWinsOverBidCompletedText() {
  const api = loadContentForTest('\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f\u3002\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u306f\u3042\u308a\u307e\u305b\u3093\u3002\u9ad8\u5024\u66f4\u65b0');

  assert.equal(api.isOutbidText(), true);
  assert.equal(api.isHighestBidderText(), false);
}

function testProductTitleDoesNotUseYahooPrefix() {
  const api = loadContentForTest('');
  const product = api.extractProductData();

  assert.equal(product.title, '最高級 イタリア製 OLIVER PEOPLES サングラス');
}

function testCurrentPriceUsesProductPageDataBeforeRecommendationText() {
  const api = loadContentForTest('この商品も注目されています 現在33,000円 現在1円', '/jp/auction/g1229909638', {
    scripts: [
      'var pageData = {"items":{"productID":"g1229909638","price":"1","productName":"current product"}};'
    ]
  });

  assert.equal(api.extractCurrentAuctionPrice(), 1);
}

function testProductDataUsesMainSummaryInsteadOfRecommendationPrices() {
  const productMain = createProductMainInfoDom({
    '\u73fe\u5728': '3,000\u5186\uff08\u7a0e 0 \u5186\uff09',
    '\u5373\u6c7a': '3,400\u5186\uff08\u7a0e 0 \u5186\uff09'
  }, '\u672c\u5546\u54c1\u30bf\u30a4\u30c8\u30eb');
  const recommendationPrice = createTestElement('3,200\u5186');
  recommendationPrice.getAttribute = name => name === 'data-price' ? '3200' : '';
  const api = loadContentForTest(
    '\u3053\u306e\u5546\u54c1\u3082\u6ce8\u76ee\u3055\u308c\u3066\u3044\u307e\u3059 \u73fe\u5728 3,200\u5186',
    '/jp/auction/b1193713249',
    {
      querySelector(selector) {
        if (selector === '#itemTitle') return productMain.itemTitle;
        if (selector === '#itemTitle h1') return productMain.title;
        if (selector === '[class*="priceValue"]' || selector === '[class*="currentPrice"]') return recommendationPrice;
        return null;
      },
      querySelectorAll(selector) {
        if (selector === 'script') return [];
        return [];
      }
    }
  );

  const product = api.extractProductData();
  assert.equal(product.title, '\u672c\u5546\u54c1\u30bf\u30a4\u30c8\u30eb');
  assert.equal(product.currentPrice, 3000);
  assert.equal(product.buyoutPrice, 3400);
  assert.equal(api.extractCurrentAuctionPrice(), 3000);
}

function testInstantBuyButtonTextIsRecognized() {
  const api = loadContentForTest('');

  assert.equal(api.isInstantBuyButtonText('今すぐ落札'), true);
  assert.equal(api.isStorePurchaseButtonText('購入手続きへ'), true);
  assert.equal(api.isFinalAgreeButtonText('上記のガイドライン等、情報提供に同意して 落札する'), true);
  assert.equal(api.isConfirmButtonText('確認する'), true);
}

function testBidEntryButtonTextAvoidsHelpLinks() {
  const api = loadContentForTest('');

  assert.equal(api.isBidEntryButtonText('入札について'), false);
  assert.equal(api.isBidEntryButtonText('入札する'), true);
  assert.equal(api.isBidEntryButtonText('値段を上げて入札'), true);
  assert.equal(api.isBidEntryButtonText('今すぐ落札', 'buyout'), true);
  assert.equal(api.isBidEntryButtonText('購入手続きへ', 'buyout'), true);
}

function testProductDataExtractsBuyoutPriceFromPageData() {
  const api = loadContentForTest('', '/jp/auction/b1222222222', {
    scripts: [
      'var pageData = {"items":{"productID":"b1222222222","price":"1200","winPrice":"5600","productName":"buyout product"}};'
    ]
  });
  const product = api.extractProductData();

  assert.equal(product.currentPrice, 1200);
  assert.equal(product.buyoutPrice, 5600);
}

function testProductDataAddsTaxToStoreBuyoutPriceFromPageData() {
  const productMain = createProductMainInfoDom({ '\u73fe\u5728': '275,100\u5186\uff08\u7a0e\u8fbc\uff09' });
  const api = loadContentForTest('\u73fe\u5728 275,100\u5186 \uff08\u7a0e\u8fbc\uff09 \u5373\u6c7a\u4fa1\u683c 250,091\u5186', '/jp/auction/c1234567890', {
    scripts: [
      'var pageData = {"items":{"productID":"c1234567890","price":"250091","winPrice":"250091","productName":"store buyout"}};'
    ],
    querySelector(selector) {
      if (selector === '#itemTitle') return productMain.itemTitle;
      return null;
    }
  });
  const product = api.extractProductData();

  assert.equal(product.taxType, 'tax_included');
  assert.equal(product.buyoutPrice, 275100);
}

function testProductDataRoundsUpTaxIncludedStoreBuyoutPriceFromPageData() {
  const productMain = createProductMainInfoDom({ '\u73fe\u5728': '3,142\u5186\uff08\u7a0e\u8fbc\uff09' });
  const api = loadContentForTest('\u73fe\u5728 3,142\u5186 \uff08\u7a0e\u8fbc\uff09 \u8cfc\u5165\u624b\u7d9a\u304d\u3078', '/jp/auction/u1051658399', {
    scripts: [
      'var pageData = {"items":{"productID":"u1051658399","price":"2856","winPrice":"2856","productName":"store buyout"}};'
    ],
    querySelector(selector) {
      if (selector === '#itemTitle') return productMain.itemTitle;
      return null;
    }
  });
  const product = api.extractProductData();

  assert.equal(product.taxType, 'tax_included');
  assert.equal(product.buyoutPrice, 3142);
}

function testProductDataPrefersPageDataProductName() {
  const api = loadContentForTest('', '/jp/auction/v1184829642', {
    scripts: [
      'var pageData = {"items":{"productID":"v1184829642","price":"2237","productName":"新品 ニニ・ロッソ リチャード・クレイダーマン レイモン・ルフェーブル 日本のメロディー CD2枚組"}};'
    ]
  });
  const product = api.extractProductData();

  assert.equal(product.title, '新品 ニニ・ロッソ リチャード・クレイダーマン レイモン・ルフェーブル 日本のメロディー CD2枚組');
}

function testProductDataExtractsTaxType() {
  const productMain = createProductMainInfoDom({ '\u73fe\u5728': '1,000\u5186\uff08\u7a0e\u8fbc\uff09' });
  const api = loadContentForTest('現在 1,000円 （税込）', '/jp/auction/x123456789', {
    querySelector(selector) {
      if (selector === '#itemTitle') return productMain.itemTitle;
      return null;
    }
  });
  const product = api.extractProductData();

  assert.equal(product.taxType, 'tax_included');
}

function testProductDataExtractsShippingFeeText() {
  const postage = createTestElement('送料 290円');
  const api = loadContentForTest('送料 290円', '/jp/auction/x1234567890', {
    querySelector(selector) {
      if (selector === '#itemPostage') return postage;
      return null;
    }
  });

  const product = api.extractProductData();
  assert.equal(product.shippingFeeText, '290円');
}

function testProductDataPrefersRenderedShippingAmount() {
  const api = loadContentForTest('現在 6,800円 送料 大阪府は1,350円（税込） 配送方法：ヤマト運輸', '/jp/auction/1230841006');

  const product = api.extractProductData();

  assert.equal(product.shippingFeeText, '1350円');
}

function testProductDataPrefersCashOnDeliveryOverBidderPays() {
  const api = loadContentForTest('送料 着払い 落札者負担', '/jp/auction/b1227905707');

  const product = api.extractProductData();

  assert.equal(product.shippingFeeText, '着払い');
}

function testProductDataExtractsFreeShippingFromNextData() {
  const nextData = createTestElement(JSON.stringify({
    props: {
      pageProps: {
        initialState: {
          item: {
            detail: {
              item: {
                chargeForShipping: 'seller'
              }
            }
          }
        }
      }
    }
  }));
  const api = loadContentForTest('現在 6,000円 送料 おすすめ 送料無料', '/jp/auction/j1231001710', {
    querySelector(selector) {
      if (selector === 'script#__NEXT_DATA__') return nextData;
      return null;
    }
  });

  const product = api.extractProductData();

  assert.equal(product.shippingFeeText, '無料');
}

function testProductDataRecognizesStructuredArrivalShipping() {
  for (const [item, expected] of [
    [{ shippingInput: 'ARRIVAL' }, '着払い'],
    [{ shippingInput: ' arrival ' }, '着払い'],
    [{ shippingUlt: { shippingInputCode: 'arrival' } }, '着払い'],
    [{ shippingInput: 'NOT_ARRIVAL', descriptionHtml: 'ARRIVAL 着払い不可' }, '落札者負担']
  ]) {
    const nextData = createTestElement(JSON.stringify({
      props: { pageProps: { initialState: { item: { detail: { item: { chargeForShipping: 'winner', ...item } } } } } }
    }));
    const api = loadContentForTest('送料 おすすめ商品', '/jp/auction/r1243992660', {
      querySelector(selector) {
        if (selector === 'script#__NEXT_DATA__') return nextData;
        if (selector === '#itemPostage') return createTestElement('送料');
        return null;
      }
    });
    assert.equal(api.extractProductData().shippingFeeText, expected);
  }
}

function testArrivalFixPreservesOtherProductShipping() {
  for (const [item, postage, expected] of [
    [{ chargeForShipping: 'winner' }, '送料600円 着払い不可', '600円'],
    [{ chargeForShipping: 'seller' }, '送料', '無料'],
    [{ chargeForShipping: 'seller', shippingInput: 'ARRIVAL' }, '送料', '無料'],
    [{ chargeForShipping: 'winner', shippingInput: '取引ナビ開始時に入力', descriptionHtml: '送料600円 着払い不可 ARRIVAL' }, '送料', '落札者負担'],
    [{ chargeForShipping: 'winner', shippingInput: 'PREPAY' }, '送料430円', '430円'],
    [{}, '送料0円', '0円'],
    [{}, '送料 無料', '無料'],
    [{ chargeForShipping: 'winner' }, '送料 着払い', '着払い']
  ]) {
    const nextData = createTestElement(JSON.stringify({ props: { pageProps: { initialState: { item: { detail: { item } } } } } }));
    const api = loadContentForTest('送料 おすすめ商品', '/jp/auction/x1234567890', {
      querySelector(selector) {
        if (selector === 'script#__NEXT_DATA__') return nextData;
        if (selector === '#itemPostage') return createTestElement(postage);
        return null;
      }
    });
    assert.equal(api.extractProductData().shippingFeeText, expected);
  }
}

function testProductDataDoesNotUseRecommendationFreeShippingForBidderPays() {
  const nextData = createTestElement(JSON.stringify({
    props: {
      pageProps: {
        initialState: {
          item: {
            detail: {
              item: {
                chargeForShipping: 'winner',
                shippingInput: '取引ナビ開始時に入力'
              }
            }
          }
        }
      }
    }
  }));
  const api = loadContentForTest('現在 3,300円 送料 おすすめ 送料無料', '/jp/auction/j1230730561', {
    querySelector(selector) {
      if (selector === 'script#__NEXT_DATA__') return nextData;
      return null;
    }
  });

  const product = api.extractProductData();

  assert.equal(product.shippingFeeText, '落札者負担');
}

function testProductDataDoesNotUseUnavailableCashOnDeliveryDescription() {
  const nextData = createTestElement(JSON.stringify({
    props: {
      pageProps: {
        initialState: {
          item: {
            detail: {
              item: {
                chargeForShipping: 'winner',
                descriptionHtml: '※着払い、代引きは不可でございます。ご了承下さいませ。'
              }
            }
          }
        }
      }
    }
  }));
  const api = loadContentForTest('現在 1円 送料 送料情報の取得に失敗しました', '/jp/auction/x1231101693', {
    querySelector(selector) {
      if (selector === 'script#__NEXT_DATA__') return nextData;
      return null;
    }
  });

  const product = api.extractProductData();

  assert.equal(product.shippingFeeText, '落札者負担');
}

function testProductDataPrefersTaxZeroWhenBothTaxLabelsExist() {
  const api = loadContentForTest('現在 110円 （税0円） 送料説明 （税込）');
  const product = api.extractProductData();

  assert.equal(product.taxType, 'tax_zero');
}

function testProductDataDoesNotUseBodyDateAsEndTime() {
  const api = loadContentForTest('出品日時 2026-06-04 18:00:00 現在 1,300円', '/jp/auction/r1232049114');
  const product = api.extractProductData();

  assert.equal(product.endTime, '');
}

function testProductDataExtractsExplicitEndTime() {
  const api = loadContentForTest('', '/jp/auction/r1232049114', {
    querySelector(selector) {
      if (selector === '[itemprop="endDate"][content], meta[property="product:expiration_time"][content]') {
        return { content: '2026-06-04T22:00:00+09:00' };
      }
      return null;
    }
  });
  const product = api.extractProductData();

  assert.equal(product.endTime, '2026-06-04T22:00:00+09:00');
}

function testTaxIncludedBidPriceForMultiBidIncrement() {
  const api = loadContentForTest('');

  assert.equal(api.getTaxIncludedBidPrice(5000, 'tax_included'), 5500);
  assert.equal(api.getTaxIncludedBidPrice(9, 'tax_included'), 9);
  assert.equal(api.getTaxIncludedBidPrice(5500, 'tax_zero'), 5500);
  assert.equal(api.getYahooMinBidIncrement(999), 10);
  assert.equal(api.getYahooMinBidIncrement(1000), 100);
  assert.equal(api.getYahooMinBidIncrement(5000), 250);
}

function testBidLimitRejectsTaxTotalAboveUserMax() {
  const api = loadContentForTest('');
  const result = api.validateUserMaxBidLimit(5600, 5000, 5500, 'tax_included');

  assert.equal(result.success, false);
  assert.equal(result.currentPrice, 5600);
  assert.equal(result.maxPrice, 5500);
}

function testBidLimitRejectsPlannedStoreBidAboveUserMax() {
  const api = loadContentForTest('');
  const result = api.validateUserMaxBidLimit(5400, 5100, 5500, 'tax_included');

  assert.equal(result.success, false);
  assert.equal(result.currentPrice, 5610);
  assert.equal(result.maxPrice, 5500);
}

function testBidLimitAllowsPlannedPersonalBidAtUserMax() {
  const api = loadContentForTest('');
  const result = api.validateUserMaxBidLimit(0, 5500, 5500, 'tax_zero');

  assert.equal(result, null);
}

function testMultiBidCapsToMaxWhenNormalIncrementExceedsMaxButMaxIsValid() {
  const api = loadContentForTest('');
  const result = api.resolveMultiBidNextBidPrice({
    currentPrice: 26000,
    maxPrice: 30000,
    userMaxPrice: 30000,
    increment: 5000,
    taxType: 'tax_zero'
  });

  assert.equal(result.success, true);
  assert.equal(result.bidPrice, 30000);
  assert.equal(result.cappedToMax, true);
  assert.equal(result.minIncrement, 500);
}

function testMultiBidFailsWhenMaxPriceCannotMeetYahooMinIncrement() {
  const api = loadContentForTest('');
  const result = api.resolveMultiBidNextBidPrice({
    currentPrice: 29600,
    maxPrice: 30000,
    userMaxPrice: 30000,
    increment: 1000,
    taxType: 'tax_zero'
  });

  assert.equal(result.success, false);
  assert.equal(result.currentPrice, 30600);
  assert.equal(result.maxPrice, 30000);
}

function testMultiBidCapsToMaxWhenNextNormalBidWouldLeaveOneMinimumStep() {
  const api = loadContentForTest('');
  const result = api.resolveMultiBidNextBidPrice({
    currentPrice: 28100,
    maxPrice: 30000,
    userMaxPrice: 30000,
    increment: 1000,
    taxType: 'tax_zero'
  });

  assert.equal(result.success, true);
  assert.equal(result.bidPrice, 30000);
  assert.equal(result.cappedToMax, true);
}

function testMultiBidDoesNotCapWhenNearCeilingEqualsMax() {
  const api = loadContentForTest('');
  const result = api.resolveMultiBidNextBidPrice({
    currentPrice: 28000,
    maxPrice: 30000,
    userMaxPrice: 30000,
    increment: 1000,
    taxType: 'tax_zero'
  });

  assert.equal(result.success, true);
  assert.equal(result.bidPrice, 29000);
  assert.equal(result.cappedToMax, undefined);
}

function testMultiBidUsesThreeStageFirstTargetForLowCurrentPrice() {
  const api = loadContentForTest('');
  const result = api.resolveMultiBidNextBidPrice({
    currentPrice: 1,
    maxPrice: 10000,
    userMaxPrice: 10000,
    increment: 250,
    taxType: 'tax_zero'
  });

  assert.equal(result.success, true);
  assert.equal(result.bidPrice, 5000);
}

function testMultiBidUsesFiveStepMiddleRange() {
  const api = loadContentForTest('');
  const result = api.resolveMultiBidNextBidPrice({
    currentPrice: 5000,
    maxPrice: 10000,
    userMaxPrice: 10000,
    increment: 250,
    taxType: 'tax_zero'
  });

  assert.equal(result.success, true);
  assert.equal(result.bidPrice, 5500);
}

function testMultiBidRebalancesShortMiddleRange() {
  const api = loadContentForTest('');
  const result = api.resolveMultiBidNextBidPrice({
    currentPrice: 3100,
    maxPrice: 6200,
    userMaxPrice: 6200,
    increment: 250,
    taxType: 'tax_zero'
  });

  assert.equal(result.success, true);
  assert.equal(result.bidPrice, 3400);
}

function testMultiBidUsesFixedIncrementInFinalReserveRange() {
  const api = loadContentForTest('');
  const result = api.resolveMultiBidNextBidPrice({
    currentPrice: 8000,
    maxPrice: 10000,
    userMaxPrice: 10000,
    increment: 250,
    taxType: 'tax_zero'
  });

  assert.equal(result.success, true);
  assert.equal(result.bidPrice, 8250);
}

function testInferCurrentPriceFromYahooDefaultBidPrice() {
  const api = loadContentForTest('');

  assert.equal(api.inferCurrentPriceFromYahooDefaultBidPrice(1700), 1600);
  assert.equal(api.inferCurrentPriceFromYahooDefaultBidPrice(5500), 5250);
  assert.equal(api.inferCurrentPriceFromYahooDefaultBidPrice(7000), 6750);
  assert.equal(api.inferCurrentPriceFromYahooDefaultBidPrice(5000), 4900);
  assert.equal(api.inferCurrentPriceFromYahooDefaultBidPrice(10000), 9750);
}

function testPlainBidEntryIsNotFinalAgree() {
  const api = loadContentForTest('');

  assert.equal(api.isFinalAgreeButtonText('\u5165\u672d\u3059\u308b'), false);
  assert.equal(api.isFinalAgreeButtonText('\u4e0a\u8a18\u306e\u30ac\u30a4\u30c9\u30e9\u30a4\u30f3\u7b49\u3001\u60c5\u5831\u63d0\u4f9b\u306b\u540c\u610f\u3057\u3066 \u5165\u672d\u3059\u308b'), true);
}

function testExtractTaxIncludedTotal() {
  const bidRegion = createBidActionRegion('\u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 1,250\u5186 \u78ba\u8a8d\u3059\u308b');
  const api = loadContentForTest('\u304a\u3059\u3059\u3081\u5546\u54c1 \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 9,075\u5186 \u78ba\u8a8d\u3059\u308b', '/jp/auction/x123456789/bid', {
    querySelectorAll(selector) {
      if (selector.includes('form[action*="bid" i]')) return [bidRegion];
      return [];
    }
  });

  assert.equal(api.extractTaxIncludedTotal(), 1250);
}

function testMultiBidInputPageDetection() {
  const bidRegion = createBidActionRegion('\u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 1,250\u5186 \u78ba\u8a8d\u3059\u308b');
  const api = loadContentForTest('', '/jp/auction/x123456789/bid', {
    querySelectorAll(selector) {
      if (selector.includes('form[action*="bid" i]')) return [bidRegion];
      return [];
    }
  });

  assert.equal(api.isBidInputPage(), true);
}

function testBidTotalsIgnoreRecommendationTextWithoutBidRegion() {
  const api = loadContentForTest(
    '\u304a\u3059\u3059\u3081\u5546\u54c1 \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 9,075\u5186 \u78ba\u8a8d\u3059\u308b',
    '/jp/auction/d1237049950'
  );

  assert.equal(api.extractTaxIncludedTotal(), 0);
  assert.equal(api.isBidInputPage(), false);
}

function testProductHighestBidderNoticeDetection() {
  const statusRegion = createCurrentBidderStatusRegion(1000);
  const api = loadContentForTest('', '/jp/auction/x123456789', {
    querySelectorAll(selector) {
      if (selector.includes('[role="status"]')) return [statusRegion];
      return [];
    }
  });

  assert.equal(api.hasCurrentHighestBidderNotice(), true);
}

function testExtractAutoBidLimit() {
  const statusRegion = createCurrentBidderStatusRegion(1000);
  const api = loadContentForTest('', '/jp/auction/x123456789', {
    querySelectorAll(selector) {
      if (selector.includes('[role="status"]')) return [statusRegion];
      return [];
    }
  });

  assert.equal(api.extractAutoBidLimit(), 1000);
}

async function testMultiBidStopsWhenHighestAutoBidLimitReachedMax() {
  const bidEntryButton = createTestElement('\u5165\u672d\u3059\u308b');
  const statusRegion = createCurrentBidderStatusRegion(8000);
  const bodyText = [
    '\u3042\u306a\u305f\u304c\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u3059\uff01',
    '\u81ea\u52d5\u5165\u672d\u4e0a\u9650 8,000\u5186',
    '\u73fe\u5728 8,800\u5186\uff08\u7a0e\u8fbc\uff09',
    '\u304a\u3059\u3059\u3081\u5546\u54c1 \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 9,075\u5186 \u78ba\u8a8d\u3059\u308b'
  ].join(' ');
  const api = loadContentForTest(bodyText, '/jp/auction/d1237049950', {
    querySelectorAll(selector) {
      if (selector.includes('[role="status"]')) return [statusRegion];
      if (selector === 'script') {
        return [{ textContent: 'var pageData = {"items":{"productID":"d1237049950","price":"8000"}};' }];
      }
      if (selector.includes('button') || selector === 'body *') return [bidEntryButton];
      return [];
    }
  });

  const result = await api.executeBidV3(8000, {
    maxPrice: 8000,
    currentPrice: 8000,
    userMaxPrice: 8800,
    strategy: 'multi_bid',
    taxType: 'tax_included',
    multiBidIncrement: 250
  });

  assert.equal(result.success, true);
  assert.equal(result.noBid, true);
  assert.equal(result.closeTab, true);
  assert.equal(result.stage, 'multi-max-already-set');
  assert.equal(result.autoBidLimit, 8000);
  assert.equal(bidEntryButton.clicked, false);
}

async function testTimedBidStrategiesStopWhenHighestAutoBidLimitReachedMax() {
  for (const strategy of ['1min', '2min', '5min', '10min']) {
    const bidEntryButton = createTestElement('\u5165\u672d\u3059\u308b');
    const statusRegion = createCurrentBidderStatusRegion(8000);
    const bodyText = [
      '\u3042\u306a\u305f\u304c\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u3059\uff01',
      '\u81ea\u52d5\u5165\u672d\u4e0a\u9650 8,000\u5186',
      '\u73fe\u5728 8,800\u5186\uff08\u7a0e\u8fbc\uff09',
      '\u304a\u3059\u3059\u3081\u5546\u54c1 \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 9,075\u5186 \u78ba\u8a8d\u3059\u308b'
    ].join(' ');
    const api = loadContentForTest(bodyText, '/jp/auction/d1237049950', {
      querySelectorAll(selector) {
        if (selector.includes('[role="status"]')) return [statusRegion];
        if (selector === 'script') {
          return [{ textContent: 'var pageData = {"items":{"productID":"d1237049950","price":"8000"}};' }];
        }
        if (selector.includes('button') || selector === 'body *') return [bidEntryButton];
        return [];
      }
    });

    const result = await api.executeBidV3(8000, {
      maxPrice: 8000,
      currentPrice: 8000,
      userMaxPrice: 8800,
      strategy,
      taxType: 'tax_included'
    });

    assert.equal(result.success, true, strategy);
    assert.equal(result.noBid, true, strategy);
    assert.equal(result.closeTab, true, strategy);
    assert.equal(result.stage, 'timed-max-already-set', strategy);
    assert.equal(result.autoBidLimit, 8000, strategy);
    assert.equal(bidEntryButton.clicked, false, strategy);
  }
}

async function testTimedBidStillRaisesLimitWhenHighestAutoBidLimitIsBelowTaskMax() {
  const statusRegion = createCurrentBidderStatusRegion(7500);
  const result = await loadAndExecuteBidForTest(
    '\u3042\u306a\u305f\u304c\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u3059\uff01 \u81ea\u52d5\u5165\u672d\u4e0a\u9650 7,500\u5186 \u73fe\u5728 7,700\u5186',
    { maxPrice: 8000, currentPrice: 7000, userMaxPrice: 8000, strategy: '5min' },
    '/jp/auction/d1237049950',
    {
      querySelectorAll(selector) {
        if (selector.includes('[role="status"]')) return [statusRegion];
        return [];
      }
    }
  );

  assert.equal(result.success, false);
  assert.match(String(result.error || ''), /bid button not found/);
  assert.notEqual(result.stage, 'timed-max-already-set');
}

async function testDirectBidSubmitsWhenHighestAutoBidLimitDiffers() {
  const statusRegion = createCurrentBidderStatusRegion(1000);
  for (const target of [900, 1100]) {
    const input = createTestElement('');
    input.name = 'bid';
    const confirm = createTestElement('確認する');
    const api = loadContentForTest('現在 510円', '/jp/auction/x123456789', {
      querySelector(selector) {
        return selector === 'input[name="bid"]' ? input : null;
      },
      querySelectorAll(selector) {
        if (selector.includes('[role="status"]')) return [statusRegion];
        if (selector.includes('button')) return [confirm];
        return [];
      }
    });
    const result = await api.executeBidV3(target, { strategy: 'direct', productType: 'normal', bidMode: 'bid' });
    assert.equal(result.stage, 'confirm-clicked');
    assert.equal(input.value, String(target));
    assert.equal(confirm.clicked, true);
  }
}

async function testDirectNormalBidAlreadyHighestBeforeReadingNextBidTotal() {
  const statusRegion = createCurrentBidderStatusRegion(300);
  const bidEntryButton = createTestElement('入札する');
  const form = createTestElement('税込合計金額 310円 確認する');
  const api = loadContentForTest('あなたが最高額入札者です！ 自動入札上限 300円 現在 300円（税0円）', '/jp/auction/v1245429643', {
    querySelectorAll(selector) {
      if (selector.includes('[role="status"]')) return [statusRegion];
      if (selector.includes('form[action*="bid"')) return [form];
      if (selector.includes('button')) return [bidEntryButton];
      return [];
    }
  });
  const result = await api.executeBidV3(300, { currentPrice: 300, userMaxPrice: 300, strategy: 'direct', bidMode: 'bid', productType: 'normal', taxType: 'tax_zero' });
  assert.equal(result.success, true);
  assert.equal(result.noBid, true);
  assert.equal(result.closeTab, true);
  assert.equal(result.bidPrice, 300);
  assert.equal(result.stage, 'direct-max-already-set');
  assert.notEqual(result.noStatus, true, 'use the normal success writeback');
  assert.equal(bidEntryButton.clicked, false);
}

async function testDirectBidOutsideAlreadyHighestRuleKeepsOriginalValidation() {
  for (const scenario of [
    { limit: 290, highest: true, productType: 'normal', bidMode: 'bid' },
    { limit: 300, highest: false, productType: 'normal', bidMode: 'bid' },
    { limit: 0, highest: true, productType: 'normal', bidMode: 'bid' },
    { limit: 300, highest: true, productType: 'store', bidMode: 'bid' },
    { limit: 300, highest: true, productType: 'normal', bidMode: 'buyout' }
  ]) {
    const statusRegion = createCurrentBidderStatusRegion(scenario.limit);
    const form = createTestElement('税込合計金額 310円 確認する');
    const api = loadContentForTest('現在 300円（税0円）', '/jp/auction/v1245429643', {
      querySelectorAll(selector) {
        if (selector.includes('[role="status"]')) return scenario.highest ? [statusRegion] : [];
        if (selector.includes('form[action*="bid"')) return [form];
        return [];
      }
    });
    const result = await api.executeBidV3(300, { currentPrice: 300, userMaxPrice: 300, strategy: 'direct', taxType: 'tax_zero', productType: scenario.productType, bidMode: scenario.bidMode });
    assert.equal(result.success, false, JSON.stringify(scenario));
    assert.notEqual(result.stage, 'direct-max-already-set');
    assert.match(result.error, scenario.bidMode === 'buyout' ? /buyout button not found/ : /tax included total 310/);
  }
}

async function testDirectBidWaitsForConfirmButtonEnabledAfterInput() {
  const bodyText = '\u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 1,000\u5186 \u78ba\u8a8d\u3059\u308b';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  attachBidActionRegion(priceInput, () => bodyText);
  const confirmButton = createTestElement('\u78ba\u8a8d\u3059\u308b');
  confirmButton.disabled = true;
  priceInput.onDispatch = event => {
    if (event.type === 'input') {
      setTimeout(() => {
        confirmButton.disabled = false;
      }, 20);
    }
  };

  const api = loadContentForTest(bodyText, '/jp/auction/x123456789/bid', {
    querySelector(selector) {
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector.includes('button')) return [confirmButton];
      if (selector === 'body *') return [confirmButton];
      return [];
    }
  });

  const result = await api.executeBidV3(1000, { maxPrice: 1000, strategy: 'direct' });

  assert.equal(result.success, true);
  assert.equal(result.pendingFinal, true);
  assert.equal(result.stage, 'confirm-clicked');
  assert.equal(confirmButton.clicked, true);
}

async function testDirectBidDoesNotClickAuctionLinkWhenLookingForConfirm() {
  const bodyText = '\u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 1,000\u5186 \u78ba\u8a8d\u3059\u308b';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  attachBidActionRegion(priceInput, () => bodyText);
  const otherAuctionLink = createTestAnchor('\u78ba\u8a8d', 'https://auctions.yahoo.co.jp/jp/auction/v1230349098');
  const confirmButton = createTestElement('\u78ba\u8a8d\u3059\u308b');

  const api = loadContentForTest(bodyText, '/jp/auction/x1230699905/bid', {
    querySelector(selector) {
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector.includes('button')) return [otherAuctionLink, confirmButton];
      if (selector === 'body *') return [otherAuctionLink, confirmButton];
      return [];
    }
  });

  const result = await api.executeBidV3(2450, { maxPrice: 2450, strategy: 'direct' });

  assert.equal(result.success, true);
  assert.equal(result.pendingFinal, true);
  assert.equal(otherAuctionLink.clicked, false);
  assert.equal(confirmButton.clicked, true);
}

async function testDirectBidClicksConfirmInsideBidModalOnly() {
  const bodyText = '\u5165\u672d \u5165\u672d\u984d \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 1,100\u5186 \u3053\u306e\u5546\u54c1\u3082\u6ce8\u76ee\u3055\u308c\u3066\u3044\u307e\u3059 \u78ba\u8a8d\u3059\u308b';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  attachBidActionRegion(priceInput, () => bodyText);
  const modalConfirmButton = createTestElement('\u78ba\u8a8d\u3059\u308b');
  const recommendationButton = createTestElement('\u78ba\u8a8d\u3059\u308b');
  const bidModal = createTestElement('\u5165\u672d \u5165\u672d\u984d \u78ba\u8a8d\u3059\u308b');
  bidModal.querySelectorAll = selector => {
    if (selector.includes('button') || selector.includes('a')) return [modalConfirmButton];
    return [];
  };
  modalConfirmButton.closest = selector => selector.includes('role') || selector.includes('dialog') ? bidModal : null;
  recommendationButton.closest = () => null;

  const api = loadContentForTest(bodyText, '/jp/auction/x1230699905/bid', {
    querySelector(selector) {
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === '[role="dialog"], [aria-modal="true"], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]') return [bidModal];
      if (selector.includes('button')) return [recommendationButton, modalConfirmButton];
      if (selector === 'body *') return [recommendationButton, modalConfirmButton];
      return [];
    }
  });

  const result = await api.executeBidV3(1100, { maxPrice: 1100, strategy: 'direct' });

  assert.equal(result.success, true);
  assert.equal(result.pendingFinal, true);
  assert.equal(modalConfirmButton.clicked, true);
  assert.equal(recommendationButton.clicked, false);
}

async function testDirectBidSubmitConfirmRequestsFormSubmit() {
  const bodyText = '\u5165\u672d \u5165\u672d\u984d \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 1,100\u5186 \u78ba\u8a8d\u3059\u308b';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  attachBidActionRegion(priceInput, () => bodyText);
  const confirmButton = createTestElement('\u78ba\u8a8d\u3059\u308b');
  confirmButton.type = 'submit';
  const form = {
    submittedWith: null,
    requestSubmit(button) {
      this.submittedWith = button;
    }
  };
  const bidModal = createTestElement('\u5165\u672d \u5165\u672d\u984d \u78ba\u8a8d\u3059\u308b');
  bidModal.querySelectorAll = selector => {
    if (selector.includes('button') || selector.includes('input')) return [confirmButton];
    return [];
  };
  confirmButton.closest = selector => {
    if (selector === 'form') return form;
    if (selector.includes('role') || selector.includes('dialog')) return bidModal;
    return null;
  };

  const api = loadContentForTest(bodyText, '/jp/auction/x1230699905/bid', {
    querySelector(selector) {
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === '[role="dialog"], [aria-modal="true"], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]') return [bidModal];
      if (selector.includes('button') || selector.includes('input')) return [confirmButton];
      if (selector === 'body *') return [confirmButton];
      return [];
    }
  });

  const result = await api.executeBidV3(1100, { maxPrice: 1100, strategy: 'direct' });

  assert.equal(result.success, true);
  assert.equal(result.pendingFinal, true);
  assert.equal(form.submittedWith, confirmButton);
}

async function testDirectBidFinalConfirmUsesShortOutcomeWait() {
  let now = 0;
  const waits = [];
  const finalAgreeButton = createTestElement('\u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048 \u5165\u672d\u3059\u308b');

  const fakeDate = class extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  };

  const api = loadContentForTest('\u5165\u672d\u5185\u5bb9\u306e\u78ba\u8a8d \u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048 \u5165\u672d\u3059\u308b', '/jp/auction/x1230699905/bid/confirm', {
    Date: fakeDate,
    setTimeout(fn, ms) {
      waits.push(ms);
      now += ms;
      fn();
      return 1;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector.includes('button') || selector.includes('a')) return [finalAgreeButton];
      if (selector === 'body *') return [finalAgreeButton];
      return [];
    }
  });

  const result = await api.executeBidV3(400, { maxPrice: 400, strategy: 'direct', bidMode: 'bid' });

  assert.equal(finalAgreeButton.clicked, true);
  assert.equal(result.success, false);
  assert.match(result.error, /bid result confirmation timeout/);
  assert.equal(now, 3000);
  assert.ok(waits.length <= 6);
}

async function testFinalBidAcceptsCurrentHighestStatusDespiteStaleRebidText() {
  let stage = 'confirm';
  const finalAgreeButton = createTestElement('\u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048 \u5165\u672d\u3059\u308b');
  const statusRegion = createCurrentBidderStatusRegion(38000);
  finalAgreeButton.click = () => {
    finalAgreeButton.clicked = true;
    stage = 'done';
  };

  const api = loadContentForTest('', '/jp/auction/1243033921/bid/confirm', {
    getBodyText: () => stage === 'confirm'
      ? '\u5165\u672d\u5185\u5bb9\u306e\u78ba\u8a8d \u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048 \u5165\u672d\u3059\u308b'
      : '\u3042\u306a\u305f\u304c\u6700\u9ad8\u984d\u5165\u672d\u8005\u3067\u3059\uff01 \u81ea\u52d5\u5165\u672d\u4e0a\u9650 38,000\u5186 \u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059',
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector.includes('[role="status"]')) return stage === 'done' ? [statusRegion] : [];
      if (selector.includes('button') || selector.includes('a')) return stage === 'confirm' ? [finalAgreeButton] : [];
      if (selector === 'body *') return stage === 'confirm' ? [finalAgreeButton] : [];
      return [];
    }
  });

  const result = await api.executeBidV3(38000, { maxPrice: 38000, strategy: 'direct', bidMode: 'bid' });

  assert.equal(finalAgreeButton.clicked, true);
  assert.equal(result.success, true);
  assert.notEqual(result.rebidRequired, true);
}

async function testBuyoutClicksInstantBuyThenFinalAgree() {
  let stage = 'product';
  const instantBuyButton = createTestElement('\u4eca\u3059\u3050\u843d\u672d');
  const finalAgreeButton = createTestElement('\u4e0a\u8a18\u306e\u30ac\u30a4\u30c9\u30e9\u30a4\u30f3\u7b49\u306b\u540c\u610f\u3057\u3066 \u843d\u672d\u3059\u308b');
  instantBuyButton.click = () => {
    instantBuyButton.clicked = true;
    stage = 'confirm';
  };
  finalAgreeButton.click = () => {
    finalAgreeButton.clicked = true;
    stage = 'done';
  };

  const api = loadContentForTest('', '/jp/auction/t1204059533', {
    getPathname: () => {
      if (stage === 'product') return '/jp/auction/t1204059533';
      if (stage === 'confirm') return '/jp/auction/t1204059533/bid/confirm';
      return '/jp/auction/t1204059533/bid/done';
    },
    getBodyText: () => {
      if (stage === 'product') return '\u73fe\u5728 2,800\u5186 \u4eca\u3059\u3050\u843d\u672d';
      if (stage === 'confirm') return '\u843d\u672d\u78ba\u8a8d \u4e0a\u8a18\u306e\u30ac\u30a4\u30c9\u30e9\u30a4\u30f3\u7b49\u306b\u540c\u610f\u3057\u3066 \u843d\u672d\u3059\u308b';
      return '\u843d\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
    },
    scripts: [
      'var pageData = {"items":{"productID":"t1204059533","price":"2800","winPrice":"2800","productName":"buyout only product"}};'
    ],
    querySelectorAll(selector) {
      if (selector === 'script') return [
        { textContent: 'var pageData = {"items":{"productID":"t1204059533","price":"2800","winPrice":"2800","productName":"buyout only product"}};' }
      ];
      if (selector.includes('button') || selector === 'body *') {
        if (stage === 'product') return [instantBuyButton];
        if (stage === 'confirm') return [finalAgreeButton];
      }
      return [];
    }
  });

  const result = await api.executeBidV3(2800, {
    maxPrice: 2800,
    userMaxPrice: 2800,
    bidMode: 'buyout',
    strategy: 'direct'
  });

  assert.equal(result.success, true);
  assert.equal(instantBuyButton.clicked, true);
  assert.equal(finalAgreeButton.clicked, true);
  assert.notEqual(result.error, 'buyout button not found');
}

async function testStoreBuyoutClicksPurchaseFlow() {
  let stage = 'product';
  const purchaseButton = createTestElement('\u8cfc\u5165\u624b\u7d9a\u304d\u3078');
  const bulkCheckbox = createTestElement('');
  const instantBuyButton = createTestElement('\u4eca\u3059\u3050\u843d\u672d\u3059\u308b');
  const finalAgreeButton = createTestElement('\u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u843d\u672d\u3059\u308b');

  purchaseButton.click = () => {
    purchaseButton.clicked = true;
    stage = 'confirm';
  };
  bulkCheckbox.click = () => {
    bulkCheckbox.clicked = true;
    bulkCheckbox.checked = true;
  };
  instantBuyButton.click = () => {
    instantBuyButton.clicked = true;
    stage = 'modal';
  };
  finalAgreeButton.click = () => {
    finalAgreeButton.clicked = true;
    stage = 'success';
  };

  const api = loadContentForTest('', '/jp/auction/v1184829642', {
    getPathname: () => {
      if (stage === 'product') return '/jp/auction/v1184829642';
      if (stage === 'success') return '/order/thank-you';
      return '/order/confirm';
    },
    getBodyText: () => {
      if (stage === 'product') return '\u4fa1\u683c 2,460\u5186\uff08\u7a0e\u8fbc\uff09 \u8cfc\u5165\u624b\u7d9a\u304d\u3078';
      if (stage === 'confirm') return '\u8cfc\u5165\u5185\u5bb9\u306e\u78ba\u8a8d \u3053\u306e\u51fa\u54c1\u8005\u306e\u4ed6\u306e\u5546\u54c1\u3068\u307e\u3068\u3081\u3066\u8cfc\u5165\u3059\u308b \u4eca\u3059\u3050\u843d\u672d\u3059\u308b';
      if (stage === 'modal') return '\u78ba\u8a8d \u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u843d\u672d\u3059\u308b';
      return '\u3053\u306e\u5546\u54c1\u3092\u843d\u672d\u3057\u307e\u3057\u305f\u304c\u3001\u307e\u3060\u8cfc\u5165\u624b\u7d9a\u304d\u304c\u5b8c\u4e86\u3057\u3066\u3044\u307e\u305b\u3093\u3002 \u8cfc\u5165\u624b\u7d9a\u304d\u3092\u884c\u3046';
    },
    querySelectorAll(selector) {
      if (selector === 'script') {
        return stage === 'product'
          ? [{ textContent: 'var pageData = {"items":{"productID":"v1184829642","price":"2237","winPrice":"2237","productName":"store buyout"}};' }]
          : [];
      }
      if (selector === 'input[type="checkbox"], [role="checkbox"]') {
        return stage === 'confirm' ? [bulkCheckbox] : [];
      }
      if (selector.includes('button') || selector === 'body *') {
        if (stage === 'product') return [purchaseButton];
        if (stage === 'confirm') return [bulkCheckbox, instantBuyButton];
        if (stage === 'modal') return [finalAgreeButton];
      }
      return [];
    }
  });

  const result = await api.executeBidV3(2237, {
    maxPrice: 2237,
    userMaxPrice: 2460,
    bidMode: 'buyout',
    taxType: 'tax_included',
    strategy: 'direct'
  });

  assert.equal(result.success, true);
  assert.equal(purchaseButton.clicked, true);
  assert.equal(bulkCheckbox.clicked, true);
  assert.equal(instantBuyButton.clicked, true);
  assert.equal(finalAgreeButton.clicked, true);
}

async function testStoreBuyoutIgnoresPriceInputAndClicksPurchaseButton() {
  let stage = 'product';
  const purchaseButton = createTestElement('\u8cfc\u5165\u624b\u7d9a\u304d\u3078');
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  priceInput.value = '';
  purchaseButton.click = () => {
    purchaseButton.clicked = true;
    stage = 'next';
  };

  const api = loadContentForTest('', '/jp/auction/q1222339778', {
    getBodyText: () => {
      if (stage === 'product') return '\u4fa1\u683c 1,047\u5186\uff08\u7a0e\u8fbc\uff09 \u8cfc\u5165\u624b\u7d9a\u304d\u3078';
      return '\u8cfc\u5165\u5185\u5bb9\u306e\u78ba\u8a8d';
    },
    querySelector(selector) {
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') {
        return stage === 'product'
          ? [{ textContent: 'var pageData = {"items":{"productID":"q1222339778","price":"952","winPrice":"952","productName":"store buyout"}};' }]
          : [];
      }
      if (selector.includes('button') || selector === 'body *') {
        return stage === 'product' ? [purchaseButton] : [];
      }
      return [];
    }
  });

  const result = await api.executeBidV3(1047, {
    maxPrice: 1047,
    userMaxPrice: 1047,
    bidMode: 'buyout',
    taxType: 'tax_included',
    strategy: 'direct'
  });

  assert.equal(purchaseButton.clicked, true);
  assert.equal(priceInput.value, '');
  assert.notEqual(result.stage, 'confirm-clicked');
}

async function testStoreBuyoutWaitsForInstantBuyAfterBulkPurchaseCheckbox() {
  let stage = 'review';
  const bulkCheckbox = createTestElement('');
  const instantBuyButton = createTestElement('\u4eca\u3059\u3050\u843d\u672d\u3059\u308b');
  const finalAgreeButton = createTestElement('\u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u843d\u672d\u3059\u308b');
  bulkCheckbox.click = () => {
    bulkCheckbox.clicked = true;
    bulkCheckbox.checked = true;
    stage = 'instant';
  };
  instantBuyButton.click = () => {
    instantBuyButton.clicked = true;
    stage = 'final';
  };
  finalAgreeButton.click = () => {
    finalAgreeButton.clicked = true;
    stage = 'success';
  };

  const api = loadContentForTest('', '/order/review?auctionId=k1226361177', {
    setTimeout(fn) {
      fn();
      return 0;
    },
    getBodyText: () => {
      if (stage === 'review') {
        return '\u8cfc\u5165\u5185\u5bb9\u306e\u78ba\u8a8d \u3053\u306e\u51fa\u54c1\u8005\u304b\u3089\u4ed6\u306e\u5546\u54c1\u3092\u307e\u3068\u3081\u3066\u624b\u7d9a\u304d\u3059\u308b\u5834\u5408\u306f\u30c1\u30a7\u30c3\u30af\u3092\u5165\u308c\u3066\u4e0b\u3055\u3044\u3002 \u3053\u306e\u51fa\u54c1\u8005\u306e\u4ed6\u306e\u5546\u54c1\u3068\u307e\u3068\u3081\u3066\u8cfc\u5165\u3059\u308b \u78ba\u8a8d\u3059\u308b';
      }
      if (stage === 'instant') return '\u3053\u306e\u51fa\u54c1\u8005\u306e\u4ed6\u306e\u5546\u54c1\u3068\u307e\u3068\u3081\u3066\u8cfc\u5165\u3059\u308b \u4eca\u3059\u3050\u843d\u672d\u3059\u308b';
      if (stage === 'success') return '\u843d\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
      return '\u78ba\u8a8d \u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u843d\u672d\u3059\u308b';
    },
    querySelectorAll(selector) {
      if (selector === 'script') {
        return [{ textContent: 'var pageData = {"items":{"productID":"k1226361177","price":"31909","winPrice":"31909","productName":"store buyout"}};' }];
      }
      if (selector === 'input[type="checkbox"], [role="checkbox"]') {
        return stage === 'review' ? [bulkCheckbox] : [];
      }
      if (selector.includes('button') || selector === 'body *') {
        if (stage === 'review') return [bulkCheckbox];
        if (stage === 'instant') return [instantBuyButton];
        if (stage === 'final') return [finalAgreeButton];
      }
      return [];
    }
  });

  const result = await api.executeBidV3(31909, {
    maxPrice: 31909,
    userMaxPrice: 35100,
    bidMode: 'buyout',
    taxType: 'tax_included',
    strategy: 'direct'
  });

  assert.equal(bulkCheckbox.clicked, true);
  assert.equal(instantBuyButton.clicked, true);
  assert.equal(finalAgreeButton.clicked, true);
  assert.equal(result.success, true);
}

async function testStoreBuyoutClicksForLabelWhenCheckboxInputIsHidden() {
  let stage = 'review';
  const bulkCheckbox = createTestElement('');
  bulkCheckbox.id = 'bundlePurchase';
  bulkCheckbox.hiddenForStyle = true;
  const bulkLabel = createTestElement('\u3053\u306e\u51fa\u54c1\u8005\u306e\u4ed6\u306e\u5546\u54c1\u3068\u307e\u3068\u3081\u3066\u8cfc\u5165\u3059\u308b');
  const instantBuyButton = createTestElement('\u4eca\u3059\u3050\u843d\u672d\u3059\u308b');
  const finalAgreeButton = createTestElement('\u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u843d\u672d\u3059\u308b');
  bulkLabel.click = () => {
    bulkLabel.clicked = true;
    bulkCheckbox.checked = true;
    stage = 'instant';
  };
  instantBuyButton.click = () => {
    instantBuyButton.clicked = true;
    stage = 'final';
  };
  finalAgreeButton.click = () => {
    finalAgreeButton.clicked = true;
    stage = 'success';
  };

  const api = loadContentForTest('', '/order/review?auctionId=o1113090605', {
    setTimeout(fn) {
      fn();
      return 0;
    },
    getComputedStyle(el) {
      return el?.hiddenForStyle
        ? { display: 'none', visibility: 'hidden' }
        : { display: 'block', visibility: 'visible' };
    },
    getBodyText: () => {
      if (stage === 'review') return '\u3053\u306e\u51fa\u54c1\u8005\u304b\u3089\u4ed6\u306e\u5546\u54c1\u3092\u307e\u3068\u3081\u3066\u624b\u7d9a\u304d\u3059\u308b\u5834\u5408\u306f\u30c1\u30a7\u30c3\u30af\u3092\u5165\u308c\u3066\u4e0b\u3055\u3044\u3002 \u3053\u306e\u51fa\u54c1\u8005\u306e\u4ed6\u306e\u5546\u54c1\u3068\u307e\u3068\u3081\u3066\u8cfc\u5165\u3059\u308b';
      if (stage === 'instant') return '\u4eca\u3059\u3050\u843d\u672d\u3059\u308b';
      if (stage === 'success') return '\u843d\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
      return '\u78ba\u8a8d \u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u843d\u672d\u3059\u308b';
    },
    querySelector(selector) {
      if (selector === 'label[for="bundlePurchase"]') return bulkLabel;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') {
        return [{ textContent: 'var pageData = {"items":{"productID":"o1113090605","price":"476","winPrice":"476","productName":"store buyout"}};' }];
      }
      if (selector === 'input[type="checkbox"], [role="checkbox"]') {
        return stage === 'review' ? [bulkCheckbox] : [];
      }
      if (selector.includes('button') || selector === 'body *') {
        if (stage === 'review') return [bulkLabel];
        if (stage === 'instant') return [instantBuyButton];
        if (stage === 'final') return [finalAgreeButton];
      }
      return [];
    }
  });

  const result = await api.executeBidV3(523, {
    maxPrice: 523,
    userMaxPrice: 523,
    bidMode: 'buyout',
    taxType: 'tax_included',
    strategy: 'direct'
  });

  assert.equal(bulkLabel.clicked, true);
  assert.equal(bulkCheckbox.checked, true);
  assert.equal(instantBuyButton.clicked, true);
  assert.equal(finalAgreeButton.clicked, true);
  assert.equal(result.success, true);
}

async function testStoreBuyoutMatchesYahooDummyCheckboxInsideLabel() {
  let stage = 'review';
  const bulkCheckbox = createTestElement('');
  const bulkLabel = createTestElement('\u3053\u306e\u51fa\u54c1\u8005\u306e\u4ed6\u306e\u5546\u54c1\u3068\u307e\u3068\u3081\u3066\u8cfc\u5165\u3059\u308b');
  const instantBuyButton = createTestElement('\u4eca\u3059\u3050\u843d\u672d\u3059\u308b');
  const finalAgreeButton = createTestElement('\u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u843d\u672d\u3059\u308b');
  bulkCheckbox.name = '___dummy___';
  bulkCheckbox.value = '___dummy___';
  bulkCheckbox.className = 'sc-216f9379-3 iFzvSO';
  bulkCheckbox.closest = selector => selector === 'label' ? bulkLabel : null;
  bulkCheckbox.parentElement = bulkLabel;
  bulkLabel.click = () => {
    bulkLabel.clicked = true;
    bulkCheckbox.checked = true;
    stage = 'instant';
  };
  instantBuyButton.click = () => {
    instantBuyButton.clicked = true;
    stage = 'final';
  };
  finalAgreeButton.click = () => {
    finalAgreeButton.clicked = true;
    stage = 'success';
  };

  const api = loadContentForTest('', '/order/review?auctionId=o1113090605', {
    setTimeout(fn) {
      fn();
      return 0;
    },
    getBodyText: () => {
      if (stage === 'review') return '\u3053\u306e\u51fa\u54c1\u8005\u304b\u3089\u4ed6\u306e\u5546\u54c1\u3092\u307e\u3068\u3081\u3066\u624b\u7d9a\u304d\u3059\u308b\u5834\u5408\u306f\u30c1\u30a7\u30c3\u30af\u3092\u5165\u308c\u3066\u4e0b\u3055\u3044\u3002 \u3053\u306e\u51fa\u54c1\u8005\u306e\u4ed6\u306e\u5546\u54c1\u3068\u307e\u3068\u3081\u3066\u8cfc\u5165\u3059\u308b';
      if (stage === 'instant') return '\u307e\u3068\u3081\u3066\u8cfc\u5165\u3059\u308b\u5834\u5408\u306e\u30d5\u30ed\u30fc \u4eca\u3059\u3050\u843d\u672d\u3059\u308b';
      if (stage === 'success') return '\u843d\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
      return '\u78ba\u8a8d \u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u843d\u672d\u3059\u308b';
    },
    querySelectorAll(selector) {
      if (selector === 'script') {
        return [{ textContent: 'var pageData = {"items":{"productID":"o1113090605","price":"476","winPrice":"476","productName":"store buyout"}};' }];
      }
      if (selector === 'input[type="checkbox"], [role="checkbox"]') {
        return stage === 'review' ? [bulkCheckbox] : [];
      }
      if (selector.includes('button') || selector === 'body *') {
        if (stage === 'review') return [bulkLabel];
        if (stage === 'instant') return [instantBuyButton];
        if (stage === 'final') return [finalAgreeButton];
      }
      return [];
    }
  });

  const result = await api.executeBidV3(523, {
    maxPrice: 523,
    userMaxPrice: 523,
    bidMode: 'buyout',
    taxType: 'tax_included',
    strategy: 'direct'
  });

  assert.equal(bulkLabel.clicked, true);
  assert.equal(bulkCheckbox.checked, true);
  assert.equal(instantBuyButton.clicked, true);
  assert.equal(finalAgreeButton.clicked, true);
  assert.equal(result.success, true);
}

async function testStoreBuyoutSkipsCurrentPriceAboveTaxExcludedMaxValidation() {
  let stage = 'modal';
  const finalAgreeButton = createTestElement('\u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u843d\u672d\u3059\u308b');
  finalAgreeButton.click = () => {
    finalAgreeButton.clicked = true;
    stage = 'success';
  };
  const currentPrice = createTestElement('273\u5186');

  const api = loadContentForTest('', '/jp/auction/q1175609593', {
    getBodyText: () => {
      if (stage === 'modal') return '\u4fa1\u683c 300\u5186\uff08\u7a0e\u8fbc\uff09 \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 301\u5186 \u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u843d\u672d\u3059\u308b';
      return '\u3053\u306e\u5546\u54c1\u3092\u843d\u672d\u3057\u307e\u3057\u305f';
    },
    querySelector(selector) {
      if (selector === '[class*="priceValue"]' || selector === '[class*="priceFrame"]' || selector === '[class*="currentPrice"]') return currentPrice;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') {
        return [{ textContent: 'var pageData = {"items":{"productID":"q1175609593","price":"273","winPrice":"273","productName":"store buyout"}};' }];
      }
      if (selector.includes('button') || selector === 'body *') {
        return stage === 'modal' ? [finalAgreeButton] : [];
      }
      return [];
    }
  });

  const result = await api.executeBidV3(272, {
    maxPrice: 272,
    userMaxPrice: 300,
    bidMode: 'buyout',
    taxType: 'tax_included',
    strategy: 'direct'
  });

  assert.equal(result.success, true);
  assert.equal(finalAgreeButton.clicked, true);
}

async function testStoreBuyoutReviewSkipsPayPayBenefitConfirmLink() {
  let stage = 'review';
  const payPayBenefitLink = createTestElement('\u7279\u5178\u3092\u78ba\u8a8d\u3059\u308b');
  payPayBenefitLink.tagName = 'A';
  payPayBenefitLink.href = 'https://www.paypay-card.co.jp/campaign/sign-up/web/yahoo';
  payPayBenefitLink.click = () => {
    payPayBenefitLink.clicked = true;
    stage = 'ad';
  };
  const reviewConfirmLink = createTestElement('\u78ba\u8a8d\u3059\u308b');
  reviewConfirmLink.tagName = 'A';
  reviewConfirmLink.getAttribute = name => {
    if (name === 'data-cl-params') return '_cl_link:confirm;_cl_position:1;';
    if (name === 'href') return reviewConfirmLink.href;
    return '';
  };
  reviewConfirmLink.click = () => {
    reviewConfirmLink.clicked = true;
    stage = 'final';
  };
  const finalAgreeButton = createTestElement('\u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u843d\u672d\u3059\u308b');
  finalAgreeButton.click = () => {
    finalAgreeButton.clicked = true;
    stage = 'success';
  };

  const api = loadContentForTest('', '/order/review?auctionId=q1175609593', {
    getBodyText: () => {
      if (stage === 'review') return '\u8cfc\u5165\u5185\u5bb9\u306e\u78ba\u8a8d \u304a\u652f\u6255\u3044\u91d1\u984d\uff08\u7a0e\u8fbc\uff09 300\u5186 \u7279\u5178\u3092\u78ba\u8a8d\u3059\u308b \u78ba\u8a8d\u3059\u308b';
      if (stage === 'final') return '\u78ba\u8a8d \u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u843d\u672d\u3059\u308b';
      if (stage === 'ad') return '\u7279\u5178\u7533\u3057\u8fbc\u307f';
      return '\u3053\u306e\u5546\u54c1\u3092\u843d\u672d\u3057\u307e\u3057\u305f';
    },
    querySelectorAll(selector) {
      if (selector === 'script') {
        return [{ textContent: 'var pageData = {"items":{"productID":"q1175609593","price":"273","winPrice":"273","productName":"store buyout"}};' }];
      }
      if (selector.includes('button') || selector === 'body *') {
        if (stage === 'review') return [payPayBenefitLink, reviewConfirmLink];
        if (stage === 'final') return [finalAgreeButton];
      }
      return [];
    }
  });

  const result = await api.executeBidV3(272, {
    maxPrice: 272,
    userMaxPrice: 300,
    bidMode: 'buyout',
    taxType: 'tax_included',
    strategy: 'direct'
  });

  assert.equal(result.success, true);
  assert.equal(payPayBenefitLink.clicked, false);
  assert.equal(reviewConfirmLink.clicked, true);
  assert.equal(finalAgreeButton.clicked, true);
}

async function testStoreBuyoutFinalPurchaseClickDoesNotRepeatReviewConfirm() {
  let stage = 'review';
  let reviewConfirmClicks = 0;
  const storeConfirmationTitle = createTestElement('\u30b9\u30c8\u30a2\u304b\u3089\u306e\u78ba\u8a8d\u4e8b\u9805');
  const storeConfirmationChange = createTestElement('\u5909\u66f4');
  storeConfirmationChange.tagName = 'A';
  const storeConfirmationBlock = createTestElement('');
  storeConfirmationBlock.querySelectorAll = () => [storeConfirmationTitle];
  storeConfirmationBlock.querySelector = () => storeConfirmationChange;
  const reviewConfirmLink = createTestElement('\u78ba\u8a8d\u3059\u308b');
  reviewConfirmLink.tagName = 'A';
  reviewConfirmLink.getAttribute = name => {
    if (name === 'data-cl-params') return '_cl_link:confirm;_cl_position:1;';
    if (name === 'href') return reviewConfirmLink.href;
    return '';
  };
  reviewConfirmLink.click = () => {
    reviewConfirmClicks += 1;
    stage = 'final';
  };
  const finalPurchaseButton = createTestElement('\u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u8cfc\u5165\u3092\u78ba\u5b9a\u3059\u308b');
  finalPurchaseButton.click = () => {
    finalPurchaseButton.clicked = true;
    stage = 'success';
  };

  const api = loadContentForTest('', '/order/review?auctionId=q1175609593', {
    getBodyText: () => {
      if (stage === 'review') return '\u8cfc\u5165\u5185\u5bb9\u306e\u78ba\u8a8d \u304a\u652f\u6255\u3044\u91d1\u984d\uff08\u7a0e\u8fbc\uff09 300\u5186 \u78ba\u8a8d\u3059\u308b';
      if (stage === 'final') return '\u8cfc\u5165\u3092\u78ba\u5b9a\u3057\u307e\u3059\u304b\uff1f \u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u8cfc\u5165\u3092\u78ba\u5b9a\u3059\u308b \u78ba\u8a8d\u3059\u308b';
      return '\u8cfc\u5165\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
    },
    querySelector(selector) {
      return selector === '#cartopt' ? storeConfirmationBlock : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') {
        return [{ textContent: 'var pageData = {"items":{"productID":"q1175609593","price":"273","winPrice":"273","productName":"store buyout"}};' }];
      }
      if (selector.includes('button') || selector === 'body *') {
        if (stage === 'review') return [reviewConfirmLink];
        if (stage === 'final') return [reviewConfirmLink, finalPurchaseButton];
      }
      return [];
    }
  });

  const confirmationResult = await api.executeBidV3(272, {
    maxPrice: 272,
    userMaxPrice: 300,
    bidMode: 'buyout',
    productType: 'store',
    taxType: 'tax_included',
    strategy: 'direct'
  });
  assert.equal(confirmationResult.storeConfirmationRequired, true);

  const result = await api.executeBidV3(272, {
    maxPrice: 272,
    userMaxPrice: 300,
    bidMode: 'buyout',
    productType: 'store',
    taxType: 'tax_included',
    strategy: 'direct',
    storeConfirmationHandled: true
  });

  assert.equal(result.success, true);
  assert.equal(reviewConfirmClicks, 1);
  assert.equal(finalPurchaseButton.clicked, true);
}

async function testTimedStoreTaxBeforeBidUsesUserMaxForCurrentPriceValidation() {
  const bodyText = '\u73fe\u5728 2,530\u5186 \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 2,695\u5186 \u78ba\u8a8d\u3059\u308b';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  attachBidActionRegion(priceInput, () => bodyText);
  const confirmButton = createTestElement('\u78ba\u8a8d\u3059\u308b');
  const currentPrice = createTestElement('2,530\u5186');

  const api = loadContentForTest(bodyText, '/jp/auction/x1230699905/bid', {
    querySelector(selector) {
      if (selector === '[class*="currentPrice"]') return currentPrice;
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector.includes('button')) return [confirmButton];
      if (selector === 'body *') return [confirmButton];
      return [];
    }
  });

  // max_price=2450（要填到 Yahoo 表单的税前金额）< 当前价 2530，插件应拒绝。
  // 之前用 user_max_price(2700) 比较的逻辑会通过，但语义错位：填 2450 进 Yahoo 必被拒。
  const result = await api.executeBidV3(2450, {
    maxPrice: 2450,
    currentPrice: 2530,
    userMaxPrice: 2700,
    strategy: '5min',
    taxType: 'tax_zero'
  });

  assert.equal(result.success, false);
  assert.match(String(result.error || ''), /已高于最高价/);
  assert.equal(result.currentPrice, 2530);
  assert.equal(result.maxPrice, 2450);
}

async function testStoreTaxIncludedCurrentPriceUsesTaxExcludedComparison() {
  let stage = 'confirm';
  const currentPrice = createTestElement('41,800\u5186\uff08\u7a0e\u8fbc\uff09');
  currentPrice.getAttribute = name => name === 'data-price' ? '41800' : '';
  const finalAgreeButton = createTestElement('\u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u5165\u672d\u3059\u308b');
  finalAgreeButton.click = () => {
    finalAgreeButton.clicked = true;
    stage = 'success';
  };

  const api = loadContentForTest('', '/jp/auction/o1236247041/bid', {
    getBodyText: () => stage === 'confirm'
      ? '\u73fe\u5728 41,800\u5186\uff08\u7a0e\u8fbc\uff09 \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 41,800\u5186 \u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u5165\u672d\u3059\u308b'
      : '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f',
    querySelector(selector) {
      if (selector === '[class*="currentPrice"]') return currentPrice;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') {
        return [
          { type: 'application/ld+json', textContent: '{"offers":{"price":"41800"}}' },
          { textContent: 'var pageData = {"items":{"productID":"o1236247041","price":"38000"}};' }
        ];
      }
      if (selector.includes('button') || selector === 'body *') {
        return stage === 'confirm' ? [finalAgreeButton] : [];
      }
      return [];
    }
  });

  const result = await api.executeBidV3(40000, {
    maxPrice: 40000,
    currentPrice: 38000,
    userMaxPrice: 44000,
    strategy: 'direct',
    taxType: 'tax_included',
    productType: 'store'
  });

  assert.equal(result.success, true);
  assert.equal(finalAgreeButton.clicked, true);
}

async function testNormalProductValidationIgnoresRecommendationPrice() {
  let stage = 'confirm';
  const recommendationPrice = createTestElement('3,200\u5186');
  recommendationPrice.getAttribute = name => name === 'data-price' ? '3200' : '';
  const finalAgreeButton = createTestElement('\u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u5165\u672d\u3059\u308b');
  finalAgreeButton.click = () => {
    finalAgreeButton.clicked = true;
    stage = 'success';
  };

  const api = loadContentForTest('', '/jp/auction/b1193713249/bid', {
    getBodyText: () => stage === 'confirm'
      ? '\u73fe\u5728 3,000\u5186 \u3053\u306e\u5546\u54c1\u3082\u6ce8\u76ee\u3055\u308c\u3066\u3044\u307e\u3059 \u73fe\u5728 3,200\u5186 \u4e0a\u8a18\u306b\u540c\u610f\u306e\u3046\u3048\u5165\u672d\u3059\u308b'
      : '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f',
    querySelector(selector) {
      if (selector === '[class*="priceValue"]' || selector === '[class*="currentPrice"]') return recommendationPrice;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') {
        return [{ textContent: 'var pageData = {"items":{"productID":"b1193713249","price":"3000"}};' }];
      }
      if (selector.includes('button') || selector === 'body *') {
        return stage === 'confirm' ? [finalAgreeButton] : [];
      }
      return [];
    }
  });

  const result = await api.executeBidV3(3000, {
    maxPrice: 3000,
    currentPrice: 3000,
    userMaxPrice: 3000,
    strategy: 'direct',
    taxType: 'tax_zero',
    productType: 'normal'
  });

  assert.equal(result.success, true);
  assert.equal(finalAgreeButton.clicked, true);
}

async function testStoreTaxIncludedCurrentPriceStillRejectsAboveTaxExcludedMax() {
  const currentPrice = createTestElement('45,100\u5186\uff08\u7a0e\u8fbc\uff09');
  currentPrice.getAttribute = name => name === 'data-price' ? '45100' : '';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';

  const api = loadContentForTest('\u73fe\u5728 45,100\u5186\uff08\u7a0e\u8fbc\uff09', '/jp/auction/o1236247041/bid', {
    querySelector(selector) {
      if (selector === '[class*="currentPrice"]') return currentPrice;
      if (selector === 'input[name="bid"]') return priceInput;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') {
        return [{ textContent: 'var pageData = {"items":{"productID":"o1236247041","price":"41000"}};' }];
      }
      return [];
    }
  });

  const result = await api.executeBidV3(40000, {
    maxPrice: 40000,
    currentPrice: 38000,
    userMaxPrice: 44000,
    strategy: 'direct',
    taxType: 'tax_included',
    productType: 'store'
  });

  assert.equal(result.success, false);
  assert.equal(result.currentPrice, 41000);
  assert.equal(result.maxPrice, 40000);
}

async function testMultiBidClicksConfirmAfterInput() {
  let bodyText = '\u73fe\u5728 5,000\u5186 \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 5,500\u5186 \u78ba\u8a8d\u3059\u308b';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  const confirmButton = createTestElement('\u78ba\u8a8d\u3059\u308b');
  confirmButton.click = () => {
    confirmButton.clicked = true;
    bodyText = '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
  };
  const currentPrice = createTestElement('5,000\u5186');
  attachBidActionRegion(priceInput, () => bodyText);

  const api = loadContentForTest(bodyText, '/jp/auction/x1230699905/bid', {
    getBodyText: () => bodyText,
    querySelector(selector) {
      if (selector === '[class*="currentPrice"]') return currentPrice;
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector.includes('button')) return [confirmButton];
      if (selector === 'body *') return [confirmButton];
      return [];
    }
  });

  const result = await api.executeBidV3(5500, {
    maxPrice: 5500,
    currentPrice: 5000,
    userMaxPrice: 6600,
    strategy: 'multi_bid',
    taxType: 'tax_included',
    multiBidIncrement: 500
  });

  assert.equal(result.success, true);
  assert.equal(result.noBid, true);
  assert.equal(result.stage, 'already-highest');
  assert.equal(priceInput.value, '5500');
  assert.equal(confirmButton.clicked, true);
}

async function testMultiBidWaitsAfterPriceInputBeforeConfirmClick() {
  let bodyText = '\u73fe\u5728 5,000\u5186 \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 5,500\u5186 \u78ba\u8a8d\u3059\u308b';
  let sawInputSubmitDelay = false;
  const delays = [];
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  const confirmButton = createTestElement('\u78ba\u8a8d\u3059\u308b');
  confirmButton.click = () => {
    assert.equal(sawInputSubmitDelay, true);
    confirmButton.clicked = true;
    bodyText = '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
  };
  const currentPrice = createTestElement('5,000\u5186');
  attachBidActionRegion(priceInput, () => bodyText);

  const api = loadContentForTest(bodyText, '/jp/auction/x1230699905/bid', {
    getBodyText: () => bodyText,
    setTimeout(fn, ms) {
      delays.push(ms);
      if (ms >= 700 && !confirmButton.clicked) {
        sawInputSubmitDelay = true;
      }
      fn();
      return 1;
    },
    querySelector(selector) {
      if (selector === '[class*="currentPrice"]') return currentPrice;
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector.includes('button')) return [confirmButton];
      if (selector === 'body *') return [confirmButton];
      return [];
    }
  });

  const result = await api.executeBidV3(5500, {
    maxPrice: 5500,
    currentPrice: 5000,
    userMaxPrice: 6600,
    strategy: 'multi_bid',
    taxType: 'tax_included',
    multiBidIncrement: 500
  });

  assert.equal(result.success, true);
  assert.equal(confirmButton.clicked, true);
  assert.ok(delays.some(ms => ms >= 700));
}

async function testMultiBidRebidRequiredUsesTopDialogBidButton() {
  let bodyText = '\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059 \u5165\u672d \u5165\u672d\u984d \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 606\u5186 \u5165\u672d\u3059\u308b \u5024\u6bb5\u3092\u4e0a\u3052\u3066\u5165\u672d';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  priceInput.value = '';
  const currentPrice = createTestElement('595\u5186');
  const outerRaiseButton = createTestElement('\u5024\u6bb5\u3092\u4e0a\u3052\u3066\u5165\u672d');
  const modalBidButton = createTestElement('\u5165\u672d\u3059\u308b');
  const rebidDialog = createTestElement('\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059 \u5165\u672d \u5165\u672d\u984d \u5165\u672d\u3059\u308b');
  rebidDialog.querySelectorAll = selector => {
    if (selector.includes('button') || selector.includes('a') || selector.includes('input')) return [modalBidButton];
    return [];
  };
  outerRaiseButton.click = () => {
    outerRaiseButton.clicked = true;
    bodyText = '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
  };
  modalBidButton.click = () => {
    modalBidButton.clicked = true;
    bodyText = '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
  };

  const api = loadContentForTest(bodyText, '/jp/auction/g1233324435', {
    getBodyText: () => bodyText,
    querySelector(selector) {
      if (selector === '[class*="currentPrice"]') return currentPrice;
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === '[role="dialog"], [aria-modal="true"], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]') return [rebidDialog];
      if (selector.includes('button') || selector.includes('a') || selector.includes('input')) return [outerRaiseButton, modalBidButton];
      if (selector === 'body *') return [outerRaiseButton, modalBidButton];
      return [];
    }
  });

  const result = await api.executeBidV3(1000, {
    maxPrice: 1000,
    userMaxPrice: 1100,
    strategy: 'multi_bid',
    taxType: 'tax_included',
    multiBidIncrement: 56
  });

  assert.equal(result.success, true);
  assert.equal(outerRaiseButton.clicked, false);
  assert.equal(modalBidButton.clicked, true);
  assert.equal(priceInput.value, '651');
}

async function testMultiBidRebidRequiredDoesNotFallbackToOuterRaiseButton() {
  let bodyText = '\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059 \u5165\u672d \u5165\u672d\u984d \u78ba\u8a8d\u3059\u308b \u5024\u6bb5\u3092\u4e0a\u3052\u3066\u5165\u672d';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  priceInput.value = '1350';
  const currentPrice = createTestElement('1,375\u5186\uff08\u7a0e\u8fbc\uff09');
  const outerRaiseButton = createTestElement('\u5024\u6bb5\u3092\u4e0a\u3052\u3066\u5165\u672d');
  const nestedConfirmButton = createTestElement('\u78ba\u8a8d\u3059\u308b');
  const rebidDialog = createTestElement('\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059');
  rebidDialog.querySelectorAll = selector => {
    if (selector.includes('button') || selector.includes('a') || selector.includes('input')) return [];
    return [];
  };
  outerRaiseButton.click = () => {
    outerRaiseButton.clicked = true;
    bodyText = '\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059 \u5165\u672d \u78ba\u8a8d\u3059\u308b';
  };
  nestedConfirmButton.click = () => {
    nestedConfirmButton.clicked = true;
  };

  const api = loadContentForTest(bodyText, '/jp/auction/v1233335580', {
    getBodyText: () => bodyText,
    querySelector(selector) {
      if (selector === '[class*="currentPrice"]') return currentPrice;
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === '[role="dialog"], [aria-modal="true"], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]') return [rebidDialog];
      if (selector.includes('button') || selector.includes('a') || selector.includes('input')) return [outerRaiseButton, nestedConfirmButton];
      if (selector === 'body *') return [outerRaiseButton, nestedConfirmButton];
      return [];
    }
  });

  const result = await api.executeBidV3(3000, {
    maxPrice: 3000,
    userMaxPrice: 3300,
    strategy: 'multi_bid',
    taxType: 'tax_included',
    multiBidIncrement: 100
  });

  assert.equal(result.success, false);
  assert.equal(outerRaiseButton.clicked, false);
  assert.equal(nestedConfirmButton.clicked, false);
  assert.match(result.error, /rebid submit button not found/);
}

async function testMultiBidRebidRequiredUsesLatestVisibleCurrentPriceOverStaleScript() {
  let bodyText = '\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059 \u73fe\u5728 1,375\u5186\uff08\u7a0e\u8fbc\uff09 1,350\u5186\u304b\u3089\u5165\u672d\u3067\u304d\u307e\u3059 \u5165\u672d\u3059\u308b';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  priceInput.value = '1350';
  const currentPrice = createTestElement('1,375\u5186\uff08\u7a0e\u8fbc\uff09');
  const modalBidButton = createTestElement('\u5165\u672d\u3059\u308b');
  const rebidDialog = createTestElement('\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059 \u5165\u672d\u3059\u308b');
  const stalePageDataScript = {
    textContent: 'var pageData = {"items":{"price":"900"}};',
    type: 'text/javascript'
  };
  rebidDialog.querySelectorAll = selector => {
    if (selector.includes('button') || selector.includes('a') || selector.includes('input')) return [modalBidButton];
    return [];
  };
  modalBidButton.click = () => {
    modalBidButton.clicked = true;
    bodyText = '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
  };

  const api = loadContentForTest(bodyText, '/jp/auction/v1233335580', {
    getBodyText: () => bodyText,
    querySelector(selector) {
      if (selector === '[class*="currentPrice"]') return currentPrice;
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [stalePageDataScript];
      if (selector === '[role="dialog"], [aria-modal="true"], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]') return [rebidDialog];
      if (selector.includes('button') || selector.includes('a') || selector.includes('input')) return [modalBidButton];
      if (selector === 'body *') return [modalBidButton];
      return [];
    }
  });

  const result = await api.executeBidV3(3000, {
    maxPrice: 3000,
    userMaxPrice: 3300,
    strategy: 'multi_bid',
    taxType: 'tax_included',
    multiBidIncrement: 250
  });

  assert.equal(result.success, true);
  assert.equal(modalBidButton.clicked, true);
  assert.equal(priceInput.value, '1500');
}

async function testMultiBidRebidRequiredUsesYahooRebidConfirmButtonDataParams() {
  let bodyText = '\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059 \u73fe\u5728 1,375\u5186\uff08\u7a0e\u8fbc\uff09 1,350\u5186\u304b\u3089\u5165\u672d\u3067\u304d\u307e\u3059 \u5165\u672d\u3059\u308b \u5024\u6bb5\u3092\u4e0a\u3052\u3066\u5165\u672d';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  priceInput.value = '1350';
  const currentPrice = createTestElement('1,375\u5186\uff08\u7a0e\u8fbc\uff09');
  const outerRaiseButton = createTestElement('\u5024\u6bb5\u3092\u4e0a\u3052\u3066\u5165\u672d');
  const rebidConfirmButton = createTestElement('\u5165\u672d\u3059\u308b');
  rebidConfirmButton.getAttribute = name => {
    if (name === 'data-cl-params') return '_cl_vmodule:rebid;_cl_link:cnfbtn;_cl_position:1';
    if (name === 'aria-label') return '';
    return '';
  };
  const rebidDialog = createTestElement('\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059');
  rebidDialog.querySelectorAll = () => [];
  outerRaiseButton.click = () => {
    outerRaiseButton.clicked = true;
  };
  rebidConfirmButton.click = () => {
    rebidConfirmButton.clicked = true;
    bodyText = '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
  };

  const api = loadContentForTest(bodyText, '/jp/auction/v1233335580', {
    getBodyText: () => bodyText,
    querySelector(selector) {
      if (selector === '[class*="currentPrice"]') return currentPrice;
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === '[role="dialog"], [aria-modal="true"], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]') return [rebidDialog];
      if (selector.includes('button') || selector.includes('a') || selector.includes('input')) return [outerRaiseButton, rebidConfirmButton];
      if (selector === 'body *') return [outerRaiseButton, rebidConfirmButton];
      return [];
    }
  });

  const result = await api.executeBidV3(4000, {
    maxPrice: 4000,
    userMaxPrice: 4400,
    strategy: 'multi_bid',
    taxType: 'tax_included',
    multiBidIncrement: 250
  });

  assert.equal(result.success, true);
  assert.equal(outerRaiseButton.clicked, false);
  assert.equal(rebidConfirmButton.clicked, true);
  assert.equal(priceInput.value, '1500');
}

async function testMultiBidRebidSubmitButtonIsClickedOnlyOnce() {
  let bodyText = '\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059 1,700\u5186\u304b\u3089\u5165\u672d\u3067\u304d\u307e\u3059 \u5165\u672d\u3059\u308b';
  let clickDispatchCount = 0;
  let nativeClickCount = 0;
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  priceInput.value = '1700';
  const rebidConfirmButton = createTestElement('\u5165\u672d\u3059\u308b');
  rebidConfirmButton.getAttribute = name => {
    if (name === 'data-cl-params') return '_cl_vmodule:rebid;_cl_link:cnfbtn;_cl_position:1';
    if (name === 'aria-label') return '';
    return '';
  };
  rebidConfirmButton.dispatchEvent = event => {
    if (event.type === 'click') clickDispatchCount += 1;
  };
  rebidConfirmButton.click = () => {
    nativeClickCount += 1;
    rebidConfirmButton.clicked = true;
    bodyText = '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
  };
  const rebidDialog = createTestElement('\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059');
  rebidDialog.querySelectorAll = () => [];

  const api = loadContentForTest(bodyText, '/jp/auction/v1233335580', {
    getBodyText: () => bodyText,
    querySelector(selector) {
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === '[role="dialog"], [aria-modal="true"], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]') return [rebidDialog];
      if (selector.includes('button') || selector.includes('a') || selector.includes('input')) return [rebidConfirmButton];
      if (selector === 'body *') return [rebidConfirmButton];
      return [];
    }
  });

  const result = await api.executeBidV3(4000, {
    maxPrice: 4000,
    userMaxPrice: 4400,
    strategy: 'multi_bid',
    taxType: 'tax_included',
    multiBidIncrement: 250
  });

  assert.equal(result.success, true);
  assert.equal(nativeClickCount + clickDispatchCount, 1);
  assert.equal(priceInput.value, '1850');
}

async function testMultiBidRebidWaitsOneSecondAfterPriceInputBeforeSubmit() {
  let bodyText = '\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059 1,700\u5186\u304b\u3089\u5165\u672d\u3067\u304d\u307e\u3059 \u5165\u672d\u3059\u308b';
  let sawRebidDelay = false;
  const delays = [];
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  priceInput.value = '1700';
  const rebidConfirmButton = createTestElement('\u5165\u672d\u3059\u308b');
  rebidConfirmButton.getAttribute = name => {
    if (name === 'data-cl-params') return '_cl_vmodule:rebid;_cl_link:cnfbtn;_cl_position:1';
    if (name === 'aria-label') return '';
    return '';
  };
  rebidConfirmButton.click = () => {
    assert.equal(sawRebidDelay, true);
    rebidConfirmButton.clicked = true;
    bodyText = '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
  };
  const rebidDialog = createTestElement('\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059');
  rebidDialog.querySelectorAll = () => [];

  const api = loadContentForTest(bodyText, '/jp/auction/v1233335580', {
    getBodyText: () => bodyText,
    setTimeout(fn, ms) {
      delays.push(ms);
      if (ms >= 1000 && !rebidConfirmButton.clicked) sawRebidDelay = true;
      fn();
      return 1;
    },
    querySelector(selector) {
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === '[role="dialog"], [aria-modal="true"], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]') return [rebidDialog];
      if (selector.includes('button') || selector.includes('a') || selector.includes('input')) return [rebidConfirmButton];
      if (selector === 'body *') return [rebidConfirmButton];
      return [];
    }
  });

  const result = await api.executeBidV3(19800, {
    maxPrice: 19800,
    userMaxPrice: 21780,
    strategy: 'multi_bid',
    taxType: 'tax_included',
    multiBidIncrement: 250
  });

  assert.equal(result.success, true);
  assert.equal(rebidConfirmButton.clicked, true);
  assert.ok(delays.some(ms => ms >= 1000));
}

async function testMultiBidRebidRequiredFallsBackToDefaultInputPriceWhenCurrentMissing() {
  async function runScenario(defaultInputValue, increment, maxPrice, userMaxPrice, expectedBidPrice) {
    let bodyText = '\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059 \u5165\u672d\u3059\u308b';
    const priceInput = createTestElement('');
    priceInput.name = 'bid';
    priceInput.value = String(defaultInputValue);
    attachBidActionRegion(priceInput, () => bodyText);
    const rebidConfirmButton = createTestElement('\u5165\u672d\u3059\u308b');
    rebidConfirmButton.getAttribute = name => {
      if (name === 'data-cl-params') return '_cl_vmodule:rebid;_cl_link:cnfbtn;_cl_position:1';
      if (name === 'aria-label') return '';
      return '';
    };
    const rebidDialog = createTestElement('\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059');
    rebidDialog.querySelectorAll = () => [];
    rebidConfirmButton.click = () => {
      rebidConfirmButton.clicked = true;
      bodyText = '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
    };

    const api = loadContentForTest(bodyText, '/jp/auction/v1233335580', {
      getBodyText: () => bodyText,
      querySelector(selector) {
        return selector === 'input[name="bid"]' ? priceInput : null;
      },
      querySelectorAll(selector) {
        if (selector === 'script') return [];
        if (selector === '[role="dialog"], [aria-modal="true"], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]') return [rebidDialog];
        if (selector.includes('button') || selector.includes('a') || selector.includes('input')) return [rebidConfirmButton];
        if (selector === 'body *') return [rebidConfirmButton];
        return [];
      }
    });

    const result = await api.executeBidV3(maxPrice, {
      maxPrice,
      userMaxPrice,
      strategy: 'multi_bid',
      taxType: 'tax_included',
      multiBidIncrement: increment
    });

    assert.equal(result.success, true);
    assert.equal(rebidConfirmButton.clicked, true);
    assert.equal(priceInput.value, String(expectedBidPrice));
  }

  await runScenario(1700, 250, 4000, 4400, 1850);
  await runScenario(5500, 250, 6000, 6600, 5500);
  await runScenario(7000, 500, 9000, 9900, 7250);
}

async function testMultiBidRebidRequiredPrefersDefaultInputPriceOverVisibleCurrent() {
  let bodyText = '\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059 \u73fe\u5728 2,200\u5186\uff08\u7a0e\u8fbc\uff09 1,700\u5186\u304b\u3089\u5165\u672d\u3067\u304d\u307e\u3059 \u5165\u672d\u3059\u308b';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  priceInput.value = '1700';
  const currentPrice = createTestElement('2,200\u5186\uff08\u7a0e\u8fbc\uff09');
  const rebidConfirmButton = createTestElement('\u5165\u672d\u3059\u308b');
  rebidConfirmButton.getAttribute = name => {
    if (name === 'data-cl-params') return '_cl_vmodule:rebid;_cl_link:cnfbtn;_cl_position:1';
    if (name === 'aria-label') return '';
    return '';
  };
  const rebidDialog = createTestElement('\u518d\u5165\u672d\u304c\u5fc5\u8981\u3067\u3059');
  rebidDialog.querySelectorAll = () => [];
  rebidConfirmButton.click = () => {
    rebidConfirmButton.clicked = true;
    bodyText = '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
  };

  const api = loadContentForTest(bodyText, '/jp/auction/v1233335580', {
    getBodyText: () => bodyText,
    querySelector(selector) {
      if (selector === '[class*="currentPrice"]') return currentPrice;
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === '[role="dialog"], [aria-modal="true"], .ReactModal__Content, [class*="modal" i], [class*="dialog" i]') return [rebidDialog];
      if (selector.includes('button') || selector.includes('a') || selector.includes('input')) return [rebidConfirmButton];
      if (selector === 'body *') return [rebidConfirmButton];
      return [];
    }
  });

  const result = await api.executeBidV3(4000, {
    maxPrice: 4000,
    userMaxPrice: 4400,
    strategy: 'multi_bid',
    taxType: 'tax_included',
    multiBidIncrement: 250
  });

  assert.equal(result.success, true);
  assert.equal(rebidConfirmButton.clicked, true);
  assert.equal(priceInput.value, '1850');
}

async function testMultiBidUsesTaxExcludedLatestPagePriceNotInputDefault() {
  async function runScenario(displayCurrentText, defaultInputValue, expectedBidPrice) {
    let bodyText = `\u73fe\u5728 ${displayCurrentText} \u5165\u672d \u5165\u672d\u984d \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 55\u5186 \u78ba\u8a8d\u3059\u308b`;
    const priceInput = createTestElement('');
    priceInput.name = 'bid';
    priceInput.value = String(defaultInputValue);
    attachBidActionRegion(priceInput, () => bodyText);
    const confirmButton = createTestElement('\u78ba\u8a8d\u3059\u308b');
    confirmButton.click = () => {
      confirmButton.clicked = true;
      bodyText = '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
    };
    const currentPrice = createTestElement(displayCurrentText);
    const productMain = createProductMainInfoDom({ '\u73fe\u5728': displayCurrentText });

    const api = loadContentForTest(bodyText, '/jp/auction/g1233324435/bid', {
      getBodyText: () => bodyText,
      querySelector(selector) {
        if (selector === '#itemTitle') return productMain.itemTitle;
        if (selector === '[class*="currentPrice"]') return currentPrice;
        return selector === 'input[name="bid"]' ? priceInput : null;
      },
      querySelectorAll(selector) {
        if (selector === 'script') return [];
        if (selector.includes('button')) return [confirmButton];
        if (selector === 'body *') return [confirmButton];
        return [];
      }
    });

    const result = await api.executeBidV3(3000, {
      maxPrice: 3000,
      userMaxPrice: 3300,
      strategy: 'multi_bid',
      taxType: 'tax_included',
      multiBidIncrement: 250
    });

    assert.equal(result.success, true);
    assert.equal(confirmButton.clicked, true);
    assert.equal(priceInput.value, String(expectedBidPrice));
  }

  await runScenario('44\u5186\uff08\u7a0e\u8fbc\uff09', 50, 290);
  await runScenario('330\u5186\uff08\u7a0e\u8fbc\uff09', 50, 550);
}

async function testMultiBidPrefersYahooScriptTaxExcludedPrice() {
  let bodyText = '\u73fe\u5728 330\u5186\uff08\u7a0e\u8fbc\uff09 \u5165\u672d \u5165\u672d\u984d \u7a0e\u8fbc\u5408\u8a08\u91d1\u984d 55\u5186 \u78ba\u8a8d\u3059\u308b';
  const priceInput = createTestElement('');
  priceInput.name = 'bid';
  priceInput.value = '50';
  attachBidActionRegion(priceInput, () => bodyText);
  const confirmButton = createTestElement('\u78ba\u8a8d\u3059\u308b');
  confirmButton.click = () => {
    confirmButton.clicked = true;
    bodyText = '\u5165\u672d\u304c\u5b8c\u4e86\u3057\u307e\u3057\u305f';
  };
  const currentPrice = createTestElement('999\u5186\uff08\u7a0e\u8fbc\uff09');
  const pageDataScript = {
    textContent: 'var pageData = {"items":{"price":"300"}};',
    type: 'text/javascript'
  };

  const api = loadContentForTest(bodyText, '/jp/auction/j1233320198/bid', {
    getBodyText: () => bodyText,
    querySelector(selector) {
      if (selector === '[class*="currentPrice"]') return currentPrice;
      return selector === 'input[name="bid"]' ? priceInput : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [pageDataScript];
      if (selector.includes('button')) return [confirmButton];
      if (selector === 'body *') return [confirmButton];
      return [];
    }
  });

  const result = await api.executeBidV3(3000, {
    maxPrice: 3000,
    userMaxPrice: 3300,
    strategy: 'multi_bid',
    taxType: 'tax_included',
    multiBidIncrement: 250
  });

  assert.equal(result.success, true);
  assert.equal(confirmButton.clicked, true);
  assert.equal(priceInput.value, '550');
}

function testOrderHistoryPrefersWinningPriceLabelOverFirstYenAmount() {
  const orderContainer = createOrderContainer(
    '送料 10円 落札価格 2,530円 MD ゴールデンアックス',
    'MD ゴールデンアックス',
    'https://auctions.yahoo.co.jp/jp/auction/x1230699905'
  );
  const itemListRoot = {
    querySelectorAll(selector) {
      if (selector === 'li, article, tr') return [orderContainer];
      return [];
    }
  };
  const api = loadContentForTest('', '/my/won', {
    querySelector(selector) {
      if (selector === '#itm') return itemListRoot;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [orderContainer];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(orders.length, 1);
  assert.equal(orders[0].productId, 'x1230699905');
  assert.equal(orders[0].price, '2,530');
  assert.equal(Object.prototype.hasOwnProperty.call(orders[0], 'shippingFeeText'), false);
}

function testOrderHistoryExtractsTransactionUrl() {
  const orderContainer = createOrderContainer(
    '出品者に連絡してください 25円 6/1 05:08 商品ID：c1133337781',
    'NMB48 山岸奈津美 らしくない 通常版 封入特典 生写真',
    'https://auctions.yahoo.co.jp/jp/auction/c1133337781',
    ['25円'],
    [{ text: '取引連絡', href: 'https://contact.auctions.yahoo.co.jp/seller/top?aid=c1133337781' }]
  );
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [orderContainer];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(orders.length, 1);
  assert.equal(orders[0].productId, 'c1133337781');
  assert.equal(orders[0].transactionUrl, 'https://contact.auctions.yahoo.co.jp/seller/top?aid=c1133337781');
}

function testOrderHistoryIgnoresAuctionLinksWithoutTransactionContact() {
  const relatedItem = createOrderContainer(
    'recently won recommendation 5,000円 商品ID：v1231866422',
    'related recommendation item',
    'https://auctions.yahoo.co.jp/jp/auction/v1231866422',
    ['5,000円'],
    []
  );
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [relatedItem];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(orders.length, 0);
}

function testOrderHistoryExtractsUnlabeledWonPriceLine() {
  const orderContainer = createOrderContainer(
    '支払いを完了してください\nMD ゴールデンアックス\n2,530円\nストア\n5/23 22:26\n商品ID：x1230699905',
    'MD ゴールデンアックス',
    'https://auctions.yahoo.co.jp/jp/auction/x1230699905'
  );
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [orderContainer];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(orders.length, 1);
  assert.equal(orders[0].productId, 'x1230699905');
  assert.equal(orders[0].price, '2,530');
  assert.equal(orders[0].wonTimeText, '5/23 22:26');
}

function testOrderHistoryExtractsFirstYenAmountWhenTextIsFlattened() {
  const orderContainer = createOrderContainer(
    '支払いを完了してください MD ゴールデンアックス 2,530円 ストア 5/23 22:26 商品ID：x1230699905',
    'MD ゴールデンアックス',
    'https://auctions.yahoo.co.jp/jp/auction/x1230699905'
  );
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [orderContainer];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(orders.length, 1);
  assert.equal(orders[0].productId, 'x1230699905');
  assert.equal(orders[0].price, '2,530');
  assert.equal(orders[0].wonTimeText, '5/23 22:26');
}

function testOrderHistoryUsesPriceElementWhenTextContentMergesTitleCodeWithPrice() {
  // 真实 DOM：标题"...F26171"（独立 <p>）和价格"23,100円"（独立 <span>）相邻但分两个元素。
  // textContent 拼接 → "...F2617123,100円"，正则会错抓 2,617,123,100。
  // 修复：从容器内查找单独的"价格元素"（textContent 干净就是 23,100円）。
  const orderContainer = createOrderContainer(
    '商品が発送されました唐筆 【超品玉蘭蕊】5本 善連 双羊牌 羊毫筆 手彫り 牛骨 書道用筆 古い筆 F2617123,100円未使用ストア5/24 20:26商品ID：l1230196918',
    '唐筆 【超品玉蘭蕊】5本 善連 双羊牌 羊毫筆 手彫り 牛骨 書道用筆 古い筆 F26171',
    'https://auctions.yahoo.co.jp/jp/auction/l1230196918',
    ['23,100円']
  );
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [orderContainer];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(orders.length, 1);
  assert.equal(orders[0].productId, 'l1230196918');
  assert.equal(orders[0].price, '23,100');
}

function testOrderHistoryPriceElementAcceptsRealYenCharacter() {
  const orderContainer = createOrderContainer(
    '商品が発送されました 【美品】 バーグファベル 管理K261716,600円ストア6/15 22:08 商品ID：k1230268385',
    '【美品】 バーグファベル 管理K26171',
    'https://auctions.yahoo.co.jp/jp/auction/k1230268385',
    ['6,600円']
  );
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [orderContainer];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(orders.length, 1);
  assert.equal(orders[0].productId, 'k1230268385');
  assert.equal(orders[0].price, '6,600');
}

function testOrderHistoryFallbackTreatsCommaSeparatedNumberAsPrice() {
  // 没有独立价格元素时，兜底正则要求"千位逗号格式"或纯短数字，避免吃到 F2617123,100 这种粘连。
  const orderContainer = createOrderContainer(
    '空箱 SONY WM-DX100 カセットプレーヤー 元箱 本体無し 空き箱 説明書等有り 中古 現状品 管理ZI-80 31,500円 5/24 20:18 商品ID：k1230839207',
    '空箱 SONY WM-DX100 カセットプレーヤー 元箱 本体無し 空き箱 説明書等有り 中古 現状品 管理ZI-80',
    'https://auctions.yahoo.co.jp/jp/auction/k1230839207'
  );
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [orderContainer];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(orders.length, 1);
  assert.equal(orders[0].productId, 'k1230839207');
  assert.equal(orders[0].price, '31,500');
}

function testOrderHistoryKeepsWonTimeScopedToEachRow() {
  const first = createOrderContainer(
    '\u53d6\u5f15\u30ca\u30d3\u304b\u3089\u8cfc\u5165\u624b\u7d9a\u304d\u3092\u884c\u3063\u3066\u304f\u3060\u3055\u3044\n41,251\u5186\n\u30b9\u30c8\u30a2\n6/25 23:48\n\u5546\u54c1ID\uff1ag1234019868',
    '1\u5186 \u30d7\u30e9\u30c1\u30ca #3776 \u30da\u30f3\u5148',
    'https://auctions.yahoo.co.jp/jp/auction/g1234019868',
    ['41,251\u5186']
  );
  const second = createOrderContainer(
    '\u53d6\u5f15\u30ca\u30d3\u304b\u3089\u8cfc\u5165\u624b\u7d9a\u304d\u3092\u884c\u3063\u3066\u304f\u3060\u3055\u3044\n25,851\u5186\n\u30b9\u30c8\u30a2\n6/25 23:26\n\u5546\u54c1ID\uff1a1234017498',
    '1\u5186 \u4efb\u5929\u5802 GB \u904a\u622f\u738b',
    'https://auctions.yahoo.co.jp/jp/auction/1234017498',
    ['25,851\u5186']
  );
  const outer = {
    textContent: `${first.textContent}\n${second.textContent}`,
    querySelectorAll(selector) {
      if (selector === 'a[href*="/jp/auction/"]') {
        return [
          createTestAnchor('outer first', 'https://auctions.yahoo.co.jp/jp/auction/g1234019868'),
          createTestAnchor('outer second', 'https://auctions.yahoo.co.jp/jp/auction/1234017498')
        ];
      }
      if (selector === 'a') {
        return [
          createTestAnchor('\u53d6\u5f15\u9023\u7d61', 'https://contact.auctions.yahoo.co.jp/seller/top?aid=g1234019868'),
          createTestAnchor('\u53d6\u5f15\u9023\u7d61', 'https://contact.auctions.yahoo.co.jp/seller/top?aid=1234017498')
        ];
      }
      return [];
    }
  };
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [outer, first, second];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(orders.length, 2);
  assert.equal(orders[0].productId, 'g1234019868');
  assert.equal(orders[0].wonTimeText, '6/25 23:48');
  assert.equal(orders[1].productId, '1234017498');
  assert.equal(orders[1].wonTimeText, '6/25 23:26');
}

function testOrderHistoryUsesVisibleProductIdWhenRowContainsExtraAuctionLink() {
  const orderContainer = createOrderContainer(
    '\u51fa\u54c1\u8005\u306b\u9023\u7d61\u3057\u3066\u304f\u3060\u3055\u3044\n2,480\u5186\n6/26 11:29\n\u5546\u54c1ID\uff1ah1233553510',
    'LAVA \u30e8\u30ac\u30e9\u30b0',
    'https://auctions.yahoo.co.jp/jp/auction/h1233553510',
    ['2,480\u5186']
  );
  const productLink = orderContainer.querySelectorAll('a[href*="/jp/auction/"]')[0];
  const relatedLink = createTestAnchor('related auction', 'https://auctions.yahoo.co.jp/jp/auction/z9999999999');
  const originalQuerySelectorAll = orderContainer.querySelectorAll;
  orderContainer.querySelectorAll = selector => {
    if (selector === 'a[href*="/jp/auction/"]') return [productLink, relatedLink];
    return originalQuerySelectorAll.call(orderContainer, selector);
  };
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [orderContainer];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(orders.length, 1);
  assert.equal(orders[0].productId, 'h1233553510');
  assert.equal(orders[0].price, '2,480');
}

function testOrderHistoryParsesYahooWonListRowsAndSkipsOuterCard() {
  const first = createOrderContainer(
    '\u51fa\u54c1\u8005\u306b\u9023\u7d61\u3057\u3066\u304f\u3060\u3055\u3044\n2,480\u5186\n6/26 11:29\n\u5546\u54c1ID\uff1ah1233553510',
    'LAVA \u30e8\u30ac\u30e9\u30b0',
    'https://auctions.yahoo.co.jp/jp/auction/h1233553510',
    ['2,480\u5186'],
    [{ text: '\u53d6\u5f15\u9023\u7d61', href: 'https://contact.auctions.yahoo.co.jp/buyer/top?aid=h1233553510' }]
  );
  const second = createOrderContainer(
    '\u51fa\u54c1\u8005\u306b\u9023\u7d61\u3057\u3066\u304f\u3060\u3055\u3044\n2,480\u5186\n6/26 11:28\n\u5546\u54c1ID\uff1al1227821234',
    'LAVA \u30e8\u30ac\u30bf\u30aa\u30eb',
    'https://auctions.yahoo.co.jp/jp/auction/l1227821234',
    ['2,480\u5186'],
    [{ text: '\u53d6\u5f15\u9023\u7d61', href: 'https://contact.auctions.yahoo.co.jp/buyer/top?aid=l1227821234' }]
  );
  const outerCard = {
    textContent: `${first.textContent}\n${second.textContent}`,
    querySelectorAll(selector) {
      if (selector === 'a[href*="/jp/auction/"]') {
        return [
          ...first.querySelectorAll(selector),
          ...second.querySelectorAll(selector)
        ];
      }
      if (selector === 'a') {
        return [
          ...first.querySelectorAll(selector),
          ...second.querySelectorAll(selector)
        ];
      }
      return [];
    }
  };
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [outerCard, first, second];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(JSON.stringify(orders.map(order => order.productId)), JSON.stringify(['h1233553510', 'l1227821234']));
  assert.equal(JSON.stringify(orders.map(order => order.wonTimeText)), JSON.stringify(['6/26 11:29', '6/26 11:28']));
}

function testOrderHistoryCombinesInfoBlockAndActionLinkFromYahooWonListItem() {
  const first = createYahooWonListRow({
    productId: 'e1217420520',
    title: '\u30c7\u30f3\u30c9\u30ed\u30d0\u30c6\u30b9 1\u5dfb',
    priceText: '80\u5186',
    wonTimeText: '6/27 09:50',
    statusText: '\u51fa\u54c1\u8005\u306b\u9023\u7d61\u3057\u3066\u304f\u3060\u3055\u3044'
  });
  const second = createYahooWonListRow({
    productId: 'x1120628151',
    title: '\u975e\u58f2\u54c1 \u30d5\u30a1\u30df\u30de\u9650\u5b9a',
    priceText: '20\u5186',
    wonTimeText: '6/27 01:16',
    statusText: '\u767a\u9001\u9023\u7d61\u5f85\u3061\u3067\u3059'
  });
  const itemListRoot = {
    querySelectorAll(selector) {
      if (selector === ':scope > ul > li' || selector === 'ul > li') return [first, second];
      return [];
    }
  };
  const api = loadContentForTest('', '/my/won', {
    querySelector(selector) {
      if (selector === '#itm') return itemListRoot;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [first.infoBlock, second.infoBlock];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(JSON.stringify(orders.map(order => order.productId)), JSON.stringify(['e1217420520', 'x1120628151']));
  assert.equal(JSON.stringify(orders.map(order => order.wonTimeText)), JSON.stringify(['6/27 09:50', '6/27 01:16']));
  assert.equal(JSON.stringify(orders.map(order => order.price)), JSON.stringify(['80', '20']));
}

function testOrderImportHistoryScopesExtractionToYahooWonItemList() {
  const listRow = createOrderContainer(
    '\u51fa\u54c1\u8005\u306b\u9023\u7d61\u3057\u3066\u304f\u3060\u3055\u3044\n2,480\u5186\n6/26 11:29\n\u5546\u54c1ID\uff1ah1233553510',
    'LAVA \u30e8\u30ac\u30e9\u30b0',
    'https://auctions.yahoo.co.jp/jp/auction/h1233553510',
    ['2,480\u5186'],
    [{ text: '\u53d6\u5f15\u9023\u7d61', href: 'https://contact.auctions.yahoo.co.jp/buyer/top?aid=h1233553510' }]
  );
  const outsideRow = createOrderContainer(
    '\u30ed\u30b0\u30a4\u30f3\u5c65\u6b74\n999,999\u5186\n1/1 00:00\n\u5546\u54c1ID\uff1az9999999999',
    'outside item',
    'https://auctions.yahoo.co.jp/jp/auction/z9999999999',
    ['999,999\u5186'],
    [{ text: '\u53d6\u5f15\u9023\u7d61', href: 'https://contact.auctions.yahoo.co.jp/buyer/top?aid=z9999999999' }]
  );
  const itemListRoot = {
    querySelectorAll(selector) {
      if (selector === 'li, article, tr, div') return [listRow];
      return [];
    }
  };
  const api = loadContentForTest('', '/my/won', {
    querySelector(selector) {
      if (selector === '#itm') return itemListRoot;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [outsideRow, listRow];
      return [];
    }
  });

  const orders = api.extractOrderImportHistory();

  assert.equal(orders.length, 1);
  assert.equal(orders[0].productId, 'h1233553510');
  assert.equal(orders[0].wonTimeText, '6/26 11:29');
}

function testOrderImportHistoryExtractsStoreProductTypeFromWonRow() {
  const orderContainer = createOrderContainer(
    '\u53d6\u5f15\u30ca\u30d3\u304b\u3089\u8cfc\u5165\u624b\u7d9a\u304d\u3092\u884c\u3063\u3066\u304f\u3060\u3055\u3044\n25,851\u5186\n\u30b9\u30c8\u30a2\n6/25 23:26\n\u5546\u54c1ID\uff1a1234017498',
    '1\u5186 \u4efb\u5929\u5802 GB \u904a\u622f\u738b',
    'https://auctions.yahoo.co.jp/jp/auction/1234017498',
    ['25,851\u5186']
  );
  const itemListRoot = {
    querySelectorAll(selector) {
      if (selector === 'li, article, tr, div') return [orderContainer];
      return [];
    }
  };
  const api = loadContentForTest('', '/my/won', {
    querySelector(selector) {
      if (selector === '#itm') return itemListRoot;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [orderContainer];
      return [];
    }
  });

  const orders = api.extractOrderImportHistory();

  assert.equal(orders.length, 1);
  assert.equal(orders[0].productType, 'store');
}

function testOrderImportHistoryKeepsWonTimeAndTypeScopedToEachWonRow() {
  const normalRow = createOrderContainer(
    '\u51fa\u54c1\u8005\u306b\u9023\u7d61\u3057\u3066\u304f\u3060\u3055\u3044\n2,480\u5186\n6/26 11:29\n\u5546\u54c1ID\uff1ah1233553510',
    'LAVA \u30e8\u30ac\u30e9\u30b0',
    'https://auctions.yahoo.co.jp/jp/auction/h1233553510',
    ['2,480\u5186'],
    [{ text: '\u53d6\u5f15\u9023\u7d61', href: 'https://contact.auctions.yahoo.co.jp/buyer/top?aid=h1233553510' }]
  );
  const storeRow = createOrderContainer(
    '\u53d6\u5f15\u30ca\u30d3\u304b\u3089\u8cfc\u5165\u624b\u7d9a\u304d\u3092\u884c\u3063\u3066\u304f\u3060\u3055\u3044\n523\u5186\n\u672a\u4f7f\u7528\n\u30b9\u30c8\u30a2\n6/19 21:35\n\u5546\u54c1ID\uff1ao1113090605',
    '\u30d9\u30b9\u30c8\u30fb\u30aa\u30d6 \u30af\u30e9\u30b7\u30c3\u30af\u30b9',
    'https://auctions.yahoo.co.jp/jp/auction/o1113090605',
    ['523\u5186'],
    [{ text: '\u53d6\u5f15\u9023\u7d61', href: 'https://buy.auctions.yahoo.co.jp/order/status?auctionId=o1113090605' }]
  );
  const outerCard = {
    textContent: `${normalRow.textContent}\n${storeRow.textContent}`,
    querySelectorAll(selector) {
      if (selector === 'a[href*="/jp/auction/"]') {
        return [
          ...normalRow.querySelectorAll(selector),
          ...storeRow.querySelectorAll(selector)
        ];
      }
      if (selector === 'a') {
        return [
          ...normalRow.querySelectorAll(selector),
          ...storeRow.querySelectorAll(selector)
        ];
      }
      return [];
    }
  };
  const itemListRoot = {
    querySelectorAll(selector) {
      if (selector === 'li, article, tr, div') return [outerCard, normalRow, storeRow];
      return [];
    }
  };
  const api = loadContentForTest('', '/my/won', {
    querySelector(selector) {
      if (selector === '#itm') return itemListRoot;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      return [];
    }
  });

  const orders = api.extractOrderImportHistory();

  assert.equal(JSON.stringify(orders.map(order => order.productId)), JSON.stringify(['h1233553510', 'o1113090605']));
  assert.equal(JSON.stringify(orders.map(order => order.wonTimeText)), JSON.stringify(['6/26 11:29', '6/19 21:35']));
  assert.equal(JSON.stringify(orders.map(order => order.productType)), JSON.stringify(['normal', 'store']));
}

function testOrderHistoryExtractsStoreProductType() {
  const orderContainer = createOrderContainer(
    '\u53d6\u5f15\u30ca\u30d3\u304b\u3089\u8cfc\u5165\u624b\u7d9a\u304d\u3092\u884c\u3063\u3066\u304f\u3060\u3055\u3044\n25,851\u5186\n\u30b9\u30c8\u30a2\n6/25 23:26\n\u5546\u54c1ID\uff1a1234017498',
    '1\u5186 \u4efb\u5929\u5802 GB',
    'https://auctions.yahoo.co.jp/jp/auction/1234017498',
    ['25,851\u5186']
  );
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [orderContainer];
      return [];
    }
  });

  const orders = api.extractOrderHistory();

  assert.equal(orders.length, 1);
  assert.equal(orders[0].productType, 'store');
}

function testWonHistoryNextPageUsesSharedVisibleTextNormalizer() {
  const nextLink = createTestAnchor('next', 'https://auctions.yahoo.co.jp/my/won?page=2');
  nextLink.getAttribute = name => {
    if (name === 'rel') return 'next';
    if (name === 'href') return nextLink.href;
    if (name === 'aria-label') return '';
    return '';
  };
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'a[href]') return [nextLink];
      return [];
    }
  });

  assert.equal(api.findWonHistoryNextPageUrl(), 'https://auctions.yahoo.co.jp/my/won?page=2');
}

function testBiddingNextPageFindsYahooPaginationNextLink() {
  const nextLink = createTestAnchor('\u6b21\u3078', 'https://auctions.yahoo.co.jp/my/bidding?page=2');
  nextLink.getAttribute = name => {
    if (name === 'href') return '/my/bidding?page=2';
    if (name === 'data-cl-params') return '_cl_vmodule:pagination;_cl_link:next;_cl_position:1';
    if (name === 'aria-label') return '';
    return '';
  };
  const numberLink = createTestAnchor('2', 'https://auctions.yahoo.co.jp/my/bidding?page=2');
  numberLink.getAttribute = name => {
    if (name === 'href') return '/my/bidding?page=2';
    if (name === 'data-cl-params') return '_cl_vmodule:pagination;_cl_link:number;_cl_position:2';
    if (name === 'aria-label') return '';
    return '';
  };
  const api = loadContentForTest('', '/my/bidding', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'a[href]') return [numberLink, nextLink];
      return [];
    }
  });

  assert.equal(api.findBiddingNextPageUrl(), 'https://auctions.yahoo.co.jp/my/bidding?page=2');
}

function testBiddingItemsExtractsOutbidRebidRows() {
  const { container, link } = createBiddingContainer(
    '高値更新 再入札する 現在 1,500円 MD ゴールデンアックス',
    'MD ゴールデンアックス',
    'https://auctions.yahoo.co.jp/jp/auction/x1230699905',
    'https://example.com/item.jpg'
  );
  const api = loadContentForTest('', '/my/bidding', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'a[href*="/jp/auction/"]') return [link];
      return [];
    }
  });

  const items = api.extractBiddingItems();

  assert.equal(items.length, 1);
  assert.equal(items[0].productId, 'x1230699905');
  assert.equal(items[0].status, 'outbid');
  assert.equal(items[0].price, '1500');
  assert.equal(items[0].imageUrl, 'https://example.com/item.jpg');
}

function testBiddingItemsExtractsRemainingTimeFromListRow() {
  const timeElement = createBiddingTimeElement('\u6b8b\u308a\u6642\u9593', '5\u5206');
  const { container, link } = createBiddingContainer(
    '\u6700\u9ad8\u984d\u3067\u5165\u672d\u4e2d \u73fe\u5728 7,701\u5186',
    'DSR132 \u30d5\u30a3\u30cd\u30b9\u30ab\u30fc\u30c9',
    'https://auctions.yahoo.co.jp/jp/auction/b1230074910'
  );
  container.querySelectorAll = selector => {
    if (selector === 'a[href*="/jp/auction/"]') return [link];
    if (selector === 'div, span, p, li') return [timeElement];
    return [];
  };
  const api = loadContentForTest('', '/my/bidding', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'a[href*="/jp/auction/"]') return [link];
      return [];
    }
  });

  const items = api.extractBiddingItems();

  assert.equal(items.length, 1);
  assert.equal(items[0].remainingTimeText, '5\u5206');
}

function testBundleTransactionInfoValidatesQuantity() {
  const links = [
    createTestAnchor('商品A', 'https://auctions.yahoo.co.jp/jp/auction/c1133337781'),
    createTestAnchor('商品B', 'https://auctions.yahoo.co.jp/jp/auction/o1133346083')
  ];
  const api = loadContentForTest('まとめて取引を依頼できる商品 2件（落札数量：2）', '/seller/top', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'a[href*="/jp/auction/"]') return links;
      return [];
    }
  });

  const info = api.extractBundleTransactionInfo();

  assert.equal(info.available, true);
  assert.equal(info.expectedCount, 2);
  assert.equal(JSON.stringify(info.productIds), JSON.stringify(['c1133337781', 'o1133346083']));
  assert.equal(info.quantityMatched, true);
}

function testBundleTransactionInfoDetectsQuantityMismatch() {
  const links = [
    createTestAnchor('商品A', 'https://auctions.yahoo.co.jp/jp/auction/c1133337781'),
    createTestAnchor('商品B', 'https://auctions.yahoo.co.jp/jp/auction/o1133346083')
  ];
  const api = loadContentForTest('まとめて取引を依頼できる商品 3件（落札数量：3）', '/seller/top', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'a[href*="/jp/auction/"]') return links;
      return [];
    }
  });

  const info = api.extractBundleTransactionInfo();

  assert.equal(info.expectedCount, 3);
  assert.equal(info.quantityMatched, false);
}

function testBundleTransactionInfoAcceptsRedesignedQuantityLabel() {
  const links = [
    createTestAnchor('\u5546\u54c1A', 'https://auctions.yahoo.co.jp/jp/auction/j1235170940'),
    createTestAnchor('\u5546\u54c1B', 'https://auctions.yahoo.co.jp/jp/auction/x1235165336')
  ];
  const bodyText = '\u3053\u306e\u5546\u54c1\u306f\u307e\u3068\u3081\u3066\u53d6\u5f15\u304c\u53ef\u80fd\u3067\u3059 2\u4ef6\uff08\u6570\u91cf\uff1a2\uff09';
  const api = loadContentForTest(bodyText, '/trade/top?aid=x1235165336', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'a[href*="/jp/auction/"]') return links;
      return [];
    }
  });

  const info = api.extractBundleTransactionInfo();

  assert.equal(info.available, true);
  assert.equal(info.expectedCount, 2);
  assert.equal(JSON.stringify(info.productIds), JSON.stringify(['j1235170940', 'x1235165336']));
  assert.equal(info.quantityMatched, true);
}

function testBundleTransactionInfoDetectsPopupBundleText() {
  const links = [
    createTestAnchor('商品A', 'https://auctions.yahoo.co.jp/jp/auction/m1114324624'),
    createTestAnchor('商品B', 'https://auctions.yahoo.co.jp/jp/auction/o1133346083'),
    createTestAnchor('商品C', 'https://auctions.yahoo.co.jp/jp/auction/c1133337781')
  ];
  const bodyText = '\u3053\u306e\u5546\u54c1\u306f\u3001\u307e\u3068\u3081\u3066\u53d6\u5f15\u304c\u3067\u304d\u307e\u3059\u3002 3\u4ef6\uff08\u843d\u672d\u6570\u91cf\uff1a3\uff09';
  const api = loadContentForTest(bodyText, '/seller/top', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'a[href*="/jp/auction/"]') return links;
      return [];
    }
  });

  const info = api.extractBundleTransactionInfo();

  assert.equal(info.available, true);
  assert.equal(info.expectedCount, 3);
  assert.equal(info.quantityMatched, true);
}

function testDetectBundleRequestedComplete() {
  const legacyApi = loadContentForTest('まとめて取引を依頼中です。 出品者からの連絡をお待ちください。', '/seller/top');
  const redesignedApi = loadContentForTest(
    'まとめて取引を依頼中です。\n出品者からの連絡をお待ちください。',
    '/trade/top?aid=x1235165336'
  );

  assert.equal(legacyApi.detectBundleRequestedComplete(), true);
  assert.equal(redesignedApi.detectBundleRequestedComplete(), true);
}

function testTransactionPageYahooIdTextDoesNotMeanLoggedOut() {
  const api = loadContentForTest('Yahoo! JAPAN ID ????? ????', '/seller/top?aid=u1231519486');

  assert.equal(api.detectYahooLoginStatus().status, 'ok');
}

function testLoginUrlStillMeansLoggedOut() {
  const api = loadContentForTest('Yahoo! JAPAN ID ??????????', '/login', {
    href: 'https://login.yahoo.co.jp/config/login'
  });

  assert.equal(api.detectYahooLoginStatus().status, 'failed');
}

function testExplicitLoginPromptTextDoesNotMeanLoggedOutWithoutLoginUrl() {
  const api = loadContentForTest('\u30ed\u30b0\u30a4\u30f3\u304c\u5fc5\u8981\u3067\u3059', '/my/won', {
    href: 'https://auctions.yahoo.co.jp/my/won'
  });

  assert.equal(api.detectYahooLoginStatus().status, 'ok');
}

function testWonPageSeparatedLoginAndRequiredWordsDoNotMeanLoggedOut() {
  const api = loadContentForTest(
    '\u30ed\u30b0\u30a4\u30f3\u5c65\u6b74\n\u843d\u672d\u5206\n\u304a\u5c4a\u3051\u5730\u57df \u5fc5\u8981\n\u5546\u54c1ID\uff1ah1233553510',
    '/my/won',
    { href: 'https://auctions.yahoo.co.jp/my/won' }
  );

  assert.equal(api.detectYahooLoginStatus().status, 'ok');
}

function testWonPageItemListOverridesGlobalLoginPromptText() {
  const api = loadContentForTest(
    '\u30ed\u30b0\u30a4\u30f3\u304c\u5fc5\u8981\u3067\u3059\n\u843d\u672d\u5206\n\u5546\u54c1ID\uff1ah1233553510',
    '/my/won',
    {
      href: 'https://auctions.yahoo.co.jp/my/won',
      querySelector(selector) {
        if (selector === '#itm a[href*="/jp/auction/"]') {
          return createTestAnchor('item', 'https://auctions.yahoo.co.jp/jp/auction/h1233553510');
        }
        return null;
      }
    }
  );

  assert.equal(api.detectYahooLoginStatus().status, 'ok');
}

async function testProductPageLoginHintDoesNotShortCircuitBidExecution() {
  const api = loadContentForTest(
    '\u5546\u54c1\u60c5\u5831 \u30ed\u30b0\u30a4\u30f3\u304c\u5fc5\u8981\u306a\u6a5f\u80fd\u304c\u3042\u308a\u307e\u3059',
    '/jp/auction/f1232542390'
  );

  const result = await api.executeBidV3(9600, { currentPrice: 9341, userMaxPrice: 10560, taxType: 'tax_included' });

  assert.equal(result.success, false);
  assert.notEqual(result.error, '\u9700\u8981\u767b\u5f55 Yahoo');
  assert.equal(result.error, 'bid button not found');
}

function testClickTransactionContactForProduct() {
  const contact = createTestAnchor('取引連絡', 'https://contact.auctions.yahoo.co.jp/seller/top?aid=m1114324624');
  const auction = createTestAnchor('商品', 'https://auctions.yahoo.co.jp/jp/auction/m1114324624');
  const container = {
    textContent: '商品ID：m1114324624',
    querySelectorAll(selector) {
      if (selector === 'a[href*="/jp/auction/"]') return [auction];
      if (selector === 'a, button, input[type="button"], input[type="submit"]') return [contact];
      return [];
    }
  };
  const api = loadContentForTest('', '/my/won', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'li, article, tr, div') return [container];
      return [];
    }
  });

  const result = api.clickTransactionContactForProduct('m1114324624');

  assert.equal(result.success, true);
  assert.equal(result.href, 'https://contact.auctions.yahoo.co.jp/seller/top?aid=m1114324624');
  assert.equal(contact.clicked, false);
}

function testClickBundleTransactionActionFindsRequestButton() {
  const requestButton = createTestElement('\u307e\u3068\u3081\u3066\u53d6\u5f15\u3092\u4f9d\u983c\u3059\u308b');
  requestButton.tagName = 'BUTTON';
  const api = loadContentForTest('', '/seller/top', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'button, a, input[type="button"], input[type="submit"]') return [requestButton];
      if (selector === '*') return [requestButton];
      return [];
    }
  });

  const result = api.clickBundleTransactionAction('start');

  assert.equal(result.success, true);
}

function testClickBundleTransactionActionIgnoresInstructionText() {
  const heading = createTestElement('\u307e\u3068\u3081\u3066\u53d6\u5f15\u3092\u4f9d\u983c\u3059\u308b\u305f\u3081\u306b\u3001\u5546\u54c1\u3092\u53d7\u3051\u53d6\u308b\u90fd\u9053\u5e9c\u770c\u3092\u9078\u629e\u3057\u3066\u304f\u3060\u3055\u3044');
  heading.tagName = 'DIV';
  const requestButton = createTestElement('\u307e\u3068\u3081\u3066\u53d6\u5f15\u3092\u4f9d\u983c\u3059\u308b');
  requestButton.tagName = 'BUTTON';
  const api = loadContentForTest('', '/seller/top', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'button, a, input[type="button"], input[type="submit"]') return [requestButton];
      if (selector === '*') return [heading, requestButton];
      return [];
    }
  });

  const result = api.clickBundleTransactionAction('start');

  assert.equal(result.success, true);
  assert.equal(requestButton.clicked, true);
}

function testClickBundleTransactionActionFindsInputRoleButtonParent() {
  const roleButton = createTestElement('');
  roleButton.tagName = 'DIV';
  roleButton.getAttribute = name => name === 'role' ? 'button' : '';
  roleButton.hasAttribute = name => name === 'role';
  const label = createTestElement('\u53d6\u5f15\u60c5\u5831\u3092\u5165\u529b\u3059\u308b');
  label.tagName = 'SPAN';
  label.closest = selector => selector.includes('[role="button"]') ? roleButton : null;
  const api = loadContentForTest('', '/buyer/top', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'button, a, input[type="button"], input[type="submit"], [role="button"], [onclick], [tabindex], [data-cl-params]') return [roleButton];
      if (selector === '*') return [label, roleButton];
      return [];
    }
  });

  const state = api.getBundleTransactionActionState();
  const result = api.clickBundleTransactionAction('input');

  assert.equal(state.canInputTransaction, true);
  assert.equal(result.success, true);
  assert.equal(roleButton.clicked, true);
}

function testBundleTransactionActionStateDetectsDecideButton() {
  const decideButton = createTestElement('\u6c7a\u5b9a\u3059\u308b');
  decideButton.tagName = 'BUTTON';
  const api = loadContentForTest('', '/seller/confirm', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'button, a, input[type="button"], input[type="submit"]') return [decideButton];
      if (selector === '*') return [decideButton];
      return [];
    }
  });

  const state = api.getBundleTransactionActionState();

  assert.equal(state.canDecide, true);
  assert.equal(state.complete, false);
}

function testBundleTransactionActionStateDetectsReviewButtonAsDecide() {
  const reviewButton = createTestElement('\u78ba\u8a8d\u3059\u308b');
  reviewButton.tagName = 'BUTTON';
  const api = loadContentForTest('', '/buyer/input', {
    querySelectorAll(selector) {
      if (selector === 'script') return [];
      if (selector === 'button, a, input[type="button"], input[type="submit"]') return [reviewButton];
      if (selector === '*') return [reviewButton];
      return [];
    }
  });

  const state = api.getBundleTransactionActionState();
  const clickResult = api.clickBundleTransactionAction('decide');

  assert.equal(state.canDecide, true);
  assert.equal(clickResult.success, true);
  assert.equal(reviewButton.clicked, true);
}

function testBundleRejectedStateFindsSingleTransactionStart(label, expected = true, pathname = '/trade/top?aid=w1239811853', href = '/trade/edit?aid=w1239811853', formAction = '') {
  const closeButton = createTestElement('');
  closeButton.value = '\u9589\u3058\u308b';
  closeButton.tagName = 'INPUT';
  const singleStartButton = createTestElement(label);
  singleStartButton.tagName = 'A';
  singleStartButton.href = href;
  singleStartButton.form = { action: formAction };
  const api = loadContentForTest(
    '\u53d6\u5f15\u5185\u5bb9\u3092\u78ba\u8a8d\u3057\u3066\u304f\u3060\u3055\u3044\u3002 \u51fa\u54c1\u8005\u304c\u5358\u54c1\u3067\u306e\u53d6\u5f15\u3092\u5e0c\u671b\u3057\u305f\u305f\u3081\u3001\u5546\u54c1\u3054\u3068\u306b\u53d6\u5f15\u3092\u884c\u3063\u3066\u304f\u3060\u3055\u3044\u3002',
    pathname,
    {
      querySelectorAll(selector) {
        if (selector === 'script') return [];
        if (selector === 'button, a, input[type="button"], input[type="submit"], [role="button"], [onclick], [tabindex], [data-cl-params]') {
          return [closeButton, singleStartButton];
        }
        if (selector === '*') return [closeButton, singleStartButton];
        return [];
      }
    }
  );

  const state = api.getBundleTransactionActionState();
  const clickResult = api.clickBundleTransactionAction('singleStart');

  assert.equal(state.bundleRejected, true);
  assert.equal(state.canCloseBundleNotice, true);
  assert.equal(state.canStartSingleTransaction, expected);
  assert.equal(clickResult.success, expected);
  assert.equal(Boolean(singleStartButton.clicked), expected);
}

function testTransactionStartDoesNotClickPaymentControls() {
  for (const [pathname, label, action, allowed] of [
    ['/buyer/payment/input', '確認する', 'decide', false],
    ['/buyer/payment/confirm', '購入を確定する', 'confirm', false],
    ['/buyer/payment/confirm', '確定する', 'confirm', false],
    ['/buyer/payment/input', '購入手続きをする', 'singleStart', false],
    ['/buyer/edit', '購入を確定する', 'confirm', false],
    ['/trade/edit', '確定する', 'confirm', true],
    ['/buyer/edit', '確定する', 'confirm', true],
    ['/buyer/edit', '決定する', 'decide', true]
  ]) {
    const button = createTestElement(label);
    button.tagName = 'BUTTON';
    const api = loadContentForTest(label, pathname, {
      querySelectorAll(selector) {
        if (selector === 'script') return [];
        if (selector === '*' || selector.includes('button, a')) return [button];
        return [];
      }
    });
    const state = api.getBundleTransactionActionState();
    if (pathname.includes('/payment/')) {
      assert.equal(state.canDecide, false);
      assert.equal(state.canConfirm, false);
      assert.equal(state.canStartSingleTransaction, false);
    }
    assert.equal(api.clickBundleTransactionAction(action).success, allowed, pathname + label);
    assert.equal(Boolean(button.clicked), allowed, pathname + label);
  }
}

function testBundleTransactionActionStateDetectsPlacementOkModal() {
  const okButton = createTestElement('OK');
  okButton.tagName = 'BUTTON';
  const api = loadContentForTest(
    '\u7f6e\u304d\u914d\u5834\u6240\uff08\u7384\u95a2\u524d\uff09\u304c\u521d\u671f\u8a2d\u5b9a\u3055\u308c\u307e\u3057\u305f',
    '/buyer/edit',
    {
      querySelectorAll(selector) {
        if (selector === 'script') return [];
        if (selector === 'button, a, input[type="button"], input[type="submit"], [role="button"], [onclick], [tabindex], [data-cl-params]') return [okButton];
        if (selector === '*') return [okButton];
        return [];
      }
    }
  );

  const state = api.getBundleTransactionActionState();
  const clickResult = api.clickBundleTransactionAction('placementOk');

  assert.equal(state.canPlacementOk, true);
  assert.equal(clickResult.success, true);
  assert.equal(okButton.clicked, true);
}

function testBundleTransactionActionStateDetectsWaitingShippingPaymentAmount() {
  const api = loadContentForTest('\u304a\u652f\u6255\u3044\u60c5\u5831 \u652f\u6255\u3044\u91d1\u984d \uff1a \u9001\u6599\u6c7a\u5b9a\u5f8c\u3001\u78ba\u5b9a\u3057\u307e\u3059\u3002', '/seller/top');
  const state = api.getBundleTransactionActionState();

  assert.equal(api.detectWaitingShippingPaymentAmount(), true);
  assert.equal(state.waitingShipping, true);
}

function testBundleTransactionActionStateDetectsPaymentReadyPage() {
  const paymentButton = createTestElement('Yahoo!\u304b\u3093\u305f\u3093\u6c7a\u6e08\u3067\u652f\u6255\u3046');
  paymentButton.tagName = 'A';
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\u306b\u53d6\u5f15\u60c5\u5831\u306e\u9023\u7d61\u3092\u3057\u307e\u3057\u305f\u3002\u5f15\u304d\u7d9a\u304d\u3001\u652f\u6255\u3044\u3092\u884c\u3063\u3066\u304f\u3060\u3055\u3044\u3002',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector === 'script') return [];
        if (selector === 'button, a, input[type="button"], input[type="submit"], [role="button"], [onclick], [tabindex], [data-cl-params]') return [paymentButton];
        if (selector === '*') return [paymentButton];
        return [];
      }
    }
  );

  const state = api.getBundleTransactionActionState();

  assert.equal(state.paymentReady, true);
}

function testBundleTransactionActionStateDetectsBuyerDeletedCancellation() {
  const api = loadContentForTest(
    '\u843d\u672d\u8005\u524a\u9664\u3055\u308c\u305f\u305f\u3081\u3001\u53d6\u5f15\u306f\u3067\u304d\u307e\u305b\u3093\u3002 \u904e\u53bb\u306e\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8\u306e\u95b2\u89a7\u306e\u307f\u53ef\u80fd\u3067\u3059\u3002',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector === '.acMdStatusCmt .elAdvnc p.fntB') {
          return [createTestElement('\u843d\u672d\u8005\u524a\u9664\u3055\u308c\u305f\u305f\u3081\u3001\u53d6\u5f15\u306f\u3067\u304d\u307e\u305b\u3093\u3002')];
        }
        return [];
      }
    }
  );
  const state = api.getBundleTransactionActionState();

  assert.equal(state.cancelled, true);

  const cancelledState = loadContentForTest(
    '\u53d6\u5f15\u304c\u30ad\u30e3\u30f3\u30bb\u30eb\u3055\u308c\u307e\u3057\u305f\u3002',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector === 'main header p.sc-5968173-0 span, main header p.sc-5968173-0') {
          return [createTestElement('\u53d6\u5f15\u304c\u30ad\u30e3\u30f3\u30bb\u30eb\u3055\u308c\u307e\u3057\u305f\u3002')];
        }
        return [];
      }
    }
  ).getBundleTransactionActionState();

  assert.equal(cancelledState.cancelled, true);
}

function testBundleTransactionActionStateUsesPrimaryStatusText() {
  const api = loadContentForTest(
    [
      '\u843d\u672d\u304a\u3081\u3067\u3068\u3046\u3054\u3056\u3044\u307e\u3059\u3002',
      '\u8cfc\u5165\u624b\u7d9a\u304d\u3092\u884c\u3063\u3066\u304f\u3060\u3055\u3044\u3002',
      '\u30e1\u30c3\u30bb\u30fc\u30b8',
      '\u671f\u9650\u5f8c\u306f\u843d\u672d\u8005\u524a\u9664\u3055\u308c\u3001\u53d6\u5f15\u306f\u3067\u304d\u307e\u305b\u3093\u3068\u3044\u3046\u8aac\u660e\u6587'
    ].join('\n'),
    '/order/status',
    {
      querySelectorAll(selector) {
        if (selector === 'main header p.sc-5968173-0 span, main header p.sc-5968173-0') {
          return [createTestElement('\u843d\u672d\u304a\u3081\u3067\u3068\u3046\u3054\u3056\u3044\u307e\u3059\u3002\n\u8cfc\u5165\u624b\u7d9a\u304d\u3092\u884c\u3063\u3066\u304f\u3060\u3055\u3044\u3002')];
        }
        return [];
      }
    }
  );

  assert.equal(api.getBundleTransactionActionState().cancelled, false);
}

function testExtractWaitingShippingScanResultFindsShippingFee() {
  const api = loadContentForTest(
    '\u304a\u652f\u6255\u3044\u60c5\u5831 \u652f\u6255\u3044\u91d1\u984d \uff1a 2,560\u5186\uff08\u843d\u672d\u4fa1\u683c\uff1a1,500\u5186 \u6570\u91cf\uff1a1\u500b \u9001\u6599\uff1a1,060\u5186\uff09 \u652f\u6255\u3044\u671f\u9650',
    '/seller/top'
  );
  const result = api.extractWaitingShippingScanResult();

  assert.equal(result.hasShippingFee, true);
  assert.equal(result.shippingFeeText, '1060\u5186');
  assert.equal(result.pending, false);
}

function testExtractWaitingShippingScanResultDoesNotUseTotalPayment() {
  const api = loadContentForTest(
    '\u652f\u6255\u3044\u91d1\u984d \uff1a 2,560\u5186\uff08\u843d\u672d\u4fa1\u683c\uff1a1,500\u5186 \u6570\u91cf\uff1a1\u500b \u9001\u6599\uff1a1,060\u5186\uff09',
    '/seller/top'
  );

  assert.notEqual(api.extractWaitingShippingScanResult().shippingFeeText, '2560\u5186');
}

function testExtractWaitingShippingScanResultDetectsPendingShipping() {
  const api = loadContentForTest(
    '\u304a\u652f\u6255\u3044\u60c5\u5831 \u652f\u6255\u3044\u91d1\u984d \uff1a \u9001\u6599\u6c7a\u5b9a\u5f8c\u3001\u78ba\u5b9a\u3057\u307e\u3059\u3002 \u652f\u6255\u3044\u671f\u9650',
    '/seller/top'
  );
  const result = api.extractWaitingShippingScanResult();

  assert.equal(result.hasShippingFee, false);
  assert.equal(result.shippingFeeText, '');
  assert.equal(result.pending, true);
}

function testExtractWaitingShippingScanResultDetectsCancellation() {
  const api = loadContentForTest(
    '\u843d\u672d\u8005\u524a\u9664\u3055\u308c\u305f\u305f\u3081\u3001\u53d6\u5f15\u306f\u3067\u304d\u307e\u305b\u3093\u3002\u904e\u53bb\u306e\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8\u306e\u95b2\u89a7\u306e\u307f\u53ef\u80fd\u3067\u3059\u3002',
    '/buyer/top'
  );

  assert.equal(api.extractWaitingShippingScanResult().type, 'cancelled');
}

function testExtractWaitingShippingScanResultPendingBeatsOtherShippingText() {
  const api = loadContentForTest(
    '\u5546\u54c1\u540d \u9001\u6599\uff1a1,060\u5186 \u304a\u652f\u6255\u3044\u60c5\u5831 \u652f\u6255\u3044\u91d1\u984d \uff1a \u9001\u6599\u6c7a\u5b9a\u5f8c\u3001\u78ba\u5b9a\u3057\u307e\u3059\u3002 \u652f\u6255\u3044\u671f\u9650',
    '/seller/top'
  );
  const result = api.extractWaitingShippingScanResult();

  assert.equal(result.hasShippingFee, false);
  assert.equal(result.shippingFeeText, '');
  assert.equal(result.pending, true);
}

function testExtractBundleScanResultDetectsWaitingForSellerAgreement() {
  const api = loadContentForTest('\u307e\u3068\u3081\u3066\u53d6\u5f15\u3092\u4f9d\u983c\u4e2d\u3067\u3059\u3002\u51fa\u54c1\u8005\u304b\u3089\u306e\u9023\u7d61\u3092\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002', '/seller/top');
  const result = api.extractBundleScanResult();

  assert.equal(result.type, 'waiting_agreement');
}

function testExtractBundleScanResultDetectsChildAgreementPopup() {
  const api = loadContentForTest('\u51fa\u54c1\u8005\u304c\u3001\u3053\u306e\u5546\u54c1\u3092\u542b\u3081\u305f\u307e\u3068\u3081\u3066\u53d6\u5f15\u306b\u540c\u610f\u3057\u307e\u3057\u305f\u3002 \u53d6\u5f15\u5185\u5bb9\u3092\u3054\u78ba\u8a8d\u304f\u3060\u3055\u3044\u3002', '/seller/top');
  const result = api.extractBundleScanResult();

  assert.equal(result.type, 'child_agreed');
}

function testExtractBundleScanResultDetectsMainAgreementPopup() {
  const api = loadContentForTest('\u51fa\u54c1\u8005\u304c\u307e\u3068\u3081\u3066\u53d6\u5f15\u306b\u540c\u610f\u3057\u307e\u3057\u305f\u3002\u51fa\u54c1\u8005\u304b\u3089\u914d\u9001\u65b9\u6cd5\u306e\u9023\u7d61\u304c\u5c4a\u3044\u3066\u3044\u307e\u3059\u3002\u78ba\u8a8d\u3057\u53d6\u5f15\u60c5\u5831\u306e\u5165\u529b\u3078\u9032\u3093\u3067\u304f\u3060\u3055\u3044\u3002', '/seller/top');
  const result = api.extractBundleScanResult();

  assert.equal(result.type, 'main_agreed');
}

function testExtractBundleScanResultPrefersInputRequiredWhenInputLinkExists() {
  const inputLink = createTestElement('\u53d6\u5f15\u60c5\u5831\u3092\u5165\u529b\u3059\u308b');
  inputLink.tagName = 'A';
  inputLink.href = '/buyer/edit?aid=s1113817953';
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\u304c\u307e\u3068\u3081\u3066\u53d6\u5f15\u306b\u540c\u610f\u3057\u307e\u3057\u305f\u3002\u51fa\u54c1\u8005\u304b\u3089\u914d\u9001\u65b9\u6cd5\u306e\u9023\u7d61\u304c\u5c4a\u3044\u3066\u3044\u307e\u3059\u3002',
    '/seller/top',
    {
      querySelectorAll(selector) {
        if (selector === 'script') return [];
        if (selector === 'button, a, input[type="button"], input[type="submit"], [role="button"], [onclick], [tabindex], [data-cl-params]') return [inputLink];
        if (selector === '*') return [inputLink];
        return [];
      }
    }
  );
  const result = api.extractBundleScanResult();

  assert.equal(result.type, 'input_required');
}

function testExtractBundleScanResultDetectsInputRequiredPage() {
  const api = loadContentForTest('\u51fa\u54c1\u8005\u304c\u307e\u3068\u3081\u3066\u53d6\u5f15\u306b\u540c\u610f\u3057\u307e\u3057\u305f\u3002\u914d\u9001\u65b9\u6cd5\u3092\u78ba\u8a8d\u3057\u53d6\u5f15\u60c5\u5831\u3092\u5165\u529b\u3057\u3066\u304f\u3060\u3055\u3044\u3002', '/seller/top');
  const result = api.extractBundleScanResult();

  assert.equal(result.type, 'input_required');
}

function testMultipleBundleMethodsWaitForFinalShipping() {
  const list = '配送方法：クリックポスト（240円） おてがる配送 ゆうパケットポストmini（180円） ゆうパケット（230円） ゆうパケットプラス（440円）';
  const payment = 'お支払い情報 支払い金額 4,196円（落札合計金額：4,016円 送料：180円）';
  const input = Object.assign(createTestElement('取引情報を入力する'), {tagName:'A'});
  const withInput = { querySelectorAll: selector => selector.startsWith('button, a,') ? [input] : [] };
  for (const text of [list, '配送方法：A（440円） B（180円）', list + payment]) {
    const result = loadContentForTest(text, '/trade/top', withInput).extractBundleScanResult();
    assert.equal(result.type, 'input_required');
    assert.equal(result.multipleShippingMethods, true);
    assert.equal(result.bundleShippingFeeText, undefined);
  }
  const top = { tradeInfo: { bundleInfo: { shipMethods: [240,180,230,440].map(price => ({ price })) } } };
  const data = { querySelector: selector => selector === 'script#__NEXT_DATA__'
    ? { textContent: JSON.stringify({props:{pageProps:{initialState:{top}}}}) } : null };
  const scan = (text, options = {}, requireConfirmedFee = false) =>
    loadContentForTest(text, '/trade/top', options).extractBundleScanResult(undefined, requireConfirmedFee);
  assert.equal(scan(list).type, 'shipping_pending');
  assert.equal(scan('配送方法：A（240円）', data).type, 'shipping_pending');
  assert.equal(scan('配送方法：A（240円）', {}, true).type, 'shipping_pending');
  assert.equal(scan(payment + ' 取引メッセージ 送料：440円', data).bundleShippingFeeText, '180円');
  assert.equal(scan(list + ' 支払い金額：送料決定後に確定します').type, 'shipping_pending');
  assert.equal(scan(payment + ' 送料：440円', data).type, 'shipping_pending');
  assert.equal(scan('出品者が単品での取引を希望した ' + list, data).type, 'bundle_rejected');
  assert.equal(scan('この商品を含めたまとめて取引に同意しました ' + list, data).type, 'child_agreed');
  assert.equal(scan('配送方法：A（240円）').bundleShippingFeeText, '240円');
}

function testExtractBundleScanResultExtractsDeliveryMethodShippingFee() {
  const api = loadContentForTest('\u307e\u3068\u3081\u3066\u53d6\u5f15\u306e\u914d\u9001\u65b9\u6cd5 \u914d\u9001\u65b9\u6cd5 \uff1a \u5b9a\u5f62\u90f5\u4fbf \uff08110\u5186\uff09', '/seller/top');
  const result = api.extractBundleScanResult();

  assert.equal(result.type, 'shipping_ready');
  assert.equal(result.bundleShippingFeeText, '110\u5186');
}

function testExtractBundleScanResultExtractsPaymentShippingFee() {
  const api = loadContentForTest('\u304a\u652f\u6255\u3044\u60c5\u5831 \u652f\u6255\u3044\u91d1\u984d\uff1a87,620\u5186\uff08\u843d\u672d\u4fa1\u683c\uff1a86,000\u5186 \u6570\u91cf\uff1a1\u500b \u9001\u6599\uff1a1,620\u5186\uff09', '/seller/top');
  const result = api.extractBundleScanResult();

  assert.equal(result.type, 'shipping_ready');
  assert.equal(result.bundleShippingFeeText, '1620\u5186');
}

function testExtractBundleScanResultKeepsSellerPaidPaymentShippingText() {
  const api = loadContentForTest('\u304a\u652f\u6255\u3044\u60c5\u5831 \u652f\u6255\u3044\u91d1\u984d \uff1a 2,800\u5186\uff08\u843d\u672d\u5408\u8a08\u91d1\u984d\uff1a2,800\u5186 \u9001\u6599\uff1a\u51fa\u54c1\u8005\u8ca0\u62c5\uff09 Yahoo!\u304b\u3093\u305f\u3093\u6c7a\u6e08\u3067\u652f\u6255\u3046', '/seller/top');
  const result = api.extractBundleScanResult();

  assert.equal(result.type, 'shipping_ready');
  assert.equal(result.bundleShippingFeeText, '\u51fa\u54c1\u8005\u8ca0\u62c5');
}

function testExtractBundleScanResultKeepsFreePaymentShippingText() {
  const api = loadContentForTest('\u304a\u652f\u6255\u3044\u60c5\u5831 \u652f\u6255\u3044\u91d1\u984d \uff1a 2,800\u5186\uff08\u843d\u672d\u5408\u8a08\u91d1\u984d\uff1a2,800\u5186 \u9001\u6599\uff1a\u7121\u6599\uff09 Yahoo!\u304b\u3093\u305f\u3093\u6c7a\u6e08\u3067\u652f\u6255\u3046', '/seller/top');
  const result = api.extractBundleScanResult();

  assert.equal(result.type, 'shipping_ready');
  assert.equal(result.bundleShippingFeeText, '\u7121\u6599');
}

function testExtractBundleScanResultKeepsCodPaymentShippingText() {
  const api = loadContentForTest('\u304a\u652f\u6255\u3044\u60c5\u5831 \u652f\u6255\u3044\u91d1\u984d \uff1a 2,800\u5186\uff08\u843d\u672d\u5408\u8a08\u91d1\u984d\uff1a2,800\u5186 \u9001\u6599\uff1a\u7740\u6255\u3044\uff09 Yahoo!\u304b\u3093\u305f\u3093\u6c7a\u6e08\u3067\u652f\u6255\u3046', '/seller/top');
  const result = api.extractBundleScanResult();

  assert.equal(result.type, 'shipping_ready');
  assert.equal(result.bundleShippingFeeText, '\u7740\u6255\u3044');
}

function testExtractBundleScanResultDetectsBundleRejected() {
  const api = loadContentForTest('\u53d6\u5f15\u5185\u5bb9\u3092\u78ba\u8a8d\u3057\u3066\u304f\u3060\u3055\u3044\u3002 \u51fa\u54c1\u8005\u304c\u5358\u54c1\u3067\u306e\u53d6\u5f15\u3092\u5e0c\u671b\u3057\u305f\u305f\u3081\u3001\u5546\u54c1\u3054\u3068\u306b\u53d6\u5f15\u3092\u884c\u3063\u3066\u304f\u3060\u3055\u3044\u3002', '/seller/top');
  const result = api.extractBundleScanResult();

  assert.equal(result.type, 'bundle_rejected');
}

function testBundleScanNoticePriorityAndVisibility() {
  const rejected = '取引内容を確認してください。出品者が単品での取引を希望したため、商品ごとに取引を行ってください。';
  const child = '出品者が、この商品を含めたまとめて取引に同意しました。';
  for (const shipping of ['送料：500円', '送料：0円', '送料：無料']) {
    const payment = '支払い金額：4,500円 ' + shipping;
    for (const [notice, expected] of [[rejected, 'bundle_rejected'], [child, 'child_agreed']]) {
      const api = loadContentForTest(notice + ' ' + payment, '/buyer/top');
      const result = api.extractBundleScanResult();
      assert.equal(result.type, expected);
      assert.equal(result.bundleShippingFeeText, undefined);
    }
    assert.equal(loadContentForTest('出品者がまとめて取引に同意しました。 ' + payment, '/buyer/top').extractBundleScanResult().type, 'shipping_ready');
  }
  const payment = '支払い金額：4,500円 送料：500円';
  for (const noticeText of [rejected, child]) {
    const notice = createTestElement(noticeText);
    const options = {
      visibleBodyText: payment,
      querySelectorAll(selector) { return selector.startsWith('.acMdStatusCmt,') ? [notice] : []; }
    };
    // A visible dialog wins even when the payment region is also present.
    assert.equal(loadContentForTest(payment, '/buyer/top', options).extractBundleScanResult().type,
      noticeText === rejected ? 'bundle_rejected' : 'child_agreed');
    for (const hiddenBy of ['self', 'ancestor', 'css', 'aria', 'zeroRect']) {
      notice.hidden = hiddenBy === 'self';
      notice.parentElement = hiddenBy === 'ancestor' ? { hidden: true } : null;
      notice.getAttribute = name => name === 'aria-hidden' && hiddenBy === 'aria' ? 'true' : '';
      notice.getBoundingClientRect = () => ({ width: hiddenBy === 'zeroRect' ? 0 : 100, height: 40 });
      const api = loadContentForTest(noticeText + payment, '/buyer/top', {
        ...options,
        getComputedStyle() { return { display: hiddenBy === 'css' ? 'none' : 'block', visibility: 'visible' }; }
      });
      assert.equal(api.extractBundleScanResult().type, 'shipping_ready', hiddenBy);
    }
    const history = loadContentForTest(payment + ' 取引メッセージ ' + noticeText, '/buyer/top');
    assert.equal(history.extractBundleScanResult().type, 'shipping_ready');
  }
  // Legacy popup with no dialog role: detect it through its close button.
  const popup = createTestElement(rejected);
  const close = createTestElement('閉じる');
  close.parentElement = popup;
  const legacy = loadContentForTest(payment, '/buyer/top', {
    querySelectorAll(selector) { return selector === 'button, a, input[type="button"], input[type="submit"]' ? [close] : []; }
  });
  assert.equal(legacy.extractBundleScanResult().type, 'bundle_rejected');
}

function testExtractPendingShipmentScanResultDetectsStorePending() {
  const api = loadContentForTest('\u3054\u8cfc\u5165\u3042\u308a\u304c\u3068\u3046\u3054\u3056\u3044\u307e\u3059\u3002\u5546\u54c1\u306e\u767a\u9001\u9023\u7d61\u3092\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002');
  assert.equal(api.extractPendingShipmentScanResult().type, 'pending_shipment');
}

function testExtractPendingShipmentScanResultDetectsNormalPending() {
  const api = loadContentForTest('\u51fa\u54c1\u8005\u306b\u652f\u6255\u3044\u5b8c\u4e86\u306e\u9023\u7d61\u3092\u3057\u307e\u3057\u305f\u3002\u5546\u54c1\u306e\u767a\u9001\u9023\u7d61\u3092\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002');
  assert.equal(api.extractPendingShipmentScanResult().type, 'pending_shipment');
}

function testExtractPendingShipmentScanResultDetectsNormalV2ShippedWithTracking() {
  const deliveryTable = createSemanticTable('\u304a\u5c4a\u3051\u60c5\u5831', [
    ['\u914d\u9001\u65b9\u6cd5', '\u3086\u3046\u30d1\u30c3\u30af \uff08\u9001\u6599\uff1a\u7740\u6255\u3044\uff09'],
    ['\u8ffd\u8de1\u756a\u53f7', '105868308685']
  ]);
  const api = loadContentForTest(
    '\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002\u5230\u7740\u5f8c\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
    '/trade/top?aid=w1238277830',
    {
      querySelectorAll(selector) {
        if (selector === 'table') return [deliveryTable];
        return [];
      }
    }
  );

  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.pageVariant, 'normal_v2');
  assert.equal(result.shippingCompany, '\u3086\u3046\u30d1\u30c3\u30af');
  assert.equal(result.trackingNumber, '105868308685');
  assert.equal(result.needsSellerInfoFallback, false);
}

function testExtractPendingShipmentScanResultReadsNormalV2InquiryNumberFromNextData() {
  const nextData = createNormalV2NextDataScript({
    auctionId: 'n1240182786',
    progressStatus: 'sellerSendDone',
    tradeInfo: {
      sendInfo: {
        shipMethod: { name: '\u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8' },
        trackingInfo: {
          inquiryNumber: '646715100662',
          confirmUrl: 'https://trackings.post.japanpost.jp/services/srv/search/?requestNo1=646715100662'
        }
      },
      sellerInfo: { name: '***\u3000***' }
    }
  });
  const api = loadContentForTest('', '/trade/top?aid=n1240182786', {
    querySelector(selector) {
      if (selector === 'script#__NEXT_DATA__') return nextData;
      return null;
    }
  });

  const nextDataShipment = api.getNormalV2NextDataShipment();
  assert.equal(nextDataShipment.trackingNumber, '646715100662');

  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.pageVariant, 'normal_v2');
  assert.equal(result.shippingCompany, '\u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8');
  assert.equal(result.trackingNumber, '646715100662');
  assert.equal(result.trackingFallback, '');
  assert.equal(result.needsSellerInfoFallback, false);
}

function testExtractPendingShipmentScanResultReadsNormalV2InquiryNumberFromTable() {
  const deliveryTable = createSemanticTable('\u304a\u5c4a\u3051\u60c5\u5831', [
    ['\u914d\u9001\u65b9\u6cd5', '\u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8\uff08\u9001\u6599\uff1a230\u5186\uff09'],
    ['\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7', '646715100662']
  ]);
  const api = loadContentForTest(
    '\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002\u5230\u7740\u5f8c\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
    '/trade/top?aid=n1240182786',
    {
      querySelectorAll(selector) {
        if (selector === 'table') return [deliveryTable];
        return [];
      }
    }
  );

  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.pageVariant, 'normal_v2');
  assert.equal(result.shippingCompany, '\u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8');
  assert.equal(result.trackingNumber, '646715100662');
  assert.equal(result.needsSellerInfoFallback, false);
}

function testExtractPendingShipmentScanResultTreatsNormalV2UnregisteredTrackingAsPending() {
  const nextData = createNormalV2NextDataScript({
    auctionId: 'c1240267750',
    progressStatus: 'sellerSendDone',
    tradeInfo: {
      sendInfo: {
        shipMethod: { name: '\u304a\u3066\u304c\u308b\u914d\u9001\uff08\u30e4\u30de\u30c8\u904b\u8f38\uff09 \u5b85\u6025\u4fbf 60\u30b5\u30a4\u30ba' },
        trackingInfo: { isTrackingNumberPending: true }
      },
      sellerInfo: { name: '***\u3000***' }
    }
  });
  const api = loadContentForTest(
    '\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002\n\u8ffd\u8de1\u756a\u53f7\uff1a \u672a\u767b\u9332\uff08\u53cd\u6620\u3055\u308c\u308b\u307e\u3067\u304a\u307e\u3061\u304f\u3060\u3055\u3044\uff09',
    '/trade/top?aid=c1240267750',
    {
      querySelector(selector) {
        if (selector === 'script#__NEXT_DATA__') return nextData;
        return null;
      }
    }
  );

  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'pending_shipment');
  assert.equal(result.trackingNumber, undefined);
}

function testExtractPendingShipmentScanResultUsesNormalV2NextDataWhenStatusDomIsMissed() {
  const nextData = createNormalV2NextDataScript({
    auctionId: 'h1238410254',
    progressStatus: 'sellerSendDone',
    tradeInfo: {
      sendInfo: {
        shipMethod: { name: '\u30cd\u30b3\u30dd\u30b9' },
        trackingInfo: { trackingNumber: '766115146020' }
      },
      sellerInfo: { name: '\u5c0f\u6797\u3000\u5e78' }
    }
  });
  const api = loadContentForTest(
    '\u53d6\u5f15\u60c5\u5831 \u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002\u5230\u7740\u5f8c\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
    '/trade/top?aid=h1238410254',
    {
      querySelector(selector) {
        if (selector === 'script#__NEXT_DATA__') return nextData;
        return null;
      }
    }
  );

  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.pageVariant, 'normal_v2');
  assert.equal(result.shippingCompany, '\u30cd\u30b3\u30dd\u30b9');
  assert.equal(result.trackingNumber, '766115146020');
  assert.equal(result.needsSellerInfoFallback, false);
}

function testExtractPendingShipmentScanResultUsesNormalV2NextDataSellerNameWithoutClick() {
  const nextData = createNormalV2NextDataScript({
    auctionId: 'o1237183162',
    progressStatus: 'sellerSendDone',
    tradeInfo: {
      sendInfo: {
        shipMethod: { name: '\u304a\u4efb\u305b\u904b\u9001\u4fbf\uff0f\u5143\u6255\u3044' },
        trackingInfo: { trackingNumber: '' }
      },
      sellerInfo: { name: 'TG-JP\u3000\u30e4\u30d5\u30aa\u30af\u62c5\u5f53' }
    }
  }, true);
  const api = loadContentForTest('', '/trade/top?aid=o1237183162', {
    querySelector(selector) {
      if (selector === 'script#__NEXT_DATA__') return nextData;
      return null;
    }
  });

  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '\u304a\u4efb\u305b\u904b\u9001\u4fbf\uff0f\u5143\u6255\u3044');
  assert.equal(result.trackingNumber, 'TG-JP\u3000\u30e4\u30d5\u30aa\u30af\u62c5\u5f53');
  assert.equal(result.trackingFallback, 'normal_v2_next_data_seller_info_name');
  assert.equal(result.needsSellerInfoFallback, false);
}

function testExtractPendingShipmentScanResultPrefersNormalV2MessageTrackingBeforeSellerName() {
  const nextData = createNormalV2NextDataScript({
    auctionId: 'o1237183162',
    progressStatus: 'sellerSendDone',
    tradeInfo: {
      sendInfo: {
        shipMethod: { name: '\u304a\u4efb\u305b\u904b\u9001\u4fbf\uff0f\u5143\u6255\u3044' },
        trackingInfo: { trackingNumber: '' }
      },
      sellerInfo: { name: 'TG-JP\u3000\u30e4\u30d5\u30aa\u30af\u62c5\u5f53' }
    },
    message: {
      messages: [{
        date: '7\u670829\u65e5',
        dailyMessages: [{
          body: '\u767a\u9001\u3057\u307e\u3057\u305f\u3002\u8ffd\u8de1\u756a\u53f7\u306f 1234-5678-9012 \u3067\u3059\u3002'
        }]
      }]
    }
  });
  const api = loadContentForTest('', '/trade/top?aid=o1237183162', {
    querySelector(selector) {
      if (selector === 'script#__NEXT_DATA__') return nextData;
      return null;
    }
  });

  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.trackingNumber, '123456789012');
  assert.equal(result.trackingFallback, 'normal_v2_next_data_message');
  assert.equal(result.needsSellerInfoFallback, false);
}

function testNormalV2NextDataDoesNotChangeOldFlowBeforeSellerSendDone() {
  const nextData = createNormalV2NextDataScript({
    auctionId: 'o1237183162',
    progressStatus: 'buyerPaymentDone',
    tradeInfo: {
      sendInfo: {
        shipMethod: { name: '\u3086\u3046\u30d1\u30c3\u30af' },
        trackingInfo: { trackingNumber: '105868308685' }
      },
      sellerInfo: { name: '\u4e2d\u6751\u3000\u88d5' }
    }
  });
  const api = loadContentForTest('', '/trade/top?aid=o1237183162', {
    querySelector(selector) {
      if (selector === 'script#__NEXT_DATA__') return nextData;
      return null;
    }
  });

  assert.equal(api.getNormalV2NextDataShipment(), null);
  assert.equal(api.extractPendingShipmentScanResult().type, 'unknown');
}

function testExtractPendingShipmentScanResultNormalV2RequestsSellerInfoWithoutTracking() {
  const deliveryTable = createSemanticTable('\u304a\u5c4a\u3051\u60c5\u5831', [
    ['\u914d\u9001\u65b9\u6cd5', '\u304a\u4efb\u305b\u904b\u9001\u4fbf\uff0f\u5143\u6255\u3044 \uff08\u9001\u6599\uff1a1,320\u5186\uff09']
  ]);
  const api = loadContentForTest(
    '\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002\u5230\u7740\u5f8c\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
    '/trade/top?aid=o1237183162',
    {
      querySelectorAll(selector) {
        if (selector === 'table') return [deliveryTable];
        return [];
      }
    }
  );

  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.pageVariant, 'normal_v2');
  assert.equal(result.shippingCompany, '\u304a\u4efb\u305b\u904b\u9001\u4fbf\uff0f\u5143\u6255\u3044');
  assert.equal(result.trackingNumber, '');
  assert.equal(result.needsSellerInfoFallback, true);
  assert.equal(result.shipmentDetailsRendered, true);
}

function testExtractNormalV2SellerInfoNameScopesNameToSellerTable() {
  const deliveryTable = createSemanticTable('\u304a\u5c4a\u3051\u60c5\u5831', [
    ['\u6c0f\u540d', 'GAO\u3000YUN']
  ]);
  const bidderTable = createSemanticTable('\u843d\u672d\u8005\u60c5\u5831', [
    ['\u6c0f\u540d', 'GAO\u3000YUN']
  ]);
  const sellerTable = createSemanticTable('\u51fa\u54c1\u8005\u60c5\u5831', [
    ['\u6c0f\u540d', 'TG-JP\u3000\u30e4\u30d5\u30aa\u30af\u62c5\u5f53']
  ]);
  const api = loadContentForTest('', '/trade/top?aid=o1237183162', {
    querySelectorAll(selector) {
      if (selector === 'table') return [deliveryTable, bidderTable, sellerTable];
      return [];
    }
  });

  assert.equal(api.extractNormalV2SellerInfoName(), 'TG-JP\u3000\u30e4\u30d5\u30aa\u30af\u62c5\u5f53');
}

function testClickNormalV2InfoTabClicksExactVisibleControl() {
  const messageTab = createTestElement('\u30e1\u30c3\u30bb\u30fc\u30b8');
  const infoTab = createTestElement('\u60c5\u5831');
  for (const control of [messageTab, infoTab]) {
    control.getAttribute = name => name === 'aria-label' ? '' : null;
  }
  const api = loadContentForTest('', '/trade/top?aid=o1237183162', {
    querySelectorAll(selector) {
      if (selector === 'button, a, [role="button"], [role="tab"]') return [messageTab, infoTab];
      return [];
    }
  });

  const result = api.clickNormalV2InfoTab();
  assert.equal(result.success, true);
  assert.equal(infoTab.clicked, true);
  assert.equal(messageTab.clicked, false);
}

function testExtractPendingShipmentScanResultDetectsStoreShipped() {
  const shippingInfo = createStoreShippingInfoSection([
    ['\u914d\u9001\u696d\u8005', '\u65e5\u672c\u90f5\u4fbf']
  ]);
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\uff1a LOLOMA\uff089986\uff09\n\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002\u5230\u7740\u307e\u3067\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002\n\u914d\u9001\u696d\u8005\uff1a \u65e5\u672c\u90f5\u4fbf\n\u4f1d\u7968\u756a\u53f7\uff1a 628620458093',
    '/order/status',
    {
      querySelectorAll(selector) {
        if (selector === 'section') return [shippingInfo];
        return [];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '\u65e5\u672c\u90f5\u4fbf');
  assert.equal(result.trackingNumber, '628620458093');
}

function testExtractPendingShipmentScanResultStoreUsesShippingInfoSectionOnly() {
  const shippingInfo = createStoreShippingInfoSection([
    ['\u914d\u9001\u696d\u8005', '\u65e5\u672c\u90f5\u4fbf'],
    ['\u914d\u9001\u5e0c\u671b\u65e5', '\u6307\u5b9a\u306a\u3057'],
    ['\u4f1d\u7968\u756a\u53f7', '1934-3749-1461']
  ]);
  const api = loadContentForTest(
    [
      '\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002',
      '\u914d\u9001\u696d\u8005 \uff1a \u304a\u8377\u7269\u691c\u7d22URL\uff1a',
      '\u4f1d\u7968\u756a\u53f7 \uff1a 1934-3749-1461'
    ].join('\n'),
    '/order/status',
    {
      querySelectorAll(selector) {
        if (selector === 'section') return [shippingInfo];
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u696d\u8005 \uff1a \u304a\u8377\u7269\u691c\u7d22URL\uff1a' },
          { textContent: '\u4f1d\u7968\u756a\u53f7 \uff1a 08096096438' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '\u65e5\u672c\u90f5\u4fbf');
  assert.equal(result.trackingNumber, '193437491461');
  assert.equal(result.shipmentDetailsRendered, true);
}

function testExtractPendingShipmentScanResultExtractsStoreShipmentTableFields() {
  const shippingInfo = createStoreShippingInfoSection([
    ['\u914d\u9001\u696d\u8005', '\u65e5\u672c\u90f5\u4fbf']
  ]);
  const api = loadContentForTest(
    '\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002\u5230\u7740\u307e\u3067\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002',
    '/order/status',
    {
      querySelectorAll(selector) {
        if (selector === 'section') return [shippingInfo];
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u696d\u8005 \uff1a \u65e5\u672c\u90f5\u4fbf' },
          { textContent: '\u914d\u9001\u5e0c\u671b\u65e5 \uff1a \u6307\u5b9a\u306a\u3057' },
          { textContent: '\u4f1d\u7968\u756a\u53f7 \uff1a 628620458093' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '\u65e5\u672c\u90f5\u4fbf');
  assert.equal(result.trackingNumber, '628620458093');
}

function testExtractPendingShipmentScanResultExtractsSagawaStoreShipmentFromTradeInfo() {
  const shippingInfo = createStoreShippingInfoSection([
    ['\u914d\u9001\u696d\u8005', '\u4f50\u5ddd\u6025\u4fbf']
  ]);
  const api = loadContentForTest(
    [
      '\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002',
      '\u5230\u7740\u307e\u3067\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002',
      '\u30b9\u30c8\u30a2\u304b\u3089\u8cfc\u5165\u3057\u305f\u5546\u54c1\u306f\u53d7\u53d6\u9023\u7d61\u306f\u5fc5\u8981\u3042\u308a\u307e\u305b\u3093\u3002',
      '\u53d6\u5f15\u60c5\u5831',
      '\u8cfc\u5165\u65e5\u6642 \uff1a 2026\u5e746\u670815\u65e5 21\u664238\u5206',
      '\u6ce8\u6587\u756a\u53f7 \uff1a vectorpremium-11247014',
      '\u914d\u9001\u60c5\u5831',
      '\u914d\u9001\u696d\u8005 \uff1a \u4f50\u5ddd\u6025\u4fbf',
      '\u914d\u9001\u5e0c\u671b\u65e5 \uff1a \u6307\u5b9a\u306a\u3057',
      '\u914d\u9001\u5e0c\u671b\u6642\u9593 \uff1a \u6307\u5b9a\u306a\u3057',
      '\u4f1d\u7968\u756a\u53f7 \uff1a 490459840452',
      '\u914d\u9001\u72b6\u6cc1\u3092\u8abf\u3079\u308b\uff08\u5916\u90e8\u30b5\u30a4\u30c8\uff09'
    ].join('\n'),
    '/seller/top',
    {
      querySelectorAll(selector) {
        if (selector === 'section') return [shippingInfo];
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u696d\u8005 \uff1a \u4f50\u5ddd\u6025\u4fbf' },
          { textContent: '\u914d\u9001\u5e0c\u671b\u65e5 \uff1a \u6307\u5b9a\u306a\u3057' },
          { textContent: '\u914d\u9001\u5e0c\u671b\u6642\u9593 \uff1a \u6307\u5b9a\u306a\u3057' },
          { textContent: '\u4f1d\u7968\u756a\u53f7 \uff1a 490459840452\n\u914d\u9001\u72b6\u6cc1\u3092\u8abf\u3079\u308b\uff08\u5916\u90e8\u30b5\u30a4\u30c8\uff09' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '\u4f50\u5ddd\u6025\u4fbf');
  assert.equal(result.trackingNumber, '490459840452');
  assert.equal(result.trackingFallback, '');
}

function testExtractPendingShipmentScanResultFallsBackToStoreInfoName() {
  const api = loadContentForTest(
    '\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002\u5230\u7740\u307e\u3067\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002',
    '/order/status',
    {
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u696d\u8005 \uff1a \u65e5\u672c\u90f5\u4fbf' },
          { textContent: '\u30b9\u30c8\u30a2\u60c5\u5831' },
          { textContent: '\u30b9\u30c8\u30a2\u540d \u30ed\u30ed\u30de\u5546\u4e8b' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '');
  assert.equal(result.trackingNumber, '\u30ed\u30ed\u30de\u5546\u4e8b');
  assert.equal(result.trackingFallback, 'store_info_name');
}

function testExtractPendingShipmentScanResultFallsBackToStructuredStoreInfoName() {
  const storeSection = {
    textContent: '\u30b9\u30c8\u30a2\u60c5\u5831\u30b9\u30c8\u30a2\u540dSOFTomo\u30b9\u30c8\u30a2\u60c5\u5831\u3092\u78ba\u8a8d\u3059\u308b',
    querySelectorAll(selector) {
      if (selector === 'dl, li, tr') {
        return [
          {
            textContent: '\u30b9\u30c8\u30a2\u540dSOFTomo\u30b9\u30c8\u30a2\u60c5\u5831\u3092\u78ba\u8a8d\u3059\u308b',
            querySelectorAll(innerSelector) {
              if (innerSelector === 'dt, th') return [{ textContent: '\u30b9\u30c8\u30a2\u540d' }];
              if (innerSelector === 'dd, td') {
                return [{ textContent: 'SOFTomo\u30b9\u30c8\u30a2\u60c5\u5831\u3092\u78ba\u8a8d\u3059\u308b\u203b\u8cfc\u5165\u306b\u3064\u3044\u3066\u306e\u8cea\u554f\u306f\u76f4\u63a5\u30b9\u30c8\u30a2\u306b\u304a\u554f\u3044\u5408\u308f\u305b\u304f\u3060\u3055\u3044\u3002' }];
              }
              return [];
            }
          }
        ];
      }
      return [];
    }
  };
  const api = loadContentForTest(
    '\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002\u5230\u7740\u307e\u3067\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002',
    '/order/status',
    {
      querySelectorAll(selector) {
        if (selector === 'tr, dl, div, li, p') return [];
        if (selector === 'section') return [storeSection];
        return [];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, 'SOFTomo');
  assert.equal(result.trackingFallback, 'store_info_name');
}

function testExtractPendingShipmentScanResultStoreDoesNotUseUnlabeledBodyNumber() {
  const api = loadContentForTest(
    '\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002\u5230\u7740\u307e\u3067\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8 123456789012',
    '/order/status',
    {
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u30b9\u30c8\u30a2\u60c5\u5831' },
          { textContent: '\u30b9\u30c8\u30a2\u540d SOFTomo' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, 'SOFTomo');
  assert.equal(result.trackingFallback, 'store_info_name');
}

function testExtractPendingShipmentScanResultIgnoresLeadingZeroPhoneNumberAsTracking() {
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\uff1a asua\uff089986\uff09\n\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u30e4\u30de\u30c8\u904b\u8f38' },
          { textContent: '\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7 \uff1a 080-9609-6438' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, 'asua');
  assert.equal(result.trackingFallback, 'seller_name');
}

function testExtractPendingShipmentScanResultDoesNotTreatShippingMethodOnlyAsRenderedFallback() {
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\uff1a asua\uff089986\uff09\n\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002\n\u914d\u9001\u65b9\u6cd5\uff1a \u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8' },
          { textContent: '\u51fa\u54c1\u8005\u60c5\u5831' },
          { textContent: '\u6c0f\u540d \u5c71\u7530 \u592a\u90ce' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, '\u5c71\u7530 \u592a\u90ce');
  assert.equal(result.trackingFallback, 'seller_info_name');
  assert.equal(result.shipmentDetailsRendered, false);
}

function testExtractPendingShipmentScanResultIgnoresTrackingTextInProductTitleForRenderReadiness() {
  const api = loadContentForTest(
    '\u3010\u9001\u6599\u8fbc\u30fb\u8ffd\u8de1\u756a\u53f7\u6709\u3011 \u5929\u8987\u5149\u8292\u8a18 \u30d7\u30ea\u30f3\u30b9 \u30aa\u30d6 \u30b7\u30f3\n\u51fa\u54c1\u8005\uff1a asua\uff089986\uff09\n\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002\n\u914d\u9001\u65b9\u6cd5\uff1a \u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u3010\u9001\u6599\u8fbc\u30fb\u8ffd\u8de1\u756a\u53f7\u6709\u3011 \u5929\u8987\u5149\u8292\u8a18 \u30d7\u30ea\u30f3\u30b9 \u30aa\u30d6 \u30b7\u30f3' },
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8' },
          { textContent: '\u51fa\u54c1\u8005\u60c5\u5831' },
          { textContent: '\u6c0f\u540d \u5c71\u7530 \u592a\u90ce' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, '\u5c71\u7530 \u592a\u90ce');
  assert.equal(result.trackingFallback, 'seller_info_name');
  assert.equal(result.shipmentDetailsRendered, false);
}

function testExtractPendingShipmentScanResultDoesNotUseShipmentNoticeAsSellerNameFallback() {
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u304a\u5c4a\u3051\u60c5\u5831' },
          { textContent: '\u914d\u9001\u72b6\u6cc1 \uff1a \u8377\u7269\u53d7\u4ed8' },
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, '');
  assert.equal(result.trackingFallback, '');
  assert.equal(result.shipmentDetailsRendered, false);
}

function testExtractPendingShipmentScanResultIgnoresLeadingZeroTenDigitPhoneNumberAsTracking() {
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\uff1a asua\uff089986\uff09\n\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002\n\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8 0123456789',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [{ textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u30e4\u30de\u30c8\u904b\u8f38' }];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, 'asua');
  assert.equal(result.trackingFallback, 'seller_name');
}

function testExtractPendingShipmentScanResultTrimsTrackingFieldToFirstNumber() {
  const shippingInfo = createStoreShippingInfoSection([
    ['\u914d\u9001\u696d\u8005', '\u30e4\u30de\u30c8\u904b\u8f38']
  ]);
  const api = loadContentForTest(
    '\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002\u5230\u7740\u307e\u3067\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002',
    '/order/status',
    {
      querySelectorAll(selector) {
        if (selector === 'section') return [shippingInfo];
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u696d\u8005 \uff1a \u30e4\u30de\u30c8\u904b\u8f38' },
          { textContent: '\u4f1d\u7968\u756a\u53f7 \uff1a 3901-6644-7193\u914d\u9001\u72b6\u6cc1\u3092\u8abf\u3079\u308b\uff08\u5916\u90e8\u30b5\u30a4\u30c8\uff09 \u304a\u5c4a\u3051\u60c5\u5831 08096096438' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '\u30e4\u30de\u30c8\u904b\u8f38');
  assert.equal(result.trackingNumber, '390166447193');
}

function testExtractPendingShipmentScanResultDetectsNormalShipped() {
  const paymentInfo = createPaymentInfoRows([
    ['\u914d\u9001\u65b9\u6cd5', '\u3086\u3046\u30d1\u30c3\u30af\uff08\u9001\u6599\uff1a880\u5186\uff09'],
    ['\u8ffd\u8de1\u756a\u53f7', '751242160303']
  ]);
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\uff1a SAMANSA\uff08658\uff09\n\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector === '.acMdPaymentInfo') return [paymentInfo];
        return [];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '\u3086\u3046\u30d1\u30c3\u30af');
  assert.equal(result.trackingNumber, '751242160303');
}

function testExtractPendingShipmentScanResultAcceptsTenDigitTrackingNumber() {
  const paymentInfo = createPaymentInfoRows([
    ['\u914d\u9001\u65b9\u6cd5', '\u5b85\u6025\u4fbf\uff08\u30e4\u30de\u30c8\u904b\u8f38\uff09\uff08\u9001\u6599\uff1a1,000\u5186\uff09'],
    ['\u8ffd\u8de1\u756a\u53f7', '2326453359']
  ]);
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\uff1a \u30a8\u30eb\u30b3\u30fc\u30dd\u30ec\u30fc\u30b7\u30e7\u30f3\uff082875\uff09\n\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector === '.acMdPaymentInfo') return [paymentInfo];
        return [];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '\u5b85\u6025\u4fbf');
  assert.equal(result.trackingNumber, '2326453359');
  assert.equal(result.trackingFallback, '');
}

function testExtractPendingShipmentScanResultExtractsNormalShipmentTableFields() {
  const paymentInfo = createPaymentInfoRows([
    ['\u914d\u9001\u65b9\u6cd5', '\u3086\u3046\u30d1\u30c3\u30af\uff08\u9001\u6599:880\u5186\uff09'],
    ['\u8ffd\u8de1\u756a\u53f7', '751242160303']
  ]);
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector === '.acMdPaymentInfo') return [paymentInfo];
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u3086\u3046\u30d1\u30c3\u30af\uff08\u9001\u6599:880\u5186\uff09' },
          { textContent: '\u8ffd\u8de1\u756a\u53f7 \uff1a 751242160303' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '\u3086\u3046\u30d1\u30c3\u30af');
  assert.equal(result.trackingNumber, '751242160303');
}

function testExtractPendingShipmentScanResultNormalShippingCompanyUsesPaymentInfoOnly() {
  const paymentInfo = createPaymentInfoRows([
    ['\u914d\u9001\u65b9\u6cd5', '\u3086\u3046\u30d1\u30c3\u30af\uff08\u9001\u6599\uff1a950\u5186\uff09'],
    ['\u8ffd\u8de1\u756a\u53f7', '193398193940']
  ]);
  const api = loadContentForTest(
    [
      '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002',
      '\u914d\u9001\u65b9\u6cd5 \u304a\u8377\u7269\u691c\u7d22URL\uff1a',
      '\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7 \uff1a 193398193940'
    ].join('\n'),
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector === '.acMdPaymentInfo') return [paymentInfo];
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u65b9\u6cd5 \u304a\u8377\u7269\u691c\u7d22URL\uff1a' },
          { textContent: '\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7 \uff1a 193398193940' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '\u3086\u3046\u30d1\u30c3\u30af');
  assert.equal(result.trackingNumber, '193398193940');
}

function testExtractPendingShipmentScanResultSkipsOwnProductIdNumber() {
  const api = loadContentForTest(
    [
      '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002',
      '\u30aa\u30fc\u30af\u30b7\u30e7\u30f3ID\uff1a x1233207430',
      '\u914d\u9001\u65b9\u6cd5 \uff1a \u98db\u811a\u5b85\u914d\u4fbf',
      '\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8',
      '\u304a\u5c4a\u3051\u756a\u53f7 390166447193'
    ].join('\n'),
    '/buyer/top',
    {
      href: 'https://contact.auctions.yahoo.co.jp/buyer/top?aid=x1233207430&seller_auc_user_id=abc',
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u98db\u811a\u5b85\u914d\u4fbf' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '');
  assert.equal(result.trackingNumber, '390166447193');
  assert.equal(result.trackingFallback, '');
}

function testExtractPendingShipmentScanResultSkipsNumericOwnProductIdNumber() {
  const api = loadContentForTest(
    [
      '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002',
      '\u30aa\u30fc\u30af\u30b7\u30e7\u30f3ID\uff1a 1225922765',
      '\u914d\u9001\u65b9\u6cd5 \uff1a \u98db\u811a\u5b85\u914d\u4fbf',
      '\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8',
      '\u304a\u5c4a\u3051\u756a\u53f7 390166447193'
    ].join('\n'),
    '/buyer/top',
    {
      href: 'https://contact.auctions.yahoo.co.jp/buyer/top?aid=1225922765&seller_auc_user_id=abc',
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u98db\u811a\u5b85\u914d\u4fbf' }
        ];
      }
    }
  );
  assert.equal(api.getCurrentAuctionId(), '1225922765');
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '');
  assert.equal(result.trackingNumber, '390166447193');
  assert.equal(result.trackingFallback, '');
}

function testExtractPendingShipmentScanResultSearchesOnlyVisibleMessageListForNormalTracking() {
  const messageText = [
    '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002',
    '\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8',
    '\u304a\u5c4a\u3051\u756a\u53f7 390166447193'
  ].join('\n');
  const htmlText = [
    '\u51fa\u54c1\u8005\uff1a asua\uff089986\uff09',
    '<div class="acMdMsgForm">',
    '<input type="hidden" id="currentMsgId" value="3095037709" data-cl_cl_index="16">',
    `<div class="untPreMsg" id="messagelist">${messageText}</div>`,
    '</div>'
  ].join('\n');
  const api = loadContentForTest(
    htmlText,
    '/buyer/top',
    {
      querySelector(selector) {
        if (selector === '#messagelist') return { innerText: messageText, textContent: htmlText };
        return null;
      },
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u98db\u811a\u5b85\u914d\u4fbf' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '');
  assert.equal(result.trackingNumber, '390166447193');
  assert.equal(result.trackingFallback, '');
}

function testExtractPendingShipmentScanResultIgnoresScriptNumbersInsideMessageList() {
  const visibleMessageText = [
    '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002',
    '\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8',
    '\u304a\u5c4a\u3051\u756a\u53f7 390166447193'
  ].join('\n');
  const messageTextContent = [
    visibleMessageText,
    '<script>var conf = { hierarchyId: 2084614008, moduleId: 3095037709 };</script>'
  ].join('\n');
  const api = loadContentForTest(
    [
      '\u51fa\u54c1\u8005\uff1a asua\uff089986\uff09',
      '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002',
      messageTextContent
    ].join('\n'),
    '/buyer/top',
    {
      querySelector(selector) {
        if (selector === '#messagelist') {
          return {
            innerText: visibleMessageText,
            textContent: messageTextContent
          };
        }
        return null;
      },
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u98db\u811a\u5b85\u914d\u4fbf' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '');
  assert.equal(result.trackingNumber, '390166447193');
  assert.equal(result.trackingFallback, '');
}

function testExtractPendingShipmentScanResultPrefersDeliveryInfoTrackingBeforeMessages() {
  const messageText = [
    '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002',
    '\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8',
    '\u304a\u5c4a\u3051\u756a\u53f7 390166447193'
  ].join('\n');
  const api = loadContentForTest(
    [
      '\u51fa\u54c1\u8005\uff1a asua\uff089986\uff09',
      '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002',
      '\u304a\u5c4a\u3051\u60c5\u5831',
      '\u8ffd\u8de1\u756a\u53f7 751242160303',
      messageText
    ].join('\n'),
    '/buyer/top',
    {
      querySelector(selector) {
        if (selector === '#messagelist') return { innerText: messageText, textContent: messageText };
        return null;
      },
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { innerText: '\u304a\u5c4a\u3051\u60c5\u5831', textContent: '\u304a\u5c4a\u3051\u60c5\u5831' },
          { innerText: '\u914d\u9001\u65b9\u6cd5 \uff1a \u3086\u3046\u30d1\u30c3\u30af', textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u3086\u3046\u30d1\u30c3\u30af' },
          { innerText: '\u8ffd\u8de1\u756a\u53f7 \uff1a 751242160303', textContent: '\u8ffd\u8de1\u756a\u53f7 \uff1a 751242160303' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, '751242160303');
  assert.equal(result.trackingFallback, '');
}

function testExtractPendingShipmentScanResultFallsBackToSellerWhenVisibleMessageHasNoTracking() {
  const visibleMessageText = [
    '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002',
    '\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8',
    '\u767a\u9001\u3057\u307e\u3057\u305f\u3002'
  ].join('\n');
  const messageTextContent = [
    visibleMessageText,
    '<script>var ins = { hierarchyId: 2084314008, moduleId: 3095037709 };</script>'
  ].join('\n');
  const api = loadContentForTest(
    [
      '\u51fa\u54c1\u8005\uff1a asua\uff089986\uff09',
      '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002',
      messageTextContent
    ].join('\n'),
    '/buyer/top',
    {
      querySelector(selector) {
        if (selector === '#messagelist') {
          return {
            innerText: visibleMessageText,
            textContent: messageTextContent
          };
        }
        return null;
      },
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u5b9a\u5f62\u5916\u90f5\u4fbf' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '');
  assert.equal(result.trackingNumber, 'asua');
  assert.equal(result.trackingFallback, 'seller_name');
}

function testExtractPendingShipmentScanResultDoesNotFallbackToMessageTextContentWhenInnerTextEmpty() {
  const messageTextContent = '<script>var conf = { hierarchyId: 2084314008 };</script>';
  const api = loadContentForTest(
    [
      '\u51fa\u54c1\u8005\uff1a asua\uff089986\uff09',
      '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002',
      messageTextContent
    ].join('\n'),
    '/buyer/top',
    {
      querySelector(selector) {
        if (selector === '#messagelist') {
          return {
            innerText: '',
            textContent: messageTextContent
          };
        }
        return null;
      },
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u5b9a\u5f62\u5916\u90f5\u4fbf' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, 'asua');
  assert.equal(result.trackingFallback, 'seller_name');
}

function testExtractPendingShipmentScanResultUsesOnlyMessageBodyTextInMessageList() {
  const bodyText = '\u9280\u884c\u632f\u8fbc\u306b\u3066\u652f\u6255\u3044\u304c\u5b8c\u4e86\u3044\u305f\u3057\u307e\u3057\u305f\u3002';
  const messageListText = [
    '3095037709',
    '\u3042\u306a\u305f',
    '5\u670814\u65e5 21\u664221\u5206',
    bodyText
  ].join('\n');
  const api = loadContentForTest(
    [
      '\u51fa\u54c1\u8005\uff1a asua\uff089986\uff09',
      '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002',
      messageListText
    ].join('\n'),
    '/buyer/top',
    {
      querySelector(selector) {
        if (selector === '#messagelist') {
          return {
            innerText: messageListText,
            querySelectorAll(innerSelector) {
              if (innerSelector === 'dd#body') return [{ innerText: bodyText, textContent: bodyText }];
              return [];
            }
          };
        }
        return null;
      },
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u5b9a\u5f62\u5916\u90f5\u4fbf' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, 'asua');
  assert.equal(result.trackingFallback, 'seller_name');
}

function testExtractPendingShipmentScanResultExtractsInquiryNumberLabel() {
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u914d\u9001\u65b9\u6cd5 \uff1a \u30e4\u30de\u30c8\u904b\u8f38' },
          { textContent: '\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7 \uff1a 1234-5678-9012 \u914d\u9001\u5e0c\u671b\u65e5 \uff1a \u6307\u5b9a\u306a\u3057' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.shippingCompany, '');
  assert.equal(result.trackingNumber, '123456789012');
}

function testExtractPendingShipmentScanResultExtractsInquiryNumberWithLineBreakLabel() {
  const paymentInfo = createPaymentInfoRows([
    ['\u914d\u9001\u65b9\u6cd5', '\u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8'],
    ['\u304a\u554f\u3044\u5408\u308f\u305b\n\u756a\u53f7', '646560590686\uff08\u5916\u90e8\u30b5\u30a4\u30c8\uff09']
  ]);
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector === '.acMdPaymentInfo') return [paymentInfo];
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { innerText: '\u304a\u5c4a\u3051\u60c5\u5831', textContent: '\u304a\u5c4a\u3051\u60c5\u5831' },
          { innerText: '\u914d\u9001\u72b6\u6cc1\n\u8377\u7269\u53d7\u4ed8', textContent: '\u914d\u9001\u72b6\u6cc1\u8377\u7269\u53d7\u4ed8' },
          { innerText: '\u914d\u9001\u65b9\u6cd5\n\u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8', textContent: '\u914d\u9001\u65b9\u6cd5\u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8' },
          { innerText: '\u304a\u554f\u3044\u5408\u308f\u305b\n\u756a\u53f7\n646560590686\uff08\u5916\u90e8\u30b5\u30a4\u30c8\uff09', textContent: '\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7646560590686\uff08\u5916\u90e8\u30b5\u30a4\u30c8\uff09' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, '646560590686');
  assert.equal(result.trackingFallback, '');
  assert.equal(result.shipmentDetailsRendered, true);
}

function testExtractPendingShipmentScanResultSkipsTitleTrackingLabelAndFindsLaterInquiryNumber() {
  const paymentInfo = createPaymentInfoRows([
    ['\u914d\u9001\u65b9\u6cd5', '\u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8'],
    ['\u304a\u554f\u3044\u5408\u308f\u305b\n\u756a\u53f7', '646560590686\uff08\u5916\u90e8\u30b5\u30a4\u30c8\uff09']
  ]);
  const api = loadContentForTest(
    '\u3010\u9001\u6599\u8fbc\u30fb\u8ffd\u8de1\u756a\u53f7\u6709\u3011 \u5929\u8987\u5149\u8292\u8a18 \u30d7\u30ea\u30f3\u30b9 \u30aa\u30d6 \u30b7\u30f3\n\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector === '.acMdPaymentInfo') return [paymentInfo];
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { innerText: '\u3010\u9001\u6599\u8fbc\u30fb\u8ffd\u8de1\u756a\u53f7\u6709\u3011 \u5929\u8987\u5149\u8292\u8a18 \u30d7\u30ea\u30f3\u30b9 \u30aa\u30d6 \u30b7\u30f3', textContent: '\u3010\u9001\u6599\u8fbc\u30fb\u8ffd\u8de1\u756a\u53f7\u6709\u3011 \u5929\u8987\u5149\u8292\u8a18 \u30d7\u30ea\u30f3\u30b9 \u30aa\u30d6 \u30b7\u30f3' },
          { innerText: '\u304a\u5c4a\u3051\u60c5\u5831', textContent: '\u304a\u5c4a\u3051\u60c5\u5831' },
          { innerText: '\u914d\u9001\u72b6\u6cc1\n\u8377\u7269\u53d7\u4ed8', textContent: '\u914d\u9001\u72b6\u6cc1\u8377\u7269\u53d7\u4ed8' },
          { innerText: '\u914d\u9001\u65b9\u6cd5\n\u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8', textContent: '\u914d\u9001\u65b9\u6cd5\u304a\u3066\u304c\u308b\u914d\u9001 \u3086\u3046\u30d1\u30b1\u30c3\u30c8' },
          { innerText: '\u304a\u554f\u3044\u5408\u308f\u305b\n\u756a\u53f7\n646560590686\uff08\u5916\u90e8\u30b5\u30a4\u30c8\uff09', textContent: '\u304a\u554f\u3044\u5408\u308f\u305b\u756a\u53f7646560590686\uff08\u5916\u90e8\u30b5\u30a4\u30c8\uff09' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, '646560590686');
  assert.equal(result.trackingFallback, '');
}

function testExtractTrackingNumberFromTextAcceptsLineBreakInsideInquiryLabel() {
  const api = loadContentForTest('', '/buyer/top');
  const text = '\u304a\u554f\u3044\u5408\u308f\u305b\n\u756a\u53f7\n646560590686\uff08\u5916\u90e8\u30b5\u30a4\u30c8\uff09';
  assert.equal(
    api.extractTrackingNumberFromText(text, { textOnly: true, includeUnlabeled: false }),
    '646560590686'
  );
}

function testExtractPendingShipmentScanResultFindsHyphenatedTrackingInMessages() {
  const messageText = '\u53d6\u5f15\u30e1\u30c3\u30bb\u30fc\u30b8 1234-5678-9012';
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\uff1a asua\uff089986\uff09\n\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002\n' + messageText,
    '/buyer/top',
    {
      querySelector(selector) {
        if (selector === '#messagelist') return { innerText: messageText, textContent: messageText };
        return null;
      }
    }
  );
  assert.equal(api.extractPendingShipmentScanResult().trackingNumber, '123456789012');
}

function testExtractPendingShipmentScanResultTreatsUnregisteredTrackingAsPending() {
  const api = loadContentForTest('\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002\n\u914d\u9001\u72b6\u6cc1\uff1a \u8377\u7269\u53d7\u4ed8\n\u914d\u9001\u65b9\u6cd5\uff1a \u304a\u3066\u304c\u308b\u914d\u9001 \u30cd\u30b3\u30dd\u30b9\uff08\u9001\u6599\uff1a230\u5186\uff09\n\u8ffd\u8de1\u756a\u53f7\uff1a \u672a\u767b\u9332\uff08\u53cd\u6620\u3055\u308c\u308b\u307e\u3067\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\uff09');
  assert.equal(api.extractPendingShipmentScanResult().type, 'pending_shipment');
}

function testExtractPendingShipmentScanResultFallsBackToSellerInfoName() {
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\uff1a kat********\uff08356\uff09\n\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002\n\u914d\u9001\u65b9\u6cd5\uff1a \u30af\u30ea\u30c3\u30af\u30dd\u30b9\u30c8\uff08\u9001\u6599\uff1a185\u5186\uff09',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [
          { textContent: '\u51fa\u54c1\u8005\u60c5\u5831' },
          { textContent: '\u6c0f\u540d \u6bdb\u5229\u3000\u597d\u4e4b\u52a9' },
          { textContent: '\u4f4f\u6240 \u3012064**** \u5317\u6d77\u9053 \u672d\u5e4c\u5e02\u4e2d\u592e\u533a ****' }
        ];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, '\u6bdb\u5229\u3000\u597d\u4e4b\u52a9');
  assert.equal(result.trackingFallback, 'seller_info_name');
}

function testExtractPendingShipmentScanResultFallsBackToSellerInfoNameInsideFullTradeBlock() {
  const fullTradeBlock = [
    '\u53d6\u5f15\u60c5\u5831',
    '\u304a\u5c4a\u3051\u60c5\u5831 \u6c0f\u540d \uff1a GAO YUN \u4f4f\u6240 \uff1a \u30125580023',
    '\u304a\u652f\u6255\u3044\u60c5\u5831 \u652f\u6255\u3044\u91d1\u984d \uff1a 3,390\u5186',
    '\u843d\u672d\u8005\u60c5\u5831 \u6c0f\u540d \uff1a GAO YUN \u4f4f\u6240 \uff1a \u30125580023',
    '\u51fa\u54c1\u8005\u60c5\u5831 \u6c0f\u540d \uff1a \u30a8\u30fc\u30b7\u30fc\u3000\u5546\u4e8b \u4f4f\u6240 \uff1a \u3012260**** \u51fa\u54c1\u8005\u60c5\u5831\u3092\u78ba\u8a8d\u3059\u308b'
  ].join('\n');
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\uff1a kat********\uff08356\uff09\n\u51fa\u54c1\u8005\u304b\u3089\u5546\u54c1\u767a\u9001\u306e\u9023\u7d61\u304c\u3042\u308a\u307e\u3057\u305f\u3002\u5230\u7740\u3057\u305f\u3089\u3001\u53d7\u3051\u53d6\u308a\u9023\u7d61\u3092\u3057\u3066\u304f\u3060\u3055\u3044\u3002\n\u914d\u9001\u65b9\u6cd5\uff1a \u5b9a\u5f62\u5916\u90f5\u4fbf\uff08\u9001\u6599\uff1a390\u5186\uff09',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector !== 'tr, dl, div, li, p') return [];
        return [{ textContent: fullTradeBlock }];
      }
    }
  );
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, '\u30a8\u30fc\u30b7\u30fc\u3000\u5546\u4e8b');
  assert.equal(result.trackingFallback, 'seller_info_name');
}

function testExtractPendingShipmentScanResultFallsBackToSellerName() {
  const api = loadContentForTest('\u51fa\u54c1\u8005\uff1a asua\uff089986\uff09\n\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3002\u5230\u7740\u307e\u3067\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002\n\u914d\u9001\u696d\u8005\uff1a \u65e5\u672c\u90f5\u4fbf');
  const result = api.extractPendingShipmentScanResult();
  assert.equal(result.type, 'shipped');
  assert.equal(result.trackingNumber, 'asua');
  assert.equal(result.trackingFallback, 'seller_name');
}

function testExtractPendingShipmentScanResultDetectsCancelled() {
  const api = loadContentForTest(
    '\u53d6\u5f15\u304c\u30ad\u30e3\u30f3\u30bb\u30eb\u3055\u308c\u307e\u3057\u305f\u3002\u30ad\u30e3\u30f3\u30bb\u30eb\u5f8c\u306e\u6d41\u308c\u306f\u30d8\u30eb\u30d7\u3092\u3054\u78ba\u8a8d\u304f\u3060\u3055\u3044\u3002',
    '/order/status',
    {
      querySelectorAll(selector) {
        if (selector === 'main header p.sc-5968173-0 span, main header p.sc-5968173-0') {
          return [createTestElement('\u53d6\u5f15\u304c\u30ad\u30e3\u30f3\u30bb\u30eb\u3055\u308c\u307e\u3057\u305f\u3002')];
        }
        return [];
      }
    }
  );
  assert.equal(api.extractPendingShipmentScanResult().type, 'cancelled');
}

function testExtractPendingShipmentScanResultDetectsVisibleStoppedTransactionDialog() {
  const closeButton = createTestElement('\u9589\u3058\u308b');
  const dialog = createTestElement('\u53d6\u5f15\u304c\u4e2d\u6b62\u3055\u308c\u307e\u3057\u305f\u3002');
  dialog.querySelectorAll = selector => selector.includes('button') ? [closeButton] : [];
  const api = loadContentForTest(
    '\u51fa\u54c1\u8005\u306b\u652f\u6255\u3044\u5b8c\u4e86\u306e\u9023\u7d61\u3092\u3057\u307e\u3057\u305f\u3002\n\u5546\u54c1\u306e\u767a\u9001\u9023\u7d61\u3092\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002',
    '/buyer/top',
    {
      querySelectorAll(selector) {
        if (selector.includes('[role="dialog"]') && selector.includes('div')) return [dialog];
        return [];
      }
    }
  );

  assert.equal(api.extractPendingShipmentScanResult().type, 'cancelled');
}

function testExtractPendingShipmentScanResultUsesPrimaryStatusText() {
  const api = loadContentForTest(
    [
      '\u3054\u8cfc\u5165\u3042\u308a\u304c\u3068\u3046\u3054\u3056\u3044\u307e\u3059\u3002',
      '\u5546\u54c1\u306e\u767a\u9001\u9023\u7d61\u3092\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002',
      '\u30e1\u30c3\u30bb\u30fc\u30b8',
      '\u53d6\u5f15\u304c\u30ad\u30e3\u30f3\u30bb\u30eb\u3055\u308c\u307e\u3057\u305f\u3068\u3044\u3046\u904e\u53bb\u8aac\u660e',
      '\u5546\u54c1\u304c\u767a\u9001\u3055\u308c\u307e\u3057\u305f\u3068\u3044\u3046\u4f8b\u6587'
    ].join('\n'),
    '/order/status',
    {
      querySelectorAll(selector) {
        if (selector === 'main header p.sc-5968173-0 span, main header p.sc-5968173-0') {
          return [createTestElement('\u3054\u8cfc\u5165\u3042\u308a\u304c\u3068\u3046\u3054\u3056\u3044\u307e\u3059\u3002\n\u5546\u54c1\u306e\u767a\u9001\u9023\u7d61\u3092\u304a\u5f85\u3061\u304f\u3060\u3055\u3044\u3002')];
        }
        return [];
      }
    }
  );

  assert.equal(api.extractPendingShipmentScanResult().type, 'pending_shipment');
}

async function run() {
  testOutbidTextIsNotHighestBidder();
  testRaiseBidButtonTextAloneIsNotOutbidFailure();
  testRebidRequiredIsSeparateFromOutbidFailure();
  testRebidRequiredWinsOverBidCompletedText();
  await testRebidRequiredFailsAfterOutcomeWait();
  testYahooBidAccessFailureTextIsDetected();
  testProductDescriptionRetryTextIsNotYahooSystemError();
  testProductDescriptionIsExcludedFromBidPageText();
  testEmbeddedSellerMessageIsExcludedFromBidPageText();
  await testYahooBidAccessFailureClosesTask();
  await testYahooSellerBlacklistFailureClosesTask();
  await testYahooSystemErrorPageReturnsStableBidError();
  await testBidDoneHighestBidderWinsOverUnrelatedErrorAndRebidText();
  testAcceptedBidTextIsHighestBidder();
  testProductPageHighestBidderNoticeDoesNotSkipNewBid();
  testSellerHighestBidderWordsDoNotBecomeCurrentBidderStatus();
  testHiddenHighestBidderRegionDoesNotBecomeCurrentStatus();
  testSellerCompletionInstructionsOnProductPageAreNotBidSuccess();
  await testSellerCompletionInstructionsDoNotShortCircuitBidExecution();
  testAcceptedBuyoutTextIsSuccess();
  testStoreBuyoutThankYouPageIsSuccess();
  testSuccessTextWinsOverGenericOutbidWords();
  testExplicitOutbidWinsOverBidCompletedText();
  testProductTitleDoesNotUseYahooPrefix();
  testCurrentPriceUsesProductPageDataBeforeRecommendationText();
  testProductDataUsesMainSummaryInsteadOfRecommendationPrices();
  testInstantBuyButtonTextIsRecognized();
  testBidEntryButtonTextAvoidsHelpLinks();
  testProductDataExtractsBuyoutPriceFromPageData();
  testProductDataAddsTaxToStoreBuyoutPriceFromPageData();
  testProductDataRoundsUpTaxIncludedStoreBuyoutPriceFromPageData();
  testProductDataPrefersPageDataProductName();
  testProductDataExtractsTaxType();
  testProductDataExtractsShippingFeeText();
  testProductDataRecognizesStructuredArrivalShipping();
  testArrivalFixPreservesOtherProductShipping();
  testProductDataPrefersRenderedShippingAmount();
  testProductDataPrefersCashOnDeliveryOverBidderPays();
  testProductDataExtractsFreeShippingFromNextData();
  testProductDataDoesNotUseRecommendationFreeShippingForBidderPays();
  testProductDataDoesNotUseUnavailableCashOnDeliveryDescription();
  testProductDataPrefersTaxZeroWhenBothTaxLabelsExist();
  testProductDataDoesNotUseBodyDateAsEndTime();
  testProductDataExtractsExplicitEndTime();
  testTaxIncludedBidPriceForMultiBidIncrement();
  testBidLimitRejectsTaxTotalAboveUserMax();
  testBidLimitRejectsPlannedStoreBidAboveUserMax();
  testBidLimitAllowsPlannedPersonalBidAtUserMax();
  testMultiBidCapsToMaxWhenNormalIncrementExceedsMaxButMaxIsValid();
  testMultiBidFailsWhenMaxPriceCannotMeetYahooMinIncrement();
  testMultiBidCapsToMaxWhenNextNormalBidWouldLeaveOneMinimumStep();
  testMultiBidDoesNotCapWhenNearCeilingEqualsMax();
  testMultiBidUsesThreeStageFirstTargetForLowCurrentPrice();
  testMultiBidUsesFiveStepMiddleRange();
  testMultiBidRebalancesShortMiddleRange();
  testMultiBidUsesFixedIncrementInFinalReserveRange();
  testInferCurrentPriceFromYahooDefaultBidPrice();
  testPlainBidEntryIsNotFinalAgree();
  testExtractTaxIncludedTotal();
  testMultiBidInputPageDetection();
  testBidTotalsIgnoreRecommendationTextWithoutBidRegion();
  testProductHighestBidderNoticeDetection();
  testExtractAutoBidLimit();
  await testMultiBidStopsWhenHighestAutoBidLimitReachedMax();
  await testTimedBidStrategiesStopWhenHighestAutoBidLimitReachedMax();
  await testTimedBidStillRaisesLimitWhenHighestAutoBidLimitIsBelowTaskMax();
  await testDirectBidSubmitsWhenHighestAutoBidLimitDiffers();
  await testDirectNormalBidAlreadyHighestBeforeReadingNextBidTotal();
  await testDirectBidOutsideAlreadyHighestRuleKeepsOriginalValidation();
  await testDirectBidWaitsForConfirmButtonEnabledAfterInput();
  await testDirectBidDoesNotClickAuctionLinkWhenLookingForConfirm();
  await testDirectBidClicksConfirmInsideBidModalOnly();
  await testDirectBidSubmitConfirmRequestsFormSubmit();
  await testDirectBidFinalConfirmUsesShortOutcomeWait();
  await testFinalBidAcceptsCurrentHighestStatusDespiteStaleRebidText();
  await testBuyoutClicksInstantBuyThenFinalAgree();
  await testStoreBuyoutClicksPurchaseFlow();
  await testStoreBuyoutIgnoresPriceInputAndClicksPurchaseButton();
  await testStoreBuyoutWaitsForInstantBuyAfterBulkPurchaseCheckbox();
  await testStoreBuyoutClicksForLabelWhenCheckboxInputIsHidden();
  await testStoreBuyoutMatchesYahooDummyCheckboxInsideLabel();
  await testStoreBuyoutSkipsCurrentPriceAboveTaxExcludedMaxValidation();
  await testStoreBuyoutReviewSkipsPayPayBenefitConfirmLink();
  await testStoreBuyoutFinalPurchaseClickDoesNotRepeatReviewConfirm();
  await testTimedStoreTaxBeforeBidUsesUserMaxForCurrentPriceValidation();
  await testStoreTaxIncludedCurrentPriceUsesTaxExcludedComparison();
  await testNormalProductValidationIgnoresRecommendationPrice();
  await testStoreTaxIncludedCurrentPriceStillRejectsAboveTaxExcludedMax();
  await testMultiBidClicksConfirmAfterInput();
  await testMultiBidWaitsAfterPriceInputBeforeConfirmClick();
  await testMultiBidRebidRequiredUsesTopDialogBidButton();
  await testMultiBidRebidRequiredDoesNotFallbackToOuterRaiseButton();
  await testMultiBidRebidRequiredUsesLatestVisibleCurrentPriceOverStaleScript();
  await testMultiBidRebidRequiredUsesYahooRebidConfirmButtonDataParams();
  await testMultiBidRebidSubmitButtonIsClickedOnlyOnce();
  await testMultiBidRebidWaitsOneSecondAfterPriceInputBeforeSubmit();
  await testMultiBidRebidRequiredFallsBackToDefaultInputPriceWhenCurrentMissing();
  await testMultiBidRebidRequiredPrefersDefaultInputPriceOverVisibleCurrent();
  await testMultiBidUsesTaxExcludedLatestPagePriceNotInputDefault();
  await testMultiBidPrefersYahooScriptTaxExcludedPrice();
  testOrderHistoryPrefersWinningPriceLabelOverFirstYenAmount();
  testOrderHistoryExtractsTransactionUrl();
  testOrderHistoryIgnoresAuctionLinksWithoutTransactionContact();
  testOrderHistoryExtractsUnlabeledWonPriceLine();
  testOrderHistoryExtractsFirstYenAmountWhenTextIsFlattened();
  testOrderHistoryUsesPriceElementWhenTextContentMergesTitleCodeWithPrice();
  testOrderHistoryPriceElementAcceptsRealYenCharacter();
  testOrderHistoryFallbackTreatsCommaSeparatedNumberAsPrice();
  testOrderHistoryKeepsWonTimeScopedToEachRow();
  testOrderHistoryUsesVisibleProductIdWhenRowContainsExtraAuctionLink();
  testOrderHistoryParsesYahooWonListRowsAndSkipsOuterCard();
  testOrderHistoryCombinesInfoBlockAndActionLinkFromYahooWonListItem();
  testOrderImportHistoryScopesExtractionToYahooWonItemList();
  testOrderImportHistoryExtractsStoreProductTypeFromWonRow();
  testOrderImportHistoryKeepsWonTimeAndTypeScopedToEachWonRow();
  testOrderHistoryExtractsStoreProductType();
  testWonHistoryNextPageUsesSharedVisibleTextNormalizer();
  testBiddingNextPageFindsYahooPaginationNextLink();
  testBiddingItemsExtractsOutbidRebidRows();
  testBiddingItemsExtractsRemainingTimeFromListRow();
  testBundleTransactionInfoValidatesQuantity();
  testBundleTransactionInfoDetectsQuantityMismatch();
  testBundleTransactionInfoAcceptsRedesignedQuantityLabel();
  testBundleTransactionInfoDetectsPopupBundleText();
  testDetectBundleRequestedComplete();
  testTransactionPageYahooIdTextDoesNotMeanLoggedOut();
  testLoginUrlStillMeansLoggedOut();
  testExplicitLoginPromptTextDoesNotMeanLoggedOutWithoutLoginUrl();
  testWonPageSeparatedLoginAndRequiredWordsDoNotMeanLoggedOut();
  testWonPageItemListOverridesGlobalLoginPromptText();
  await testProductPageLoginHintDoesNotShortCircuitBidExecution();
  testClickTransactionContactForProduct();
  testClickBundleTransactionActionFindsRequestButton();
  testClickBundleTransactionActionIgnoresInstructionText();
  testClickBundleTransactionActionFindsInputRoleButtonParent();
  testBundleTransactionActionStateDetectsDecideButton();
  testBundleTransactionActionStateDetectsReviewButtonAsDecide();
  testBundleRejectedStateFindsSingleTransactionStart('取引をはじめる');
  testBundleRejectedStateFindsSingleTransactionStart('購入手続きする');
  testBundleRejectedStateFindsSingleTransactionStart('購入手続きをする');
  testBundleRejectedStateFindsSingleTransactionStart('  購入手続きをする  ');
  testBundleRejectedStateFindsSingleTransactionStart('まとめて取引をはじめる', false);
  testBundleRejectedStateFindsSingleTransactionStart('購入手続きすることができません', false);
  testBundleRejectedStateFindsSingleTransactionStart('購入手続きをする', false, '/buyer/top');
  testBundleRejectedStateFindsSingleTransactionStart('購入手続きをする', false, '/trade/top', '/buyer/payment/input');
  testBundleRejectedStateFindsSingleTransactionStart('取引をはじめる', true, '/buyer/top');
  testBundleRejectedStateFindsSingleTransactionStart('購入手続きをする', false, '/trade/top', '', '/buyer/payment/input');
  testTransactionStartDoesNotClickPaymentControls();
  testBundleTransactionActionStateDetectsPlacementOkModal();
  testBundleTransactionActionStateDetectsWaitingShippingPaymentAmount();
  testBundleTransactionActionStateDetectsPaymentReadyPage();
  testBundleTransactionActionStateDetectsBuyerDeletedCancellation();
  testBundleTransactionActionStateUsesPrimaryStatusText();
  testExtractWaitingShippingScanResultFindsShippingFee();
  testExtractWaitingShippingScanResultDoesNotUseTotalPayment();
  testExtractWaitingShippingScanResultDetectsPendingShipping();
  testExtractWaitingShippingScanResultDetectsCancellation();
  testExtractWaitingShippingScanResultPendingBeatsOtherShippingText();
  testExtractBundleScanResultDetectsWaitingForSellerAgreement();
  testExtractBundleScanResultDetectsChildAgreementPopup();
  testExtractBundleScanResultDetectsMainAgreementPopup();
  testExtractBundleScanResultPrefersInputRequiredWhenInputLinkExists();
  testExtractBundleScanResultExtractsDeliveryMethodShippingFee();
  testMultipleBundleMethodsWaitForFinalShipping();
  testExtractBundleScanResultExtractsPaymentShippingFee();
  testExtractBundleScanResultKeepsSellerPaidPaymentShippingText();
  testExtractBundleScanResultKeepsFreePaymentShippingText();
  testExtractBundleScanResultKeepsCodPaymentShippingText();
  testExtractBundleScanResultDetectsBundleRejected();
  testBundleScanNoticePriorityAndVisibility();
  testExtractPendingShipmentScanResultDetectsStorePending();
  testExtractPendingShipmentScanResultDetectsNormalPending();
  testExtractPendingShipmentScanResultDetectsNormalV2ShippedWithTracking();
  testExtractPendingShipmentScanResultReadsNormalV2InquiryNumberFromNextData();
  testExtractPendingShipmentScanResultReadsNormalV2InquiryNumberFromTable();
  testExtractPendingShipmentScanResultTreatsNormalV2UnregisteredTrackingAsPending();
  testExtractPendingShipmentScanResultUsesNormalV2NextDataWhenStatusDomIsMissed();
  testExtractPendingShipmentScanResultUsesNormalV2NextDataSellerNameWithoutClick();
  testExtractPendingShipmentScanResultPrefersNormalV2MessageTrackingBeforeSellerName();
  testNormalV2NextDataDoesNotChangeOldFlowBeforeSellerSendDone();
  testExtractPendingShipmentScanResultNormalV2RequestsSellerInfoWithoutTracking();
  testExtractNormalV2SellerInfoNameScopesNameToSellerTable();
  testClickNormalV2InfoTabClicksExactVisibleControl();
  testExtractPendingShipmentScanResultDetectsStoreShipped();
  testExtractPendingShipmentScanResultStoreUsesShippingInfoSectionOnly();
  testExtractPendingShipmentScanResultExtractsStoreShipmentTableFields();
  testExtractPendingShipmentScanResultExtractsSagawaStoreShipmentFromTradeInfo();
  testExtractPendingShipmentScanResultFallsBackToStoreInfoName();
  testExtractPendingShipmentScanResultFallsBackToStructuredStoreInfoName();
  testExtractPendingShipmentScanResultStoreDoesNotUseUnlabeledBodyNumber();
  testExtractPendingShipmentScanResultIgnoresLeadingZeroPhoneNumberAsTracking();
  testExtractPendingShipmentScanResultDoesNotTreatShippingMethodOnlyAsRenderedFallback();
  testExtractPendingShipmentScanResultIgnoresTrackingTextInProductTitleForRenderReadiness();
  testExtractPendingShipmentScanResultDoesNotUseShipmentNoticeAsSellerNameFallback();
  testExtractPendingShipmentScanResultIgnoresLeadingZeroTenDigitPhoneNumberAsTracking();
  testExtractPendingShipmentScanResultTrimsTrackingFieldToFirstNumber();
  testExtractPendingShipmentScanResultDetectsNormalShipped();
  testExtractPendingShipmentScanResultAcceptsTenDigitTrackingNumber();
  testExtractPendingShipmentScanResultExtractsNormalShipmentTableFields();
  testExtractPendingShipmentScanResultNormalShippingCompanyUsesPaymentInfoOnly();
  testExtractPendingShipmentScanResultSkipsOwnProductIdNumber();
  testExtractPendingShipmentScanResultSkipsNumericOwnProductIdNumber();
  testExtractPendingShipmentScanResultSearchesOnlyVisibleMessageListForNormalTracking();
  testExtractPendingShipmentScanResultIgnoresScriptNumbersInsideMessageList();
  testExtractPendingShipmentScanResultPrefersDeliveryInfoTrackingBeforeMessages();
  testExtractPendingShipmentScanResultFallsBackToSellerWhenVisibleMessageHasNoTracking();
  testExtractPendingShipmentScanResultDoesNotFallbackToMessageTextContentWhenInnerTextEmpty();
  testExtractPendingShipmentScanResultUsesOnlyMessageBodyTextInMessageList();
  testExtractPendingShipmentScanResultExtractsInquiryNumberLabel();
  testExtractPendingShipmentScanResultExtractsInquiryNumberWithLineBreakLabel();
  testExtractPendingShipmentScanResultSkipsTitleTrackingLabelAndFindsLaterInquiryNumber();
  testExtractTrackingNumberFromTextAcceptsLineBreakInsideInquiryLabel();
  testExtractPendingShipmentScanResultFindsHyphenatedTrackingInMessages();
  testExtractPendingShipmentScanResultTreatsUnregisteredTrackingAsPending();
  testExtractPendingShipmentScanResultFallsBackToSellerInfoName();
  testExtractPendingShipmentScanResultFallsBackToSellerInfoNameInsideFullTradeBlock();
  testExtractPendingShipmentScanResultFallsBackToSellerName();
  testExtractPendingShipmentScanResultDetectsCancelled();
  testExtractPendingShipmentScanResultDetectsVisibleStoppedTransactionDialog();
  testExtractPendingShipmentScanResultUsesPrimaryStatusText();
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
