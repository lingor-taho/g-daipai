const accountScope = require('./yahooAccountContext');

function fail(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}

function listNumbers(raw, userId) {
  return raw.prepare('SELECT box_number FROM user_box_numbers WHERE user_id = ? ORDER BY box_number')
    .pluck().all(userId);
}

// Browsing history uses listNumbers. Only choosing a destination or reserving a box uses this filter.
function availableNumbers(raw, userId) {
  return raw.prepare(`SELECT b.box_number FROM user_box_numbers b
    WHERE b.user_id=? AND b.manual_shipped_at IS NULL AND b.shipment_frozen=0
      AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.user_id=b.user_id AND s.box=b.box_number)
    ORDER BY b.box_number`).pluck().all(userId);
}

function nextNumber(raw, userId) {
  const max = raw.prepare('SELECT MAX(box_number) FROM user_box_numbers WHERE user_id=?').pluck().get(userId);
  return (max || 0) + 1;
}

function manualBoxes(raw, userId) {
  if (!Number.isSafeInteger(userId) || userId <= 0 ||
      !raw.prepare("SELECT 1 FROM users WHERE id=? AND role='user'").get(userId)) fail('请选择有效用户');
  const manual = raw.prepare(`SELECT box_number AS number, manual_shipped_at AS markedAt FROM user_box_numbers
    WHERE user_id=? AND manual_shipped_at IS NOT NULL ORDER BY box_number`).all(userId);
  return { userId, available: availableNumbers(raw,userId), manual };
}

function markManual(raw, { userId, boxes, undoAt }) {
  if (!Array.isArray(boxes) || !boxes.length || boxes.some(n => !Number.isSafeInteger(n) || n < 1) ||
      boxes.length !== new Set(boxes).size) fail('请选择有效箱号');
  return raw.transaction(() => {
    const current = manualBoxes(raw, userId);
    if (undoAt !== undefined) {
      if (boxes.length !== 1 || typeof undoAt !== 'string') fail('请选择一条手动发货记录');
      const result = raw.prepare(`UPDATE user_box_numbers SET manual_shipped_at=NULL
        WHERE user_id=? AND box_number=? AND manual_shipped_at=?`).run(userId, boxes[0], undoAt);
      if (!result.changes) fail('该手动发货记录已变化，请刷新', 409);
    } else {
      const available = new Set(current.available);
      const invalid = boxes.filter(n => !available.has(n));
      if (invalid.length) fail(`箱号 ${invalid.join('、')} 已冻结或不属于该用户，整批未标记，请刷新`, 409);
      const update = raw.prepare('UPDATE user_box_numbers SET manual_shipped_at=? WHERE user_id=? AND box_number=?');
      const time = new Date().toISOString();
      for (const n of boxes) update.run(time, userId, n);
    }
    return manualBoxes(raw, userId);
  }).immediate();
}

function orderOwner(raw, id) {
  const accountId = accountScope.accountId();
  const row = raw.prepare(`SELECT t.user_id, COALESCE(o.product_id, t.product_id) AS product_id
    FROM orders o JOIN tasks t ON t.id = o.task_id
    WHERE o.id = ? AND t.status = 'success' AND (? = 0 OR o.account_id = ?)`).get(id, accountId, accountId);
  if (!row?.user_id || !row.product_id) fail('未找到订单或订单用户', 404);
  return row;
}

function editBox(raw, id, input) {
  return raw.transaction(() => {
    const { user_id, product_id } = orderOwner(raw, id);
    if (input.userId !== user_id || input.productId !== product_id) fail('订单归属已变化，请刷新', 409);
    let number = input.boxNumber;
    if (number === 'new') {
      number = nextNumber(raw, user_id);
      if (!Number.isSafeInteger(number)) fail('箱号已达到上限');
      raw.prepare('INSERT INTO user_box_numbers(user_id, box_number) VALUES (?, ?)').run(user_id, number);
    } else if (number !== null && (!Number.isSafeInteger(number) ||
      !raw.prepare('SELECT 1 FROM user_box_numbers WHERE user_id = ? AND box_number = ?').get(user_id, number))) {
      fail('请选择该用户已有的箱号或新增箱号');
    } else if (number !== null && !availableNumbers(raw, user_id).includes(number)) {
      fail('该箱号已冻结，请重新选择', 409);
    }
    raw.prepare(`INSERT INTO user_packing_boxes(user_id, product_id, box_number) VALUES (?, ?, ?)
      ON CONFLICT(product_id) DO UPDATE SET user_id = excluded.user_id, box_number = excluded.box_number`)
      .run(user_id, product_id, number);
    return { boxNumber: number };
  }).immediate();
}

// Look up the owner again after the sheet request. Never trust a sheet username or overwrite an edit.
function addMissing(raw, candidates) {
  if (!candidates.length) return 0;
  return raw.transaction(() => {
    const eligible = raw.prepare(`SELECT t.user_id FROM orders o JOIN tasks t ON t.id = o.task_id
      WHERE o.id = ? AND COALESCE(o.product_id, t.product_id) = ? AND t.user_id = ?
        AND o.order_status = 'completed' AND t.status = 'success'
        AND NOT EXISTS (SELECT 1 FROM user_packing_boxes WHERE product_id = ?)`);
    const register = raw.prepare('INSERT OR IGNORE INTO user_box_numbers(user_id, box_number) VALUES (?, ?)');
    const insert = raw.prepare('INSERT INTO user_packing_boxes(user_id, product_id, box_number) VALUES (?, ?, ?)');
    let added = 0;
    for (const { order_id, product_id, user_id, boxNumber } of candidates) {
      if (!eligible.get(order_id, product_id, user_id, product_id)) continue;
      register.run(user_id, boxNumber);
      added += insert.run(user_id, product_id, boxNumber).changes;
    }
    return added;
  }).immediate();
}

async function receiptCandidates(db, jobs, numbers) {
  if (!numbers.size || !jobs.length) return;
  const orders = await db.getAll(`SELECT o.id AS order_id, o.bundle_group_id, t.product_id, t.user_id
    FROM orders o JOIN tasks t ON t.id = o.task_id
    WHERE o.order_status IN ('pending_receipt', 'bundle_completed') AND t.status = 'success'`);
  const groups = new Map();
  for (const row of orders) {
    const boxNumber = numbers.get(row.product_id.toLowerCase());
    if (boxNumber === null) console.warn('[Packing] 重复行箱号冲突', row.product_id);
    if (!boxNumber || !row.user_id) continue;
    const key = row.bundle_group_id || row.order_id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...row, boxNumber });
  }
  for (const job of jobs) {
    if (job.jobType !== 'confirm_receipt') continue;
    const entries = groups.get(job.bundleGroupId || job.orderId);
    if (entries) job.packingEntries = entries;
  }
}

function completeReceipt(raw, accountId, orderId, token, beforeRows) {
  const snapshot = raw.prepare(`SELECT c.entries FROM receipt_box_candidates c
    JOIN yahoo_work_claims w USING(account_id, kind, object_id)
    WHERE c.account_id = ? AND c.kind = 'confirm-receipt' AND c.object_id = ? AND w.token = ?`)
    .get(accountId, orderId, token);
  if (!snapshot) return;
  const changed = new Set(beforeRows.map(row => row.order_id));
  addMissing(raw, JSON.parse(snapshot.entries).filter(row => changed.has(row.order_id)));
}

module.exports = { listNumbers, availableNumbers, nextNumber, manualBoxes, markManual, orderOwner, editBox, receiptCandidates, completeReceipt };
