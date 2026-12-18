// hlc.js - 時計（HLC＝物理ミリ秒:回数:deviceId の文字列。文字列のまま < > で比べられる）
// 端末の時計がずれても「新しい方」が決まるように、見た一番大きい時刻を引き継いで数える。
// 受け側は、受け取った記録の HLC を書き換えない（端末ごとに丸め方が違うと、同じ記録の印が端末ごとに変わって中身が永久にずれる）。
// 先の時刻（今より 5 分以上先）の記録も印はそのまま受け入れ、自分の時計（state）を進めるのは「今＋5 分」までに抑える。
export const MAX_FUTURE_MS = 5 * 60 * 1000;
// 今より 1 日を超えて先の記録は、受け側が書き換えずに「保留」して、時刻が追いついたら受ける（engine.js）。
export const HOLD_FUTURE_MS = 24 * 3600 * 1000;
const MAX_P = 9999999999999; // 13 桁
const MAX_C = 99999;         // 5 桁

const RE = /^\d{13}:\d{5}:[0-9a-z]+$/;

/** 回数 c が 5 桁に収まらなくなったら、物理の時刻を 1 つ進めて回数を 0 に戻す（形が壊れず、順番も保たれる） */
function norm(p, c) {
  if (c > MAX_C) { p += 1; c = 0; }
  if (p > MAX_P) { p = MAX_P; c = MAX_C; } // ありえない端（13 桁を超える時刻）。形だけは保つ
  return { p, c };
}

export function format(p, c, id) {
  return String(p).padStart(13, '0') + ':' + String(c).padStart(5, '0') + ':' + id;
}

/** 今より 1 日を超えて先か（保留する記録か） */
export function isFarFuture(hlc, now) {
  return parse(hlc).p > now + HOLD_FUTURE_MS;
}

export function isValid(s) {
  return typeof s === 'string' && RE.test(s);
}

export function parse(s) {
  const a = String(s).split(':');
  return { p: Number(a[0]), c: Number(a[1]), id: a.slice(2).join(':') };
}

/** 大きい方が勝ち。同じ物理時刻・回数なら deviceId の並びで決まる（文字列の比較）。 */
export function compare(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** 自分が変更する時の次の HLC。state は {p, c}。 */
export function tick(state, now, id) {
  const s = state || { p: 0, c: 0 };
  const p = Math.max(s.p, now);
  const n = norm(p, p === s.p ? s.c + 1 : 0);
  return { state: n, hlc: format(n.p, n.c, id) };
}

/** 見た記録 hlc より後に来る、deviceId の HLC（自分の変更が、先の時刻の記録に負けて消えないように）。 */
export function after(hlc, id) {
  const r = parse(hlc);
  const n = norm(r.p, r.c + 1);
  return format(n.p, n.c, id);
}

/**
 * 相手の HLC を受けた時。戻り値 { state, hlc, clamped }。
 * hlc＝記録に残す値（受け取った印そのまま）。state＝自分の時計の次の状態（物理時刻は今＋5分までに抑える）。
 * clamped＝相手の時刻が今より 5 分以上先だった（相手の時計が進んでいる）。
 */
export function receive(state, remote, now) {
  const r = parse(remote);
  const limit = now + MAX_FUTURE_MS;
  const clamped = !(r.p <= limit);
  const rp = clamped ? limit : r.p;
  const s = state || { p: 0, c: 0 };
  const p = Math.max(s.p, now, rp);
  let c;
  if (p === s.p && p === rp) c = Math.max(s.c, r.c) + 1;
  else if (p === s.p) c = s.c + 1;
  else if (p === rp) c = r.c + 1;
  else c = 0;
  return { state: norm(p, c), hlc: remote, clamped };
}
