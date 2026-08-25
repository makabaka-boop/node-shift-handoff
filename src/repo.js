'use strict';

const crypto = require('node:crypto');
const { db } = require('./db');

const STATUSES = ['open', 'in_progress', 'blocked', 'done', 'cancelled'];
const INCOMPLETE_STATUSES = ['open', 'in_progress', 'blocked'];
const TERMINAL_STATUSES = ['done', 'cancelled'];
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

const now = () => new Date().toISOString();

function tx(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function requireFields(body, fields) {
  for (const f of fields) {
    if (body[f] === undefined || body[f] === null || body[f] === '') {
      throw new HttpError(400, `缺少必填字段: ${f}`);
    }
  }
}

function getShiftOrThrow(id) {
  const shift = db.prepare('SELECT * FROM shifts WHERE id = ?').get(id);
  if (!shift) throw new HttpError(404, `班次不存在: ${id}`);
  return shift;
}

function getItemOrThrow(id) {
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!item) throw new HttpError(404, `事项不存在: ${id}`);
  return item;
}

function addEvent(itemId, eventType, fromStatus, toStatus, note, operator) {
  db.prepare(
    `INSERT INTO item_events (item_id, event_type, from_status, to_status, note, operator, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(itemId, eventType, fromStatus, toStatus, note || null, operator, now());
}

/* ---------------- 班次 ---------------- */

function createShift(body) {
  requireFields(body, ['name', 'leader']);
  const ts = now();
  const info = db.prepare(
    `INSERT INTO shifts (name, team, leader, started_at, ended_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    body.name,
    body.team || null,
    body.leader,
    body.started_at || ts,
    body.ended_at || null,
    ts
  );
  return getShiftOrThrow(info.lastInsertRowid);
}

function listShifts() {
  return db.prepare(`
    SELECT s.*,
           (SELECT COUNT(*) FROM items i WHERE i.shift_id = s.id) AS item_total,
           (SELECT COUNT(*) FROM items i WHERE i.shift_id = s.id
              AND i.status IN ('open','in_progress','blocked')) AS item_open
    FROM shifts s ORDER BY s.id DESC
  `).all();
}

function getShiftDetail(id) {
  const shift = getShiftOrThrow(id);
  shift.items = db.prepare('SELECT * FROM items WHERE shift_id = ? ORDER BY id ASC').all(id);
  return shift;
}

function endShift(id, body) {
  getShiftOrThrow(id);
  db.prepare('UPDATE shifts SET ended_at = ? WHERE id = ?').run(body.ended_at || now(), id);
  return getShiftOrThrow(id);
}

/* ---------------- 事项 ---------------- */

function createItem(body) {
  requireFields(body, ['shift_id', 'title', 'description', 'area', 'priority', 'raised_by', 'assignee']);
  if (!PRIORITIES.includes(body.priority)) {
    throw new HttpError(400, `priority 必须是: ${PRIORITIES.join(', ')}`);
  }
  getShiftOrThrow(body.shift_id);

  return tx(() => {
    const ts = now();
    const info = db.prepare(
      `INSERT INTO items (shift_id, title, description, area, priority, status, raised_by, assignee, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`
    ).run(
      body.shift_id,
      body.title,
      body.description,
      body.area,
      body.priority,
      body.raised_by,
      body.assignee,
      ts,
      ts
    );
    const item = getItemOrThrow(info.lastInsertRowid);
    addEvent(item.id, 'created', null, 'open', body.description, body.raised_by);
    return item;
  });
}

function listItems(query) {
  const where = [];
  const params = [];

  if (query.incomplete === '1' || query.incomplete === 'true') {
    where.push(`status IN (${INCOMPLETE_STATUSES.map(() => '?').join(',')})`);
    params.push(...INCOMPLETE_STATUSES);
  } else if (query.status) {
    const statuses = String(query.status).split(',').map((s) => s.trim()).filter(Boolean);
    for (const s of statuses) {
      if (!STATUSES.includes(s)) throw new HttpError(400, `非法状态: ${s}`);
    }
    where.push(`status IN (${statuses.map(() => '?').join(',')})`);
    params.push(...statuses);
  }
  if (query.area) { where.push('area = ?'); params.push(query.area); }
  if (query.priority) {
    const priorities = String(query.priority).split(',').map((s) => s.trim()).filter(Boolean);
    for (const p of priorities) {
      if (!PRIORITIES.includes(p)) throw new HttpError(400, `非法优先级: ${p}`);
    }
    where.push(`priority IN (${priorities.map(() => '?').join(',')})`);
    params.push(...priorities);
  }
  if (query.shift_id) { where.push('shift_id = ?'); params.push(query.shift_id); }
  if (query.assignee) { where.push('assignee = ?'); params.push(query.assignee); }

  const sql = `SELECT * FROM items ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                        id ASC`;
  return db.prepare(sql).all(...params);
}

function getItemDetail(id) {
  const item = getItemOrThrow(id);
  item.events = db.prepare(
    'SELECT * FROM item_events WHERE item_id = ? ORDER BY id ASC'
  ).all(id);
  item.handoffs = db.prepare(
    `SELECT h.id, h.handover_by, h.receiver, h.status, h.created_at, h.confirmed_at, hi.snapshot_status
     FROM handoff_items hi JOIN handoffs h ON h.id = hi.handoff_id
     WHERE hi.item_id = ? ORDER BY h.id DESC`
  ).all(id);
  return item;
}

const ALLOWED_TRANSITIONS = {
  in_progress: ['open', 'in_progress', 'blocked'],
  blocked: ['open', 'in_progress'],
  done: ['open', 'in_progress'],
  cancelled: ['open', 'in_progress', 'blocked'],
};

const EVENT_TYPE_BY_TARGET = {
  in_progress: 'progress',
  blocked: 'blocked',
  done: 'done',
  cancelled: 'cancelled',
};

function changeStatus(id, target, body) {
  requireFields(body, ['operator']);
  const item = getItemOrThrow(id);

  if (TERMINAL_STATUSES.includes(item.status)) {
    throw new HttpError(409, `事项已处于终态「${item.status}」，不能再变更`);
  }
  if (!ALLOWED_TRANSITIONS[target].includes(item.status)) {
    throw new HttpError(409, `事项当前状态为「${item.status}」，不能流转到「${target}」`);
  }

  return tx(() => {
    const from = item.status;
    db.prepare('UPDATE items SET status = ?, assignee = COALESCE(?, assignee), updated_at = ? WHERE id = ?')
      .run(target, body.assignee || null, now(), id);
    addEvent(id, EVENT_TYPE_BY_TARGET[target], from, target, body.note, body.operator);
    return getItemDetail(id);
  });
}

/* ---------------- 交接摘要 ---------------- */

function createHandoff(body) {
  requireFields(body, ['handover_by', 'receiver']);

  let itemIds = Array.isArray(body.item_ids)
    ? [...new Set(body.item_ids.map(Number))].filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (itemIds.length === 0 && body.from_shift_id) {
    getShiftOrThrow(body.from_shift_id);
    itemIds = db.prepare(
      `SELECT id FROM items WHERE shift_id = ? AND status IN (${INCOMPLETE_STATUSES.map(() => '?').join(',')})`
    ).all(body.from_shift_id, ...INCOMPLETE_STATUSES).map((r) => r.id);
  }
  if (itemIds.length === 0) {
    throw new HttpError(400, '没有可交接的未完成事项（open / in_progress / blocked）');
  }
  if (body.from_shift_id) getShiftOrThrow(body.from_shift_id);
  if (body.to_shift_id) getShiftOrThrow(body.to_shift_id);

  return tx(() => {
    const ts = now();
    const pendingStmt = db.prepare(
      `SELECT h.id AS handoff_id
       FROM handoff_items hi JOIN handoffs h ON h.id = hi.handoff_id
       WHERE hi.item_id = ? AND h.status = 'pending'`
    );
    const items = itemIds.map((itemId) => {
      const item = getItemOrThrow(itemId);
      if (!INCOMPLETE_STATUSES.includes(item.status)) {
        throw new HttpError(409, `事项 #${itemId} 已处于终态「${item.status}」，不能纳入交接`);
      }
      const pending = pendingStmt.get(item.id);
      if (pending) {
        throw new HttpError(409, `事项 #${itemId} 已在待确认的交接摘要 #${pending.handoff_id} 中，不能重复打包`);
      }
      return item;
    });

    const confirmToken = crypto.randomBytes(16).toString('hex');
    const info = db.prepare(
      `INSERT INTO handoffs (from_shift_id, to_shift_id, handover_by, receiver, summary, status, confirm_token, item_count, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
    ).run(
      body.from_shift_id || null,
      body.to_shift_id || null,
      body.handover_by,
      body.receiver,
      body.summary || null,
      confirmToken,
      items.length,
      ts
    );
    const handoffId = info.lastInsertRowid;

    const insLink = db.prepare(
      'INSERT INTO handoff_items (handoff_id, item_id, snapshot_status) VALUES (?, ?, ?)'
    );
    for (const item of items) {
      insLink.run(handoffId, item.id, item.status);
      addEvent(item.id, 'handed_over', item.status, item.status,
        `已纳入交接摘要 #${handoffId}，交班给 ${body.receiver}，等待对方确认`, body.handover_by);
    }

    // 一次性确认凭证仅在创建响应中返回，查询接口不再暴露
    const detail = getHandoffDetail(handoffId);
    detail.confirm_token = confirmToken;
    return detail;
  });
}

function stripToken(handoff) {
  const { confirm_token, ...rest } = handoff;
  return rest;
}

function listHandoffs() {
  return db.prepare('SELECT * FROM handoffs ORDER BY id DESC').all().map(stripToken);
}

function getHandoffDetail(id) {
  const handoff = db.prepare('SELECT * FROM handoffs WHERE id = ?').get(id);
  if (!handoff) throw new HttpError(404, `交接摘要不存在: ${id}`);
  handoff.items = db.prepare(
    `SELECT i.*, hi.snapshot_status
     FROM handoff_items hi JOIN items i ON i.id = hi.item_id
     WHERE hi.handoff_id = ? ORDER BY i.id ASC`
  ).all(id);
  return stripToken(handoff);
}

function confirmHandoff(id, body) {
  requireFields(body, ['operator', 'confirm_token']);
  const handoff = db.prepare('SELECT * FROM handoffs WHERE id = ?').get(id);
  if (!handoff) throw new HttpError(404, `交接摘要不存在: ${id}`);
  if (handoff.status === 'confirmed') {
    throw new HttpError(409, `交接摘要 #${id} 已在 ${handoff.confirmed_at} 被确认，不能重复确认`);
  }

  // 姓名 + 一次性凭证双重校验，凭证比对采用定长安全比较
  const provided = Buffer.from(String(body.confirm_token));
  const expected = Buffer.from(String(handoff.confirm_token || ''));
  const tokenOk = expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
  if (body.operator !== handoff.receiver || !tokenOk) {
    throw new HttpError(403, '确认失败：接收人姓名或确认凭证（confirm_token）无效');
  }

  return tx(() => {
    const ts = now();
    db.prepare(
      'UPDATE handoffs SET status = ?, confirmed_at = ?, confirm_note = ? WHERE id = ?'
    ).run('confirmed', ts, body.note || null, id);

    const items = db.prepare(
      `SELECT i.* FROM handoff_items hi JOIN items i ON i.id = hi.item_id WHERE hi.handoff_id = ?`
    ).all(id);
    for (const item of items) {
      db.prepare('UPDATE items SET assignee = ?, updated_at = ? WHERE id = ?')
        .run(handoff.receiver, ts, item.id);
      addEvent(item.id, 'handover_confirmed', item.status, item.status,
        `接收人 ${handoff.receiver} 已确认交接摘要 #${id}${body.note ? '：' + body.note : ''}`,
        body.operator);
    }
    return getHandoffDetail(id);
  });
}

module.exports = {
  HttpError,
  STATUSES,
  PRIORITIES,
  INCOMPLETE_STATUSES,
  createShift,
  listShifts,
  getShiftDetail,
  endShift,
  createItem,
  listItems,
  getItemDetail,
  changeStatus,
  createHandoff,
  listHandoffs,
  getHandoffDetail,
  confirmHandoff,
};
