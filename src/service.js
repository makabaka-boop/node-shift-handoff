'use strict';

/**
 * 领域逻辑：事项状态机、班次/事项/摘要的读写操作。
 * 所有对外方法要么返回数据，要么抛出带 statusCode 的错误。
 */

const { getDb } = require('./db');

const ITEM_STATUSES = ['open', 'in_progress', 'blocked', 'done', 'cancelled'];
const OPEN_STATUSES = ['open', 'in_progress', 'blocked']; // 视为"未完成"
const TERMINAL_STATUSES = ['done', 'cancelled']; // 终态，不可再流转
const PRIORITIES = ['low', 'medium', 'high', 'critical'];

// 允许的状态流转：从 -> 可到达的目标集合
const TRANSITIONS = {
  open: ['in_progress', 'blocked', 'done', 'cancelled'],
  in_progress: ['blocked', 'done', 'cancelled', 'open'],
  blocked: ['in_progress', 'done', 'cancelled', 'open'],
  done: [],
  cancelled: [],
};

function now() {
  return new Date().toISOString();
}

/** 构造一个带 HTTP 状态码的错误，便于 server 统一处理。 */
function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function assert(condition, statusCode, message) {
  if (!condition) throw httpError(statusCode, message);
}

// ---------------------------------------------------------------------------
// 班次
// ---------------------------------------------------------------------------

function createShift({ name, operator }) {
  assert(name && operator, 400, 'name 和 operator 为必填项');
  const db = getDb();
  const ts = now();
  const info = db
    .prepare(
      'INSERT INTO shifts (name, operator, status, started_at) VALUES (?, ?, ?, ?)'
    )
    .run(name, operator, 'active', ts);
  return getShift(Number(info.lastInsertRowid));
}

function getShift(id) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM shifts WHERE id = ?').get(id);
  assert(row, 404, `班次不存在: ${id}`);
  return row;
}

function listShifts() {
  const db = getDb();
  return db.prepare('SELECT * FROM shifts ORDER BY id DESC').all();
}

// ---------------------------------------------------------------------------
// 事项
// ---------------------------------------------------------------------------

function createItem({
  shift_id,
  title,
  description,
  area,
  priority,
  reporter,
  assignee,
}) {
  assert(shift_id, 400, 'shift_id 为必填项');
  assert(title, 400, 'title 为必填项');
  assert(area, 400, 'area 为必填项');
  assert(reporter, 400, 'reporter 为必填项');
  assert(
    PRIORITIES.includes(priority),
    400,
    `priority 必须是: ${PRIORITIES.join(', ')}`
  );
  getShift(shift_id); // 校验班次存在

  const db = getDb();
  const ts = now();
  const info = db
    .prepare(
      `INSERT INTO handoff_items
         (shift_id, title, description, area, priority, status, reporter, assignee, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`
    )
    .run(
      shift_id,
      title,
      description || null,
      area,
      priority,
      reporter,
      assignee || null,
      ts,
      ts
    );

  const itemId = Number(info.lastInsertRowid);
  recordEvent({
    item_id: itemId,
    event_type: 'created',
    from_status: null,
    to_status: 'open',
    note: description || null,
    actor: reporter,
  });
  return getItem(itemId);
}

function getItem(id) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM handoff_items WHERE id = ?').get(id);
  assert(row, 404, `事项不存在: ${id}`);
  return row;
}

/**
 * 通用状态流转，附带审计事件。
 * @param {object} p
 * @param {number} p.id       事项 id
 * @param {string} p.toStatus 目标状态
 * @param {string} p.eventType 事件类型
 * @param {string} [p.note]   备注/进展
 * @param {string} [p.actor]  操作人
 * @param {string} [p.assignee] 可选：同时更新接收人
 */
