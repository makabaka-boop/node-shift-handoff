const { getDb, resetDb, uuidv4 } = require('./db');

function seed() {
  const db = resetDb();

  const now = new Date();
  const morningStart = new Date(now);
  morningStart.setHours(8, 0, 0, 0);
  const eveningStart = new Date(now);
  eveningStart.setHours(20, 0, 0, 0);

  const morningShiftId = uuidv4();
  const eveningShiftId = uuidv4();

  db.prepare(`
    INSERT INTO shifts (id, name, start_time, end_time)
    VALUES (?, ?, ?, ?)
  `).run(morningShiftId, '白班 08:00-20:00', morningStart.toISOString(), null);

  db.prepare(`
    INSERT INTO shifts (id, name, start_time, end_time)
    VALUES (?, ?, ?, ?)
  `).run(eveningShiftId, '夜班 20:00-08:00', eveningStart.toISOString(), null);

  const items = [
    {
      title: '核心交换机端口异常',
      description: 'A区机房3号交换机端口7出现频繁up/down，已联系网络厂商，预计明天上门更换模块。',
      area: 'A区机房',
      priority: 'high',
      status: 'blocked',
      proposer: '张伟',
      receiver: '李明',
      histories: [
        { action: 'created', from: null, to: 'open', comment: '巡检发现端口异常', op: '张伟' },
        { action: 'status_changed', from: 'open', to: 'in_progress', comment: '开始排查，已登录交换机查看日志', op: '张伟' },
        { action: 'blocked', from: 'in_progress', to: 'blocked', comment: '需厂商上门更换硬件，已提交工单', op: '张伟' }
      ]
    },
    {
      title: '数据库主从延迟告警',
      description: '订单库从库延迟在高峰期达到15秒，需要持续观察并评估是否需要扩容。',
      area: '数据库',
      priority: 'critical',
      status: 'in_progress',
      proposer: '王芳',
      receiver: '赵强',
      histories: [
        { action: 'created', from: null, to: 'open', comment: '监控系统触发延迟告警', op: '王芳' },
        { action: 'status_changed', from: 'open', to: 'in_progress', comment: '已排查慢查询，优化了2条SQL，延迟降到5秒', op: '王芳' }
      ]
    },
    {
      title: '客户投诉-支付页面卡顿',
      description: '有3个客户反馈支付页面加载超过10秒，初步怀疑是支付网关超时，已转交支付团队。',
      area: '支付系统',
      priority: 'high',
      status: 'open',
      proposer: '张伟',
      receiver: null,
      histories: [
        { action: 'created', from: null, to: 'open', comment: '客服转接客户投诉', op: '张伟' }
      ]
    },
    {
      title: '日志磁盘空间清理',
      description: '/data/logs 分区使用率达到85%，已清理7天前的日志，释放空间后使用率降至40%。',
      area: 'B区机房',
      priority: 'low',
      status: 'done',
      proposer: '李明',
      receiver: null,
      histories: [
        { action: 'created', from: null, to: 'open', comment: '磁盘空间告警', op: '李明' },
        { action: 'completed', from: 'open', to: 'done', comment: '已清理历史日志，问题解决', op: '李明' }
      ]
    },
    {
      title: '测试环境部署验证',
      description: '原定下午进行的v2.3.1版本测试环境部署因发布窗口调整取消。',
      area: '发布平台',
      priority: 'medium',
      status: 'cancelled',
      proposer: '赵强',
      receiver: null,
      histories: [
        { action: 'created', from: null, to: 'open', comment: '准备测试环境部署', op: '赵强' },
        { action: 'cancelled', from: 'open', to: 'cancelled', comment: '发布窗口调整，本次部署取消', op: '赵强' }
      ]
    }
  ];

  const insertItem = db.prepare(`
    INSERT INTO items (id, shift_id, title, description, area, priority, status, proposer, receiver)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertHistory = db.prepare(`
    INSERT INTO item_history (id, item_id, action, from_status, to_status, comment, operator)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const itemIds = [];
  for (const it of items) {
    const id = uuidv4();
    itemIds.push(id);
    insertItem.run(id, morningShiftId, it.title, it.description, it.area, it.priority, it.status, it.proposer, it.receiver);
    for (const h of it.histories) {
      insertHistory.run(uuidv4(), id, h.action, h.from, h.to, h.comment, h.op);
    }
  }

  const unfinishedIds = itemIds.filter((_, i) => ['open', 'in_progress', 'blocked'].includes(items[i].status));

  const summaryId = uuidv4();
  db.prepare(`
    INSERT INTO handoff_summaries (id, from_shift_id, to_shift_id, proposer, receiver, status, confirmed_at, notes, item_count)
    VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, ?)
  `).run(summaryId, morningShiftId, eveningShiftId, '张伟', '李明',
    '白班交接：重点关注数据库延迟和交换机故障，支付投诉需跟进支付团队反馈。',
    unfinishedIds.length);

  const insertSummaryItem = db.prepare(`
    INSERT INTO summary_items (id, summary_id, item_id) VALUES (?, ?, ?)
  `);
  for (const iid of unfinishedIds) {
    insertSummaryItem.run(uuidv4(), summaryId, iid);
  }

  console.log('Seed data created successfully.');
  console.log(`  Shifts: 2 (morning: ${morningShiftId}, evening: ${eveningShiftId})`);
  console.log(`  Items: ${items.length} (${unfinishedIds.length} unfinished)`);
  console.log(`  Pending handoff summary: ${summaryId}`);
  console.log('');
  console.log('Next steps:');
  console.log('  1. Start the server: npm start');
  console.log('  2. View pending summary: curl http://localhost:18122/api/summaries/' + summaryId);
  console.log('  3. Confirm summary: curl -X POST http://localhost:18122/api/summaries/' + summaryId + '/confirm -H "Content-Type: application/json" -d \'{"confirmer":"李明"}\'');
}

if (require.main === module) {
  seed();
}

module.exports = seed;
