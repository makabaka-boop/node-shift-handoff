# node-shift-handoff

项目介绍：班次交接摘要服务，用于记录交接事项、风险提醒、处理进展和确认记录，重点考察 Node.js、SQLite、状态流转、摘要查询和审计能力。

一线值班团队将每天交接班时口头说的事项沉淀到本服务中，下一班可快速查看未完成事项、生成交接摘要并确认接收。

## 技术栈

- Node.js（>= 22.5，使用内置 `node:http` + `node:sqlite`，**零第三方依赖，无需 npm install**）
- SQLite（数据库文件默认在 `data/handoff.db`，可用环境变量 `DB_PATH` 覆盖）

## 如何启动

```bash
node src/server.js
# 或
npm start
```

服务监听 **18122** 端口（可用环境变量 `PORT` 覆盖）。

## 数据如何初始化

- 首次启动时自动创建数据库文件并完成建表（`shifts`、`items`、`item_events`、`summaries`、`summary_items`），无需手动执行任何 SQL。
- 如需从零开始，直接删除 `data/handoff.db` 后重启服务即可。
- 数据模型要点：
  - `items.status`：`open` / `in_progress` / `blocked` / `done` / `cancelled`
  - `items.priority`：`low` / `medium` / `high`
  - 每次事项变动都会写入 `item_events`，作为完整处理记录（审计轨迹）。
  - 生成摘要时把未完成事项（open / in_progress / blocked）打包进 `summary_items`；接收人确认后 `summaries.status` 变为 `confirmed` 并记录 `confirmed_at`。
- 表中时间字段为 SQLite `datetime('now')`（UTC）。

## API 一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 健康检查 |
| POST | `/api/shifts` | 创建班次 `{name, created_by}` |
| GET | `/api/shifts` | 班次列表 |
| POST | `/api/items` | 新增事项 `{shift_id, title, description?, area, priority, creator, receiver}` |
| POST | `/api/items/:id/progress` | 更新进展 `{actor, note}`（open 自动转 in_progress） |
| POST | `/api/items/:id/block` | 标记阻塞 `{actor, note}` |
| POST | `/api/items/:id/done` | 完成事项 `{actor, note?}` |
| POST | `/api/items/:id/cancel` | 取消事项 `{actor, note?}` |
| GET | `/api/items/open?area=&priority=&shift_id=` | 查询未完成事项（均选填，可组合） |
| GET | `/api/items/:id/history` | 查看事项完整处理记录 |
| POST | `/api/summaries` | 生成交接摘要 `{shift_id, created_by, receiver, item_ids?}`，默认打包该班次全部未完成事项 |
| GET | `/api/summaries/:id` | 查看摘要详情（含事项清单与确认状态） |
| POST | `/api/summaries/:id/confirm` | 接收人确认摘要 `{receiver?}`，记录确认时间 |

已完成（done）或已取消（cancelled）的事项不允许再变更状态；已确认的摘要不允许重复确认。

## 如何模拟一次完整交接

前提：服务已在本地 18122 端口运行。以下 curl 命令按顺序执行即可走完「建班 → 记录事项 → 处理 → 生成摘要 → 接收确认 → 追溯」全流程。

```bash
BASE=http://localhost:18122

# 1. 交班人创建班次
curl -s -X POST $BASE/api/shifts -H 'Content-Type: application/json' \
  -d '{"name":"夜班 2026-08-25","created_by":"张三"}'

# 2. 交班期间记录三个事项
curl -s -X POST $BASE/api/items -H 'Content-Type: application/json' \
  -d '{"shift_id":1,"title":"核心机房空调告警","description":"2 号空调温度偏高","area":"核心机房","priority":"high","creator":"张三","receiver":"李四"}'
curl -s -X POST $BASE/api/items -H 'Content-Type: application/json' \
  -d '{"shift_id":1,"title":"办公网出口抖动","description":"晚高峰丢包 3%","area":"办公网","priority":"medium","creator":"张三","receiver":"李四"}'
curl -s -X POST $BASE/api/items -H 'Content-Type: application/json' \
  -d '{"shift_id":1,"title":"门禁系统升级","description":"厂商今晚发补丁","area":"安防","priority":"low","creator":"张三","receiver":"李四"}'

# 3. 班中处理：事项 1 更新进展，事项 2 标记阻塞
curl -s -X POST $BASE/api/items/1/progress -H 'Content-Type: application/json' \
  -d '{"actor":"张三","note":"已联系维保，等待上门"}'
curl -s -X POST $BASE/api/items/2/block -H 'Content-Type: application/json' \
  -d '{"actor":"张三","note":"需运营商配合排查，今晚无法推进"}'

# 4. 交班前自查：按区域 / 优先级查看未完成事项
curl -s "$BASE/api/items/open?area=核心机房"
curl -s "$BASE/api/items/open?priority=high"

# 5. 生成交接摘要（自动打包该班次全部未完成事项）
curl -s -X POST $BASE/api/summaries -H 'Content-Type: application/json' \
  -d '{"shift_id":1,"created_by":"张三","receiver":"李四"}'

# 6. 接班人李四确认摘要，系统记录 confirmed_at
curl -s -X POST $BASE/api/summaries/1/confirm -H 'Content-Type: application/json' \
  -d '{"receiver":"李四"}'

# 7. 接班后处理：完成事项 1，追溯其完整处理记录
curl -s -X POST $BASE/api/items/1/done -H 'Content-Type: application/json' \
  -d '{"actor":"李四","note":"维保已更换压缩机，告警恢复"}'
curl -s $BASE/api/items/1/history
```
