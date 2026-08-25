# node-shift-handoff

一线值班团队班次交接摘要服务。用于把交接班时口头传达的未处理事项沉淀为结构化记录，支持事项全生命周期追踪、交接摘要打包、接收人确认和完整审计日志。

## 技术栈

- Node.js + Express
- SQLite（better-sqlite3）
- UUID 主键

## 数据模型

| 表 | 说明 |
|---|---|
| shifts | 班次（白班/夜班等） |
| items | 交接事项（标题、说明、区域、优先级、状态、提出人、接收人） |
| item_history | 事项处理记录（每次状态变更/进展更新均留痕） |
| handoff_summaries | 交接摘要（打包多个未完成事项，等待接收人确认） |
| summary_items | 摘要与事项的关联表 |

事项状态流转：

```
open ──► in_progress ──► done ──┐
  │           │                 ├──► reopen ──► open / in_progress
  │           └──► blocked ──► in_progress / done / cancelled
  └──► cancelled ──────────────┘
```

- open：新建待处理
- in_progress：处理中
- blocked：被阻塞（需外部协调）
- done：已完成（可通过 reopen 重新打开）
- cancelled：已取消（可通过 reopen 重新打开）

优先级：`low`、`medium`、`high`、`critical`

## 如何启动

### 1. 安装依赖

```bash
npm install
```

### 2. 初始化数据（可选，推荐首次运行时执行）

```bash
npm run seed
```

该命令会：
- 创建（或重建）`shift-handoff.db` 数据库文件
- 自动建表
- 插入 2 个示例班次（白班、夜班）、5 个事项（含不同状态）和 1 个待确认的交接摘要

### 3. 启动服务

```bash
npm start
```

服务监听 `http://localhost:18122`。数据库文件 `shift-handoff.db` 会在首次启动时自动创建（即使不跑 seed 也会建空表）。

健康检查：

```bash
curl http://localhost:18122/health
```

## API 一览

### 班次

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/shifts` | 创建班次 |
| GET | `/api/shifts` | 班次列表 |
| GET | `/api/shifts/:id` | 班次详情（含其下所有事项） |

### 事项

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/items` | 新增事项 |
| GET | `/api/items` | 查询事项（支持 `area`、`priority`、`status`、`shift_id`、`unfinished=true` 过滤） |
| GET | `/api/items/:id` | 事项详情 |
| PATCH | `/api/items/:id` | 更新事项基础信息（标题、说明、区域、优先级、接收人） |
| POST | `/api/items/:id/progress` | 更新进展（可带 comment 和/或 status） |
| POST | `/api/items/:id/block` | 标记阻塞 |
| POST | `/api/items/:id/complete` | 完成事项 |
| POST | `/api/items/:id/cancel` | 取消事项 |
| POST | `/api/items/:id/reopen` | 重新打开已完成/已取消的事项 |
| GET | `/api/items/:id/history` | 查看事项完整处理记录 |

### 交接摘要

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/summaries` | 生成交接摘要（打包多个未完成事项，需指定 receiver） |
| GET | `/api/summaries` | 摘要列表 |
| GET | `/api/summaries/:id` | 摘要详情（含事项列表和班次信息） |
| POST | `/api/summaries/:id/confirm` | 接收人确认摘要（confirmer 必须匹配指定 receiver，否则 403） |

### 其他

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/areas` | 获取所有已使用的区域列表 |
| GET | `/health` | 健康检查 |

## 如何模拟一次完整交接

以下脚本假设你已执行 `npm run seed` 并启动了服务。也可以从零开始，按顺序执行全部命令。

### 场景：白班张伟向夜班李明交接

#### 第一步：创建两个班次（seed 已包含，这里演示从零创建）

```bash
# 白班
MORNING=$(curl -s -X POST http://localhost:18122/api/shifts \
  -H "Content-Type: application/json" \
  -d '{"name":"白班 08:00-20:00","start_time":"2026-08-25T08:00:00Z"}')
MORNING_ID=$(echo $MORNING | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
echo "白班ID: $MORNING_ID"

# 夜班
EVENING=$(curl -s -X POST http://localhost:18122/api/shifts \
  -H "Content-Type: application/json" \
  -d '{"name":"夜班 20:00-08:00","start_time":"2026-08-25T20:00:00Z"}')
EVENING_ID=$(echo $EVENING | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
echo "夜班ID: $EVENING_ID"
```

