// Local fixtures only. All browser requests, including Japan Post URLs, are intercepted.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { submitPostageLogin, fillPostageLogin, openPostageSender, advancePostageRecipient, postagePage, postageTomorrow, postageDispatchDate } = require('./postage');
const fixtureLogin = { email: 'sample@example.invalid', password: 'fixture' };
const url = 'https://www.int-mypage.post.japanpost.jp/mypage/M010000.do';
const emsNotice = {
  type: 'alert',
  url: url.replace('M010000.do', 'M060400.do?request_locale=ja'),
  message: '選択された国・地域は、 ＥＭＳの取扱地域が限られますので、事前に\nご確認ください。\n取扱地域： 全地域（海外領土を除く）'
};
const tomorrow = postageTomorrow();
const base = {
  shipmentId: 14,
  claimToken: 'test',
  address: { name: '刘先生', line1: '', line2: '东街', line3: '北京', country: '中国', phone: '01055555555' },
  items: [
    { name: 'shirt', price: 900, qty: 2 },
    { name: 'bag', price: 250, qty: 1 }
  ]
};
const radio = (name) => '<label><input type="radio">' + name + '</label>';
const row = (name, field) => '<tr><th>' + name + '</th><td>' + field + '</td></tr>';
const table = (html) => '<table>' + html + '</table>';
const person = (name, street) =>
  '<tr><td><input type="radio"></td><td>' +
  name +
  '</td><td>' +
  street +
  ' 北京 CHINA</td><td><button onclick="this.closest(\'tr\').remove()">削除</button></td></tr>';
const recipients = (people) =>
  '<button>お届け先住所を追加</button>' +
  table(row('検索条件', '<select><option>氏名</option></select><input><button>検索</button>')) +
  table(people) +
  '<button>次へ</button>';
const postalRow = (id, name, canDelete = true) => `
  <tr><td><input type="radio" name="sel" value="${id}"></td>
    <td><a href="#" onclick="alert('detail')">${name}</a></td><td>地址略...</td>
    <td>${canDelete ? `<input type="button" value="削除" onclick="setValue('cdSel','${id}');submitCommand('del');">` : ''}</td>
  </tr>`;
const deletePage = (name) => `
  <div class="boxMain">
    <div class="ttl">以下のお届け先を削除します、ご確認ください</div>
    <div class="mrgT10"><table class="border">
      <tr><th class="le">お名前</th><td class="le">
        ${name}&nbsp;
      </td></tr>
      <tr><th class="le">住所2（○番－○号　町名,　○丁目）</th><td class="le">旧住所&nbsp;</td></tr>
    </table></div>
    <div class="mrgT10" align="center">
      <input type="button" value="　削　除　" onclick="submitCommand('update');" class="button">
      <input type="button" value="　削除しない　 " onclick="submitCommand('back');" class="button">
    </div>
  </div>
  <script>window.actions = []; function submitCommand(cmd) { actions.push(cmd); }</script>`;
const postalSearch = (keyword, people = '') => `
  <input type="button" value="お届け先の入力" onclick="submitCommand('directInput');">
  <input type="button" value="お届け先住所を追加" onclick="submitCommand('add');">
  <table class="border"><tr><th>検索条件</th><td>
    <select name="addrSearchBean.findCat"><option value="NAME">氏名</option><option value="ADDR">住所</option></select>
    <input type="text" name="addrSearchBean.keyWord" value="${keyword}">
    <input type="button" value="検索" onclick="submitCommand('searchbtn');">
  </td></tr></table>
  <table class="border"><tr><th>選択</th>
    <th><a href="javaScript:submitCommand('sortColName');">氏名</a></th>
    <th><a href="javaScript:submitCommand('sortColAddr');">住所</a></th><th></th>
  </tr>${people}</table>
  <table>${keyword ? '' : `<tr><td>1 2 3 4 5
    <input type="button" value="次へ" onclick="submitCommand('nextPage');">1 - 20 / 928 件
  </td></tr>`}${keyword && people.match(/<tr>/g)?.length === 1
    ? '<tr><td><input type="button" value="前へ" disabled> 1 <input type="button" value="次へ" disabled> 1 - 1 / 1 件</td></tr>'
    : ''}</table>
  <input type="button" value="次へ" onclick="selAddr();">
  <script>
    window.actions = [];
    function setValue(key, id) { actions.push([key, id]); }
    function submitCommand(cmd) { actions.push(cmd); }
    function selAddr() { actions.push(document.querySelector('input[name=sel]:checked').value); }
  </script>`;
const form =
  table(
    ['お名前', '住所1', '住所2', '住所3', 'ご連絡先電話番号', 'ご連絡先FAX番号']
      .map((k) => row(k, '<input>'))
      .join('') + row('国名・地域', '<select><option></option><option value="CN">中国 (CHINA)</option></select>')
  ) + '<button>次へ</button>';
const itemTable =
  '<tr><td><input placeholder="内容品名"><input placeholder="単価"><select><option>JPY/円</option></select>' +
  `<input placeholder="個数"><input type="button" value="確定" onclick="JavaScript:submitCommand('itemAdd2')"></td></tr>`;
const saved = (i) => '<tr><td>' + i.name + '</td><td><button>編集</button><button>削除</button></td></tr>';
const warning =
  '<div>内容品帳に登録可能な件数を超えました。<button onclick="this.parentNode.remove()">OK</button></div>';
