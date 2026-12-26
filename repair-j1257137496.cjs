// Run from the application root. No server startup, network access or payment actions.
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Database = require('better-sqlite3');
const { calculateOrderPayable } = require('./src/shared/payableRules.cjs');

function readPlan(db) {
  const rows = db.prepare(`SELECT o.*, t.product_id AS task_product, t.user_id AS owner, t.status AS task_status
    FROM orders o LEFT JOIN tasks t ON t.id=o.task_id
    WHERE o.bundle_group_id=? ORDER BY o.id`).all('bundle-20261225-j1257137496');
  assert.equal(rows.length, 2, 'Expected exactly two orders in this bundle');
  const [main, child] = rows;
  for (const [row,id,task,pid,price,status] of [
    [main,3666,18936,'j1257137496',2350,'pending_settlement'],
    [child,3667,18937,'c1255972084',1666,'bundle_completed']
  ]) {
    assert.deepEqual([row.id,row.task_id,row.task_product,row.product_id || pid,row.final_price,
      row.order_status,row.task_status,row.account_id],
      [id,task,pid,pid,price,status,'success',1], 'Order identity, price or status changed');
  }
  assert.equal(main.owner, child.owner);
  assert.equal(child.bundle_shipping_fee_text, '0円');
  assert.ok(main.settled_at && main.jpy_to_cny_rate === 0.0435, 'Settlement or exchange rate changed');
  const payable = shippingFeeText => calculateOrderPayable({
    finalPrice: main.final_price, taxType: 'tax_zero', shippingFeeText,
    config: { rate: main.jpy_to_cny_rate, bankFeeJpy: main.bank_fee_jpy,
      handlingFeeCny: main.handling_fee_cny, largeAmountFeeCny: main.large_amount_fee_cny }
  }).payableCny;
  const corrected = payable('180円');
  if (main.bundle_shipping_fee_text === '180円' && main.total_amount_cny === corrected) return null;
  assert.equal(main.bundle_shipping_fee_text, '440円');
  assert.equal(main.total_amount_cny, 131.37, 'Original settlement changed');
  assert.equal(payable('440円'), main.total_amount_cny, 'Stored fees do not reproduce original settlement');
  assert.ok(!db.prepare("SELECT 1 FROM config WHERE key='yahoo:1:payment_requested' AND value='1'").get()
    && !db.prepare("SELECT 1 FROM yahoo_work_claims WHERE account_id=1 AND kind='payment' AND object_id=3666").get(),
    'Payment active. No changes made.');
  return { order: main.id, oldCny: main.total_amount_cny, newCny: corrected, oldJpy: 440, newJpy: 180 };
}

async function repair(filename, apply = false) {
  const db = new Database(filename, { fileMustExist: true, readonly: !apply });
  try {
    // The production orders table enforces account isolation with a SQLite trigger.
    db.function('current_yahoo_account', () => 1);
    const plan = readPlan(db);
    if (!plan || !apply) return { changed: false, plan };
    const backup = filename + '.before-j1257137496-' + randomUUID() + '.db';
    await db.backup(backup);
    const copy = new Database(backup, { readonly: true, fileMustExist: true });
    try {
      copy.function('current_yahoo_account', () => 1);
      assert.equal(copy.pragma('quick_check', {simple: true}), 'ok');
      assert.deepEqual(readPlan(copy), plan);
    } finally { copy.close(); }
    db.transaction(() => {
      assert.deepEqual(readPlan(db), plan);
      const change = db.prepare(`UPDATE orders SET bundle_shipping_fee_text='180円',
        total_amount_cny=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=3666 AND task_id=18936 AND account_id=1 AND bundle_shipping_fee_text='440円'
        AND order_status='pending_settlement' AND total_amount_cny=?`).run(plan.newCny, plan.oldCny);
      assert.equal(change.changes, 1);
      assert.equal(readPlan(db), null, 'Verification failed');
    }).immediate();
    return { changed: true, plan, backup };
  } finally { db.close(); }
}

if (require.main === module) {
  require('dotenv').config({path: path.join(__dirname, '.env')});
  const url = process.env.DATABASE_URL || 'sqlite:./data/gdaipai.db';
  const filename = path.resolve(__dirname, url.replace(/^sqlite:(?:\/\/)?/, ''));
  const apply = process.argv.length === 3 && process.argv[2] === '--apply';
  repair(filename, apply).then(result => {
    console.log(result);
    console.log(result.changed ? 'OK: j1257137496 corrected to 180 JPY.' :
      result.plan ? 'Preview only. Use --apply to update.' : 'Already corrected. No changes.');
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { repair };
