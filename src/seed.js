'use strict';

/**
 * 演示数据：创建一个班次和几条交接事项，便于快速体验。
 * 用法：node src/seed.js  或  npm run seed
 */

const svc = require('./service');

const shift = svc.createShift({ name: '2026-08-25 白班', operator: '张三' });

const a = svc.createItem({
  shift_id: shift.id,
  title: '3号机组冷却水压力偏低',
  description: '巡检发现压力从 0.6MPa 降到 0.45MPa，需持续观察',
  area: '动力区',
  priority: 'high',
  reporter: '张三',
});

const b = svc.createItem({
  shift_id: shift.id,
  title: '备件仓库门禁读卡器故障',
  description: '刷卡无反应，暂用钥匙开门',
  area: '仓储区',
  priority: 'medium',
  reporter: '张三',
});

svc.createItem({
  shift_id: shift.id,
  title: '东区照明回路已修复',
  description: '更换空开后恢复正常',
  area: '东区',
  priority: 'low',
  reporter: '张三',
});

svc.addProgress({ id: a.id, note: '已联系检修，安排 16:00 处理', actor: '张三' });
svc.blockItem({ id: b.id, note: '等待厂家寄新读卡器，预计明天到', actor: '张三' });

console.log(`已生成演示数据：班次 #${shift.id}，事项 ${a.id}, ${b.id} ...`);
console.log('可执行: curl "http://localhost:18122/items/open?shift_id=' + shift.id + '"');
