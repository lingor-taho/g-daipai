const Database = require('better-sqlite3');
const path = require('path');
const config = require('../../config');
const {
  backfillProductsFromExistingData,
  backfillOrderProductIds
} = require('../services/productRepository');

const dbPath = config.databaseUrl.replace('sqlite:', '').replace('//', '');
const db = new Database(path.isAbsolute(dbPath) ? dbPath : path.join(process.cwd(), dbPath));
// Persisted account guards are already active when an upgraded database opens.
db.function('current_yahoo_account',()=>require('../services/yahooAccountContext').accountId());

// 启用外键约束
db.pragma('foreign_keys = ON');

function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some(col => col.name === column)) {
    db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
  }
}

function quoteIdentifier(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function repairStaleTaskForeignKeyReferences() {
  const staleTable = 'tasks__product_url_not_null_old';
  const tables = db.prepare(
    `SELECT name, sql
     FROM sqlite_master
     WHERE type = 'table'
       AND sql LIKE ?`
  ).all(`%${staleTable}%`);
  if (!tables.length) return;

  const previousForeignKeys = db.pragma('foreign_keys', { simple: true });
  const previousLegacyAlterTable = db.pragma('legacy_alter_table', { simple: true });
  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  const repair = db.transaction(() => {
    for (const table of tables) {
      const tableName = table.name;
      const tempName = `${tableName}__task_fk_repair`;
      db.prepare(`DROP TABLE IF EXISTS ${quoteIdentifier(tempName)}`).run();
      const createSql = String(table.sql || '')
        .replace(new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:"${tableName}"|\\[${tableName}\\]|\\\`${tableName}\\\`|${tableName})`, 'i'), `CREATE TABLE ${quoteIdentifier(tempName)}`)
        .replace(new RegExp(`REFERENCES\\s+"?${staleTable}"?\\s*\\(`, 'gi'), 'REFERENCES tasks(');
      const columns = db.prepare(`PRAGMA table_info(${quoteIdentifier(tableName)})`).all().map(col => col.name);
      const dependentSql = db.prepare(
        `SELECT type, name, sql
         FROM sqlite_master
         WHERE tbl_name = ?
           AND type IN ('index', 'trigger')
           AND sql IS NOT NULL`
      ).all(tableName);
      db.prepare(createSql).run();
      const columnList = columns.map(quoteIdentifier).join(', ');
      db.prepare(`INSERT INTO ${quoteIdentifier(tempName)} (${columnList}) SELECT ${columnList} FROM ${quoteIdentifier(tableName)}`).run();
      db.prepare(`DROP TABLE ${quoteIdentifier(tableName)}`).run();
      db.prepare(`ALTER TABLE ${quoteIdentifier(tempName)} RENAME TO ${quoteIdentifier(tableName)}`).run();
      for (const item of dependentSql) {
        db.prepare(item.sql).run();
      }
      const sequence = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'").get();
      if (sequence && columns.includes('id')) {
        const maxId = db.prepare(`SELECT COALESCE(MAX(id), 0) AS max_id FROM ${quoteIdentifier(tableName)}`).get().max_id || 0;
        db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(tableName);
        db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(tableName, maxId);
      }
    }
  });
  try {
    repair();
  } finally {
    db.pragma(`legacy_alter_table = ${previousLegacyAlterTable ? 'ON' : 'OFF'}`);
    db.pragma(`foreign_keys = ${previousForeignKeys ? 'ON' : 'OFF'}`);
  }
}

