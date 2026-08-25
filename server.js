const express = require('express');
const cors = require('cors');
const { getDb, uuidv4 } = require('./db');

const app = express();
const PORT = process.env.PORT || 18122;

app.use(cors());
app.use(express.json());

const VALID_STATUSES = ['open', 'in_progress', 'blocked', 'done', 'cancelled'];
const VALID_PRIORITIES = ['low', 'medium', 'high', 'critical'];
const UNFINISHED_STATUSES = ['open', 'in_progress', 'blocked'];

function addItemHistory(db, itemId, action, fromStatus, toStatus, comment, operator) {
  const stmt = db.prepare(`
    INSERT INTO item_history (id, item_id, action, from_status, to_status, comment, operator)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(uuidv4(), itemId, action, fromStatus, toStatus, comment, operator);
}

function getItemById(db, id) {
  return db.prepare('SELECT * FROM items WHERE id = ?').get(id);
}

function getShiftById(db, id) {
  return db.prepare('SELECT * FROM shifts WHERE id = ?').get(id);
}

app.post('/api/shifts', (req, res) => {
  const { name, start_time, end_time } = req.body;
  if (!name || !start_time) {
    return res.status(400).json({ error: 'name and start_time are required' });
  }
  const db = getDb();
  const id = uuidv4();
  db.prepare(`
    INSERT INTO shifts (id, name, start_time, end_time)
    VALUES (?, ?, ?, ?)
  `).run(id, name, start_time, end_time || null);
  const shift = getShiftById(db, id);
  res.status(201).json(shift);
});

app.get('/api/shifts', (req, res) => {
  const db = getDb();
  const shifts = db.prepare('SELECT * FROM shifts ORDER BY start_time DESC').all();
  res.json(shifts);
});

app.get('/api/shifts/:id', (req, res) => {
  const db = getDb();
  const shift = getShiftById(db, req.params.id);
  if (!shift) return res.status(404).json({ error: 'Shift not found' });
  const items = db.prepare('SELECT * FROM items WHERE shift_id = ? ORDER BY created_at').all(req.params.id);
  res.json({ ...shift, items });
});

app.post('/api/items', (req, res) => {
  const { shift_id, title, description, area, priority, proposer, receiver } = req.body;
  if (!shift_id || !title || !area || !proposer) {
    return res.status(400).json({ error: 'shift_id, title, area, and proposer are required' });
  }
  if (priority && !VALID_PRIORITIES.includes(priority)) {
    return res.status(400).json({ error: `priority must be one of: ${VALID_PRIORITIES.join(', ')}` });
  }
  const db = getDb();
  const shift = getShiftById(db, shift_id);
  if (!shift) return res.status(404).json({ error: 'Shift not found' });

  const id = uuidv4();
  const itemPriority = priority || 'medium';
  db.prepare(`
    INSERT INTO items (id, shift_id, title, description, area, priority, status, proposer, receiver)
    VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)
  `).run(id, shift_id, title, description || null, area, itemPriority, proposer, receiver || null);

  addItemHistory(db, id, 'created', null, 'open', `事项创建: ${title}`, proposer);

  const item = getItemById(db, id);
  res.status(201).json(item);
});

app.get('/api/items', (req, res) => {
  const db = getDb();
  const { area, priority, status, shift_id, unfinished } = req.query;

  let sql = 'SELECT * FROM items WHERE 1=1';
  const params = [];

  if (area) {
    sql += ' AND area = ?';
    params.push(area);
  }
  if (priority) {
    sql += ' AND priority = ?';
    params.push(priority);
  }
  if (status) {
    sql += ' AND status = ?';
    params.push(status);
  }
  if (shift_id) {
    sql += ' AND shift_id = ?';
    params.push(shift_id);
  }
  if (unfinished === 'true') {
    sql += ` AND status IN ('${UNFINISHED_STATUSES.join("','")}')`;
  }

  sql += " ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 END, created_at DESC";

  const items = db.prepare(sql).all(...params);
  res.json(items);
});

app.get('/api/items/:id', (req, res) => {
  const db = getDb();
  const item = getItemById(db, req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  res.json(item);
});

app.patch('/api/items/:id', (req, res) => {
  const db = getDb();
  const item = getItemById(db, req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });

  const { title, description, area, priority, receiver, operator } = req.body;
  const updates = [];
  const params = [];

  if (title !== undefined) { updates.push('title = ?'); params.push(title); }
  if (description !== undefined) { updates.push('description = ?'); params.push(description); }
  if (area !== undefined) { updates.push('area = ?'); params.push(area); }
  if (priority !== undefined) {
    if (!VALID_PRIORITIES.includes(priority)) {
      return res.status(400).json({ error: `priority must be one of: ${VALID_PRIORITIES.join(', ')}` });
    }
    updates.push('priority = ?');
    params.push(priority);
  }
  if (receiver !== undefined) { updates.push('receiver = ?'); params.push(receiver); }

  if (updates.length === 0) {
    return res.status(400).json({ error: 'No fields to update' });
  }

  updates.push('updated_at = CURRENT_TIMESTAMP');
  params.push(req.params.id);

  db.prepare(`UPDATE items SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  addItemHistory(db, item.id, 'updated', item.status, item.status, '事项信息已更新', operator || item.proposer);

  const updated = getItemById(db, req.params.id);
  res.json(updated);
});

