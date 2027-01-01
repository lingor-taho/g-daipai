const { listNumbers, availableNumbers } = require('./packing');

const countries = ['中国', '香港', '台湾', '澳门', '澳大利亚', '加拿大', '英国', '美国'];
const methods = ['EMS', '航空', '海运'];
const states = ['生成订单', '待打印', '已打印', '已发货'];

function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shipping_addresses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      info TEXT NOT NULL, preferred INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS shipping_default ON shipping_addresses(user_id) WHERE preferred=1;
    CREATE INDEX IF NOT EXISTS shipping_address_owner ON shipping_addresses(user_id,id);
    CREATE TABLE IF NOT EXISTS shipments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      request_key TEXT NOT NULL, address TEXT NOT NULL, method TEXT NOT NULL,
      box INTEGER, category TEXT NOT NULL, paid INTEGER NOT NULL, dispatch_date TEXT,
      remark TEXT NOT NULL DEFAULT '',
      status INTEGER NOT NULL DEFAULT 0 CHECK(status BETWEEN 0 AND 3),
      updated_at TEXT NOT NULL, tracking TEXT UNIQUE, pdf TEXT,
      UNIQUE(user_id,request_key), UNIQUE(user_id,box)
    );
    CREATE INDEX IF NOT EXISTS shipping_owner ON shipments(user_id,id);
    CREATE INDEX IF NOT EXISTS shipping_cleanup ON shipments(status,updated_at);
    CREATE TABLE IF NOT EXISTS shipping_items (
      shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, name TEXT NOT NULL, price INTEGER NOT NULL, qty INTEGER NOT NULL,
      PRIMARY KEY(shipment_id,position)
    );
    CREATE TABLE IF NOT EXISTS shipping_jobs (
      shipment_id INTEGER PRIMARY KEY REFERENCES shipments(id) ON DELETE CASCADE,
      stage TEXT NOT NULL DEFAULT 'queued', step TEXT, error TEXT, token TEXT,
      account_id INTEGER, instance TEXT, expires INTEGER
    );
    CREATE INDEX IF NOT EXISTS shipping_queue ON shipping_jobs(stage,shipment_id);
    CREATE TABLE IF NOT EXISTS shipping_file_removals (file TEXT PRIMARY KEY);
    CREATE TRIGGER IF NOT EXISTS shipping_deleted AFTER DELETE ON shipments WHEN OLD.pdf IS NOT NULL
      BEGIN INSERT OR IGNORE INTO shipping_file_removals VALUES(OLD.pdf); END;
  `);
}

function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { statusCode: status });
}
function id(value) {
  const n = Number(value);
  check(Number.isSafeInteger(n) && n > 0, '编号无效');
  return n;
}
function field(value, label, optional = false) {
  const s = typeof value === 'string' ? value.trim() : '';
  check((optional || s) && s.length <= 250 && !/[\x00-\x1f]/.test(s), label + '无效');
  return s;
}

// Calendar dates in Japan, independent of the server and browser time zones.
function dispatchDates(now = Date.now()) {
  return Array.from({ length: 7 }, (_, day) =>
    new Date(now + (9 + 24 * day) * 3600000).toISOString().slice(0, 10)
  );
}

function options(db, uid, staff = false) {
  const addresses = db
    .prepare('SELECT * FROM shipping_addresses WHERE user_id=? ORDER BY preferred DESC,id DESC')
    .all(uid)
    .map((row) => ({ ...JSON.parse(row.info), id: row.id, preferred: !!row.preferred }));
  const recent = db
    .prepare(
      `SELECT name,price,qty FROM (
    SELECT i.*,row_number() OVER(PARTITION BY i.name ORDER BY shipment_id DESC,position DESC) AS rn
    FROM shipments s JOIN shipping_items i ON s.id=i.shipment_id WHERE s.user_id=?
    ) WHERE rn=1 ORDER BY shipment_id DESC,position DESC LIMIT 10`
    )
    .all(uid);
  return {
    addresses, recent, countries, methods, states, boxes: availableNumbers(db, uid),
    ...(staff ? { dispatchDates: dispatchDates() } : {})
  };
}

function editAddress(db, uid, key, input) {
  const row = key && db.prepare('SELECT * FROM shipping_addresses WHERE id=? AND user_id=?').get(key, uid);
  if (key) check(row, '找不到地址', 404);
  if (!input) {
    db.prepare('DELETE FROM shipping_addresses WHERE id=?').run(key);
  } else {
    check(countries.includes(input.country), '请选择国家或地区');
    const info = JSON.stringify({
      label: field(input.label, '地址名称', true),
      name: field(input.name, '姓名'),
      country: input.country,
      line1: field(input.line1, '地址1', true),
      line2: field(input.line2, '地址2'),
      line3: field(input.line3, '地址3'),
      phone: field(input.phone, '电话')
    });
    if (input.preferred === true) db.prepare('UPDATE shipping_addresses SET preferred=0 WHERE user_id=?').run(uid);
    if (row)
      db.prepare('UPDATE shipping_addresses SET info=?,preferred=? WHERE id=?').run(
        info,
        Number(input.preferred === true || !!row.preferred),
        key
      );
    else
      key = db
        .prepare('INSERT INTO shipping_addresses(user_id,info,preferred) VALUES(?,?,?)')
        .run(uid, info, Number(input.preferred === true)).lastInsertRowid;
  }
  db.prepare(
    `UPDATE shipping_addresses SET preferred=1 WHERE id=(SELECT max(id) FROM shipping_addresses WHERE user_id=?)
    AND NOT EXISTS(SELECT 1 FROM shipping_addresses WHERE user_id=? AND preferred=1)`
  ).run(uid, uid);
  return { id: key };
}

function create(db, uid, input, staff = false) {
  const { requestKey, items, method, box } = input;
  check(typeof requestKey === 'string' && /^[a-zA-Z0-9-]{12,96}$/.test(requestKey), '提交标识无效');
  const existing = db.prepare('SELECT id FROM shipments WHERE request_key=? AND user_id=?').get(requestKey, uid);
  if (existing) return existing;
  const address = db
    .prepare('SELECT info FROM shipping_addresses WHERE id=? AND user_id=?')
    .get(id(input.addressId), uid);
  check(
    address && Object.entries(JSON.parse(address.info)).every(([k, v]) => input.address?.[k] === v),
    '地址已变更，请重新选择',
    409
  );
  check(methods.includes(method), '请选择物流方式');
  const remark = field(input.remark, '备注', true);
  // NULL preserves the original execution-time default for clients and existing orders.
  const dispatchDate = input.dispatchDate ?? null;
  if (dispatchDate !== null) {
    check(staff, '仅后台可指定发货日期', 403);
    check(dispatchDates().includes(dispatchDate), '发货日期须在日本时间今天起 7 天内，请重新选择');
  }
  if (box != null) {
    check(Number.isSafeInteger(box) && listNumbers(db, uid).includes(box), '请选择本人的箱号');
    check(availableNumbers(db, uid).includes(box), '该箱号已占用', 409);
  }
  check(Array.isArray(items) && items.length, '请添加申报物品');
  // Legacy NOT NULL columns: empty category and -1 mean unspecified. Only Japan Post supplies these values.
  const result = db
    .prepare(
      `INSERT INTO shipments(user_id,request_key,address,method,box,category,paid,dispatch_date,remark,updated_at)
    VALUES(?,?,?,?,?,'',-1,?,?,?)`
    )
    .run(uid, requestKey, address.info, method, box ?? null, dispatchDate, remark, new Date().toISOString());
  const key = result.lastInsertRowid;
  const insert = db.prepare('INSERT INTO shipping_items VALUES (?,?,?,?,?)');
  let total = 0;
  items.forEach((item, index) => {
    const { name, price, qty } = item || {};
    check(Number.isSafeInteger(price) && price > 0 && Number.isSafeInteger(qty) && qty > 0, '单价和数量须为正整数');
    total += price * qty;
    check(Number.isSafeInteger(total), '合计金额过大');
    insert.run(key, index, field(name, '物品名称'), price, qty);
  });
  db.prepare('INSERT INTO shipping_jobs(shipment_id) VALUES(?)').run(key);
  return { id: key };
}

function itemsFor(db, key) {
  return db.prepare('SELECT name,price,qty FROM shipping_items WHERE shipment_id=? ORDER BY position').all(key);
}

function list(db, uid, query, staff) {
  const args = [],
    where = [];
  function filter(sql, value) {
    where.push(sql);
    args.push(value);
  }
  if (uid) filter('s.user_id=?', uid);
  if (query.status) filter('s.status=?', Number(query.status));
  if (query.box) filter('s.box=?', id(query.box));
  if (query.tracking) filter('instr(s.tracking,?)>0', field(query.tracking, '物流单号'));
  if (staff && query.username) filter('instr(u.username,?)>0', field(query.username, '用户名'));
  const from = `FROM shipments s JOIN users u ON s.user_id=u.id LEFT JOIN shipping_jobs j ON j.shipment_id=s.id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
  const total = db
    .prepare('SELECT count(*) ' + from)
    .pluck()
    .get(...args);
  const rows = db
    .prepare(
      `SELECT s.id,s.address,s.method,s.box,s.remark,s.status,s.updated_at,s.tracking,s.pdf
    ${staff ? ',s.user_id,u.username,s.dispatch_date,j.stage,j.step,j.error,j.expires' : ''}
    ${from} ORDER BY s.id DESC LIMIT 30 OFFSET ?`
    )
    .all(...args, (id(query.page || 1) - 1) * 30);
  return {
    total,
    states,
    rows: rows.map((row) => ({ ...row, address: JSON.parse(row.address), items: itemsFor(db, row.id) }))
  };
}

function advance(db, { ids, status }) {
  check([2, 3].includes(status) && Array.isArray(ids) && ids.length, '请选择发货单及目标状态');
  const update = db.prepare('UPDATE shipments SET status=?,updated_at=? WHERE id=? AND status=?');
  const now = new Date().toISOString();
  for (const key of new Set(ids.map(id))) {
    check(update.run(status, now, key, status - 1).changes, '发货单 #' + key + ' 状态已变化，整批未更新', 409);
  }
  return { success: true };
}

function getShipment(db, uid, key) {
  const row = db.prepare('SELECT * FROM shipments WHERE id=? AND (? IS NULL OR user_id=?)').get(key, uid, uid);
  check(row, '发货单不存在', 404);
  return row;
}
function remove(db, uid, key) {
  const row = getShipment(db, uid, key);
  check(row.status < (uid ? 2 : 3), '当前状态不能删除', 409);
  db.prepare('DELETE FROM shipments WHERE id=?').run(key);
  return { success: true };
}
module.exports = {
  ensureSchema,
  dispatchDates,
  id,
  check,
  options,
  editAddress,
  create,
  itemsFor,
  list,
  advance,
  getShipment,
  remove
};
