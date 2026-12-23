// protocol.js - 送る中身の形（封筒）と、大きい中身の分割（part）。
// 封筒（平文 JSON）: { v:1, g, from, seq, hlc, kind, body, vec, sup? }
//   kind: 'ev' | 'mem' | 'dev' | 'join' | 'reveal' | 'welcome' | 'reject' | 'snap' | 'part' | 'ping' | 'close'
//   reject（版 3.1）: 招く側が加わる側へ「断った（または申し込みが重なって招待を無効にした）」を伝える。join と同じ一時の鍵で包む
//   reveal（招待 v3）: 招く側が、最初の申し込みを受けた後で、確認コードの元の乱数 r を渡す { nonce, r }。join と同じ一時の鍵で包む
//   close（版 4）: 家族を作り直した端末が、古い身元・古い組の鍵で古い家族へ「作り直しました・入り直してください」を伝える { lost: [deviceId], at }。
//     受けた端末は、中身も署名も元のまま（sealPresigned で包み直して）ほかの端末へ1回だけ回す。古い版は知らない kind として捨てる
//   sup（約束への足し）: この変更が置き換えた古い seq の一覧（控えをまとめた時、受け側が「飛んだ番号」を待ち続けないため）
//   snap（全部の写し）: 相手が欲しい控えを掃除してしまった時に、welcome と同じ中身（家族・予定・端末・vec）を送る
// 署名: 封筒を JSON の文字列にして、送り手の署名の鍵で署名する。包む前の平文は { e: その文字列, s: 署名 }。
// 二重の暗号: 署名つきの平文 → 組の鍵で { g, iv, ct }（group-crypto）→ 相手の購読の鍵で RFC 8291（push-crypto）。
//   join・welcome だけは組の鍵がまだ無い（または渡す前）ので、招待の一時の鍵（ECDH）から作った鍵で包む（tag で { t, n } を付ける）。
// 平文の上限（RFC 8291 側 3993 バイト）を超える封筒は 'part' に分ける（part の1つ1つにも署名を付ける）。
//   分ける前に封筒の JSON を gzip で縮める（part の body に z:'gz'）。z の無い part は縮めていない物（前の版）として組み立てる。
//   前の版の受け手は z:'gz' の part を組み立てても読めずに捨てる（全部の写しは 1 日後にまた送られる）。
//   受け側は part を1通ずつ別のレコード（鍵 <from>:<id>#<i>）に置き、頭のレコード（<from>:<id>）は数だけ持つ（受けるたびに全部を書き直さない＝件数に比例）。
import { b64u, unb64u, MAX_PLAINTEXT } from './push-crypto.js';
import { seal, open, randomB64u } from './group-crypto.js';

export const VERSION = 1;
export const KINDS = ['ev', 'mem', 'dev', 'join', 'reveal', 'welcome', 'reject', 'snap', 'part', 'ping', 'close'];
const enc = new TextEncoder();
const dec = new TextDecoder();
const PART_EXPIRE_MS = 3 * 24 * 3600 * 1000;
// 分割の受け取りの上限（正しい全部の写し＝予定 5,000 件は数百通・展開して数 MB で通る）
const MAX_PARTS = 5000;                  // 1つの中身を分けた通数
const MAX_PART_DATA = 6000;              // 1通の data の字数（正しい1通は push の上限に収まる＝6000 字にならない）
export const MAX_INFLATED = 24 * 1024 * 1024; // 組み立てた中身（展開した後）のバイト数
const MAX_PENDING = 100;                 // 送り手1人の、そろっていない中身の数（順序が混ざって届いても消し合わない大きさ）
const MAX_PENDING_PARTS = 10000;         // 送り手1人の、そろっていない中身の通数の合計

export function byteLength(s) {
  return enc.encode(s).length;
}

/** バイト列を流し（CompressionStream・DecompressionStream）に通す。頁・サービスワーカー・Node 18 以上で同じに動く */
async function pipeBytes(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
export const gzip = (bytes) => pipeBytes(bytes, new CompressionStream('gzip'));

/** バイト列をまとめて1本にする */
function concatBytes(chunks, total) {
  const all = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  return all;
}

/** gzip を展開しながら数え、max バイトを超えたらそこで止めて例外。入力は小さく切って渡す（展開の途中で大きく膨らまない） */
export async function gunzip(bytes, max = MAX_INFLATED) {
  let at = 0;
  const src = new ReadableStream({
    pull(c) { if (at >= bytes.length) c.close(); else c.enqueue(bytes.subarray(at, (at += 4096))); },
  });
  const reader = src.pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { reader.cancel().catch(() => {}); throw new Error('中身が大きすぎます'); }
    chunks.push(value);
  }
  return concatBytes(chunks, total);
}

/** 形が合っているか（合わなければ理由の文字列・合えば null）。 */
export function checkEnvelope(env, groupId) {
  if (!env || typeof env !== 'object') return '封筒ではありません';
  if (env.v !== VERSION) return '版が違います';
  if (env.g !== groupId) return '組が違います';
  if (typeof env.from !== 'string' || !env.from) return 'from がありません';
  if (!KINDS.includes(env.kind)) return '知らない kind です';
  if (!Number.isInteger(env.seq) || env.seq < 0) return 'seq が不正です';
  if (typeof env.hlc !== 'string') return 'hlc がありません';
  if (env.vec && typeof env.vec !== 'object') return 'vec が不正です';
  return null;
}

/** 封筒に署名して包む。sign(text) は署名の文字列を返す関数（無ければ署名は空＝受け側が捨てる）。tag は包みに足す { t, n } など。 */
async function sealEnvelope(group, env, sign, tag) {
  const text = JSON.stringify(env);
  const s = sign ? await sign(text) : '';
  return { ...(await seal(group, { e: text, s })), ...(tag || {}) };
}