ensureColumn('tasks', 'bid_mode', "VARCHAR(32) DEFAULT 'bid'");
ensureColumn('tasks', 'user_max_price', 'INTEGER');
ensureColumn('tasks', 'multi_bid_increment', 'INTEGER');
ensureColumn('tasks', 'client_request_id', 'VARCHAR(128)');
ensureColumn('tasks', 'pending_followup_max_price', 'INTEGER');
ensureColumn('tasks', 'force_orders_resync', 'INTEGER DEFAULT 0');
ensureColumn('tasks', 'buyout_auto_paid', 'INTEGER DEFAULT 0');
ensureColumn('tasks', 'fleamarket_confirmed_item_price', 'INTEGER');
ensureColumn('orders', 'product_id', 'VARCHAR(32)');
ensureColumn('orders', 'won_at', 'DATETIME');
ensureColumn('orders', 'won_time_text', 'VARCHAR(64)');
ensureColumn('orders', 'bank_fee_jpy', 'INTEGER');
ensureColumn('orders', 'handling_fee_cny', 'DECIMAL(10,2)');
ensureColumn('orders', 'large_amount_fee_cny', 'DECIMAL(10,2)');
ensureColumn('orders', 'large_amount_fee_applied', 'INTEGER');
ensureColumn('orders', 'tax_included_final_price', 'INTEGER');
ensureColumn('orders', 'has_user_finance_override', 'INTEGER');
ensureColumn('orders', 'settled_at', 'DATETIME');
ensureColumn('orders', 'updated_at', 'DATETIME');
ensureColumn('orders', 'paused_at', 'DATETIME');
db.prepare("UPDATE orders SET updated_at = COALESCE(updated_at, created_at, CURRENT_TIMESTAMP) WHERE updated_at IS NULL").run();
ensureColumn('orders', 'bundle_shipping_fee_text', 'VARCHAR(64)');
ensureColumn('orders', 'payment_shipping_mode', 'VARCHAR(32)');
ensureColumn('orders', 'payment_shipping_fee_jpy', 'INTEGER');
ensureColumn('orders', 'transaction_url', 'TEXT');
ensureColumn('orders', 'bundle_group_id', 'VARCHAR(64)');
ensureColumn('orders', 'transaction_started_at', 'DATETIME');
ensureColumn('orders', 'transaction_start_error', 'TEXT');
ensureColumn('orders', 'shipping_company', 'VARCHAR(128)');
ensureColumn('orders', 'google_sheet_appended_at', 'DATETIME');
ensureColumn('orders', 'tracking_rescan_requested', 'INTEGER DEFAULT 0');
ensureColumn('orders', 'order_remark', 'TEXT');
ensureColumn('orders', 'user_remark', 'TEXT');
ensureColumn('orders', 'user_remark_updated_at', 'DATETIME');
ensureColumn('orders', 'user_deleted_at', 'DATETIME');
ensureColumn('users', 'user_level', 'INTEGER DEFAULT 1');
ensureColumn('users', 'parent_user_id', 'INTEGER');
ensureColumn('users', 'bid_strategy_scope', "VARCHAR(32) DEFAULT 'all'");

db.prepare(`
  CREATE TABLE IF NOT EXISTS products (
    product_id VARCHAR(32) PRIMARY KEY,
    product_url TEXT,
    product_title VARCHAR(512),
    product_image_url TEXT,
    current_price INTEGER,
    buyout_price INTEGER,
    bid_count INTEGER DEFAULT 0,
    tax_type VARCHAR(32) DEFAULT 'tax_zero',
    product_type VARCHAR(32) DEFAULT 'normal',
    shipping_fee_text VARCHAR(64),
    end_time DATETIME,
    last_fetched_at DATETIME,
    last_scanned_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`).run();

ensureColumn('products', 'auction_history_html', 'TEXT');
ensureColumn('products', 'auction_history_data', 'TEXT');

db.prepare(`
  CREATE INDEX IF NOT EXISTS idx_products_end_time
  ON products(end_time)
`).run();

db.prepare(`
  CREATE INDEX IF NOT EXISTS idx_orders_product_id
  ON orders(product_id)
`).run();

const duplicateOrderProducts = db.prepare(`
  SELECT product_id, COUNT(*) AS count
  FROM orders
  WHERE product_id IS NOT NULL
    AND TRIM(product_id) <> ''
  GROUP BY product_id
  HAVING COUNT(*) > 1
  LIMIT 1
`).get();

