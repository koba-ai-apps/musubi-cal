// send.mjs - 送る係の代わり（試作1 から写した物・中身は同じ）。Node 標準の crypto だけで Web Push を送る。
//   試作2では「PC から TWA の購読へ送る」（subs/android-twa.json を渡す）のと、test_crypto.mjs の突き合わせ先に使う。
//   RFC 8291 (aes128gcm 暗号化) + RFC 8292 (VAPID, ES256 JWT)
//
// 使い方:
//   node send.mjs <購読JSONファイル> "<予定の題>" [--ttl 秒] [--urgency high]
//        [--by 名前] [--start ISO] [--end ISO] [--id ID] [--rev 数]
//
// 購読JSON（頁の「写す」で取った物）:
//   { endpoint, p256dh, auth, vapidPublicKey, vapidPrivateKey }  すべて base64url
import { createECDH, createHmac, createCipheriv, createDecipheriv, createPrivateKey, createPublicKey,
  randomBytes, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// ---------- base64url ----------
export const b64u = (buf) => Buffer.from(buf).toString('base64url');
export const unb64u = (s) => Buffer.from(s, 'base64url');

// 平文の上限。push サービスは本文全体 4096 バイトまで。
// 本文 = 先頭 86 バイト(salt16 + rs4 + idlen1 + 鍵65) + 平文 + 区切り1 + タグ16 なので 4096-86-1-16 = 3993。
export const MAX_PLAINTEXT = 3993;

// ---------- RFC 8291 暗号化 ----------
function hkdfExtract(salt, ikm) {
  return createHmac('sha256', salt).update(ikm).digest();
}
// HKDF-Expand（T(1) だけで足りる長さしか使わない: 最大32バイト）
function expandRaw(prk, info, len) {
  if (len > 32) throw new Error('len > 32 は未対応');
  return createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, len);
}

/**
 * aes128gcm で暗号化し、そのまま POST 本文にできる Buffer を返す。
 * 試験のため asPrivate(32バイト)・salt を外から渡せる。省略時は毎回ランダム。
 * 戻り値: { body, parts }  parts は途中の値（試験用）
 */
export function encryptPayload({ plaintext, uaPublic, authSecret, asPrivate, salt, rs = 4096 }) {
  const pt = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8');
  if (pt.length > MAX_PLAINTEXT) {
    throw new Error(`中身が大きすぎます（${pt.length} バイト・上限 ${MAX_PLAINTEXT}）`);
  }
  const ecdh = createECDH('prime256v1');
  if (asPrivate) ecdh.setPrivateKey(asPrivate); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(); // 65 バイト（非圧縮）
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const s = salt ?? randomBytes(16);

  const prkKey = hkdfExtract(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'latin1'), uaPublic, asPublic]);
  const ikm = expandRaw(prkKey, keyInfo, 32);
  const prk = hkdfExtract(s, ikm);
  const cek = expandRaw(prk, Buffer.from('Content-Encoding: aes128gcm\0', 'latin1'), 16);
  const nonce = expandRaw(prk, Buffer.from('Content-Encoding: nonce\0', 'latin1'), 12);

  // 1レコードだけ。最後のレコードの区切りは 0x02。
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const enc = Buffer.concat([cipher.update(Buffer.concat([pt, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1);
  s.copy(header, 0);
  header.writeUInt32BE(rs, 16);
  header.writeUInt8(asPublic.length, 20);
  const body = Buffer.concat([header, asPublic, enc]);
  return { body, parts: { ecdhSecret, prkKey, ikm, cek, nonce, asPublic, salt: s } };
}

/** 受け取り側の復号（試験の往復用）。 */
export function decryptPayload({ body, uaPrivate, uaPublic, authSecret }) {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idlen);
  const cipherText = body.subarray(21 + idlen);
  if (cipherText.length > rs) throw new Error('複数レコードは未対応');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(uaPrivate);
  const ecdhSecret = ecdh.computeSecret(asPublic);
  const prkKey = hkdfExtract(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'latin1'), uaPublic, asPublic]);
  const ikm = expandRaw(prkKey, keyInfo, 32);
  const prk = hkdfExtract(salt, ikm);
  const cek = expandRaw(prk, Buffer.from('Content-Encoding: aes128gcm\0', 'latin1'), 16);
  const nonce = expandRaw(prk, Buffer.from('Content-Encoding: nonce\0', 'latin1'), 12);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(cipherText.subarray(cipherText.length - 16));
  const plain = Buffer.concat([d.update(cipherText.subarray(0, cipherText.length - 16)), d.final()]);
  // 末尾の 0x02（最後のレコード）以降の 0 詰めを外す
  let i = plain.length - 1;
  while (i >= 0 && plain[i] === 0) i--;
  if (i < 0 || plain[i] !== 2) throw new Error('区切りが不正');
  return plain.subarray(0, i);
}

