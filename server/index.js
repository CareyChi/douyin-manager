import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const PORT = 5178;
const DIST = path.resolve(import.meta.dirname, '../dist');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
// 5173 是开发时的 Vite，它会原样转发 Host 与 Origin
const HOSTS = [PORT, 5173].flatMap((p) => [`127.0.0.1:${p}`, `localhost:${p}`]);

// 拒绝其他网页借浏览器调用本机接口
function trusted(req) {
  const { host, origin } = req.headers;
  return HOSTS.includes(host) && (!origin || HOSTS.some((h) => origin === `http://${h}`));
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function serveStatic(pathname, res) {
  const file = path.join(DIST, pathname === '/' ? 'index.html' : pathname);
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch (e) {
    if (e.code !== 'ENOENT' && e.code !== 'EISDIR') throw e;
    json(res, 404, { error: '不存在' });
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (!trusted(req)) return json(res, 403, { error: '来源不允许' });
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/api/health') return json(res, 200, { data: { ok: true } });
    if (pathname.startsWith('/api/')) return json(res, 404, { error: '接口不存在' });
    await serveStatic(pathname, res);
  } catch (e) {
    console.error(e);
    json(res, 500, { error: e.message });
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT}`));
