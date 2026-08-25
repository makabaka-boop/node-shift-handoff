'use strict';

const { db, DB_PATH } = require('../src/db');
const repo = require('../src/repo');

function seed() {
  db.exec(`
    DELETE FROM handoff_items;
    DELETE FROM handoffs;
    DELETE FROM item_events;
    DELETE FROM items;
    DELETE FROM shifts;
    DELETE FROM sqlite_sequence;
  `);

  const morning = repo.createShift({
    name: '2026-08-25 早班 (08:00-20:00)',
    team: '一线值班A组',
    leader: '张三',
    started_at: '2026-08-25T08:00:00+08:00',
  });

  const evening = repo.createShift({
    name: '2026-08-25 晚班 (20:00-08:00)',
    team: '一线值班B组',
    leader: '李四',
    started_at: '2026-08-25T20:00:00+08:00',
  });

  const i1 = repo.createItem({
    shift_id: morning.id,
    title: '华东区核心交换机端口流量突增',
    description: 'GigabitEthernet1/0/24 端口流量从 10:00 起持续高于阈值 80%，业务侧反馈偶发超时。',
    area: '华东区机房',
    priority: 'urgent',
    raised_by: '张三',
    assignee: '张三',
  });
  repo.changeStatus(i1.id, 'in_progress', {
    operator: '张三',
    note: '已登录交换机排查，初步怀疑下联服务器批量同步导致，正在抓包确认。',
  });

  const i2 = repo.createItem({
    shift_id: morning.id,
    title: '华南区数据库备份任务失败',
    description: '02:00 的全量备份任务连续两天失败，错误码 OSS-403，疑似备份账号权限过期。',
    area: '华南区机房',
    priority: 'high',
    raised_by: '王五',
    assignee: '张三',
  });
  repo.changeStatus(i2.id, 'in_progress', {
    operator: '张三',
    note: '已联系 DBA 团队，等待对方确认账号策略。',
  });
  repo.changeStatus(i2.id, 'blocked', {
    operator: '张三',
    note: '阻塞：DBA 团队需在工作日提交权限变更工单，当前无法处理，需下一班跟进工单进度。',
  });

  repo.createItem({
    shift_id: morning.id,
    title: '北区机房精密空调回风温度偏高',
    description: '3 号空调回风温度 27.5℃，略高于告警阈值 27℃，制冷正常，持续观察。',
    area: '北区机房',
    priority: 'medium',
    raised_by: '赵六',
    assignee: '张三',
  });

  const i4 = repo.createItem({
    shift_id: morning.id,
    title: '新入职运维同事 VPN 账号开通',
    description: '新同事孙七申请 VPN 账号，权限组按值班人员标准配置。',
    area: '华东区机房',
    priority: 'low',
    raised_by: '张三',
    assignee: '张三',
  });
  repo.changeStatus(i4.id, 'done', {
    operator: '张三',
    note: '账号已开通并邮件通知本人，本人已验证登录成功。',
  });

  console.log('演示数据初始化完成:');
  console.log(`  数据库: ${DB_PATH}`);
  console.log(`  班次: #${morning.id} ${morning.name} / #${evening.id} ${evening.name}`);
  console.log('  事项: 1 个处理中(urgent)、1 个阻塞(high)、1 个待处理(medium)、1 个已完成(low)');
  console.log('');
  console.log('下一步: npm start 启动服务，然后执行 npm run demo 模拟一次完整交接。');
}

seed();
