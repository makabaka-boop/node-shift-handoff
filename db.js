const Database = require('better-sqlite3');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const DB_PATH = path.join(__dirname, 'shift-handoff.db');

let db;

function getDb() {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initSchema();
  }
  return db;
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shifts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      start_time DATETIME NOT NULL,
      end_time DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      shift_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      area TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'medium',
      status TEXT NOT NULL DEFAULT 'open',
      proposer TEXT NOT NULL,
      receiver TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (shift_id) REFERENCES shifts(id)
    );

    CREATE TABLE IF NOT EXISTS item_history (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      action TEXT NOT NULL,
      from_status TEXT,
      to_status TEXT,
      comment TEXT,
      operator TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (item_id) REFERENCES items(id)
    );

    CREATE TABLE IF NOT EXISTS handoff_summaries (
      id TEXT PRIMARY KEY,
      from_shift_id TEXT NOT NULL,
      to_shift_id TEXT,
      proposer TEXT NOT NULL,
      receiver TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      confirmed_at DATETIME,
      notes TEXT,
      item_count INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (from_shift_id) REFERENCES shifts(id),
      FOREIGN KEY (to_shift_id) REFERENCES shifts(id)
    );

    CREATE TABLE IF NOT EXISTS summary_items (
      id TEXT PRIMARY KEY,
      summary_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      FOREIGN KEY (summary_id) REFERENCES handoff_summaries(id),
      FOREIGN KEY (item_id) REFERENCES items(id),
      UNIQUE(summary_id, item_id)
    );

    CREATE INDEX IF NOT EXISTS idx_items_shift ON items(shift_id);
    CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
    CREATE INDEX IF NOT EXISTS idx_items_area ON items(area);
    CREATE INDEX IF NOT EXISTS idx_items_priority ON items(priority);
    CREATE INDEX IF NOT EXISTS idx_item_history_item ON item_history(item_id);
    CREATE INDEX IF NOT EXISTS idx_summary_items_summary ON summary_items(summary_id);
    CREATE INDEX IF NOT EXISTS idx_summary_items_item ON summary_items(item_id);
  `);
}

function resetDb() {
  if (db) {
    db.close();
    db = null;
  }
  const fs = require('fs');
  if (fs.existsSync(DB_PATH)) {
    fs.unlinkSync(DB_PATH);
  }
  return getDb();
}

module.exports = {
  getDb,
  resetDb,
  DB_PATH,
  uuidv4
};
