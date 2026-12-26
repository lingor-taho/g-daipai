const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { repair } = require('../repair-j1257137496.cjs');

async function test() {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bundle-fee-test-'));
  const file = path.join(dir,'orders.db');
  const db = new Database(file);
  try {
    db.exec(fs.readFileSync(path.resolve(__dirname, '../src/db/init.sql'), 'utf8'));
    require('../src/server/services/yahooAccountContext').installAccountIsolation(db);
    db.exec(`PRAGMA journal_mode=WAL;
      INSERT INTO users(id,username,password_hash) VALUES(5,'fixture','unused');
      INSERT INTO yahoo_accounts(id,account_name,email,is_primary) VALUES(1,'test','',1);
      INSERT INTO tasks(id,product_id,user_id,status,account_id,max_price)
        VALUES(18936,'j1257137496',5,'success',1,2350),(18937,'c1255972084',5,'success',1,1666);
      INSERT INTO orders(id,task_id,account_id,final_price,order_status,bundle_group_id,bundle_shipping_fee_text,
        jpy_to_cny_rate,bank_fee_jpy,handling_fee_cny,total_amount_cny,settled_at,updated_at) VALUES
        (3666,18936,1,2350,'pending_settlement','bundle-20261225-j1257137496','440円',0.0435,0,10,131.37,'original','old'),
        (3667,18937,1,1666,'bundle_completed','bundle-20261225-j1257137496','0円',0.0435,0,10,82.47,'original','old');`);
    const rows = conn => conn.prepare('SELECT * FROM orders ORDER BY id').all();
    const before = rows(db);
    assert.equal((await repair(file)).changed, false);
    assert.deepEqual(rows(db), before);
    db.exec("INSERT INTO config(key,value) VALUES('yahoo:1:payment_requested','1')");
    await assert.rejects(repair(file,true), /Payment active/);
    db.exec("UPDATE config SET value='0'; INSERT INTO yahoo_work_claims VALUES(1,'payment',3666,'test','test',1)");
    await assert.rejects(repair(file,true), /Payment active/);
    db.exec("DELETE FROM yahoo_work_claims; UPDATE orders SET order_status='pending_shipment' WHERE id=3666");
    await assert.rejects(repair(file,true), /status changed/);
    db.exec("UPDATE orders SET order_status='pending_settlement' WHERE id=3666");
    const result = await repair(file,true);
    const backup = new Database(result.backup,{readonly:true});
    try { assert.deepEqual(rows(backup),before); } finally { backup.close(); }
    const after = rows(db);
    assert.deepEqual(after,[{...before[0],bundle_shipping_fee_text:'180円',total_amount_cny:120.05,
      updated_at:after[0].updated_at},before[1]]);
    assert.equal((await repair(file,true)).changed,false);
    console.log('Bundle correction tests passed',result.plan);
  } finally {
    db.close();
    for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir,name));
    fs.rmdirSync(dir);
  }
}
test().catch(error=>{console.error(error);process.exitCode=1;});
