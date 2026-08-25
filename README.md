# node-shift-handoff

一线值班团队的**班次交接摘要服务**。把每天交接班时口头说的事项沉淀成结构化数据：创建班次、登记交接事项、跟踪处理进展与阻塞、把未完成事项打包成交接摘要、由下一班接收人确认，方便下一班快速知道哪些事情还没处理完。

- 技术栈：Node.js（内置 `node:sqlite`，**零第三方依赖**，无需 npm install）
- 监听端口：**18122**
- 数据存储：SQLite（WAL 模式，默认文件 `data/handoff.db`）

## 目录结构

```
node-shift-handoff/
├── package.json
├── data/                     # SQLite 数据文件目录（首次启动自动创建）
├── src/
│   ├── db.js                 # 数据库连接 + 建表 schema
│   ├── repo.js               # 业务逻辑：班次/事项/状态机/交接摘要/审计事件
│   └── server.js             # HTTP 服务与路由（端口 18122）
└── scripts/
    ├── seed.js               # 演示数据初始化
    └── demo.sh               # 一键模拟一次完整交接
```

## 一、如何启动

要求 Node.js >= 22.5（内置 `node:sqlite` 模块）：

```bash
node -v   # 期望 v22.5.0 以上

npm start
# 班次交接服务已启动: http://localhost:18122
# SQLite 数据文件: .../data/handoff.db
```

可用环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `18122` | 服务监听端口 |
| `DB_PATH` | `data/handoff.db` | SQLite 数据文件路径 |

健康检查：

```bash
curl http://localhost:18122/api/health
```

## 二、数据如何初始化

1. **自动建表**：服务首次启动时会自动创建 `data/` 目录和所有表（shifts / items / item_events / handoffs / handoff_items），无需手动迁移。
2. **写入演示数据**（可选）：初始化一套早班/晚班 + 4 个不同状态事项的演示数据：

   ```bash
   npm run seed
   ```

   该脚本会清空并重建业务表，幂等可重复执行。
3. **清空数据重来**：

   ```bash
   npm run reset    # 删除 data/handoff.db 及 WAL 文件，重启服务后自动重建空库
   ```

## 三、如何模拟一次完整交接

确保服务已启动，然后一键跑完整流程（建班次 → 新增事项 → 更新进展 → 标记阻塞 → 查询未完成事项 → 生成交接摘要 → 非接收人确认被拒 → 接收人确认 → 查看完整处理记录）：

```bash
npm run demo
```

也可以按下面的手动步骤模拟（早班张三 → 晚班李四）：

```bash
B=http://localhost:18122

# 1. 张三创建早班
curl -X POST $B/api/shifts -H 'Content-Type: application/json' -d '{
  "name": "2026-08-25 早班 (08:00-20:00)", "team": "一线值班A组", "leader": "张三"
}'

# 2. 新增交接事项（标题/说明/区域/优先级/提出人/接收人）
curl -X POST $B/api/items -H 'Content-Type: application/json' -d '{
  "shift_id": 1,
  "title": "华东区核心交换机端口流量突增",
  "description": "GE1/0/24 流量持续超阈值 80%，业务偶发超时",
  "area": "华东区机房", "priority": "urgent",
  "raised_by": "张三", "assignee": "张三"
}'

# 3. 更新进展（open -> in_progress）
curl -X PATCH $B/api/items/1/progress -H 'Content-Type: application/json' -d '{
  "operator": "张三", "note": "已登录交换机抓包，初步怀疑下联服务器批量同步导致"
}'

# 4. 标记阻塞（open/in_progress -> blocked）
curl -X PATCH $B/api/items/2/block -H 'Content-Type: application/json' -d '{
  "operator": "张三", "note": "DBA 需工作日提权限变更工单，等待跟进"
}'

# 5. 按区域 + 优先级查询未完成事项（open/in_progress/blocked）
curl "$B/api/items?incomplete=1&area=华东区机房&priority=urgent"

# 6. 李四创建晚班
curl -X POST $B/api/shifts -H 'Content-Type: application/json' -d '{
  "name": "2026-08-25 晚班 (20:00-08:00)", "team": "一线值班B组", "leader": "李四"
}'

# 7. 张三把早班所有未完成事项打包生成交接摘要（不传 item_ids 时自动取该班次全部未完成事项）
#    响应中的 confirm_token 是一次性确认凭证，仅在创建时返回一次，需线下转给接收人李四
HANDOFF=$(curl -sS -X POST $B/api/handoffs -H 'Content-Type: application/json' -d '{
  "from_shift_id": 1, "to_shift_id": 2,
  "handover_by": "张三", "receiver": "李四",
  "summary": "交换机故障优先处理；备份工单已阻塞需盯进度。"
}')
HID=$(echo "$HANDOFF" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).id))")
TOKEN=$(echo "$HANDOFF" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).confirm_token))")

# 8. 接收人李四凭「姓名 + 确认凭证」确认（记录确认时间；只报姓名、不报凭证会被 403 拒绝）
curl -X POST $B/api/handoffs/$HID/confirm -H 'Content-Type: application/json' -d '{
  "operator": "李四",
  "confirm_token": "'"$TOKEN"'",
  "note": "事项已全部当面核对，确认接收"
}'

# 9. 查看事项完整处理记录（审计轨迹 + 历次交接）
curl $B/api/items/1
```

