const { randomUUID } = require('node:crypto');
const { isEnabledPrimary } = require('./fleamarketNegotiation');
const { check, id, itemsFor, getShipment } = require('./shipping');
const files = require('./shippingFiles');

const lease = 90000;
const active = ['working', 'submitting', 'registered', 'tracking'];
function expire(db, now) {
  db.prepare(
    `UPDATE shipping_jobs SET stage=CASE WHEN stage='working' THEN 'failed' ELSE 'review' END,
    token=NULL,expires=NULL,error='插件连接中断，请核对执行进度'
    WHERE expires IS NOT NULL AND expires<=?`
  ).run(now);
}

function claim(db, ctx, now = Date.now()) {
  if (!isEnabledPrimary(db, ctx.accountId)) return null;
  // Most polling rounds have no postage work. Avoid taking SQLite's writer lock in that case.
  if (!db.prepare("SELECT 1 FROM shipping_jobs WHERE stage='queued' OR expires<=? LIMIT 1").get(now)) return null;
  return db
    .transaction(() => {
      expire(db, now);
      if (db.prepare('SELECT 1 FROM shipping_jobs WHERE token IS NOT NULL').get()) return null;
      const key = db
        .prepare("SELECT shipment_id FROM shipping_jobs WHERE stage='queued' ORDER BY shipment_id LIMIT 1")
        .pluck()
        .get();
      if (!key) return null;
      const s = getShipment(db, null, key);
      // Older workers always select tomorrow. Keep fixed-date labels queued until reload.
      if (s.dispatch_date && !ctx.supportsDispatchDate) return null;
      const token = randomUUID();
      db.prepare(
        `UPDATE shipping_jobs SET stage='working',step='登录邮政',instance=?,account_id=?,token=?,expires=?
      WHERE shipment_id=?`
      ).run(ctx.instanceId, ctx.accountId, token, now + lease, key);
      return {
        jobType: 'shipping',
        shipmentId: key,
        claimToken: token,
        address: JSON.parse(s.address),
        method: s.method,
        dispatchDate: s.dispatch_date,
        box: s.box,
        items: itemsFor(db, key)
      };
    })
    .immediate();
}
function current(db, ctx, key, token, now) {
  const job = db.prepare('SELECT * FROM shipping_jobs WHERE shipment_id=?').get(key);
  check(
    job &&
      active.includes(job.stage) &&
      job.token === token &&
      job.instance === ctx.instanceId &&
      job.account_id === ctx.accountId &&
      job.expires > now &&
      isEnabledPrimary(db, ctx.accountId),
    '制单任务已撤销或领取失效',
    409
  );
  return job;
}
function recordTracking(db, key, number) {
  check(typeof number === 'string' && /^[A-Z]{2}\d{9}JP$/.test(number), '请核对邮政单号');
  check(
    !db.prepare('SELECT 1 FROM shipments WHERE tracking=? AND id<>?').get(number, key),
    '物流单号已被使用',
    409
  );
  check(
    db
      .prepare('UPDATE shipments SET tracking=? WHERE id=? AND status=0 AND (tracking IS NULL OR tracking=?)')
      .run(number, key, number).changes,
    '单号或状态已变化',
    409
  );
}
function update(db, ctx, input, now = Date.now()) {
  return db
    .transaction(() => {
      const key = id(input.shipmentId);
      const job = current(db, ctx, key, input.claimToken, now);
      let stage = job.stage,
        error = null;
      switch (input.action) {
        case 'heartbeat':
          break;
        case 'submit':
          check(stage === 'working', '禁止重复注册', 409);
          stage = 'submitting';
          break;
        case 'registered':
          check(stage === 'submitting', '未提交', 409);
          stage = 'registered';
          break;
        case 'tracking':
          check(stage === 'registered' || stage === 'tracking', '尚未注册', 409);
          recordTracking(db, key, input.tracking);
          stage = 'tracking';
          break;
        case 'failed':
          stage = stage === 'working' ? 'failed' : 'review';
          error = String(input.error || '制单中断').slice(0, 240);
          break;
        default:
          check(false, '无效操作');
      }
      db.prepare(`UPDATE shipping_jobs SET stage=?,step=?,error=?,expires=?,token=? WHERE shipment_id=?`).run(
        stage,
        String(input.step || job.step).slice(0, 80),
        error,
        error ? null : now + lease,
        error ? null : job.token,
        key
      );
      return { success: true, stage };
    })
    .immediate();
}
function retry(db, key) {
  expire(db, Date.now());
  check(
    db
      .prepare(
        "UPDATE shipping_jobs SET stage='queued',step=NULL,error=NULL WHERE shipment_id=? AND stage='failed'"
      )
      .run(key).changes,
    '仅允许重试注册前明确中止的任务',
    409
  );
  return { success: true };
}
async function upload(db, ctx, key, token, tracking, body) {
  function validate() {
    if (ctx) {
      check(current(db, ctx, key, token, Date.now()).stage === 'tracking', '请先登记单号', 409);
    } else {
      const job = db.prepare('SELECT stage FROM shipping_jobs WHERE shipment_id=?').get(key);
      check(job?.stage === 'review', '仅允许为待核实的任务补传原件', 409);
    }
  }
  validate();
  return files.save(db, key, body, (file) => {
    validate();
    if (!ctx) recordTracking(db, key, tracking);
    check(
      db
        .prepare(
          `UPDATE shipments SET pdf=?,status=1,updated_at=?
      WHERE id=? AND status=0 AND tracking=? AND pdf IS NULL`
        )
        .run(file, new Date().toISOString(), key, tracking).changes,
      '物流单号或状态已变化',
      409
    );
    db.prepare('DELETE FROM shipping_jobs WHERE shipment_id=?').run(key);
    return { success: true };
  });
}
module.exports = { claim, update, upload, retry, expire };