function transition({ id, toStatus, eventType, note, actor, assignee }) {
  const item = getItem(id);
  const from = item.status;
  // 终态（done/cancelled）不允许任何再操作，包括流转到自身。
  assert(
    !TERMINAL_STATUSES.includes(from),
    409,
    `事项已处于终态 ${from}，不能再操作`
  );
  const allowed = TRANSITIONS[from] || [];
  assert(
    from === toStatus || allowed.includes(toStatus),
    409,
    `不允许的状态流转: ${from} -> ${toStatus}`
  );

  const db = getDb();
  const ts = now();
  const nextAssignee = assignee !== undefined ? assignee : item.assignee;
  db.prepare(
    'UPDATE handoff_items SET status = ?, assignee = ?, updated_at = ? WHERE id = ?'
  ).run(toStatus, nextAssignee, ts, id);

  recordEvent({
    item_id: id,
    event_type: eventType,
    from_status: from,
    to_status: toStatus,
    note: note || null,
    actor: actor || null,
  });
  return getItem(id);
}

/** 更新进展：不改变或可指定状态（默认置为 in_progress）。 */
function addProgress({ id, note, actor, status }) {
  assert(note, 400, 'note（进展说明）为必填项');
  const target = status || 'in_progress';
  assert(
    ITEM_STATUSES.includes(target),
    400,
    `status 必须是: ${ITEM_STATUSES.join(', ')}`
  );
  return transition({
    id,
    toStatus: target,
    eventType: 'progress',
    note,
    actor,
  });
}

function blockItem({ id, note, actor }) {
  assert(note, 400, 'note（阻塞原因）为必填项');
  return transition({ id, toStatus: 'blocked', eventType: 'blocked', note, actor });
}

function completeItem({ id, note, actor }) {
  return transition({ id, toStatus: 'done', eventType: 'done', note, actor });
}

function cancelItem({ id, note, actor }) {
  return transition({
    id,
    toStatus: 'cancelled',
    eventType: 'cancelled',
    note,
    actor,
  });
}

