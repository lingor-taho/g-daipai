const assert = require('node:assert/strict');
if (!process.env.DATABASE_URL?.includes('gdaipai-regression-')) throw new Error('Run through scripts/run-isolated-regression.cjs');
process.env.JWT_SECRET = 'isolated-manual-shipment-test';
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../models');
const accounts = require('../services/yahooAccounts');
const scope = require('../services/yahooAccountContext');
const sheets = require('../services/googleSheets');

// Keep the real row builder, product URL validation and C-column deduplication.
const appendRows = sheets.appendRows;
const rows = [];
let configured = true;
let failWrite = false;
sheets.applyGoogleSheetsConfigFromDb = async () => {};
sheets.isGoogleSheetsConfigured = () => configured;
sheets.appendRows = payload => appendRows(payload, {
  config: { spreadsheetId: 'manual-test', sheetName: 'orders' },
  prepareSheet: async () => {},
  getSheetId: async () => 1,
  request: async path => path.endsWith(':batchUpdate') ? {} : {
    sheets: [{ data: [{ rowData: rows.map(row => ({ values: [{ formattedValue: row[2] }] })) }] }]
  },
  appendRequest: async (path, options) => {
    if (failWrite) throw new Error('simulated sheet failure');
    const values = JSON.parse(options.body).values;
    rows.push(...values);
    return { updates: { updatedRows: values.length, updatedRange: `orders!A2:K${values.length + 1}` } };
  }
});
const plugin = require('./plugin');
const admin = require('./admin');

(async () => {
  const raw = db.raw;
  raw.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'buyer','x','user'),(9,'admin','x','admin')");
  const primary = accounts.list(db)[0].id;
  const backup = accounts.save(db, { account_name: 'B', yahoo_id: 'ship-b', profile_dir: 'ship-b', priority: 1 }).id;
  const onBackup = callback => scope.run({ accountId: backup }, callback);
  function seed(product, type, account = primary, status = 'pending_shipment') {
    raw.prepare('INSERT INTO products(product_id,product_title,product_type) VALUES(?,?,?)').run(product, product, type);
    const task = raw.prepare("INSERT INTO tasks(user_id,account_id,product_id,max_price,strategy,status) VALUES(1,?,?,7000,'direct','success')").run(account, product);
    return raw.prepare('INSERT INTO orders(task_id,account_id,product_id,final_price,order_status) VALUES(?,?,?,7000,?)')
      .run(task.lastInsertRowid, account, product, status).lastInsertRowid;
  }
  const order = id => raw.prepare('SELECT * FROM orders WHERE id=?').get(id);
  const productId = 'u1255181565';
  const id = seed(productId, 'normal', backup);
  await onBackup(() => plugin.addPendingShipmentAlert({ orderId: id, productId, daysOverdue: 9 }, db));
  const app = express();
  app.use(express.json());
  app.use('/api/admin', admin);
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  async function post(body, route = 'manual-shipment', role = 'admin') {
    const token = jwt.sign({ id: role === 'admin' ? 9 : 1, role }, process.env.JWT_SECRET);
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/${route}/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
  }
  try {
    assert.equal((await post({ productId }, 'manual-shipment', 'user')).status, 403);
    for (const invalid of ['', productId + ',z123456789', productId + '1']) {
      assert.equal((await post({ productId: invalid })).status, 400);
    }
    assert.equal((await post({ productId, trackingNumber: '=1+1' })).status, 400);
    assert.equal((await post({ productId: 'x123456789' })).status, 404);
    assert.equal((await post({ productId, account_id: primary })).status, 404);
    const input = { productId: ' U1255181565 ', shippingCompany: ' クロネコヤマト ', trackingNumber: '508947118013' };
    const results = await Promise.all([post(input), post(input)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    assert.equal(results.find(r => r.status === 200).data.sheet.appendedRows, 1);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].slice(8, 10), ['クロネコヤマト', '508947118013']);
    assert.equal(order(id).order_status, 'pending_receipt');
    assert.equal(order(id).account_id, backup);
    assert.ok(order(id).shipped_at && order(id).google_sheet_appended_at);
    assert.ok((await onBackup(() => plugin.getShipmentAlerts(db)))[0].autoClosedAt);
    const logs = raw.prepare('SELECT * FROM order_status_change_logs WHERE order_id=?').all(id);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].source, 'admin_manual_shipment');
    assert.equal(JSON.parse(logs[0].metadata).adminId, 9);
    const lateScan = await onBackup(() => plugin.updateScanStatus({
      orderId: id, shipped: true, shippingCompany: 'old', trackingNumber: '123456789'
    }, db));
    assert.equal(lateScan.updated, 0);
    assert.equal(rows.length, 1);
    raw.prepare('UPDATE orders SET tracking_rescan_requested=1 WHERE id=?').run(id);
    assert.equal((await post({ productId, trackingRescanRequested: true })).status, 409);
    assert.equal(order(id).tracking_rescan_requested, 1);
    assert.equal(order(id).tracking_number, input.trackingNumber);

    for (const [index, status] of ['pending_payment', 'completed', 'cancelled'].entries()) {
      const other = 'e12345678' + index;
      const otherId = seed(other, 'normal', primary, status);
      assert.equal((await post({ productId: other })).status, 409);
      assert.equal(order(otherId).order_status, status);
    }

    const main = seed('a123456789', 'store');
    const child = seed('b123456789', 'store', primary, 'bundle_completed');
    raw.prepare("UPDATE orders SET bundle_group_id='group1',bundle_shipping_fee_text='500円' WHERE id IN (?,?)").run(main, child);
    assert.equal((await post({ productId: 'b123456789' })).status, 409);
    assert.equal((await post({ productId: 'a123456789', shippingCompany: '  ', trackingNumber: '' })).data.sheet.appendedRows, 2);
    assert.deepEqual(rows[1].slice(8, 10), ['未填', '未填']);
    assert.equal(order(child).order_status, 'bundle_completed');
    assert.ok(order(child).google_sheet_appended_at);

    const p = seed('z123456789', 'fleamarket', backup);
    failWrite = true;
    const failed = await post({ productId: 'z123456789', trackingNumber: '001234567890' });
    assert.equal(failed.status, 200);
    assert.ok(failed.data.sheet.failed);
    assert.equal(order(p).order_status, 'pending_receipt');
    assert.equal(order(p).google_sheet_appended_at, null);
    assert.equal((await onBackup(() => plugin.getGoogleSheetAlerts(db)))[0].orderId, p);
    failWrite = false;
    assert.equal((await post({}, 'receipt-sheet-backfill')).data.appended, 1);
    assert.match(rows[3][2], /paypayfleamarket.*z123456789/);
    assert.deepEqual(rows[3].slice(8, 10), ['未填', '001234567890']);
    assert.deepEqual(await onBackup(() => plugin.getGoogleSheetAlerts(db)), []);

    const existing = seed('c123456789', 'normal');
    rows.push(['', '', 'c123456789']);
    assert.ok((await post({ productId: 'c123456789', shippingCompany: '日本郵便' })).data.sheet.alreadyExists);
    assert.equal(rows.length, 5);
    assert.equal(order(existing).tracking_number, '未填');
    configured = false;
    const unconfigured = seed('d123456789', 'normal');
    assert.ok((await post({ productId: 'd123456789' })).data.sheet.skipped);
    assert.equal(order(unconfigured).order_status, 'pending_receipt');
    assert.equal(order(unconfigured).google_sheet_appended_at, null);
    console.log('Manual shipment, account isolation, bundles, deduplication and sheet backfill passed');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
