const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { repair } = require('./repair-new-year-orders');
const { normalizeYahooWonTimeText: parse } = require('../src/server/services/yahooWonTime');

const now = Date.parse('2026-12-31T15:26:04Z');
assert.equal(parse('1/1 00:24', now), new Date(2027,0,1,0,24).toISOString());
assert.equal(parse('12/31 23:42', now), new Date(2026,11,31,23,42).toISOString());
assert.equal(parse('1/1 00:01', Date.parse('2027-01-01T00:01:30+09:00')), new Date(2027,0,1,0,1).toISOString());
assert.equal(parse('12/31 23:59', Date.parse('2027-01-02T01:00:00+09:00')), new Date(2026,11,31,23,59).toISOString());
assert.equal(parse('', now), null);

(async () => {
  process.env.TZ = 'Asia/Shanghai';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-year-'));
  const file = path.join(dir,'test.db');
  const db = new Database(file);
  try {
    db.pragma('journal_mode = WAL');
    db.exec(`CREATE TABLE tasks(id INTEGER PRIMARY KEY, user_id, product_id);
      CREATE TABLE orders(id INTEGER PRIMARY KEY, product_id, created_at, won_time_text, won_at, task_id, order_status DEFAULT 'pending_payment');
      INSERT INTO orders(id,product_id,created_at,won_time_text,won_at) VALUES
      (3753,'v1258407685','2026-12-31 15:19:48','1/1 00:19','2025-12-31T16:19:00.000Z'),
      (3754,'x1188979690','2026-12-31 15:26:04','1/1 00:24','2025-12-31T16:24:00.000Z'),
      (3755,'other','2026-12-31 15:26:04','1/1 00:24','2025-12-31T16:24:00.000Z'),
      (3752,'prev','2026-12-31 14:44:55','12/31 23:42','2026-12-31T15:42:00.000Z');`);
    const read = source => source.prepare('SELECT * FROM orders ORDER BY id').all();
    const before = read(db);
    assert.equal((await repair(file)).rows.length, 3);
    assert.deepEqual(read(db), before);
    db.exec("CREATE TRIGGER reject_update BEFORE UPDATE ON orders WHEN OLD.id=3754 BEGIN SELECT RAISE(ABORT,'blocked'); END");
    await assert.rejects(repair(file,true), /blocked/);
    assert.deepEqual(read(db), before);
    db.exec('DROP TRIGGER reject_update');
    const result = await repair(file,true);
    assert.equal(result.applied,2);
    const backup = new Database(result.backup,{readonly:true});
    try { assert.deepEqual(read(backup),before); } finally { backup.close(); }
    assert.deepEqual(read(db),before.map(r=>[3753,3754].includes(r.id) ? {...r,won_at:r.won_at.replace('2025','2026')} : r));
    assert.equal((await repair(file,true)).applied,0);
    console.log('New Year timestamps, preview, rollback, backup and repeat run passed');
  } finally {
    db.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
})().catch(error=>{ console.error(error); process.exitCode=1; });