## 四、API 一览

所有接口均为 JSON，请求体需带 `Content-Type: application/json`。错误返回 `{"error": "..."}`，状态码 400（参数错误）/404（不存在）/409（状态冲突）。

### 班次

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/shifts` | 创建班次。body: `name`(必填)、`leader`(必填)、`team`、`started_at` |
| GET | `/api/shifts` | 班次列表（含事项总数/未完成数） |
| GET | `/api/shifts/:id` | 班次详情（含其下全部事项） |
| POST | `/api/shifts/:id/end` | 结束班次。body: `ended_at`(可选) |

### 事项

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/items` | 新增事项。body: `shift_id`、`title`、`description`（说明）、`area`、`priority`、`raised_by`（提出人）、`assignee`（接收人）均为必填 |
| GET | `/api/items` | 查询事项。query: `incomplete=1`（只看未完成）、`status=open,blocked`、`area`、`priority=high,urgent`、`shift_id`、`assignee`，可组合 |
| GET | `/api/items/:id` | 事项详情，含**完整处理记录** `events` 和历次交接 `handoffs` |
| PATCH | `/api/items/:id/progress` | 更新进展（→ in_progress；blocked 时调用表示解阻）。body: `operator`(必填)、`note`、`assignee` |
| PATCH | `/api/items/:id/block` | 标记阻塞（→ blocked）。body: `operator`、`note` |
| PATCH | `/api/items/:id/complete` | 完成事项（→ done）。body: `operator`、`note` |
| PATCH | `/api/items/:id/cancel` | 取消事项（→ cancelled）。body: `operator`、`note` |

事项字段：`title`（标题）、`description`（说明）、`area`（所属区域）、`priority`（优先级 low/medium/high/urgent）、`status`（状态）、`raised_by`（提出人）、`assignee`（接收人/当前处理人）。

### 交接摘要

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/handoffs` | 生成交接摘要。body: `handover_by`、`receiver`（均必填）；`item_ids` 显式指定事项，或传 `from_shift_id` 自动打包该班次全部未完成事项；`to_shift_id`、`summary` 选填。响应中返回一次性 `confirm_token`（仅此一次，查询接口不返回），需转交接收人 |
| GET | `/api/handoffs` | 摘要列表（不含确认凭证） |
| GET | `/api/handoffs/:id` | 摘要详情（含打包的事项及打包时状态快照 `snapshot_status`，不含确认凭证） |
| POST | `/api/handoffs/:id/confirm` | 接收人确认。body: `operator`（必须等于 `receiver`）+ `confirm_token`（创建时返回的一次性凭证），二者缺一或错误返回 403；确认后记录 `confirmed_at`，事项 `assignee` 变更为接收人，凭证失效不可重复确认 |

## 五、状态流转与审计

事项状态机（`done` / `cancelled` 为终态，不可再变更）：

```
                progress            block
   open ─────────────────► in_progress ◄──────┐
    │  │                     │  ▲             │
    │  └──── block ──────────┘  │ progress(解阻)
    ▼                           │
 blocked ──── progress ─────────┘
    │  │
    │  └────────────────┐
    ▼                   ▼
 done / cancelled （终态）
```

- 非法流转（如 blocked 直接 complete、终态再变更）返回 409。
- 每次创建、进展、阻塞、完成、取消、纳入交接、确认交接都会写入 `item_events` 审计表，记录操作人、前后状态、备注和时间，通过 `GET /api/items/:id` 可查看完整处理记录。
- 交接摘要确认后不可重复确认；非接收人、或接收人姓名/凭证不匹配返回 403。
- **待确认互斥**：同一事项在某摘要确认前，不能被打包进另一个待确认摘要（409）；摘要确认后成为历史快照，事项可在后续班次再次交接。
- **健壮性**：URL/Host 头畸形、请求体非法 JSON 等异常请求只返回 4xx，不会导致服务进程退出。