if (duplicateOrderProducts) {
  console.warn(
    `[DB] Skipped idx_orders_unique_product_id because duplicate order product exists: ${duplicateOrderProducts.product_id}`
  );
} else {
  db.prepare(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_unique_product_id
    ON orders(product_id)
    WHERE product_id IS NOT NULL AND TRIM(product_id) <> ''
  `).run();
}

db.prepare(`
  CREATE INDEX IF NOT EXISTS idx_orders_task_id
  ON orders(task_id)
`).run();

db.prepare(`
  CREATE INDEX IF NOT EXISTS idx_tasks_user_status
  ON tasks(user_id, status)
`).run();

db.prepare(`
  CREATE INDEX IF NOT EXISTS idx_tasks_user_product_created
  ON tasks(user_id, product_id, created_at, id)
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS plugin_diagnostics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type VARCHAR(64),
    level VARCHAR(16) DEFAULT 'info',
    product_id VARCHAR(32),
    order_id INTEGER,
    action VARCHAR(64),
    method VARCHAR(64),
    message TEXT,
    diagnostics TEXT,
    url TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`).run();

db.prepare(`
  CREATE INDEX IF NOT EXISTS idx_plugin_diagnostics_product_created
  ON plugin_diagnostics(product_id, created_at)
`).run();

db.prepare(`
  CREATE INDEX IF NOT EXISTS idx_plugin_diagnostics_created
  ON plugin_diagnostics(created_at)
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS yahoo_trade_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL UNIQUE,
    product_id VARCHAR(32),
    message_html TEXT,
    fetch_status VARCHAR(32) DEFAULT 'idle',
    fetch_requested_at DATETIME,
    fetch_started_at DATETIME,
    fetch_error TEXT,
    send_status VARCHAR(32) DEFAULT 'idle',
    send_text TEXT,
    send_requested_at DATETIME,
    send_started_at DATETIME,
    send_error TEXT,
    last_message_sent_at DATETIME,
    updated_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
  )
`).run();

db.prepare(`
  CREATE INDEX IF NOT EXISTS idx_yahoo_trade_messages_status
  ON yahoo_trade_messages(fetch_status, send_status, updated_at)
`).run();

db.prepare(`
  CREATE INDEX IF NOT EXISTS idx_yahoo_trade_messages_product
  ON yahoo_trade_messages(product_id, updated_at)
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS bidding_items (
    product_id VARCHAR(32) PRIMARY KEY,
    product_url TEXT,
    product_title VARCHAR(512),
    product_image_url TEXT,
    current_price INTEGER,
    remaining_time_text VARCHAR(32),
    status VARCHAR(32) NOT NULL,
    synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`).run();

ensureColumn('bidding_items', 'remaining_time_text', 'VARCHAR(32)');

const startupBackfillDb = {
  query(text, params) {
    const stmt = db.prepare(text);
    const result = params ? stmt.run(...params) : stmt.run();
    return { rows: [], rowCount: result.changes };
  }
};

backfillProductsFromExistingData(startupBackfillDb);
backfillOrderProductIds(startupBackfillDb);

db.prepare(`
  CREATE TABLE IF NOT EXISTS data_cleanup_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_type VARCHAR(32) NOT NULL,
    cleanup_scope VARCHAR(16) NOT NULL DEFAULT 'data',
    local_date VARCHAR(10),
    retention_days INTEGER NOT NULL,
    cutoff_at DATETIME,
    task_count INTEGER DEFAULT 0,
    bid_log_count INTEGER DEFAULT 0,
    order_count INTEGER DEFAULT 0,
    bidding_item_count INTEGER DEFAULT 0,
    cache_count INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`).run();
ensureColumn('data_cleanup_logs', 'cleanup_scope', "VARCHAR(16) NOT NULL DEFAULT 'data'");
ensureColumn('data_cleanup_logs', 'cache_count', 'INTEGER NOT NULL DEFAULT 0');

db.prepare(`
  CREATE TABLE IF NOT EXISTS user_finance_overrides (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE,
    rate_adjustment DECIMAL(10,4),
    bank_fee_jpy INTEGER,
    handling_fee_cny DECIMAL(10,2),
    large_amount_fee_cny DECIMAL(10,2),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS user_client_rate_overrides (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE,
    rate_adjustment DECIMAL(10,4) NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS user_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    token_id VARCHAR(64) NOT NULL UNIQUE,
    username VARCHAR(64),
    role VARCHAR(32) DEFAULT 'user',
    user_level INTEGER DEFAULT 1,
    login_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL,
    user_agent TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )
`).run();

db.prepare(`
  CREATE INDEX IF NOT EXISTS idx_user_sessions_expires
  ON user_sessions(expires_at)
`).run();

db.prepare(`
  CREATE INDEX IF NOT EXISTS idx_user_sessions_user
  ON user_sessions(user_id, expires_at)
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS order_status_change_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL,
    product_id VARCHAR(32),
    old_status VARCHAR(32),
    new_status VARCHAR(32),
    source VARCHAR(64) NOT NULL,
    metadata TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
  )
`).run();

db.prepare(`
  CREATE INDEX IF NOT EXISTS idx_order_status_change_logs_order
  ON order_status_change_logs(order_id, created_at)
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS manual_order_import_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    start_date VARCHAR(10) NOT NULL,
    end_date VARCHAR(10) NOT NULL,
    max_pages INTEGER DEFAULT 10,
    status VARCHAR(32) DEFAULT 'requested',
    error_msg TEXT,
    scanned_pages INTEGER DEFAULT 0,
    scanned_count INTEGER DEFAULT 0,
    candidate_count INTEGER DEFAULT 0,
    skipped_existing_count INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    scanned_at DATETIME,
    confirmed_at DATETIME
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS manual_order_import_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL,
    product_id VARCHAR(32) NOT NULL,
    product_url TEXT,
    product_title VARCHAR(512),
    product_image_url TEXT,
    final_price INTEGER,
    won_at DATETIME,
    won_time_text VARCHAR(64),
    transaction_url TEXT,
    shipping_fee_text VARCHAR(64),
    tax_type VARCHAR(32) DEFAULT 'tax_zero',
    product_type VARCHAR(32) DEFAULT 'normal',
    assigned_user_id INTEGER,
    status VARCHAR(32) DEFAULT 'pending_user',
    task_id INTEGER,
    order_id INTEGER,
    error_msg TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (batch_id) REFERENCES manual_order_import_batches(id) ON DELETE CASCADE,
    FOREIGN KEY (assigned_user_id) REFERENCES users(id),
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL
  )
`).run();

db.prepare(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_manual_order_import_items_batch_product
  ON manual_order_import_items(batch_id, product_id)
`).run();

