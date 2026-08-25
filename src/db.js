'use strict';

/**
 * 数据库封装：基于 Node.js 内置的 node:sqlite（实验特性，Node >= 22.5）。
 * 负责打开连接、建表、并对外暴露单例连接。
 */

const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// 数据库文件路径：默认放在项目根目录 data/handoff.db，可用环境变量覆盖。
const DB_PATH =
  process.env.HANDOFF_DB_PATH ||
  path.join(__dirname, '..', 'data', 'handoff.db');

// 建表语句集中在这里，init-db.js 与 server.js 复用同一份 schema。
const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 班次：一次值班周期
CREATE TABLE IF NOT EXISTS shifts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL,          -- 例如 "2026-08-25 白班"
  operator     TEXT    NOT NULL,          -- 当班负责人
  status       TEXT    NOT NULL DEFAULT 'active', -- active / closed
  started_at   TEXT    NOT NULL,
  closed_at    TEXT
);

-- 交接事项
CREATE TABLE IF NOT EXISTS handoff_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id     INTEGER NOT NULL REFERENCES shifts(id),
  title        TEXT    NOT NULL,
  description  TEXT,
  area         TEXT    NOT NULL,          -- 所属区域
  priority     TEXT    NOT NULL,          -- low / medium / high / critical
  status       TEXT    NOT NULL DEFAULT 'open', -- open/in_progress/blocked/done/cancelled
  reporter     TEXT    NOT NULL,          -- 提出人
  assignee     TEXT,                      -- 接收人/处理人
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL
);

-- 事项处理记录（审计轨迹）：每次状态流转或进展都追加一条
CREATE TABLE IF NOT EXISTS item_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id      INTEGER NOT NULL REFERENCES handoff_items(id),
  event_type   TEXT    NOT NULL,          -- created/progress/blocked/done/cancelled/reassigned
  from_status  TEXT,
  to_status    TEXT,
  note         TEXT,
  actor        TEXT,                      -- 操作人
  created_at   TEXT    NOT NULL
);

-- 交接摘要：把一批未完成事项打包给下一班
CREATE TABLE IF NOT EXISTS handoff_summaries (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id       INTEGER NOT NULL REFERENCES shifts(id),
  from_operator  TEXT    NOT NULL,        -- 交班人
  to_operator    TEXT    NOT NULL,        -- 接班人
  notes          TEXT,                    -- 交接备注
  status         TEXT    NOT NULL DEFAULT 'pending', -- pending / confirmed
  created_at     TEXT    NOT NULL,
  confirmed_at   TEXT,                     -- 接收人确认时间
  confirmed_by   TEXT
);

-- 摘要与事项的关联（多对多）：记录打包时事项的快照状态
CREATE TABLE IF NOT EXISTS summary_items (
  summary_id      INTEGER NOT NULL REFERENCES handoff_summaries(id),
  item_id         INTEGER NOT NULL REFERENCES handoff_items(id),
  snapshot_status TEXT    NOT NULL,       -- 打包那一刻事项的状态
  PRIMARY KEY (summary_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_items_status   ON handoff_items(status);
CREATE INDEX IF NOT EXISTS idx_items_area      ON handoff_items(area);
CREATE INDEX IF NOT EXISTS idx_items_priority  ON handoff_items(priority);
CREATE INDEX IF NOT EXISTS idx_events_item     ON item_events(item_id);
`;

let db = null;

/**
 * 获取（并在首次调用时初始化）数据库连接。
 * 会确保 data 目录存在，并执行建表语句（幂等）。
 */
function getDb() {
  if (db) return db;

  const fs = require('node:fs');
  const dir = path.dirname(DB_PATH);
  fs.mkdirSync(dir, { recursive: true });

  db = new DatabaseSync(DB_PATH);
  db.exec(SCHEMA);
  return db;
}

module.exports = { getDb, DB_PATH, SCHEMA };
