const assert = require('node:assert/strict');
if (!process.env.DATABASE_URL?.includes('gdaipai-regression-')) throw new Error('Use scripts/run-isolated-regression.cjs');
process.env.JWT_SECRET = 'isolated-packing-tests';
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../models');
const accounts = require('../services/yahooAccounts');
const sheets = require('../services/googleSheets');
const { raw } = db;

const ids = ['j1256796246', 'x123456789', 'z123456789', 'r123456789', 'a123456789', 'b123456789',
  'c123456789', 'd123456789', 'e123456789', 'f123456789', 'g123456789', 'h123456789'];
const remarks = ['035', '37', '35', '35/37', ' 45 ', '0', '35箱', '3.5', '', '40', '35', '42'];
const yellow = { red: 1, green: 1 };
let reads = 0;
async function request(path) {
  reads++;
  assert.match(path, /C%3AC.*K%3AK/);
  const rows = [...ids, ids[9], ids[0]];
  return { sheets: [{ data: [
    { startColumn: 10, startRow: 32, rowData: [ {}, ...[...remarks, '41', '35'].map(formattedValue =>
      ({ values: [{ formattedValue, userEnteredFormat: { backgroundColor: yellow } }] })) ] },
    { startColumn: 2, startRow: 33, rowData: rows.map((id, i) => ({ values: [{
      formattedValue: id.startsWith('z') ? 'https://paypayfleamarket.yahoo.co.jp/item/' + id :
        'https://auctions.yahoo.co.jp/jp/auction/' + id,
      userEnteredFormat: { backgroundColor: [0, 10, 11].includes(i) ? yellow : {} }
    }] })) }
  ] }] };
}
const find = sheets.findRowsByProductIdsWithAnyColor;
const read = sheets.readPackingNumbers;
sheets.applyGoogleSheetsConfigFromDb = async () => {};
sheets.isGoogleSheetsConfigured = () => true;
sheets.findRowsByProductIdsWithAnyColor = (ids, color, options) => find(ids, color, { ...options, request });
sheets.readPackingNumbers = () => read({ request });
const app = express();
app.use(express.json());
app.use('/api/plugin', require('./plugin'));
app.use('/api/admin', require('./admin'));
app.use('/api/task', require('./task'));
app.use('/api/auth', require('./auth'));

