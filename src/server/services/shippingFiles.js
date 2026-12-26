const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { check } = require('./shipping');

function location(db, file) {
  check(/^\d{4}\/\d\d\/\d+-[a-z0-9-]+\.pdf$/i.test(file), 'PDF 路径无效');
  return path.resolve(path.dirname(db.name), 'shipping', file);
}

async function save(db, key, body, commit) {
  check(
    Buffer.isBuffer(body) && body.subarray(0, 5).toString() === '%PDF-' && body.subarray(-1024).includes('%%EOF'),
    'PDF 不完整'
  );
  const { PDFDocument } = require('pdf-lib');
  const document = await PDFDocument.load(body, { updateMetadata: false }).catch(() => null);
  check(document && document.getPageCount() > 0, '无法读取面单 PDF');
  const file = new Date().toISOString().slice(0, 7).replace('-', '/') + '/' + key + '-' + randomUUID() + '.pdf';
  const name = location(db, file);
  await fs.promises.mkdir(path.dirname(name), { recursive: true });
  try {
    await fs.promises.writeFile(name + '.tmp', body, { flag: 'wx' });
    await fs.promises.rename(name + '.tmp', name);
    // Revalidate ownership and stage inside the transaction after asynchronous disk I/O.
    return db.transaction(() => commit(file)).immediate();
  } catch (err) {
    for (const target of [name + '.tmp', name]) await fs.promises.unlink(target).catch(() => {});
    throw err;
  }
}

// Also covers cascading user deletion. A failed unlink stays queued for the next pass.
function drain(db) {
  const failed = new Set();
  for (const { file } of db.prepare('SELECT file FROM shipping_file_removals').all()) {
    try {
      fs.rmSync(location(db, file), { force: true });
      db.prepare('DELETE FROM shipping_file_removals WHERE file=?').run(file);
    } catch {
      failed.add(file);
    }
  }
  return failed;
}

async function cleanup(db, date, execute) {
  check(
    typeof date === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(date) &&
      !isNaN(Date.parse(date)) &&
      new Date(date).toISOString().startsWith(date),
    '日期无效'
  );
  const cutoff = new Date(date + 'T00:00:00').toISOString();
  const rows = db
    .prepare(`SELECT id,pdf FROM shipments WHERE status=3 AND updated_at<? AND pdf IS NOT NULL`)
    .all(cutoff);
  let bytes = 0,
    count = 0,
    missing = 0,
    failed = 0;
  if (execute) drain(db);
  for (const [index, { id, pdf }] of rows.entries()) {
    if (index && index % 25 === 0) await new Promise((resolve) => setImmediate(resolve));
    try {
      const file = location(db, pdf);
      const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
      if (!size) missing++;
      if (execute)
        db.transaction(() => {
          const changed = db
            .prepare('UPDATE shipments SET pdf=NULL WHERE id=? AND pdf=? AND status=3 AND updated_at<?')
            .run(id, pdf, cutoff).changes;
          check(changed, '记录已变化', 409);
          fs.rmSync(file, { force: true });
        }).immediate();
      bytes += size;
      count++;
    } catch {
      failed++;
    }
  }
  return { count, bytes, missing, failed };
}
module.exports = { save, location, cleanup, drain };
