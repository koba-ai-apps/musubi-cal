// test_helper.mjs - node test_helper.mjs で全部通ること
// sender.mjs（送る係）を別ポートで起動し、origin の許可・CORS の事前確認・送り先の許可・https 以外の拒否・設定ファイルの読み書きを確かめる。
// 本物の FCM へは送らない（post を差し替えた物で「送ろうとしたか」だけ見る）。
// 設定ファイルの試験は一時フォルダの中だけ（本物の %APPDATA%\tsunagu は触らない）。
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startSender, checkEndpoint, DEFAULT_PORT, defaultConfigPath, validateConfig, saveConfig, loadOrCreateConfig } from './sender.mjs';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tsunagu-helper-test-'));

const OK_ORIGIN = 'https://example.invalid';
const BAD_ORIGIN = 'https://evil.example';

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`ok   ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.message}`); }
}

/** fetch は Origin・Host を自由に付けられないので http で直に打つ。 */
function req(port, { method = 'GET', path = '/hello', origin, host, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (origin !== undefined) h.Origin = origin;
    if (host !== undefined) h.Host = host;
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch (_) { /* 本文なし */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(typeof body === 'string' ? body : JSON.stringify(body));
    r.end();
  });
}
const send = (port, body, origin = OK_ORIGIN) =>
  req(port, { method: 'POST', path: '/send', origin, headers: { 'Content-Type': 'application/json' }, body });

const goodHeaders = { Authorization: 'vapid t=x, k=x', 'Content-Encoding': 'aes128gcm', TTL: '60', Urgency: 'normal', 'Content-Type': 'application/octet-stream' };
const goodBody = Buffer.from('hello push').toString('base64');
const FCM = 'https://fcm.googleapis.com/fcm/send/abc';

// 送ろうとした物を記録する差し替えの post と、記録の行
const posted = [];
const logs = [];
const fakePost = async (endpoint, headers, body) => { posted.push({ endpoint, headers, body }); return { status: 201, body: 'x'.repeat(500) }; };
const s = await startSender({ port: 0, origins: [OK_ORIGIN], post: fakePost, log: (l) => logs.push(l) });
const port = s.port;

