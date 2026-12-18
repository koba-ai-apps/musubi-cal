// group-crypto.js - 家族の組の鍵（AES-GCM 256）で中身を包む。外側の暗号（push-crypto.js の RFC 8291）とは別の、内側の暗号。
// 送る中身（JSON）→ { g, iv, ct }（base64url）。g は組の番号で、暗号の「付け足しの確かめ」にも使う（別の組の暗号文は開かない）。
import { b64u, unb64u } from './push-crypto.js';

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

export function randomBytes(n) {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}
export function randomB64u(n) { return b64u(randomBytes(n)); }
export function randomHex(n) {
  return Array.from(randomBytes(n), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 新しい組: groupId（16 バイト乱数）と groupKey（32 バイト乱数）。どちらも base64url。 */
export function generateGroup() {
  return { groupId: randomB64u(16), groupKey: randomB64u(32) };
}

function importKey(groupKey, usages) {
  return subtle.importKey('raw', unb64u(groupKey), 'AES-GCM', false, usages);
}

/** 中身（JSON にできる物）を包む。戻り値 { g, iv, ct }。 */
export async function seal(group, obj) {
  const iv = randomBytes(12);
  const key = await importKey(group.groupKey, ['encrypt']);
  const ct = new Uint8Array(await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(group.groupId), tagLength: 128 },
    key, enc.encode(JSON.stringify(obj))));
  return { g: group.groupId, iv: b64u(iv), ct: b64u(ct) };
}

/** 開く。別の組・別の鍵・改ざんは例外（呼び手は捨てる）。 */
export async function open(group, wrapper) {
  if (!wrapper || typeof wrapper !== 'object' || wrapper.g !== group.groupId
    || typeof wrapper.iv !== 'string' || typeof wrapper.ct !== 'string') {
    throw new Error('この組の中身ではありません');
  }
  const key = await importKey(group.groupKey, ['decrypt']);
  const pt = await subtle.decrypt(
    { name: 'AES-GCM', iv: unb64u(wrapper.iv), additionalData: enc.encode(group.groupId), tagLength: 128 },
    key, unb64u(wrapper.ct));
  return JSON.parse(dec.decode(pt));
}
