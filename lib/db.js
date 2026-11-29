// База данных жителей, счетов и платежей — встроенная SQLite (node:sqlite), без сторонних библиотек.
const { DatabaseSync } = require('node:sqlite');
const path = require('path');

function openDb(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'residence.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS residents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_no TEXT UNIQUE NOT NULL,          -- номер на домофонах (наш диапазон 77…)
      name TEXT NOT NULL,
      phone TEXT UNIQUE,                          -- логин в приложении, формат +996XXXXXXXXX
      entrance INTEGER NOT NULL,                  -- номер подъезда
      apartment TEXT,
      floor INTEGER,
      pin TEXT,                                   -- код на панели домофона (4–8 цифр)
      valid_from TEXT,
      valid_to TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      deleted INTEGER NOT NULL DEFAULT 0,         -- помечен на удаление, пока домофоны не очищены
      face_ver INTEGER NOT NULL DEFAULT 0,        -- версия фото лица (0 — нет)
      pass_hash TEXT, pass_salt TEXT,             -- пароль / код входа в приложение
      code_issued_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS cards (
      card_no TEXT PRIMARY KEY,
      resident_id INTEGER NOT NULL REFERENCES residents(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Что должно быть записано на каждом домофоне: одна строка на пару «житель — домофон»
    CREATE TABLE IF NOT EXISTS sync_jobs (
      resident_id INTEGER NOT NULL REFERENCES residents(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      op TEXT NOT NULL,                           -- upsert | delete
      state TEXT NOT NULL,                        -- pending | ok | error | conflict
      attempts INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER NOT NULL DEFAULT 0,
      synced_face_ver INTEGER NOT NULL DEFAULT 0,
      ever_ok INTEGER NOT NULL DEFAULT 0,         -- хоть раз успешно записали (значит, запись на домофоне наша)
      last_error TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (resident_id, device_id)
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT UNIQUE,
      resident_id INTEGER NOT NULL REFERENCES residents(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      amount INTEGER NOT NULL,                    -- в тыйынах (1 сом = 100)
      period TEXT,
      due_date TEXT,
      status TEXT NOT NULL DEFAULT 'unpaid',      -- unpaid | paid | cancelled
      paid_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,                     -- demo | mbank | manual
      status TEXT NOT NULL,                       -- pending | succeeded | failed | cancelled
      amount INTEGER NOT NULL,
      external_id TEXT,
      raw TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_sessions (
      hash TEXT PRIMARY KEY,
      resident_id INTEGER NOT NULL REFERENCES residents(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS door_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      resident_id INTEGER REFERENCES residents(id) ON DELETE SET NULL,
      device_id TEXT,
      ok INTEGER NOT NULL,
      error TEXT,
      at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- push-уведомления о звонке: токены телефонов жителей (приложение Android/iOS)
    CREATE TABLE IF NOT EXISTS push_tokens (
      token TEXT PRIMARY KEY,
      resident_id INTEGER NOT NULL REFERENCES residents(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,                     -- android | ios | ios-voip
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Выставление счёта: одна запись на «выставить всем / подъезду / жителю», внутри — счета жителей
    CREATE TABLE IF NOT EXISTS invoice_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      amount INTEGER NOT NULL,                    -- сумма одного счёта, в тыйынах
      period TEXT,
      due_date TEXT,
      target TEXT NOT NULL,                       -- all | entrance | resident | group (старые счета)
      entrance INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_due ON sync_jobs(state, next_at);
    CREATE INDEX IF NOT EXISTS idx_inv_res ON invoices(resident_id, status);
  `);
  // миграции существующих баз: новые столбцы добавляем, если их ещё нет
  const has = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  if (!has('cards', 'label')) db.exec('ALTER TABLE cards ADD COLUMN label TEXT');           // название чипа от жителя
  if (!has('door_log', 'action')) db.exec("ALTER TABLE door_log ADD COLUMN action TEXT");   // что сделал житель в приложении
  if (!has('invoices', 'batch_id')) db.exec('ALTER TABLE invoices ADD COLUMN batch_id INTEGER REFERENCES invoice_batches(id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_inv_batch ON invoices(batch_id)');
  // Старые счета без выставления: объединяем выставленные одной операцией (те же назначение, сумма, период, срок и время)
  const orphans = db.prepare(`SELECT title, amount, period, due_date, created_at, COUNT(*) n, MIN(resident_id) rid FROM invoices
    WHERE batch_id IS NULL GROUP BY title, amount, ifnull(period, ''), ifnull(due_date, ''), created_at ORDER BY MIN(id)`).all();
  if (orphans.length) {
    const ins = db.prepare('INSERT INTO invoice_batches(title, amount, period, due_date, target, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    const upd = db.prepare(`UPDATE invoices SET batch_id = ? WHERE batch_id IS NULL AND title = ? AND amount = ?
      AND ifnull(period, '') = ifnull(?, '') AND ifnull(due_date, '') = ifnull(?, '') AND created_at = ?`);
    db.exec('BEGIN');
    try {
      for (const o of orphans) {
        const bid = ins.run(o.title, o.amount, o.period, o.due_date, o.n > 1 ? 'group' : 'resident', o.created_at).lastInsertRowid;
        upd.run(bid, o.title, o.amount, o.period, o.due_date, o.created_at);
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  return db;
}

// Небольшие удобства поверх prepare()
function helpers(db) {
  const cache = new Map();
  const stmt = (sql) => { if (!cache.has(sql)) cache.set(sql, db.prepare(sql)); return cache.get(sql); };
  return {
    all: (sql, ...a) => stmt(sql).all(...a),
    get: (sql, ...a) => stmt(sql).get(...a),
    run: (sql, ...a) => stmt(sql).run(...a),
    tx(fn) {
      db.exec('BEGIN');
      try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

module.exports = { openDb, helpers };