// ① 許した origin の OPTIONS に正しいヘッダ
await t('① 許した origin の OPTIONS: 204 と ACAO・Methods: POST・Headers: content-type・Allow-Private-Network: true', async () => {
  const r = await req(port, { method: 'OPTIONS', path: '/send', origin: OK_ORIGIN,
    headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type', 'Access-Control-Request-Private-Network': 'true' } });
  assert.equal(r.status, 204);
  assert.equal(r.headers['access-control-allow-origin'], OK_ORIGIN);
  assert.equal(r.headers['access-control-allow-methods'], 'POST');
  assert.equal(r.headers['access-control-allow-headers'], 'content-type');
  assert.equal(r.headers['access-control-allow-private-network'], 'true');
});
await t('① GET /hello（許した origin）: 200・版だけ・ACAO 付き', async () => {
  const r = await req(port, { origin: OK_ORIGIN });
  assert.equal(r.status, 200);
  assert.equal(r.headers['access-control-allow-origin'], OK_ORIGIN);
  assert.deepEqual(Object.keys(r.json).sort(), ['name', 'version']);
});

// ② 許していない origin は 403
await t('② 許していない origin: OPTIONS・GET・POST が全部 403 で ACAO なし', async () => {
  for (const o of [BAD_ORIGIN, 'http://example.invalid', 'https://example.invalid.evil.example', 'null']) {
    for (const m of [{ method: 'OPTIONS', path: '/send' }, { method: 'GET', path: '/hello' }, { method: 'POST', path: '/send', body: {} }]) {
      const r = await req(port, { ...m, origin: o });
      assert.equal(r.status, 403, `${m.method} origin=${o}`);
      assert.equal(r.headers['access-control-allow-origin'], undefined);
    }
  }
});
await t('② Origin 無しは 403（OPTIONS・GET・POST）', async () => {
  for (const m of [{ method: 'OPTIONS', path: '/send' }, { method: 'GET', path: '/hello' }, { method: 'POST', path: '/send', body: {} }]) {
    const r = await req(port, m);
    assert.equal(r.status, 403, m.method);
    assert.equal(r.headers['access-control-allow-origin'], undefined);
  }
});
await t('② Host が 127.0.0.1／localhost の自分のポートでなければ 403（DNS リバインディング対策）', async () => {
  const r = await req(port, { origin: OK_ORIGIN, host: 'evil.example' });
  assert.equal(r.status, 403);
  const r2 = await req(port, { origin: OK_ORIGIN, host: `localhost:${port}` });
  assert.equal(r2.status, 200);
});
await t('② 許していない origin の POST は送り先に届かない', async () => {
  const before = posted.length;
  await send(port, { endpoint: FCM, headers: goodHeaders, bodyBase64: goodBody }, BAD_ORIGIN);
  assert.equal(posted.length, before);
});

// ③ 許可外ホスト
const refused = [
  ['別ホスト', 'https://example.com/push'],
  ['http（FCM の名前）', 'http://fcm.googleapis.com/fcm/send/x'],
  ['似せた名前（後ろに足す）', 'https://fcm.googleapis.com.evil.example/fcm/send/x'],
  ['似せた名前（前に足す）', 'https://evil-fcm.googleapis.com/x'],
  ['似せた名前（道に入れる）', 'https://evil.example/fcm.googleapis.com'],
  ['@ でごまかす', 'https://fcm.googleapis.com@evil.example/x'],
  ['@ でごまかす（ユーザー名側）', 'https://user@fcm.googleapis.com@evil.example/x'],
  ['ユーザー名付き（本物のホスト）', 'https://user:pw@fcm.googleapis.com/x'],
  ['ポート違い', 'https://fcm.googleapis.com:8443/x'],
  ['ポート違い（80）', 'https://fcm.googleapis.com:80/x'],
  ['windows の似せたホスト', 'https://notify.windows.com.evil.example/x'],
  ['windows の頭が無い', 'https://notify.windows.com/x'],
  ['末尾のドット', 'https://fcm.googleapis.com./x'],
  ['mozilla の似せた名前', 'https://updates.push.services.mozilla.com.evil.example/x'],
  ['URL でない', 'not a url'],
  ['空', ''],
  ['ftp', 'ftp://fcm.googleapis.com/x'],
  ['127.0.0.1', 'https://127.0.0.1/x'],
];
await t(`③ 許可外ホスト ${refused.length} 件を断る（送り先へは1件も届かない）`, async () => {
  const before = posted.length;
  for (const [what, endpoint] of refused) {
    const r = await send(port, { endpoint, headers: goodHeaders, bodyBase64: goodBody });
    assert.equal(r.json.ok, false, `${what}: ${endpoint}`);
    assert.equal(r.json.status, 0, what);
    assert.match(r.json.error, /断りました/, what);
    assert.equal(checkEndpoint(endpoint) !== null, true, `checkEndpoint ${what}`);
  }
  assert.equal(posted.length, before);
});
await t('③ 許可する送り先（FCM・mozilla・apple・*.notify.windows.com・:443）は送ろうとする', async () => {
  const oks = [FCM, 'https://FCM.googleapis.com/x', 'https://fcm.googleapis.com:443/x', 'https://updates.push.services.mozilla.com/wpush/v2/x',
    'https://web.push.apple.com/x', 'https://par02p.notify.windows.com/w/?token=x'];
  for (const endpoint of oks) {
    posted.length = 0;
    const r = await send(port, { endpoint, headers: goodHeaders, bodyBase64: goodBody });
    assert.deepEqual([r.json.ok, r.json.status], [true, 201], endpoint);
    assert.equal(posted.length, 1, endpoint);
  }
});
await t('③ 返事は {ok, status, body} で body は頭 200 字まで', async () => {
  const r = await send(port, { endpoint: FCM, headers: goodHeaders, bodyBase64: goodBody });
  assert.equal(r.status, 200);
  assert.equal(r.headers['access-control-allow-origin'], OK_ORIGIN);
  assert.equal(r.json.body.length, 200);
});
await t('③ ヘッダは Web Push の物だけ通す・本文 4096 バイトまで・base64 の不正は断る', async () => {
  posted.length = 0;
  const bad = [
    ['Cookie', { ...goodHeaders, Cookie: 'a=b' }, goodBody],
    ['Host', { ...goodHeaders, Host: 'evil.example' }, goodBody],
    ['改行入りの値', { ...goodHeaders, TTL: '60\r\nX-Evil: 1' }, goodBody],
    ['4097 バイト', goodHeaders, Buffer.alloc(4097, 1).toString('base64')],
    ['空の本文', goodHeaders, ''],
    ['base64 でない', goodHeaders, '***'],
    ['headers 無し', undefined, goodBody],
  ];
  for (const [what, headers, bodyBase64] of bad) {
    const r = await send(port, { endpoint: FCM, headers, bodyBase64 });
    assert.equal(r.json.ok, false, what);
  }
  assert.equal(posted.length, 0);
  const r = await send(port, { endpoint: FCM, headers: { authorization: 'x', topic: 'abc' }, bodyBase64: Buffer.alloc(4096, 1).toString('base64') });
  assert.equal(r.json.ok, true, '4096 バイトちょうどは通る');
  assert.equal(posted[0].body.length, 4096);
});
await t('③ 壊れた JSON は 400・大きすぎる要求は 413', async () => {
  const r = await req(port, { method: 'POST', path: '/send', origin: OK_ORIGIN, body: '{bad' });
  assert.equal(r.status, 400);
  const r2 = await req(port, { method: 'POST', path: '/send', origin: OK_ORIGIN, body: JSON.stringify({ endpoint: FCM, pad: 'x'.repeat(20000) }) });
  assert.equal(r2.status, 413);
});

// ④ https でない宛先（自分で立てた http のサーバー）は断る
await t('④ 自分で立てた http の宛先（127.0.0.1）へは送らない（https 以外）', async () => {
  let hits = 0;
  const dest = http.createServer((q, a) => { hits++; q.resume(); a.end('should not happen'); });
  await new Promise((r) => dest.listen(0, '127.0.0.1', r));
  const dport = dest.address().port;
  try {
    // post を差し替えず、本物の送る係（postHttps）でも断ることを確かめる
    const real = await startSender({ port: 0, origins: [OK_ORIGIN], log: () => {} });
    try {
      for (const endpoint of [`http://127.0.0.1:${dport}/push`, `http://localhost:${dport}/push`, `https://127.0.0.1:${dport}/push`]) {
        const r = await send(real.port, { endpoint, headers: goodHeaders, bodyBase64: goodBody });
        assert.equal(r.json.ok, false, endpoint);
        assert.match(r.json.error, /断りました/, endpoint);
      }
    } finally { await real.close(); }
    assert.equal(hits, 0, '宛先に届いてしまった');
  } finally { dest.close(); dest.closeAllConnections?.(); }
});

// 記録に中身・鍵を出さない
await t('記録（標準出力）は送り先のホスト・状態・時間だけ（本文・Authorization を出さない）', async () => {
  const text = logs.join('\n');
  assert.ok(text.includes('send fcm.googleapis.com 201'));
  assert.ok(!text.includes(goodBody) && !text.includes('vapid') && !text.includes('/fcm/send/abc') && !text.includes('token='));
});

await s.close();

// 本物のプロセスで起動する。設定の既定の場所は env で一時フォルダへ向ける（本物の設定を触らない）。
const SENDER = fileURLToPath(new URL('./sender.mjs', import.meta.url));
async function launch(args, home) {
  const env = { ...process.env, APPDATA: home, XDG_CONFIG_HOME: home, HOME: home, USERPROFILE: home };
  const child = spawn(process.execPath, [SENDER, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env });
  let out = '', err = '';
  child.stderr.on('data', (d) => { err += d; });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { out += d; if (out.includes('設定ファイル:')) resolve(); });
    child.on('exit', (c) => reject(new Error(`起動できなかった ${c}: ${err.trim()}`)));
    setTimeout(() => reject(new Error('起動待ち切れ')), 5000);
  });
  return { child, out };
}
const freePort = () => 18793 + Math.floor(Math.random() * 1000);