#### 第二步：白班期间新增事项

```bash
# 事项1：交换机故障（处理中→阻塞）
ITEM1=$(curl -s -X POST http://localhost:18122/api/items \
  -H "Content-Type: application/json" \
  -d "{
    \"shift_id\":\"$MORNING_ID\",
    \"title\":\"核心交换机端口异常\",
    \"description\":\"A区机房3号交换机端口7频繁up/down\",
    \"area\":\"A区机房\",
    \"priority\":\"high\",
    \"proposer\":\"张伟\"
  }")
ITEM1_ID=$(echo $ITEM1 | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")

# 更新为处理中
curl -s -X POST http://localhost:18122/api/items/$ITEM1_ID/progress \
  -H "Content-Type: application/json" \
  -d '{"status":"in_progress","comment":"开始排查，已登录交换机查看日志","operator":"张伟"}'

# 标记阻塞（需厂商上门）
curl -s -X POST http://localhost:18122/api/items/$ITEM1_ID/block \
  -H "Content-Type: application/json" \
  -d '{"reason":"需厂商上门更换硬件，已提交工单","operator":"张伟"}'

# 事项2：数据库延迟（处理中）
ITEM2=$(curl -s -X POST http://localhost:18122/api/items \
  -H "Content-Type: application/json" \
  -d "{
    \"shift_id\":\"$MORNING_ID\",
    \"title\":\"数据库主从延迟告警\",
    \"description\":\"订单库从库延迟高峰期达到15秒\",
    \"area\":\"数据库\",
    \"priority\":\"critical\",
    \"proposer\":\"王芳\"
  }")
ITEM2_ID=$(echo $ITEM2 | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")

curl -s -X POST http://localhost:18122/api/items/$ITEM2_ID/progress \
  -H "Content-Type: application/json" \
  -d '{"status":"in_progress","comment":"已优化2条慢SQL，延迟降到5秒，需持续观察","operator":"王芳"}'

# 事项3：支付投诉（待处理）
ITEM3=$(curl -s -X POST http://localhost:18122/api/items \
  -H "Content-Type: application/json" \
  -d "{
    \"shift_id\":\"$MORNING_ID\",
    \"title\":\"客户投诉-支付页面卡顿\",
    \"description\":\"3个客户反馈支付页面加载超过10秒\",
    \"area\":\"支付系统\",
    \"priority\":\"high\",
    \"proposer\":\"张伟\"
  }")
ITEM3_ID=$(echo $ITEM3 | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
```

#### 第三步：按区域/优先级查询未完成事项

```bash
# 查询所有未完成事项
curl -s "http://localhost:18122/api/items?unfinished=true" | python3 -m json.tool

# 只看A区机房
curl -s "http://localhost:18122/api/items?area=A区机房&unfinished=true" | python3 -m json.tool

# 只看critical和high优先级
curl -s "http://localhost:18122/api/items?priority=critical&unfinished=true" | python3 -m json.tool
```

#### 第四步：打包生成交接摘要

把 3 个未完成事项一起打包给夜班李明：

```bash
SUMMARY=$(curl -s -X POST http://localhost:18122/api/summaries \
  -H "Content-Type: application/json" \
  -d "{
    \"from_shift_id\":\"$MORNING_ID\",
    \"to_shift_id\":\"$EVENING_ID\",
    \"item_ids\":[\"$ITEM1_ID\",\"$ITEM2_ID\",\"$ITEM3_ID\"],
    \"proposer\":\"张伟\",
    \"receiver\":\"李明\",
    \"notes\":\"重点关注数据库延迟和交换机故障，支付投诉需跟进支付团队反馈。\"
  }")
SUMMARY_ID=$(echo $SUMMARY | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
echo "交接摘要ID: $SUMMARY_ID"
echo "$SUMMARY" | python3 -m json.tool
```

> 注意：
> - 已完成(done)和已取消(cancelled)的事项不会被打包；如果传入的 ID 全部已结束，接口会返回错误。
> - 支持跨班次打包：传入的 item_ids 可以来自任意班次，不限于 from_shift_id。交接后事项归属会自动转移到 to_shift_id。
> - 同一事项可以多次交接（例如长期未解决的问题跨多个班次传递），每次交接均在 item_history 中留痕。
> - `receiver` 为必填项，只有被指定的接收人才能确认摘要。