async function checkBrowser(app, base, token) {
  const { chromium } = require('playwright');
  const path = require('node:path');
  app.use(express.static('src/admin/dist'));
  app.use(express.static('src/client/dist'));
  app.get('/won', (req, res) => res.sendFile(path.resolve('src/client/dist/index.html')));
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  async function pageFor(id, width) {
    const page = await browser.newPage({ viewport: { width, height: 940 } });
    page.setDefaultTimeout(9000);
    await page.addInitScript(({ id, auth }) => {
      localStorage.setItem('token', auth);
      localStorage.setItem('role', id === 9 ? 'admin' : 'user');
      localStorage.setItem('username', id === 9 ? 'admin' : 'buyer1');
      localStorage.setItem('userLevel', '1');
      if (id !== 9) localStorage.setItem('actingUserId', String(id));
    }, { id, auth: token(id) });
    await page.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
    return page;
  }
  try {
    const client = await pageFor(1, 390);
    await client.goto(base + '/won');
    const filter = client.getByLabel('箱号', { exact: true });
    await filter.selectOption('37');
    await client.locator('.adm-list-item').filter({ hasText: ids[0] }).getByText('37号箱').waitFor();
    await client.waitForFunction(() => document.querySelectorAll('.adm-list-item').length === 2);
    assert.ok(await client.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await client.close();
    const admin = await pageFor(9, 1600);
    await admin.goto(base + '/#/message-read');
    const row = admin.locator('tr[data-row-key="1"]');
    const cell = row.locator('td[title="双击修改箱号"]');
    await cell.getByText('37').waitFor();
    await row.locator('input[type=checkbox]').check();
    const edit = async (target, label) => {
      await target.dblclick();
      const dialog = admin.getByRole('dialog');
      await dialog.locator('.ant-select-selector').click();
      await admin.locator('.ant-select-item-option-content').getByText(label, { exact: true }).click();
      await dialog.getByRole('button', { name: /确\s*定/ }).click();
      await dialog.waitFor({ state: 'hidden' });
    };
    await edit(cell, '42号箱');
    await cell.getByText('42').waitFor();
    const download = admin.waitForEvent('download');
    await admin.getByRole('button', { name: '导出CSV' }).click();
    const csv = require('node:fs').readFileSync(await (await download).path(), 'utf8');
    assert.ok(csv.includes(',42,63.46,'), csv);
    const blank = admin.locator('tr[data-row-key="4"] td[title="双击修改箱号"]');
    await edit(blank, '＋ 新增45号箱');
    await blank.getByText('45').waitFor();
    await edit(blank, '取消装箱');
    assert.equal(await blank.innerText(), '');
    await admin.getByPlaceholder('用户名').fill('buyer1');
    await admin.locator('.ant-form-item').filter({ hasText: '箱号' }).locator('.ant-select-selector').click();
    await admin.locator('.ant-select-dropdown:visible .ant-select-item-option-content').filter({ hasText: '42号箱' }).click();
    await admin.getByRole('button', { name: /搜\s*索/ }).click();
    await admin.waitForFunction(() => document.querySelectorAll('tr[data-row-key]').length === 2);
    await admin.goto(base + '/#/data-batch?tab=packingBackfill');
    await admin.getByRole('button', { name: '开始补录' }).click();
    await admin.getByText(/以下商品对应多个箱号/).waitFor();
    console.log('Packing mobile and admin browser interactions passed');
  } finally {
    await browser.close();
  }
}

async function run() {
  raw.exec(`INSERT INTO users(id,username,password_hash,role,user_level) VALUES
    (1,'buyer1','x','user',1),(2,'buyer2','x','user',1),(3,'buyer3','x','user',1),(9,'admin','x','admin',3)`);
  const account = accounts.list(db, Date.now(), true)[0];
  const userId = i => i === 2 ? 2 : i === 8 ? 3 : 1;
  ids.forEach((id, i) => {
    raw.prepare('INSERT INTO products(product_id,product_title,product_type) VALUES(?,?,?)')
      .run(id, 'Title ' + i, i === 2 ? 'fleamarket' : 'normal');
    raw.prepare("INSERT INTO tasks(id,user_id,account_id,product_id,max_price,status) VALUES(?,?,?,?,1000,'success')")
      .run(i + 1, userId(i), account.id, id);
    raw.prepare(`INSERT INTO orders(id,account_id,product_id,task_id,order_status,bundle_group_id,total_amount_cny,settled_at,tracking_number,won_at)
      VALUES(?,?,?,?,?,?,63.46,?,?,CURRENT_TIMESTAMP)`).run(i + 1, account.id, id, i + 1,
        [0,4,10,11].includes(i) ? 'pending_receipt' : i === 1 ? 'bundle_completed' : 'completed',
        i < 2 ? 'group' : null, i === 0 ? '2026-12-24' : null, 'tracking' + i);
  });
  const token = id => jwt.sign({ id, role: id === 9 ? 'admin' : 'user', user_level: 1 }, process.env.JWT_SECRET);
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  async function call(path, id = 9, body, expected = 200) {
    const headers = id ? { Authorization: 'Bearer ' + token(id) } : {
      'X-Yahoo-Account': String(account.id), 'X-Yahoo-Token': account.binding_token, 'X-Yahoo-Instance': 'packing-test-instance'
    };
    const res = await fetch(base + '/api/' + path, {
      headers: { ...headers, 'Content-Type': 'application/json' },
      method: body ? path.endsWith('/box') ? 'PUT' : 'POST' : 'GET', body: JSON.stringify(body)
    });
    const data = await res.json();
    assert.equal(res.status, expected, JSON.stringify(data));
    return data;
  }
  const box = i => raw.prepare('SELECT box_number FROM user_packing_boxes WHERE product_id = ?').pluck().get(ids[i]);
  const set = (i, boxNumber, expected, owner = userId(i)) => call('admin/orders/' + (i + 1) + '/box', 9,
    { userId: owner, productId: ids[i], boxNumber }, expected);
  const backfill = () => call('admin/packing/backfill', 9, {});
  try {
    const { jobs } = await call('plugin/confirm-receipt/jobs', 0);
    assert.equal(reads, 1);
    assert.deepEqual(jobs.map(j => j.orderId), [1, 11, 12]);
    assert.equal(box(0), undefined);
    const finish = (j, payload) => call('plugin/confirm-receipt/status', 0,
      { orderId: j.orderId, productId: j.productId, bundleGroupId: j.bundleGroupId, claim_token: j.claimToken, ...payload });
    assert.equal((await finish(jobs[0], { status: 'success' })).updated, 2);
    assert.equal(box(0), 35);
    assert.equal(box(1), 37);
    await finish(jobs[1], { status: 'cancelled' });
    assert.equal(box(10), undefined);
    await finish(jobs[2], { status: 'already_completed' });
    assert.equal(box(11), 42);
    assert.equal(raw.prepare('SELECT COUNT(*) FROM receipt_box_candidates').pluck().get(), 0);
    await call('admin/packing/backfill', 1, {}, 403);
    const result = await backfill();
    assert.equal(result.added, 1);
    assert.deepEqual(result.conflicts, [ids[9]]);
    assert.equal(box(2), 35);
    assert.equal((await backfill()).added, 0);
    assert.equal(box(4), undefined);
    assert.deepEqual((await call('task/won', 3)).boxNumbers, []);
    assert.deepEqual((await call('task/won', 1)).boxNumbers, [35, 37, 42]);
    const won = await call('task/won?boxNumber=35&search=j125', 1);
    assert.equal(won.total, 1);
    assert.equal(won.data[0].box_number, 35);
    assert.equal((await call('task/won?boxNumber=37', 2)).total, 0);
    const page = await call('admin/messages?boxNumber=35&pageSize=1');
    assert.equal(page.total, 2);
    assert.equal(page.items[0].payable_cny, null);
    const single = await call('admin/messages?boxNumber=35&username=buyer1&trackingNumber=king0');
    assert.equal(single.total, 1);
    assert.equal(single.items[0].payable_cny, 63.46);
    assert.deepEqual((await call('admin/packing/boxes?username=buyer2')).numbers, [35]);
    await set(2, 37, 400);
    await set(2, 'new', 409, 1);
    assert.equal((await set(8, 'new')).boxNumber, 1);
    assert.equal((await set(2, 'new')).boxNumber, 36);
    await set(2, null);
    await backfill();
    assert.equal(box(2), null);
    assert.equal((await set(2, 'new')).boxNumber, 37);
    await set(2, 35);
    await set(0, 37);
    await backfill();
    assert.equal(box(0), 37);
    const created = await Promise.all([set(5, 'new'), set(6, 'new')]);
    assert.deepEqual(created.map(r => r.boxNumber).sort(), [43, 44]);
    if (process.env.PACKING_BROWSER) await checkBrowser(app, base, token);
    // A packing write failure must not roll back successful receipt or retain the claim.
    raw.exec(`UPDATE orders SET order_status = 'pending_receipt' WHERE id = 12;
      DELETE FROM user_packing_boxes WHERE product_id = 'h123456789';
      CREATE TRIGGER fail_optional_packing BEFORE INSERT ON user_packing_boxes
        BEGIN SELECT RAISE(ABORT, 'simulated packing failure'); END;`);
    const retry = (await call('plugin/confirm-receipt/jobs', 0)).jobs.find(job => job.orderId === 12);
    assert.equal((await finish(retry, { status: 'success' })).updated, 1);
    assert.equal(raw.prepare('SELECT order_status FROM orders WHERE id = 12').pluck().get(), 'completed');
    assert.equal(box(11), undefined);
    assert.equal(raw.prepare('SELECT COUNT(*) FROM receipt_box_candidates').pluck().get(), 0);
    raw.exec('DROP TRIGGER fail_optional_packing');
    assert.equal((await backfill()).added, 1);
    assert.equal(box(11), 42);
    await require('./admin').reassignOrderOwner(db, { orderId: 12, userId: 3 });
    assert.equal(box(11), undefined);
    raw.prepare('DELETE FROM orders WHERE id = 9').run();
    assert.equal(box(8), undefined);
    assert.deepEqual(raw.pragma('foreign_key_check'), []);
    console.log('Packing HTTP, receipt claims, history, filters and user isolation passed');
  } finally {
    server.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
