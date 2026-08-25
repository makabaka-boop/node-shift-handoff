'use strict';

const http = require('node:http');
const { URL } = require('node:url');
const repo = require('./repo');
const { DB_PATH } = require('./db');

const PORT = Number(process.env.PORT || 18122);

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new repo.HttpError(413, '请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new repo.HttpError(400, '请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

const routes = [
  ['GET', /^\/api\/health$/, () => ({ status: 'ok', service: 'node-shift-handoff', port: PORT })],

  ['POST', /^\/api\/shifts$/, (m, req, body) => repo.createShift(body)],
  ['GET', /^\/api\/shifts$/, () => repo.listShifts()],
  ['GET', /^\/api\/shifts\/(\d+)$/, (m) => repo.getShiftDetail(Number(m[1]))],
  ['POST', /^\/api\/shifts\/(\d+)\/end$/, (m, req, body) => repo.endShift(Number(m[1]), body)],

  ['POST', /^\/api\/items$/, (m, req, body) => repo.createItem(body)],
  ['GET', /^\/api\/items$/, (m, req, body, query) => repo.listItems(query)],
  ['GET', /^\/api\/items\/(\d+)$/, (m) => repo.getItemDetail(Number(m[1]))],
  ['PATCH', /^\/api\/items\/(\d+)\/progress$/, (m, req, body) => repo.changeStatus(Number(m[1]), 'in_progress', body)],
  ['PATCH', /^\/api\/items\/(\d+)\/block$/, (m, req, body) => repo.changeStatus(Number(m[1]), 'blocked', body)],
  ['PATCH', /^\/api\/items\/(\d+)\/complete$/, (m, req, body) => repo.changeStatus(Number(m[1]), 'done', body)],
  ['PATCH', /^\/api\/items\/(\d+)\/cancel$/, (m, req, body) => repo.changeStatus(Number(m[1]), 'cancelled', body)],

  ['POST', /^\/api\/handoffs$/, (m, req, body) => repo.createHandoff(body)],
  ['GET', /^\/api\/handoffs$/, () => repo.listHandoffs()],
  ['GET', /^\/api\/handoffs\/(\d+)$/, (m) => repo.getHandoffDetail(Number(m[1]))],
  ['POST', /^\/api\/handoffs\/(\d+)\/confirm$/, (m, req, body) => repo.confirmHandoff(Number(m[1]), body)],
];

async function handleRequest(req, res) {
  let pathname;
  let query = {};
  try {
    // 固定 base，不使用不可信的 Host 头；req.url 只取路径和查询串
    const url = new URL(req.url, 'http://localhost');
    pathname = url.pathname.replace(/\/+$/, '') || '/';
    query = Object.fromEntries(url.searchParams.entries());
  } catch {
    return sendJson(res, 400, { error: '请求 URL 非法' });
  }

  try {
    const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};

    for (const [method, pattern, handler] of routes) {
      if (method !== req.method) continue;
      const match = pathname.match(pattern);
      if (!match) continue;
      const result = await handler(match, req, body, query);
      return sendJson(res, 200, result);
    }

    sendJson(res, 404, { error: `未找到路由: ${req.method} ${pathname}` });
  } catch (err) {
    if (err instanceof repo.HttpError) {
      sendJson(res, err.statusCode, { error: err.message });
    } else {
      console.error('[server error]', err);
      sendJson(res, 500, { error: '服务器内部错误', detail: err.message });
    }
  }
}

const server = http.createServer((req, res) => {
  // 兜底：handleRequest 内部已捕获全部异常，这里防止任何意外 reject 崩掉进程
  handleRequest(req, res).catch((err) => {
    console.error('[fatal handler error]', err);
    try {
      sendJson(res, 500, { error: '服务器内部错误' });
    } catch {
      res.destroy();
    }
  });
});

// 畸形 HTTP 请求（如非法请求行/头）不再默认断开连接，返回 400
server.on('clientError', (err, socket) => {
  console.error('[clientError]', err.message);
  if (socket.writable) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  }
});

// 进程级兜底：任何未捕获异常只记录日志，不让值班服务直接退出
process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

server.listen(PORT, () => {
  console.log(`班次交接服务已启动: http://localhost:${PORT}`);
  console.log(`SQLite 数据文件: ${DB_PATH}`);
});

module.exports = server;