/** 別の端末が署名した封筒（text と署名 sig）を、中身も署名も変えずに組の鍵で包み直す（close を回す・送り直す時。小さい物だけ＝分けない） */
export async function sealPresigned(group, text, sig) {
  return seal(group, { e: text, s: sig });
}

/** 開いて、封筒と、署名の確かめに要る物（text・sig）を取り出す。別の鍵・改ざん・署名の欄が無い物は例外。 */
export async function openSigned(group, wrapper) {
  const o = await open(group, wrapper);
  if (!o || typeof o.e !== 'string' || typeof o.s !== 'string') throw new Error('署名の無い中身です');
  return { envp: JSON.parse(o.e), text: o.e, sig: o.s };
}

/**
 * 封筒を、送る形（{g, iv, ct} の配列）にする。1つに収まれば1要素、収まらなければ part に分けた複数。
 * 各要素の JSON は max バイト以内（RFC 8291 に入れる平文の上限）。
 */
export async function toWire(group, env, { max = MAX_PLAINTEXT, sign = null, tag = null } = {}) {
  const w = await sealEnvelope(group, env, sign, tag);
  if (byteLength(JSON.stringify(w)) <= max) return [w];
  const bytes = await gzip(enc.encode(JSON.stringify(env)));
  let size = 1900;
  for (;;) {
    const n = Math.ceil(bytes.length / size);
    const id = randomB64u(8);
    const wires = [];
    let ok = true;
    for (let i = 0; i < n; i++) {
      const part = {
        v: VERSION, g: env.g, from: env.from, seq: 0, hlc: env.hlc, kind: 'part',
        body: { id, i, n, z: 'gz', data: b64u(bytes.subarray(i * size, (i + 1) * size)) },
        vec: env.vec,
      };
      const pw = await sealEnvelope(group, part, sign, tag);
      if (byteLength(JSON.stringify(pw)) > max) { ok = false; break; }
      wires.push(pw);
    }
    if (ok) return wires;
    size = Math.floor(size * 0.75);
    if (size < 100) throw new Error('中身を分けても収まりません');
  }
}

/**
 * part を1つ受け取る。全部そろったら元の封筒を返す（storage の parts に途中を持つ）。そろっていなければ null。
 */
export async function addPart(storage, env, now) {
  const b = env.body;
  if (!b || typeof b.id !== 'string' || !/^[\w-]{1,64}$/.test(b.id) || !Number.isInteger(b.i) || !Number.isInteger(b.n)
    || b.n < 1 || b.n > MAX_PARTS || b.i < 0 || b.i >= b.n || typeof b.data !== 'string' || b.data.length > MAX_PART_DATA) return null;
  const key = env.from + ':' + b.id;
  // 頭（数・期限）。前の版の形（got に全部を持つ）が残っていたら作り直す。n の違う物は捨てる
  let sameN = true, fresh = false;
  await storage.update('parts', key, (old) => {
    if (old && !old.got) { if (old.n !== b.n) sameN = false; return undefined; }
    fresh = true;
    return { k: key, n: b.n, c: 0, at: now };
  });
  if (!sameN) return null;
  if (fresh) await evictParts(storage, env.from, key);
  // part 1通は自分のレコードへ（同じ part の二重は数えない）
  const pk = key + '#' + b.i;
  const ins = await storage.update('parts', pk, (old) => (old ? undefined : { k: pk, at: now, data: b.data }));
  if (!ins.changed) return null;
  const h = await storage.update('parts', key, (old) => (old && !old.got && old.n === b.n ? { ...old, c: (old.c || 0) + 1 } : undefined));
  if (!h.changed || h.new.c !== h.new.n) return null;
  // そろった。1度だけ取り出す（別の所が先に取り出していたら null）
  const took = await storage.update('parts', key, (old) => (old && old.c >= old.n ? null : undefined));
  if (!took.changed) return null;
  const chunks = [];
  let broken = false, total = 0;
  for (let i = 0; i < b.n; i++) {
    const p = await storage.get('parts', key + '#' + i);
    await storage.del('parts', key + '#' + i); // 読めない中身があっても、残りは全部片付ける
    if (broken) continue;
    try {
      const c = unb64u(p.data);
      total += c.length;
      if (total > MAX_INFLATED) broken = true; else chunks.push(c);
    } catch (_) { broken = true; }
  }
  if (broken) return null;
  const all = concatBytes(chunks, total);
  let inner;
  try { inner = JSON.parse(dec.decode(b.z === 'gz' ? await gunzip(all) : all)); } catch (_) { return null; }
  if (!inner || inner.from !== env.from) return null;
  return inner;
}

/** 送り手 from の、そろっていない中身の数と通数の合計が上限を超えたら、古い物から捨てる（今届いた keep は残す） */
async function evictParts(storage, from, keep) {
  const mine = (await storage.getAll('parts')).filter((p) => p.k.startsWith(from + ':'));
  const heads = mine.filter((p) => typeof p.data !== 'string').sort((a, b) => a.at - b.at);
  let count = heads.length, parts = heads.reduce((s, h) => s + h.n, 0);
  for (const h of heads) {
    if (count <= MAX_PENDING && parts <= MAX_PENDING_PARTS) break;
    if (h.k === keep) continue;
    for (const p of mine) if (p.k === h.k || p.k.startsWith(h.k + '#')) await storage.del('parts', p.k);
    count--;
    parts -= h.n;
  }
}

/** 3 日以上前の途中の part を捨てる。捨てた数を返す。 */
export async function expireParts(storage, now) {
  let n = 0;
  for (const p of await storage.getAll('parts')) {
    if (now - p.at > PART_EXPIRE_MS) { await storage.del('parts', p.k); n++; }
  }
  return n;
}
