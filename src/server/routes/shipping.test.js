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
const files = require('../services/shippingFiles');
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
  try {
    const p = await pageFor(1, 360, '/won');
    await p.locator('button[title=buyer1]').click();
    await p.getByText('＋ 创建发货单').click();
    await p.getByLabel('物品名称').fill('shirt');
    await p.getByLabel('单价').fill('600');
    await p.getByLabel('数量', { exact: true }).fill('2');
    await p.getByText('确认', { exact: true }).click();
    await p.getByText('共 2 件　合计 1,200 円').waitFor();
    if (process.env.SHIPPING_PREVIEW)
      await p.screenshot({ path: '.test-artifacts/shipping-client.png', fullPage: true });
    await p.locator('.shipping-ui input[type=checkbox]').check();
    await p.getByText('确认创建').click();
    await p.getByText('shirt · 600 円 × 2').waitFor();
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.getByText('地址管理', { exact: true }).click();
    await p.getByText('＋ 新增地址').click();
    await p.getByLabel('姓名').fill('Other');
    await p.getByLabel('地址 2').fill('Test');
    await p.getByLabel('地址 3').fill('Test');
    await p.getByLabel('电话').fill('0123');
    await p.getByText('保存地址').click();
    await p.getByText(/Other.*0123/).waitFor();
    const admin = await pageFor(6, 1320, '/#/tasks');
    await admin.getByText('shirt · 600 円 × 2').waitFor();
    if (process.env.SHIPPING_PREVIEW) await admin.screenshot({ path: '.test-artifacts/shipping-staff.png' });
    assert.equal(await admin.getByText('查询订单').count(), 0);
    await admin.getByText('＋ 创建发货单').click();
    await admin.getByLabel('所属用户').selectOption('1');
    await admin.getByText('shirt · 600 円 × 2').click();
    assert.equal(await admin.getByLabel('物品名称').inputValue(), 'shirt');
    await admin.getByLabel('所属用户').selectOption('2');
    assert.equal(await admin.getByLabel('物品名称').inputValue(), '');
    const original = await pageFor(4, 1280, '/#/data-cleanup');
    await original.getByText('发货单 PDF 清理', { exact: true }).click();
    await original.getByText(/只清理所选日期/).waitFor();
    const warehouse = await pageFor(5, 1280, '/#/message-read');
    await warehouse.getByRole('link', { name: '发货管理' }).click();
    await warehouse.getByText('＋ 创建发货单').waitFor();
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
      category: '贈物',
      paid: false,
      confirmed: true,
      addressId: opts.addresses[0].id,
      address,
      method: 'EMS'
    };
    const { id } = await call(1, c + 'orders', input);
    assert.equal((await call(1, c + 'orders', input)).id, id);
    await call(6, a + 'orders?user=1', { ...input, requestKey: 'test-creation-02' }, 409);
    const other = await call(6, a + 'orders?user=2', { ...input, addressId: 2 });
    assert.deepEqual((await call(1, c + 'options')).boxes, [36]);
    const second = await call(6, a + 'orders?user=1', {
      ...input,
      method: '海运',
      requestKey: 'test-creation-02',
      box: null,
      items: [{ ...items[1], qty: 3 }]
    });
    assert.equal((await call(1, c + 'options')).recent[0].qty, 3);
    await call(1, c + 'orders/' + second.id, undefined, 200, 'DELETE');
    assert.equal((await call(1, c + 'options')).recent[0].qty, 2);
    await call(2, c + 'orders/' + id, undefined, 404, 'DELETE');
    const claim = async () => (await call(0, 'plugin/yahoo-messages/jobs?shipping=1&preferShipping=1')).jobs[0];
    assert.equal((await call(0, 'plugin/yahoo-messages/jobs?includeNegotiation=1')).jobs.length, 0);
    assert.equal(jobs.claim(raw, {accountId: primary.id + 100, instanceId: instance}), null);
    const job = await claim();
    assert.equal(job.shipmentId, id);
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
    await call(2, c + 'orders/' + id + '/pdf', undefined, 404);
    const file = files.location(raw, raw.prepare('SELECT pdf FROM shipments WHERE id=?').pluck().get(id));
    await call(6, a + 'advance', { status: 2, ids: [id, other.id] }, 409);
    await call(6, a + 'advance', { status: 2, ids: [id] });
    await call(1, c + 'orders/' + id, undefined, 409, 'DELETE');
    const clean = (execute) => call(4, a + 'cleanup', { execute, date: '2099-01-01' });
    assert.equal((await clean(true)).count, 0);
    await call(5, a + 'advance', { status: 3, ids: [id] });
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
