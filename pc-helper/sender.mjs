// sender.mjs - つなぐ予定表の PC の「送る係」。PC の中で 127.0.0.1 だけで待ち、頁（Chrome/Edge の PWA）が作った
// 暗号化・署名済みの Web Push を、許可した送り先（FCM など）へ POST するだけ。本文は触らない・保存しない。
// アプリ（android/）の Allow.java・Relay.java と同じ決まりを JS で書いた物。Node 標準だけ（Node 18 以上）。
//
//   POST /send   {endpoint, headers, bodyBase64} → {ok, status, body(頭200字)} （断った時は ok:false と error）
//   GET  /hello  → {name, version}（動いているかの確認だけ）
//   OPTIONS      → CORS の事前確認。許した origin にだけ ACAO などを返す（Access-Control-Allow-Private-Network も）
//
// 起動: node sender.mjs [--config file.json] [--port 8793] [--origin https://...]...
//   設定ファイル: 既定は Windows が %APPDATA%\tsunagu\helper.json（他の OS は $XDG_CONFIG_HOME か ~/.config の tsunagu/helper.json）。
//   無ければ既定の値で作る。形は {"port":8793,"origins":["https://..."]}。--config で別の場所の物を使える（無くても作らない）。
//   --port・--origin を付けるとその回だけ設定ファイルより優先する（設定ファイルは書き換えない）。
import http from 'node:http';
import https from 'node:https';
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const VERSION = '1.0.16';
export const DEFAULT_PORT = 8793;
// 許す頁の origin に既定は無い（住所を決め打ちしない）。設定ファイルの origins（アプリの -Ptsunagu.url と同じ origin）に書く。
// 空のままなら、起動の時に「設定してください」と出して止まる。

const MAX_BODY = 4096;          // Web Push の本文の上限（バイト）
const MAX_REQUEST = 16 * 1024;  // 頁から受け取る JSON の上限（4096 バイトの base64 は約 5.5KB）
const HEAD_CHARS = 200;
const SEND_TIMEOUT_MS = 15000;
// 頁から受け取ってよいヘッダ（Web Push が使う物だけ）
const HEADERS = ['authorization', 'content-encoding', 'content-type', 'ttl', 'urgency', 'topic'];
const HOST_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

/** 送り先の許可。許可なら null、断るなら理由（日本語）を返す（Allow.java と同じ決まり）。 */
export function checkEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint === '') return 'endpoint がありません';
  if (endpoint.length > 2048) return 'endpoint が長すぎます';
  let u;
  try { u = new URL(endpoint); } catch (_) { return 'endpoint が URL ではありません'; }
  if (u.protocol !== 'https:') return 'https 以外は断ります';
  if (u.username !== '' || u.password !== '') return 'ユーザー名付きの URL は断ります';
  if (u.port !== '' && u.port !== '443') return '443 以外のポートは断ります';
  const host = u.hostname.toLowerCase();
  if (!HOST_RE.test(host)) return 'ホスト名が不正です';
  if (host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' || host === 'web.push.apple.com') return null;
  const win = '.notify.windows.com';
  if (host.endsWith(win) && host.length > win.length) return null;
  return '許可していないホストです: ' + host;
}

/** 本番の POST。リダイレクトは追わない（https.request は追わない）。 */
export function postHttps(endpoint, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(endpoint);
    const req = https.request({
      method: 'POST', protocol: 'https:', hostname: u.hostname, port: 443, path: u.pathname + u.search,
      headers: { ...headers, 'Content-Length': body.length }, timeout: SEND_TIMEOUT_MS,
    }, (res) => {
      const chunks = []; let got = 0;
      res.on('data', (c) => { if (got < 1024) { chunks.push(c); got += c.length; } });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8').slice(0, HEAD_CHARS) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('送り先から返事がありません（15秒）')));
    req.on('error', reject);
    req.end(body);
  });
}

function normOrigin(o) {
  try { return new URL(o).origin; } catch (_) { return null; }
}

// ---- 設定ファイル（許す origin と待つ port） ----

/** 設定ファイルの既定の場所。Windows は %APPDATA%\tsunagu\helper.json。env・platform・home は試験で差し替えるため。 */
export function defaultConfigPath(env = process.env, platform = process.platform, home = os.homedir()) {
  const base = platform === 'win32'
    ? (env.APPDATA || path.join(home, 'AppData', 'Roaming'))
    : (env.XDG_CONFIG_HOME || path.join(home, '.config'));
  return path.join(base, 'tsunagu', 'helper.json');
}