// ---------- RFC 8292 VAPID ----------
/** 公開鍵 raw(65バイト) と秘密 d(32バイト) から秘密鍵オブジェクトを作る。 */
export function vapidPrivateKeyObject(vapidPublicKey, d) {
  const pub = Buffer.isBuffer(vapidPublicKey) ? vapidPublicKey : unb64u(vapidPublicKey);
  const dd = Buffer.isBuffer(d) ? d : unb64u(d);
  return createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)), d: b64u(dd) },
    format: 'jwk',
  });
}

/** ES256 の JWT を作る。 */
export function makeVapidJwt({ audience, subject, privateKey, expSeconds }) {
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const exp = expSeconds ?? Math.floor(Date.now() / 1000) + 12 * 3600 - 60; // 12時間以内
  const claims = b64u(JSON.stringify({ aud: audience, exp, sub: subject }));
  const input = `${header}.${claims}`;
  const sig = sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `${input}.${b64u(sig)}`;
}

/** JWT を公開鍵(raw 65バイト)で検証。成功なら claims を返す。 */
export function verifyVapidJwt(jwt, vapidPublicKey) {
  const [h, c, s] = jwt.split('.');
  const pub = Buffer.isBuffer(vapidPublicKey) ? vapidPublicKey : unb64u(vapidPublicKey);
  const key = createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
    format: 'jwk',
  });
  const ok = verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, unb64u(s));
  if (!ok) throw new Error('署名が合いません');
  return JSON.parse(unb64u(c).toString('utf8'));
}

// ---------- 送信 ----------
export async function sendPush({ sub, payload, ttl = 2419200, urgency, subject = 'https://example.invalid/tsunagu-cal' }) {
  const { body } = encryptPayload({
    plaintext: JSON.stringify(payload),
    uaPublic: unb64u(sub.p256dh),
    authSecret: unb64u(sub.auth),
  });
  const audience = new URL(sub.endpoint).origin;
  const jwt = makeVapidJwt({
    audience, subject,
    privateKey: vapidPrivateKeyObject(sub.vapidPublicKey, sub.vapidPrivateKey),
  });
  const headers = {
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: String(ttl),
    Authorization: `vapid t=${jwt}, k=${sub.vapidPublicKey}`,
  };
  if (urgency) headers.Urgency = urgency;
  return fetch(sub.endpoint, { method: 'POST', headers, body });
}

// ---------- コマンド ----------
function parseArgs(argv) {
  const pos = []; const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) opt[a.slice(2)] = argv[++i];
    else pos.push(a);
  }
  return { pos, opt };
}

async function main() {
  const { pos, opt } = parseArgs(process.argv.slice(2));
  if (pos.length < 2) {
    console.error('使い方: node send.mjs <購読JSONファイル> "<予定の題>" [--ttl 秒] [--urgency high] [--by 名前] [--start ISO] [--end ISO] [--id ID] [--rev 数]');
    process.exit(2);
  }
  const sub = JSON.parse(readFileSync(pos[0], 'utf8'));
  for (const k of ['endpoint', 'p256dh', 'auth', 'vapidPublicKey', 'vapidPrivateKey']) {
    if (!sub[k]) { console.error(`購読JSONに ${k} がありません`); process.exit(2); }
  }
  const ttl = opt.ttl !== undefined ? Number(opt.ttl) : 2419200;
  if (!Number.isInteger(ttl) || ttl < 0) { console.error('--ttl は 0 以上の整数（秒）'); process.exit(2); }
  if (opt.urgency && !['very-low', 'low', 'normal', 'high'].includes(opt.urgency)) {
    console.error('--urgency は very-low / low / normal / high'); process.exit(2);
  }
  const start = opt.start ?? new Date(Date.now() + 3600e3).toISOString();
  const end = opt.end ?? new Date(Date.parse(start) + 3600e3).toISOString();
  const payload = {
    id: opt.id ?? randomBytes(6).toString('hex'),
    title: pos[1],
    start, end,
    by: opt.by ?? 'テスト送信',
    rev: opt.rev !== undefined ? Number(opt.rev) : 1,
  };
  const size = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  if (size > MAX_PLAINTEXT) {
    console.error(`中身が大きすぎて送れません（${size} バイト・上限 ${MAX_PLAINTEXT}）`);
    process.exit(1);
  }
  console.log(`送信: ${new URL(sub.endpoint).origin} ttl=${ttl}${opt.urgency ? ' urgency=' + opt.urgency : ''} 中身=${size}バイト id=${payload.id}`);
  const res = await sendPush({ sub, payload, ttl, urgency: opt.urgency });
  const text = (await res.text()).slice(0, 300);
  console.log(`状態コード: ${res.status} ${res.statusText}`);
  if (text) console.log(`本文の頭: ${text}`);
  if (res.status === 201) console.log('成功（受け付けられました。端末へ届くのは別）');
  else if (res.status === 404 || res.status === 410) console.log('購読が死んでいます（取り直しが要る）');
  else console.log('失敗');
  // process.exit だと Windows の Node で fetch の後始末とぶつかり落ちる（Assertion failed）ので終了コードだけ置く
  process.exitCode = res.status === 201 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error('エラー:', e.message); process.exit(1); });
}
