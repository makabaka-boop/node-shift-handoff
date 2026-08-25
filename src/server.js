'use strict';

/**
 * HTTP API 服务器：零依赖，基于 node:http。
 * 监听 18122 端口，提供班次交接相关的 REST 接口。
 */

const http = require('node:http');
const svc = require('./service');

const PORT = Number(process.env.PORT || 18122);

// -------------------------- 小工具 --------------------------

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1e6) reject(new Error('请求体过大'));
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        const err = new Error('无效的 JSON 请求体');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

// 路由表：{ method, pattern(RegExp), handler }
// pattern 中的捕获组作为 params 传入 handler。
const routes = [];
function route(method, pattern, handler) {
  routes.push({ method, pattern, handler });
}

// -------------------------- 路由定义 --------------------------

// 健康检查
route('GET', /^\/health$/, async () => ({
  status: 200,
  body: { ok: true, service: 'node-shift-handoff', time: new Date().toISOString() },
}));

// 班次
route('POST', /^\/shifts$/, async (req) => {
  const body = await readBody(req);
  return { status: 201, body: svc.createShift(body) };
});
route('GET', /^\/shifts$/, async () => ({ status: 200, body: svc.listShifts() }));
route('GET', /^\/shifts\/(\d+)$/, async (req, res, [id]) => ({
  status: 200,
  body: svc.getShift(Number(id)),
}));

// 新增事项
route('POST', /^\/items$/, async (req) => {
  const body = await readBody(req);
  return { status: 201, body: svc.createItem(body) };
});

// 查询未完成事项（按区域/优先级/班次）—— 注意放在 /items/:id 之前
route('GET', /^\/items\/open$/, async (req, res, _params, query) => ({
  status: 200,
  body: svc.listOpenItems({
    area: query.get('area') || undefined,
    priority: query.get('priority') || undefined,
    shift_id: query.get('shift_id') ? Number(query.get('shift_id')) : undefined,
  }),
}));

// 事项详情
route('GET', /^\/items\/(\d+)$/, async (req, res, [id]) => ({
  status: 200,
  body: svc.getItem(Number(id)),
}));

// 事项完整处理记录
route('GET', /^\/items\/(\d+)\/history$/, async (req, res, [id]) => ({
  status: 200,
  body: svc.getItemHistory(Number(id)),
}));

// 更新进展
route('POST', /^\/items\/(\d+)\/progress$/, async (req, res, [id]) => {
  const body = await readBody(req);
  return { status: 200, body: svc.addProgress({ id: Number(id), ...body }) };
});

// 标记阻塞
route('POST', /^\/items\/(\d+)\/block$/, async (req, res, [id]) => {
  const body = await readBody(req);
  return { status: 200, body: svc.blockItem({ id: Number(id), ...body }) };
});

// 完成事项
route('POST', /^\/items\/(\d+)\/complete$/, async (req, res, [id]) => {
  const body = await readBody(req);
  return { status: 200, body: svc.completeItem({ id: Number(id), ...body }) };
});

// 取消事项
route('POST', /^\/items\/(\d+)\/cancel$/, async (req, res, [id]) => {
  const body = await readBody(req);
  return { status: 200, body: svc.cancelItem({ id: Number(id), ...body }) };
});

// 生成交接摘要
route('POST', /^\/summaries$/, async (req) => {
  const body = await readBody(req);
  return { status: 201, body: svc.createSummary(body) };
});
route('GET', /^\/summaries$/, async () => ({
  status: 200,
  body: svc.listSummaries(),
}));
route('GET', /^\/summaries\/(\d+)$/, async (req, res, [id]) => ({
  status: 200,
  body: svc.getSummary(Number(id)),
}));

// 确认摘要
route('POST', /^\/summaries\/(\d+)\/confirm$/, async (req, res, [id]) => {
  const body = await readBody(req);
  return { status: 200, body: svc.confirmSummary({ id: Number(id), ...body }) };
});

// -------------------------- 服务器 --------------------------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  for (const r of routes) {
    if (r.method !== req.method) continue;
    const match = pathname.match(r.pattern);
    if (!match) continue;
    try {
      const result = await r.handler(req, res, match.slice(1), url.searchParams);
      return sendJson(res, result.status, result.body);
    } catch (err) {
      const code = err.statusCode || 500;
      if (code >= 500) console.error(err);
      return sendJson(res, code, { error: err.message });
    }
  }

  sendJson(res, 404, { error: `未找到路由: ${req.method} ${pathname}` });
});

server.listen(PORT, () => {
  console.log(`班次交接服务已启动: http://localhost:${PORT}`);
});

module.exports = server;