/** 設定の中身を確かめて {port, origins} にそろえる（origin は https の origin だけ・重なりは除く・空でもよい＝起動の時に止める）。不正なら Error（日本語）。 */
export function validateConfig(obj) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('設定は {"port":…, "origins":[…]} の形にしてください');
  let port = DEFAULT_PORT;
  if (obj.port !== undefined) {
    if (!Number.isInteger(obj.port) || obj.port < 1 || obj.port > 65535) throw new Error('port は 1〜65535 の整数にしてください');
    port = obj.port;
  }
  let origins = [];
  if (obj.origins !== undefined) {
    if (!Array.isArray(obj.origins)) throw new Error('origins は https の origin の配列にしてください');
    origins = [];
    for (const o of obj.origins) {
      let u;
      try { u = new URL(o); } catch (_) { throw new Error(`origins に URL でない物があります: ${String(o).slice(0, 80)}`); }
      if (u.protocol !== 'https:') throw new Error(`origins は https だけ許します: ${String(o).slice(0, 80)}`);
      if (!origins.includes(u.origin)) origins.push(u.origin);
    }
  }
  return { port, origins };
}

/** 設定を書く（確かめてから・別の名前で書いて置き換える＝途中で止まっても半端な物が残らない）。 */
export function saveConfig(file, cfg) {
  const ok = validateConfig(cfg);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(ok, null, 2) + '\n', 'utf8');
  renameSync(tmp, file);
  return ok;
}

/**
 * 設定を読む。無ければ（create=true の時）既定の値で作る。読めない・不正な時は Error で、ファイルは触らない。
 * 返す物: {config:{port,origins}, created:boolean}
 */
export function loadOrCreateConfig(file, { create = true } = {}) {
  if (!existsSync(file)) {
    if (!create) throw new Error(`設定ファイルが見つかりません: ${file}`);
    return { config: saveConfig(file, {}), created: true };
  }
  let obj;
  try { obj = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')); }
  catch (e) { throw new Error(`設定ファイルを読めません（${file}）: ${e.message}`); }
  try { return { config: validateConfig(obj), created: false }; }
  catch (e) { throw new Error(`設定ファイルが不正です（${file}）: ${e.message}`); }
}

function hostForLog(endpoint) {
  try { return new URL(endpoint).host.replace(/[^\x21-\x7e]/g, '?').slice(0, 80); } catch (_) { return '?'; }
}

/** 送る係を起こす。{server, port, close()} を返す。post は試験で差し替えるため。log は記録の出し先。 */
export function startSender({ port = DEFAULT_PORT, origins = [], post = postHttps, log = (s) => console.log(s) } = {}) {
  const allowed = new Set(origins.map(normOrigin).filter(Boolean));
  if (allowed.size === 0) return Promise.reject(new Error('許す origin が1つもありません'));
  let listenPort = port;

  const server = http.createServer(async (req, res) => {
    const t0 = Date.now();
    const origin = req.headers.origin;
    const sendJson = (code, obj, cors = false) => {
      const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Origin' };
      if (cors) {
        h['Access-Control-Allow-Origin'] = origin;
        h['Access-Control-Allow-Private-Network'] = 'true';
      }
      res.writeHead(code, h).end(JSON.stringify(obj));
    };
    try {
      // DNS リバインディング対策: Host が 127.0.0.1 か localhost の自分のポートでなければ断る
      const host = String(req.headers.host || '').toLowerCase();
      if (host !== `127.0.0.1:${listenPort}` && host !== `localhost:${listenPort}`) {
        log(`${new Date().toISOString()} 断った（Host が違う）`);
        sendJson(403, { ok: false, error: 'Host が違います' });
        return;
      }
      // 許した origin だけ受ける（Origin 無しも断る）
      if (!origin || !allowed.has(origin)) {
        log(`${new Date().toISOString()} 断った（origin が許可外または無し） ${req.method} ${String(origin || '(なし)').replace(/[^\x21-\x7e]/g, '?').slice(0, 80)}`);
        sendJson(403, { ok: false, error: 'origin が許可されていません' });
        return;
      }
      const url = new URL(req.url, 'http://x');

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'content-type',
          'Access-Control-Allow-Private-Network': 'true',
          'Access-Control-Max-Age': '600',
          Vary: 'Origin',
        }).end();
        return;
      }
      if (req.method === 'GET' && url.pathname === '/hello') {
        sendJson(200, { name: 'tsunagu-sender', version: VERSION }, true);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/send') {
        const out = await handleSend(req, post);
        log(`${new Date().toISOString()} send ${out.hostLog} ${out.json.ok ? out.json.status : '断った/失敗'} ${Date.now() - t0}ms`);
        sendJson(out.code, out.json, true);
        return;
      }
      sendJson(404, { ok: false, error: '知らない道です' }, true);
    } catch (e) {
      log(`${new Date().toISOString()} 内部エラー ${e && e.name}`);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      listenPort = server.address().port; // port=0 の時は決まった番号に
      resolve({ server, port: listenPort, close: () => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }) });
    });
  });
}

