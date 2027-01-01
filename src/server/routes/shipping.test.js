const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
if (!process.env.DATABASE_URL?.includes('gdaipai-regression-'))
  throw Error('Use scripts/run-isolated-regression.cjs');
process.env.JWT_SECRET = 'isolated-shipping';
const { PDFDocument } = require('pdf-lib');
const express = require('express');
const jwt = require('jsonwebtoken');
const app = express();
app.use(express.json());
const db = require('../models');
const raw = db.raw;
for (const name of ['auth', 'admin', 'task', 'plugin']) app.use('/api/' + name, require('./' + name));
const jobs = require('../services/shippingJobs');
const { dispatchDates } = require('../services/shipping');
const files = require('../services/shippingFiles');
const packing = require('../services/packing');
const accounts = require('../services/yahooAccounts');
const primary = accounts.list(db, Date.now(), true)[0];
const instance = 'test-shipping-instance';
const roles = ['', 'user', 'user', 'user', 'admin', 'warehouse', 'printer'];
function token(id) {
  return jwt.sign({ id, role: roles[id] }, process.env.JWT_SECRET);
}
let base;
async function call(who, url, body, expected = 200, method, extra = {}) {
  const binary = Buffer.isBuffer(body);
  const headers = who
    ? { Authorization: 'Bearer ' + token(who) }
    : {
        'X-Yahoo-Account': String(primary.id),
        'X-Yahoo-Token': primary.binding_token,
        'X-Yahoo-Instance': instance
      };
  const res = await fetch(base + '/api/' + url, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { ...headers, 'Content-Type': binary ? 'application/pdf' : 'application/json', ...extra },
    body: binary ? body : body ? JSON.stringify(body) : undefined
  });
  if (res.headers.get('content-type')?.includes('application/pdf')) {
    assert.equal(res.status, expected);
    return Buffer.from(await res.arrayBuffer());
  }
  const info = await res.json();
  if (Array.isArray(expected)) assert(expected.includes(res.status), url + ': ' + res.status);
  else assert.equal(res.status, expected, url + ': ' + JSON.stringify(info).slice(0, 240));
  return info;
}
async function checkBatchPrint(page) {
  const originals = [];
  async function createLabel(user, widths) {
    const [address] = (await call(user, 'task/shipping/options')).addresses;
    const { id } = await call(user, 'task/shipping/orders', {
      address, addressId: address.id, method: 'EMS', requestKey: 'batch-print-test-' + widths.length,
      items: [{ name: 'book', price: 120, qty: 1 }]
    });
    if (widths.length) {
      const doc = await PDFDocument.create();
      for (const width of widths) doc.addPage([width, 842]).drawText('Label ' + id);
      const bytes = Buffer.from(await doc.save());
      raw.prepare("UPDATE shipping_jobs SET stage='review' WHERE shipment_id=?").run(id);
      await call(6, 'admin/shipping/' + id + '/recover?tracking=EN00000000' + widths.length + 'JP', bytes);
      if (widths.length === 2) await call(6, 'admin/shipping/advance', { ids: [id], status: 2 });
      const file = raw.prepare('SELECT pdf FROM shipments WHERE id=?').pluck().get(id);
      originals.push({ file: files.location(raw, file), bytes });
    }
    return id;
  }
  const first = await createLabel(1, [510]);
  const second = await createLabel(2, [600, 610]);
  const missing = await createLabel(1, []);
  const snapshot = () => raw.prepare('SELECT id,status,pdf,updated_at FROM shipments ORDER BY id').all();
  const before = snapshot();
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  const select = id => page.getByLabel('选择 #' + id, { exact: true });
  const print = page.getByTitle('按列表顺序打印选中的发货单 PDF');
  await select(first).waitFor();
  assert.equal(await print.evaluate(el => el.previousElementSibling.textContent), '刷新');
  assert(await print.isDisabled());
  await select(first).check();
  await select(second).check();
  await select(missing).check();
  assert(await print.isDisabled());
  await page.getByText(/请取消勾选缺少 PDF/).waitFor();
  await select(missing).uncheck();
  // Intercept the call at the PDF frame. No real printer or external viewer is used.
  await page.evaluate(() => {
    window.printCalls = [];
    document.addEventListener('load', e => {
      if (e.target.title === '发货单打印预览') {
        e.target.contentWindow.print = () => window.printCalls.push(e.target.src);
      }
    }, true);
  });
  const requests = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (path.startsWith('/api/admin/shipping/')) requests.push(req.method() + ' ' + path);
  });
  if (process.env.SHIPPING_PREVIEW) await page.screenshot({ path: '.test-artifacts/shipping-batch.png' });
  await print.click();
  const preview = page.getByRole('dialog', { name: /2 单，共 3 页/ });
  await preview.waitFor();
  await page.waitForFunction(() => window.printCalls.length === 1);
  const src = await preview.locator('iframe').getAttribute('src');
  assert.deepEqual(await page.evaluate(() => window.printCalls), [src]);
  const bytes = await page.evaluate(async url => Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer())), src);
  const merged = await PDFDocument.load(Buffer.from(bytes));
  assert.deepEqual(merged.getPages().map(p => p.getWidth()), [600, 610, 510]);
  assert.deepEqual(requests.filter(s => s.endsWith('/pdf')), [second, first].map(id => 'GET /api/admin/shipping/orders/' + id + '/pdf'));
  await preview.getByRole('button', { name: /^关\s*闭$/ }).click();
  await preview.waitFor({ state: 'detached' });
  assert(await page.evaluate(url => fetch(url).then(() => false, () => true), src), 'Temporary URL released');
  assert(await select(first).isChecked() && await select(second).isChecked());
  await page.route('**/orders/' + first + '/pdf', route => route.fulfill({ status: 404, json: { error: '文件已清理' } }));
  await print.click();
  await page.getByText(/EN000000001JP.*整批未打印.*文件已清理/).waitFor();
  await select(first).uncheck();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'pdfViewerEnabled', { value: false, configurable: true });
  });
  await print.click();
  const manual = page.getByRole('dialog', { name: /1 单，共 2 页/ });
  await manual.getByText(/浏览器无法直接打印/).waitFor();
  assert.equal(await manual.locator('iframe').count(), 0);
  const download = manual.getByRole('link', { name: '下载合并 PDF' });
  assert.equal(await download.getAttribute('download'), '发货单-1单.pdf');
  assert.match(await download.getAttribute('href'), /^blob:/);
  await manual.getByRole('button', { name: /^关\s*闭$/ }).click();
  assert.deepEqual(await page.evaluate(() => window.printCalls), [src]);
  assert(requests.every(s => s.startsWith('GET ')));
  assert.deepEqual(snapshot(), before);
  for (const { file, bytes } of originals) assert.deepEqual(fs.readFileSync(file), bytes);
}

