// push-crypto.js - 試作2。Web Push の暗号化と署名を、ブラウザの WebCrypto だけで行う（部品なし）。
//   RFC 8291（aes128gcm で本文を暗号化）+ RFC 8292（VAPID・ES256 の JWT）
//   試作1の send.mjs（Node の crypto）と同じ結果になる（test_crypto.mjs で RFC 8291 付録A と突き合わせる）。
//
// 頁は暗号化と署名までを済ませ、返す物 {endpoint, headers, bodyBase64} の「送る POST」だけを
// アプリの中身（Kotlin/Java）が行う（頁から FCM へは CORS で送れないため）。
const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

// ---------- base64 ----------
export function b64u(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64u(s) {
  const p = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(p);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
/** 標準の base64（POST の本文を Kotlin へ渡す用）。 */
export function b64(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function concat(...parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// 平文の上限。push サービスは本文全体 4096 バイトまで。
// 本文 = 先頭 86 バイト(salt16 + rs4 + idlen1 + 鍵65) + 平文 + 区切り1 + タグ16 なので 4096-86-1-16 = 3993。
export const MAX_PLAINTEXT = 3993;

// ---------- RFC 8291 ----------
async function hkdf(salt, ikm, info, bits) {
  const key = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bits));
}

function ecJwk(pubRaw, d) {
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u(pubRaw.subarray(1, 33)), y: b64u(pubRaw.subarray(33, 65)) };
  if (d) jwk.d = b64u(d);
  return jwk;
}

/**
 * aes128gcm で暗号化し、そのまま POST 本文にできる Uint8Array を返す。
 * 試験のため asPrivate(32バイト)+asPublic(65バイト)・salt を外から渡せる。省略時は毎回ランダム。
 * 戻り値: { body, parts }  parts は途中の値（試験用）
 */
export async function encryptPayload({ plaintext, uaPublic, authSecret, asPrivate, asPublic, salt, rs = 4096 }) {
  const pt = typeof plaintext === 'string' ? enc.encode(plaintext) : plaintext;
  if (pt.length > MAX_PLAINTEXT) {
    throw new Error(`中身が大きすぎます（${pt.length} バイト・上限 ${MAX_PLAINTEXT}）`);
  }
  let asPriv, asPub;
  if (asPrivate) {
    if (!asPublic) throw new Error('asPrivate を渡す時は asPublic も要ります（試験用）');
    asPriv = await subtle.importKey('jwk', ecJwk(asPublic, asPrivate), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    asPub = asPublic;
  } else {
    const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    asPriv = pair.privateKey;
    asPub = new Uint8Array(await subtle.exportKey('raw', pair.publicKey)); // 65 バイト（非圧縮）
  }
  const uaKey = await subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: uaKey }, asPriv, 256));
  const s = salt ?? globalThis.crypto.getRandomValues(new Uint8Array(16));

  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPub);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 256);
  const cek = await hkdf(s, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 128);
  const nonce = await hkdf(s, ikm, enc.encode('Content-Encoding: nonce\0'), 96);

  // 1レコードだけ。最後のレコードの区切りは 0x02。AES-GCM の出力は 暗号文 + 16 バイトのタグ。
  const aes = await subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const padded = concat(pt, Uint8Array.of(2));
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aes, padded));

  const header = new Uint8Array(21);
  header.set(s, 0);
  new DataView(header.buffer).setUint32(16, rs, false);
  header[20] = asPub.length;
  const body = concat(header, asPub, ct);
  return { body, parts: { ecdhSecret, ikm, cek, nonce, asPublic: asPub, salt: s } };
}

// ---------- RFC 8292 VAPID ----------
/** ES256 の JWT を作る。vapidPublicKey は base64url の raw(65バイト)、vapidPrivateKey は base64url の d(32バイト)。 */
export async function makeVapidJwt({ audience, subject, vapidPublicKey, vapidPrivateKey, expSeconds }) {
  const pub = unb64u(vapidPublicKey);
  const key = await subtle.importKey('jwk', ecJwk(pub, unb64u(vapidPrivateKey)), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = expSeconds ?? Math.floor(Date.now() / 1000) + 12 * 3600 - 60; // 12時間以内
  const claims = b64u(enc.encode(JSON.stringify({ aud: audience, exp, sub: subject })));
  const input = `${header}.${claims}`;
  // WebCrypto の ECDSA の署名は r||s の64バイト（JWT の ES256 と同じ形）
  const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(input)));
  return `${input}.${b64u(sig)}`;
}

// ---------- 送る POST の中身 ----------
/**
 * 相手の購読（endpoint・p256dh・auth）と相手の VAPID 鍵から、送る POST の中身を作る。
 * 戻り値: { endpoint, headers:{Authorization,'Content-Encoding',TTL,Urgency,'Content-Type'}, bodyBase64 }
 * payload は文字列かオブジェクト（オブジェクトは JSON にする）。
 */
export async function buildPushRequest({ sub, vapidPublicKey, vapidPrivateKey, payload, ttl = 2419200, urgency = 'normal',
  subject = 'https://example.invalid/tsunagu-cal', expSeconds, asPrivate, asPublic, salt }) {
  if (!sub || !sub.endpoint || !sub.p256dh || !sub.auth) throw new Error('購読に endpoint・p256dh・auth が要ります');
  if (!vapidPublicKey || !vapidPrivateKey) throw new Error('相手の VAPID 鍵が要ります');
  if (!Number.isInteger(ttl) || ttl < 0) throw new Error('ttl は 0 以上の整数（秒）');
  if (!['very-low', 'low', 'normal', 'high'].includes(urgency)) throw new Error('urgency は very-low / low / normal / high');
  const plaintext = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const { body } = await encryptPayload({
    plaintext, uaPublic: unb64u(sub.p256dh), authSecret: unb64u(sub.auth), asPrivate, asPublic, salt,
  });
  const jwt = await makeVapidJwt({
    audience: new URL(sub.endpoint).origin, subject, vapidPublicKey, vapidPrivateKey, expSeconds,
  });
  return {
    endpoint: sub.endpoint,
    headers: {
      Authorization: `vapid t=${jwt}, k=${vapidPublicKey}`,
      'Content-Encoding': 'aes128gcm',
      TTL: String(ttl),
      Urgency: urgency,
      'Content-Type': 'application/octet-stream',
    },
    bodyBase64: b64(body),
  };
}