async function readLimited(req, limit) {
  const chunks = []; let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) return null;
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function handleSend(req, post) {
  const fail = (code, error, hostLog = '-') => ({ code, hostLog, json: { ok: false, status: 0, error } });
  const raw = await readLimited(req, MAX_REQUEST);
  if (raw === null) return fail(413, '大きすぎます');
  let msg;
  try { msg = JSON.parse(raw.toString('utf8')); } catch (_) { return fail(400, 'JSON が読めません'); }
  if (!msg || typeof msg !== 'object') return fail(400, 'JSON が読めません');
  const { endpoint, headers, bodyBase64 } = msg;
  const hostLog = hostForLog(endpoint);
  const refuse = checkEndpoint(endpoint);
  if (refuse) return fail(200, '断りました: ' + refuse, hostLog);
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return fail(200, 'headers がありません', hostLog);
  if (typeof bodyBase64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(bodyBase64) || bodyBase64.length % 4 !== 0) {
    return fail(200, 'bodyBase64 が不正です', hostLog);
  }
  const body = Buffer.from(bodyBase64, 'base64');
  if (body.length === 0 || body.length > MAX_BODY) return fail(200, `本文の大きさが不正です（${body.length} バイト）`, hostLog);
  const outHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!HEADERS.includes(name.toLowerCase())) return fail(200, '許可していないヘッダです: ' + name, hostLog);
    if (typeof value !== 'string' || /[\r\n]/.test(value)) return fail(200, 'ヘッダの値が不正です: ' + name, hostLog);
    outHeaders[name] = value;
  }
  try {
    const r = await post(endpoint, outHeaders, body);
    return { code: 200, hostLog, json: { ok: true, status: r.status, body: String(r.body || '').slice(0, HEAD_CHARS) } };
  } catch (e) {
    return fail(200, `送れませんでした: ${e.code || e.name}: ${e.message}`, hostLog);
  }
}

// ---- 起動（直に動かした時だけ） ----
function parseArgs(argv) {
  const out = { port: undefined, origins: [], config: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') out.port = Number(argv[++i]);
    else if (a === '--origin') out.origins.push(argv[++i]);
    else if (a === '--config') out.config = argv[++i];
    else throw new Error(`知らない引数です: ${a}`);
  }
  return out;
}

/** 引数から設定を読んで送る係を起こす（node sender.mjs と、exe の --run が使う）。起こせなければ記録して終わる（終わりの番号 1）。 */
export async function runCli(argv, { log = (s) => console.log(s), logError = (s) => console.error(s) } = {}) {
  try {
    const a = parseArgs(argv);
    const file = a.config ?? defaultConfigPath();
    const { config, created } = loadOrCreateConfig(file, { create: !a.config });
    const port = a.port ?? config.port;
    const origins = a.origins.length ? validateConfig({ origins: a.origins }).origins : config.origins;
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('port が不正です');
    if (origins.length === 0) {
      throw new Error(`許す頁の origin が設定されていません。設定してください: ${file} の "origins" に https://（頁の住所） を書くか、--origin https://... を付けて起こしてください`);
    }
    const s = await startSender({ port, origins, log });
    log(`送る係 ${VERSION}: http://127.0.0.1:${s.port} で待っています（許す origin: ${origins.join(' ')}）`);
    log(`設定ファイル: ${file}${created ? '（新しく作りました）' : ''}`);
    return s;
  } catch (e) {
    logError('起動できません: ' + e.message);
    process.exit(1);
  }
}

// exe に固める時（build-exe.mjs）はこの1行を外す（import.meta を含む行）
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runCli(process.argv.slice(2));
