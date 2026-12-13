import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const ROOT = resolve('.');
const COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'];
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json; charset=utf-8',
};

const ctrl = {
  queue: [],
  lock: false,
  allowed: [...COLORS],
  tapEnabled: false,
  tapMap: { 1: 'red', 2: 'blue', 3: 'yellow', 4: 'green', 5: 'orange', 6: 'purple' },
  tapExclusive: false,
  lastRoll: null,
  cmd: null,
  updatedAt: Date.now(),
};
const clients = new Set();
const broadcast = () => {
  const payload = `data: ${JSON.stringify(ctrl)}\n\n`;
  for (const r of clients) r.write(payload);
};
const readJson = req => new Promise((ok, fail) => {
  let b = '';
  req.on('data', c => { b += c; if (b.length > 65536) fail(new Error('Too large')); })
    .on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { fail(e); } })
    .on('error', fail);
});

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';

const server = createServer(async (req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);

  if (urlPath === '/api/ctrl/stream' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify(ctrl)}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (urlPath === '/api/ctrl' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' }).end(JSON.stringify(ctrl));
    return;
  }
  if (urlPath === '/api/ctrl' && req.method === 'POST') {
    try {
      const p = await readJson(req);
      if (Array.isArray(p.queue)) ctrl.queue = p.queue.filter(c => COLORS.includes(c)).slice(0, 50);
      if (typeof p.lock === 'boolean') ctrl.lock = p.lock;
      if (Array.isArray(p.allowed)) {
        const clean = [...new Set(p.allowed.filter(c => COLORS.includes(c)))];
        if (clean.length) ctrl.allowed = clean;
      }
      if (typeof p.tapEnabled === 'boolean') ctrl.tapEnabled = p.tapEnabled;
      if (typeof p.tapExclusive === 'boolean') ctrl.tapExclusive = p.tapExclusive;
      if (p.tapMap && typeof p.tapMap === 'object') {
        for (const k of ['1', '2', '3', '4', '5', '6']) {
          if (COLORS.includes(p.tapMap[k]) || p.tapMap[k] === '') ctrl.tapMap[k] = p.tapMap[k];
        }
      }
      if (p.cmd && typeof p.cmd === 'object') ctrl.cmd = { ...p.cmd, seq: Date.now() + Math.random() };
      ctrl.updatedAt = Date.now();
      broadcast();
      res.writeHead(200, { 'Content-Type': MIME['.json'] }).end(JSON.stringify(ctrl));
    } catch {
      res.writeHead(400).end('Bad JSON');
    }
    return;
  }
  if (urlPath === '/api/ctrl/consume' && req.method === 'POST') {
    try {
      const p = await readJson(req);
      if (p.consumedQueue && !ctrl.lock && ctrl.queue.length) ctrl.queue.shift();
      if (p.lastRoll) ctrl.lastRoll = p.lastRoll;
      ctrl.updatedAt = Date.now();
      broadcast();
      res.writeHead(200, { 'Content-Type': MIME['.json'] }).end(JSON.stringify(ctrl));
    } catch {
      res.writeHead(400).end('Bad JSON');
    }
    return;
  }

  const rel = urlPath === '/' ? 'index.html'
    : urlPath === '/control' ? 'control.html'
    : urlPath === '/favicon.ico' ? 'assets/favicon.svg'
    : urlPath.replace(/^\/+/, '');
  const filePath = resolve(ROOT, rel);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const data = await readFile(filePath);
    res.writeHead(200, { 'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream' }).end(data);
  } catch {
    res.writeHead(404).end('Not Found');
  }
});

server.on('error', e => { console.error(`Server error: ${e.message}`); process.exitCode = 1; });
server.listen(port, host, () => console.log(`Color Dice running at http://${host}:${server.address().port} (control: http://${host}:${server.address().port}/control)`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { for (const c of clients) c.end(); server.close(); });