repairStaleTaskForeignKeyReferences();
const orderAuditSchemaRepair = require('../services/orderAuditSchema').repairStaleOrderAuditForeignKey(db);
if (orderAuditSchemaRepair.repaired) {
  console.log(`[DB] Repaired stale order audit foreign key; backup: ${orderAuditSchemaRepair.backupPath || 'in-memory database'}`);
}

require('../services/batchTaskQueue').ensureBatchTaskQueueSchema(db);

const yahooAccounts = require('../services/yahooAccounts');
const yahooAccountContext = require('../services/yahooAccountContext');
yahooAccounts.ensureSchema(db);
db.exec(`
-- 箱号按用户永久保留，取消装箱不解除发货冻结。
CREATE TABLE IF NOT EXISTS user_box_numbers (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  box_number INTEGER NOT NULL CHECK (box_number > 0),
  PRIMARY KEY (user_id, box_number)
);

CREATE TABLE IF NOT EXISTS user_packing_boxes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id TEXT PRIMARY KEY NOT NULL,
  box_number INTEGER, -- NULL 表示已手工取消，补录跳过
  FOREIGN KEY (user_id, box_number) REFERENCES user_box_numbers(user_id, box_number)
);
CREATE INDEX IF NOT EXISTS idx_packing_user_box ON user_packing_boxes(user_id, box_number);
CREATE TRIGGER IF NOT EXISTS remove_order_packing AFTER DELETE ON orders
BEGIN
  DELETE FROM user_packing_boxes WHERE product_id = COALESCE(OLD.product_id,
    (SELECT product_id FROM tasks WHERE id = OLD.task_id));
END;

-- 仅在本轮确认收货领取有效时保存对应商品的表格读数。
CREATE TABLE IF NOT EXISTS receipt_box_candidates (
  account_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind = 'confirm-receipt'),
  object_id INTEGER NOT NULL,
  entries TEXT NOT NULL,
  PRIMARY KEY (account_id, kind, object_id),
  FOREIGN KEY (account_id, kind, object_id)
    REFERENCES yahoo_work_claims(account_id, kind, object_id) ON DELETE CASCADE
);
`);
db.transaction(() => {
  ensureColumn('user_box_numbers', 'manual_shipped_at', 'TEXT');
  ensureColumn('user_box_numbers', 'shipment_frozen', 'INTEGER NOT NULL DEFAULT 0');
  require('../services/shipping').ensureSchema(db);
  ensureColumn('shipments', 'dispatch_date', 'TEXT');
  ensureColumn('shipments', 'remark', "TEXT NOT NULL DEFAULT ''");
}).immediate();
function decorateAccount(row) {
  if(!row || !row.account_id) return row;
  const a=db.prepare('SELECT account_name,yahoo_id FROM yahoo_accounts WHERE id=?').get(row.account_id);
  return {...row,execution_account_name:a?.account_name || '',execution_yahoo_id:a?.yahoo_id || ''};
}
function accountQuery(text, params) {
  const primary = db.prepare('SELECT id FROM yahoo_accounts WHERE is_primary=1').get();
  return yahooAccountContext.prepareQuery(text, params, primary?.id || 0);
}

module.exports = {
  db,
  async query(text, params) {
    const scoped = accountQuery(text, params);
    const stmt = db.prepare(scoped.sql);
    const result = scoped.params ? stmt.run(...scoped.params) : stmt.run();
    return { rows: [], rowCount: result.changes };
  },
  async getOne(text, params) {
    const scoped = accountQuery(text, params);
    const stmt = db.prepare(scoped.sql);
    return decorateAccount(scoped.restore(scoped.params ? stmt.get(...scoped.params) : stmt.get()));
  },
  async getAll(text, params) {
    const scoped = accountQuery(text, params);
    const stmt = db.prepare(scoped.sql);
    return (scoped.params ? stmt.all(...scoped.params) : stmt.all()).map(scoped.restore).map(decorateAccount);
  },
  raw: db
};