// 起動の引数（本物のプロセスで）
await t('起動の引数: --port・--origin で待つ origin が替わり、既定の origin は断る', async () => {
  const home = fs.mkdtempSync(path.join(tmpRoot, 'h-'));
  const p = freePort();
  const { child } = await launch(['--port', String(p), '--origin', 'https://other.example'], home);
  try {
    assert.equal((await req(p, { origin: 'https://other.example' })).status, 200);
    assert.equal((await req(p, { origin: OK_ORIGIN })).status, 403);
  } finally { child.kill(); }
});
await t('既定の port は 8793・既定の origin は無い（空なら送る係は起こせない）', async () => {
  assert.equal(DEFAULT_PORT, 8793);
  await assert.rejects(startSender({ port: 0, log: () => {} }), /origin が1つもありません/);
  await assert.rejects(startSender({ port: 0, origins: [], log: () => {} }), /origin が1つもありません/);
  await assert.rejects(startSender({ port: 0, origins: ['not a url'], log: () => {} }), /origin が1つもありません/);
});

// ⑤ 設定ファイル
await t('⑤ 設定の既定の場所: Windows は %APPDATA%\\tsunagu\\helper.json・他は XDG か ~/.config', () => {
  assert.equal(defaultConfigPath({ APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'win32', 'C:\\Users\\a'),
    path.join('C:\\Users\\a\\AppData\\Roaming', 'tsunagu', 'helper.json'));
  assert.equal(defaultConfigPath({}, 'win32', path.join('H', 'a')), path.join('H', 'a', 'AppData', 'Roaming', 'tsunagu', 'helper.json'));
  assert.equal(defaultConfigPath({ XDG_CONFIG_HOME: '/x' }, 'linux', '/home/a'), path.join('/x', 'tsunagu', 'helper.json'));
  assert.equal(defaultConfigPath({}, 'linux', '/home/a'), path.join('/home/a', '.config', 'tsunagu', 'helper.json'));
});
await t('⑤ 設定の確かめ: 足りない所は既定で補い・origin は正規化して重なりを除き・https 以外や不正は断る', () => {
  assert.deepEqual(validateConfig({}), { port: 8793, origins: [] });
  assert.deepEqual(validateConfig({ origins: [] }), { port: 8793, origins: [] });
  assert.deepEqual(validateConfig({ port: 9000, origins: ['https://A.example/path?x=1', 'https://a.example', 'https://b.example:8443/'] }),
    { port: 9000, origins: ['https://a.example', 'https://b.example:8443'] });
  const bad = [null, [], 'x', { port: 0 }, { port: 70000 }, { port: '8793' }, { port: 1.5 }, { origins: 'https://a.example' },
    { origins: ['http://a.example'] }, { origins: ['not a url'] }, { origins: [1] }, { origins: ['https://a.example', ''] }];
  for (const b of bad) assert.throws(() => validateConfig(b), Error, JSON.stringify(b));
});
await t('⑤ 設定ファイルが無ければ既定で作り・あれば読み・作り直さない（手で書いた値を残す）', () => {
  const file = path.join(tmpRoot, 'a', 'tsunagu', 'helper.json');   // フォルダごと無い
  const first = loadOrCreateConfig(file);
  assert.equal(first.created, true);
  assert.deepEqual(first.config, { port: 8793, origins: [] });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { port: 8793, origins: [] });
  fs.writeFileSync(file, JSON.stringify({ port: 9001, origins: ['https://mine.example'] }));
  const second = loadOrCreateConfig(file);
  assert.equal(second.created, false);
  assert.deepEqual(second.config, { port: 9001, origins: ['https://mine.example'] });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { port: 9001, origins: ['https://mine.example'] });
  // 先頭に BOM があっても読める（Windows のメモ帳で保存した時）
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify({ origins: ['https://bom.example'] }));
  assert.deepEqual(loadOrCreateConfig(file).config, { port: 8793, origins: ['https://bom.example'] });
});
await t('⑤ 設定の書き込み: 確かめてから書き・読み戻せ・一時ファイルが残らない・不正な物は書かず元を残す', () => {
  const dir = path.join(tmpRoot, 'b');
  const file = path.join(dir, 'helper.json');
  saveConfig(file, { port: 8800, origins: ['https://one.example', 'https://two.example'] });
  assert.deepEqual(loadOrCreateConfig(file).config, { port: 8800, origins: ['https://one.example', 'https://two.example'] });
  const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => saveConfig(file, { port: 8800, origins: ['http://bad.example'] }));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir), ['helper.json']);
});
await t('⑤ 壊れた・不正な設定は読めずにファイルを書き換えない・--config で無い物は作らず断る', () => {
  const dir = path.join(tmpRoot, 'c');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'helper.json');
  for (const text of ['{bad', '[]', '{"port":"x"}', '{"origins":["http://a.example"]}', '']) {
    fs.writeFileSync(file, text);
    assert.throws(() => loadOrCreateConfig(file), /設定ファイル/, text);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
  const none = path.join(dir, 'none.json');
  assert.throws(() => loadOrCreateConfig(none, { create: false }), /見つかりません/);
  assert.equal(fs.existsSync(none), false);
});
await t('⑤ 起動: 設定ファイルが無ければ既定の場所に（origins 空で）作り、「設定してください」と出して止まる・あれば port と origin を設定どおりに使う', async () => {
  const home = fs.mkdtempSync(path.join(tmpRoot, 'h-'));
  const file = defaultConfigPath({ APPDATA: home, XDG_CONFIG_HOME: home }, process.platform, home);
  // 作る方（origin が空なので起こせない）
  await assert.rejects(launch(['--port', String(freePort())], home), /設定してください/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { port: 8793, origins: [] });
  // 空の設定のまま --origin を付けた時は、その回だけ使える（設定ファイルは書き換えない）
  const p1 = freePort();
  const a = await launch(['--port', String(p1), '--origin', OK_ORIGIN], home);
  try {
    assert.doesNotMatch(a.out, /新しく作りました/);
    assert.equal((await req(p1, { origin: OK_ORIGIN })).status, 200);
    assert.equal((await req(p1, { origin: 'https://mine.example' })).status, 403);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { port: 8793, origins: [] });
  } finally { a.child.kill(); }
  // 設定を書き換えて起動し直す（port も設定から）
  const p2 = freePort() + 1000;
  fs.writeFileSync(file, JSON.stringify({ port: p2, origins: ['https://mine.example'] }));
  const b = await launch([], home);
  try {
    assert.doesNotMatch(b.out, /新しく作りました/);
    assert.equal((await req(p2, { origin: 'https://mine.example' })).status, 200);
    assert.equal((await req(p2, { origin: OK_ORIGIN })).status, 403);
  } finally { b.child.kill(); }
});
await t('⑤ 起動: 壊れた設定では起動せず（理由を出して終わり）・設定ファイルはそのまま', async () => {
  const home = fs.mkdtempSync(path.join(tmpRoot, 'h-'));
  const file = defaultConfigPath({ APPDATA: home, XDG_CONFIG_HOME: home }, process.platform, home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{bad');
  await assert.rejects(launch(['--port', String(freePort())], home), /設定ファイルを読めません/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{bad');
});

fs.rmSync(tmpRoot, { recursive: true, force: true });

console.log(`\n${pass} 件合格・${fail} 件失敗`);
process.exit(fail ? 1 : 0);
