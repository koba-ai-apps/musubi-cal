// identity.js - 端末の「誰が送ったか」を確かめる鍵と、招待・参加の時の一時の鍵（WebCrypto だけ・部品なし）。
//  ・署名（ECDSA P-256・SHA-256）: 端末ごとに1組。送る中身（平文 JSON）に署名を付け、受け側が送り手の公開鍵で確かめる。
//  ・一時の鍵交換（ECDH P-256）: 招待のたびに、招く側・加わる側が1組ずつ作る。組の鍵はまだ渡っていないので、join と welcome だけはこの鍵で包む。
//  ・確認コード（SAS）: 加わる側の画面に出し、招く側が打ち込む6桁。招く側の乱数 r を、相手の鍵が決まった後で明かす（先に出すのは r の hash＝commitOf だけ）。
// 鍵はどれも base64url（公開鍵は 65 バイトの非圧縮点・秘密鍵は JWK の d の 32 バイト）。push-crypto.js の VAPID の鍵と同じ形。
import { b64u, unb64u } from './push-crypto.js';

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

function jwkOf(pubB64u, dB64u) {
  const raw = unb64u(pubB64u);
  if (raw.length !== 65 || raw[0] !== 4) throw new Error('公開鍵の形が違います');
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33, 65)) };
  if (dB64u) jwk.d = dB64u;
  return jwk;
}

async function exportPair(pair) {
  const jwk = await subtle.exportKey('jwk', pair.privateKey);
  const raw = new Uint8Array(65);
  raw[0] = 4;
  raw.set(unb64u(jwk.x), 1);
  raw.set(unb64u(jwk.y), 33);
  return { pub: b64u(raw), priv: jwk.d };
}

/** 署名の鍵対 { pub, priv } を作る。VAPID の鍵対も同じ形（ES256）。 */
export async function generateSignKey() {
  return exportPair(await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']));
}

/** 文字列に署名する。戻り値は base64url（r||s の 64 バイト）。 */
export async function signText(key, text) {
  const k = await subtle.importKey('jwk', jwkOf(key.pub, key.priv), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return b64u(new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, enc.encode(text))));
}

/** 署名を確かめる。公開鍵・署名の形が違う時も false（例外にしない）。 */
export async function verifyText(pub, text, sig) {
  try {
    if (typeof pub !== 'string' || typeof sig !== 'string' || typeof text !== 'string' || !pub || !sig) return false;
    const k = await subtle.importKey('jwk', jwkOf(pub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k, unb64u(sig), enc.encode(text));
  } catch (_) { return false; }
}

/** 一時の鍵交換の鍵対 { pub, priv } を作る。 */
export async function generateEcdh() {
  return exportPair(await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']));
}

/**
 * 自分の一時の鍵（myPub・myPriv）と相手の一時の公開鍵（theirPub）から、32 バイトの共通の鍵（base64url）を作る。
 * 両側が同じ値になる。salt（招待の nonce）と info（用途の名前）で用途ごとに別の鍵にする（join 用・welcome 用）。
 */
export async function deriveKey(myPriv, myPub, theirPub, salt, info) {
  const mine = await subtle.importKey('jwk', jwkOf(myPub, myPriv), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const theirs = await subtle.importKey('raw', unb64u(theirPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: theirs }, mine, 256));
  const hk = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const out = new Uint8Array(await subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(String(salt)), info: enc.encode(String(info)) }, hk, 256));
  return b64u(out);
}

const sha256 = async (s) => new Uint8Array(await subtle.digest('SHA-256', enc.encode(s)));

/** 招く側の乱数 r の約束（招待に入れる hash）。r は申し込みを受けた後に明かす */
export async function commitOf(r) {
  return b64u(await sha256(JSON.stringify(['tsunagu commit v3', r])));
}

/**
 * 確認コード（SAS）: 「123 456」の形。招待の全文の字・加わる側の一時の公開鍵・端末の id・署名の公開鍵・招く側の乱数 r から作る。
 * r は、加わる側の鍵が決まるまで誰にも出さない。だから、間に入る人は数字が合う鍵を探せない（当たるのは1回の招待につき 100 万分の1）。
 */
export async function sasCode({ qr, joinPub, devId, signPub, r }) {
  for (const x of [qr, joinPub, devId, signPub, r]) if (typeof x !== 'string' || !x) throw new Error('確認コードの元がそろっていません');
  const h = await sha256(JSON.stringify(['tsunagu sas v3', qr, joinPub, devId, signPub, r]));
  const n = ((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0;
  const s = String(n % 1000000).padStart(6, '0');
  return s.slice(0, 3) + ' ' + s.slice(3);
}
