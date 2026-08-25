#!/usr/bin/env bash
# 模拟一次完整的班次交接：创建班次 -> 新增事项 -> 更新进展/阻塞 -> 生成交接摘要 -> 接收人确认 -> 查询与审计
set -euo pipefail

BASE="${API_BASE:-http://localhost:18122}"
CURL="curl -sS"

jget() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const o=JSON.parse(s);console.log(eval('o.'+process.argv[1]))})" "$1"; }

step() { echo; echo "==================== $1 ===================="; }

step "0. 健康检查"
$CURL "$BASE/api/health"; echo

step "0b. 异常 Host 头请求（服务必须存活，不能崩溃退出）"
$CURL -H 'Host: bad host with spaces' "$BASE/api/health"; echo

step "1. 早班班长张三创建班次"
MORNING=$($CURL -X POST "$BASE/api/shifts" -H 'Content-Type: application/json' -d '{
  "name": "2026-08-25 早班 (08:00-20:20)",
  "team": "一线值班A组",
  "leader": "张三"
}')
echo "$MORNING"
MID=$(echo "$MORNING" | jget 'id')
echo "早班班次ID = $MID"

step "2. 张三新增 3 个交接事项"
I1=$($CURL -X POST "$BASE/api/items" -H 'Content-Type: application/json' -d "{
  \"shift_id\": $MID,
  \"title\": \"华东区核心交换机端口流量突增\",
  \"description\": \"GE1/0/24 流量持续超阈值 80%，业务偶发超时\",
  \"area\": \"华东区机房\", \"priority\": \"urgent\",
  \"raised_by\": \"张三\", \"assignee\": \"张三\"
}")
I2=$($CURL -X POST "$BASE/api/items" -H 'Content-Type: application/json' -d "{
  \"shift_id\": $MID,
  \"title\": \"华南区数据库备份任务失败\",
  \"description\": \"全量备份连续两天失败，错误码 OSS-403\",
  \"area\": \"华南区机房\", \"priority\": \"high\",
  \"raised_by\": \"王五\", \"assignee\": \"张三\"
}")
I3=$($CURL -X POST "$BASE/api/items" -H 'Content-Type: application/json' -d "{
  \"shift_id\": $MID,
  \"title\": \"北区机房空调回风温度偏高\",
  \"description\": \"3 号空调回风 27.5℃，略超阈值\",
  \"area\": \"北区机房\", \"priority\": \"medium\",
  \"raised_by\": \"赵六\", \"assignee\": \"张三\"
}")
ID1=$(echo "$I1" | jget 'id'); ID2=$(echo "$I2" | jget 'id'); ID3=$(echo "$I3" | jget 'id')
echo "事项ID: 交换机=$ID1 备份=$ID2 空调=$ID3"

step "2b. 缺少说明或接收人新增事项（预期 400 拒绝）"
$CURL -X POST "$BASE/api/items" -H 'Content-Type: application/json' -d "{
  \"shift_id\": $MID,
  \"title\": \"只填了标题的事项\",
  \"area\": \"华东区机房\", \"priority\": \"low\",
  \"raised_by\": \"张三\"
}"; echo

step "3. 张三更新交换机事项进展 (open -> in_progress)"
$CURL -X PATCH "$BASE/api/items/$ID1/progress" -H 'Content-Type: application/json' -d '{
  "operator": "张三",
  "note": "已登录交换机抓包，初步怀疑下联服务器批量同步导致"
}'; echo

step "4. 备份事项被外部团队阻塞 (in_progress -> blocked)"
$CURL -X PATCH "$BASE/api/items/$ID2/block" -H 'Content-Type: application/json' -d '{
  "operator": "张三",
  "note": "DBA 需工作日提权限变更工单，等待跟进"
}'; echo

step "5. 按区域+优先级查询未完成事项（华东区机房 / urgent）"
$CURL "$BASE/api/items?incomplete=1&area=$(node -e 'console.log(encodeURIComponent("华东区机房"))')&priority=urgent"; echo

