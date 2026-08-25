'use strict';

const http = require('node:http');
const { db, DB_PATH } = require('./db');

const PORT = Number(process.env.PORT || 18122);

const PRIORITIES = ['low', 'medium', 'high'];
const ACTIVE_STATUSES = ['open', 'in_progress', 'blocked'];

// ---------- helpers ----------

function send(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(payload);
}

function badRequest(res, message) {
  send(res, 400, { error: message });
}

function notFound(res, message = 'resource not found') {
  send(res, 404, { error: message });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) {
        reject(new Error('body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        // 请求体必须是 JSON 对象，null/数组/标量按空对象处理，走 400 参数校验
        resolve(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
      } catch {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function requireFields(res, body, fields) {
  for (const f of fields) {
    if (body[f] === undefined || body[f] === null || body[f] === '') {
      badRequest(res, `missing required field: ${f}`);
      return false;
    }
  }
  return true;
}

// ---------- data access ----------

function getItem(id) {
  return db.prepare('SELECT * FROM items WHERE id = ?').get(id);
}

function addEvent(itemId, type, actor, note, fromStatus, toStatus) {
  db.prepare(
    `INSERT INTO item_events (item_id, type, actor, note, from_status, to_status)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(itemId, type, actor, note || '', fromStatus ?? null, toStatus ?? null);
}

function changeStatus(item, toStatus, type, actor, note) {
  if (item.status === 'done' || item.status === 'cancelled') {
    return `item #${item.id} is already ${item.status}, cannot change`;
  }
  db.prepare(
    `UPDATE items SET status = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(toStatus, item.id);
  addEvent(item.id, type, actor, note, item.status, toStatus);
  return null;
}

// ---------- route handlers ----------

const routes = [];

function route(method, pattern, handler) {
  const keys = [];
  const regex = new RegExp(
    '^' + pattern.replace(/:([a-zA-Z_]+)/g, (_, k) => {
      keys.push(k);
      return '(\\d+)';
    }) + '$'
  );
  routes.push({ method, regex, keys, handler });
}

route('GET', '/health', (req, res) => {
  send(res, 200, { status: 'ok', db: DB_PATH });
});

// 创建班次
route('POST', '/api/shifts', async (req, res) => {
  const body = await readBody(req);
  if (!requireFields(res, body, ['name', 'created_by'])) return;
  const r = db.prepare('INSERT INTO shifts (name, created_by) VALUES (?, ?)')
    .run(body.name, body.created_by);
  send(res, 201, db.prepare('SELECT * FROM shifts WHERE id = ?').get(r.lastInsertRowid));
});

route('GET', '/api/shifts', (req, res) => {
  send(res, 200, db.prepare('SELECT * FROM shifts ORDER BY id DESC').all());
});

// 新增事项
route('POST', '/api/items', async (req, res) => {
  const body = await readBody(req);
  if (!requireFields(res, body, ['shift_id', 'title', 'area', 'priority', 'creator', 'receiver'])) return;
  if (!PRIORITIES.includes(body.priority)) {
    return badRequest(res, `priority must be one of: ${PRIORITIES.join(', ')}`);
  }
  const shift = db.prepare('SELECT * FROM shifts WHERE id = ?').get(body.shift_id);
  if (!shift) return notFound(res, `shift #${body.shift_id} not found`);

  const r = db.prepare(
    `INSERT INTO items (shift_id, title, description, area, priority, creator, receiver)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(body.shift_id, body.title, body.description || '', body.area,
    body.priority, body.creator, body.receiver);
  const item = getItem(r.lastInsertRowid);
  addEvent(item.id, 'created', body.creator, body.note || '事项创建', null, 'open');
  send(res, 201, item);
});

// 更新进展（状态置为 in_progress 并记录进展说明）
route('POST', '/api/items/:id/progress', async (req, res, params) => {
  const item = getItem(params.id);
  if (!item) return notFound(res, `item #${params.id} not found`);
  const body = await readBody(req);
  if (!requireFields(res, body, ['actor', 'note'])) return;

  const target = item.status === 'open' ? 'in_progress' : item.status;
  const err = changeStatus(item, target, 'progress', body.actor, body.note);
  if (err) return badRequest(res, err);
  send(res, 200, getItem(item.id));
});

// 标记阻塞
route('POST', '/api/items/:id/block', async (req, res, params) => {
  const item = getItem(params.id);
  if (!item) return notFound(res, `item #${params.id} not found`);
  const body = await readBody(req);
  if (!requireFields(res, body, ['actor', 'note'])) return;
  const err = changeStatus(item, 'blocked', 'blocked', body.actor, body.note);
  if (err) return badRequest(res, err);
  send(res, 200, getItem(item.id));
});

// 完成事项
route('POST', '/api/items/:id/done', async (req, res, params) => {
  const item = getItem(params.id);
  if (!item) return notFound(res, `item #${params.id} not found`);
  const body = await readBody(req);
  if (!requireFields(res, body, ['actor'])) return;
  const err = changeStatus(item, 'done', 'done', body.actor, body.note);
  if (err) return badRequest(res, err);
  send(res, 200, getItem(item.id));
});

// 取消事项
route('POST', '/api/items/:id/cancel', async (req, res, params) => {
  const item = getItem(params.id);
  if (!item) return notFound(res, `item #${params.id} not found`);
  const body = await readBody(req);
  if (!requireFields(res, body, ['actor'])) return;
  const err = changeStatus(item, 'cancelled', 'cancelled', body.actor, body.note);
  if (err) return badRequest(res, err);
  send(res, 200, getItem(item.id));
});

// 查看事项完整处理记录
route('GET', '/api/items/:id/history', (req, res, params) => {
  const item = getItem(params.id);
  if (!item) return notFound(res, `item #${params.id} not found`);
  const events = db.prepare(
    'SELECT * FROM item_events WHERE item_id = ? ORDER BY id'
  ).all(item.id);
  send(res, 200, { item, events });
});

// 查询未完成事项（open / in_progress / blocked），支持 area、priority、shift_id 过滤
route('GET', '/api/items/open', (req, res, params, query) => {
  const conds = ACTIVE_STATUSES.map(() => 'status = ?').join(' OR ');
  const args = [...ACTIVE_STATUSES];
  let sql = `SELECT * FROM items WHERE (${conds})`;
  if (query.area) { sql += ' AND area = ?'; args.push(query.area); }
  if (query.priority) {
    if (!PRIORITIES.includes(query.priority)) {
      return badRequest(res, `priority must be one of: ${PRIORITIES.join(', ')}`);
    }
    sql += ' AND priority = ?'; args.push(query.priority);
  }
  if (query.shift_id) { sql += ' AND shift_id = ?'; args.push(Number(query.shift_id)); }
  sql += ` ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, id`;
  send(res, 200, db.prepare(sql).all(...args));
});

// 生成交接摘要：默认打包该班次全部未完成事项，也可用 item_ids 指定
route('POST', '/api/summaries', async (req, res) => {
  const body = await readBody(req);
  if (!requireFields(res, body, ['shift_id', 'created_by', 'receiver'])) return;
  const shift = db.prepare('SELECT * FROM shifts WHERE id = ?').get(body.shift_id);
  if (!shift) return notFound(res, `shift #${body.shift_id} not found`);

  let items;
  if (Array.isArray(body.item_ids) && body.item_ids.length > 0) {
    const placeholders = body.item_ids.map(() => '?').join(',');
    const conds = ACTIVE_STATUSES.map(() => 'status = ?').join(' OR ');
    items = db.prepare(
      `SELECT * FROM items WHERE shift_id = ? AND id IN (${placeholders}) AND (${conds})`
    ).all(body.shift_id, ...body.item_ids, ...ACTIVE_STATUSES);
    if (items.length !== new Set(body.item_ids).size) {
      return badRequest(res, 'some item_ids are missing, not in this shift, or already finished');
    }
  } else {
    const conds = ACTIVE_STATUSES.map(() => 'status = ?').join(' OR ');
    items = db.prepare(
      `SELECT * FROM items WHERE shift_id = ? AND (${conds}) ORDER BY id`
    ).all(body.shift_id, ...ACTIVE_STATUSES);
  }
  if (items.length === 0) return badRequest(res, 'no unfinished items to hand off');

  const r = db.prepare(
    'INSERT INTO summaries (shift_id, created_by, receiver) VALUES (?, ?, ?)'
  ).run(body.shift_id, body.created_by, body.receiver);
  const summaryId = r.lastInsertRowid;
  const insert = db.prepare('INSERT INTO summary_items (summary_id, item_id) VALUES (?, ?)');
  for (const it of items) insert.run(summaryId, it.id);

  send(res, 201, {
    ...db.prepare('SELECT * FROM summaries WHERE id = ?').get(summaryId),
    items,
  });
});

// 确认摘要：记录确认时间
route('POST', '/api/summaries/:id/confirm', async (req, res, params) => {
  const summary = db.prepare('SELECT * FROM summaries WHERE id = ?').get(params.id);
  if (!summary) return notFound(res, `summary #${params.id} not found`);
  if (summary.status === 'confirmed') {
    return badRequest(res, `summary #${params.id} already confirmed at ${summary.confirmed_at}`);
  }
  const body = await readBody(req);
  if (!requireFields(res, body, ['receiver'])) return;
  if (body.receiver !== summary.receiver) {
    return badRequest(res, `summary receiver is ${summary.receiver}, got ${body.receiver}`);
  }
  db.prepare(
    `UPDATE summaries SET status = 'confirmed', confirmed_at = datetime('now') WHERE id = ?`
  ).run(summary.id);
  send(res, 200, db.prepare('SELECT * FROM summaries WHERE id = ?').get(summary.id));
});

// 查看摘要详情
route('GET', '/api/summaries/:id', (req, res, params) => {
  const summary = db.prepare('SELECT * FROM summaries WHERE id = ?').get(params.id);
  if (!summary) return notFound(res, `summary #${params.id} not found`);
  const items = db.prepare(
    `SELECT i.* FROM items i
     JOIN summary_items si ON si.item_id = i.id
     WHERE si.summary_id = ? ORDER BY i.id`
  ).all(summary.id);
  send(res, 200, { ...summary, items });
});

// ---------- server ----------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const query = Object.fromEntries(url.searchParams.entries());
  // 顺序敏感：/api/items/open 需先于 /api/items/:id 系列匹配
  const sorted = [...routes].sort((a, b) => b.regex.source.length - a.regex.source.length);

  for (const r of sorted) {
    if (r.method !== req.method) continue;
    const m = url.pathname.match(r.regex);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => { params[k] = Number(m[i + 1]); });
    try {
      await r.handler(req, res, params, query);
    } catch (err) {
      if (!res.headersSent) {
        send(res, err.message === 'invalid JSON body' ? 400 : 500, { error: err.message });
      }
    }
    return;
  }
  notFound(res, `no route for ${req.method} ${url.pathname}`);
});

server.listen(PORT, () => {
  console.log(`shift-handoff service listening on http://localhost:${PORT}`);
  console.log(`database: ${DB_PATH}`);
});
