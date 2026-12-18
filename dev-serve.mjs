// 試しの配り口: web/ を配り、/.well-known/assetlinks.json をアプリの名前と指紋から作って返す。
// 127.0.0.1 だけで待つ。外へは Tailscale の serve などで見せる（本番は静的な置き場に web/ と assetlinks.json を置くだけ）。
//   node dev-serve.mjs [--port 8795] [--package io.github.kobaaiapps.musubi] [--fingerprint-file android/build/fingerprint.txt]
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const port = Number(arg('--port', 8795));
const pkg = arg('--package', 'io.github.kobaaiapps.musubi');
const fpFile = arg('--fingerprint-file', join(here, 'android', 'build', 'fingerprint.txt'));
const webDir = resolve(arg('--web', join(here, 'web')));   // 試しの時に、ある版の写し（git archive）を配る
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

const fingerprint = (await readFile(fpFile, 'utf8')).trim().split(/\r?\n/)[0].trim();
if (!/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(fingerprint)) throw new Error('指紋の形が違います: ' + fpFile);
const assetlinks = JSON.stringify([{
  relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.use_as_origin'],
  target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: [fingerprint] },
}], null, 2);

let drop = '';
http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    // 試しの間だけの受け渡し口（端末どうしの試しで招待の文字列を渡す）。--drop を付けた時だけ有効。
    if (process.argv.includes('--drop') && url.pathname === '/dev/drop') {
      if (req.method === 'POST') { let b = ''; for await (const c of req) { b += c; if (b.length > 20000) break; } drop = b; res.writeHead(204).end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end(drop); return;
    }
    if (url.pathname === '/.well-known/assetlinks.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(assetlinks);
      return;
    }
    let p = normalize(decodeURIComponent(url.pathname)).replace(/^([\\/]|\.\.)+/, '');
    if (p === '' || p.endsWith('/') || p.endsWith('\\')) p += 'index.html';
    const file = join(webDir, p);
    if (!file.startsWith(webDir)) { res.writeHead(403).end(); return; }
    const data = await readFile(file);
    const headers = { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' };
    if (p === 'sw.js') headers['Service-Worker-Allowed'] = '/';
    res.writeHead(200, headers);
    res.end(data);
  } catch (e) {
    res.writeHead(e.code === 'ENOENT' ? 404 : 500).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/ （${pkg}）`));
