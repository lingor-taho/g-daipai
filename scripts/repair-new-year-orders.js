const Database = require('better-sqlite3');
const path = require('path');
const { randomUUID } = require('crypto');
const { normalizeYahooWonTimeText } = require('../src/server/services/yahooWonTime');

// Only these two production records have been independently verified.
// Other large discrepancies (including historical imports) are review-only.
const confirmed = new Map([
  [3753, ['v1258407685', '2026-12-31 15:19:48', '1/1 00:19', '2025-12-31T16:19:00.000Z']],
  [3754, ['x1188979690', '2026-12-31 15:26:04', '1/1 00:24', '2025-12-31T16:24:00.000Z']]
]);

function scan(db) {
  const rows = db.prepare(`SELECT o.id, COALESCE(o.product_id,t.product_id) product_id,
    t.user_id, o.created_at, o.won_at, o.won_time_text FROM orders o
    LEFT JOIN tasks t ON t.id=o.task_id
    WHERE abs(julianday(o.created_at)-julianday(o.won_at)) >= 300 ORDER BY o.id`).all();
  for (const row of rows) {
    const { id, product_id, created_at, won_time_text, won_at } = row;
    const expected = confirmed.get(id);
    if (!expected || ![product_id, created_at, won_time_text, won_at].every((v,i)=>v===expected[i])) continue;
    const next = normalizeYahooWonTimeText(won_time_text, Date.parse(created_at.replace(' ', 'T')+'Z'));
    if (next !== won_at.replace(/^2025-/, '2026-')) throw new Error('Run on the original UTC+8 server');
    row.next_won_at = next;
  }
  return rows;
}

async function repair(filename, apply=false) {
  const db = new Database(filename, { readonly: !apply, fileMustExist: true });
  db.function('current_yahoo_account', () => 0);
  try {
    const rows = scan(db);
    const changes = rows.filter(r => r.next_won_at);
    const result = { scanned: db.prepare('SELECT count(*) FROM orders').pluck().get(), rows, applied: 0 };
    if (!apply || !changes.length) return result;
    result.backup = filename + '.new-year-' + randomUUID() + '.db';
    await db.backup(result.backup);
    const copy = new Database(result.backup, { readonly: true });
    try {
      if (copy.pragma('quick_check', {simple:true}) !== 'ok') throw new Error('Invalid backup');
    } finally { copy.close(); }
    db.transaction(() => {
      const update = db.prepare('UPDATE orders SET won_at=? WHERE id=? AND won_at=?');
      for (const row of changes) {
        const current = scan(db).find(r => r.id === row.id);
        if (current?.next_won_at !== row.next_won_at ||
            update.run(row.next_won_at, row.id, row.won_at).changes !== 1 ||
            db.prepare('SELECT won_at FROM orders WHERE id=?').pluck().get(row.id) !== row.next_won_at) {
          throw new Error('Order changed, rolling back repair');
        }
      }
    }).immediate();
    result.applied = changes.length;
    return result;
  } finally { db.close(); }
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  require('dotenv').config({path:path.join(root,'.env')});
  const url = process.env.DATABASE_URL || 'sqlite:./data/gdaipai.db';
  if (!url.startsWith('sqlite:') || process.argv.slice(2).some(arg => arg !== '--apply')) throw new Error('Expected SQLite and optional --apply');
  repair(path.resolve(root,url.slice(7).replace(/^\/\//,'')),process.argv.includes('--apply'))
    .then(result => console.log(JSON.stringify(result,null,2)))
    .catch(error => { console.error(error.message); process.exitCode=1; });
}
module.exports = { repair };
