// serve.mjs - web/ を静的に配る小さな配り口（Node 標準だけ）。node test/serve.mjs [ポート]
// 127.0.0.1 だけで待つ。ポート 0（既定）は空いている番号。結合の試験（e2e.mjs）からも使う。
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, extname, normalize, sep } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

export function startServer({ port = 0, root = ROOT } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p.endsWith('/')) p += 'index.html';
      const file = normalize(join(root, p));
      if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
      const s = await stat(file);
      if (!s.isFile()) { res.writeHead(404).end(); return; }
      const headers = { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' };
      if (req.method === 'HEAD') { res.writeHead(200, { ...headers, 'Content-Length': s.size }).end(); return; }
      res.writeHead(200, headers).end(await readFile(file));
    } catch (_) {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const p = server.address().port;
      resolve({ server, port: p, url: `http://127.0.0.1:${p}/`, close: () => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }) });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = await startServer({ port: Number(process.argv[2]) || 0 });
  console.log(`配っています: ${s.url}（止めるのは Ctrl+C）`);
}
