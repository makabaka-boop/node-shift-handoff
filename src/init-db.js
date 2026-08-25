'use strict';

/**
 * 初始化数据库：创建库文件与所有表。可重复执行（幂等）。
 * 用法：node src/init-db.js  或  npm run init-db
 */

const { getDb, DB_PATH } = require('./db');

const db = getDb();
const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
  .all()
  .map((r) => r.name)
  .filter((n) => !n.startsWith('sqlite_'));

console.log(`数据库已初始化: ${DB_PATH}`);
console.log(`已创建/存在的表: ${tables.join(', ')}`);
