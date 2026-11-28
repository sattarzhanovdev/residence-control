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

    CREATE INDEX IF NOT EXISTS idx_jobs_due ON sync_jobs(state, next_at);
    CREATE INDEX IF NOT EXISTS idx_inv_res ON invoices(resident_id, status);
  `);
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