step "6. 晚班班长李四创建接班班次"
EVENING=$($CURL -X POST "$BASE/api/shifts" -H 'Content-Type: application/json' -d '{
  "name": "2026-08-25 晚班 (20:00-08:00)",
  "team": "一线值班B组",
  "leader": "李四"
}')
EID=$(echo "$EVENING" | jget 'id')
echo "晚班班次ID = $EID"

step "7. 张三把早班所有未完成事项打包生成交接摘要"
HANDOFF=$($CURL -X POST "$BASE/api/handoffs" -H 'Content-Type: application/json' -d "{
  \"from_shift_id\": $MID,
  \"to_shift_id\": $EID,
  \"handover_by\": \"张三\",
  \"receiver\": \"李四\",
  \"summary\": \"交换机故障优先处理；备份工单已阻塞需盯进度；空调持续观察。\"
}")
echo "$HANDOFF"
HID=$(echo "$HANDOFF" | jget 'id')
TOKEN=$(echo "$HANDOFF" | jget 'confirm_token')
echo "交接摘要ID = $HID"
echo "一次性确认凭证 = ${TOKEN:0:8}…（仅在创建响应中返回，张三需线下转给李四）"

step "7b. 同一批事项在摘要确认前再次打包（预期 409 拒绝）"
$CURL -X POST "$BASE/api/handoffs" -H 'Content-Type: application/json' -d "{
  \"from_shift_id\": $MID,
  \"to_shift_id\": $EID,
  \"handover_by\": \"张三\",
  \"receiver\": \"李四\"
}"; echo

step "8. 冒名 / 缺少凭证确认（预期全部 403 拒绝）"
echo "-- 8a. 非接收人王五，即使拿着正确凭证 --"
$CURL -X POST "$BASE/api/handoffs/$HID/confirm" -H 'Content-Type: application/json' -d '{
  "operator": "王五",
  "confirm_token": "'"$TOKEN"'"
}'; echo
echo "-- 8b. 自称李四但不提供确认凭证 --"
$CURL -X POST "$BASE/api/handoffs/$HID/confirm" -H 'Content-Type: application/json' -d '{
  "operator": "李四",
  "note": "口头报一下姓名就能确认？"
}'; echo
echo "-- 8c. 李四姓名正确但凭证错误 --"
$CURL -X POST "$BASE/api/handoffs/$HID/confirm" -H 'Content-Type: application/json' -d '{
  "operator": "李四",
  "confirm_token": "deadbeefdeadbeefdeadbeefdeadbeef"
}'; echo

step "9. 接收人李四凭姓名 + 确认凭证确认（记录确认时间）"
$CURL -X POST "$BASE/api/handoffs/$HID/confirm" -H 'Content-Type: application/json' -d '{
  "operator": "李四",
  "confirm_token": "'"$TOKEN"'",
  "note": "事项已全部当面核对，确认接收"
}'; echo

step "9b. 确认后同一批事项可在下一轮交接中再次打包（历史摘要不受影响）"
$CURL -X POST "$BASE/api/handoffs" -H 'Content-Type: application/json' -d "{
  \"from_shift_id\": $MID,
  \"to_shift_id\": $EID,
  \"handover_by\": \"李四\",
  \"receiver\": \"周八\",
  \"summary\": \"二次交接演练：已确认摘要不影响后续打包\"
}" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const o=JSON.parse(s);console.log('新摘要 #'+o.id+' status='+o.status+' item_count='+o.item_count)})"

step "10. 查看交换机事项的完整处理记录（审计轨迹）"
$CURL "$BASE/api/items/$ID1"; echo

step "11. 交接摘要列表"
$CURL "$BASE/api/handoffs"; echo

echo; echo "演示完成：事项已从早班张三交接给晚班李四，确认时间已记录。"
