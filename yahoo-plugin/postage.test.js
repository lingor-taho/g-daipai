// Local fixtures only. All browser requests, including Japan Post URLs, are intercepted.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { postagePage, postageTomorrow } = require('./postage');
const url = 'https://www.int-mypage.post.japanpost.jp/mypage/M010000.do';
const tomorrow = postageTomorrow();
const base = {
  shipmentId: 14,
  claimToken: 'test',
  address: { name: '刘先生', line1: '', line2: '东街', line3: '北京', country: '中国', phone: '01055555555' },
  items: [
    { name: 'shirt', price: 900, qty: 2 },
    { name: 'bag', price: 250, qty: 1 }
  ],
  category: '贈物',
  paid: false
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
const form =
  table(
    ['お名前', '住所1', '住所2', '住所3', 'ご連絡先電話番号', 'ご連絡先FAX番号']
      .map((k) => row(k, '<input>'))
      .join('') + row('国名・地域', '<select><option></option><option value="CN">中国 (CHINA)</option></select>')
  ) + '<button>次へ</button>';
const itemTable =
  '<tr><td><input placeholder="内容品名"><input placeholder="単価"><select><option>JPY/円</option></select>' +
  '<input placeholder="個数"><button>確定</button></td></tr>';
const saved = (i) => '<tr><td>' + i.name + '</td><td><button>編集</button><button>削除</button></td></tr>';
const warning =
  '<div>内容品帳に登録可能な件数を超えました。<button onclick="this.parentNode.remove()">OK</button></div>';
const declaration =
  table(row('内容品種別', '<select><option>贈物</option></select>')) +
  '<label><input type="checkbox">危険物ではない</label><button>次へ</button>';
const dateForm =
  table(
    row('発送予定日', '<select><option>---</option><option>' + tomorrow + '</option></select>') +
      row(
        '取扱方法',
        '<label><input type="radio" onclick="document.querySelector(\'#route\').disabled=false">返送</label>'
      ) +
      row('輸送種別', '<label><input type="radio" id="route" disabled>最も経済的な線路</label>') +
      row('有償／無償', radio('無償'))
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
async function workerScenario(revoke) {
  const calls = [];
  let clock = Date.now();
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
      if (ms < 20000) { clock += ms; queueMicrotask(fn); }
      return 1;
    },
    clearTimeout() {},
    chrome: {
      storage: { session: { get: async () => ({}), remove: async () => {}, set: async () => {} } },
      tabs: { create: async () => ({ id: 1 }), get: async () => ({ status: 'complete', url }) },
      scripting: {
        executeScript: async ({ args: [action, data, param] }) => {
          assert(!data.claimToken);
          calls.push(action);
          if (action === 'menu')
            return [{ result: ['login', 'fresh', 'ready', 'busy', 'login', 'ready'][menus++] }];
          if (action === 'results') return [{ result: param === 'choose' ? 'chosen' : 'add' }];
          if (action === 'number') return [{ result: 'EN000000001JP' }];
          if (action === 'pdf') return [{ result: Buffer.from('%PDF-test').toString('base64') }];
          return [{ result: 'ok' }];
        }
      }
    }
  };
  vm.runInNewContext(require('fs').readFileSync(require.resolve('./postage'), 'utf8'), context);
  await context.executePostage({ ...base, method: '航空' }, async (path, init) => {
    if (path.includes('/pdf?')) {
      assert.equal(init.headers['X-Yahoo-Claim'], 'test');
      assert.equal(Buffer.from(init.body).toString(), '%PDF-test');
      if (++attempts === 1) throw Error('connection reset');
      calls.push('saved');
      return {};
    }
    const { action } = JSON.parse(init.body);
    calls.push('server:' + action);
    if (revoke && action === 'submit') throw Error('revoked');
    return {};
  }, async () => {
    calls.push('yahoo');
    clock += 45000;
  });
  assert(calls.indexOf('yahoo') > 0 && calls.indexOf('yahoo') < calls.indexOf('server:submit'));
  assert.equal(calls.filter((c) => c === 'register').length, revoke ? 0 : 1);
  if (!revoke) {
    assert.equal(attempts, 2);
    assert.equal(menus, 6);
    assert(calls.indexOf('server:submit') < calls.indexOf('register'));
    assert(calls.indexOf('server:tracking') < calls.indexOf('saved'));
    assert(calls.indexOf('saved') < calls.lastIndexOf('click'));
  } else assert(!calls.includes('saved'));
}
async function run() {
  await workerScenario(false);
  await workerScenario(true);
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
    let job;
    async function action(name, p) {
      const result = await page.evaluate(
        `(${postagePage.toString()})(${JSON.stringify(name)},${JSON.stringify(job)},${JSON.stringify(p)})`
      );
      return result;
    }
    for (const method of ['EMS', '航空', '海运']) {
      job = { ...base, method, box: method === 'EMS' ? null : 35 };
      await page.setContent('<input type="password"><button>ログイン</button>');
      assert.equal(await action('menu'), 'login');
      await page.setContent('<button>新しく作成する</button><button>送り状作成</button>');
      assert.equal(await action('menu'), 'fresh');
      await page.setContent(
        'ご依頼主を選択' + table(row('既定', '<input checked type="radio">')) + '<button>次へ</button>'
      );
      assert.equal(await action('sender'), 'ok');
      await page.setContent(recipients(person('刘先生A', '旧') + person('刘先生', '旧') + person('刘先生', '旧2')));
      assert.equal(await action('search'), 'ok');
      assert.equal(await action('results', 'clean'), 'deleted');
      assert.equal(await action('results', 'clean'), 'deleted');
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
      await page.setContent(recipients(person('刘先生', '东街')));
      await action('search');
      assert.equal(await action('results', 'choose'), 'chosen');
      await page.setContent(
        '発送種別の選択<button>EMS（書類）</button><button>EMS（物品）</button><button>国際小包</button><button>航空便</button><button>船便</button>'
      );
      await page.evaluate(() => (document.onclick = (e) => (document.title = e.target.innerText)));
      assert.equal(await action('type'), 'ok');
      assert.equal(await page.title(), method === 'EMS' ? 'EMS（物品）' : '国際小包');
      if (method !== 'EMS') {
        assert.equal(await action('transport'), 'ok');
        assert.equal(await page.title(), method === '航空' ? '航空便' : '船便');
      }
      let added = '';
      for (let n = 0; n < job.items.length; n++) {
        await page.setContent(table(added + itemTable));
        assert.equal(await action('item', n), 'ok');
        const i = job.items[n];
        assert.deepEqual(await page.locator('input').evaluateAll((els) => els.map((e) => e.value)), [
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
      await page.setContent(dateForm);
      if (method !== 'EMS') assert.equal(await action('returnRoute'), null);
      assert.equal(await action('date', tomorrow), 'ok');
      if (method !== 'EMS') assert.equal(await action('returnRoute'), 'ok');
      assert.equal(await action('dispatch'), 'ok');
      await page.setContent(summary(method).replace('900 JPY', '800 JPY'));
      assert.match((await action('verify', tomorrow)).error, /明细/);
      await page.setContent(summary(method));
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
      'Japan Post offline DOM scenarios passed: EMS, air, sea, duplicate addresses, popup and invalid price.'
    );
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