const declaration =
  table(row('内容品種別', '<select id="kind"><option>商品</option><option>贈物</option></select>')) +
  `<b>危険物についてのご確認</b>
   <label><input type="checkbox" name="ShippingBean.danger" id="M060800_ShippingBean_danger" value="true">
     <input type="hidden" name="__checkbox_ShippingBean.danger" value="true">
     上記内容品は危険物に該当しないことを確認済みです。</label>
   <input type="button" value="　次へ　" onclick="inforegist();">
   <script>
     window.actions = [];
     function submitCommand(cmd) { actions.push([cmd, document.getElementById('M060800_ShippingBean_danger').checked]); }
     function inforegist() { submitCommand('inforegist'); }
   </script>`;
const dateForm =
  table(
    row('発送予定日', '<select><option>---</option><option>' + tomorrow + '</option></select>') +
      row(
        '取扱方法',
        '<label><input type="radio" onclick="document.querySelector(\'#route\').disabled=false">返送</label>'
      ) +
      row('輸送種別', '<label><input type="radio" id="route" disabled>最も経済的な線路</label>') +
      row('有償／無償', '<label><input type="radio" checked id="paid">有償</label>' + radio('無償'))
  ) + '<button>次へ</button>';
function summary(method) {
  return (
    '<div>お届け先 刘先生 东街 北京 CHINA 01055555555</div>' +
    table(
      row('発送予定日', tomorrow) +
        row('有償／無償', '無償') +
        row(
          '発送種別',
          method === 'EMS'
            ? 'EMS（物品）'
            : '国際小包 ' + (method === '航空' ? '航空便' : '船便') + ' 返送 最も経済的な線路'
        ) +
        base.items
          .map((i) => '<tr><td>' + i.name + '</td><td>' + i.price + ' JPY</td><td>' + i.qty + '</td></tr>')
          .join('') +
        row('内容品種別', '贈物') +
        row('内容品総額', '2,050 円')
    ) +
    '<button>送り状を登録する</button>'
  );
}
// Simulate the extension boundary, including a lost PDF response and revocation at the submit fence.
async function workerScenario(revoke, dispatchDate = null, login = {}) {
  const calls = [];
  let attached = false;
  const session = login.reuseTab ? { shippingTab: 1 } : login.retained ? { shippingLoginTab: 1 } : {};
  const removed = [];
  const menuUrl = url.replace('M010000.do', 'M010100.do?request_locale=ja');
  let currentUrl = login.reuseTab || login.manual ? menuUrl : url;
  let activeId = 2;
  let failure, onEvent;
  let clock = Date.parse('2026-12-31T14:59:55Z');
  const postalDates = [];
  let attempts = 0,
    menus = 0;
  const vm = require('node:vm');
  const context = {
    atob,
    Date: class extends Date { static now() { return clock; } },
    console: { warn() {} },
    setInterval() {
      return 1;
    },
    clearInterval() {},
    setTimeout(fn, ms) {
      return setImmediate(() => {
        clock += ms;
        fn();
      });
    },
    clearTimeout: clearImmediate,
    chrome: {
      runtime: {
        sendNativeMessage: async (host, message) => {
          assert.equal(host, 'com.gdaipai.postage');
          assert.deepEqual({ ...message }, { action: 'postage-login' });
          if (login.nativeFailed) throw Error('sensitive test error');
          if (!login.native) throw Error('Specified native messaging host not found.');
          return fixtureLogin;
        }
      },
      debugger: {
        attach: async () => {
          calls.push('attach');
          if (login.detached) throw Error('unavailable');
          attached = true;
        },
        detach: async () => { attached = false; calls.push('detach'); },
        onEvent: { addListener(fn) { onEvent = fn; }, removeListener() {} },
        sendCommand: async (target, command, args) => {
          assert.equal(target.tabId, 1);
          if (command === 'Page.handleJavaScriptDialog') calls.push('alert:' + args.accept);
          assert(!command.startsWith('Input.'), 'Postal workflow must not send debugger input');
        }
      },
      storage: { session: {
        get: async () => ({ ...session }),
        remove: async key => { delete session[key]; },
        set: async values => { Object.assign(session, values); }
      } },
      tabs: {
        create: async options => {
          assert.equal(options.url, url + '?request_locale=ja');
          calls.push('create-tab');
          return { id: 1 };
        },
        get: async id => ({ id, windowId: 3, active: id === activeId, status: 'complete', url: currentUrl }),
        query: async options => {
          assert.deepEqual({ ...options }, { active: true, windowId: 3 });
          return [{ id: activeId, windowId: 3 }];
        },
        update: async (id, options) => {
          activeId = id;
          assert.deepEqual({ ...options }, { active: true });
          calls.push(id === 1 ? 'activate' : 'restore');
        },
        remove: async id => { removed.push(id); }
      },
      scripting: {
        executeScript: async ({ world, func, args, target }) => {
          if (world === 'ISOLATED' && func.name === 'fillPostageLogin') {
            assert(login.native && !attached);
            assert.deepEqual([...target.documentIds], ['login-document']);
            assert.deepEqual(args[0], fixtureLogin);
            calls.push('filled');
            return [{ result: 'filled' }];
          }
          if (world === 'MAIN') {
            assert.equal(target.tabId, 1);
            if (func.name === 'submitPostageLogin') {
              if (args[0] === true) return [{ documentId: 'login-document', result: 'readyToFill' }];
              if (login.native || target.documentIds) assert.deepEqual([...target.documentIds], ['login-document']);
              assert.equal(args.length, 0);
              assert(!attached);
              calls.push('submitLogin');
              if (login.noFill || (login.slow && calls.filter(c => c === 'submitLogin').length < 10))
                return [{ result: 'missingPassword' }];
              calls.push('loginSubmitted');
              if (login.userSwitched) activeId = 4;
              return [{ result: 'ok' }];
            }
            if (func.name === 'advancePostageRecipient') {
              assert.deepEqual([...args], ['2']);
              calls.push('advanceRecipient');
              if (login.emsNotice) {
                const show = (data, tabId = 1) => onEvent({ tabId }, 'Page.javascriptDialogOpening', data);
                await show(emsNotice, 2);
                await show({ ...emsNotice, url: 'https://example.org/mypage/M060400.do' });
                await show({ ...emsNotice, message: '内容にエラーがあります' });
                await show({ ...emsNotice, type: 'prompt' });
                await show(login.emsNotice);
              }
              return [{ result: 'ok' }];
            }
            assert.equal(func.name, 'openPostageSender');
            assert.equal(args.length, 0);
            calls.push('openSender');
            return [{ result: 'ok' }];
          }
          const [action, data, param] = args;
          if (['menu', 'loginLanguage', 'loginJapanese'].includes(action) || param === '印刷終了')
            assert.equal(attached, false, action + ' must run without debugger');
          assert(!data.claimToken);
          calls.push(action);
          if (login.emsNotice && action === 'type')
            await onEvent({ tabId: 1 }, 'Page.javascriptDialogOpening', emsNotice);
          if (login.itemError && action === 'item' && param === 1) {
            const dialog = { type: 'alert', url: url.replace('M010000', 'M060800'), message: '内容にエラーがあります' };
            await onEvent({ tabId: 2 }, 'Page.javascriptDialogOpening', dialog);
            await onEvent({ tabId: 1 }, 'Page.javascriptDialogOpening', { ...dialog, type: 'confirm' });
            await onEvent({ tabId: 1 }, 'Page.javascriptDialogOpening', dialog);
          }
          if (action === 'senderReady' && login.menuStuck) return [{ result: null }];
          if (action === 'typeReady' && (login.addressStuck || calls.filter(c => c === action).length < 3))
            return [{ result: null }];
          if (['date', 'verify', 'register'].includes(action)) postalDates.push(param);
          if (action === 'menu') {
            if (login.manual) return [{ result: 'ready' }];
            if (login.rejected && menus === 1) return [{ result: { error: '邮政登录后返回了登录页' } }];
            if (login.stuck) return [{ result: 'login' }];
            if (login.slow && menus === 1 && calls.filter(c => c === 'menu').length < 85)
              return [{ result: 'login' }];
            const states = ['login', 'login', 'login', 'login', 'fresh', 'fresh', 'ready', 'busy', 'login', 'ready'];
            return [{ result: states[menus++] }];
          }
          if (action === 'loginLanguage') return [{ result: login.chinese && menus === 1 ? 'switching' : 'ja' }];
          if (action === 'loginJapanese')
            return [{ result: login.localeStuck || calls.filter(c => c === action).length < 3 ? null : 'ja' }];
          if (action === 'click') assert.notEqual(param, 'ログイン');
          if (action === 'results') {
            if (param === 'choose') return [{ result: { selectedId: '2' } }];
            if (param === 'clean') return [{ result: { deleting: '2' } }];
            if (param.afterDelete === '2') return [{ result: { deleting: '3' } }];
            assert.equal(param.afterDelete, '3');
            return [{ result: 'add' }];
          }
          if (action === 'number') return [{ result: 'EN000000001JP' }];
          if (action === 'pdf') return [{ result: Buffer.from('%PDF-test').toString('base64') }];
          return [{ result: 'ok' }];
        }
      }
    }
  };
  vm.runInNewContext(require('fs').readFileSync(require.resolve('./postage'), 'utf8'), context);
  await context.executePostage({ ...base, method: '航空', dispatchDate }, async (path, init) => {
    if (typeof init.body === 'string') assert(!init.body.includes(fixtureLogin.password) && !init.body.includes(fixtureLogin.email));
    if (path.includes('/pdf?')) {
      if (login.pdfFailed) throw Object.assign(Error('upload rejected'), { status: 409 });
      assert.equal(init.headers['X-Yahoo-Claim'], 'test');
      assert.equal(Buffer.from(init.body).toString(), '%PDF-test');
      if (++attempts === 1) throw Error('connection reset');
      calls.push('saved');
      return {};
    }
    const { action, error, step } = JSON.parse(init.body);
    if (action === 'heartbeat') calls.push('progress:' + step);
    if (action === 'failed') failure = error;
    calls.push('server:' + action);
    if (revoke && action === 'submit') throw Error('revoked');
    return {};
  }, async () => {
    calls.push('yahoo');
    clock += 45000;
  });
  assert.deepEqual(removed, []);
  assert.equal(calls.includes('create-tab'), !login.reuseTab && !login.retained);
  if (!failure) currentUrl = menuUrl;
  if (login.navigatedAway) currentUrl = 'https://auctions.yahoo.co.jp/';
  await context.closeIdlePostageTab();
  await context.closeIdlePostageTab();
  const keepLogin = login.noFill || login.localeStuck || login.stuck || login.rejected || login.nativeFailed;
  assert.deepEqual(removed, keepLogin || login.pdfFailed || login.navigatedAway ? [] : [1]);
  assert.equal(session.shippingTab, undefined);
  assert.equal(session.shippingLoginTab, keepLogin ? 1 : undefined);
  if (login.nativeFailed) {
    assert.match(failure, /setup-postage-login/);
    assert(!failure.includes('sensitive') && !calls.includes('loginSubmitted'));
    return;
  }
  if (login.native)
    assert.deepEqual(calls.filter(c => c === 'filled' || c === 'loginSubmitted'),
      ['filled', 'loginSubmitted', 'filled', 'loginSubmitted']);
  assert.equal(calls.filter(c => c === 'activate').length, login.noFill || login.slow ? 1 : 0);
  assert.equal(calls.filter(c => c === 'restore').length, login.slow && !login.userSwitched ? 1 : 0);
  if (login.manual) {
    assert(!failure && !calls.includes('submitLogin') && calls.includes('saved'));
    return;
  }
  if (login.rejected) {
    assert.match(failure, /返回了登录页/);
    assert.equal(calls.filter(c => c === 'loginSubmitted').length, 1);
    assert(!calls.includes('attach') && !calls.includes('server:submit'));
    return;
  }
  if (login.pdfFailed) {
    assert.equal(failure, 'upload rejected');
    assert(calls.includes('server:tracking') && !calls.includes('saved'));
    return;
  }
  assert(!attached);
  if (login.noFill) {
    assert.match(failure, /密码仍为空，未点击登录/);
    assert(!calls.includes('attach') && !calls.includes('loginSubmitted'));
    assert(!calls.includes('server:submit'));
    return;
  }
  if (login.localeStuck) {
    assert.match(failure, /切换日语/);
    assert(!calls.includes('submitLogin') && !calls.includes('server:submit'));
    assert(!calls.includes('attach') && !calls.includes('loginSubmitted'));
    return;
  }
  if (login.chinese) {
    assert.equal(calls.filter(c => c === 'loginJapanese').length, 3);
    assert(calls.indexOf('submitLogin') > calls.lastIndexOf('loginJapanese'));
  } else assert(!calls.includes('loginJapanese'));
  if (login.stuck) {
    assert.match(failure, /提交登录后未进入邮政菜单/);
    assert.equal(calls.filter(c => c === 'loginSubmitted').length, 1);
    assert(!calls.includes('attach') && !calls.includes('server:submit'));
    return;
  }
  assert(calls.indexOf('attach') > calls.indexOf('loginSubmitted'));
  assert(calls.indexOf('attach') < calls.indexOf('openSender'));
  assert.equal(calls.filter(c => c === 'openSender').length, 1);
  assert(calls.indexOf('senderReady') > calls.indexOf('openSender'));
  if (login.menuStuck) {
    assert.match(failure, /送り状作成.*未检测到寄件人选择页/);
    assert(!calls.includes('progress:默认寄件人') && !calls.includes('sender') && !calls.includes('server:submit'));
    return;
  }
  assert(calls.indexOf('progress:默认寄件人') > calls.indexOf('senderReady'));
  assert(calls.indexOf('sender') > calls.indexOf('progress:默认寄件人'));
  assert.deepEqual(calls.filter(c => ['search', 'results', 'deleteDialog', 'address'].includes(c)), [
    'search', 'results', 'deleteDialog', 'results', 'deleteDialog', 'results', 'address', 'search', 'results'
  ]);
  assert.equal(calls.filter(c => c === 'advanceRecipient').length, 1);
  assert(calls.indexOf('advanceRecipient') < calls.indexOf('typeReady'));
  if (login.emsNotice) {
    assert.deepEqual(calls.filter(c => c.startsWith('alert:')), ['alert:true']);
    assert(calls.indexOf('alert:true') > calls.indexOf('advanceRecipient'));
    assert(calls.indexOf('alert:true') < calls.indexOf('typeReady'));
  }
  if (login.addressStuck) {
    assert.match(failure, /收件地址.*未进入物流方式页/);
    assert(!calls.includes('progress:选择物流方式') && !calls.includes('type') && !calls.includes('server:submit'));
    return;
  }
  assert(calls.indexOf('progress:选择物流方式') > calls.lastIndexOf('typeReady'));
  if (login.itemError) {
    assert.deepEqual(calls.filter(c => c.startsWith('alert:')), ['alert:true']);
    assert.match(failure, /申报内容有误/);
    assert(!calls.includes('declaration') && !calls.includes('server:submit'));
    return;
  }
  assert.equal(calls.filter(c => c === 'loginSubmitted').length, revoke ? 1 : 2);
  if (!login.detached && !revoke) {
    assert(calls.indexOf('detach') > calls.indexOf('saved'));
    assert(calls.indexOf('detach') < calls.lastIndexOf('loginSubmitted'));
  }
  assert(calls.indexOf('yahoo') > 0 && calls.indexOf('yahoo') < calls.indexOf('server:submit'));
  assert.equal(calls.filter((c) => c === 'register').length, revoke ? 0 : 1);
  if (!revoke) {
    const expected = dispatchDate ? '2027/1/4' : '2027/1/2';
    assert.deepEqual(postalDates, [expected, expected, expected]);
    assert.equal(attempts, 2);
    assert.equal(menus, 10);
    assert(calls.indexOf('server:submit') < calls.indexOf('register'));
    assert(calls.indexOf('server:tracking') < calls.indexOf('saved'));
    assert(calls.indexOf('saved') < calls.lastIndexOf('click'));
  } else assert(!calls.includes('saved'));
}
async function run() {
  await workerScenario(false, null, { native: true, chinese: true });
  await workerScenario(false, null, { nativeFailed: true });
  await workerScenario(false);
  await workerScenario(false, null, { reuseTab: true });
  await workerScenario(false, null, { navigatedAway: true });
  await workerScenario(false, null, { pdfFailed: true });
  await workerScenario(true);
  await workerScenario(false, '2027-01-04');
  await workerScenario(false, null, { chinese: true });
  await workerScenario(false, null, { chinese: true, slow: true });
  await workerScenario(false, null, { slow: true, userSwitched: true });
  await workerScenario(false, null, { noFill: true });
  await workerScenario(false, null, { rejected: true });
  await workerScenario(false, null, { retained: true, noFill: true });
  await workerScenario(false, null, { retained: true, manual: true });
  await workerScenario(false, null, { chinese: true, localeStuck: true });
  await workerScenario(false, null, { stuck: true });
  await workerScenario(false, null, { detached: true });
  await workerScenario(false, null, { menuStuck: true });
  await workerScenario(false, null, { addressStuck: true });
  await workerScenario(false, null, { emsNotice });
  await workerScenario(false, null, { emsNotice: {
    ...emsNotice, type: 'confirm', message: '選択された国・地域は、EMSの取扱地域が限られますので、事前にご確認ください。取扱地域：一部地域'
  } });
  await workerScenario(false, null, { itemError: true });
  const midnight = Date.parse('2026-12-31T15:00:00Z');
  assert.equal(postageDispatchDate('2027-01-01', midnight), '2027/1/1');
  assert.throws(() => postageDispatchDate('2026-12-31', midnight), /已过期/);
  assert.equal(postageTomorrow(Date.parse('2026-12-30T15:01:00Z')), '2027/1/1');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const page = await browser.newPage();
    await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' }));
    const pdf = await require('pdf-lib').PDFDocument.create();
    for (let i=0;i<4;i++) pdf.addPage();
    const bytes=Buffer.from(await pdf.save());
    await page.route('**/test-sheet.pdf',r=>r.fulfill({contentType:'application/pdf',body:bytes}));
    await page.goto(url);
    let job = base;
    async function action(name, p) {
      const result = await page.evaluate(
        `(${postagePage.toString()})(${JSON.stringify(name)},${JSON.stringify(job)},${JSON.stringify(p)})`
      );
      return result;
    }
    const loginForm = (locale) => `
      <form id="M010000" method="post">
        <input type="hidden" name="request_locale" value="${locale}">
        <select name="localeSel" onchange="setValue('request_locale', this.value);submitCommand('execute');">
          <option value="zh" ${locale === 'zh' ? 'selected' : ''}>中文</option>
          <option value="ja" ${locale === 'ja' ? 'selected' : ''}>日本語</option>
        </select>
        <input name="loginBean.id" id="M010000_loginBean_id"><input type="password" name="loginBean.pw" id="M010000_loginBean_pw">
        <a href="javaScript:submitCommand('userRegist0');"><img alt="新規会員登録"></a>
        <a href="javaScript:setValue('request_locale',document.forms[0].elements['localeSel'].value);mailSave('mailS','loginBean.id');submitCommand('login');">
          <img alt="${locale === 'zh' ? '登入' : 'ログイン'}" width="59" height="59">
        </a>
      </form>
      <script>
        window.commands = [];
        function setValue(name, value) { document.forms[0].elements[name].value = value; }
        function mailSave(key, field) { commands.push([key, field]); }
        function submitCommand(cmd) { commands.push(cmd); }
        document.onclick = e => commands.push(e.target.querySelector('img')?.alt);
      </script>`;
    await page.setContent(loginForm('zh'));
    assert.equal(await action('menu'), 'login');
    assert.equal(await page.evaluate(submitPostageLogin), null);
    assert.equal(await action('loginLanguage'), 'switching');
    assert.equal(await page.locator('input[name=request_locale]').inputValue(), 'ja');
    assert.equal(await action('loginJapanese'), null);
    assert.equal(await page.evaluate(submitPostageLogin), null);
    assert.deepEqual(await page.evaluate(() => window.commands), ['execute']);
    await page.setContent(loginForm('ja'));
    assert.equal(await action('loginJapanese'), 'ja');
    assert.equal(await action('loginLanguage'), 'ja');
    assert.deepEqual(await page.evaluate(() => window.commands), []);
    assert.equal(await action('menu'), 'login');
    // Chrome can match :autofill even though no value is ready to submit.
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('input[name^="loginBean."]')) {
        el.matches = selector => selector === ':autofill' || Element.prototype.matches.call(el, selector);
      }
    });
    assert.equal(await page.evaluate(submitPostageLogin), 'missingBoth');
    await page.locator('[name="loginBean.pw"]').fill('fixture');
    assert.equal(await page.evaluate(submitPostageLogin), 'missingEmail');
    await page.locator('[name="loginBean.pw"]').fill('');
    await page.locator('[name="loginBean.id"]').fill('test@example.invalid');
    assert.equal(await page.evaluate(submitPostageLogin), 'missingPassword');
    assert.deepEqual(await page.evaluate(() => window.commands), []);
    assert.equal(await page.locator('form input[required]').count(), 0);
    await page.locator('[name="loginBean.pw"]').fill('fixture');
    await page.evaluate(() => { window.savedMailSave = window.mailSave; window.mailSave = undefined; });
    assert.equal(await page.evaluate(submitPostageLogin), null);
    await page.evaluate(() => { window.mailSave = window.savedMailSave; });
    // A filled read-only input is included in the POST even though Chrome
    // excludes it from constraint validation.
    await page.locator('[name="loginBean.pw"]').evaluate(el => { el.readOnly = true; });
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend',
      '<div id="overlay" style="position:fixed;inset:0"></div>'));
    assert.equal(await page.evaluate(submitPostageLogin), 'ok');
    await page.waitForFunction(() => window.commands.includes('login'), null, { timeout: 3000 });
    assert.deepEqual(await page.evaluate(() => window.commands), ['ログイン', ['mailS', 'loginBean.id'], 'login']);
    assert.equal(await action('menu', 'login'), 'login');
    assert.match((await page.evaluate(submitPostageLogin)).error, /停止重复提交/);
    assert.deepEqual(await page.evaluate(() => window.commands), ['ログイン', ['mailS', 'loginBean.id'], 'login']);
    await page.setContent(loginForm('ja'));
    assert.match((await action('menu', 'login')).error, /返回了登录页/);
    await page.locator('[name="loginBean.id"]').fill('test@example.invalid');
    await page.locator('[name="loginBean.pw"]').fill('fixture');
    await page.evaluate(() => {
      document.querySelector('a:last-of-type').click = () => { throw Error('simulated exception'); };
    });
    assert.match((await page.evaluate(submitPostageLogin)).error, /点击邮政登录链接失败/);
    assert.match((await page.evaluate(submitPostageLogin)).error, /停止重复提交/);
    assert.deepEqual(await page.evaluate(() => window.commands), []);
    await page.setContent(loginForm('ja'));
    await page.locator('a').last().evaluate(el => el.after(el.cloneNode(true)));
    assert.match((await page.evaluate(submitPostageLogin)).error, /多个邮政登录按钮/);
    await page.locator('a').evaluateAll(links => links.slice(1).forEach(el => el.remove()));
    assert.equal(await page.evaluate(submitPostageLogin), null);
    assert.deepEqual(await page.evaluate(() => window.commands), []);
    // Exercise the original javascript: link and native form navigation. All
    // requests are served by the local route handler above.
    await page.setContent(loginForm('ja'));
    await page.evaluate(() => {
      const form = document.forms[0];
      form.action = 'https://example.invalid/';
      form.elements['loginBean.id'].value = 'previous@example.invalid';
      window.submitCommand = cmd => { if (cmd === 'login') form.submit(); };
    });
    assert.match((await page.evaluate(fillPostageLogin, fixtureLogin)).error, /不匹配/);
    assert.equal(await page.locator('input[type=password]').inputValue(), '');
    await page.evaluate(() => { document.forms[0].action = '/mypage/M010000.do'; });
    assert.equal(await page.evaluate(submitPostageLogin, true), 'readyToFill');
    assert.equal(await page.evaluate(fillPostageLogin, fixtureLogin), 'filled');
    const [response] = await Promise.all([
      page.waitForNavigation({ url, timeout: 3000 }),
      page.evaluate(submitPostageLogin)
    ]);
    const post = response.request();
    assert.equal(post.method(), 'POST');
    const fields = new URLSearchParams(post.postData());
    assert.equal(fields.get('loginBean.id'), 'sample@example.invalid');
    assert.equal(fields.get('loginBean.pw'), 'fixture');
    const menu = `<table class="servicetable_spc"><tr>
      <td><a href="javaScript:submitCommand('onlineS');"><img alt="送り状作成"></a></td>
      <td><a href="javaScript:submitCommand('onlineSList');"><img alt="発送予定データ"></a></td>
      <td><a href="javaScript:submitCommand('history');"><img alt="発送履歴を見る"></a></td>
      <td><a href="javaScript:submitCommand('addr');"><img alt="アドレス帳"></a></td>
      <td><a href="javaScript:submitCommand('item');"><img alt="内容品帳"></a></td>
    </tr></table><script>window.actions = []; function submitCommand(cmd) { actions.push(cmd); }</script>`;
    await page.setContent(menu);
    assert.equal(await page.evaluate(submitPostageLogin), 'menuLoaded');
    assert.deepEqual(await page.evaluate(() => window.actions), []);
    assert.equal(await action('menu'), 'ready');
    assert.equal(await page.evaluate(openPostageSender), 'ok');
    assert.deepEqual(await page.evaluate(() => window.actions), ['onlineS']);
    assert.equal(await action('senderReady'), null);
    await page.setContent(menu.replace("onlineS'", "onlineSList'"));
    assert.match((await page.evaluate(openPostageSender)).error, /指令不匹配/);
    assert.deepEqual(await page.evaluate(() => window.actions), []);
    await page.setContent(menu.replace('発送予定データ', '送り状作成'));
    assert.match((await page.evaluate(openPostageSender)).error, /唯一/);
    await page.setContent(menu.replace('href="javaScript:', 'onclick="'));
    assert.equal(await page.evaluate(openPostageSender), 'ok');
    assert.deepEqual(await page.evaluate(() => window.actions), ['onlineS']);
    await page.setContent('<img alt="ご依頼主を選択する">' +
      table(row('既定', '<input checked type="radio">')) +
      '<button onclick="window.advanced=true">次へ</button>');
    assert.equal(await action('senderReady'), 'ok');
    assert.equal(await page.evaluate(() => !!window.advanced), false);
    assert.equal(await action('sender'), 'ok');
    assert.equal(await page.evaluate(() => window.advanced), true);
    const similar = postalRow(1, base.address.name + 'A');
    const same = postalRow(2, base.address.name);
    await page.setContent(postalSearch('', similar + same));
    assert.equal(await action('search'), 'ok');
    assert.equal(await action('results', 'clean'), null);
    assert.deepEqual(await page.evaluate(() => window.actions), ['searchbtn']);
    const another = postalRow(3, base.address.name);
    await page.setContent(postalSearch(base.address.name, similar + same + another));
    assert.deepEqual(await action('results', 'clean'), { deleting: '2' });
    assert.equal(await action('deleteDialog', '2'), null);
    assert.match((await action('results', { afterDelete: '2' })).error, /原记录仍在/);
    assert.deepEqual(await page.evaluate(() => window.actions), [['cdSel', '2'], 'del']);
    await page.setContent(deletePage(base.address.name + 'A'));
    assert.match((await action('deleteDialog', '2')).error, /姓名与本单不符/);
    assert.deepEqual(await page.evaluate(() => window.actions), []);
    await page.setContent(deletePage(base.address.name).replace("'update'", "'back'"));
    assert.match((await action('deleteDialog', '2')).error, /指令不符/);
    assert.deepEqual(await page.evaluate(() => window.actions), []);
    await page.setContent(deletePage(base.address.name));
    assert.equal(await action('deleteDialog', '2'), 'ok');
    assert.equal(await action('results', { afterDelete: '2' }), null);
    assert.deepEqual(await page.evaluate(() => window.actions), ['update']);
    await page.setContent(postalSearch(base.address.name, similar + another));
    assert.deepEqual(await action('results', { afterDelete: '2' }), { deleting: '3' });
    assert.deepEqual(await page.evaluate(() => window.actions), [['cdSel', '3'], 'del']);
    await page.setContent(deletePage(base.address.name));
    assert.equal(await action('deleteDialog', '3'), 'ok');
    assert.deepEqual(await page.evaluate(() => window.actions), ['update']);
    await page.setContent(postalSearch(base.address.name, similar));
    assert.equal(await action('results', { afterDelete: '3' }), 'add');
    assert.deepEqual(await page.evaluate(() => window.actions), ['add']);
    // The returned list retains the search, including when the last row disappears.
    const name = 'Test User';
    job = { ...base, address: { ...base.address, name } };
    const remaining = [postalRow(4, name), postalRow(5, name)];
    let afterDelete = '';
    for (const id of ['4', '5']) {
      await page.setContent(postalSearch(name, remaining.join('')));
      assert.deepEqual(await action('results', afterDelete ? { afterDelete } : 'clean'), { deleting: id });
      assert.deepEqual(await page.evaluate(() => window.actions), [['cdSel', id], 'del']);
      await page.setContent(deletePage(name));
      assert.equal(await action('deleteDialog', id), 'ok');
      assert.deepEqual(await page.evaluate(() => window.actions), ['update']);
      remaining.shift();
      afterDelete = id;
    }
    await page.setContent(postalSearch(name));
    assert.equal(await action('results', { afterDelete }), 'add');
    assert.deepEqual(await page.evaluate(() => window.actions), ['add']);
    job = base;
    await page.setContent(postalSearch(base.address.name, similar + postalRow(3, base.address.name, false)));
    assert.equal(await action('results', 'clean'), 'add');
    assert.deepEqual(await page.evaluate(() => window.actions), ['add']);
    job = { ...base, address: { ...base.address, name: 'TestUser1' } };
    await page.setContent(
      postalSearch('TestUser1', postalRow(1, 'TestUser 1') + postalRow(2, 'TestUser1')).replace(
        '<table></table>',
        `<input type="button" value="次へ" onclick="submitCommand('nextPage');">`
      )
    );
    assert.equal(await page.locator('input[value="次へ"]').count(), 2);
    const selection = await action('results', 'choose');
    assert.deepEqual(selection, { selectedId: '2' });
    assert.deepEqual(await page.evaluate(() => window.actions), []);
    assert.equal(await page.evaluate(advancePostageRecipient, selection.selectedId), 'ok');
    assert.equal(await action('typeReady'), null);
    assert.deepEqual(await page.evaluate(() => window.actions), ['2']);
    await page.locator('input[name=sel]').first().check();
    assert.match((await page.evaluate(advancePostageRecipient, selection.selectedId)).error, /状态已变化/);
    await page.locator('input[name=sel]').last().check();
    await page.locator('[onclick="selAddr();"]').evaluate(el => el.remove());
    assert.match((await page.evaluate(advancePostageRecipient, selection.selectedId)).error, /次へ/);
    assert.deepEqual(await page.evaluate(() => window.actions), ['2']);
    job = base;
    await page.setContent(postalSearch(base.address.name, same + postalRow(3, base.address.name)));
    assert.match((await action('results', 'choose')).error, /唯一/);
    assert.deepEqual(await page.evaluate(() => window.actions), []);
    await page.setContent(postalSearch(base.address.name));
    assert.equal(await action('results', 'clean'), 'add');
    assert.match((await action('results', 'choose')).error, /新增后未搜索到/);
    assert.deepEqual(await page.evaluate(() => window.actions), ['add']);
    await page.setContent(postalSearch(base.address.name));
    await page.locator('select').selectOption('ADDR');
    assert.equal(await action('results', 'clean'), null);
    await page.locator('select').selectOption('NAME');
    await page.locator('table.border').last().evaluate(el => el.insertRow().insertCell().innerText = '読込中');
    assert.equal(await action('results', 'clean'), null);
    assert.deepEqual(await page.evaluate(() => window.actions), []);
    for (const method of ['EMS', '航空', '海运']) {
      job = { ...base, method, box: method === 'EMS' ? null : 35 };
      await page.setContent('<button>新しく作成する</button><button>送り状作成</button>');
      assert.equal(await action('menu'), 'fresh');
      await page.setContent(
        'ご依頼主を選択' + table(row('既定', '<input checked type="radio">')) + '<button>次へ</button>'
      );
      assert.equal(await action('sender'), 'ok');
      await page.setContent(recipients(person('刘先生A', '旧') + person('刘先生', '旧') + person('刘先生', '旧2')));
      assert.equal(await action('search'), 'ok');
      assert.deepEqual(await action('results', 'clean'), { deleting: '' });
      assert.deepEqual(await action('results', 'clean'), { deleting: '' });
      assert.equal(await action('results', 'clean'), 'add');
      assert.equal(await page.locator('input[type=radio]').count(), 1);
      await page.setContent(form);
      assert.equal(await action('address'), 'ok');
      assert.deepEqual(await page.locator('input').evaluateAll((els) => els.map((e) => e.value)), [
        '刘先生',
        '',
        '东街',
        '北京',
        '01055555555',
        job.box ? '35' : ''
      ]);
      await page.setContent(postalSearch(base.address.name, same));
      await action('search');
      const selected = await action('results', 'choose');
      assert.equal(await page.evaluate(advancePostageRecipient, selected.selectedId), 'ok');
      await page.setContent(
        '発送種別の選択<button>EMS（書類）</button><button>EMS（物品）</button><button>国際小包</button><button>航空便</button><button>船便</button>'
      );
      await page.evaluate(() => (document.onclick = (e) => (document.title = e.target.innerText)));
      assert.equal(await action('typeReady'), 'ok');
      assert.equal(await action('type'), 'ok');
      assert.equal(await page.title(), method === 'EMS' ? 'EMS（物品）' : '国際小包');
      if (method !== 'EMS') {
        assert.equal(await action('transport'), 'ok');
        assert.equal(await page.title(), method === '航空' ? '航空便' : '船便');
      }
      await page.setContent(table(itemTable) + declaration);
      await page.locator('input[type=checkbox]').evaluate(el => { el.disabled = true; });
      assert.match((await action('item', 0)).error, /危险品确认框/);
      assert.deepEqual(await page.evaluate(() => window.actions), []);
      let added = '';
      for (let n = 0; n < job.items.length; n++) {
        await page.setContent(table(added + itemTable) + declaration);
        if (n === 1) await page.locator('input[type=checkbox]').check();
        assert.equal(await action('item', n), 'ok');
        assert.deepEqual(await page.evaluate(() => window.actions), [['itemAdd2', true]]);
        const i = job.items[n];
        assert.deepEqual(await page.locator('input[placeholder]').evaluateAll((els) => els.map((e) => e.value)), [
          i.name,
          String(i.price),
          String(i.qty)
        ]);
        added += saved(i);
        await page.setContent(table(added + itemTable) + warning + declaration);
        assert.equal(await action('itemSaved', n), null);
        assert.equal(await action('itemSaved', n), 'ok');
      }
      assert.equal(await action('declaration'), 'ok');
      assert.deepEqual(await page.evaluate(() => window.actions), [['inforegist', true]]);
      assert.equal(await page.locator('#kind').inputValue(), '商品');
      assert(await page.locator('input[type=checkbox]').isChecked());
      await page.setContent(table(saved(job.items[0]) + itemTable) + declaration +
        '<span class="errorMessage">より具体的な品名や詳細を入力・追記してください。</span>');
      assert.match((await action('itemSaved', 1)).error, /第2件.*具体的英文品名/);
      assert.deepEqual(await page.evaluate(() => window.actions), []);
      const chosenDate = '2031/2/3';
      await page.setContent(dateForm.replace('---</option>', '2031/02/03</option>'));
      assert.match((await action('date', '2031/2/4')).error, /无法选择/);
      assert.equal(await action('date', chosenDate), 'ok');
      assert.equal(await page.locator('select').inputValue(), '2031/02/03');
      await page.setContent(summary(method).replace(tomorrow, '2031/02/03'));
      assert.equal(await action('verify', chosenDate), 'ok');
      assert.match((await action('register', '2031/2/4')).error, /日期不符/);
      await page.setContent(dateForm);
      if (method !== 'EMS') assert.equal(await action('returnRoute'), null);
      assert.equal(await action('date', tomorrow), 'ok');
      if (method !== 'EMS') assert.equal(await action('returnRoute'), 'ok');
      assert.equal(await action('dispatch'), 'ok');
      assert(await page.locator('#paid').isChecked());
      assert.equal(await page.locator('input[type=radio]:checked').count(), method === 'EMS' ? 1 : 3);
      await page.setContent(summary(method).replace('900 JPY', '800 JPY'));
      assert.match((await action('verify', tomorrow)).error, /明细/);
      await page.setContent(summary(method).replace('贈物', '商品').replace('>無償<', '>有償<'));
      assert.equal(await action('verify', tomorrow), 'ok');
      assert.equal(await action('register', tomorrow), 'ok');
      await page.setContent('送り状の登録が完了しました。');
      assert.equal(await action('registered'), 'ok');
      await page.setContent(table(row('お問い合わせ番号', 'EN000000001JP')) + '<button>印刷終了</button>');
      assert.equal(await action('number'), 'EN000000001JP');
      await page.setContent('<iframe src="/test-sheet.pdf"></iframe>');
      await page.evaluate(() => {
        const fetchOriginal = window.fetch;
        window.fetch = (url, options) => {
          window.fetch = fetchOriginal;
          window.pdfCache = options.cache;
          return fetchOriginal(url, options);
        };
      });
      assert.deepEqual(Buffer.from(await action('pdf'),'base64'),bytes);
      assert.equal(await page.evaluate(() => window.pdfCache), 'no-store');
    }
    console.log(
      'Japan Post offline DOM scenarios passed: Chinese to Japanese switch, login link click and form POST without debugger, slow menu, onlineS, sender, selAddr, EMS coverage notice, delayed logistics page, EMS, air, sea, empty searches, successive address deletions, checkbox before submission, item errors, popup and invalid price.'
    );
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