app.post('/api/items/:id/progress', (req, res) => {
  const db = getDb();
  const item = getItemById(db, req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });

  const { comment, status, operator } = req.body;
  if (!operator) return res.status(400).json({ error: 'operator is required' });

  let newStatus = item.status;
  if (status) {
    if (!VALID_STATUSES.includes(status)) {
      return res.status(400).json({ error: `status must be one of: ${VALID_STATUSES.join(', ')}` });
    }
    newStatus = status;
  }

  if (newStatus !== item.status) {
    db.prepare('UPDATE items SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(newStatus, item.id);
    addItemHistory(db, item.id, 'status_changed', item.status, newStatus, comment || null, operator);
  } else if (comment) {
    addItemHistory(db, item.id, 'comment', item.status, item.status, comment, operator);
    db.prepare('UPDATE items SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(item.id);
  } else {
    return res.status(400).json({ error: 'comment or status is required' });
  }

  const updated = getItemById(db, req.params.id);
  res.json(updated);
});

app.post('/api/items/:id/block', (req, res) => {
  const db = getDb();
  const item = getItemById(db, req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  if (item.status === 'done' || item.status === 'cancelled') {
    return res.status(400).json({ error: `Cannot block a ${item.status} item` });
  }

  const { reason, operator } = req.body;
  if (!operator) return res.status(400).json({ error: 'operator is required' });

  db.prepare('UPDATE items SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run('blocked', item.id);
  addItemHistory(db, item.id, 'blocked', item.status, 'blocked', reason || '事项被标记为阻塞', operator);

  const updated = getItemById(db, req.params.id);
  res.json(updated);
});

app.post('/api/items/:id/complete', (req, res) => {
  const db = getDb();
  const item = getItemById(db, req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  if (item.status === 'cancelled') {
    return res.status(400).json({ error: 'Cannot complete a cancelled item' });
  }
  if (item.status === 'done') {
    return res.status(400).json({ error: 'Item is already done' });
  }

  const { summary, operator } = req.body;
  if (!operator) return res.status(400).json({ error: 'operator is required' });

  db.prepare('UPDATE items SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run('done', item.id);
  addItemHistory(db, item.id, 'completed', item.status, 'done', summary || '事项已完成', operator);

  const updated = getItemById(db, req.params.id);
  res.json(updated);
});

app.post('/api/items/:id/cancel', (req, res) => {
  const db = getDb();
  const item = getItemById(db, req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  if (item.status === 'done') {
    return res.status(400).json({ error: 'Cannot cancel a done item' });
  }
  if (item.status === 'cancelled') {
    return res.status(400).json({ error: 'Item is already cancelled' });
  }

  const { reason, operator } = req.body;
  if (!operator) return res.status(400).json({ error: 'operator is required' });

  db.prepare('UPDATE items SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run('cancelled', item.id);
  addItemHistory(db, item.id, 'cancelled', item.status, 'cancelled', reason || '事项已取消', operator);

  const updated = getItemById(db, req.params.id);
  res.json(updated);
});

app.post('/api/items/:id/reopen', (req, res) => {
  const db = getDb();
  const item = getItemById(db, req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  if (item.status !== 'done' && item.status !== 'cancelled') {
    return res.status(400).json({ error: `Only done or cancelled items can be reopened (current status: ${item.status})` });
  }

  const { comment, status, operator } = req.body;
  if (!operator) return res.status(400).json({ error: 'operator is required' });

  const targetStatus = status || 'open';
  if (!UNFINISHED_STATUSES.includes(targetStatus)) {
    return res.status(400).json({ error: `Reopen target status must be one of: ${UNFINISHED_STATUSES.join(', ')}` });
  }

  db.prepare('UPDATE items SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(targetStatus, item.id);
  addItemHistory(db, item.id, 'reopened', item.status, targetStatus,
    comment || `事项从 ${item.status} 重新打开`, operator);

  const updated = getItemById(db, req.params.id);
  res.json(updated);
});

app.get('/api/items/:id/history', (req, res) => {
  const db = getDb();
  const item = getItemById(db, req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });

  const history = db.prepare(`
    SELECT * FROM item_history WHERE item_id = ? ORDER BY created_at ASC
  `).all(req.params.id);

  res.json({ item, history });
});

app.post('/api/summaries', (req, res) => {
  const { from_shift_id, to_shift_id, item_ids, proposer, receiver, notes } = req.body;
  if (!from_shift_id || !proposer || !receiver) {
    return res.status(400).json({ error: 'from_shift_id, proposer, and receiver are required' });
  }
  if (!item_ids || !Array.isArray(item_ids) || item_ids.length === 0) {
    return res.status(400).json({ error: 'item_ids must be a non-empty array' });
  }

  const db = getDb();
  const fromShift = getShiftById(db, from_shift_id);
  if (!fromShift) return res.status(404).json({ error: 'From shift not found' });

  if (to_shift_id) {
    const toShift = getShiftById(db, to_shift_id);
    if (!toShift) return res.status(404).json({ error: 'To shift not found' });
  }

  const placeholders = item_ids.map(() => '?').join(',');
  const items = db.prepare(`
    SELECT * FROM items WHERE id IN (${placeholders})
  `).all(...item_ids);

  if (items.length !== item_ids.length) {
    return res.status(400).json({ error: 'One or more item IDs not found' });
  }

  const unfinishedItems = items.filter(i => UNFINISHED_STATUSES.includes(i.status));
  if (unfinishedItems.length === 0) {
    return res.status(400).json({ error: 'All selected items are already finished; nothing to hand off' });
  }

  const id = uuidv4();
  const insertSummary = db.prepare(`
    INSERT INTO handoff_summaries (id, from_shift_id, to_shift_id, proposer, receiver, notes, item_count)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertSummaryItem = db.prepare(`
    INSERT INTO summary_items (id, summary_id, item_id) VALUES (?, ?, ?)
  `);
  const updateItemShift = db.prepare(`
    UPDATE items SET shift_id = ?, receiver = COALESCE(?, receiver), updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `);
  const addHistory = db.prepare(`
    INSERT INTO item_history (id, item_id, action, from_status, to_status, comment, operator)
    VALUES (?, ?, 'handoff', ?, ?, ?, ?)
  `);

  const txn = db.transaction(() => {
    insertSummary.run(id, from_shift_id, to_shift_id || null, proposer, receiver, notes || null, unfinishedItems.length);
    for (const item of unfinishedItems) {
      insertSummaryItem.run(uuidv4(), id, item.id);
      if (to_shift_id) {
        updateItemShift.run(to_shift_id, receiver, item.id);
      }
      addHistory.run(uuidv4(), item.id, item.status, item.status, `已包含在交接摘要 ${id}`, proposer);
    }
  });
  txn();

  const summary = db.prepare('SELECT * FROM handoff_summaries WHERE id = ?').get(id);
  const summaryItems = db.prepare(`
    SELECT i.* FROM items i
    JOIN summary_items si ON si.item_id = i.id
    WHERE si.summary_id = ?
  `).all(id);

  res.status(201).json({ ...summary, items: summaryItems });
});

app.get('/api/summaries', (req, res) => {
  const db = getDb();
  const summaries = db.prepare(`
    SELECT * FROM handoff_summaries ORDER BY created_at DESC
  `).all();
  res.json(summaries);
});

app.get('/api/summaries/:id', (req, res) => {
  const db = getDb();
  const summary = db.prepare('SELECT * FROM handoff_summaries WHERE id = ?').get(req.params.id);
  if (!summary) return res.status(404).json({ error: 'Summary not found' });

  const items = db.prepare(`
    SELECT i.* FROM items i
    JOIN summary_items si ON si.item_id = i.id
    WHERE si.summary_id = ?
  `).all(req.params.id);

  const fromShift = getShiftById(db, summary.from_shift_id);
  const toShift = summary.to_shift_id ? getShiftById(db, summary.to_shift_id) : null;

  res.json({ ...summary, from_shift: fromShift, to_shift: toShift, items });
});

app.post('/api/summaries/:id/confirm', (req, res) => {
  const db = getDb();
  const summary = db.prepare('SELECT * FROM handoff_summaries WHERE id = ?').get(req.params.id);
  if (!summary) return res.status(404).json({ error: 'Summary not found' });
  if (summary.status === 'confirmed') {
    return res.status(400).json({ error: 'Summary already confirmed' });
  }

  const { confirmer, comment } = req.body;
  if (!confirmer) {
    return res.status(400).json({ error: 'confirmer is required' });
  }
  if (confirmer !== summary.receiver) {
    return res.status(403).json({
      error: 'Only the designated receiver can confirm this summary',
      designated_receiver: summary.receiver,
      provided_confirmer: confirmer
    });
  }

  const txn = db.transaction(() => {
    db.prepare(`
      UPDATE handoff_summaries
      SET status = 'confirmed', confirmed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(summary.id);

    const items = db.prepare(`
      SELECT i.* FROM items i
      JOIN summary_items si ON si.item_id = i.id
      WHERE si.summary_id = ?
    `).all(summary.id);

    for (const item of items) {
      addItemHistory(db, item.id, 'confirmed', item.status, item.status,
        comment || `交接摘要已由 ${confirmer} 确认接收`, confirmer);
    }
  });
  txn();

  const updated = db.prepare('SELECT * FROM handoff_summaries WHERE id = ?').get(req.params.id);
  res.json(updated);
});

app.get('/api/areas', (req, res) => {
  const db = getDb();
  const areas = db.prepare('SELECT DISTINCT area FROM items ORDER BY area').all().map(r => r.area);
  res.json(areas);
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', port: PORT });
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: err.message });
});

if (require.main === module) {
  const db = getDb();
  app.listen(PORT, () => {
    console.log(`Shift Handoff API server running on http://localhost:${PORT}`);
  });
}

module.exports = app;