function recordEvent({ item_id, event_type, from_status, to_status, note, actor }) {
  const db = getDb();
  db.prepare(
    `INSERT INTO item_events
       (item_id, event_type, from_status, to_status, note, actor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(item_id, event_type, from_status, to_status, note || null, actor || null, now());
}

/** 查看事项完整处理记录（含事项本身与全部事件）。 */
function getItemHistory(id) {
  const item = getItem(id);
  const db = getDb();
  const events = db
    .prepare('SELECT * FROM item_events WHERE item_id = ? ORDER BY id ASC')
    .all(id);
  return { item, events };
}

/**
 * 按区域和优先级查询未完成事项。
 * 过滤条件均可选：area、priority、shift_id。
 */
function listOpenItems({ area, priority, shift_id } = {}) {
  const db = getDb();
  const clauses = [`status IN (${OPEN_STATUSES.map(() => '?').join(',')})`];
  const params = [...OPEN_STATUSES];

  if (area) {
    clauses.push('area = ?');
    params.push(area);
  }
  if (priority) {
    assert(
      PRIORITIES.includes(priority),
      400,
      `priority 必须是: ${PRIORITIES.join(', ')}`
    );
    clauses.push('priority = ?');
    params.push(priority);
  }
  if (shift_id) {
    clauses.push('shift_id = ?');
    params.push(shift_id);
  }

  // 优先级排序：critical > high > medium > low，再按更新时间
  const sql = `
    SELECT * FROM handoff_items
    WHERE ${clauses.join(' AND ')}
    ORDER BY
      CASE priority
        WHEN 'critical' THEN 0
        WHEN 'high' THEN 1
        WHEN 'medium' THEN 2
        WHEN 'low' THEN 3
        ELSE 4 END,
      updated_at DESC`;
  return db.prepare(sql).all(...params);
}

// ---------------------------------------------------------------------------
// 交接摘要
// ---------------------------------------------------------------------------

/**
 * 生成交接摘要：把一批事项打包给接班人。
 * 若未显式给出 item_ids，则自动纳入该班次全部未完成事项。
 */
function createSummary({ shift_id, from_operator, to_operator, notes, item_ids }) {
  assert(shift_id, 400, 'shift_id 为必填项');
  assert(from_operator, 400, 'from_operator 为必填项');
  assert(to_operator, 400, 'to_operator 为必填项');
  getShift(shift_id);

  const db = getDb();

  // 决定纳入的事项集合
  let items;
  if (Array.isArray(item_ids) && item_ids.length > 0) {
    // 去重，避免同一事项被重复打包
    const uniqueIds = [...new Set(item_ids)];
    items = uniqueIds.map((iid) => getItem(iid));
    // 校验：事项必须属于本班次，且必须是未完成状态
    for (const it of items) {
      assert(
        it.shift_id === shift_id,
        400,
        `事项 #${it.id} 不属于班次 #${shift_id}，不能纳入本次交接`
      );
      assert(
        OPEN_STATUSES.includes(it.status),
        400,
        `事项 #${it.id} 状态为 ${it.status}（已结束），不能纳入交接摘要`
      );
    }
  } else {
    items = listOpenItems({ shift_id });
  }
  assert(items.length > 0, 400, '没有可打包的未完成事项');

  const ts = now();

  // 用事务保证「摘要 + 关联 + 移交事件」要么全部成功，要么全部回滚，
  // 避免生成失败后残留孤立的摘要或部分关联。
  // node:sqlite 的 DatabaseSync 没有 .transaction() 辅助方法，手动控制事务。
  db.exec('BEGIN');
  try {
    const info = db
      .prepare(
        `INSERT INTO handoff_summaries
           (shift_id, from_operator, to_operator, notes, status, created_at)
         VALUES (?, ?, ?, ?, 'pending', ?)`
      )
      .run(shift_id, from_operator, to_operator, notes || null, ts);
    const summaryId = Number(info.lastInsertRowid);

    const link = db.prepare(
      'INSERT INTO summary_items (summary_id, item_id, snapshot_status) VALUES (?, ?, ?)'
    );
    const reassign = db.prepare(
      'UPDATE handoff_items SET assignee = ?, updated_at = ? WHERE id = ?'
    );
    for (const it of items) {
      link.run(summaryId, it.id, it.status);
      // 事项打包后指派给接班人，形成责任交接
      reassign.run(to_operator, ts, it.id);
      recordEvent({
        item_id: it.id,
        event_type: 'reassigned',
        from_status: it.status,
        to_status: it.status,
        note: `随交接摘要 #${summaryId} 移交给 ${to_operator}`,
        actor: from_operator,
      });
    }
    db.exec('COMMIT');
    return getSummary(summaryId);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function getSummary(id) {
  const db = getDb();
  const summary = db
    .prepare('SELECT * FROM handoff_summaries WHERE id = ?')
    .get(id);
  assert(summary, 404, `交接摘要不存在: ${id}`);
  const items = db
    .prepare(
      `SELECT si.snapshot_status, i.*
         FROM summary_items si
         JOIN handoff_items i ON i.id = si.item_id
        WHERE si.summary_id = ?
        ORDER BY i.id ASC`
    )
    .all(id);
  return { ...summary, items };
}

function listSummaries() {
  const db = getDb();
  return db.prepare('SELECT * FROM handoff_summaries ORDER BY id DESC').all();
}

/** 接收人确认摘要，记录确认时间。 */
function confirmSummary({ id, confirmed_by }) {
  const summary = getSummary(id);
  assert(confirmed_by, 400, 'confirmed_by 为必填项');
  assert(summary.status !== 'confirmed', 409, '该摘要已确认');

  const db = getDb();
  const ts = now();
  db.prepare(
    "UPDATE handoff_summaries SET status = 'confirmed', confirmed_at = ?, confirmed_by = ? WHERE id = ?"
  ).run(ts, confirmed_by, id);
  return getSummary(id);
}

module.exports = {
  ITEM_STATUSES,
  OPEN_STATUSES,
  PRIORITIES,
  createShift,
  getShift,
  listShifts,
  createItem,
  getItem,
  addProgress,
  blockItem,
  completeItem,
  cancelItem,
  getItemHistory,
  listOpenItems,
  createSummary,
  getSummary,
  listSummaries,
  confirmSummary,
};