#### 第五步：查看交接摘要详情

```bash
curl -s http://localhost:18122/api/summaries/$SUMMARY_ID | python3 -m json.tool
```

此时摘要状态为 `pending`，`confirmed_at` 为空。

#### 第六步：接收人确认摘要

夜班李明到岗后核对事项，确认接收：

```bash
curl -s -X POST http://localhost:18122/api/summaries/$SUMMARY_ID/confirm \
  -H "Content-Type: application/json" \
  -d '{"confirmer":"李明","comment":"事项已核对，全部接收"}' | python3 -m json.tool
```

响应中 `status` 变为 `confirmed`，`confirmed_at` 记录了确认时间。每个被交接的事项也会在其历史记录中追加一条确认记录。

> 安全提示：确认时 `confirmer` 必须与创建摘要时指定的 `receiver` 一致，否则返回 403。如果其他人（如"张三"）尝试确认，会被拒绝：
> ```bash
> curl -s -X POST http://localhost:18122/api/summaries/$SUMMARY_ID/confirm \
>   -H "Content-Type: application/json" \
>   -d '{"confirmer":"张三"}'
> # {"error":"Only the designated receiver can confirm this summary","designated_receiver":"李明","provided_confirmer":"张三"}
> ```

#### 第七步：夜班跟进并更新进展

```bash
# 李明跟进支付投诉
curl -s -X POST http://localhost:18122/api/items/$ITEM3_ID/progress \
  -H "Content-Type: application/json" \
  -d '{"status":"in_progress","comment":"已联系支付团队，确认是第三方网关抖动，正在观察","operator":"李明"}'

# 数据库延迟问题解决，标记完成
curl -s -X POST http://localhost:18122/api/items/$ITEM2_ID/complete \
  -H "Content-Type: application/json" \
  -d '{"summary":"延迟稳定在1秒以内，问题解决","operator":"李明"}'
```

#### 第八步：查看事项完整处理记录（审计）

```bash
curl -s http://localhost:18122/api/items/$ITEM2_ID/history | python3 -m json.tool
```

可以看到该事项从创建、进展更新、交接、确认到完成的全部时间线。

#### 第九步：重新打开已完成/已取消的事项

如果已完成的事项出现复发，或已取消的事项需要重新处理，可以调用 reopen：

```bash
# 重新打开已完成的事项（默认回到 open）
curl -s -X POST http://localhost:18122/api/items/$ITEM2_ID/reopen \
  -H "Content-Type: application/json" \
  -d '{"comment":"延迟问题再次出现，需要重新排查","operator":"李明"}' | python3 -m json.tool

# 也可以直接回到 in_progress
curl -s -X POST http://localhost:18122/api/items/$ITEM2_ID/reopen \
  -H "Content-Type: application/json" \
  -d '{"status":"in_progress","comment":"继续处理","operator":"李明"}'
```

reopen 后事项重新变为未完成状态，可以再次被打包进新的交接摘要，实现跨多班次的持续追踪。

## 项目结构

```
.
├── server.js          # Express 服务入口与全部 API 路由
├── db.js              # SQLite 连接、建表、重置工具
├── seed.js            # 示例数据初始化脚本
├── package.json
├── shift-handoff.db   # 运行后自动生成的 SQLite 数据文件
└── README.md
```

## 注意事项

- 数据库文件 `shift-handoff.db` 为 SQLite 单文件，删除后重新 `npm run seed` 即可恢复初始示例。
- 所有写操作均使用参数化查询，避免 SQL 注入。
- 交接摘要生成和确认使用数据库事务，保证一致性。
- 事项每次状态变更和评论均会写入 `item_history`，不可删除，满足审计需求。
- 摘要确认需校验身份：请求中的 `confirmer` 必须与摘要创建时指定的 `receiver` 一致，防止他人冒充接收人确认。
- 已完成(done)和已取消(cancelled)的事项可通过 `/api/items/:id/reopen` 重新打开。
- 交接摘要支持跨班次打包事项，同一事项也可多次交接（跨班次长期跟进）。