async function browserCheck() {
  const browser = await require('playwright').chromium.launch({ channel: 'chrome', headless: true });
  app.use(express.static('src/admin/dist'));
  app.use(express.static('src/client/dist'));
  app.get(['/won', '/shipping'], (req, res) => res.sendFile(path.resolve('src/client/dist/index.html')));
  const errors = [];
  async function pageFor(who, width, route) {
    const p = await browser.newPage({ viewport: { width, height: 860 } });
    p.setDefaultTimeout(7000);
    await p.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
    await p.addInitScript((o) => Object.assign(localStorage, o), {
      role: roles[who],
      username: 'buyer' + who,
      token: token(who),
      actingUserId: String(who)
    });
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('dialog', (d) => d.accept());
    await p.goto(base + route);
    return p;
  }
  async function checkAddressRows(page) {
    const fields = page.locator('.shipping-ui form.ship-panel .ship-grid > label');
    await fields.first().waitFor();
    const bounds = await fields.evaluateAll(labels => labels.map(label => label.getBoundingClientRect().toJSON()));
    assert.equal(bounds.length, 7);
    assert(bounds.every((row, i) => !i || row.top >= bounds[i - 1].bottom), 'One address field per row');
  }
  async function fillRemark(page, value) {
    const input = page.getByLabel('备注', { exact: true });
    await input.fill(value);
    const heading = page.getByRole('heading', { name: '申报物品' });
    const box = await input.boundingBox();
    assert(box.y + box.height <= (await heading.boundingBox()).y);
  }
  async function checkRemark(page, value, mobile) {
    const note = page.locator('.shipping-ui td.ship-remark').filter({ hasText: value });
    await note.waitFor();
    const cell = await note.boundingBox();
    const goods = await note.locator('+ td.goods').boundingBox();
    if (mobile) {
      assert(cell.y + cell.height <= goods.y && cell.width === goods.width);
    } else {
      assert(cell.x + cell.width <= goods.x && cell.y === goods.y);
      const headers = await page.locator('.shipping-ui th').allTextContents();
      assert.deepEqual(headers.slice(headers.indexOf('箱号'), headers.indexOf('商品信息') + 1), ['箱号', '备注', '商品信息']);
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  async function checkTrackingLink(page, tracking) {
    const url = `https://www.post.japanpost.jp/receive/tracking/result.php?reqCodeNo1=${tracking}&searchKind=S002&locale=ja`;
    const link = page.getByRole('link', { name: tracking, exact: true });
    await link.waitFor();
    assert.equal(await link.getAttribute('href'), url);
    await page.context().route(url, (route) => route.fulfill({ contentType: 'text/html', body: 'Tracking fixture' }));
    const source = page.url();
    const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()]);
    await popup.waitForURL(url);
    assert.equal(page.url(), source);
    await popup.close();
  }
  async function chooseUser(page, id) {
    const picker = page.getByRole('button', { name: '所属用户' });
    await picker.click();
    const search = page.getByPlaceholder('搜索用户');
    await search.waitFor();
    assert.equal(await search.inputValue(), '');
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'buyer3', exact: true }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: /^buyer[47]$/ }).count(), 0);
    await search.fill('buyer7');
    await dialog.getByText('未找到用户', { exact: true }).waitFor();
    await search.fill(' YER' + id + ' ');
    const result = page.getByRole('dialog').getByRole('button', { name: /^buyer\d+$/ });
    await result.first().waitFor();
    assert.equal(await result.count(), 1);
    assert.equal(await result.innerText(), 'buyer' + id);
    if (process.env.SHIPPING_PREVIEW && page.viewportSize().width < 500)
      await page.screenshot({ path: '.test-artifacts/shipping-picker.png', animations: 'disabled' });
    await result.click();
    await search.waitFor({ state: 'hidden' });
    assert.equal(await picker.innerText(), 'buyer' + id);
  }
  try {
    const p = await pageFor(1, 360, '/won');
    await p.locator('button[title=buyer1]').click();
    await p.getByText('＋ 创建发货单').click();
    const userRemark = '易碎，请加固包装';
    await fillRemark(p, userRemark);
    await p.getByLabel('物品名称').fill('shirt');
    assert.equal(await p.getByLabel(/发货日期/).count(), 0);
    await p.getByLabel('单价').fill('600');
    await p.getByLabel('数量', { exact: true }).fill('2');
    await p.getByText('确认', { exact: true }).click();
    await p.getByText('共 2 件　合计 1,200 円').waitFor();
    if (process.env.SHIPPING_PREVIEW)
      await p.screenshot({ path: '.test-artifacts/shipping-client.png', fullPage: true });
    assert.equal(await p.locator('.shipping-ui input[type=checkbox]').count(), 0);
    assert.equal(await p.getByText(/内容品种别|交易性质|确认不含危险品/).count(), 0);
    await p.getByText('确认创建').click();
    await p.getByText('shirt · 600 円 × 2').waitFor();
    await checkRemark(p, userRemark, true);
    await p.setViewportSize({ width: 1320, height: 860 });
    await checkRemark(p, userRemark, false);
    await p.setViewportSize({ width: 360, height: 860 });
    assert.equal(await p.locator('.shipping-ui table a').count(), 0);
    assert.equal(await p.getByTitle('按列表顺序打印选中的发货单 PDF').count(), 0);
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.getByText('地址管理', { exact: true }).click();
    await p.getByText('＋ 新增地址').click();
    await checkAddressRows(p);
    await p.getByLabel('姓名').fill('Other');
    await p.getByLabel('地址 2').fill('Test');
    await p.getByLabel('地址 3').fill('Test');
    await p.getByLabel('电话').fill('0123');
    await p.getByText('保存地址').click();
    await p.getByText(/Other.*0123/).waitFor();
    const admin = await pageFor(6, 1320, '/#/tasks');
    await admin.getByText('shirt · 600 円 × 2').waitFor();
    await checkRemark(admin, userRemark, false);
    if (process.env.SHIPPING_PREVIEW) await admin.screenshot({ path: '.test-artifacts/shipping-staff.png' });
    assert.equal(await admin.getByText('查询订单').count(), 0);
    await admin.setViewportSize({ width: 390, height: 844 });
    await admin.getByText('地址管理', { exact: true }).click();
    await chooseUser(admin, 1);
    await admin.getByText('编辑', { exact: true }).first().click();
    await checkAddressRows(admin);
    await admin.getByText('返回列表', { exact: true }).click();
    await admin.getByText('＋ 创建发货单').click();
    await chooseUser(admin, 1);
    await admin.setViewportSize({ width: 1320, height: 860 });
    const date = admin.getByLabel(/发货日期/);
    await date.waitFor();
    const dates = dispatchDates();
    assert.deepEqual(await date.locator('option').evaluateAll(opts => opts.map(o => o.value)), dates);
    assert.equal(await date.inputValue(), dates[1]);
    await date.selectOption(dates[0]);
    await fillRemark(admin, '不应带到下一位用户');
    await admin.getByText('shirt · 600 円 × 2').click();
    assert.equal(await admin.getByLabel('物品名称').inputValue(), 'shirt');
    await chooseUser(admin, 2);
    assert.equal(await admin.getByLabel('物品名称').inputValue(), '');
    assert.equal(await admin.getByLabel('备注', { exact: true }).inputValue(), '');
    const staffRemark = '仓库留存 ' + 'A'.repeat(65);
    await fillRemark(admin, staffRemark);
    assert.equal(await date.inputValue(), dates[1]);
    await date.selectOption(dates[6]);
    await admin.getByLabel('物品名称').fill('test');
    await admin.getByLabel('单价').fill('100');
    await admin.getByLabel('数量', {exact: true}).fill('1');
    await admin.getByText('确认', {exact: true}).click();
    assert.equal(await admin.locator('.shipping-ui input[type=checkbox]').count(), 0);
    assert.equal(await admin.getByText(/内容品种别|交易性质|确认不含危险品/).count(), 0);
    await admin.getByText('确认创建').click();
    await admin.getByText('发货日期 ' + dates[6], {exact: true}).waitFor();
    await checkRemark(admin, staffRemark, false);
    assert.equal(raw.prepare('SELECT dispatch_date FROM shipments WHERE user_id=2 ORDER BY id DESC').pluck().get(), dates[6]);
    const selectPage = admin.getByRole('button', { name: '全选当前页', exact: true });
    const cancelSelection = admin.getByRole('button', { name: '取消全选', exact: true });
    const rows = admin.getByRole('checkbox', { name: /^选择 #/ });
    assert.equal(await selectPage.count(), 0);
    await admin.setViewportSize({ width: 390, height: 844 });
    await checkRemark(admin, staffRemark, true);
    if (process.env.SHIPPING_PREVIEW) await admin.screenshot({ path: '.test-artifacts/shipping-remarks.png' });
    assert(await rows.count() > 1);
    assert(await cancelSelection.isDisabled());
    await selectPage.click();
    assert((await rows.evaluateAll(inputs => inputs.map(input => input.checked))).every(Boolean));
    assert(await selectPage.isDisabled());
    await rows.first().uncheck();
    await cancelSelection.click();
    assert((await rows.evaluateAll(inputs => inputs.map(input => input.checked))).every(checked => !checked));
    await admin.setViewportSize({ width: 1320, height: 860 });
    // Simulate an old shipped label whose PDF was removed in an earlier cleanup.
    const oldId = raw.prepare('SELECT id FROM shipments WHERE user_id=1 ORDER BY id DESC').pluck().get();
    const tracking = 'EN562958325JP';
    raw.prepare('UPDATE shipments SET status=3, tracking=? WHERE id=?').run(tracking, oldId);
    await p.getByRole('button', { name: '返回列表' }).click();
    await admin.locator('.shipping-ui').getByRole('button', { name: '刷新', exact: true }).click();
    await checkTrackingLink(p, tracking);
    await checkTrackingLink(admin, tracking);
    const original = await pageFor(4, 1280, '/#/data-cleanup');
    const badge = original.getByRole('status', { name: '未发货单数量' });
    await badge.waitFor();
    assert.equal(await badge.textContent(), '1');
    assert(await badge.evaluate(el => {
      const box = el.getBoundingClientRect();
      const row = el.parentElement.getBoundingClientRect();
      return Math.abs(box.right - row.right) < 1 && box.width === box.height;
    }), 'Single-digit badge is round and right-aligned');
    await original.getByText('发货单 PDF 清理', { exact: true }).click();
    await original.getByText(/只清理所选日期/).waitFor();
    const allInfo = original.getByRole('checkbox', { name: /清除发货单所有信息/ });
    assert.equal(await allInfo.isChecked(), false);
    const cutoff = original.getByPlaceholder('选择截止日期');
    await cutoff.fill('2099-01-01');
    await cutoff.press('Enter');
    await original.getByRole('button', { name: '预览数量' }).click();
    await original.getByText(/预览 · 0 份 PDF/).waitFor();
    await allInfo.check();
    await original.getByText(/包括已清过 PDF 的发货单/).waitFor();
    assert.equal(await original.getByText(/预览 · 0 份 PDF/).count(), 0);
    await original.getByRole('button', { name: '确认清理' }).click();
    const modal = original.getByRole('dialog', { name: /1 份发货单及其 PDF/ });
    await modal.getByText(/已发货箱号仍然冻结/).waitFor();
    assert(raw.prepare('SELECT id FROM shipments WHERE id=?').get(oldId));
    await modal.getByRole('button', { name: '确认清理' }).click();
    await original.getByText(/清理完成 · 1 份发货单及其 PDF/).waitFor();
    assert.equal(await allInfo.isChecked(), false);
    assert(!raw.prepare('SELECT id FROM shipments WHERE id=?').get(oldId));
    assert(raw.prepare('SELECT id FROM shipments WHERE user_id=2 AND status=0').get());
    await original.getByText(/只清理所选日期/).waitFor();
    const warehouse = await pageFor(5, 1280, '/#/message-read');
    await warehouse.getByRole('link', { name: '发货管理' }).click();
    await warehouse.getByText('＋ 创建发货单').waitFor();
    const pendingId = raw.prepare('SELECT id FROM shipments WHERE user_id=2 AND status=0').pluck().get();
    await call(4, 'admin/shipping/orders/' + pendingId, undefined, 200, 'DELETE');
    await badge.waitFor({ state: 'detached' });
    await checkBatchPrint(admin);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

async function run() {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    roles
      .slice(1, 5)
      .forEach((role, i) =>
        raw
          .prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,'x',?)")
          .run(i + 1, 'buyer' + (i + 1), role)
      );
    raw.exec(
      'UPDATE users SET user_level=2 WHERE id=3; UPDATE users SET parent_user_id=3 WHERE id=1; INSERT INTO user_box_numbers(user_id,box_number) VALUES(1,35),(1,36),(2,35);'
    );
    for (const role of ['warehouse', 'printer']) {
      const credentials = { username: role, password: 'test-pwd' };
      await call(4, 'admin/server-accounts', { ...credentials, role });
      assert.equal((await call(4, 'auth/admin-login', credentials)).role, role);
      await call(4, 'auth/login', credentials, 403);
    }
    raw.prepare("INSERT INTO users(id,username,password_hash,role,user_level) VALUES(7,'buyer7','x','user',3)").run();
    const c = 'task/shipping/',
      a = 'admin/shipping/';
    const address = {
      name: 'Buyer',
      label: '工作',
      country: '中国',
      line1: '',
      line2: 'Room 5',
      line3: 'Beijing',
      phone: '00123'
    };
    await call(1, c + 'addresses', address);
    await call(5, a + 'addresses?user=2', address);
    const opts = await call(3, c + 'options?acting_user_id=1');
    assert.equal(opts.addresses[0].preferred, true);
    assert.deepEqual((await call(3, 'task/won?acting_user_id=1')).boxNumbers, [35, 36]);
    await call(3, c + 'options?acting_user_id=2', null, 403);
    await call(5, 'admin/messages');
    await call(6, 'admin/messages', null, 403);
    for (const who of [5, 6]) {
      await call(who, 'admin/server-accounts', null, 403);
      await call(who, a + 'cleanup', { date: '2026-01-01' }, 403);
      await call(who, a + 'cleanup', { date: '2099-01-01', execute: true, allInfo: true }, 403);
      await call(who, c + 'orders', null, 403);
      await call(who, a + 'users');
      await call(who, 'admin/packing/manual-shipment?userId=1', null, 403);
      await call(who, 'admin/packing/manual-shipment', { userId: 1, boxes: [36] }, 403);
    }
    const items = [
      { name: 'shirt-A', price: 2, qty: 1 },
      { name: 'hat', price: 5, qty: 2 }
    ];
    const input = {
      items,
      box: 35,
      requestKey: 'test-creation-01',
      addressId: opts.addresses[0].id,
      address,
      method: 'EMS'
    };
    assert.equal(opts.dispatchDates, undefined);
    assert.deepEqual(dispatchDates(Date.parse('2026-12-31T15:00:00Z')),
      Array.from({length: 7}, (_, i) => '2027-01-0' + (i + 1)));
    const {dispatchDates: dates} = await call(4, a + 'options?user=1');
    assert.deepEqual(dates, dispatchDates());
    await call(1, c + 'orders', {...input, dispatchDate: dates[2]}, 403);
    for (const dispatchDate of [dispatchDates(Date.now() - 86400000)[0], dispatchDates(Date.now() + 86400000)[6], 'bad-date']) {
      await call(4, a + 'orders?user=1', {...input, dispatchDate}, 400);
    }
    const unshipped = async () => (await call(4, 'admin/idle-flags')).unshippedCount;
    assert.equal(await unshipped(), 0);
    const remark = '货架 B-3 <轻放>';
    await call(1, c + 'orders', { ...input, remark: '字'.repeat(251) }, 400);
    const { id } = await call(1, c + 'orders', { ...input, remark: '  ' + remark + '  ' });
    assert.equal((await call(1, c + 'orders', input)).id, id);
    assert.equal(raw.prepare('SELECT remark FROM shipments WHERE id=?').pluck().get(id), remark);
    assert.equal((await call(4, a + 'orders')).rows[0].remark, remark);
    await call(6, a + 'orders?user=1', { ...input, requestKey: 'test-creation-02' }, 409);
    const other = await call(6, a + 'orders?user=2', { ...input, addressId: 2 });
    assert.equal((await call(2, c + 'orders')).rows[0].remark, '');
    assert.deepEqual((await call(1, c + 'options')).boxes, [36]);
    const second = await call(6, a + 'orders?user=1', {
      ...input,
      method: '海运',
      remark: '后台代建',
      requestKey: 'test-creation-02',
      box: null,
      items: [{ ...items[1], qty: 3 }]
    });
    assert.equal((await call(1, c + 'orders')).rows[0].remark, '后台代建');
    assert.equal((await call(1, c + 'options')).recent[0].qty, 3);
    await call(1, c + 'orders/' + second.id, undefined, 200, 'DELETE');
    assert.equal(await unshipped(), 2, 'Count both owners, excluding the deleted shipment');
    assert.equal((await call(1, c + 'options')).recent[0].qty, 2);
    await call(2, c + 'orders/' + id, undefined, 404, 'DELETE');
    assert.equal((await call(0, 'plugin/yahoo-messages/jobs?shipping=1&preferShipping=1')).jobs.length, 0);
    const claim = async () => (await call(0, 'plugin/yahoo-messages/jobs?shipping=1&postalDefaults=1&preferShipping=1')).jobs[0];
    assert.equal((await call(0, 'plugin/yahoo-messages/jobs?includeNegotiation=1')).jobs.length, 0);
    assert.equal(jobs.claim(raw, {accountId: primary.id + 100, instanceId: instance}), null);
    const job = await claim();
    assert.equal(job.shipmentId, id);
    assert.equal(job.dispatchDate, null);
    assert(!('remark' in job) && !JSON.stringify(job).includes(remark));
    assert(!('category' in job || 'paid' in job || 'confirmed' in job));
    assert.equal(await claim(), undefined);
    const tracking = 'EN000000001JP';
    const status = (action, expected = 200) =>
      call(0, 'plugin/shipping/status', { ...job, action, tracking }, expected);
    await call(0, 'plugin/shipping/status', { ...job, claimToken: 'stale', action: 'submit' }, 409);
    await status('heartbeat');
    await status('submit');
    await status('submit', 409);
    await status('registered');
    await status('tracking');
    const doc = await PDFDocument.create();
    for (let i = 0; i < 4; i++) doc.addPage();
    const pdf = Buffer.from(await doc.save());
    const upload = (body, expected) =>
      call(0, 'plugin/shipping/' + id + '/pdf?tracking=' + tracking, body, expected, 'POST', {
        'X-Yahoo-Claim': job.claimToken
      });
    await upload(Buffer.from('broken'), 400);
    await upload(pdf, 200);
    await upload(pdf, 409);
    assert.deepEqual(await call(1, c + 'orders/' + id + '/pdf'), pdf);
    assert.equal(await unshipped(), 2, 'Waiting for print still counts');
    await call(2, c + 'orders/' + id + '/pdf', undefined, 404);
    const file = files.location(raw, raw.prepare('SELECT pdf FROM shipments WHERE id=?').pluck().get(id));
    await call(6, a + 'advance', { status: 2, ids: [id, other.id] }, 409);
    await call(6, a + 'advance', { status: 2, ids: [id] });
    assert.equal(await unshipped(), 2, 'Printed still counts');
    await call(1, c + 'orders/' + id, undefined, 409, 'DELETE');
    const clean = (execute) => call(4, a + 'cleanup', { execute, date: '2099-01-01' });
    assert.equal((await clean(true)).count, 0);
    const purge = (execute, date = '2099-01-01') => call(4, a + 'cleanup', { execute, date, allInfo: true });
    assert.equal((await purge(true)).count, 0, 'Unshipped labels must not be purged');
    await call(5, a + 'advance', { status: 3, ids: [id] });
    assert.equal(await unshipped(), 1, 'Shipped no longer counts');
    await call(4, a + 'orders/' + id, undefined, 409, 'DELETE');
    assert.equal((await clean(false)).count, 1);
    assert(fs.existsSync(file));
    const before = (await call(1, c + 'orders')).rows[0];
    assert.equal((await clean(true)).count, 1);
    assert(!fs.existsSync(file));
    assert.deepEqual((await call(1, c + 'orders')).rows[0], { ...before, pdf: false });
    assert.deepEqual((await call(1, c + 'options')).boxes, [36]);
    const ctx = { accountId: primary.id, instanceId: instance };
    const next = jobs.claim(raw, ctx);
    for (let n = 1; n <= 9; n++) jobs.update(raw, ctx, { ...next, action: 'heartbeat' }, Date.now() + n * 50000);
    jobs.update(raw, ctx, { ...next, action: 'failed' });
    await call(6, a + '/' + other.id + '/retry', {});
    const retry = await claim();
    await call(0, 'plugin/shipping/status', { ...retry, action: 'submit' });
    await call(0, 'plugin/shipping/status', { ...retry, action: 'failed' });
    await call(6, a + '/' + other.id + '/retry', {}, 409);
    await call(5, a + '/' + other.id + '/recover?tracking=EN000000002JP', pdf);
    const otherFile = files.location(raw, raw.prepare('SELECT pdf FROM shipments WHERE id=?').pluck().get(other.id));
    assert(fs.existsSync(otherFile));
    await call(2, c + 'orders/' + other.id, undefined, 200, 'DELETE');
    assert.equal(await unshipped(), 0);
    assert(!fs.existsSync(otherFile));
    assert.deepEqual((await call(2, c + 'options')).boxes, [35]);
    const cancel = await call(2, c + 'orders', { ...input, addressId: 2, method: '航空' });
    const revoked = await claim();
    await call(2, c + 'orders/' + cancel.id, undefined, 200, 'DELETE');
    await call(0, 'plugin/shipping/status', { ...revoked, action: 'submit' }, 409);
    assert.equal(raw.prepare('SELECT count(*) FROM shipping_jobs').pluck().get(), 0);
    const race = await Promise.all([1, 2].map(i => call(2, c + 'orders', {
      ...input, addressId: 2, requestKey: 'race-shipment-' + i
    }, [200, 409])));
    assert.equal(race.filter(r => r.id).length, 1);
    const expired = await claim();
    assert.equal(expired.shipmentId, race.find(r => r.id).id);
    await call(0, 'plugin/shipping/status', { ...expired, action: 'submit' });
    raw.prepare('UPDATE shipping_jobs SET expires=1 WHERE shipment_id=?').run(expired.shipmentId);
    assert.equal(await claim(), undefined);
    await call(0, 'plugin/shipping/status', { ...expired, action: 'registered' }, 409);
    await call(5, a + '/' + expired.shipmentId + '/retry', {}, 409);
    await call(4, a + 'orders/' + expired.shipmentId, undefined, 200, 'DELETE');
    for (const dispatchDate of [dates[0], dates[6]]) {
      const fixed = await call(4, a + 'orders?user=1', {
        ...input, requestKey: 'date-test-' + dispatchDate, box: null, dispatchDate
      });
      assert.equal(await claim(), undefined, 'Older workers cannot handle a fixed date');
      const [queued] = (await call(0, 'plugin/yahoo-messages/jobs?shipping=1&postalDefaults=1&dispatchDate=1')).jobs;
      assert.equal(queued.shipmentId, fixed.id);
      assert.equal(queued.dispatchDate, dispatchDate);
      await call(0, 'plugin/shipping/status', {...queued, action: 'failed'});
      await call(4, a + '/' + fixed.id + '/retry', {});
      const [retried] = (await call(0, 'plugin/yahoo-messages/jobs?shipping=1&postalDefaults=1&dispatchDate=1&preferShipping=1')).jobs;
      assert.equal(retried.dispatchDate, dispatchDate);
      await call(4, a + 'orders/' + fixed.id, undefined, 200, 'DELETE');
    }
    const many = await call(1, c + 'orders', {
      ...input,
      box: null,
      requestKey: 'test-many-items',
      items: Array.from({ length: 13 }, (_, i) => ({ name: 'goods-' + i, price: i + 1, qty: 2 }))
    });
    const history = (await call(1, c + 'options')).recent;
    assert.equal(history.length, 10);
    assert.equal(history[0].name, 'goods-12');
    assert.equal(history[9].name, 'goods-3');
    await call(1, c + 'orders/' + many.id, undefined, 200, 'DELETE');
    // Buyer 2 has just one box. Cancel an unshipped label and reuse the same number.
    const box35 = { ...input, addressId: 2, requestKey: 'cancel-before-shipped' };
    const pending = await call(2, c + 'orders', box35);
    await call(4, a + 'advance', { status: 3, ids: [pending.id] }, 409);
    await call(2, c + 'orders/' + pending.id, undefined, 200, 'DELETE');
    assert.deepEqual((await call(2, c + 'options')).boxes, [35]);
    const shipped = await call(2, c + 'orders', { ...box35, requestKey: 'historical-shipment' });
    const task = await claim();
    assert.equal(task.shipmentId, shipped.id);
    const labelNumber = 'EN000000003JP';
    for (const action of ['submit', 'registered', 'tracking'])
      await call(0, 'plugin/shipping/status', { ...task, action, tracking: labelNumber });
    await call(0, 'plugin/shipping/' + shipped.id + '/pdf?tracking=' + labelNumber, pdf, 200, 'POST', {
      'X-Yahoo-Claim': task.claimToken
    });
    const labelFile = files.location(raw, raw.prepare('SELECT pdf FROM shipments WHERE id=?').pluck().get(shipped.id));
    for (const status of [2, 3]) await call(4, a + 'advance', { status, ids: [shipped.id] });
    raw.prepare("INSERT INTO products(product_id,product_title,product_type) VALUES('x123456789','Box test','normal')").run();
    raw.prepare("INSERT INTO tasks(id,user_id,account_id,product_id,max_price,status) VALUES(99,2,?,'x123456789',1000,'success')").run(primary.id);
    raw.prepare("INSERT INTO orders(account_id,product_id,task_id,order_status,won_at) VALUES(?,'x123456789',99,'completed','2025-01-01')").run(primary.id);
    raw.prepare("INSERT INTO user_packing_boxes VALUES(2,'x123456789',35)").run();
    await call(4, 'admin/data-cleanup/won-date/run', { cleanupDate: '2026-01-01', confirm: true });
    assert.equal(raw.prepare('SELECT count(*) FROM user_packing_boxes WHERE user_id=2').pluck().get(), 0);
    assert.deepEqual(packing.availableNumbers(raw, 2), []);
    const boundary = new Date('2099-01-01T00:00:00').toISOString();
    raw.prepare('UPDATE shipments SET updated_at=? WHERE id=?').run(boundary, shipped.id);
    assert.equal((await purge(false)).count, 1, 'Already cleaned PDFs count, cutoff itself is excluded');
    assert.equal((await purge(true)).count, 1);
    assert.deepEqual(packing.availableNumbers(raw, 1), [36]);
    assert.equal((await call(1, c + 'options')).recent.length, 0);
    assert.equal((await purge(false, '2099-01-02')).count, 1);
    assert(fs.existsSync(labelFile));
    await call(4, a + 'cleanup', { date: '2099-01-02', allInfo: 'false', execute: true }, 400);
    const unlink = fs.rmSync;
    try {
      fs.rmSync = (file, options) => {
        if (file === labelFile) throw Error('PDF in use');
        return unlink(file, options);
      };
      assert.equal((await purge(true, '2099-01-02')).failed, 1);
    } finally {
      fs.rmSync = unlink;
    }
    assert.deepEqual(await call(2, c + 'orders/' + shipped.id + '/pdf'), pdf);
    assert.deepEqual(packing.availableNumbers(raw, 2), []);
    assert.equal((await purge(true, '2099-01-02')).count, 1);
    assert(!fs.existsSync(labelFile));
    for (const table of ['shipments', 'shipping_items', 'shipping_jobs', 'shipping_file_removals'])
      assert.equal(raw.prepare('SELECT count(*) FROM ' + table).pluck().get(), 0, table);
    assert.deepEqual((await call(2, c + 'options')).boxes, []);
    assert.deepEqual((await call(4, a + 'options?user=2')).boxes, []);
    assert.deepEqual(packing.manualBoxes(raw, 2), { userId: 2, available: [], manual: [] });
    assert.deepEqual(packing.listNumbers(raw, 2), [35]);
    assert.equal(packing.nextNumber(raw, 2), 36);
    await call(2, c + 'orders', { ...box35, requestKey: 'cannot-reuse-box' }, 409);
    const after = await call(1, c + 'addresses', { ...address, name: 'Default2', preferred: true });
    assert.equal((await call(1, c + 'options')).addresses[0].name, 'Default2');
    await call(1, c + 'addresses/' + after.id, undefined, 200, 'DELETE');
    assert((await call(1, c + 'options')).addresses[0].preferred);
    await call(4, 'admin/server-accounts/6', { username: 'printer', role: 'warehouse' }, 200, 'PUT');
    await call(6, a + 'users', undefined, 401);
    await call(4, 'admin/server-accounts/6', { username: 'printer', role: 'printer' }, 200, 'PUT');
    if (process.env.SHIPPING_BROWSER) await browserCheck();
    console.log(
      'International shipping API, roles, queue, PDFs, deletion and cleanup passed',
      process.env.SHIPPING_BROWSER ? 'with browser' : ''
    );
  } finally {
    server.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
