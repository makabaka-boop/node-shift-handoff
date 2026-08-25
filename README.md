# node-shift-handoff

班次交接摘要服务。把一线值班团队每天口头交接的事项沉淀为后端服务，让下一班能快速看到哪些事情还没处理完、卡在哪里、由谁接手。

- 运行时：Node.js（>= 22.5，使用内置 `node:sqlite`，**零第三方依赖**）
- 端口：`18122`
- 存储：SQLite（默认 `data/handoff.db`）

## 能力概览

- 创建班次
- 记录交接事项（标题、说明、所属区域、优先级、当前状态、提出人、接收人）
- 事项状态流转：`open` → `in_progress` / `blocked` / `done` / `cancelled`
- 更新进展、标记阻塞、完成事项、取消事项
- 把多个未完成事项打包生成**交接摘要**，接收人**确认**后记录确认时间
- 按区域 / 优先级查询未完成事项
- 查看事项**完整处理记录**（审计轨迹）

### 数据模型

| 表 | 说明 |
|---|---|
| `shifts` | 班次 |
| `handoff_items` | 交接事项 |
| `item_events` | 事项处理记录（每次创建/进展/阻塞/完成/取消/移交都追加一条） |
| `handoff_summaries` | 交接摘要（交班人、接班人、确认时间） |
| `summary_items` | 摘要 ↔ 事项关联，含打包时的状态快照 |

事项状态机（允许的流转）：

```
open        -> in_progress | blocked | done | cancelled
in_progress -> blocked | done | cancelled | open
blocked     -> in_progress | done | cancelled | open
done        -> （终态，不可再流转）
cancelled   -> （终态，不可再流转）
```

## 快速开始

### 1. 启动

无需 `npm install`（没有第三方依赖）。

```bash
# 初始化数据库（创建 data/handoff.db 及所有表，幂等）
npm run init-db

# 启动服务，监听 18122
npm start
# 或： node src/server.js
```

启动成功后：

```bash
curl http://localhost:18122/health
```

> 数据库文件路径可用环境变量覆盖：`HANDOFF_DB_PATH=/tmp/x.db npm start`
> 端口可用 `PORT` 覆盖。

### 2. 数据如何初始化

- 数据存放在 SQLite 文件，默认 `data/handoff.db`。
- `npm run init-db` 会创建该文件并建好全部表；重复执行是安全的（`CREATE TABLE IF NOT EXISTS`）。
- 服务器首次启动时也会自动建表，所以直接 `npm start` 亦可。
- 想清空数据：停止服务后删除 `data/` 目录即可。
- 想要一份演示数据：`npm run seed`（生成一个班次和几条事项）。

## API 一览

| 方法 & 路径 | 作用 |
|---|---|
| `GET  /health` | 健康检查 |
| `POST /shifts` | 创建班次 `{name, operator}` |
| `GET  /shifts` / `GET /shifts/:id` | 班次列表 / 详情 |
| `POST /items` | 新增事项 `{shift_id,title,description?,area,priority,reporter,assignee?}` |
| `GET  /items/:id` | 事项详情 |
| `GET  /items/:id/history` | 事项完整处理记录 |
| `GET  /items/open?area=&priority=&shift_id=` | 查询未完成事项（可按区域/优先级/班次过滤） |
| `POST /items/:id/progress` | 更新进展 `{note, actor?, status?}` |
| `POST /items/:id/block` | 标记阻塞 `{note, actor?}` |
| `POST /items/:id/complete` | 完成事项 `{note?, actor?}` |
| `POST /items/:id/cancel` | 取消事项 `{note?, actor?}` |
| `POST /summaries` | 生成交接摘要 `{shift_id,from_operator,to_operator,notes?,item_ids?}` |
| `GET  /summaries` / `GET /summaries/:id` | 摘要列表 / 详情（含事项） |
| `POST /summaries/:id/confirm` | 接收人确认摘要 `{confirmed_by}` |

字段约定：

- `priority`：`low` / `medium` / `high` / `critical`
- `status`：`open` / `in_progress` / `blocked` / `done` / `cancelled`
- 生成摘要时若不传 `item_ids`，默认自动纳入该班次**全部未完成事项**，并把这些事项的接收人改为 `to_operator`，同时在事项处理记录里追加一条移交事件。

## 模拟一次完整交接

以下命令演示从「白班张三」交接到「夜班李四」的完整流程。假设服务已在 18122 运行。

```bash
B=http://localhost:18122

# 1) 创建班次
curl -s -X POST $B/shifts -H 'Content-Type: application/json' \
  -d '{"name":"2026-08-25 白班","operator":"张三"}'

# 2) 记录三条交接事项（返回的 id 依次为 1、2、3）
curl -s -X POST $B/items -H 'Content-Type: application/json' \
  -d '{"shift_id":1,"title":"3号机组冷却水压力偏低","description":"0.6→0.45MPa","area":"动力区","priority":"high","reporter":"张三"}'
curl -s -X POST $B/items -H 'Content-Type: application/json' \
  -d '{"shift_id":1,"title":"门禁读卡器故障","area":"仓储区","priority":"medium","reporter":"张三"}'
curl -s -X POST $B/items -H 'Content-Type: application/json' \
  -d '{"shift_id":1,"title":"消防泵测试","area":"消防区","priority":"critical","reporter":"张三"}'

# 3) 处理进展：事项1推进、事项2阻塞、事项3完成
curl -s -X POST $B/items/1/progress -H 'Content-Type: application/json' \
  -d '{"note":"已联系检修，16:00处理","actor":"张三"}'
curl -s -X POST $B/items/2/block -H 'Content-Type: application/json' \
  -d '{"note":"等厂家寄新读卡器，预计明天到","actor":"张三"}'
curl -s -X POST $B/items/3/complete -H 'Content-Type: application/json' \
  -d '{"note":"测试通过","actor":"张三"}'

# 4) 交接前查一下还没处理完的事项（按优先级排序）
curl -s "$B/items/open?shift_id=1"
# 按区域过滤（中文需 URL 编码，用 --data-urlencode 最省心）
curl -s -G "$B/items/open" --data-urlencode "area=动力区"

# 5) 打包生成交接摘要给李四（不传 item_ids 则自动纳入全部未完成事项：1 和 2）
curl -s -X POST $B/summaries -H 'Content-Type: application/json' \
  -d '{"shift_id":1,"from_operator":"张三","to_operator":"李四","notes":"重点盯冷却水压力"}'

# 6) 李四确认接收，记录确认时间
curl -s -X POST $B/summaries/1/confirm -H 'Content-Type: application/json' \
  -d '{"confirmed_by":"李四"}'

# 7) 回看某条事项的完整处理记录（创建→进展→随摘要移交）
curl -s $B/items/1/history
```

预期结果：

- 已完成的「消防泵测试」不会出现在未完成列表，也不会进入交接摘要；
- 摘要生成后，事项 1、2 的接收人变为「李四」，各自处理记录里多一条 `reassigned` 事件；
- 确认后摘要 `status` 变为 `confirmed` 并带上 `confirmed_at`、`confirmed_by`；
- 对已完成/已取消的事项再做状态流转会返回 `409` 错误（如 `done -> blocked`）。
