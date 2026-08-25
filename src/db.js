'use strict';

const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'handoff.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS shifts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  team       TEXT,
  leader     TEXT    NOT NULL,
  started_at TEXT    NOT NULL,
  ended_at   TEXT,
  created_at TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id    INTEGER NOT NULL REFERENCES shifts(id),
  title       TEXT    NOT NULL,
  description TEXT,
  area        TEXT    NOT NULL,
  priority    TEXT    NOT NULL CHECK (priority IN ('low','medium','high','urgent')),
  status      TEXT    NOT NULL DEFAULT 'open'
                          CHECK (status IN ('open','in_progress','blocked','done','cancelled')),
  raised_by   TEXT    NOT NULL,
  assignee    TEXT,
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_shift  ON items(shift_id);
CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
CREATE INDEX IF NOT EXISTS idx_items_area   ON items(area);

CREATE TABLE IF NOT EXISTS item_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id     INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  event_type  TEXT    NOT NULL,
  from_status TEXT,
  to_status   TEXT,
  note        TEXT,
  operator    TEXT    NOT NULL,
  created_at  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_item_events_item ON item_events(item_id);

CREATE TABLE IF NOT EXISTS handoffs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  from_shift_id INTEGER REFERENCES shifts(id),
  to_shift_id   INTEGER REFERENCES shifts(id),
  handover_by   TEXT    NOT NULL,
  receiver      TEXT    NOT NULL,
  summary       TEXT,
  status        TEXT    NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending','confirmed')),
  confirm_token TEXT,
  item_count    INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT    NOT NULL,
  confirmed_at  TEXT,
  confirm_note  TEXT
);

CREATE TABLE IF NOT EXISTS handoff_items (
  handoff_id      INTEGER NOT NULL REFERENCES handoffs(id) ON DELETE CASCADE,
  item_id         INTEGER NOT NULL REFERENCES items(id),
  snapshot_status TEXT    NOT NULL,
  PRIMARY KEY (handoff_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_handoff_items_item ON handoff_items(item_id);
`;

db.exec(SCHEMA);

// 轻量迁移：为旧库补充 confirm_token 列，并回填待确认摘要的凭证
function migrate() {
  const cols = db.prepare('PRAGMA table_info(handoffs)').all().map((c) => c.name);
  if (!cols.includes('confirm_token')) {
    db.exec('ALTER TABLE handoffs ADD COLUMN confirm_token TEXT');
  }
  const missing = db.prepare(
    "SELECT id FROM handoffs WHERE status = 'pending' AND confirm_token IS NULL"
  ).all();
  const upd = db.prepare('UPDATE handoffs SET confirm_token = ? WHERE id = ?');
  for (const row of missing) {
    upd.run(crypto.randomBytes(16).toString('hex'), row.id);
  }
}
migrate();

module.exports = { db, DB_PATH };
