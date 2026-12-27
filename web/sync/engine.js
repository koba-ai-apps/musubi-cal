// engine.js - 予定表の中身の本体（同期の約束 v1）。頁・sw.js・試験（Node）から同じに動く。
// 環境に依らない: 保存（storage）・時計（now）・送る道（transport）・購読（subscribe）は外から渡す。
//   env = { storage, now?, transport?, subscribe?, unsubscribe?, kind?, emit?, notify?, randomHex?, stopWhenStranded? }
//   notify(通知の中身) … 頁から出す端末の通知（受け取りの道の外で端末が増えた時）。無ければ登録済みのサービスワーカーで出す
//   transport = { send({endpoint, headers, bodyBase64}) → {ok, status}（送れなければ例外）, state?() → 'unknown'|'twa'|'helper'|'none', onReady?(cb)＝送る道がつなぎ直った時（送り待ちをすぐ送る） }
//   subscribe(vapidPublicKeyB64u, {ask}) → {endpoint, p256dh, auth} か null（頁だけ。sw.js では渡さない）
//   unsubscribe() … 今の購読を、通知の許可の状態によらず解約する（頁だけ。家族を作り直す・入り直す時に古い宛先を使えなくする）
//   lock(name, fn) … navigator.locks.request と同じ形の鍵（頁と sw.js の両方に渡す。無ければ engine の中だけの鍵）
//   stopWhenStranded … 試験用の上書き（既定は下の STOP_SENDING_WHEN_STRANDED）
//   emit(type, payload) … 'change'・'sync'・'join'（頁が画面へ知らせる）
// 戻す Store 互換の関数（ui-contract.md の 3 章）に加え、受け取り（receive）・開いた時（onOpen）・頁の反応（afterPush）を持つ。
import { b64u, unb64u, buildPushRequest } from './push-crypto.js';
import * as H from './hlc.js';
import * as G from './group-crypto.js';
import * as I from './identity.js';
import * as P from './protocol.js';
import * as C from './calendar.js';

export const APP_VERSION = '1.0.24';
export const BUILD_DATE = '2026-12-27';

const TEN_MIN = 10 * 60 * 1000;
const PING_INTERVAL = 5 * 60 * 1000; // 頁を開くたびに確かめ合いの ping を送るが、5分以内にもう送っていれば送らない（他の端末に静かな通知が並ばないように）
const RESEND_BATCH = 20;
const SENT_MARKS = 5000;               // 相手ごとに「送った時刻」を覚える控えの数
const RESEND_QUIET = 10 * 60 * 1000;
// 定期の同期で、返事（便り）の無い端末へ同じ物を送り直す間・確かめ合う間。1 時間から倍々に広げ、1 日で頭打ち
const RESEND_SLOW = 3600 * 1000;
const RESEND_SLOW_MAX = 24 * 3600 * 1000;
const BULK_LOCK = 'tsunagu-bulk';     // まとめて書く（読み込み・写しの橋）と、その控えを積む所を順番にする鍵の名前
const OUTBOX_MAX_AGE = 28 * 24 * 3600 * 1000;
const TTL_DEFAULT = 28 * 24 * 3600;
const DAY_MS = 24 * 3600 * 1000;
const SNAP_AGAIN = DAY_MS;            // 全部の写しを送った相手へ、同じ欠けでもう一度送るまでの間
const JOIN_RETRY_MAX = DAY_MS;        // 加わる側が join を送り直す期間（welcome が来るまで・頁を開くたび）
const JOIN_RETRY_GAP = 60 * 1000;     // 頁を開いた時の送り直しの最小の間隔
const WELCOME_LATE = 10 * 60 * 1000;  // 送り直しの期間の後、遅れて届く welcome を待つ時間（申し込みから 24 時間 10 分を過ぎたら断り、一時の鍵を消す）
const ACCEPT_GRACE = TEN_MIN;         // 招待の期限（10 分）の後、申し込みを見比べて受け入れてよい時間
const MAX_JOIN_RECORDS = 4;           // 1つの招待に控える申し込みの数（断った物も数える）。超えた分は控えも返事もしない
const MAX_CODE_TRIES = 3;             // 招く側が確認の数字を間違えてよい回数。超えたら招待は無効
const REVEAL_GAP = 30 * 1000;         // 同じ申し込みがまた来た時に、乱数 r を送り直す最小の間隔
const MAX_REVEAL_SENDS = 10;          // 1つの申し込みへ r を送る回数
const REUSE_LEFT = 2 * 60 * 1000;     // 画面を開き直した時に同じ QR を出すのは、期限がこれより多く残っている招待だけ
const MAX_REPLACES = 3;               // 読み直しで id を作り直した端末が、申し込みに添える前の身元の数
const MAX_REJECT_SENDS = 3;           // 1つの申し込みへ断りを送る回数。期限（招待＋受け入れの猶予）の後は送り直しを積まない（数字を打たれず期限が切れた申し込みへの断りは別）
const MAX_TITLE = 1000;               // 画面で入れる予定の題の字数
const MAX_MEMO = 20000;               // 画面で入れる予定のメモの字数
const MAX_NAME = 100;                 // 画面で入れるメンバーの名前の字数
// 受け取り・取り込みで控える字数の上限（超える分は切る）。画面の上限より大きくする＝前の版で入れた長い中身を、ほかの所の直しで欠けさせない
const KEEP_TITLE = 10000;
const KEEP_MEMO = 100000;
const KEEP_NAME = 1000;
// 受け取る記録の、題・メモ・名前の他の欄の上限。正しい記録（前の版・取り込んだ長い id・長い除外の並び）より大きくする
const KEEP_ID = 2000;                 // 予定・家族の id（超える記録は断る＝切ると別の記録と重なる）
const KEEP_DATE = 64;                 // 始まり・終わり・除外の日
const KEEP_MEMBERS = 500;             // 予定に付く家族の数
const KEEP_EXCLUDE = 40000;           // 除外の日の数（毎日の繰り返しで約 100 年）
const DEVICE_ID = /^[0-9a-z]{4,32}$/; // 端末の id の形
const HELD_MAX = 500;                 // 先の時刻で保留する記録の上限（あふれたら一番先の物から捨てる）
const KEY_JOIN = 'tsunagu join v3';
const KEY_WELCOME = 'tsunagu welcome v3';
const STRANDED_AFTER = 12 * 3600 * 1000; // 届かない（410・404）端末を「取り残された見込み」に数えるまでの間（招待の後の VAPID の作り直しで一時的に届かないだけの端末を数えない）
const FAMILY_LOCK = 'tsunagu-family'; // 頁とサービスワーカーで、受け取り（receive）と作り直し・入り直しの段を順番にする鍵の名前
const STALE_ENVELOPE = 65 * DAY_MS;   // これより前に作られた予定・写しの包みは受けない（正しい物は、控えの期限 28 日＋配達の期限 28 日の中で届く。残りは時計のずれの分）。消した印を残す期間より短くする
const TOMB_KEEP = 75 * DAY_MS;        // 予定の消した印を蔵から消すまでの最短（消した時刻から。家族の端末全部の受け取りが確かめられても、これより前は消さない）
const SILENT_AFTER = 90 * DAY_MS;     // 家族のほかの端末から届き続けているのに、この間何も届かない端末に「応答が無い」の印（silentDays）を付ける。外すかは人が決める

/** env.lock が無い時の鍵（同じ engine の中だけで順番にする。頁と sw の間は env.lock＝navigator.locks で） */
export function makeLocalLock() {
  const tails = new Map();
  return (name, fn) => {
    const run = (tails.get(name) || Promise.resolve()).then(() => fn());
    tails.set(name, run.catch(() => {}));
    return run;
  };
}
// 取り残された見込み（maybeStranded）の時に、家族へ送るのも止めるか。2026-12-17 作り手 の決定: 自動では止めない（画面が開いた時に［入り直す］［このまま使う］の2択）。
// true にすると、止める所は deliver の sendBlocked の1か所
const STOP_SENDING_WHEN_STRANDED = false;
// 家族を作り直す・入り直す時に消す家族の情報（joinWithQr で最初の設定をやり直す時も同じ一覧）。組（group）を先に消す＝途中で落ちても古い家族へ送らない。
// 残す物: 予定・家族（events・members）・自分の名前（profile・meId）・設定・時計（hlc）・最初の設定済み（setupDone）・閉じた家族の一覧（closedGroups）・閉じる控え（closeOut）
const FAMILY_META = ['group', 'vec', 'seq', 'peers', 'invites', 'welcomePending', 'rejectPending', 'joinOthers', 'vapidExposed',
  'join', 'welcomeHeld', 'joinRefused', 'lastReceivedAt', 'removedSelf', 'held', 'familyClosed', 'closeRelay', 'lwPending', 'selfUnsent', 'bulkPending'];
const FAMILY_STORES = ['devices', 'outbox', 'parts'];
const EXPIRED = '招待の期限が切れています。もう一度、招く側で作り直してください';
const OLD_INVITE = '招く側のむす日が古い版です。招く側でむす日を開き直して、QR コードを作り直してもらってください';
const NEW_INVITE = 'この端末のむす日が古い版です。むす日を開き直してから、もう一度読み取ってください';
const NO_NOTIFY = 'この端末で通知を受け取れないため、参加を申し込めません。通知を許可してから、もう一度読み取ってください';
const NO_HELD = '参加を確かめられません（もう済んだか、期限が切れたか、断られています）';
const CLOSED_GROUP = 'この招待は作り直す前のグループのものです。作り直したグループの招待を読み取ってください';
const CLOSED_NO_INVITE = 'このグループは作り直されました。招待はできません。「入り直す」を押してください';

export const DEFAULT_SETTINGS = {
  theme: 'washi', themeAuto: false, startView: 'month',
  showRokuyo: true, showHolidays: true, showBirthdays: true, showTimeInMonth: false, // 月は時刻を出さない（2026-12-17 作り手「時間が入ってると内容が分からない」）
  textSize: 'normal',
  // 文字の大きさのスライダー（％・70〜140・5刻み）: head＝見出し・date＝日付・event＝予定。null の間は textSize から読む（2026-12-18 作り手）
  textScale: null,
  notify: { familyChange: true, beforeEvent: true, mine: false },
  serverUrl: '',
};

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
/** 「この日だけ直す・消す」の記録の id（繰り返しの予定の id と、直した回の元の始まりの日から決まる） */
export const overrideId = (of, occ) => of + '~' + occ;
const iso = (ms) => new Date(ms).toISOString();
/** 前の身元の鍵で署名する文（この招待の申し込みで、前の id の端末が今の id に替わった） */
const replaceText = (oldId, newId, nonce) => 'tsunagu replace v1|' + JSON.stringify([oldId, newId, nonce]);

/** 予定・メンバーの色は #rrggbb だけ（それ以外は d） */
const hexColor = (c, d) => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : d);
/** 字数で切る（2 つで 1 字の文字の途中では切らない） */
function clip(v, max) {
  const s = String(v ?? '');
  if (s.length <= max) return s;
  const c = s.charCodeAt(max - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max);
}

const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= KEEP_ID;
/** 定期の同期で、n 回送って返事の無い相手へ次に送るまでの間 */
const slowGap = (n) => Math.min(RESEND_SLOW * 2 ** (n - 1), RESEND_SLOW_MAX);
/** 応答の無い日数（SILENT_AFTER 以上の時だけ・それより短ければ 0）。ほかの端末から最後に届いた時刻（last）との差＝この端末自身が長く閉じていた分は数えない */
function silentDays(pe, last) {
  const seen = pe && (pe.lastSeen || pe.knownAt);
  return seen && last && last - seen >= SILENT_AFTER ? Math.floor((last - seen) / DAY_MS) : 0;
}

/** 予定の日時（'YYYY-MM-DD' か 'YYYY-MM-DDTHH:mm'・端末の時刻）→ ISO 8601 の瞬間。アプリのウィジェットが読む形。 */
export function instantOf(s) {
  const d = new Date(String(s).length <= 10 ? s + 'T00:00' : s);
  return isNaN(d) ? String(s) : d.toISOString();
}

export function createEngine(env) {
  const st = env.storage;
  const now = env.now || (() => Date.now());
  const transport = env.transport || null;
  const emit = env.emit || null;
  const rndHex = env.randomHex || G.randomHex;
  const stopWhenStranded = env.stopWhenStranded ?? STOP_SENDING_WHEN_STRANDED;
  // 頁から出す端末の通知（受け取りの道では sw.js が戻り値を出す）。env.notify が無ければ、登録済みのサービスワーカーで出す（無い所では何もしない）
  const notify = env.notify || (async (note) => {
    const reg = await globalThis.navigator?.serviceWorker?.getRegistration?.();
    if (!reg?.showNotification) return;
    const url = (p) => new URL(p, reg.scope).href;
    await reg.showNotification(note.title, { body: note.body, tag: note.tag, silent: !!note.silent, icon: url('icons/icon-192.png'), badge: url('icons/badge-96.png'), data: { url: './' } });
  });

  const bgSet = new Set();
  let inflight = 0;
  let netFailed = false;
  let lastError = null;
  let syncTimer = null;
  let groupLock = null;
  let relaying = false;
  let relayAgain = false;
  let resetRun = null; // 走っている作り直し・入り直し（頁の中で1本だけ）
  const lockImpl = env.lock || makeLocalLock();
  const withLock = (fn) => lockImpl(FAMILY_LOCK, fn);
  const catching = new Set();
  const catchDirty = new Set();

  // ---------- 蔵の近道 ----------
  const metaGet = (k) => st.get('meta', k);
  const metaSet = (k, v) => st.put('meta', k, v);
  const metaUpd = (k, fn) => st.update('meta', k, fn);

  function bg(p) {
    const t = Promise.resolve(p).catch((e) => { lastError = e; }).finally(() => bgSet.delete(t));
    bgSet.add(t);
    return t;
  }
  async function idle() {
    while (bgSet.size) await Promise.allSettled([...bgSet]);
  }
  // 送る道が（つなぎ直して）使えるようになった（アプリの橋の新しい port）: 送り待ちをすぐ送る（頁を開き直すのを待たない）
  if (transport && transport.onReady) transport.onReady(() => { netFailed = false; bg(sync()); });
  function fire(type, payload) {
    if (emit) { try { emit(type, payload); } catch (_) { /* 画面側の例外で止めない */ } }
  }
  function notifySyncSoon() {
    if (!emit || syncTimer) return;
    syncTimer = setTimeout(async () => {
      syncTimer = null;
      try { fire('sync', await syncStatus()); } catch (_) { /* 無視 */ }
    }, 0);
  }

  // ---------- 自分の端末 ----------
  /** 自分の端末: deviceId・VAPID の鍵対（push を受ける用）・署名の鍵対（送る中身に署名する用）・購読・種類 */
  async function ensureSelf() {
    const cur = await metaGet('self');
    if (cur && cur.signKey) return cur;
    if (cur) { // 署名の鍵が無い古い記録: 足す
      const signKey = await I.generateSignKey();
      const r = await metaUpd('self', (old) => (old && !old.signKey ? { ...old, signKey } : undefined));
      return r.new;
    }
    const cand = { deviceId: rndHex(6), vapid: await I.generateSignKey(), signKey: await I.generateSignKey(), sub: null, kind: env.kind || 'pc' };
    const r = await metaUpd('self', (old) => (old ? undefined : cand));
    return r.new;
  }
  const getGroup = () => metaGet('group');
  async function getMeId() { return metaGet('meId'); }

  // ---------- 時計・番号・「受け取り済み」の表 ----------
  async function nextHlc() {
    const self = await ensureSelf();
    let out;
    await metaUpd('hlc', (s) => { const t = H.tick(s, now(), self.deviceId); out = t.hlc; return t.state; });
    return out;
  }
  async function hlcBump(hlc) {
    await metaUpd('hlc', (s) => H.receive(s, hlc, now()).state);
  }
  async function nextSeq() {
    let out;
    await metaUpd('seq', (n) => { out = (n || 0) + 1; return out; });
    return out;
  }
  function normVec(e) {
    e.e = [...new Set(e.e)].filter((x) => x > e.b).sort((a, b) => a - b);
    while (e.e.length && e.e[0] <= e.b + 1) e.b = Math.max(e.b, e.e.shift());
  }
  /** 相手 from の変更の番号を「受け取った」と記す。連続して受け取った所までが base になる。 */
  async function markReceived(from, seqs) {
    await metaUpd('vec', (v) => {
      v = v || {};
      const e = v[from] || (v[from] = { b: 0, e: [] });
      for (const s of seqs) if (Number.isInteger(s) && s > e.b) e.e.push(s);
      normVec(e);
      return v;
    });
  }
  async function adoptBases(map, exceptId) {
    await metaUpd('vec', (v) => {
      v = v || {};
      for (const [id, n] of Object.entries(map || {})) {
        if (id === exceptId || !Number.isInteger(n)) continue;
        const e = v[id] || (v[id] = { b: 0, e: [] });
        e.b = Math.max(e.b, n);
        normVec(e);
      }
      return v;
    });
  }
  /** 送る中身に付ける vec（各端末から受け取った連続の最大 seq。自分の所は自分の今の seq） */
  async function vecMap() {
    const self = await ensureSelf();
    const v = (await metaGet('vec')) || {};
    const out = {};
    for (const [id, e] of Object.entries(v)) out[id] = e.b;
    out[self.deviceId] = (await metaGet('seq')) || 0;
    return out;
  }
  async function peerUpd(id, fn) {
    await metaUpd('peers', (all) => { all = all || {}; const pe = all[id] || (all[id] = {}); fn(pe); return all; });
  }
  const getPeers = async () => (await metaGet('peers')) || {};

  // ---------- 記録（予定・家族・端末）の形 ----------
  function pick(o, ks) { const r = {}; for (const k of ks) if (o[k] !== undefined) r[k] = o[k]; return r; }

  function sanitizeEvent(r) {
    if (!r || !isId(r.id) || !H.isValid(r.hlc)) return null;
    // 「この日だけ直す・消す」の記録（版5）: of＝繰り返しの予定の id・occ＝直した回の元の始まりの日・cancel＝その回を消した。
    // id は overrideId(of, occ) に決まる＝同じ回を2台で直すと同じ記録になり、新しい方（HLC）が残る
    const ov = typeof r.of === 'string' && r.of && typeof r.occ === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.occ)
      && r.id === overrideId(r.of, r.occ);
    const out = {
      id: r.id, title: clip(r.title, KEEP_TITLE), allDay: !!r.allDay,
      start: clip(r.start, KEEP_DATE), end: clip(r.end ?? r.start, KEEP_DATE),
      members: Array.isArray(r.members) ? r.members.filter(isId).slice(0, KEEP_MEMBERS) : [],
      color: hexColor(r.color, null), memo: clip(r.memo, KEEP_MEMO), repeat: ov ? null : C.normalizeRepeat(r.repeat),
      reminders: C.normalizeReminders(r.reminders),
      private: false,
      exclude: !ov && Array.isArray(r.exclude) ? r.exclude.filter((x) => typeof x === 'string' && x.length <= KEEP_DATE).slice(0, KEEP_EXCLUDE) : [],
      deleted: !!r.deleted, updatedBy: isId(r.updatedBy) ? r.updatedBy : '', hlc: r.hlc,
      dev: typeof r.dev === 'string' ? r.dev : '',
    };
    if (ov) { out.of = r.of; out.occ = r.occ; out.cancel = !!r.cancel; }
    // cut＝控える字数で切った欄。このまま直して保存すると元の端末の中身まで短くなるので、書き換えない限り保存しない（saveEvent）
    const cut = [['title', KEEP_TITLE], ['memo', KEEP_MEMO]]
      .filter(([k, max]) => String(r[k] ?? '').length > max || (Array.isArray(r.cut) && r.cut.includes(k))).map(([k]) => k);
    if (cut.length) out.cut = cut;
    return out;
  }
  function sanitizeMember(r) {
    if (!r || !isId(r.id) || !H.isValid(r.hlc)) return null;
    return {
      id: r.id, name: clip(r.name, KEEP_NAME), color: hexColor(r.color, '#2f6db5'),
      birthday: typeof r.birthday === 'string' ? r.birthday : null, deleted: !!r.deleted, hlc: r.hlc,
      dev: typeof r.dev === 'string' ? r.dev : '',
    };
  }
  function sanitizeDevice(r) {
    if (!r || typeof r.id !== 'string' || !DEVICE_ID.test(r.id) || !H.isValid(r.hlc)) return null;
    const sub = r.sub && typeof r.sub.endpoint === 'string' && r.sub.p256dh && r.sub.auth
      ? { endpoint: r.sub.endpoint, p256dh: String(r.sub.p256dh), auth: String(r.sub.auth) } : null;
    const vapid = r.vapid && r.vapid.pub && r.vapid.priv ? { pub: String(r.vapid.pub), priv: String(r.vapid.priv) } : null;
    return {
      id: r.id, memberId: typeof r.memberId === 'string' ? r.memberId : '', name: clip(r.name, KEEP_NAME),
      kind: r.kind === 'pc' ? 'pc' : 'android', sub, vapid, signPub: typeof r.signPub === 'string' ? r.signPub : '',
      removed: !!r.removed, hlc: r.hlc,
      dev: typeof r.dev === 'string' ? r.dev : '',
      // 人が外した（removeDevice）記録にだけ付く、外してからの時間（ミリ秒・送る形）。入り直しで前の身元を置き換えた物・前の版が外した物には無い。
      // 前の版の端末はこの欄を知らず捨てる
      ...(r.removed && Number.isFinite(r.kickedAgo) && r.kickedAgo >= 0 ? { kickedAgo: r.kickedAgo } : {}),
      // 招いた端末の名乗り（acceptJoin で招いた端末が書く・画面に並べる欄）
      invitedBy: typeof r.invitedBy === 'string' ? r.invitedBy : null,
      invitedAt: typeof r.invitedAt === 'string' ? r.invitedAt : null,
      // 本人の署名（記録の中身を本人の署名の鍵で覆う）。ほかの端末が中継しても、受け側が本人の物か確かめられる（devText）
      ...(typeof r.ssig === 'string' && r.ssig ? { ssig: r.ssig } : {}),
    };
  }
  /** 端末の記録の本人の署名が覆う文（sanitizeDevice を通した形から作る＝送り手と受け手で同じになる。ssig 自身は入れない） */
  function devText(r) {
    const s = r.sub ? [r.sub.endpoint, r.sub.p256dh, r.sub.auth] : null;
    const v = r.vapid ? [r.vapid.pub, r.vapid.priv] : null;
    return 'tsunagu dev v1|' + JSON.stringify([r.id, r.memberId, r.name, r.kind, s, v, r.signPub, r.removed, r.hlc, r.dev, r.invitedBy, r.invitedAt]);
  }
  /**
   * 最初に入れた人を、版が替わっても手元で持ち続ける（手元だけの欄 author・送らない）。無ければ updatedBy が入れた人なので、
   * ほかの人が直して updatedBy が替わる時だけ欄を付ける。入力の候補（自分が入れた予定だけ）で使う
   */
  function keepAuthor(old, next) {
    const a = old ? old.author || old.updatedBy : next.author;
    if (a && a !== next.updatedBy) next.author = a; else delete next.author;
    return next;
  }
  /** 他の端末へ送る形（自分だけの予定は中身を出さず、削除の印だけ。手元だけの印 conflict・lw・gc・author は外す） */
  function wireOf(store, rec) {
    if (store === 'events') {
      if (rec.private) return tombOf(rec);
      const { conflict, lw, gc, author, ...r } = rec;
      return r;
    }
    const { lw, addedBy, kickedAt, ...r } = rec;
    // 時刻そのものは送らず、外してからの時間にする（端末どうしの時計を比べない。届くのが遅れた分は「後で外した」側に寄る）
    if (Number.isFinite(kickedAt)) r.kickedAgo = Math.max(0, now() - kickedAt);
    return r;
  }
  /** 予定の削除の印だけの形（題・メモなどの中身を出さない）。全部の写しの消した印と、自分だけの予定 */
  function tombOf(rec) {
    return { id: rec.id, deleted: true, hlc: rec.hlc, dev: rec.dev, updatedBy: rec.updatedBy, title: '', exclude: [] };
  }

  function pubEvent(rec) {
    const e = {
      id: rec.id, title: rec.title, allDay: rec.allDay, start: rec.start, end: rec.end, members: rec.members || [],
      color: hexColor(rec.color, null), memo: rec.memo || '', repeat: rec.repeat || null, reminders: rec.reminders || [],
      private: !!rec.private, commentCount: 0, hasPhoto: false, updatedBy: rec.updatedBy,
      updatedAt: iso(H.parse(rec.hlc).p), conflict: rec.conflict || null,
    };
    return e;
  }
  function devicesActive(list) { return list.filter((d) => !d.removed); }

  // ---------- 記録を書く（自分の変更） ----------
  async function commit(kind, store, rec, opts = {}) {
    // 自分の端末の記録は、控え（outbox）に積む前に閉じても次の起動で分かるように印を置く（republishSelf）
    const mine = store === 'devices' && rec.id === (await ensureSelf()).deviceId;
    if (mine) await metaSet('selfUnsent', true);
    const full = await writeOwn(store, rec, opts);
    const key = store + ':' + full.id;
    const seq = await nextSeq();
    const sup = [];
    for (const e of await st.getAll('outbox')) {
      if (e.key === key) { sup.push(e.seq, ...(e.sup || [])); await st.del('outbox', e.seq); }
    }
    const entry = { seq, key, kind, store, id: full.id, sup, at: now() };
    await st.put('outbox', seq, entry);
    if (mine) await st.del('meta', 'selfUnsent');
    bg(broadcast(entry, opts));
    return full;
  }

  /** 自分の変更を手元に書くだけ（送らない・控えも積まない）。commit と、まとめて送る読み込み（importFile）から */
  async function writeOwn(store, rec, opts = {}) {
    const self = await ensureSelf();
    const build = (old, next) => {
      // 自分の変更は、今ある記録より必ず後（時計が進んだ端末の記録を直した時に、直した方が負けて消えない）
      const hlc = old && H.compare(next, old.hlc) <= 0 ? H.after(old.hlc, self.deviceId) : next;
      const full = { ...rec, hlc, dev: self.deviceId };
      // lw＝この版は自分で書いた（手元だけの印・送る形からは外す）。入り直す時に新しい家族へ持ち越すのは lw の付いた予定・家族だけ。
      // ほかの端末の新しい版を受けると、その版に置き換わって印は消える
      // opts.lw === false＝ほかの端末の記録を代わりに書いた（招く側が受け入れた端末の家族の記録を書く時）
      if (store !== 'devices' && opts.lw !== false) full.lw = true; else delete full.lw;
      delete full.ssig; // 前の版の本人の署名は、この版には合わない
      if (store === 'events') keepAuthor(old, full);
      return full;
    };
    // 自分の端末の記録は、本人の署名（ssig）まで済ませてから1回で書く（間で落ちて署名なしで残らない・中継に要る・applyDevice）。
    // 署名している間に記録が替わっていたら、作り直す
    if (store === 'devices' && rec.id === self.deviceId && self.signKey && rec.signPub === self.signKey.pub) {
      for (;;) {
        const old = await st.get(store, rec.id);
        const full = build(old, await nextHlc());
        const clean = sanitizeDevice(full);
        if (clean) full.ssig = await I.signText(self.signKey, devText(clean));
        const r = await st.update(store, rec.id, (cur) => ((cur ? cur.hlc : null) === (old ? old.hlc : null) ? full : undefined));
        if (r.changed) return full;
      }
    }
    const next = await nextHlc();
    let full;
    await st.update(store, rec.id, (old) => { full = build(old, next); return full; });
    return full;
  }

  /**
   * まとめて書いた自分の変更（keys＝['events:<id>', 'members:<id>', …]）を、変更の番号1つの控え（outbox の bulk）にして送る。
   * 中身は送る時に作る写し（snap）1通（大きければ縮めて part に分ける）。受け側は全部の写しと同じに静かに当てる（通知は鳴らない）。
   * 同じ記録の前の控えは置き換える（sup）。送り直し・済みは今の仕組み（resendTo・相手の受け取り済み）に乗る
   */
  async function commitBulk(keys) {
    if (!keys.length) return;
    const seq = await nextSeq();
    const set = new Set(keys);
    const sup = [];
    for (const e of await st.getAll('outbox')) {
      if (set.has(e.key)) { sup.push(e.seq, ...(e.sup || [])); await st.del('outbox', e.seq); }
    }
    const entry = { seq, key: 'bulk:' + seq, kind: 'snap', store: 'bulk', id: 'bulk', bulk: [...set], sup, at: now() };
    await st.put('outbox', seq, entry);
    bg(broadcast(entry));
  }

  /**
   * まとめて書く（importFile・mirrorImport）: 書く前に送る予定の鍵を meta の bulkPending に控え、控え（outbox）に積んでから消す。
   * 途中で閉じても、次の起動（sync）か次の回で送る。writes = [[store, rec]]。戻り値: 控えに積んだか
   */
  function writeBulk(writes) {
    return lockImpl(BULK_LOCK, async () => {
      if (writes.length) await metaUpd('bulkPending', (l) => [...new Set([...(l || []), ...writes.map(([store, rec]) => store + ':' + rec.id)])]);
      for (const [store, rec] of writes) await writeOwn(store, rec);
      return commitPending();
    });
  }
  async function commitPending() {
    const keys = await metaGet('bulkPending');
    if (!keys) return false;
    await commitBulk(keys);
    await st.del('meta', 'bulkPending');
    return true;
  }

  async function sendTargets(exclude = []) {
    const self = await ensureSelf();
    if (await metaGet('removedSelf')) return [];
    const peers = await getPeers();
    return devicesActive(await st.getAll('devices')).filter((d) => {
      if (d.id === self.deviceId || exclude.includes(d.id) || !d.sub || !d.vapid) return false;
      const u = peers[d.id] && peers[d.id].unreachable;
      return !(u && u.endpoint === d.sub.endpoint);
    });
  }

  async function entryEnvelope(entry) {
    if (entry.carry) return carryEnvelope(entry);
    if (entry.bulk) return bulkEnvelope(entry);
    const rec = await st.get(entry.store, entry.id);
    const g = await getGroup();
    if (!rec || !g) return null;
    const self = await ensureSelf();
    const env = {
      v: P.VERSION, g: g.groupId, from: self.deviceId, seq: entry.seq, hlc: rec.hlc, kind: entry.kind,
      body: wireOf(entry.store, rec), vec: await vecMap(),
    };
    if (entry.sup && entry.sup.length) env.sup = entry.sup;
    return env;
  }
  /** まとめた控え（commitBulk）の封筒: 控えの記録の今の版を、写し（snap）1通に入れる */
  async function bulkEnvelope(entry) {
    const g = await getGroup();
    if (!g) return null;
    const self = await ensureSelf();
    const members = [], events = [];
    for (const k of entry.bulk) {
      const i = k.indexOf(':');
      const store = k.slice(0, i);
      if (store !== 'events' && store !== 'members') continue;
      const rec = await st.get(store, k.slice(i + 1));
      if (rec) (store === 'events' ? events : members).push(wireOf(store, rec));
    }
    const env = {
      v: P.VERSION, g: g.groupId, from: self.deviceId, seq: entry.seq, hlc: await nextHlc(), kind: 'snap',
      body: { members, events, devices: [], vec: {} }, vec: await vecMap(),
    };
    if (entry.sup && entry.sup.length) env.sup = entry.sup;
    return env;
  }
  async function freshEnvelope(kind, body) {
    const g = await getGroup();
    const self = await ensureSelf();
    return { v: P.VERSION, g: g.groupId, from: self.deviceId, seq: 0, hlc: await nextHlc(), kind, body: body || {}, vec: await vecMap() };
  }

  async function broadcast(entry, opts = {}) {
    const targets = await sendTargets(opts.exclude || []);
    await Promise.all(targets.map((d) => sendEntry(d, entry)));
  }

  async function sendEntry(device, entry) {
    const e = await entryEnvelope(entry);
    if (!e) return 'skip';
    // 予定の変更は急ぎで送る: 'normal' だと、受ける Android が節電中（画面を消して置いてある時）は、次に起きるまで届くのが遅れる
    const urgent = entry.store === 'events' || (Array.isArray(entry.bulk) && entry.bulk.some((k) => k.startsWith('events:')));
    const r = await deliver(device, e, { urgency: urgent ? 'high' : 'normal' });
    await noteResult(device, [entry.seq], r);
    return r;
  }

  /**
   * 1台へ送る。戻り値: 'ok' | 'gone'（404/410）| 'fail' | 'offline'（送る道が無い・つながらない）
   * 中身は毎回、自分の署名の鍵で署名してから包む。channel を渡すと（join・welcome）組の鍵の代わりにその鍵で包む。
   */
  async function deliver(device, envp, { ttl = TTL_DEFAULT, urgency = 'normal', channel = null } = {}) {
    if (!transport) return 'offline';
    if (await sendBlocked(channel)) return 'skip';
    const ch = channel || { group: await getGroup(), tag: null };
    if (!ch.group) return 'fail';
    const self = await ensureSelf();
    let wires;
    try { wires = await P.toWire(ch.group, envp, { sign: (text) => I.signText(self.signKey, text), tag: ch.tag }); } catch (e) { lastError = e; return 'fail'; }
    return pushWires(device, wires, { ttl, urgency });
  }

  /**
   * 家族へ送るのを止める所（ここ1か所）。止めたら deliver は 'skip'。
   *  ・家族が作り直された（familyClosed）後は全部止める。close を回す・閉じる控えから送り直すのは、deliver を通らない（pushWires を直に使う）ので止まらない
   *  ・取り残された見込み（maybeStranded）の時は、STOP_SENDING_WHEN_STRANDED が true の時だけ、家族の中身（組の鍵の包み）を止める
   */
  async function sendBlocked(channel) {
    if (await metaGet('familyClosed')) return true;
    if (stopWhenStranded && !channel && (await strandedNow())) return true;
    return false;
  }

  /** 包み終えた物（wires）を1台へ push で送る。track が false なら、届かない（404・410）時に peers へ印を付けない（閉じる控えの送り先は今の家族の端末ではないため） */
  async function pushWires(device, wires, { ttl = TTL_DEFAULT, urgency = 'normal', track = true } = {}) {
    if (!transport) return 'offline';
    inflight++;
    notifySyncSoon();
    try {
      for (const w of wires) {
        let req;
        try {
          req = await buildPushRequest({
            sub: device.sub, vapidPublicKey: device.vapid.pub, vapidPrivateKey: device.vapid.priv, payload: w, ttl, urgency,
          });
        } catch (e) { lastError = e; return 'fail'; }
        let r;
        try { r = await transport.send(req); } catch (e) { netFailed = true; lastError = e; return 'offline'; }
        const s = r ? Number(r.status) : 0;
        if (r && r.ok && s >= 200 && s < 300) continue;
        if (s === 404 || s === 410) { if (track) await markUnreachable(device, s); return 'gone'; }
        if (!s) netFailed = true;
        return 'fail';
      }
      netFailed = false;
      return 'ok';
    } finally {
      inflight--;
      notifySyncSoon();
    }
  }

  async function markUnreachable(device, status) {
    const endpoint = device.sub ? device.sub.endpoint : '';
    let fresh = false;
    await peerUpd(device.id, (pe) => {
      fresh = !(pe.unreachable && pe.unreachable.endpoint === endpoint);
      pe.unreachable = { status, at: now(), endpoint }; pe.unsent = [];
    });
    // 新しく届かなくなった: ほかの端末へ「この端末の新しい宛先を知らない」と知らせる（確かめ合いの lost）。
    // 知っている端末が、その端末の本人の署名つきの記録を中継してくれる（relayFor）
    if (fresh) bg(announceLost(device.id));
  }
  /** 届かない印の付いた端末（今知っている宛先が 410・404）→ { id: 知っている記録の hlc }。確かめ合い（ping）の lost に入れる */
  async function lostMap() {
    const self = await ensureSelf();
    const peers = await getPeers();
    const out = {};
    for (const d of devicesActive(await st.getAll('devices'))) {
      if (d.id === self.deviceId || !d.sub) continue;
      const u = peers[d.id] && peers[d.id].unreachable;
      if (u && u.endpoint === d.sub.endpoint) out[d.id] = d.hlc;
    }
    return out;
  }
  async function announceLost(lostId) {
    if (!transport || !(await getGroup())) return;
    for (const d of await sendTargets([lostId])) await sendPing(d);
  }
  /**
   * 中継: target が「宛先を知らない」と知らせてきた端末（target の lost）の記録を、こちらがもっと新しい版で知っていれば、target へ回す。
   * 回すのは本人の署名（ssig）が付いた記録だけ（受け側が本人の物か確かめる・applyDevice）。自分の記録はそのまま回す。
   * 2026-12-18 実機: 2台が同時に宛先を作り直すと、互いに相手の古い宛先へ送って 410 になり、3台目がいても永久にそろわなかった。
   */
  async function relayFor(target) {
    if (!transport) return;
    const self = await ensureSelf();
    const pe = (await getPeers())[target.id] || {};
    const lost = pe.lost;
    if (!lost) return;
    for (const [id, h] of Object.entries(lost)) {
      if (id === target.id) continue;
      const rec = await st.get('devices', id);
      if (!rec || rec.removed || !rec.sub || !rec.vapid || (!rec.ssig && id !== self.deviceId)) continue;
      if (H.isValid(h) && H.compare(rec.hlc, h) <= 0) continue; // 相手はこの版（かもっと新しい版）を持っている
      const done = pe.relayed && pe.relayed[id];
      if (done && done.h === rec.hlc && now() - done.at < RESEND_QUIET) continue; // 同じ版はもう回した（落ちていれば少し後にまた回す）
      const r = await deliver(target, await freshEnvelope('dev', wireOf('devices', rec)), { ttl: 7 * 24 * 3600 });
      // 回せたら、その端末は相手の lost から外す（相手が ping し直すまで同じ版を回し直さない）。
      // まだ届かなければ、相手の次の ping の lost にまた挙がって回し直す
      if (r === 'ok') {
        await peerUpd(target.id, (p) => {
          p.relayed = { ...(p.relayed || {}), [id]: { h: rec.hlc, at: now() } };
          if (p.lost) { delete p.lost[id]; if (!Object.keys(p.lost).length) delete p.lost; }
        });
      }
      if (r === 'gone' || r === 'offline') return;
    }
  }
  /** 全部の送り先へ中継が要るか見る（端末の記録が変わった時） */
  async function relayAll() {
    for (const d of await sendTargets()) await relayFor(d);
  }
  async function noteResult(device, seqs, result) {
    await peerUpd(device.id, (pe) => {
      if (result === 'ok') {
        pe.sentAt = pe.sentAt || {};
        for (const s of seqs) pe.sentAt[s] = now();
        const keys = Object.keys(pe.sentAt);
        // 覚えから落とした番号は「一度も送っていない」と同じ扱いになるので、控えに残り得る数より大きく持つ
        if (keys.length > SENT_MARKS) for (const k of keys.sort((a, b) => a - b).slice(0, keys.length - SENT_MARKS)) delete pe.sentAt[k];
        pe.unsent = (pe.unsent || []).filter((s) => !seqs.includes(s));
      } else if (result === 'fail' || result === 'offline') {
        pe.unsent = [...new Set([...(pe.unsent || []), ...seqs])];
      }
    });
    notifySyncSoon();
  }

  // ---------- 送り直し・確かめ合い ----------
  /** 相手が受け取っていない番号（base より後・own まで）のうち、控えにも「置き換えた番号（sup）」にも無い最後の番号。無ければ 0。 */
  function lostUpTo(entries, base, own) {
    const have = new Set();
    for (const e of entries) { have.add(e.seq); for (const x of e.sup || []) have.add(x); }
    let lost = 0;
    for (let n = base + 1; n <= own; n++) if (!have.has(n)) lost = n;
    return lost;
  }

  /**
   * device へ、相手の vec より新しい自分の変更を送り直す（1回に 20 件まで）。相手に要る控えがもう無い（掃除済み）なら、全部の写し（snap）を1回送る。
   * explicit（相手の便りを受けた直後）でも force でもない定期の同期では、受け取るだけで返事をしない端末へ同じ物を送り続けない:
   * 前に送り直してから便り（lastSeen）も宛先の変化も無ければ、間を slowGap（1 時間から倍々・上限 1 日）まで広げる（控え pe.back）。
   * 待っている間も、送れなかった物（unsent）と一度も送っていない物はすぐ送る。応答の無い端末（silentDays）へはこの2つだけ。
   */
  async function resendTo(device, { explicit = false, force = false } = {}) {
    const self = await ensureSelf();
    const peers0 = await getPeers();
    const pe0 = peers0[device.id] || {};
    let base0 = (pe0.vec && pe0.vec[self.deviceId]) || 0;
    const entries = (await st.getAll('outbox')).sort((a, b) => a.seq - b.seq);
    const own = (await metaGet('seq')) || 0;
    const back = pe0.back;
    const quiet = !!back && back.seen === pe0.lastSeen && back.ep === device.sub.endpoint;
    const held = !explicit && (silentDays(pe0, await metaGet('lastReceivedAt')) > 0 || (!force && quiet && now() - back.at < slowGap(back.n)));
    let repeat = false, snapFailed = false; // 送った事のある物をまた送れた・全部の写しが送れなかった
    if (pe0.vec && !held) {
      const lost = lostUpTo(entries, base0, own);
      if (lost) {
        const sent = pe0.snapSent;
        if (sent && sent.own >= lost && now() - sent.at < SNAP_AGAIN) {
          base0 = Math.max(base0, sent.own); // もう送った（同じ欠けでは繰り返さない）
        } else {
          const r = await sendSnapshot(device);
          if (r.result === 'gone' || r.result === 'offline') return;
          if (r.result === 'ok') { base0 = Math.max(base0, r.own); repeat = true; } else snapFailed = true;
        }
      }
    }
    const unsent = new Set((pe0.unsent || []).filter((s) => s > base0));
    const t = now();
    const sentAt = pe0.sentAt || {};
    const cands = entries.filter((e) => unsent.has(e.seq)
      || (e.seq > base0 && (held ? !sentAt[e.seq] : explicit || !(sentAt[e.seq] > t - RESEND_QUIET))));
    // 一度も送っていない物を先に、次に送ってから一番たった物（先頭の 20 件だけを繰り返して、後ろが届かないままにしない）
    cands.sort((x, y) => (sentAt[x.seq] || 0) - (sentAt[y.seq] || 0));
    for (const e of cands.slice(0, RESEND_BATCH)) {
      const fresh = (await getPeers())[device.id] || {};
      if (fresh.vec && (fresh.vec[self.deviceId] || 0) >= e.seq) continue; // 途中で相手の vec が進んだ
      const r = await sendEntry(device, e);
      if (r === 'gone' || r === 'offline') break;
      if (r === 'ok' && sentAt[e.seq]) repeat = true;
    }
    if (!explicit && !held && repeat && !snapFailed) {
      await peerUpd(device.id, (pe) => { pe.back = { n: quiet ? back.n + 1 : 1, at: now(), seen: pe0.lastSeen, ep: device.sub.endpoint }; });
    }
  }

  /**
   * 全部の写しの中身（welcome と同じ形・組の鍵だけ無い）。own＝この中身が含む自分の seq（先に読んだ値）。
   * forWelcome のときは、自分だけの予定を出さない（snap は削除の印だけにして、相手の古い写しを消す）。
   * 予定の消した印は中身を出さない形（tombOf）にする。peerId（snap の宛先）を渡すと、その端末がもう受け取った消した印
   * （印を運んだ変更の番号 gc に、相手の受け取り済みが届いている）は入れない。welcome は入れる（入り直す端末の、新しい家族で消された予定を消すため）。
   */
  async function snapshotBody(own, { forWelcome = false, peerId = null } = {}) {
    const self = await ensureSelf();
    // 番号（vec）は中身より先に読む: 組んでいる間に届いた物は番号にも入らず、後で送り直される（番号だけ載って中身が欠けない）
    const vec = await vecMap();
    vec[self.deviceId] = own;
    // 保留している記録も入れる（受け取り済みの番号はその分も進んでいる・受け手も時刻が追いつくまで保留する）。
    // 保留は蔵より先に読む（読む間に蔵へ移っても、どちらかに入る）
    const held = await heldWires();
    const members = [...held.members, ...(await st.getAll('members')).map((m) => wireOf('members', m))];
    const pv = peerId ? (((await getPeers())[peerId] || {}).vec || {}) : null;
    const events = [...held.events]; // 保留を先に置く（同じ id が2つある時、古い版の入り直しは後の方＝今の記録を採る）
    for (const e of await st.getAll('events')) {
      if (e.private) { if (!forWelcome) events.push(tombOf(e)); continue; }
      if (!e.deleted) { events.push(wireOf('events', e)); continue; }
      if (pv && e.gc && e.gc.h === e.hlc && (pv[e.gc.d] || 0) >= e.gc.s) continue;
      events.push(tombOf(e));
    }
    // 端末は保留を後に置く（知らない端末の最初の記録は、今の物を先に当てる）
    const devices = [...(await st.getAll('devices')).map((d) => wireOf('devices', d)), ...held.devices];
    return { members, events, devices, vec };
  }
  /** 保留している記録を、写しに入れる形にする。releaseHeld が捨てる物（heldDead）は入れない */
  async function heldWires() {
    const out = { members: [], events: [], devices: [] };
    for (const e of Object.values((await metaGet('held')) || {})) {
      if (await heldDead(e)) continue;
      out[e.store].push(e.store === 'events' && e.rec.deleted ? tombOf(e.rec) : wireOf(e.store, e.rec));
    }
    return out;
  }

  async function sendSnapshot(device) {
    const g = await getGroup();
    if (!g) return { result: 'fail', own: 0 };
    const self = await ensureSelf();
    const own = (await metaGet('seq')) || 0; // 組み立ての前に読む（組み立て中に入った変更は、あとで普通に送り直される）
    const body = await snapshotBody(own, { peerId: device.id });
    const e = { v: P.VERSION, g: g.groupId, from: self.deviceId, seq: 0, hlc: await nextHlc(), kind: 'snap', body, vec: body.vec };
    // 送り始める前に「送った」と記す。大きくて part に分かれる時、最初の part を受けた相手の ping で、送っている最中にもう一度送り直さないため。落ちたら戻す
    // 戻す時は、自分が記した印のままの時だけ（own・at・印の番号が同じ）。同じ own で別の送りが後から記した印は消さない
    const prev = ((await getPeers())[device.id] || {}).snapSent;
    const mark = { own, at: now(), k: rndHex(4) };
    await peerUpd(device.id, (pe) => { pe.snapSent = mark; });
    const result = await deliver(device, e, { ttl: 7 * 24 * 3600 });
    if (result === 'ok') {
      await peerUpd(device.id, (pe) => { pe.unsent = (pe.unsent || []).filter((x) => x > own); });
    } else {
      await peerUpd(device.id, (pe) => {
        const s = pe.snapSent;
        if (!s || s.own !== mark.own || s.at !== mark.at || s.k !== mark.k) return;
        if (prev) pe.snapSent = prev; else delete pe.snapSent;
      });
    }
    return { result, own };
  }

  async function sendPing(device) {
    // lost: こちらから届かない端末（相手が新しい宛先を知っていれば中継してもらう・relayFor）。無ければ今までどおり空
    const lost = await lostMap();
    delete lost[device.id];
    const e = await freshEnvelope('ping', Object.keys(lost).length ? { lost } : {});
    const r = await deliver(device, e, { ttl: 3600, urgency: 'low' });
    // 送れた時だけ進める（届かなかった ping＝announceLost の知らせも、次の sync ですぐ送り直す）
    if (r === 'ok') await peerUpd(device.id, (pe) => { pe.lastPing = now(); });
    return r;
  }

  /** 頁を開いた時（open）・1時間おき・つながり直した時: 取りこぼしの埋めと確かめ合い */
  async function sync({ force = false, open = false } = {}) {
    if (!transport) return;
    await sendCloses(); // 家族を作り直した端末: 閉じる控えから、古い家族へ close を送り直す（相手ごとに 1 日 1 回まで）
    await sendJoin({ retry: true }); // 加わる途中（welcome がまだ）なら、頁を開くたびに送り直す
    if (!(await getGroup())) return;
    if (await metaGet('familyClosed')) { await relayCloses(); notifySyncSoon(); return; } // 家族が作り直された: close を回すだけ（ほかは送らない）
    await lockImpl(BULK_LOCK, commitPending); // 読み込み・写しの橋が、控えに積む前に閉じた分
    await sendCarry({ force }); // 入り直した端末: 自分で書いた記録の持ち越し（welcome の後・まだ送れていなければ）
    await sendReveals();
    await retryWelcomes();
    await sendRejects();
    await finalizeInvites();
    // 先の時刻で保留していた記録の時刻が追いついた。端末が一覧に増える時は、受け取りの道と同じ知らせを出す
    // （受け取りと同じ鍵の中で、前後の端末を比べる＝同じ端末を二重に知らせない）
    const rel = await withLock(async () => {
      const known = await deviceIds();
      const changed = await releaseHeld();
      return { changed, added: changed ? await addedSince(known) : null };
    });
    if (rel.changed) fire('change', { type: 'sync' });
    if (rel.added) { try { await notify(await notificationFor({ newDevices: rel.added })); } catch (e) { lastError = e; } }
    const peers = await getPeers();
    const last = await metaGet('lastReceivedAt');
    // 写しの橋の端末（mirrorImport を使う端末）だけ、確かめ合いの間を長くする（家族のスマホを1時間ごとに起こさない）。ほかの端末は今まで通り
    const mirror = await metaGet('mirror');
    const pingEvery = mirror && Number.isFinite(mirror.pingEvery) ? Math.max(PING_INTERVAL, mirror.pingEvery) : PING_INTERVAL;
    for (const d of await sendTargets()) {
      const pe = peers[d.id] || {};
      // 確かめ合い: 返事（便り）の無い端末へは、定期の同期では送り直しと同じく間を広げる（pe.pinged）。応答の無い端末は 1 日 1 回まで。
      // 頁を開いた時（open）は今までどおり＝戻って来た端末の確かめ合いは待たせない
      const n = pe.pinged && pe.pinged.seen === pe.lastSeen ? pe.pinged.n : 0;
      const since = now() - (pe.lastPing || 0);
      const due = !pe.lastPing || (since > pingEvery
        && (silentDays(pe, last) ? since >= DAY_MS : open || !n || since >= slowGap(n)));
      if (force || due) {
        const r = await sendPing(d);
        if (r === 'ok' && !force && !open) await peerUpd(d.id, (p) => { p.pinged = { n: n + 1, seen: pe.lastSeen }; });
      }
      await resendTo(d, { force });
      await relayFor(d); // 相手が宛先を知らない端末の記録を回す（頁が閉じている間に届いた lost も）
    }
    await cleanup();
    notifySyncSoon();
  }

  /** 頁が開いている時に、sw.js が何か受け取った後の反応: 受け取った相手へ送り直す・自分が遅れていれば相手へ知らせる */
  async function afterPush(result) {
    if (!result) return;
    if (result.changed) fire('change', { type: 'sync' });
    notifySyncSoon();
    // 分割の途中（残りの part がまだ届いていない）: 「遅れている」知らせも送り直しもしない（送っている最中の写しを相手にもう一度送らせない）
    if (result.kind === 'part') return;
    if (result.kind === 'join') { // 招く側: 参加の申し込みが届いた・同じ申し込みがもう一度来た・ほかの端末からも来た
      if (result.joinPending || result.others || result.refused) fire('join', {});
      if (transport && result.reveal) await sendReveals();
      if (transport && result.rewelcome) await retryWelcomes();
      if (transport && result.rejectPending) await sendRejects();
      return;
    }
    // 加わる側: 確認の数字が出た・断られた・招く側が受け入れた（［はい］を待っている）。syncStatus.joining が替わる
    if (result.kind === 'reveal' || result.kind === 'reject' || result.held) { fire('change', { type: 'join' }); return; }
    if (result.kind === 'close') { // 家族が作り直された: ほかの端末へ1回だけ回す（同じ close の二度目は回さない）
      if (transport && !result.dup) await relayCloses();
      fire('change', { type: 'family' });
      return;
    }
    if (!transport || !result.from || !(await getGroup()) || (await metaGet('removedSelf'))) return; // 外された端末は送り返さない
    const j = await metaGet('join');
    if (j && j.state !== 'welcomed') return; // 加わる途中（welcome がまだ）は、送り直しも「遅れている」知らせもしない
    // 届かなかった端末の新しい宛先が（中継で）分かった: その端末へ、届かなかった間の変更（自分の新しい記録も）をすぐ送り直す
    if (Array.isArray(result.revived) && result.revived.length) {
      for (const d of await sendTargets()) if (result.revived.includes(d.id)) await resendTo(d, { explicit: true });
    }
    // 端末の記録が変わった（新しい宛先を受けた）: それを知らない端末がいれば回す
    if (result.changed && (result.kind === 'dev' || result.kind === 'snap')) await relayAll();
    const dev = await st.get('devices', result.from);
    if (!dev || dev.removed || !dev.sub) return;
    const peers = await getPeers();
    const u = peers[dev.id] && peers[dev.id].unreachable;
    if (u && u.endpoint === dev.sub.endpoint) return;
    // 入り直した端末: 自分で書いた記録（持ち越しの写し・控えの番号つき）を welcome の後すぐ送る。ping より先に送るのは届きやすくするためだけ。
    // 済みは相手の受け取り済み（vec）で決めるので、落ちても今の送り直し（resendTo）で届くまで送る
    if (result.kind === 'welcome') {
      await sendCarry({ explicit: true });
      await sendPing(dev); // 受け取った事を招いた側へ知らせる（招いた側が VAPID を替えてよい印）
    } else {
      await settleCarry(); // 相手の受け取り済みが届いたら、持ち越しは済み
    }
    await resendTo(dev, { explicit: true });
    await relayFor(dev); // 相手の確かめ合いに lost（宛先を知らない端末）があれば回す
    await catchUp(dev);
    await finalizeInvites();
  }

  async function isBehind(devId) {
    const peers = await getPeers();
    const theirs = peers[devId] && peers[devId].vec && peers[devId].vec[devId];
    const v = (await metaGet('vec')) || {};
    return !!theirs && theirs > ((v[devId] && v[devId].b) || 0);
  }
  async function catchUp(dev) {
    if (catching.has(dev.id)) { catchDirty.add(dev.id); return; }
    catching.add(dev.id);
    try {
      do {
        catchDirty.delete(dev.id);
        if (!(await isBehind(dev.id))) continue;
        // 相手の控えが片付いていて、どうしても埋まらない番号がある時に延々と聞き合わないよう、
        // 自分の「受け取り済み」が前に進んでいない間は 1 分に 1 回までにする
        const base = (((await metaGet('vec')) || {})[dev.id] || { b: 0 }).b;
        const pe = (await getPeers())[dev.id] || {};
        if (pe.lastCatch && pe.lastCatch.base === base && now() - pe.lastCatch.at < 60000) continue;
        await peerUpd(dev.id, (p) => { p.lastCatch = { base, at: now() }; });
        await sendPing(dev);
      } while (catchDirty.has(dev.id));
    } finally { catching.delete(dev.id); }
  }

  async function cleanup() {
    const t = now();
    const peers = await getPeers();
    const self = await ensureSelf();
    const targets = devicesActive(await st.getAll('devices')).filter((d) => d.id !== self.deviceId);
    let minBase = Infinity;
    for (const d of targets) {
      const b = (peers[d.id] && peers[d.id].vec && peers[d.id].vec[self.deviceId]) || 0;
      minBase = Math.min(minBase, b);
    }
    for (const e of await st.getAll('outbox')) {
      if ((targets.length && e.seq <= minBase) || t - e.at > OUTBOX_MAX_AGE) await st.del('outbox', e.seq);
    }
    await P.expireParts(st, t);
    await metaUpd('invites', (m) => {
      if (!m) return undefined;
      let ch = false;
      for (const [n, v] of Object.entries(m)) if (v.exp < t - 24 * 3600 * 1000) { delete m[n]; ch = true; }
      return ch ? m : undefined;
    });
    await noteKnown();
    await sweepTombs();
  }

  /** 一度も何も届いていない端末は、ここで初めて見た時刻（knownAt）から応答の無い日数を数える（silentDays）。端末を自動では外さない */
  async function noteKnown() {
    const self = await ensureSelf();
    const peers = await getPeers();
    for (const d of devicesActive(await st.getAll('devices'))) {
      const pe = peers[d.id] || {};
      if (d.id !== self.deviceId && !pe.lastSeen && !pe.knownAt) await peerUpd(d.id, (p) => { if (!p.lastSeen && !p.knownAt) p.knownAt = now(); });
    }
  }

  /**
   * 予定の消した印の掃除。印ごとに「印を運んだ変更の番号の上限」（gc = {h: 印の HLC, d: 端末, s: 番号}）を記し、
   * 家族のほかの端末（外した端末は数えない）全部の受け取り済みが d の s に届き、消してから TOMB_KEEP たった印を蔵から消す。
   * 上限: 自分の印は今の自分の番号。ほかの端末の印は、その端末が印を書いた後（時計のずれ 1 日をみる）に知らせてきた自分の番号（まだ無ければ記さない＝消さない）。
   * 受け取り済みが s に届いた端末は、その印かもっと新しい版を持っている＝消しても、古い版が写しで生き返らない。戻り値: 消した数
   */
  async function sweepTombs() {
    const self = await ensureSelf();
    const t = now();
    const peers = await getPeers();
    const others = devicesActive(await st.getAll('devices')).filter((d) => d.id !== self.deviceId);
    const mySeq = (await metaGet('seq')) || 0;
    let n = 0;
    for (const e of await st.getAll('events')) {
      if (!e.deleted || e.private) continue;
      let gc = e.gc && e.gc.h === e.hlc ? e.gc : null;
      if (!gc) {
        let s = null;
        if (e.dev === self.deviceId) s = mySeq;
        else {
          const pe = peers[e.dev];
          if (pe && pe.vec && Number.isInteger(pe.vec[e.dev]) && pe.lastSeen > H.parse(e.hlc).p + DAY_MS) s = pe.vec[e.dev];
        }
        if (s === null) continue;
        gc = { h: e.hlc, d: e.dev, s };
        const mark = gc;
        await st.update('events', e.id, (cur) => (cur && cur.deleted && cur.hlc === mark.h ? { ...cur, gc: mark } : undefined));
      }
      if (t - H.parse(e.hlc).p < TOMB_KEEP) continue;
      if (!others.every((d) => ((peers[d.id] && peers[d.id].vec && peers[d.id].vec[gc.d]) || 0) >= gc.s)) continue;
      const mark = gc;
      const r = await st.update('events', e.id, (cur) => (cur && cur.deleted && cur.hlc === mark.h ? null : undefined));
      if (r.changed) n++;
    }
    return n;
  }

  // ---------- 受け取り ----------
  const syncNote = { title: '予定表を同期しました', body: '', tag: 'tsunagu-sync', silent: true };
  const ign = (why) => ({ ok: false, ignored: why });
  const hasOwn = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);

  /**
   * push で届いた中身を開いて反映する（sw.js・試験から）。戻り値に notification（必ず出す通知の中身）を含む。
   *   組の鍵の包み {g, iv, ct}: 署名つきの封筒。送り手が組にいる端末で、署名が通る物だけ反映する
   *   join の包み {t:'join', n, ek, ...}: 招く側が、加わる側から来た申し込みを控える（受け入れは利用者が決める）
   *   reveal の包み {t:'reveal', n, ...}: 加わる側が、招いた側から確認の数字の元（乱数 r）を受け取る
   *   welcome の包み {t:'welcome', n, ...}: 加わる側が、招いた側から組の鍵と全部の写しを受け取る（［はい］を押すまで保留）
   *   reject の包み {t:'reject', n, ...}: 加わる側が、招いた側から「断られた」知らせを受け取る（join と同じ一時の鍵で包む）
   */
  async function receive(wrapper) {
    // 頁の作り直し・入り直しの段と順番にする（sw が古い組で確かめている間に頁が家族を消し、その後で sw が古い家族の物を書かないように）
    return withLock(async () => {
      let r;
      try {
        if (wrapper && wrapper.t === 'join') r = await receiveJoin(wrapper);
        else if (wrapper && wrapper.t === 'reveal') r = await receiveReveal(wrapper);
        else if (wrapper && wrapper.t === 'welcome') r = await receiveWelcome(wrapper);
        else if (wrapper && wrapper.t === 'reject') r = await receiveReject(wrapper);
        else r = await receiveGroup(wrapper);
      } catch (e) { lastError = e; r = ign('error'); }
      r.notification = await notificationFor(r);
      return r;
    });
  }

  async function receiveGroup(wrapper) {
    const g = await getGroup();
    if (!g) return ign('nogroup');
    let signed;
    try { signed = await P.openSigned(g, wrapper); } catch (_) { return ign('decrypt'); }
    const envp = signed.envp;
    const bad = P.checkEnvelope(envp, g.groupId);
    if (bad) return ign(bad);
    const self = await ensureSelf();
    if (envp.from === self.deviceId) return ign('self');
    // 送り手の確かめ: 組にいる（外されていない）端末で、その端末の署名の鍵で署名が通る物だけ受ける
    const fromDev = await st.get('devices', envp.from);
    if (!fromDev) return ign('unknown');
    if (fromDev.removed) return ign('removed');
    if (!(await I.verifyText(fromDev.signPub, signed.text, signed.sig))) return ign('signature');
    // 加わる途中（welcome を当てている間に落ちた）: 開いた時に当て直すので、それまでは受けない（後で送り直しが来る）
    const jn = await metaGet('join');
    if (jn && jn.state === 'held') return ign('joining');
    if (envp.kind === 'close') return processClose(envp, signed);
    if (await metaGet('familyClosed')) return ign('closed'); // 家族が作り直された後は、close のほかは受けない
    return processEnvelope(envp);
  }

  // ---------- 家族が作り直された知らせ（close）を受ける・回す ----------
  /**
   * close を受ける（送り手の確かめが済んだ物）。familyClosed を立て（以後は家族へ送らない・close のほかは受けない）、回す控え（closeRelay）に入れる。
   * close の lost（外した端末）は、この close を回す時に除くだけに使う。ほかの close の受け取りには効かせない（後から来る close も捨てない）。
   * 同じ close（送り手と HLC が同じ）は二度目からは何もしない（回し合いで止まる）。
   */
  async function processClose(envp, signed) {
    if (!H.isValid(envp.hlc)) return ign('hlc');
    const b = envp.body && typeof envp.body === 'object' ? envp.body : {};
    const lost = Array.isArray(b.lost) ? [...new Set(b.lost.filter((x) => typeof x === 'string'))].slice(0, 64) : [];
    const key = envp.from + '|' + envp.hlc;
    let first = false, dup = false;
    await metaUpd('familyClosed', (cur) => {
      if (cur && (cur.seen || []).includes(key)) { dup = true; return undefined; }
      // bys＝close を送ってきた端末の並び（2台以上から来た時は、届いた順に全部の名前を出す）
      if (!cur) { first = true; return { by: envp.from, bys: [envp.from], at: now(), seen: [key] }; }
      const bys = [...new Set([...(cur.bys || [cur.by]), envp.from])].slice(0, 16);
      return { ...cur, bys, seen: [...(cur.seen || []), key].slice(-32) };
    });
    if (dup) return { ok: true, from: envp.from, kind: 'close', changed: false, dup: true };
    // 回すのは送り手ごとに1通（close が何通来ても push を増やさない）。全体の上限は置かない（後から来た送り手の分も必ず回す）
    await metaUpd('closeRelay', (l) => {
      l = l || {};
      if (Object.values(l).some((x) => x.from === envp.from)) return undefined;
      return { ...l, [key]: { text: signed.text, sig: signed.sig, from: envp.from, lost, at: now(), done: [] } };
    });
    notifySyncSoon();
    return { ok: true, from: envp.from, kind: 'close', changed: true, familyClosed: true, closeFirst: first, byName: await closerName(envp.from) };
  }

  /** 端末の id → その端末の人の名前（分からなければ端末の名前・それも無ければ ''） */
  async function closerName(id) {
    const d = id ? await st.get('devices', id) : null;
    if (!d) return '';
    const m = d.memberId ? await st.get('members', d.memberId) : null;
    return m && !m.deleted && m.name ? m.name : d.name || '';
  }

  /**
   * 受けた close を、ほかの端末へ1回だけ回す（頁だけ）。中身も署名も元のまま（from は作り直した端末）＝受けた側には回した端末の名前は出ない。
   * 回さない相手: 自分・close の送り手・その close の lost・届かない印の付いた端末。届かなかった相手へは 1 日まで開くたびに試す。
   */
  async function relayCloses() {
    if (!transport) return;
    if (relaying) { relayAgain = true; return; } // 回している最中に届いた別の close は、今の回しが終わったらすぐ回す（重ねて走らせない）
    relaying = true;
    try {
      do { relayAgain = false; await relayClosesOnce(); } while (relayAgain);
    } finally { relaying = false; }
  }
  /** familyClosed の送り手の名前を並べる（「X・A」） */
  async function closerNames(fc) {
    const names = [];
    for (const id of fc.bys || [fc.by]) { const nm = await closerName(id); if (nm && !names.includes(nm)) names.push(nm); }
    return names.join('・');
  }
  async function relayClosesOnce() {
    const l = (await metaGet('closeRelay')) || {};
    const g = await getGroup();
    if (!g) return;
    const self = await ensureSelf();
    for (const [key, e] of Object.entries(l)) {
      if (e.finished) continue;
      const peers = await getPeers();
      const targets = now() - e.at > DAY_MS ? [] : devicesActive(await st.getAll('devices')).filter((d) => {
        if (d.id === self.deviceId || d.id === e.from || e.lost.includes(d.id) || e.done.includes(d.id) || !d.sub || !d.vapid) return false;
        const u = peers[d.id] && peers[d.id].unreachable;
        return !(u && u.endpoint === d.sub.endpoint);
      });
      const done = [];
      if (targets.length) {
        const wire = await P.sealPresigned(g, e.text, e.sig);
        for (const d of targets) {
          const r = await pushWires(d, [wire]);
          if (r === 'ok' || r === 'gone') done.push(d.id);
        }
      }
      await metaUpd('closeRelay', (m) => {
        if (!m || !hasOwn(m, key)) return undefined;
        const x = m[key];
        x.done = [...new Set([...x.done, ...done])];
        if (targets.every((d) => done.includes(d.id))) x.finished = true;
        return m;
      });
    }
  }

  async function notificationFor(r) {
    if (r && r.kind === 'join' && r.joinPending) {
      return { title: '参加の申し込みがあります', body: `${r.joinName || '新しい端末'}・開いて、相手の画面の数字を入れてください`, tag: 'tsunagu-join', silent: false };
    }
    if (r && r.kind === 'reveal' && r.changed) {
      return { title: '確認の数字が出ました', body: '開いて、招いた人に数字を伝えてください', tag: 'tsunagu-join', silent: false };
    }
    if (r && r.held) {
      return { title: '参加の返事が届きました', body: '開いて、招いた人の画面に「一致しました」と出たか確かめてください', tag: 'tsunagu-join', silent: false };
    }
    if (r && r.kind === 'join' && r.refused === 'removed') {
      return { title: '参加の申し込みを受け付けませんでした', body: '外した端末からの申し込みです。相手にもう一度 QR コードを読み取ってもらってください', tag: 'tsunagu-join', silent: false };
    }
    if (r && r.kind === 'reject' && r.changed && r.why === 'expired') {
      return { title: '招待の期限が切れました', body: '招いた人の端末で、招待をもう一度作り直してもらってください', tag: 'tsunagu-join', silent: false };
    }
    if (r && r.kind === 'reject' && r.changed && r.why === 'replaced') {
      return { title: 'この QR コードは使えなくなりました', body: '招いた人の端末の新しい QR コードを読み取ってください', tag: 'tsunagu-join', silent: false };
    }
    if (r && r.kind === 'reject' && r.changed) {
      return { title: '参加の申し込みが断られました', body: '招いた人の端末で、招待をもう一度作り直してもらってください', tag: 'tsunagu-join', silent: false };
    }
    if (r && r.kind === 'close' && r.closeFirst) {
      return { title: 'グループが作り直されました', body: `${r.byName || 'メンバー'}さんの端末でグループが作り直されました。開いて「入り直す」を押してください（予定は消えません）`, tag: 'tsunagu-family', silent: false };
    }
    if (r && r.newDevices) {
      const { count, byName } = r.newDevices;
      return {
        title: '新しい端末がグループに加わりました',
        body: `${byName ? `${byName}さんの端末からの招待です。` : count > 1 ? `${count}台です。` : ''}心当たりが無い時は「設定 › メンバーと端末」で確かめてください`,
        tag: 'tsunagu-device', silent: false,
      };
    }
    const n = r && r.notice;
    if (!n) return syncNote;
    const settings = await getSettings();
    const meId = await getMeId();
    if (settings.notify.familyChange === false) return syncNote;
    if (n.byMemberId === meId && !settings.notify.mine) return syncNote;
    const verb = n.action === 'add' ? '追加' : n.action === 'delete' ? '削除' : '変更';
    return {
      title: `${n.byName || '誰か'}さんが予定を${verb}`,
      body: `${n.title || '（タイトルなし）'}\n${C.noticeWhen(n.start, n.end, n.allDay)}`,
      tag: 'ev-' + n.eventId, silent: false,
    };
  }

  /** 署名の確かめが済んだ封筒（part から組み立てた中身を含む）を反映する */
  async function processEnvelope(envp) {
    if (!H.isValid(envp.hlc)) return ign('hlc');
    if (envp.kind === 'part') {
      await touchPeer(envp);
      const inner = await P.addPart(st, envp, now());
      if (!inner) return { ok: true, from: envp.from, kind: 'part', changed: false };
      const bad = inner.kind === 'part' ? '分割の中に分割' : P.checkEnvelope(inner, envp.g);
      if (bad) return ign(bad);
      return processEnvelope(inner);
    }
    if (envp.kind === 'join' || envp.kind === 'reveal' || envp.kind === 'welcome' || envp.kind === 'reject' || envp.kind === 'close') return ign('channel'); // 組の鍵の包みでは受けない（close は分けずに送る物）
    // 古すぎる包みは受けない（消した印を片付けた後に、消した予定が戻らない）
    if ((envp.kind === 'ev' || envp.kind === 'snap') && now() - H.parse(envp.hlc).p > STALE_ENVELOPE) return ign('stale');
    const hl = H.receive(null, envp.hlc, now());
    await hlcBump(envp.hlc);
    const out = { ok: true, from: envp.from, kind: envp.kind, changed: false, clamped: hl.clamped };
    await touchPeer(envp);
    const b = envp.body;
    // 保留していた先の時刻の記録が、時刻が追いついていれば先に受ける（サービスワーカーは時計で動けないので、何か届いた時に）
    const known = await deviceIds();
    if (await releaseHeld()) out.changed = true;

    if (envp.kind === 'ev') {
      const r = await applyEvent(b, { from: envp.from });
      out.changed = out.changed || r.changed; out.notice = r.notice || null; out.clamped = out.clamped || r.clamped;
    } else if (envp.kind === 'mem') {
      const r = await applyMember(b, { from: envp.from });
      out.changed = out.changed || r.changed; out.clamped = out.clamped || r.clamped;
    } else if (envp.kind === 'dev' || envp.kind === 'snap') {
      const lostBefore = Object.keys(await lostMap());
      if (envp.kind === 'dev') {
        const r = await applyDevice(b, { from: envp.from });
        out.changed = out.changed || r.changed; out.clamped = out.clamped || r.clamped;
      } else if (await applySnapshot(b || {}, envp.from)) out.changed = true;
      // 届かない印が外れた端末（新しい宛先が分かった）。頁がその端末へすぐ送り直す（afterPush）
      if (lostBefore.length) {
        const lostAfter = await lostMap();
        const revived = lostBefore.filter((id) => !hasOwn(lostAfter, id));
        if (revived.length) out.revived = revived;
      }
    } else if (envp.kind === 'ping') {
      // 相手から届かない端末の一覧（relayFor が、新しい宛先を知っていれば回す）。来るたびに置き換える
      const lost = lostOf(b);
      await peerUpd(envp.from, (pe) => {
        if (lost) pe.lost = lost; else delete pe.lost;
        if (pe.relayed) { for (const k of Object.keys(pe.relayed)) if (!lost || !hasOwn(lost, k)) delete pe.relayed[k]; if (!Object.keys(pe.relayed).length) delete pe.relayed; }
      });
    }
    const added = await addedSince(known);
    if (added) out.newDevices = added;
    if (envp.seq > 0) await markReceived(envp.from, [envp.seq, ...(Array.isArray(envp.sup) ? envp.sup : [])]);
    await noteConfirmed(envp.from);
    return out;
  }

  const deviceIds = async () => new Set((await st.getAll('devices')).map((d) => d.id));
  /** known（前の端末の id）に無い端末が増えていれば、知らせの中身（無ければ null）。必ず知らせる（設定で通知を切っていても）。名前は、送り手が自分で書いて署名した時だけ出す */
  async function addedSince(known) {
    const added = devicesActive(await st.getAll('devices')).filter((d) => !known.has(d.id));
    if (!added.length) return null;
    return { count: added.length, byName: added.length === 1 && added[0].addedBy ? await closerName(added[0].addedBy) : '' };
  }

  /** 確かめ合いの lost（{端末の id: その端末の記録の hlc}）を読める形だけにする。無い・空なら null */
  function lostOf(b) {
    const l = b && b.lost;
    if (!l || typeof l !== 'object' || Array.isArray(l)) return null;
    const out = {};
    for (const [id, h] of Object.entries(l).slice(0, 64)) if (DEVICE_ID.test(id) && H.isValid(h)) out[id] = h;
    return Object.keys(out).length ? out : null;
  }

  async function touchPeer(envp) {
    await peerUpd(envp.from, (pe) => {
      pe.lastSeen = now();
      const cur = pe.vec || {};
      for (const [id, n] of Object.entries(envp.vec || {})) if (Number.isInteger(n)) cur[id] = Math.max(cur[id] || 0, n);
      pe.vec = cur;
    });
    await metaSet('lastReceivedAt', now());
  }

  /** 受け取った記録は HLC を書き換えずに、新しい方（HLC が大きい方）を残す。時計が進んだ端末の記録も、全員が同じ印で持つ */
  async function applyEvent(raw, { silent = false, from = null } = {}) {
    const rec = sanitizeEvent(raw);
    if (!rec) return { changed: false };
    const self = await ensureSelf();
    const clamped = H.receive(null, rec.hlc, now()).clamped;
    if (H.isFarFuture(rec.hlc, now())) { await holdRecord('events', rec, from); return { changed: false, held: true, clamped }; }
    let old = null;
    const res = await st.update('events', rec.id, (cur) => {
      old = cur;
      if (cur && H.compare(cur.hlc, rec.hlc) >= 0) return undefined;
      if (cur && cur.private) return undefined; // 自分だけの予定は他の端末から触れない
      const next = keepAuthor(cur, { ...rec });
      if (!silent && cur && cur.conflict) next.conflict = cur.conflict;
      if (!silent && cur && !cur.deleted && !rec.deleted && cur.dev === self.deviceId
        && now() - H.parse(cur.hlc).p <= TEN_MIN) {
        next.conflict = { by: rec.updatedBy, at: iso(now()) };
      }
      return next;
    });
    if (!res.changed) return { changed: false, clamped };
    let notice = null;
    if (!silent) {
      const wasLive = old && !old.deleted;
      let action = null;
      if (rec.deleted) action = wasLive ? 'delete' : null;
      else if (rec.of) action = rec.cancel ? (old && old.cancel && !old.deleted ? null : 'delete') : 'change'; // この日だけ直す・消す（版5）
      else action = wasLive ? 'change' : 'add';
      if (action) {
        const mem = await st.get('members', rec.updatedBy);
        notice = {
          type: 'ev', action, eventId: rec.id, title: rec.title || (old && old.title) || '',
          start: rec.deleted && old ? old.start : rec.start, end: rec.deleted && old ? old.end : rec.end,
          allDay: !!(rec.deleted && old ? old.allDay : rec.allDay),
          byMemberId: rec.updatedBy, byName: mem && !mem.deleted ? mem.name : '',
        };
      }
    }
    return { changed: true, notice, clamped };
  }

  async function applyMember(raw, { from = null } = {}) {
    const rec = sanitizeMember(raw);
    if (!rec) return { changed: false };
    const clamped = H.receive(null, rec.hlc, now()).clamped;
    if (H.isFarFuture(rec.hlc, now())) { await holdRecord('members', rec, from); return { changed: false, held: true, clamped }; }
    const res = await st.update('members', rec.id, (cur) => (cur && H.compare(cur.hlc, rec.hlc) >= 0 ? undefined : rec));
    return { changed: res.changed, clamped };
  }

  /**
   * 端末の記録。from＝この記録を送ってきた端末（署名の確かめが済んだ送り手）。
   *  ・「外した（removed）」は一度立ったら戻さない（時刻の大小より強い）。外す知らせでは印だけ付ける（宛先・鍵・名前は今の記録のまま）。
   *  ・外す以外で既にある記録を変えられるのは本人（from が記録の端末）だけ。まだ知らない端末の最初の記録（招いた端末が受け入れて回す物・全部の写しの中の物）は受ける。
   *  ・今より 1 日を超えて先の記録は、書き換えずに保留する。
   */
  async function applyDevice(raw, { from = null } = {}) {
    const rec = sanitizeDevice(raw);
    if (!rec) return { changed: false };
    const self = await ensureSelf();
    const t = now();
    // 人が外した記録: 「外してからの時間」を、この端末の時計の時刻に直して手元に持つ
    const kickedAt = rec.kickedAgo === undefined ? undefined : t - rec.kickedAgo;
    delete rec.kickedAgo;
    const kicked = kickedAt === undefined ? {} : { kickedAt };
    const clamped = H.receive(null, rec.hlc, t).clamped;
    if (rec.id === self.deviceId) {
      // 自分の記録は自分が正。外された知らせだけ受ける
      if (rec.removed && !(await metaGet('removedSelf'))) {
        await metaSet('removedSelf', kickedAt ?? t); // 値は外された時刻（この端末の時計。遅くともこの時には外れていた）
        return { changed: true, clamped }; // 画面に知らせる（syncStatus の removedSelf）
      }
      return { changed: false, clamped };
    }
    const far = H.isFarFuture(rec.hlc, t);
    // 本人の署名も無く、書いた端末と送ってきた端末が違う: 招いた端末の名乗りは確かめられないので載せない
    if (from && from !== rec.id && rec.dev !== from && !rec.ssig) rec.invitedBy = null;
    if (rec.removed) {
      const r = await st.update('devices', rec.id, (cur) => {
        if (!cur) return { ...rec, ...kicked };
        // もう外してある: 外した時刻だけ、知らなかったか早い物が来たら足す
        if (cur.removed) return kickedAt === undefined || cur.kickedAt <= kickedAt ? undefined : { ...cur, kickedAt };
        return { ...cur, removed: true, hlc: !far && H.compare(rec.hlc, cur.hlc) > 0 ? rec.hlc : cur.hlc, ...kicked };
      });
      await dropHeld('devices:' + rec.id); // 外した端末の保留は要らない
      return { changed: r.changed && !(r.old && r.old.removed), clamped };
    }
    // 本人でない端末が回してきた（中継・全部の写し）記録は、本人の署名（ssig）が今の署名の公開鍵で通る時だけ受ける
    const cur0 = await st.get('devices', rec.id);
    const relayOk = from !== rec.id && !!cur0 && !cur0.removed && !!rec.ssig && !!cur0.signPub && cur0.signPub === rec.signPub
      && (await I.verifyText(cur0.signPub, devText(rec), rec.ssig));
    const mayChange = (cur) => !cur || (!cur.removed && (from === rec.id || (relayOk && cur.signPub === rec.signPub)));
    if (!mayChange(cur0)) return { changed: false, clamped };
    if (far) { await holdRecord('devices', rec, from); return { changed: false, held: true, clamped }; }
    const res = await st.update('devices', rec.id, (cur) => {
      if (!mayChange(cur) || (cur && H.compare(cur.hlc, rec.hlc) >= 0)) return undefined;
      // 手元だけの欄 addedBy＝この端末をグループに加えた端末（最初の記録を自分で書いて、自分の署名で送ってきた端末）。本人の名乗り（invitedBy）では替わらない
      const by = cur ? cur.addedBy : from && from !== rec.id && rec.dev === from ? from : null;
      return by ? { ...rec, addedBy: by } : rec;
    });
    if (res.changed && res.old && res.old.sub && rec.sub && res.old.sub.endpoint !== rec.sub.endpoint) {
      await peerUpd(rec.id, (pe) => { delete pe.unreachable; });
    }
    return { changed: res.changed, clamped };
  }

  // ---- 先の時刻の記録の保留 ----
  /** 保留に入れる（同じ記録は HLC の大きい方だけ残す）。上限を超えたら一番先の時刻の物から捨てる */
  async function holdRecord(store, rec, from) {
    const key = store + ':' + rec.id;
    await metaUpd('held', (m) => {
      m = m || {};
      // 同じ版がもう保留にあれば、送り手だけを今届けた端末に替える（入り直した端末の持ち越し: 前の身元は外れていて、そのままだと捨てる）
      const newer = m[key] ? H.compare(m[key].rec.hlc, rec.hlc) : -1;
      if (newer > 0 || (newer === 0 && m[key].from === from)) return undefined;
      m[key] = { store, rec, from };
      const keys = Object.keys(m);
      if (keys.length > HELD_MAX) {
        keys.sort((a, b) => H.compare(m[a].rec.hlc, m[b].rec.hlc));
        for (const k of keys.slice(HELD_MAX)) delete m[k];
      }
      return m;
    });
  }
  async function dropHeld(key) {
    await metaUpd('held', (m) => {
      if (!m || !hasOwn(m, key)) return undefined;
      delete m[key];
      return Object.keys(m).length ? m : null;
    });
  }
  /**
   * 保留のうち受けない物: 保留している間に送り手が外された（記録が消えた）・予定と家族は書いた端末を人が外した。
   * 入り直しで置き換えただけの身元（kickedAt が無い）が書いた物は受ける＝時計が進んでいた端末の直しを消さない
   */
  async function heldDead(e) {
    if (e.from) {
      const sender = await st.get('devices', e.from);
      if (!sender || sender.removed) return true;
    }
    const writer = e.store !== 'devices' && e.rec.dev ? await st.get('devices', e.rec.dev) : null;
    return !!writer && !!writer.removed && writer.kickedAt !== undefined;
  }
  /** 時刻が追いついた（今から 1 日以内になった）保留の記録を受ける。戻り値: 何か変わったか */
  async function releaseHeld() {
    const held = await metaGet('held');
    if (!held) return false;
    let changed = false;
    for (const [key, e] of Object.entries(held)) {
      if (H.isFarFuture(e.rec.hlc, now())) continue;
      if (await heldDead(e)) { await dropHeld(key); continue; }
      let r = { changed: false };
      if (e.store === 'events') r = await applyEvent(e.rec, { silent: true, from: e.from });
      else if (e.store === 'members') r = await applyMember(e.rec, { from: e.from });
      else if (e.store === 'devices') r = await applyDevice(e.rec, { from: e.from });
      if (r.changed) changed = true;
      await metaUpd('held', (m) => {
        if (!m || !hasOwn(m, key) || m[key].rec.hlc !== e.rec.hlc) return undefined; // 受けている間に、もっと新しい保留に替わった
        delete m[key];
        return Object.keys(m).length ? m : null;
      });
    }
    return changed;
  }

  /** 全部の写し（welcome・snap の中身）を反映する。LWW で合わせる（削除の印も同じ）。from＝送ってきた端末。戻り値: 何か変わったか */
  async function applySnapshot(b, from = null) {
    let changed = false;
    for (const m of b.members || []) if ((await applyMember(m, { from })).changed) changed = true;
    for (const d of b.devices || []) if ((await applyDevice(d, { from })).changed) changed = true;
    for (const e of b.events || []) if ((await applyEvent(e, { silent: true, from })).changed) changed = true;
    const self = await ensureSelf();
    await adoptBases(b.vec, self.deviceId);
    return changed;
  }

  /** 招いた端末が受け入れた端末から、署名の通る中身が1つでも届いた＝welcome を受け取れた（招いた側が VAPID を替えてよい印） */
  async function noteConfirmed(from) {
    const m = await metaGet('invites');
    const todo = (all) => Object.values(all || {}).some((iv) => hasOwn(iv.joins, from) && iv.joins[from].state === 'accepted' && !iv.joins[from].confirmed);
    if (!todo(m)) return;
    await metaUpd('invites', (all) => {
      if (!todo(all)) return undefined;
      for (const iv of Object.values(all)) if (hasOwn(iv.joins, from)) iv.joins[from].confirmed = true;
      return all;
    });
  }

  // ---------- 組を作る・自分の記録 ----------
  /**
   * 組が無ければ作る。家族の作り直し・入り直しの途中（famReset）と、加わる途中（welcome がまだ）は作らない（null を返す・手元の記録は普通に書ける）。
   * inReset＝作り直しの最後の段（新しい組を作る）から呼ぶ時
   */
  async function ensureGroup({ inReset = false } = {}) {
    if (await getGroup()) return getGroup();
    if (!inReset) {
      if (await metaGet('famReset')) return null;
      const j = await metaGet('join');
      // 最初の参加で断られた・期限切れの端末は、自分で家族を作れる（b1fcd665 と同じ）。入り直しが済んでいない間は、期限切れ・断り・やめた後も
      // 作らない（1台だけのグループができない）。抜ける道は「入り直す」か「作り直す」
      if (j && (['pending', 'sent', 'held'].includes(j.state) || (j.rejoin && j.state !== 'welcomed'))) return null;
    }
    if (!groupLock) {
      groupLock = (async () => {
        // 断られた・期限切れの加わる途中から自分の家族を作る時: 加わる途中の記録と、招こうとした端末の記録などを消す
        // （joining を null に戻す・招こうとした家族へ送らない・welcome で渡さない・遅れた welcome で組を上書きしない）
        // 身元も作り直す（宛先と VAPID の鍵を、招こうとした相手へ渡してある）
        if (!inReset && (await metaGet('join'))) { await scrubFamily(); await resetSelf(); }
        const self = await ensureSelf();
        const grp = G.generateGroup();
        const profile = (await metaGet('profile')) || { memberId: 'm-' + rndHex(4), name: '自分', color: '#b4472f', birthday: null };
        await metaSet('profile', profile);
        await metaSet('group', grp);
        await metaSet('meId', profile.memberId);
        // 自分の家族の記録がもうあれば（家族を作り直した時）そのまま使う（控えの profile で上書きしない）
        const curMe = await st.get('members', profile.memberId);
        if (!curMe || curMe.deleted) await commit('mem', 'members', { id: profile.memberId, name: profile.name, color: profile.color, birthday: profile.birthday || null, deleted: false });
        await commit('dev', 'devices', {
          id: self.deviceId, memberId: profile.memberId, name: defaultDeviceName(profile, self), kind: self.kind,
          sub: self.sub, vapid: self.vapid, signPub: self.signKey.pub, removed: false,
        });
        return grp;
      })().finally(() => { groupLock = null; });
    }
    return groupLock;
  }
  function defaultDeviceName(profile, self) {
    const p = profile && profile.name ? profile.name + 'の' : '';
    return p + (self.kind === 'pc' ? 'パソコン' : 'スマホ');
  }

  const sameSub = (a, b) => !!a && !!b && a.endpoint === b.endpoint && a.p256dh === b.p256dh && a.auth === b.auth;

  /**
   * 起動の時: 自分の端末の記録が今の宛先・鍵と違う（宛先を替えた後、配り終える前に閉じた）か、控えに積む前に閉じた（selfUnsent）なら、配り直す
   */
  async function republishSelf() {
    if (!(await getGroup())) return;
    const self = await ensureSelf();
    const rec = await st.get('devices', self.deviceId);
    if (!rec || rec.removed || !self.sub) return;
    const stale = !sameSub(rec.sub, self.sub) || !rec.vapid || rec.vapid.pub !== self.vapid.pub;
    if (stale || (await metaGet('selfUnsent'))) await publishSelfDevice();
  }

  async function ensureSubscription({ ask = false } = {}) {
    if (!env.subscribe) return null;
    const self = await ensureSelf();
    let sub = null;
    try { sub = await env.subscribe(self.vapid.pub, { ask }); } catch (e) { lastError = e; sub = null; }
    if (!sub) return null;
    if (sameSub(self.sub, sub)) return sub;
    // 購読している間に身元や鍵が替わっていたら、前の鍵の宛先を書かない
    const kept = await metaUpd('self', (s) => (s && s.deviceId === self.deviceId && s.vapid.pub === self.vapid.pub ? { ...s, sub } : undefined));
    if (!kept.changed) return null;
    const rec = await st.get('devices', self.deviceId);
    if (rec) {
      const { hlc, dev, ...rest } = rec;
      // まだ加わり切っていない（welcome 前）の端末は変更の控えには入れず、join の中で渡す
      const j = await metaGet('join');
      if (j && j.state !== 'welcomed') await st.put('devices', self.deviceId, { ...rec, sub, vapid: self.vapid, hlc: await nextHlc() });
      else await commit('dev', 'devices', { ...rest, sub, vapid: self.vapid, signPub: self.signKey.pub });
    }
    const j = await metaGet('join');
    if (j && j.state !== 'welcomed') await sendJoin();
    notifySyncSoon();
    return sub;
  }

  // ---------- 招待と参加 ----------
  // 流れ（招待 v3・組の鍵は QR に入れない）:
  //  1. 招く側: 招待ごとに一時の ECDH 鍵対と乱数 r を作り、QR（組の番号・招く端末の購読と VAPID の鍵対と署名の公開鍵・一時の公開鍵・nonce・
  //     r の hash（c）・期限10分）を出す。r そのものは出さない。
  //  2. 加わる側: QR を読み、自分の一時の鍵対を作る。join（自分の端末と署名の公開鍵だけ。名前・誕生日は入れない）を、
  //     招く側の一時の公開鍵との ECDH で包んで送る。数字はまだ出ない。
  //  3. 招く側: 最初の1件だけを「参加の申し込み」に控え（iv.first・1回だけ書く）、その端末へ r を渡す（reveal・頁が送る）。
  //     ★ r を渡す相手は1つの招待で1組（一時の公開鍵・id・署名の公開鍵）だけ。2組に渡すと、数字が合う鍵を探せるようになる。
  //  4. 加わる側: r が c と合うのを確かめ、確認の数字（SAS）を出す。招く側の利用者がそれを聞いて打ち込む（acceptJoin(id, 数字)・3回まで）。
  //     合えば、新しい端末の記録に署名して他の端末へ回し、welcome（組の鍵と全部の写し）を加わる側の一時の公開鍵との ECDH で包んで送る。
  //     正しい数字は、招く側のどの口にも出さない。
  //  5. 加わる側: welcome は封筒のまま置く（welcomeHeld）。利用者が「相手の画面に一致と出た」と押した時（approveJoin）に初めて当て、自分の名前と予定を配る。
  //  6. 済んだ後（受け取りが確かめられた・断った・期限切れ）、招く端末は VAPID の鍵対と購読を作り直す（QR に出た VAPID の秘密鍵を使えなくする）。
  //     受け取りが確かめられる前（welcome が落ちたかもしれない間）は替えない: 加わる側が頁を開くたびに join を送り直し（24 時間まで）、
  //     招く側は同じ端末からの join には welcome を送り直すため、古い住所がまだ要る。
  //     加わる側は替えない: join は招く側の一時の鍵あてに包み、その鍵は数字の計算に入っている＝加われた時は本物の招いた端末にしか渡っていない。
  let rotating = null; // VAPID の作り直しが走っている間の約束

  /**
   * 申し込みの端末の id が使えない訳（使えれば null）。同じ id で同じ鍵は通す＝welcome が落ちて招き直す端末。
   *  'removed'＝外した端末そのもの（同じ鍵）: 断りを返し、相手は次の申し込みで id と鍵を作り直す
   *  'other'＝自分の id・今ある id や外した id で署名の鍵が違う: 控えも返事もしない
   */
  async function idClash(dev) {
    if (dev.id === (await ensureSelf()).deviceId) return 'other';
    const cur = await st.get('devices', dev.id);
    if (!cur) return null;
    if (cur.signPub !== dev.signPub) return 'other';
    return cur.removed ? 'removed' : null;
  }

  /** 前の招待を閉じる（QR を作り直した）。新しい申し込みは断る。もう届いている申し込みは、受け入れる・断るまで残す */
  function closeOlderInvites(m) {
    for (const iv of Object.values(m)) {
      if (iv.closed) continue;
      iv.superseded = true;
      if (!Object.values(iv.joins).some((j) => j.state === 'pending')) { iv.closed = true; iv.closedAt = now(); }
    }
  }

  /** 前の版の招待（r が無い）を閉じる・前の版で始めた参加（c が無い）を期限切れにする（前の手順へは落とさない） */
  async function dropOldInvites() {
    await metaUpd('invites', (m) => {
      const old = Object.values(m || {}).filter((iv) => !iv.r && !iv.closed);
      if (!old.length) return undefined;
      for (const iv of old) {
        iv.closed = true; iv.closedAt = now();
        for (const j of Object.values(iv.joins)) if (j.state === 'pending') j.state = 'expired';
      }
      return m;
    });
    const j = await metaGet('join');
    if (j && !j.c && !(await getGroup())) await expireJoin();
  }

  async function createInvite(opts = {}) {
    if (await metaGet('familyClosed')) throw new Error(CLOSED_NO_INVITE);
    if (rotating) await rotating.catch(() => {}); // 作り直しの途中の古い宛先を招待に書かない
    await ensureGroup();
    await ensureSubscription({ ask: true });
    const g = await getGroup();
    if (!g) throw new Error('グループがまだありません（入り直しの途中は招待できません）');
    const self = await ensureSelf();
    const rec = await st.get('devices', self.deviceId);
    const sub = rec ? rec.sub : self.sub;
    if (opts && opts.reuse) { // 画面を開き直しただけ: 期限が残り、申し込みの無い招待があれば同じ QR を返す
      const same = Object.values((await metaGet('invites')) || {}).find((iv) => iv.qr && iv.r && iv.g === g.groupId && !iv.closed && !iv.superseded
        && !Object.keys(iv.joins).length && iv.exp - now() > REUSE_LEFT && !!sub && iv.ep === sub.endpoint && iv.vp === self.vapid.pub);
      if (same) return { qrText: same.qr, code: '', expiresAt: iso(same.exp) };
    }
    const nonce = G.randomB64u(16);
    const exp = now() + TEN_MIN;
    const ek = await I.generateEcdh();
    const r = G.randomB64u(32); // 確認の数字の元。招待には hash だけを入れる
    const payload = {
      v: 3, g: g.groupId,
      inviter: { id: self.deviceId, kind: self.kind, sub, vapid: self.vapid, signPub: self.signKey.pub },
      ek: ek.pub, nonce, exp, c: await I.commitOf(r),
    };
    const qrText = b64u(new TextEncoder().encode(JSON.stringify(payload)));
    await metaUpd('invites', (m) => {
      m = m || {};
      closeOlderInvites(m);
      m[nonce] = { g: g.groupId, exp, ek, r, first: null, joins: {}, closed: false, qr: qrText, ep: sub ? sub.endpoint : '', vp: self.vapid.pub };
      return m;
    });
    await st.del('meta', 'joinRefused');
    await metaSet('vapidExposed', true); // この QR で VAPID の秘密鍵が人の目に触れる。招待が済んだら替える
    await st.del('meta', 'joinOthers'); // 作り直したので「ほかの端末からも申し込みがあった」の印は消す
    if (emit) { // 誰も参加しないまま期限が切れた時にも、頁が開いたままなら VAPID を替える
      const tm = setTimeout(() => bg(finalizeInvites()), TEN_MIN + ACCEPT_GRACE + 1000);
      if (tm && tm.unref) tm.unref();
    }
    // 確認の数字は加わる側の画面にだけ出る（code はいつも空）
    return { qrText, code: '', expiresAt: iso(exp) };
  }

  function decodeInvite(text) {
    let p, qr;
    try {
      qr = String(text || '').trim().replace(/\s+/g, '');
      p = JSON.parse(new TextDecoder().decode(unb64u(qr)));
    } catch (_) { throw new Error('招待のコードを読み取れません'); }
    const inv = p && p.inviter;
    if (p && Number.isInteger(p.v) && inv && p.v !== 3) throw new Error(p.v < 3 ? OLD_INVITE : NEW_INVITE); // 前の手順へは落とさない
    if (!p || p.v !== 3 || typeof p.g !== 'string' || typeof p.ek !== 'string' || typeof p.nonce !== 'string' || typeof p.exp !== 'number'
      || typeof p.c !== 'string' || !p.c || !inv || typeof inv.id !== 'string' || typeof inv.signPub !== 'string') {
      throw new Error('招待のコードを読み取れません');
    }
    p.qr = qr; // 確認の数字は、読んだ字の全部から作る
    return p;
  }

  /** 通知の宛先が無い端末は、数字も返事も受け取れない: 身元や予定を触る前に断る */
  async function needAddress() {
    if (env.subscribe && !(await ensureSubscription({ ask: true }))) throw Object.assign(new Error(NO_NOTIFY), { code: 'no-notify' });
  }

  /** 最初の設定で家族に加わる（加わる途中のやり直しも）。家族に入り終わった端末は断る（入り直しは rejoinWithQr） */
  async function joinWithQr(text) {
    const p = decodeInvite(text);
    if (p.exp < now()) throw new Error(EXPIRED);
    await refuseClosedGroup(p.g);
    if (await metaGet('removedSelf')) return rejoinWithQr(text); // 外された端末は、入り直しの口で戻る
    // 加わる途中（受け入れ待ち・24 時間たった後も含む）の端末は、新しい QR でやり直せる。入り終わった端末は断る
    const prev = await metaGet('join');
    const stillJoining = !!prev && prev.state !== 'welcomed' && !(await getGroup());
    if (stillJoining && prev.rejoin) return rejoinWithQr(text); // 入り直しの途中のやり直し（持ち越しを忘れないよう入り直しの口へ）
    if ((await metaGet('setupDone')) && !stillJoining) throw new Error('すでにグループに入っています');
    await ensureSelf();
    await needAddress();
    if (!stillJoining) {
      // 作りかけの自分の組があれば捨てる（最初の設定の途中でやり直した時）
      if (await getGroup()) await resetFamilyData({ withRecords: true, keepClosed: true });
      else for (const k of ['join', 'welcomePending']) await st.del('meta', k); // 前の参加の途中の記録
      return beginJoin(p);
    }
    if (await continueJoin(prev, p)) return { code: prev.code || '' }; // 同じ QR の読み直し
    // グループに入る前に読み直した端末は、端末の id と鍵を作り直す（招く側で前の端末を一覧から外していても加われる）。予定と設定はそのまま。
    // 前の身元は申し込みに添える（前の申し込みが受け入れ済みなら、招く側が前の端末を外す）。
    // 前の「加わる途中」の記録は、新しい申し込みを書くまで消さない（途中で頁が閉じても、加わる途中と前の身元を忘れない）
    inviterOf(p); // 送れない QR は、身元を作り直す前に断る
    const before = await ensureSelf();
    const old = mergeOld(applied(prev, before) ? [identityOf(before)] : [], prev.old);
    await metaUpd('join', (x) => (x ? { ...x, old, self: x.self || before.deviceId } : undefined));
    await st.del('devices', before.deviceId);
    await resetSelf();
    await st.del('meta', 'welcomePending');
    return beginJoin(p, { old, again: true });
  }

  const identityOf = (self) => ({ id: self.deviceId, signKey: self.signKey });
  /** 今の身元で申し込みを作った事があるか（読み直しの途中で閉じた・送る前に期限切れ、の身元は数えない＝前の身元の枠を使わない） */
  const applied = (join, self) => !!join.nonce && (!join.self || join.self === self.deviceId);
  /** 前の身元の並び（新しい順・同じ id は1つ・MAX_REPLACES まで） */
  function mergeOld(...lists) {
    const m = new Map();
    for (const o of lists.flatMap((l) => l || [])) if (!m.has(o.id)) m.set(o.id, o);
    return [...m.values()].slice(0, MAX_REPLACES);
  }

  /** 待っている途中で同じ QR をもう一度読んだら、前の申し込みの続きにする（鍵を作り直さない＝確認コードが変わらず、重なった扱いにならない） */
  async function continueJoin(prev, p) {
    if (prev.nonce !== p.nonce || prev.qr !== p.qr || !['pending', 'sent', 'held'].includes(prev.state)) return false;
    if (prev.self && prev.self !== (await ensureSelf()).deviceId) return false; // 読み直しの途中で閉じて、身元だけ替わった
    await ensureSubscription({ ask: true });
    await sendJoin({ retry: true });
    return true;
  }

  /** QR を読んだ後の参加の申し込み（joinWithQr・rejoinWithQr の共通）。戻り値の code は、もう数字が出ている時だけ（普通は空＝syncStatus の joinCode で待つ） */
  /** QR の招く端末の記録を確かめて返す（送れない QR は例外）。入り直しでは家族を消す前に確かめる */
  function inviterOf(p) {
    const inviter = sanitizeDevice({ ...p.inviter, memberId: '', name: '', hlc: H.format(1, 0, 'i'), removed: false });
    if (!inviter || !inviter.signPub) throw new Error('招待のコードを読み取れません');
    if (!inviter.sub || !inviter.vapid) throw new Error('招く側の端末が通知を受け取れる状態ではありません。招く側で通知を許可してから、もう一度作り直してください');
    return inviter;
  }

  /** send＝申し込みを送るところまでする（入り直しの段からは、鍵を放してから送るので false） */
  async function beginJoin(p, { rejoin = false, send = true, old = null, again = false, left = '', kickedAt = 0 } = {}) {
    const prevJ = await metaGet('join');
    if (!again && prevJ && prevJ.nonce === p.nonce && prevJ.qr === p.qr && prevJ.state !== 'expired') return { code: prevJ.code || '' }; // 同じ招待の続き（落ちた後に開き直した）
    const inviter = inviterOf(p);
    const self = await ensureSelf();
    const profile = (await metaGet('profile')) || { memberId: 'm-' + rndHex(4), name: '新しいメンバー', color: '#2f6db5', birthday: null };
    const meId = await getMeId();
    if (rejoin && meId) profile.memberId = meId;
    await metaSet('profile', profile);
    await metaSet('meId', profile.memberId);
    await st.put('devices', inviter.id, inviter);
    await st.put('devices', self.deviceId, {
      id: self.deviceId, memberId: profile.memberId, name: defaultDeviceName(profile, self), kind: self.kind,
      sub: self.sub, vapid: self.vapid, signPub: self.signKey.pub, removed: false, hlc: await nextHlc(), dev: self.deviceId,
    });
    await st.update('members', profile.memberId, (cur) => cur || {
      id: profile.memberId, name: profile.name, color: profile.color, birthday: profile.birthday || null,
      deleted: false, hlc: H.format(1, 0, self.deviceId), dev: self.deviceId,
    });
    const myEk = await I.generateEcdh();
    await dropWelcome(); // 前の申し込みへの返事（別の組の鍵）を残さない
    await metaSet('join', {
      nonce: p.nonce, exp: p.exp, g: p.g, c: p.c, qr: p.qr, inviterId: inviter.id, inviterEk: p.ek, inviterSign: inviter.signPub, myEk, code: '',
      state: 'pending', at: now(), self: self.deviceId, ...(rejoin ? { rejoin: true } : {}), ...(old && old.length ? { old } : {}), ...(left ? { left } : {}), ...(kickedAt ? { kickedAt } : {}),
    });
    if (send) {
      await ensureSubscription({ ask: true });
      await sendJoin();
      fire('change', { type: 'join' });
    }
    return { code: '' };
  }

  // ---------- 家族を作り直す・入り直す（約束 版4） ----------
  async function refuseClosedGroup(groupId) {
    const l = (await metaGet('closedGroups')) || [];
    if (l.includes(groupId)) throw new Error(CLOSED_GROUP);
  }

  /** 閉じた家族の一覧へ足す。消さない（作り直し・入り直しのたびに1件増えるだけ・閉じた家族へ戻らないため） */
  const closeGroup = (groupId) => metaUpd('closedGroups', (l) => { l = l || []; return l.includes(groupId) ? undefined : [...l, groupId]; });

  /** 家族の情報（FAMILY_META・FAMILY_STORES）を消す。今の組は先に閉じた家族の一覧へ足す（keepClosed の時は足さない）。withRecords なら予定と家族も消す（最初の設定のやり直し） */
  async function resetFamilyData({ withRecords = false, keepClosed = false } = {}) {
    const g = await getGroup();
    if (g && !keepClosed) await closeGroup(g.groupId);
    for (const k of FAMILY_META) await st.del('meta', k); // 一覧の先頭が group（途中で落ちても古い家族へ送らない）
    for (const s of withRecords ? ['events', 'members', ...FAMILY_STORES] : FAMILY_STORES) for (const k of await storageKeys(s)) await st.del(s, k);
  }

  /**
   * 身元を作り直す: 今の購読を通知の許可によらず解約（古い宛先は 410）→ 新しい端末の id・署名の鍵・VAPID を1回の書き込みで入れ替える
   * （sw.js が隙に別の身元を作らないように）→ 購読し直す（許可が無ければ宛先は後から＝ensureSubscription）。
   */
  async function resetSelf() {
    if (env.unsubscribe) { try { await env.unsubscribe(); } catch (e) { lastError = e; } }
    const old = await metaGet('self');
    const cand = { deviceId: rndHex(6), vapid: await I.generateSignKey(), signKey: await I.generateSignKey(), sub: null, kind: (old && old.kind) || env.kind || 'pc' };
    await metaUpd('self', () => cand);
    // 購読し直し（ensureSubscription）は呼び手が鍵の外でする（最大 8 秒＋通信かかり、その間サービスワーカーの受け取りを待たせないため）
  }

  /**
   * 家族を作り直す（なくした・盗まれた端末がある時）。lost＝なくした端末の id（close を送らない）。
   * familyClosed が出ている（ほかの端末がもう作り直した）時は force が要る。段の印（famReset）を先に書き、途中で落ちても onOpen で続きから。
   */
  async function recreateFamily(opts = {}) {
    if (resetRun) await resetRun.catch(() => {}); // 走っている作り直し・入り直しが終わってから
    const fr0 = await metaGet('famReset');
    if (fr0 && fr0.mode === 'recreating') { await runFamilyReset(); return true; } // 途中で止まっていた作り直しの続き
    if (fr0) { // 入り直しの印が残っていても、作り直しを頼まれたら作り直す（入り直しに横取りさせない）
      await st.del('meta', 'famReset');
      if (!(await getGroup())) { // もう家族を消して身元も作り直した後（古い家族へ close は送れない）: 新しい組を作るだけ
        if (fr0.left) await closeGroup(fr0.left);
        await st.del('meta', 'join');
        await metaSet('famReset', { mode: 'recreating', step: 'group', lost: [], at: now() });
        await runFamilyReset();
        return true;
      }
    }
    if (!(await getGroup())) {
      // 入り直しが済まないまま（期限切れ・断り・やめた）: 抜けたグループは閉じ、身元を作り直して（招こうとした相手へ今の宛先を渡してある）新しいグループを作る
      const j = await metaGet('join');
      if (!j || !j.rejoin || j.state === 'welcomed') throw new Error('グループがありません');
      if (j.left) await closeGroup(j.left);
      await metaSet('famReset', { mode: 'recreating', step: 'reset', lost: [], at: now() });
      await runFamilyReset();
      return true;
    }
    const fc = await metaGet('familyClosed');
    if (fc && !(opts && opts.force)) throw new Error(`${(await closerNames(fc)) || 'ほかのメンバー'}さんの端末がもうグループを作り直しています。「入り直す」を選んでください`);
    const self = await ensureSelf();
    const lost = [...new Set((opts && Array.isArray(opts.lost) ? opts.lost : []).filter((x) => typeof x === 'string'))];
    if (lost.includes(self.deviceId)) throw new Error('この端末は外せません');
    await metaSet('famReset', { mode: 'recreating', step: 'close', lost, at: now() });
    await runFamilyReset();
    return true;
  }

  /** 作り直した家族の QR で入り直す。家族に入っていても受け付け、予定と家族は消さない。閉じた家族・今いる家族の QR は断る */
  async function rejoinWithQr(text) {
    if (resetRun) await resetRun.catch(() => {}); // 走っている作り直し・入り直しが終わってから
    const p = decodeInvite(text);
    if (p.exp < now()) throw new Error(EXPIRED);
    await refuseClosedGroup(p.g);
    inviterOf(p); // 送れない QR（招く側の宛先が無い等）は、家族を消す前に断る
    const g = await getGroup();
    const closed = !!(await metaGet('familyClosed'));
    // 今いるグループの QR も通す（外された知らせが届かなかった端末が戻れるように）。作り直しの知らせを受けた後は、今のグループは閉じている
    if (g && g.groupId === p.g && closed) throw new Error(CLOSED_GROUP);
    const prev = await metaGet('join');
    const joining = !g && !!prev && prev.state !== 'welcomed';
    if (joining && (await continueJoin(prev, p))) return { code: prev.code || '' }; // 同じ QR の読み直し
    const fr = await metaGet('famReset');
    if (fr && fr.mode === 'recreating') throw new Error('グループを作り直している途中です。少し待ってから、もう一度読み取ってください');
    await needAddress();
    // 加わる途中の身元は、作り直す前に控えて新しい申し込みに添える（印 famReset と一緒に残る）。
    // 閉じていないグループを抜ける時の身元も添える＝同じグループへ戻る時に、前の身元が並んで残らない
    const leaving = !!g && !closed;
    const me = joining || leaving ? await ensureSelf() : null;
    const old = mergeOld(leaving || (joining && applied(prev, me)) ? [identityOf(me)] : [], joining ? prev.old : [], fr && fr.old);
    // 抜けるグループは、別のグループに入った時（applyWelcome）か作り直した時に閉じた一覧へ足す（途中でやめれば、元の QR で戻れる）
    const left = leaving ? g.groupId : (fr && fr.left) || (joining && prev.left) || '';
    // 外された知らせを受けていれば、その時刻も持ち越す（印 removedSelf は家族の情報と一緒に消えるため）
    const mine = await metaGet('removedSelf');
    const kickedAt = Number.isFinite(mine) ? mine : (fr && fr.kickedAt) || (joining && prev.kickedAt) || 0;
    await metaSet('famReset', { mode: 'rejoining', step: fr && fr.step === 'join' ? 'join' : 'reset', qr: String(text), at: now(), ...(old.length ? { old } : {}), ...(left ? { left } : {}), ...(kickedAt ? { kickedAt } : {}) });
    return runFamilyReset();
  }

  /**
   * 作り直し・入り直しの段を進める（印 famReset の段から続ける・どの段も2回やってよい作り）。
   *  作り直し: close（古い身元のまま閉じる控えを作って送る）→ reset（家族の情報を消す・身元を作り直す）→ group（新しい組）
   *  入り直し: reset → join（参加の申し込み）。QR の期限が切れていたら、加わる途中の 'expired' にして止める
   */
  //  頁の中では1本だけ走らせる（走っている約束を使い回す）。頁とサービスワーカーの間は、家族の情報を書き換える所を受け取り（receive）と同じ鍵で順番にする。
  //  送る所（close・参加の申し込み）は鍵を放してから（受け取りを待たせない）。段を進めるのは、今の印がその段のままの時だけ（古い印を書き戻さない）。
  function runFamilyReset() {
    if (!resetRun) resetRun = runFamilyResetSteps().finally(() => { resetRun = null; });
    return resetRun;
  }
  async function runFamilyResetSteps() {
    let out = true;
    const stepIs = async (fr) => { const c = await metaGet('famReset'); return !!c && c.mode === fr.mode && c.step === fr.step; };
    const advance = (fr, step) => metaUpd('famReset', (c) => (c && c.mode === fr.mode && c.step === fr.step ? { ...c, step } : undefined));
    for (let i = 0; i < 8; i++) {
      const fr = await metaGet('famReset');
      if (!fr) break;
      if (fr.mode === 'recreating' && fr.step === 'close') {
        await withLock(async () => { if (await stepIs(fr)) await prepareClose(fr.lost || []); });
        await sendCloses();
        await advance(fr, 'reset');
      } else if (fr.step === 'reset' && (fr.mode === 'recreating' || fr.mode === 'rejoining')) {
        await withLock(async () => {
          if (!(await stepIs(fr))) return;
          // 入り直しで抜けるグループは、作り直しの知らせを受けていなければ閉じた一覧に入れない
          await resetFamilyData({ keepClosed: fr.mode === 'rejoining' && !(await metaGet('familyClosed')) });
          await resetSelf();
          await advance(fr, fr.mode === 'recreating' ? 'group' : 'join');
        });
        await ensureSubscription({ ask: false }); // 新しい VAPID で購読し直す（鍵の外）
      } else if (fr.mode === 'recreating' && fr.step === 'group') {
        await withLock(async () => {
          if (!(await stepIs(fr))) return;
          await scrubFamily(); // 消した後に古い家族の物が書かれていても、新しい家族へ持ち込まない
          await ensureGroup({ inReset: true });
          await st.del('meta', 'famReset');
        });
        fire('change', { type: 'family' });
        notifySyncSoon();
      } else if (fr.mode === 'rejoining' && fr.step === 'join') {
        let p = null, bad = null;
        try { p = decodeInvite(fr.qr); inviterOf(p); if (p.exp < now()) bad = EXPIRED; } catch (e) { bad = e.message; }
        if (bad) { // 続けられない（期限切れ・送れない QR）: 段の印を消し、加わる途中の 'expired' にする（新しい QR で入り直せる）
          await withLock(async () => {
            await metaSet('join', { state: 'expired', at: now(), rejoin: true, nonce: '', g: p ? p.g : '', ...(fr.old ? { old: fr.old } : {}), ...(fr.left ? { left: fr.left } : {}), ...(fr.kickedAt ? { kickedAt: fr.kickedAt } : {}) });
            await st.del('meta', 'famReset');
          });
          notifySyncSoon();
          throw new Error(bad);
        }
        out = await withLock(async () => {
          if (!(await stepIs(fr))) return out;
          const r = await beginJoin(p, { rejoin: true, send: false, old: fr.old, left: fr.left, kickedAt: fr.kickedAt });
          await st.del('meta', 'famReset');
          return r;
        });
        await ensureSubscription({ ask: true });
        await sendJoin();
        fire('change', { type: 'family' });
      } else {
        await st.del('meta', 'famReset'); // 知らない段
      }
    }
    return out;
  }

  /** 新しい組を作る直前の掃除: 家族の情報（FAMILY_META）と、端末・送り直しの控え・分割の途中を、もう一度全部消す */
  async function scrubFamily() {
    for (const k of FAMILY_META) await st.del('meta', k);
    for (const s of FAMILY_STORES) for (const k of await storageKeys(s)) await st.del(s, k);
  }

  /** 古い身元のまま、古い家族へ送る close を作って閉じる控え（closeOut）に入れる（組の番号ごとに1つ・もうあれば何もしない）。lost には送らない */
  async function prepareClose(lost) {
    const g = await getGroup();
    if (!g || hasOwn((await metaGet('closeOut')) || {}, g.groupId)) return;
    const self = await ensureSelf();
    const envp = { v: P.VERSION, g: g.groupId, from: self.deviceId, seq: 0, hlc: await nextHlc(), kind: 'close', body: { lost, at: now() }, vec: {} };
    const text = JSON.stringify(envp);
    const sig = await I.signText(self.signKey, text);
    const targets = {};
    for (const d of devicesActive(await st.getAll('devices'))) {
      if (d.id === self.deviceId || lost.includes(d.id) || !d.sub || !d.vapid) continue;
      targets[d.id] = { sub: d.sub, vapid: d.vapid, last: 0, gone: false };
    }
    await metaUpd('closeOut', (m) => {
      m = m || {};
      if (hasOwn(m, g.groupId)) return undefined;
      m[g.groupId] = { group: { groupId: g.groupId, groupKey: g.groupKey }, text, sig, at: now(), targets };
      return m;
    });
  }

  /** 閉じる控えから close を送る（頁だけ）。相手ごとに 1 日 1 回まで（届かなかった相手へは開くたびに試す）・410 の相手へはもう送らない・28 日で控えを消す */
  async function sendCloses() {
    if (!transport) return;
    const all = await metaGet('closeOut');
    if (!all) return;
    for (const [gid, c] of Object.entries(all)) {
      if (now() - c.at > OUTBOX_MAX_AGE) {
        await metaUpd('closeOut', (m) => { if (!m || !hasOwn(m, gid)) return undefined; delete m[gid]; return Object.keys(m).length ? m : null; });
        continue;
      }
      let wire = null;
      for (const [id, tg] of Object.entries(c.targets || {})) {
        if (tg.gone || (tg.last && now() - tg.last < DAY_MS)) continue;
        wire = wire || (await P.sealPresigned(c.group, c.text, c.sig));
        const r = await pushWires({ id, sub: tg.sub, vapid: tg.vapid }, [wire], { track: false });
        if (r !== 'ok' && r !== 'gone') continue;
        await metaUpd('closeOut', (m) => {
          if (!m || !hasOwn(m, gid) || !m[gid].targets[id]) return undefined;
          if (r === 'ok') m[gid].targets[id].last = now(); else m[gid].targets[id].gone = true;
          return m;
        });
      }
    }
  }

  /** 取り残された見込み: 家族のほかの端末の半分以上（1台以上）に、STRANDED_AFTER を超えて届かない（今の宛先に 410・404 の印が付いたまま） */
  async function strandedNow() {
    if (!(await getGroup()) || (await metaGet('familyClosed'))) return false;
    const self = await ensureSelf();
    const peers = await getPeers();
    const last = await metaGet('lastReceivedAt');
    const others = devicesActive(await st.getAll('devices')).filter((d) => d.id !== self.deviceId
      // 応答の無い端末（ほかからは届いているのに 90 日何も来ない）は数えない＝使わなくなった端末で出し続けない
      && !silentDays(peers[d.id], last)
      // 受け入れた後、一度も何も届いていない端末（［はい］を押していない・やめた）は数えない
      && !(d.invitedBy === self.deviceId && !(peers[d.id] && peers[d.id].lastSeen)));
    if (!others.length) return false;
    let gone = 0;
    for (const d of others) {
      const u = peers[d.id] && peers[d.id].unreachable;
      if (u && d.sub && u.endpoint === d.sub.endpoint && now() - u.at >= STRANDED_AFTER) gone++;
    }
    return gone >= 1 && gone * 2 >= others.length;
  }

  // ---- 入り直した後の持ち越し ----
  // welcome を受けた時に、本当の変更の番号（seq）を振った「持ち越し」の控え（outbox の carry）を積む。中身は送る時に作る全部の写し（snap）1通で、
  // 自分で書いた記録（lw・自分だけの予定は除く）を元の HLC のまま入れる（1件ずつの ev で通知を鳴らさない）。送り直しは今の仕組み（resendTo）に乗り、
  // 済みは相手の受け取り済み（peers[相手].vec[自分]）がその番号に届いた時（push サービスの 201 には頼らない）。
  async function carryEnvelope(entry) {
    const g = await getGroup();
    if (!g) return null;
    const self = await ensureSelf();
    const events = (await st.getAll('events')).filter((e) => e.lw && !e.private).map((e) => wireOf('events', e));
    const members = (await st.getAll('members')).filter((m) => m.lw).map((m) => wireOf('members', m));
    return { v: P.VERSION, g: g.groupId, from: self.deviceId, seq: entry.seq, hlc: await nextHlc(), kind: 'snap', body: { members, events, devices: [], vec: {} }, vec: await vecMap() };
  }
  /** 持ち越しが家族のほかの端末全部の受け取り済みに届いたら（または 28 日たったら）印を消す。戻り値: まだ済んでいないか */
  async function settleCarry() {
    const lp = await metaGet('lwPending');
    if (!lp) return false;
    if (!Number.isInteger(lp.seq) || now() - lp.at > OUTBOX_MAX_AGE) { await st.del('meta', 'lwPending'); return false; }
    const self = await ensureSelf();
    const peers = await getPeers();
    const others = devicesActive(await st.getAll('devices')).filter((d) => d.id !== self.deviceId);
    const acked = (d) => ((peers[d.id] && peers[d.id].vec && peers[d.id].vec[self.deviceId]) || 0) >= lp.seq;
    if (others.length && others.every(acked)) { await st.del('meta', 'lwPending'); return false; }
    return true;
  }
  /** 持ち越しをまだ受け取っていない相手へ送り直す（頁だけ）。explicit＝送ったばかりでも送る（welcome を受けた直後） */
  async function sendCarry({ explicit = false, force = false } = {}) {
    if (!transport) return;
    const j = await metaGet('join');
    if ((j && j.state !== 'welcomed') || !(await getGroup())) return;
    if (!(await settleCarry())) return;
    const lp = await metaGet('lwPending');
    const self = await ensureSelf();
    const peers = await getPeers();
    for (const d of await sendTargets()) {
      if (((peers[d.id] && peers[d.id].vec && peers[d.id].vec[self.deviceId]) || 0) >= lp.seq) continue;
      await resendTo(d, { explicit, force });
    }
  }

  async function storageKeys(s) {
    // storage の API は値だけを返すので、鍵は値から引く（events・members・devices は id・outbox は seq・parts は k）
    const all = await st.getAll(s);
    return all.map((v) => (s === 'outbox' ? v.seq : s === 'parts' ? v.k : v.id));
  }

  /**
   * 加わる側: 「相手の画面に一致と出た」と確かめて加わる。置いてある welcome をここで初めて当て、自分の名前と予定を配る。
   * 途中で落ちても、押した印（approved）があれば、開いた時に続きから（resumeJoin）。
   */
  async function approveJoin() {
    const from = await withLock(applyHeld);
    await afterJoined(from);
    return true;
  }
  /** 置いてある welcome を当てる（鍵の中で）。戻り値は招いた端末の id */
  async function applyHeld() {
    const j = await metaGet('join');
    const h = await metaGet('welcomeHeld');
    if (!j || j.state !== 'held' || !h || h.nonce !== j.nonce || (j.self && j.self !== (await ensureSelf()).deviceId)) throw new Error(NO_HELD);
    if (!j.approved && joinOver(j)) { await expireJoin(); throw new Error(EXPIRED); }
    await metaUpd('join', (x) => ({ ...x, approved: true }));
    // 自分の名前と色の今の物を控える（入り直しで、welcome に自分が居ない時に配り直す元）
    const mine = await st.get('members', await getMeId());
    // 加わる途中に置いた仮の記録は使わない（待っている間に直した名前は profile の方にある）
    if (mine && !mine.deleted && H.compare(mine.hlc, H.format(2, 0, '')) >= 0) await metaSet('profile', { memberId: mine.id, name: mine.name, color: mine.color, birthday: mine.birthday || null });
    await metaSet('setupDone', true);
    await hlcBump(h.envp.hlc);
    await touchPeer(h.envp);
    if (!(await applyWelcome(h.envp, j))) throw new Error(NO_HELD);
    await st.del('meta', 'welcomeHeld');
    return h.envp.from;
  }
  /** 加わった後（鍵の外）: 自分の名前と端末の記録を配り、招いた端末と確かめ合う */
  async function afterJoined(from) {
    await announceSelf();
    await afterPush({ ok: true, from, kind: 'welcome', changed: true });
  }
  /** 加わった端末が、自分のメンバーの記録（グループにまだ無ければ）と端末の記録を配る。join では渡していない */
  async function announceSelf() {
    const j = await metaGet('join');
    if (!j || !j.announce) return;
    const prof = await metaGet('profile');
    // 配るかどうかは welcome を当てた時に決めてある（ここで見ると、書いた後・控えを積む前に落ちた時に配り忘れる）
    if (prof && j.announce === 'mem') {
      await commit('mem', 'members', { id: prof.memberId, name: prof.name, color: hexColor(prof.color, '#2f6db5'), birthday: prof.birthday || null, deleted: false });
    }
    await publishSelfDevice();
    await metaUpd('join', (x) => { if (!x || !x.announce) return undefined; const { announce, ...rest } = x; return rest; });
  }
  /** 頁を開いた時: ［はい］を押した後の途中で落ちていれば続きから */
  async function resumeJoin() {
    const j = await metaGet('join');
    if (!j) return;
    if (j.state !== 'held' && (await metaGet('welcomeHeld'))) await st.del('meta', 'welcomeHeld'); // 済んだ・やめた後に残った封筒（組の鍵が入っている）
    if (j.state === 'held' && j.approved) await approveJoin();
    else if (j.announce) await afterJoined(j.inviterId);
  }

  /** 加わる側: 「一致と出ていない」。置いてある welcome と一時の鍵を捨てて、加わるのをやめる（次に QR を読む時は身元を作り直す） */
  async function cancelJoin() {
    const r = await withLock(async () => {
      const x = await metaUpd('join', (j) => {
        if (!j || j.approved || !['pending', 'sent', 'held'].includes(j.state)) return undefined;
        const { myEk, code, ...rest } = j;
        return { ...rest, state: 'rejected', why: 'cancel', rejectedAt: now() };
      });
      if (x.changed) await dropWelcome();
      return x;
    });
    if (!r.changed) throw new Error(NO_HELD);
    // 宛先を渡した相手が偽物かもしれない: 今の購読はすぐ解約する
    if (env.unsubscribe) { try { await env.unsubscribe(); await metaUpd('self', (x) => ({ ...x, sub: null })); } catch (e) { lastError = e; } }
    notifySyncSoon();
    fire('change', { type: 'join' });
    return true;
  }

  /** 加わる途中の期限が切れた（切れた後は welcome も断りも受けない） */
  // ［はい］を待つ間（held）は 24 時間ちょうどまで＝招く側が待つのをやめて宛先を作り直す（受け入れから 24 時間）より必ず先に切れる
  // 数字が出ないまま、招く側が r を渡せる期限（招待の期限＋猶予）を過ぎたら、もう進まない
  const joinOver = (j) => j.state === 'expired' || (!j.code && now() > j.exp + ACCEPT_GRACE) || now() > j.at + JOIN_RETRY_MAX + (j.state === 'held' ? 0 : WELCOME_LATE);
  /** 置いてある welcome と、分割の途中（どちらも組の鍵が入りうる）を捨てる。グループに入る前だけ呼ぶ */
  async function dropWelcome() {
    await st.del('meta', 'welcomeHeld');
    if (!(await getGroup())) for (const k of await storageKeys('parts')) await st.del('parts', k);
  }
  /** 期限切れにして、一時の秘密の鍵を消す */
  async function expireJoin() {
    await metaUpd('join', (x) => {
      if (!x || x.approved || x.state === 'welcomed' || x.state === 'rejected' || (x.state === 'expired' && !x.myEk)) return undefined;
      const { myEk, code, ...rest } = x; // 前の身元（old）は残す（読み直して加わる時に添える）
      return { ...rest, state: 'expired' };
    });
    const j = await metaGet('join');
    if (j && j.state === 'expired') await dropWelcome();
    notifySyncSoon();
  }

  /**
   * 加わる側から招いた側へ join を送る。送り済み（sent）でも、welcome が来るまで頁を開くたびに送り直す
   * （retry の時・前の送りから1分以上あけて・加わり始めてから 24 時間まで）。
   */
  async function sendJoin({ retry = false } = {}) {
    const j = await metaGet('join');
    if (!j || j.state === 'welcomed' || j.state === 'expired' || j.state === 'rejected' || !transport) return;
    if (j.approved) return;
    if (joinOver(j) || !j.c) { await expireJoin(); return; } // c が無い＝前の版で始めた参加
    if (j.state === 'held') return; // もう welcome を受け取った（［はい］を待っている）
    if (now() > j.at + JOIN_RETRY_MAX) return; // 送り直しはここまで（遅れて届く welcome は、もう少し待つ）
    if (j.state === 'sent' && !(retry && now() - (j.sentAt || 0) > JOIN_RETRY_GAP)) return;
    const self = await ensureSelf();
    if (!self.sub || (j.self && j.self !== self.deviceId)) return; // 読み直しの途中で閉じた: 前の申し込みは今の身元では送らない
    const inviter = await st.get('devices', j.inviterId);
    if (!inviter || !inviter.sub || !inviter.vapid) return;
    const dev = await st.get('devices', self.deviceId);
    if (!dev) return;
    const replaces = [];
    for (const o of j.old || []) replaces.push({ id: o.id, sig: await I.signText(o.signKey, replaceText(o.id, self.deviceId, j.nonce)) });
    const body = {
      nonce: j.nonce,
      // 相手を確かめる前なので、名前・誕生日は入れない（加わった後に announceSelf で配る）
      device: { id: self.deviceId, memberId: dev.memberId, kind: self.kind, sub: self.sub, vapid: self.vapid, signPub: self.signKey.pub },
      ...(replaces.length ? { replaces } : {}),
    };
    const e = { v: P.VERSION, g: j.g, from: self.deviceId, seq: 0, hlc: await nextHlc(), kind: 'join', body, vec: {} };
    const key = await I.deriveKey(j.myEk.priv, j.myEk.pub, j.inviterEk, j.nonce, KEY_JOIN);
    const r = await deliver(inviter, e, { ttl: 900, channel: { group: { groupId: j.g, groupKey: key }, tag: { t: 'join', n: j.nonce, ek: j.myEk.pub } } });
    // 返事は、送った申し込み（一時の鍵が同じ物）にだけ当てる。送っている間に読み直していたら、新しい申し込みは変えない。
    // もう断り・welcome が届いていたら（その場で返事が来る時）、その状態を上書きしない
    const sameJoin = (x) => !!x && !!x.myEk && x.myEk.pub === j.myEk.pub && (x.state === 'pending' || x.state === 'sent');
    if (r === 'ok') await metaUpd('join', (x) => (sameJoin(x) ? { ...x, state: 'sent', sentAt: now() } : undefined));
    // 一度も届けられないまま招く側の宛先が無い＝この招待は使えない。待たせず、作り直された扱いにする。
    // 届いた後（sent）は、招く側の宛先が替わっても受け入れの返事は来るので、そのまま待つ
    if (r === 'gone') {
      const res = await metaUpd('join', (x) => {
        if (!sameJoin(x) || x.state !== 'pending') return undefined;
        const { myEk, ...rest } = x;
        return { ...rest, state: 'rejected', why: 'replaced', rejectedAt: now() };
      });
      if (res.changed) { notifySyncSoon(); fire('change', { type: 'join' }); }
    }
  }

  /** 招く側: join の包みを開いて「参加の申し込み」に控える（sw.js からも。受け入れるまで何も渡さない） */
  async function receiveJoin(wrapper) {
    const nonce = wrapper.n;
    if (typeof nonce !== 'string' || typeof wrapper.ek !== 'string') return ign('format');
    const all = (await metaGet('invites')) || {};
    if (!hasOwn(all, nonce)) return ign('noinvite');
    const inv = all[nonce];
    if (!inv.r) return ign('oldinvite'); // 前の版の招待は使わない
    let opened;
    try {
      const key = await I.deriveKey(inv.ek.priv, inv.ek.pub, wrapper.ek, nonce, KEY_JOIN);
      opened = await P.openSigned({ groupId: inv.g, groupKey: key }, wrapper);
    } catch (_) { return ign('decrypt'); }
    const envp = opened.envp;
    if (!envp || envp.kind !== 'join' || envp.g !== inv.g || !envp.body || envp.body.nonce !== nonce) return ign('format');
    const raw = envp.body.device && typeof envp.body.device === 'object' ? envp.body.device : {};
    // 名前は相手の名乗りを使わず、種類から付ける（加わった後に本人が配る）
    const dev = sanitizeDevice({ ...raw, name: raw.kind === 'pc' ? 'パソコン' : 'スマホ', hlc: H.format(1, 0, 'j'), removed: false });
    if (!dev || dev.id !== envp.from || !dev.sub || !dev.vapid || !dev.signPub) return ign('device');
    if (!(await I.verifyText(dev.signPub, opened.text, opened.sig))) return ign('signature'); // 送り手が自分の署名の鍵を持っている
    const clash = await idClash(dev);
    const replaces = (Array.isArray(envp.body.replaces) ? envp.body.replaces : []).slice(0, MAX_REPLACES)
      .filter((x) => x && typeof x.id === 'string' && DEVICE_ID.test(x.id) && x.id !== dev.id && typeof x.sig === 'string' && x.sig.length <= 200)
      .map((x) => ({ id: x.id, sig: x.sig }));
    // 同じ端末の、残っている前の申し込み（同じ鍵か、前の鍵の署名が通る物）
    const stale = new Set();
    for (const [n2, o] of Object.entries(all)) {
      if (n2 === nonce) continue;
      for (const [id, x] of Object.entries(o.joins)) {
        if (x.state !== 'pending' || !x.device) continue;
        const rp = replaces.find((r) => r.id === id);
        if ((id === dev.id && x.device.signPub === dev.signPub) || (rp && (await I.verifyText(x.device.signPub, replaceText(id, dev.id, nonce), rp.sig)))) stale.add(x.id);
      }
    }
    const code = await I.sasCode({ qr: inv.qr, joinPub: wrapper.ek, devId: dev.id, signPub: dev.signPub, r: inv.r });
    let action = 'closed';
    const toReject = []; // 断りを伝える端末
    const record = (state) => ({ id: 'j-' + rndHex(6), state, at: now(), ek: wrapper.ek, device: dev, ...(replaces.length ? { replaces } : {}) });
    await metaUpd('invites', (m) => {
      if (!hasOwn(m, nonce)) return undefined;
      const iv = m[nonce];
      if (hasOwn(iv.joins, dev.id)) { // 同じ端末からの join が再び来た
        const cur = iv.joins[dev.id];
        // 署名の公開鍵と一時の鍵が最初の申し込みと同じ物だけ（違う鍵で同じ端末を名乗る物は捨てる）
        if (cur.ek !== wrapper.ek || !cur.device || cur.device.signPub !== dev.signPub) { action = 'mismatch'; return undefined; }
        if (clash === 'other') { action = 'id'; return undefined; }
        if (clash === 'removed' && cur.state !== 'rejected') { // 受け入れた後に外した端末: welcome は送り直さず、断りを返す
          if (now() > iv.exp + ACCEPT_GRACE) { action = 'id'; return undefined; }
          cur.state = 'rejected'; cur.why = 'removed'; cur.at = now();
          toReject.push(dev.id);
          action = 'rereject';
          return m;
        }
        // 送り直しの間に相手の宛先が替わっていたら、新しい方へ返す（同じ鍵の同じ端末からの物だけがここに来る）
        const moved = cur.device.sub.endpoint !== dev.sub.endpoint;
        if (moved) cur.device = { ...cur.device, sub: dev.sub, vapid: dev.vapid };
        if (cur.state === 'accepted' && now() < (cur.acceptedAt || 0) + DAY_MS) action = 'rewelcome';
        // 断りの送り直しは、断ってから 24 時間まで・回数の上限まで
        else if (cur.state === 'rejected' && now() < (cur.at || 0) + DAY_MS && (cur.rejectSent || 0) < MAX_REJECT_SENDS) { action = 'rereject'; toReject.push(dev.id); }
        else if (cur.state === 'pending') { // r（数字の元）が落ちたらしい: 同じ申し込みへもう一度送る
          const rv = cur.reveal || {};
          if (iv.closed || rv.want || (rv.sent || 0) >= MAX_REVEAL_SENDS || now() - (rv.at || 0) < REVEAL_GAP) { action = rv.want ? 'reveal' : 'known'; return moved ? m : undefined; }
          cur.reveal = { ...rv, want: true };
          action = 'reveal';
          return m;
        } else action = 'known';
        return moved ? m : undefined;
      }
      if (clash === 'other') { action = 'id'; return undefined; }
      if (now() > iv.exp) { action = 'closed'; return undefined; }
      // 受け入れ待ちが1件ある間の2件目からは、控えも返事もしない（招待も無効にしない＝後から来た人が邪魔できない）。
      // 先に来たのが邪魔した人なら数字が合わないので、招く側が QR を作り直す
      if (!iv.closed && iv.first) { action = 'other'; return undefined; }
      if (Object.keys(iv.joins).length >= MAX_JOIN_RECORDS) { action = 'full'; return undefined; }
      if (clash === 'removed' || iv.closed || iv.superseded) {
        // 外した端末・閉じた招待（断った・使い終わった）・作り直した前の招待への申し込み: 黙って待たせず断る（r は渡さない）
        // （why は相手の画面の文を分ける訳。その QR がもう使えない＝'replaced'）
        iv.joins[dev.id] = { ...record('rejected'), why: clash === 'removed' ? 'removed' : 'replaced' };
        toReject.push(dev.id);
        action = 'late';
        return m;
      }
      // ★この招待で r を渡す、ただ1組。ここでだけ書き、断った後も消さない
      iv.first = { id: dev.id, ek: wrapper.ek, signPub: dev.signPub };
      iv.joins[dev.id] = { ...record('pending'), code, reveal: { want: true } };
      // 同じ端末が新しい招待へ申し込み直した: 前の招待に残る申し込みは捨てる（前の一時の鍵で返した welcome は開けない）
      for (const o of Object.values(m)) {
        const hit = Object.values(o.joins).filter((x) => stale.has(x.id) && x.state === 'pending');
        if (!hit.length) continue;
        for (const x of hit) x.state = 'dropped';
        if (o.superseded && !Object.values(o.joins).some((x) => x.state === 'pending')) { o.closed = true; o.closedAt = now(); }
      }
      action = 'new';
      return m;
    });
    if (toReject.length) await queueRejects(toReject, nonce);
    // id が重なって断った事を、招く側の画面へ知らせる印（招待を作り直すと消える）
    const refused = clash && action !== 'mismatch' ? (clash === 'removed' ? 'removed' : 'clash') : '';
    if (refused) { await metaSet('joinRefused', { at: now(), why: refused }); notifySyncSoon(); }
    if (action === 'new') return { ok: true, from: dev.id, kind: 'join', changed: false, joinPending: true, reveal: true, joinName: dev.name };
    if (action === 'reveal') return { ok: true, from: dev.id, kind: 'join', changed: false, reveal: true };
    if (action === 'other') { // 画面に「ほかの端末からも申し込みがありました」を出す印（招待を作り直すと消える）
      if (!(await metaGet('joinOthers'))) { await metaSet('joinOthers', now()); notifySyncSoon(); }
      return { ok: true, from: dev.id, kind: 'join', changed: false, others: true };
    }
    if (action === 'rereject' || action === 'late') return { ok: true, from: dev.id, kind: 'join', changed: false, rejectPending: true, ...(refused ? { refused } : {}) };
    if (action === 'rewelcome') {
      // welcome が落ちたらしい: 送り直す（sw.js は記録だけ。送るのは頁）
      await metaUpd('welcomePending', (l) => ({ ...(l || {}), [dev.id]: nonce }));
      return { ok: true, from: dev.id, kind: 'join', changed: false, rewelcome: true };
    }
    return ign('join-' + action);
  }

  /** 招く側: 受け入れ待ちの申し込みへ、確認の数字の元 r を渡す（sw.js は記録だけ。送るのは頁）。渡す相手は iv.first の1組だけ */
  async function sendReveals() {
    if (!transport) return;
    for (const [nonce, iv] of Object.entries((await metaGet('invites')) || {})) {
      const f = iv.first;
      const j = f && hasOwn(iv.joins, f.id) ? iv.joins[f.id] : null;
      if (!iv.r || iv.closed || !j || j.state !== 'pending' || !j.reveal || !j.reveal.want || now() > iv.exp + ACCEPT_GRACE) continue;
      if (j.ek !== f.ek || j.device.signPub !== f.signPub) continue;
      const self = await ensureSelf();
      const e = { v: P.VERSION, g: iv.g, from: self.deviceId, seq: 0, hlc: await nextHlc(), kind: 'reveal', body: { nonce, r: iv.r }, vec: {} };
      const key = await I.deriveKey(iv.ek.priv, iv.ek.pub, f.ek, nonce, KEY_JOIN);
      const r = await deliver(j.device, e, { ttl: 1200, channel: { group: { groupId: iv.g, groupKey: key }, tag: { t: 'reveal', n: nonce } } });
      if (r !== 'ok' && r !== 'gone') continue; // 送れなかった: 印を残し、次の機会に
      await metaUpd('invites', (m) => {
        const x = m && hasOwn(m, nonce) && hasOwn(m[nonce].joins, f.id) ? m[nonce].joins[f.id] : null;
        if (!x) return undefined;
        x.reveal = { want: false, sent: ((x.reveal && x.reveal.sent) || 0) + 1, at: now() };
        return m;
      });
    }
  }

  /** 加わる側: 招いた側から r を受け取り、招待の c と合うのを確かめて、確認の数字を出す（sw.js からも） */
  async function receiveReveal(wrapper) {
    const j = await metaGet('join');
    if (!j || !j.c || !['pending', 'sent'].includes(j.state) || wrapper.n !== j.nonce) return ign('nojoin');
    const self = await ensureSelf();
    if (j.self && j.self !== self.deviceId) return ign('nojoin');
    if (joinOver(j)) { await expireJoin(); return ign('expired'); }
    let opened;
    try {
      const key = await I.deriveKey(j.myEk.priv, j.myEk.pub, j.inviterEk, j.nonce, KEY_JOIN);
      opened = await P.openSigned({ groupId: j.g, groupKey: key }, wrapper);
    } catch (_) { return ign('decrypt'); }
    const envp = opened.envp;
    const bad = P.checkEnvelope(envp, j.g);
    if (bad) return ign(bad);
    if (envp.kind !== 'reveal' || envp.from !== j.inviterId || !envp.body || envp.body.nonce !== j.nonce || typeof envp.body.r !== 'string') return ign('format');
    if (!(await I.verifyText(j.inviterSign, opened.text, opened.sig))) return ign('signature');
    const same = (x) => !!x && !!x.myEk && x.myEk.pub === j.myEk.pub && ['pending', 'sent'].includes(x.state);
    if ((await I.commitOf(envp.body.r)) !== j.c) { // 招待の約束と違う: 相手は正しい招く側ではない。ここで止める
      const r = await metaUpd('join', (x) => {
        if (!same(x)) return undefined;
        const { myEk, code, ...rest } = x;
        return { ...rest, state: 'rejected', why: 'commit', rejectedAt: now() };
      });
      notifySyncSoon();
      return { ok: true, from: envp.from, kind: 'reject', changed: r.changed };
    }
    const code = await I.sasCode({ qr: j.qr, joinPub: j.myEk.pub, devId: self.deviceId, signPub: self.signKey.pub, r: envp.body.r });
    const r = await metaUpd('join', (x) => (same(x) && !x.code ? { ...x, code, state: 'sent', sentAt: x.sentAt || now() } : undefined));
    notifySyncSoon();
    return { ok: true, from: envp.from, kind: 'reveal', changed: r.changed };
  }

  /** 断りを伝える端末を控える（sw.js は記録だけ。送るのは頁＝sendRejects） */
  async function queueRejects(devIds, nonce) {
    await metaUpd('rejectPending', (l) => {
      l = l || {};
      for (const id of devIds) l[id] = { nonce, at: now() };
      return l;
    });
  }

  /** 加わる側: 招いた側からの「断られた」を受け取る（join と同じ一時の鍵で包まれている・招いた側の署名つき・sw.js からも） */
  async function receiveReject(wrapper) {
    const j = await metaGet('join');
    if (!j || !j.myEk || j.approved || j.state === 'welcomed' || wrapper.n !== j.nonce) return ign('nojoin');
    if (joinOver(j)) { await expireJoin(); return ign('expired'); }
    let opened;
    try {
      const key = await I.deriveKey(j.myEk.priv, j.myEk.pub, j.inviterEk, j.nonce, KEY_JOIN);
      opened = await P.openSigned({ groupId: j.g, groupKey: key }, wrapper);
    } catch (_) { return ign('decrypt'); }
    const envp = opened.envp;
    const bad = P.checkEnvelope(envp, j.g);
    if (bad) return ign(bad);
    if (envp.kind !== 'reject' || envp.from !== j.inviterId || !envp.body || envp.body.nonce !== j.nonce) return ign('format');
    if (!(await I.verifyText(j.inviterSign, opened.text, opened.sig))) return ign('signature');
    const why = ['removed', 'replaced', 'code', 'expired'].includes(envp.body.why) ? envp.body.why : '';
    const r = await metaUpd('join', (x) => {
      if (!x || x.nonce !== j.nonce || !x.myEk || x.myEk.pub !== j.myEk.pub || x.approved || x.state === 'welcomed' || x.state === 'rejected') return undefined;
      const { myEk, code, ...rest } = x;
      if (why === 'expired') return { ...rest, state: 'expired' }; // 期限切れの画面にする（前の版の相手は why を知らず「断られた」になる）
      return { ...rest, state: 'rejected', rejectedAt: now(), ...(why ? { why } : {}) };
    });
    if (r.changed) await dropWelcome();
    notifySyncSoon();
    return { ok: true, from: envp.from, kind: 'reject', changed: r.changed, ...(why ? { why } : {}) };
  }

  /** 招く側: 断った・無効にした申し込みの端末へ、'reject' を1通送る（落ちたら、相手が join を送り直した時にもう一度）。頁だけ */
  async function sendRejects() {
    if (!transport) return;
    const l = (await metaGet('rejectPending')) || {};
    for (const [id, p] of Object.entries(l)) {
      const done = () => metaUpd('rejectPending', (m) => {
        if (!m || !hasOwn(m, id)) return undefined;
        delete m[id];
        return Object.keys(m).length ? m : null;
      });
      const all = (await metaGet('invites')) || {};
      const inv = hasOwn(all, p.nonce) ? all[p.nonce] : null;
      const j = inv && hasOwn(inv.joins, id) ? inv.joins[id] : null;
      if (!j || j.state !== 'rejected' || !j.device || now() - p.at > JOIN_RETRY_MAX) { await done(); continue; }
      const self = await ensureSelf();
      const e = { v: P.VERSION, g: inv.g, from: self.deviceId, seq: 0, hlc: await nextHlc(), kind: 'reject', body: { nonce: p.nonce, ...(j.why ? { why: j.why } : {}) }, vec: {} };
      const key = await I.deriveKey(inv.ek.priv, inv.ek.pub, j.ek, p.nonce, KEY_JOIN);
      const r = await deliver(j.device, e, { ttl: 24 * 3600, channel: { group: { groupId: inv.g, groupKey: key }, tag: { t: 'reject', n: p.nonce } } });
      if (r === 'offline' || r === 'skip') continue;
      let sent = 0;
      await metaUpd('invites', (m) => {
        if (!m || !hasOwn(m, p.nonce) || !hasOwn(m[p.nonce].joins, id)) return undefined;
        sent = m[p.nonce].joins[id].rejectSent = (m[p.nonce].joins[id].rejectSent || 0) + 1;
        return m;
      });
      if (r === 'ok' || r === 'gone' || sent >= MAX_REJECT_SENDS) await done();
    }
  }

  /** 加わる側: welcome の包みを開いて、組の鍵と全部の写しを置く（sw.js からも）。［はい］（approveJoin）まで、中身は1つも当てない */
  async function receiveWelcome(wrapper) {
    const j = await metaGet('join');
    if (!j || !['pending', 'sent'].includes(j.state) || wrapper.n !== j.nonce) return ign('nojoin');
    if (!j.c || !j.code) return ign('nocode'); // 確認の数字がまだ出ていない参加では受けない
    if (j.self && j.self !== (await ensureSelf()).deviceId) return ign('nojoin'); // 前の身元あての welcome
    if (joinOver(j)) { await expireJoin(); return ign('expired'); }
    let opened;
    try {
      const key = await I.deriveKey(j.myEk.priv, j.myEk.pub, j.inviterEk, j.nonce, KEY_WELCOME);
      opened = await P.openSigned({ groupId: j.g, groupKey: key }, wrapper);
    } catch (_) { return ign('decrypt'); }
    const envp = opened.envp;
    const bad = P.checkEnvelope(envp, j.g);
    if (bad) return ign(bad);
    if (envp.from !== j.inviterId) return ign('unknown');
    if (!(await I.verifyText(j.inviterSign, opened.text, opened.sig))) return ign('signature');
    return processWelcomeEnvelope(envp, j);
  }

  async function processWelcomeEnvelope(envp, j) {
    if (!H.isValid(envp.hlc)) return ign('hlc');
    if (envp.kind === 'part') {
      const inner = await P.addPart(st, envp, now());
      if (!inner) return { ok: true, from: envp.from, kind: 'part', changed: false };
      const bad = inner.kind === 'part' ? '分割の中に分割' : P.checkEnvelope(inner, j.g);
      if (bad) return ign(bad);
      return processWelcomeEnvelope(inner, j);
    }
    if (envp.kind !== 'welcome') return ign('channel');
    const grp = envp.body && envp.body.group;
    if (!grp || grp.groupId !== j.g || typeof grp.groupKey !== 'string') return ign('format');
    await metaSet('welcomeHeld', { nonce: j.nonce, at: now(), envp });
    const r = await metaUpd('join', (x) => (x && x.nonce === j.nonce && x.myEk && x.myEk.pub === j.myEk.pub && ['pending', 'sent'].includes(x.state) ? { ...x, state: 'held', heldAt: now() } : undefined));
    notifySyncSoon();
    return { ok: true, from: envp.from, kind: 'welcome', changed: false, held: r.changed };
  }

  async function applyWelcome(envp, j) {
    const b = envp.body || {};
    const grp = b.group;
    if (!grp || grp.groupId !== j.g || typeof grp.groupKey !== 'string') return false;
    await scrubBeforeWelcome(j); // 最初の参加でも: 前に読んだ別の招待の相手の記録を、送り先に残さない
    if (j.rejoin) await adoptWelcomeForRejoin(b, j);
    if (j.left && j.left !== grp.groupId) await closeGroup(j.left); // 別のグループに入った: 抜けた方は閉じる
    await metaSet('group', { groupId: grp.groupId, groupKey: grp.groupKey });
    await applySnapshot(b, envp.from);
    // 招いた端末が書いた自分の invitedBy・invitedAt を、自分の記録へ写す（自分の記録は自分が正なので、写さないと自分の最初の更新で消える）
    const self = await ensureSelf();
    const mine = (Array.isArray(b.devices) ? b.devices : []).find((d) => d && d.id === self.deviceId);
    if (mine && typeof mine.invitedBy === 'string') {
      await st.update('devices', self.deviceId, (cur) => (cur ? { ...cur, invitedBy: mine.invitedBy, invitedAt: typeof mine.invitedAt === 'string' ? mine.invitedAt : null } : undefined));
    }
    // 入り直し: 持ち越し（自分で書いた記録を送る）の控えと印は、welcome を受けた印より先に書く（間で落ちても、開いた時に送る）。
    // welcome を受け直した時は積み直さない
    if (j.rejoin && !(await metaGet('lwPending'))) {
      const seq = await nextSeq();
      await st.put('outbox', seq, { seq, key: 'carry', kind: 'snap', store: 'carry', id: 'carry', carry: true, sup: [], at: now() });
      await metaSet('lwPending', { at: now(), seq });
    }
    // 自分のメンバーの記録がグループに無い（加わる途中に置いた、時刻が一番古い仮の記録のまま・無い・消えている）なら、この後で配る
    const me = await st.get('members', await getMeId());
    const announce = !me || me.deleted || H.compare(me.hlc, H.format(2, 0, '')) < 0 ? 'mem' : 'dev';
    await metaUpd('join', (x) => {
      if (!x || x.state === 'welcomed') return undefined;
      const { old, ...rest } = x; // 前の身元の鍵はもう要らない
      return { ...rest, state: 'welcomed', welcomedAt: now(), announce };
    });
    fire('change', { type: j.rejoin ? 'family' : 'join' });
    notifySyncSoon();
    return true;
  }

  /**
   * 入り直しの welcome を当てる前に: 自分で書いていない記録（lw の無い物）は welcome の版に置き換え、welcome に無ければ手元から消す
   * （消した印は作らない・予定と家族の両方・自分だけの予定は残す）。自分で書いた記録はこの後の LWW で、新しい方が残る（welcome の方が新しければ置き換わる）。
   * 取り残されていた間に受けた、外した端末の記録を新しい家族へ運ばないため。
   * 同じグループへ戻る時は、外された後にこの端末で書いた版も、家族に同じ物があれば家族の版にする（家族に無い物だけ持ち込む）。
   * いつ外されたかは、この端末の時計の時刻で数える（端末どうしの時計は比べない）: 外された知らせを受けた時（j.kickedAt）と、
   * welcome にある前の身元の「人が外してからの時間」（kickedAgo）の早い方。どちらも無ければ（今回の入り直しで前の身元を置き換えただけ・
   * 前の版が外した）数えない＝自分の直しを消さない。
   */
  async function adoptWelcomeForRejoin(b, j) {
    const mine = new Set((j.old || []).map((o) => o.id));
    const got = j.heldAt || now();
    const times = (Array.isArray(b.devices) ? b.devices : [])
      .filter((d) => d && d.removed && mine.has(d.id) && Number.isFinite(d.kickedAgo) && d.kickedAgo >= 0)
      .map((d) => got - d.kickedAgo);
    if (j.kickedAt) times.push(j.kickedAt);
    const removedAt = times.length ? Math.min(...times) : Infinity;
    const back = j.left === j.g; // 抜けたグループへ戻る
    for (const [store, list, clean] of [['events', b.events, sanitizeEvent], ['members', b.members, sanitizeMember]]) {
      const incoming = new Map();
      for (const raw of Array.isArray(list) ? list : []) { const r = clean(raw); if (r) incoming.set(r.id, r); }
      for (const cur of await st.getAll(store)) {
        if (cur.private) continue;
        let w = incoming.get(cur.id);
        if (w && store === 'events') w = keepAuthor(cur, { ...w });
        // 自分の記録の時刻は、受け取った時刻の分だけ自分の時計より先（最大 MAX_FUTURE_MS）へ進む。今より先の時刻の版は
        // いつ書いたか分からないので、後で書いた扱いにしない
        const written = H.parse(cur.hlc).p;
        const late = !!w && written > removedAt + H.MAX_FUTURE_MS && written <= now() + H.MAX_FUTURE_MS;
        if (cur.lw && !late) {
          // welcome と同じ版（新しい家族がもう持っている）なら、持ち越さない（送る量を減らす）。
          // 同じグループへ戻る時は持ち越す（招いた端末にあっても、ほかの端末には落ちているかもしれない）
          if (w && !back && H.compare(w.hlc, cur.hlc) === 0) await st.put(store, cur.id, w);
          // 同じグループへ戻る時、家族に無く、書いてから TOMB_KEEP を過ぎた予定は、家族が消して印も片付けた物かもしれない:
          // 配らず、この端末の「自分だけ」の予定にして残す（人が「自分だけ」を外せば、また家族へ出る）
          else if (!w && back && store === 'events' && !cur.deleted && now() - written > TOMB_KEEP) await st.put(store, cur.id, { ...cur, private: true });
          continue;
        }
        // 家族の版が先の時刻の時は、蔵へ直に書かず手元の版も残さない（この後の applySnapshot が保留する）
        if (w && !H.isFarFuture(w.hlc, now())) await st.put(store, cur.id, w); else await st.del(store, cur.id);
      }
    }
  }

  /**
   * welcome を当てる直前の掃除: 前に読んだ別の招待の相手や、古い家族の受け取りが家族を消した後に書いた物を残さない。
   * 自分と招いた端末のほかの端末の記録・familyClosed・回す close・保留・外された印・招待の控え・受け取り済みの表を消し、peers は招いた端末の分だけ残す
   * （分割の途中は消さない＝welcome 自体が分割で届くため）。
   */
  async function scrubBeforeWelcome(j) {
    const self = await ensureSelf();
    for (const d of await st.getAll('devices')) if (d.id !== self.deviceId && d.id !== j.inviterId) await st.del('devices', d.id);
    for (const k of ['familyClosed', 'closeRelay', 'held', 'removedSelf', 'invites', 'welcomePending', 'rejectPending', 'joinOthers', 'vec']) await st.del('meta', k);
    await metaUpd('peers', (all) => {
      if (!all) return undefined;
      const keep = hasOwn(all, j.inviterId) ? { [j.inviterId]: all[j.inviterId] } : {};
      return Object.keys(all).length === Object.keys(keep).length ? undefined : keep;
    });
  }

  // ---- 招く側の画面の口 ----
  /** 参加の申し込み（相手の画面の数字を入れるのを待っている物）。[{id, deviceName, left（数字を間違えてよい残りの回数）, at}]。正しい数字は出さない */
  async function pendingJoins() {
    const all = (await metaGet('invites')) || {};
    const t = now();
    const out = [];
    for (const iv of Object.values(all)) {
      if (!iv.r || iv.closed || t > iv.exp + ACCEPT_GRACE) continue;
      for (const j of Object.values(iv.joins || {})) {
        if (j.state !== 'pending') continue;
        out.push({ id: j.id, deviceName: j.device.name, left: MAX_CODE_TRIES - (j.tries || 0), at: iso(j.at) });
      }
    }
    return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }

  function findJoin(all, id) {
    for (const [nonce, iv] of Object.entries(all || {})) {
      for (const [devId, j] of Object.entries(iv.joins || {})) if (j.id === id) return { nonce, devId, iv, j };
    }
    return null;
  }
  const NO_JOIN = '参加の申し込みを受け入れられません（もう済んだか、期限が切れたか、断られています）';
  const ID_CLASH = 'この申し込みは受け入れられません（端末の ID がほかの端末と重なっています）。招待を作り直してください';

  /**
   * 申し込みを受け入れる。digits＝利用者が相手から聞いて打ち込んだ6桁（全角・空白まじりも可）。合えば、新しい端末の記録に署名して他の端末へ回し、welcome を送る。
   * → {ok: true}／{ok: false, left}（合わない。left＝残りの回数・0 なら招待は無効）。6桁に足りない物は回数に数えない（short: true）
   */
  async function acceptJoin(id, digits) {
    if (await metaGet('familyClosed')) throw new Error(CLOSED_NO_INVITE);
    const f = findJoin(await metaGet('invites'), String(id));
    if (!f) throw new Error(NO_JOIN);
    const clash = f.j.state === 'pending' ? await idClash(f.j.device) : null;
    if (clash) {
      if (clash === 'removed') await metaUpd('invites', (m) => { const hit = findJoin(m, String(id)); if (!hit) return undefined; hit.j.why = 'removed'; return m; });
      await rejectJoin(id);
      throw new Error(ID_CLASH);
    }
    const typed = String(digits ?? '').normalize('NFKC').replace(/\D/g, '');
    let claimed = null, wrong = null;
    await metaUpd('invites', (m) => {
      claimed = wrong = null;
      const hit = findJoin(m, String(id));
      if (!hit || hit.j.state !== 'pending' || !hit.j.code || !hit.iv.r || hit.iv.closed || now() > hit.iv.exp + ACCEPT_GRACE) return undefined;
      const left = MAX_CODE_TRIES - (hit.j.tries || 0);
      if (typed.length !== 6) { wrong = { ok: false, left, short: true }; return undefined; }
      if (typed !== hit.j.code.replace(/\D/g, '')) {
        hit.j.tries = (hit.j.tries || 0) + 1;
        wrong = { ok: false, left: left - 1 };
        if (left <= 1) { hit.j.state = 'rejected'; hit.j.why = 'code'; hit.j.at = now(); hit.iv.closed = true; hit.iv.closedAt = now(); }
        return m;
      }
      hit.j.state = 'accepted';
      hit.j.acceptedAt = now();
      for (const o of Object.values(hit.iv.joins)) if (o !== hit.j && o.state === 'pending') o.state = 'dropped'; // 受け入れたら、この招待はそこまで
      hit.iv.closed = true;
      hit.iv.closedAt = now();
      claimed = clone(hit.j);
      return m;
    });
    if (wrong) {
      if (wrong.left === 0) {
        await queueRejects([f.devId], f.nonce);
        fire('join', {});
        await sendRejects();
        await finalizeInvites();
      }
      return wrong;
    }
    if (!claimed) throw new Error(NO_JOIN);
    // 送り直しの印を先に書く（この後のどこで落ちても、開いた時に retryWelcomes が続きをする）
    await metaUpd('welcomePending', (l) => ({ ...(l || {}), [claimed.device.id]: f.nonce }));
    await finishAccept(claimed, f.nonce);
    fire('change', { type: 'device' });
    fire('join', {});
    await finalizeInvites();
    return { ok: true };
  }
  /** 受け入れた端末の記録を署名つきで回し、welcome を送る（acceptJoin の続き・途中で落ちた時は retryWelcomes から） */
  async function finishAccept(claimed, nonce) {
    const dev = claimed.device;
    const exclude = [dev.id];
    const { hlc, dev: _d, ...rest } = dev;
    const self = await ensureSelf();
    // 新しい端末の記録は、招いた端末（自分）の署名つきで他の端末へ回る。invitedBy・invitedAt は招いた端末の名乗り（画面に並べるだけ）
    await commit('dev', 'devices', { ...rest, invitedBy: self.deviceId, invitedAt: iso(now()) }, { exclude });
    await dropReplaced(claimed, dev, nonce);
    await sendWelcome(await st.get('devices', dev.id), nonce);
  }

  /** 読み直しで id を作り直した端末の、前に受け入れた記録を外す（前の身元の鍵の署名が通る物だけ） */
  async function dropReplaced(joined, dev, nonce) {
    const self = await ensureSelf();
    for (const r of joined.replaces || []) {
      const cur = await st.get('devices', r.id);
      if (!cur || cur.removed || r.id === self.deviceId || !(await I.verifyText(cur.signPub, replaceText(r.id, dev.id, nonce), r.sig))) continue;
      await commit('dev', 'devices', { ...cur, removed: true }, { exclude: [r.id, dev.id] });
      await dropHeld('devices:' + r.id);
      // 前の身元からの受け取りはもう来ない（VAPID の作り直しを待たせない）
      await metaUpd('invites', (m) => {
        const hit = Object.values(m || {}).filter((iv) => hasOwn(iv.joins, r.id) && iv.joins[r.id].state === 'accepted');
        if (!hit.length) return undefined;
        for (const iv of hit) iv.joins[r.id].confirmed = true;
        return m;
      });
    }
  }

  /** 申し込みを断る。断った端末は参加できない。他に待っている申し込みが無ければ、この招待は済み */
  async function rejectJoin(id) {
    let hit = null;
    await metaUpd('invites', (m) => {
      const f = findJoin(m, String(id));
      if (!f || f.j.state !== 'pending') return undefined;
      f.j.state = 'rejected';
      if (!Object.values(f.iv.joins).some((o) => o.state === 'pending')) { f.iv.closed = true; f.iv.closedAt = now(); }
      hit = { devId: f.devId, nonce: f.nonce };
      return m;
    });
    if (!hit) throw new Error(NO_JOIN);
    await queueRejects([hit.devId], hit.nonce);
    fire('join', {});
    await sendRejects(); // 加わる側へ「断られた」を伝える（届かなければ、相手が join を送り直した時にもう一度）
    await finalizeInvites();
    return true;
  }

  /**
   * 招待の後始末: 期限が切れた招待を閉じ、全部の招待が済んだら（受け入れた端末からの受け取りも確かめられたら）
   * VAPID の鍵対と購読を作り直す。頁だけ（購読を伴うため）。
   */
  async function finalizeInvites() {
    if (!transport) return;
    const t = now();
    // 数字を打たないまま期限が過ぎた申し込みは、断り（期限切れ）を送る＝加わる側を「数字を伝えて」のまま待たせない
    let late = [];
    await metaUpd('invites', (m) => {
      if (!m) return undefined;
      let ch = false;
      late = [];
      for (const [nonce, iv] of Object.entries(m)) {
        if (iv.closed || t <= iv.exp + ACCEPT_GRACE) continue;
        iv.closed = true; iv.closedAt = t; ch = true;
        for (const [id, j] of Object.entries(iv.joins)) {
          if (j.state !== 'pending') continue;
          j.state = 'rejected'; j.why = 'expired'; j.at = t;
          late.push([id, nonce]);
        }
      }
      return ch ? m : undefined;
    });
    for (const [id, nonce] of late) await queueRejects([id], nonce);
    if (late.length) await sendRejects();
    if (!(await metaGet('vapidExposed'))) return;
    for (const iv of Object.values((await metaGet('invites')) || {})) {
      if (!iv.closed) return;
      for (const j of Object.values(iv.joins)) if (j.state === 'accepted' && !j.confirmed && t < (j.acceptedAt || 0) + DAY_MS) return;
    }
    await rotateVapid();
  }

  async function rotateVapid() {
    if (rotating) return rotating;
    if (!env.subscribe) return;
    rotating = rotateVapidOnce().finally(() => { rotating = null; });
    return rotating;
  }
  async function rotateVapidOnce() {
    // 新しい鍵で購読が取れるまで、古い鍵と宛先は消さない・配らない（取れなければ露出の印を残し、次に頁が開いた時にやり直す）
    const vapid = await I.generateSignKey();
    let sub = null;
    try { sub = await env.subscribe(vapid.pub, { ask: false }); } catch (e) { lastError = e; sub = null; }
    if (!sub) return;
    await metaUpd('self', (s) => ({ ...s, vapid, sub }));
    await publishSelfDevice(); // 署名つきの新しい記録（新しい宛先と鍵）を他の端末へ回す
    // 露出の印は配り終えてから下ろす（間で閉じたら、次にもう一度作り直す）。配っている間に今の鍵で招待を出していたら残す
    if (!Object.values((await metaGet('invites')) || {}).some((iv) => !iv.closed && iv.vp === vapid.pub)) await metaSet('vapidExposed', false);
    fire('change', { type: 'device' });
  }

  /** 自分の端末の記録（購読・VAPID・署名の公開鍵）が今の物と違えば、署名つきで他の端末へ回す */
  async function publishSelfDevice() {
    if (!(await getGroup())) return;
    const self = await ensureSelf();
    const rec = await st.get('devices', self.deviceId);
    if (!rec) return;
    const { hlc, dev, ...rest } = rec;
    await commit('dev', 'devices', { ...rest, sub: self.sub, vapid: self.vapid, signPub: self.signKey.pub });
  }

  /** welcome を送る（組の鍵と全部の写し）。加わる側の一時の公開鍵との ECDH で包む。落ちたら welcomePending に残して送り直す */
  async function sendWelcome(device, nonce) {
    const g = await getGroup();
    const self = await ensureSelf();
    const all = (await metaGet('invites')) || {};
    const inv = hasOwn(all, nonce) ? all[nonce] : null;
    const j = inv && inv.r && hasOwn(inv.joins, device.id) ? inv.joins[device.id] : null; // 前の版の招待（r が無い）へは送らない
    if (!j) {
      await metaUpd('welcomePending', (l) => { if (!l || !hasOwn(l, device.id)) return undefined; const n = { ...l }; delete n[device.id]; return n; });
      return 'fail';
    }
    const own = (await metaGet('seq')) || 0; // 中身を組む前に読む（組む間に入った変更は、あとで普通に送り直される）
    const body = { group: { groupId: g.groupId, groupKey: g.groupKey }, ...(await snapshotBody(own, { forWelcome: true })) };
    const e = { v: P.VERSION, g: g.groupId, from: self.deviceId, seq: 0, hlc: await nextHlc(), kind: 'welcome', body, vec: body.vec };
    const key = await I.deriveKey(inv.ek.priv, inv.ek.pub, j.ek, nonce, KEY_WELCOME);
    const r = await deliver(device, e, { ttl: 7 * 24 * 3600, channel: { group: { groupId: g.groupId, groupKey: key }, tag: { t: 'welcome', n: nonce } } });
    if (r === 'ok') {
      await peerUpd(device.id, (pe) => { pe.vec = { ...(pe.vec || {}), [self.deviceId]: Math.max((pe.vec && pe.vec[self.deviceId]) || 0, own) }; });
      await metaUpd('welcomePending', (l) => { if (!l || !hasOwn(l, device.id)) return undefined; const n = { ...l }; delete n[device.id]; return n; });
    } else {
      await metaUpd('welcomePending', (l) => ({ ...(l || {}), [device.id]: nonce }));
    }
    return r;
  }
  async function retryWelcomes() {
    const l = { ...((await metaGet('welcomePending')) || {}) };
    // 受け入れた印だけ書いて落ちた物（端末の記録も送り直しの印も無い）も続ける
    for (const [nonce, iv] of Object.entries((await metaGet('invites')) || {})) {
      if (!iv.r) continue;
      for (const [id, j] of Object.entries(iv.joins)) if (j.state === 'accepted' && !j.confirmed && !hasOwn(l, id) && !(await st.get('devices', id))) l[id] = nonce;
    }
    for (const [id, nonce] of Object.entries(l)) {
      const d = await st.get('devices', id);
      const iv = ((await metaGet('invites')) || {})[nonce];
      const j = iv && iv.r && hasOwn(iv.joins, id) && iv.joins[id].state === 'accepted' ? iv.joins[id] : null;
      if (!d && j) await finishAccept(j, nonce); // 受け入れた直後、端末の記録を書く前に落ちていた
      else if (d && !d.removed && d.sub) {
        if (j) await dropReplaced(j, d, nonce);
        await sendWelcome(j && j.device.sub ? { ...d, sub: j.device.sub, vapid: j.device.vapid } : d, nonce); // 宛先は、送り直しの申し込みで届いた新しい物
      }
    }
  }

  // ---------- Store の形 ----------
  async function getSettings() {
    const s = (await metaGet('settings')) || {};
    return { ...clone(DEFAULT_SETTINGS), ...s, notify: { ...DEFAULT_SETTINGS.notify, ...(s.notify || {}) } };
  }

  async function isSetupDone() { return !!(await metaGet('setupDone')); }

  async function setSettings(patch) {
    const cur = await getSettings();
    const next = { ...cur };
    if (patch && typeof patch === 'object') {
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'notify') next.notify = { ...cur.notify, ...v };
        else next[k] = v;
      }
    }
    await metaSet('settings', next);
    // 最初の設定の最後（画面は setSettings で終える）: 組を作って済みにする。加わる側は approveJoin で済んでいる
    if (!(await metaGet('setupDone')) && ((await getGroup()) || (await metaGet('profile')))) {
      if (!(await getGroup()) && !(await metaGet('join'))) await ensureGroup(); // 加わる途中は自分の組を作らない
      await metaSet('setupDone', true);
    }
    fire('change', { type: 'settings' });
    return next;
  }

  function pubMember(rec, meId, hasDev) {
    return { id: rec.id, name: rec.name, color: hexColor(rec.color, '#2f6db5'), isMe: rec.id === meId, hasDevice: hasDev.has(rec.id), birthday: rec.birthday || null };
  }

  async function members() {
    const meId = await getMeId();
    const devs = devicesActive(await st.getAll('devices'));
    const hasDev = new Set(devs.map((d) => d.memberId));
    const list = (await st.getAll('members')).filter((m) => !m.deleted).map((m) => pubMember(m, meId, hasDev));
    if (!list.length) {
      const prof = await metaGet('profile');
      if (prof) list.push({ id: prof.memberId, name: prof.name, color: hexColor(prof.color, '#2f6db5'), isMe: true, hasDevice: true, birthday: prof.birthday || null });
    }
    return list;
  }

  async function saveMember(m) {
    m = m || {};
    if (String(m.name ?? '').length > MAX_NAME) { // 受け取った長い名前のまま（色だけの直し）は通す
      const cur = m.id ? await st.get('members', m.id) : null;
      if (!cur || cur.name !== m.name) throw new Error(`名前は${MAX_NAME}文字までです`);
    }
    if (!(await getGroup())) {
      if (m.isMe || !(await metaGet('profile'))) {
        // 最初の設定の途中（組はまだ無い）: 自分の名前と色を控えるだけ
        const prev = (await metaGet('profile')) || {};
        const prof = {
          memberId: m.id || prev.memberId || 'm-' + rndHex(4),
          name: String(m.name ?? prev.name ?? ''), color: hexColor(m.color, hexColor(prev.color, '#b4472f')),
          birthday: m.birthday !== undefined ? m.birthday : (prev.birthday || null),
        };
        await metaSet('profile', prof);
        await metaSet('meId', prof.memberId);
        fire('change', { type: 'member' });
        return { id: prof.memberId, name: prof.name, color: prof.color, isMe: true, hasDevice: true, birthday: prof.birthday };
      }
      await ensureGroup();
    }
    const meId = await getMeId();
    const old = m.id ? await st.get('members', m.id) : null;
    const rec = {
      id: m.id || 'm-' + rndHex(4),
      name: String(m.name ?? (old && old.name) ?? ''),
      color: hexColor(m.color, hexColor(old && old.color, '#2f6db5')),
      birthday: m.birthday !== undefined ? m.birthday : (old ? old.birthday : null),
      deleted: false,
    };
    const full = await commit('mem', 'members', rec);
    const hasDev = new Set(devicesActive(await st.getAll('devices')).map((d) => d.memberId));
    fire('change', { type: 'member' });
    return pubMember(full, meId, hasDev);
  }

  async function completeSetup(me) {
    // 画面は最初の設定の「表示名と色」で saveMember(isMe) を先に呼んでいる＝自分がもう居れば、その記録を直す（二重に作らない）
    const meId = await getMeId();
    const cur = meId ? await st.get('members', meId) : null;
    await saveMember({ ...(me || {}), ...(cur && !cur.deleted ? { id: meId } : {}), isMe: true });
    await ensureGroup();
    await metaSet('setupDone', true);
    fire('change', { type: 'member' });
    return (await members()).find((x) => x.isMe);
  }

  async function removeMember(id) {
    const old = await st.get('members', id);
    if (!old) return true;
    if (id === (await getMeId())) throw new Error('自分は外せません');
    // ほかの端末の自分になっている人を外すと、その端末の持ち主が家族に居なくなる＝先にその端末で setMe してもらう
    if (devicesActive(await st.getAll('devices')).some((d) => d.memberId === id)) throw new Error('端末のある人は、先にその端末で付け替えてください');
    await commit('mem', 'members', { ...old, deleted: true });
    fire('change', { type: 'member' });
    return true;
  }

  /**
   * この端末の自分（me）を、家族の別の人（今ある Member）に付け替える（版4）。
   * meta の meId・profile と、自分の端末の記録の memberId を付け替え先にし、署名つきで家族へ回す（from===rec.id の今の道）。
   * 前の自分だった Member は消さない（removeMember で）。何度呼んでも同じ（途中で落ちても、もう一度呼べば端末の記録まで直る）
   */
  async function setMe(memberId) {
    const target = typeof memberId === 'string' && memberId ? await st.get('members', memberId) : null;
    if (!target || target.deleted) throw new Error('グループに居ない人です');
    await metaSet('profile', { memberId: target.id, name: target.name, color: hexColor(target.color, '#2f6db5'), birthday: target.birthday || null });
    await metaSet('meId', target.id);
    if (await getGroup()) {
      const self = await ensureSelf();
      const rec = await st.get('devices', self.deviceId);
      if (rec && !rec.removed && rec.memberId !== target.id) {
        const { hlc, dev, ...rest } = rec;
        await commit('dev', 'devices', { ...rest, memberId: target.id });
      }
    }
    fire('change', { type: 'member' });
    const hasDev = new Set(devicesActive(await st.getAll('devices')).map((d) => d.memberId));
    return pubMember(target, target.id, hasDev);
  }

  /**
   * この端末の名前を付け直す（2026-12-19・画面の直し13）。前後の空白を取り、1〜40字（字は見た目の1字＝code point で数える）。
   * 自分の端末の記録を署名つきで家族へ回す（setMe と同じ道・ほかの端末の名前は本人でないので変えられない）。同じ名前なら何もしない
   */
  async function renameDevice(name) {
    const v = typeof name === 'string' ? name.trim() : '';
    const len = [...v].length;
    if (len < 1 || len > 40) throw new Error('1〜40字で付けてください');
    const self = (await getGroup()) ? await ensureSelf() : null;
    const rec = self ? await st.get('devices', self.deviceId) : null;
    if (!rec || rec.removed) throw new Error('この端末はまだグループに入っていません');
    if (rec.name !== v) {
      const { hlc, dev, ...rest } = rec;
      await commit('dev', 'devices', { ...rest, name: v });
      fire('change', { type: 'device' });
    }
    return (await devices()).find((d) => d.isThis);
  }

  async function events(from, to) {
    const recs = (await st.getAll('events')).filter((r) => !r.deleted);
    const bases = [];
    const ovs = new Map(); // 繰り返しの予定の id → この日だけ直す・消すの記録
    for (const r of recs) {
      if (r.of) { if (!ovs.has(r.of)) ovs.set(r.of, []); ovs.get(r.of).push(r); } else bases.push(r);
    }
    let list = [];
    for (const r of bases) {
      const p = pubEvent(r);
      p.exclude = r.exclude;
      // 今の繰り返しの規則に合う回の記録だけ効かせる（規則を変えて回でなくなった日の記録は出さない）。前の版の除外（exclude）の日は消えたまま
      const mine = r.repeat ? (ovs.get(r.id) || []).filter((o) => C.isOccurrence(r, o.occ) && !(r.exclude || []).includes(o.occ)) : [];
      list = list.concat(C.expandEvent(p, from, to, new Set(mine.map((o) => o.occ))));
      for (const o of mine) {
        if (o.cancel) continue;
        list = list.concat(C.expandEvent({ ...pubEvent(o), repeat: null }, from, to).map((it) => overridePub(it, r, o)));
      }
    }
    return C.sortOccurrences(list);
  }

  /** 予定の入力の候補（この端末の持ち主が入れた予定・新しい順）。端末の中の記録から作るだけで、何も書かない・送らない */
  async function suggestEvents() {
    return C.suggestEvents(await st.getAll('events'), await getMeId());
  }

  /** この日だけ直した回を、画面へ出す形にする（id は繰り返しの予定の id・occurrence は元の回の始まりの日・overridden: true） */
  function overridePub(it, base, o) {
    return { ...it, id: base.id, occurrence: o.occ, overridden: true, repeat: base.repeat || null, private: !!base.private };
  }

  /** 繰り返しの予定 base の occ の回を、日をずらして写した中身（この日だけ直す・消すの記録の元） */
  function shiftedTo(base, occ) {
    const sd = String(base.start).slice(0, 10);
    const span = Math.max(0, C.dayNum(String(base.end || base.start).slice(0, 10)) - C.dayNum(sd));
    const tm = (s) => (base.allDay ? '' : 'T' + (String(s).slice(11, 16) || '09:00'));
    return { start: occ + tm(base.start), end: C.addDaysIso(occ, span) + tm(base.end || base.start) };
  }

  /** 画面の値（occurrence か、その日 date）から、繰り返しの予定 base の回の始まりの日を決める。無ければ null */
  async function occurrenceOf(base, occurrence, date) {
    if (occurrence) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(occurrence))) return null;
      return C.isOccurrence(base, occurrence) ? occurrence : null;
    }
    if (!date) return null;
    const hit = (await events(date, date)).find((e) => e.id === base.id && e.occurrence);
    return hit ? hit.occurrence : null;
  }

  /**
   * 予定を保存する。opt.occurrence（'YYYY-MM-DD'・広げた回の occurrence）を付けると、繰り返しのその回だけを直す（版5）。
   * その回だけの記録は、渡さなかった欄を「今までのその回」（直した事があればその値・無ければ繰り返しの予定の値をその日へずらした物）から取る。
   */
  async function saveEvent(ev, opt) {
    ev = ev || {};
    if (ev.repeat !== undefined) C.checkRepeat(ev.repeat);
    if (ev.reminders !== undefined) C.checkReminders(ev.reminders);
    // 画面で入れる字数の上限。受け取った長い中身のまま（ほかの所だけの直し）は通す。
    // ただし控える時に切った欄は、そのまま保存すると元の端末の中身まで短くなるので断る
    const had = ev.id ? [await st.get('events', ev.id), opt && opt.occurrence ? await st.get('events', overrideId(ev.id, opt.occurrence)) : null] : [];
    for (const [k, max, label] of [['title', MAX_TITLE, 'タイトル'], ['memo', MAX_MEMO, 'メモ']]) {
      if (had.some((r) => r && !r.deleted && r.cut && r.cut.includes(k) && (ev[k] === undefined || ev[k] === r[k]))) {
        throw new Error(`この予定の${label}は長すぎて、この端末には全部入っていません。ここで保存すると元の内容が欠けるため、${label}を書き換えてから保存してください`);
      }
      if (String(ev[k] ?? '').length > max && !had.some((r) => r && r[k] === ev[k])) throw new Error(`${label}は${max}文字までです`);
    }
    await ensureGroup();
    const meId = await getMeId();
    const old = ev.id ? await st.get('events', ev.id) : null;
    const base = old && !old.deleted ? old : null;
    if (opt && opt.scope !== 'all' && (opt.occurrence || opt.date) && base && base.repeat && !base.of) return saveOccurrence(base, ev, opt, meId);
    const pickv = (k, d) => (ev[k] !== undefined ? ev[k] : (base && base[k] !== undefined ? base[k] : d));
    let start = String(pickv('start', ''));
    let end = pickv('end', start);
    // 「すべての日」で保存する時（opt.scope === 'all'・opt.occurrence＝開いた回）: 画面の start・end は開いた回のもの。
    // 繰り返しの予定の開始日は、開いた回を動かした分だけ動かす（日付を変えなければ動かさない＝過去の回が消えない）
    const newRepeat = C.normalizeRepeat(pickv('repeat', null));
    const askAll = !!(opt && opt.scope === 'all' && typeof opt.occurrence === 'string' && base && base.repeat && !base.of);
    // 開いた回が今の並びに無い（別の端末が先に並びを変えた）: 開始日を開いた回の日で上書きしないよう止める
    if (askAll && !C.isOccurrence(base, opt.occurrence)) throw new Error('この予定は別の端末で変わったようです。開き直してから、もう一度直してください');
    const opened = askAll ? opt.occurrence : null;
    // 開いた回を「この日だけ」直してあれば、画面の中身はその直した回のもの。直した回は直した回のまま残し、画面で直した所（題・時刻・日など）だけその回にも写す
    // （前の予定表の決めと同じ: 何も直さなければ記録は書き換えない）。繰り返しを無くす時は、その回が元の予定の1回になるので直した回は片付ける
    const start0 = start, end0 = end;
    const ovOpenedRec = opened ? await st.get('events', overrideId(base.id, opened)) : null;
    const ovOpened = ovOpenedRec && !ovOpenedRec.deleted && !ovOpenedRec.cancel ? ovOpenedRec : null;
    if (opened && newRepeat && /^\d{4}-\d{2}-\d{2}/.test(start) && /^\d{4}-\d{2}-\d{2}/.test(String(end))) {
      const span = Math.max(0, C.dayNum(String(end).slice(0, 10)) - C.dayNum(start.slice(0, 10)));
      // 画面の日付はその直した日（元の回の日とは限らない）。元の回の日に直して動かした分を数える（毎月・毎年は月と日で）
      const shown = ovOpened ? String(ovOpened.start).slice(0, 10) : opened;
      const moved = C.movedOpened(newRepeat, opened, shown, start.slice(0, 10));
      const s0 = C.reanchorStart(base.start, base.repeat, newRepeat, opened, moved);
      if (!s0) throw new Error('この日へは動かせません（動かした先の始まりの月に、その日がありません）');
      end = C.addDaysIso(s0, span) + String(end).slice(10);
      start = s0 + start.slice(10);
    }
    const rec = sanitizeEvent({
      id: ev.id || 'ev-' + rndHex(6),
      title: pickv('title', ''), allDay: pickv('allDay', false), start, end,
      members: pickv('members', []), color: pickv('color', null), memo: pickv('memo', ''), repeat: pickv('repeat', null),
      reminders: pickv('reminders', []), exclude: base ? base.exclude : [], deleted: false, updatedBy: meId,
      hlc: H.format(1, 0, 'x'),
    });
    rec.private = !!pickv('private', false);
    C.checkSpan(rec, base);
    // 並びが動く・変わる時の、この日だけ直した回・消した回の持ち越し（決めた扱いは planCarry）
    let patch = null;
    if (ovOpened && rec.repeat) {
      const c = sanitizeEvent({ ...ovOpened, cut: undefined, title: pickv('title', ''), allDay: pickv('allDay', false), start: start0, end: end0, members: pickv('members', []), color: pickv('color', null), memo: pickv('memo', ''), reminders: pickv('reminders', []) });
      const key = (r) => JSON.stringify([r.title, r.allDay, r.start, r.end, r.members, r.color, r.memo, r.reminders]);
      if (c && key(c) !== key(ovOpened)) patch = c;
    }
    const carry = base && base.repeat ? await planCarry(base, rec, opened, ovOpened && !rec.repeat ? ovOpened.id : null) : null;
    if (carry) rec.exclude = carry.exclude;
    const full = await commit('ev', 'events', rec);
    if (ovOpened && !rec.repeat) await commit('ev', 'events', { ...ovOpened, deleted: true, updatedBy: meId });
    if (carry) await applyCarry(base, carry, meId, rec.private, patch);
    if (patch && !(carry && [...carry.moves.map((m) => m.o), ...carry.standalone.map((s) => s.o), ...carry.drops].some((o) => o.id === patch.id))) {
      await commit('ev', 'events', { ...patch, private: rec.private, updatedBy: meId }); // 動かない直した回: 画面で直した所だけ写す
    }
    // 自分だけの切り替え: 残った直した回・消した回も同じにする（共有→自分だけで中身が残らない・自分だけ→共有で直した回が隠れたままにならない）
    if (base && base.repeat && !!base.private !== rec.private) {
      for (const o of (await st.getAll('events')).filter((r) => r.of === base.id && !r.deleted && !!r.private !== rec.private)) await commit('ev', 'events', { ...o, private: rec.private, updatedBy: meId });
    }
    fire('change', { type: 'event', id: full.id });
    return pubEvent(full);
  }

  /**
   * 繰り返しの予定 old を rec に直す時の、この日だけ直した回（of~日付）・消した回・前の版の除外（exclude）の持ち越しの計画。何も動かさないなら null。
   *  ・並びの形（種類・間隔・曜日・第n曜日）が同じで開始日が動く: 回に付いて動く（calendar.js の mapOccurrence）。日付が同じなら何もしない（題・時刻・色・終わりの日だけの直しも）
   *  ・並びの形が変わる・繰り返しが無くなる: 新しい並びの回に当たる日の物はそのまま。当たらなくなった「この日だけ直した回」は独立した1回の予定にして残す（消えない）。当たらなくなった消した回・除外は捨てる
   * opened＝開いた回の始まりの日（無ければ元の開始日）。前の回が新しい並びに無くなる（第n曜日の無い月へ動かす）時は Error
   */
  async function planCarry(old, rec, opened, skipId = null) {
    const oS = String(old.start).slice(0, 10), nS = String(rec.start).slice(0, 10);
    const same = !!rec.repeat && C.sameShape(old.repeat, rec.repeat, oS, nS);
    if (same && oS === nS) return null;
    const ovs = (await st.getAll('events')).filter((r) => r.of === old.id && !r.deleted && r.id !== skipId);
    const excl = Array.isArray(old.exclude) ? old.exclude : [];
    const mapOf = same ? (occ) => C.mapOccurrence(oS, nS, rec.repeat, occ)
      : rec.repeat ? (occ) => (C.isOccurrence(rec, occ) ? occ : null)
        : () => null;
    if (same) { // 開いた回までの前の回（消した回は除く）が、動かした先に無くなるなら止める
      const gone = new Set([...excl, ...ovs.filter((o) => o.cancel).map((o) => o.occ)]);
      const upto = opened || oS;
      const list = C.occurrenceStarts({ start: oS, end: oS, repeat: { ...old.repeat, until: null } }, C.dayNum(oS), C.dayNum(upto));
      for (const n of list) {
        const d = C.isoOf(n);
        if (!gone.has(d) && mapOf(d) === null) throw new Error('この日へは動かせません（動かした先に、前の回の日が無くなります）');
      }
    }
    if (!ovs.length && !excl.length) return null;
    const moves = [], standalone = [], drops = [];
    // 行き先が新しい並びの外（until の先・第n曜日の無い月）になる直した回は、動く先の日の独立した予定にして残す
    const fits = (to) => !!to && C.isOccurrence(rec, to);
    for (const o of ovs) {
      const to = mapOf(o.occ);
      if (to === o.occ) continue;
      if (fits(to)) moves.push({ o, to });
      else if (o.cancel) drops.push(o);
      else standalone.push({ o, days: to ? C.dayNum(to) - C.dayNum(o.occ) : 0 });
    }
    const exclude = [...new Set(excl.map(mapOf).filter(fits))];
    if (!moves.length && !standalone.length && !drops.length && exclude.length === excl.length && exclude.every((x, i) => x === excl[i])) return null;
    return { moves, standalone, drops, exclude };
  }

  async function applyCarry(old, carry, meId, priv, patch) {
    const same = (o) => !!patch && patch.id === o.id; // 開いた直した回: 画面で直した中身（日付もそのまま）にする
    const shiftIso = (s, days) => C.addDaysIso(String(s).slice(0, 10), days) + String(s).slice(10);
    const content = (o) => ({
      title: o.title, allDay: o.allDay, members: o.members, color: o.color, memo: o.memo, reminders: o.reminders,
      deleted: false, updatedBy: meId, hlc: H.format(1, 0, 'x'),
    });
    // 片付ける記録（削除の印）は、自分だけの予定の物（今・前のどちらかが自分だけ）なら中身を出さない形で送る
    const tomb = (o) => ({ ...o, deleted: true, updatedBy: meId, private: !!(o.private || priv) });
    const keep = new Set(carry.moves.map((m) => overrideId(old.id, m.to)));
    for (const { o: o0, to } of carry.moves) {
      const o = same(o0) ? patch : o0, days = same(o0) ? 0 : C.dayNum(to) - C.dayNum(o0.occ);
      const rec = sanitizeEvent({ ...content(o), id: overrideId(old.id, to), of: old.id, occ: to, cancel: !!o.cancel, start: shiftIso(o.start, days), end: shiftIso(o.end, days) });
      rec.private = !!priv;
      await commit('ev', 'events', rec);
    }
    for (const o of [...carry.standalone.map((s) => s.o), ...carry.drops]) {
      if (!keep.has(o.id)) await commit('ev', 'events', tomb(o));
    }
    for (const o of carry.moves.map((m) => m.o)) {
      if (!keep.has(o.id)) await commit('ev', 'events', tomb(o));
    }
    // 独立した予定の id は元の直した回から決まる（2 台が同時に独立させても同じ id＝1 件にそろう。あとで別の直した回が同じ日になっても、版（hlc）が違うので上書きしない）
    for (const { o: o0, days: d0 } of carry.standalone) {
      const o = same(o0) ? patch : o0, days = same(o0) ? 0 : d0;
      const rec = sanitizeEvent({ ...content(o), id: old.id + '~s~' + o0.occ + '~' + String(o0.hlc).replace(/[^0-9a-zA-Z]/g, ''), start: shiftIso(o.start, days), end: shiftIso(o.end, days), repeat: null });
      rec.private = !!priv;
      await commit('ev', 'events', rec);
    }
  }

  async function saveOccurrence(base, ev, opt, meId) {
    const occ = await occurrenceOf(base, opt.occurrence, opt.date);
    if (!occ) throw new Error('その日は繰り返しの予定の回ではありません');
    const id = overrideId(base.id, occ);
    const cur0 = await st.get('events', id);
    const cur = cur0 && !cur0.deleted && !cur0.cancel ? cur0 : null;
    const from = cur || { ...base, ...shiftedTo(base, occ) };
    const pickv = (k, d) => (ev[k] !== undefined ? ev[k] : (from[k] !== undefined ? from[k] : d));
    const start = String(pickv('start', ''));
    const rec = sanitizeEvent({
      id, of: base.id, occ, cancel: false,
      title: pickv('title', ''), allDay: pickv('allDay', false), start, end: pickv('end', start),
      members: pickv('members', []), color: pickv('color', null), memo: pickv('memo', ''),
      reminders: pickv('reminders', []), deleted: false, updatedBy: meId, hlc: H.format(1, 0, 'x'),
    });
    rec.private = !!base.private; // 自分だけの予定の回は、直しても自分だけ（家族へは中身を送らない）
    C.checkSpan(rec, from);
    const full = await commit('ev', 'events', rec);
    fire('change', { type: 'event', id: base.id });
    const p = pubEvent(full);
    return overridePub({ ...p, date: String(p.start).slice(0, 10) }, base, full);
  }

  /**
   * 予定を消す。opt.occurrence（広げた回の occurrence）か opt.date（その日）を付けると、繰り返しのその回だけを消す。
   * その回だけ消すのは「この日だけ消す」の記録（cancel）で表す＝繰り返しの予定の記録は書き換えない（ほかの端末が同時に予定全体を直しても消えない）
   */
  async function deleteEvent(id, opt) {
    const old = await st.get('events', id);
    if (!old || old.deleted) return true;
    const meId = await getMeId();
    if (opt && (opt.occurrence || opt.date) && old.repeat && !old.of) {
      const occ = await occurrenceOf(old, opt.occurrence, opt.date);
      if (!occ) return true; // その日に回が無い＝消す物が無い
      const oid = overrideId(old.id, occ);
      const cur = await st.get('events', oid);
      const from = cur && !cur.deleted ? cur : { ...old, ...shiftedTo(old, occ) };
      const rec = sanitizeEvent({
        ...from, id: oid, of: old.id, occ, cancel: true, deleted: false, updatedBy: meId, hlc: H.format(1, 0, 'x'),
      });
      rec.private = !!old.private;
      await commit('ev', 'events', rec);
    } else {
      await commit('ev', 'events', { ...old, deleted: true, updatedBy: meId });
    }
    fire('change', { type: 'delete', id });
    return true;
  }

  /**
   * リマインダーの時刻の一覧（版5）。Android のアプリが予約する一覧と、PC の頁が開いている間に鳴らす一覧の元。
   * opt = { from, to（ミリ秒か ISO 8601・既定は今〜30 日後）, limit（既定 100） }
   * → [{ key, at（ISO 8601）, eventId, occurrence, title, when（通知の本文の日時）, reminder }]（早い順）
   * 鳴らすのは、設定の notify.beforeEvent が切でなく、予定の members が空か自分を含む物だけ（ほかの人だけの予定は鳴らさない）
   */
  async function alarms(opt = {}) {
    const ms = (v, d) => (v == null ? d : typeof v === 'number' ? v : Date.parse(v));
    const fromMs = ms(opt.from, now());
    const toMs = ms(opt.to, fromMs + 30 * DAY_MS);
    const limit = Number.isInteger(opt.limit) && opt.limit > 0 ? opt.limit : 100;
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) return [];
    const settings = await getSettings();
    if (settings.notify && settings.notify.beforeEvent === false) return [];
    const meId = await getMeId();
    // ほかの人だけの予定は、その人の端末で鳴る。端末のある人が1人もいない予定（子どもだけ等）は誰の端末でも鳴らないので、全員の端末で鳴らす
    const ringers = new Set((await members()).filter((m) => m.hasDevice).map((m) => m.id));
    const localIso = (t) => { const d = new Date(t); return d.getFullYear() + '-' + C.pad(d.getMonth() + 1) + '-' + C.pad(d.getDate()); };
    const out = [];
    for (const e of await events(localIso(fromMs), C.addDaysIso(localIso(toMs), C.REMIND_LEAD_DAYS))) {
      if (!e.reminders || !e.reminders.length) continue;
      if (e.date !== String(e.start).slice(0, 10)) continue; // 何日か続く予定は、始まりの日の1件だけ数える
      if (e.members && e.members.length && !e.members.includes(meId) && e.members.some((id) => ringers.has(id))) continue;
      for (const r of C.reminderTimes(e)) {
        if (r.at < fromMs || r.at > toMs) continue;
        const rk = typeof r.reminder === 'number' ? 'm' + r.reminder : 'd' + r.reminder.days + '@' + r.reminder.time;
        out.push({
          key: e.id + '|' + (e.occurrence || '') + '|' + rk, at: iso(r.at), eventId: e.id, occurrence: e.occurrence || null,
          title: e.title || '（タイトルなし）', when: C.noticeWhen(e.start, e.end, e.allDay), reminder: r.reminder,
        });
      }
    }
    out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.key < b.key ? -1 : 1));
    return out.slice(0, limit);
  }

  async function days(from, to) {
    const mem = (await st.getAll('members')).filter((m) => !m.deleted);
    return C.daysInfo(from, to, mem);
  }

  async function devices() {
    const self = await ensureSelfIfGroup();
    const peers = await getPeers();
    const last = await metaGet('lastReceivedAt');
    return devicesActive(await st.getAll('devices')).map((d) => {
      const isThis = !!self && d.id === self.deviceId;
      const seen = isThis ? now() : (peers[d.id] && peers[d.id].lastSeen) || H.parse(d.hlc).p;
      const u = peers[d.id] && peers[d.id].unreachable;
      const out = {
        id: d.id, name: d.name, memberId: d.memberId, kind: d.kind, lastSeen: iso(seen), isThis,
        invitedBy: d.addedBy || (typeof d.invitedBy === 'string' ? d.invitedBy : null), // 招いた端末の名乗り（最初の端末・分からない時は null）
        invitedAt: typeof d.invitedAt === 'string' ? d.invitedAt : null,
      };
      if (u && d.sub && u.endpoint === d.sub.endpoint) out.unreachable = true;
      const silent = isThis ? 0 : silentDays(peers[d.id], last);
      if (silent) out.silentDays = silent; // 90 日以上応答が無い（画面に並べて、外すかは人が決める）
      return out;
    });
  }
  async function ensureSelfIfGroup() { return (await getGroup()) ? ensureSelf() : null; }

  async function removeDevice(id) {
    const self = await ensureSelf();
    if (id === self.deviceId) throw new Error('この端末は外せません');
    const old = await st.get('devices', id);
    if (!old || old.removed) return true;
    const gone = await commit('dev', 'devices', { ...old, removed: true, kickedAt: now() }, { exclude: [id] });
    bg(tellRemoved(gone));
    await dropHeld('devices:' + id); // 外した端末の、先の時刻で保留していた記録は要らない
    fire('change', { type: 'device' });
    return true;
  }

  /**
   * 外した本人へ、自分の「外された」記録を1回だけ送る（届かなくてよい・控えに積まない）。中身は本人の記録だけで、
   * 番号の表（vec）も付けない＝本人が知らない事は増えない（盗まれた端末へ届いても、秘密は増えない）
   */
  async function tellRemoved(rec) {
    const g = await getGroup();
    if (!g || !transport || !rec.sub || !rec.vapid || (await sendBlocked(null))) return;
    const self = await ensureSelf();
    const envp = { v: P.VERSION, g: g.groupId, from: self.deviceId, seq: 0, hlc: await nextHlc(), kind: 'dev', body: wireOf('devices', rec), vec: {} };
    await pushWires(rec, await P.toWire(g, envp, { sign: (text) => I.signText(self.signKey, text) }), { track: false });
  }

  async function syncStatus() {
    const group = await getGroup();
    const peers = await getPeers();
    const devs = group ? devicesActive(await st.getAll('devices')) : [];
    const self = group ? await ensureSelf() : null;
    const pend = new Set();
    const unreachable = [];
    for (const d of devs) {
      if (self && d.id === self.deviceId) continue;
      const pe = peers[d.id] || {};
      if (pe.unreachable && d.sub && pe.unreachable.endpoint === d.sub.endpoint) { unreachable.push(d.id); continue; }
      for (const s of pe.unsent || []) pend.add(s);
    }
    let state = 'ok';
    if (inflight > 0) state = 'sending';
    else if (group) {
      const others = devs.some((d) => d.id !== self.deviceId);
      const ts = transport && transport.state ? transport.state() : 'unknown';
      if (!self.sub || netFailed || (others && (!transport || ts === 'none'))) state = 'offline';
    }
    const last = await metaGet('lastReceivedAt');
    const j = await metaGet('join');
    // 加わる途中: 'waiting'＝数字を待っている・'code'＝数字が出た（招いた人に伝える）・'confirm'＝招いた人が受け入れた（［はい］を待っている）・
    // 'expired'＝期限切れ・'rejected'＝断られた・やめた
    const joining = !j || j.state === 'welcomed' ? null
      : j.state === 'expired' || j.state === 'rejected' ? j.state
        : !j.c || (!j.approved && joinOver(j)) ? 'expired' : j.state === 'held' ? 'confirm' : j.code ? 'code' : 'waiting';
    const held = (await metaGet('held')) || {};
    const others = await metaGet('joinOthers'); // 招く側: 1つの招待にほかの端末からも申し込みが来た（招待を作り直すまで 1 日）
    const fc = await metaGet('familyClosed');
    const refused = await metaGet('joinRefused');
    return {
      state, lastReceivedAt: last ? iso(last) : null, pendingCount: pend.size, unreachable, joining,
      heldCount: Object.keys(held).length, // 今より 1 日を超えて先の時刻で、保留している記録（予定・家族・端末）の数
      joinCode: joining === 'code' || joining === 'confirm' ? j.code : null, // 加わる側の画面に出す確認の数字（頁を開き直しても出る）
      joinOthers: !!others && now() - others < DAY_MS,
      joinReason: joining === 'rejected' && j.why ? j.why : null, // 訳: 'replaced'（招待が作り直された）・'removed'（外した端末）・'code'（数字が3回合わなかった）・'cancel'（自分でやめた）・'commit'（招待と相手が食い違った）
      joinRefused: refused && now() - refused.at < DAY_MS ? refused.why : null, // 招く側: id が重なって受け付けなかった（'removed'・'clash'）
      familyClosed: fc ? { byName: await closerNames(fc), at: iso(fc.at) } : null, // 版4: ほかの端末で家族が作り直された（入り直す）
      maybeStranded: await strandedNow(), // 版4: 家族の端末の半分以上に 12 時間を超えて届かない（作り直しの知らせが届かなかった見込み）
      removedSelf: !!(await metaGet('removedSelf')), // この端末はグループから外された（入り直すで戻れる）
      needRekey: false, rekeying: false, needRejoin: false, // 版4で消した（版3.2〜3.4の画面が読むので、画面が直るまで false を返す）
    };
  }

  async function exportFile() {
    const data = {
      app: 'tsunagu-cal', version: 1, exportedAt: iso(now()),
      members: (await st.getAll('members')).filter((m) => !m.deleted).map((m) => pick(m, ['id', 'name', 'color', 'birthday'])),
      events: (await st.getAll('events')).filter((e) => !e.deleted).map((e) => pick(e, [
        'id', 'title', 'allDay', 'start', 'end', 'members', 'color', 'memo', 'repeat', 'reminders', 'private', 'exclude', 'updatedBy',
        'of', 'occ', 'cancel'])), // of・occ・cancel は「この日だけ直す・消す」の記録（版5）
    };
    const d = new Date(now());
    const name = 'tsunagu-cal-backup-' + d.getFullYear() + '-' + C.pad(d.getMonth() + 1) + '-' + C.pad(d.getDate()) + '.json';
    return { filename: name, blob: new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }) };
  }

  async function importFile(file) {
    if (!file) throw new Error('ファイルがありません');
    const text = typeof file === 'string' ? file : await file.text();
    let data;
    try { data = JSON.parse(text); } catch (_) { throw new Error('読み込めないファイルです'); }
    if (!data || !Array.isArray(data.events)) throw new Error('予定表の書き出しファイルではありません');
    await ensureGroup();
    const meId = await getMeId();
    // 手元に全部書いてから、写し（snap）1通でまとめて送る（1件ずつ送ると、家族の端末で通知が鳴り続け、push の受け箱からも押し出される）
    const writes = new Map(); // 鍵 → [store, rec]（同じ id は後の物）
    let clipped = 0; // 長すぎて題かメモを切った予定の数
    for (const m of Array.isArray(data.members) ? data.members : []) {
      if (!m || !isId(m.id) || m.id === meId || writes.has('members:' + m.id)) continue;
      const cur = await st.get('members', m.id);
      if (!cur || cur.deleted) {
        writes.set('members:' + m.id, ['members', { id: m.id, name: clip(m.name, KEEP_NAME), color: hexColor(m.color, '#2f6db5'), birthday: m.birthday || null, deleted: false }]);
      }
    }
    for (const e of data.events) {
      if (!e || typeof e.id !== 'string') continue;
      const rec = sanitizeEvent({ ...e, deleted: false, updatedBy: e.updatedBy || meId, hlc: H.format(1, 0, 'x') });
      if (!rec) continue;
      rec.private = !!e.private;
      if (rec.cut) clipped++;
      writes.set('events:' + rec.id, ['events', rec]);
    }
    await writeBulk([...writes.values()]);
    fire('change', { type: 'import' });
    return { clipped };
  }

  /** 写しの橋（mirrorImport）が動けない家族の状態の文言。動けるなら null */
  async function mirrorBlocked() {
    if (await metaGet('famReset')) return 'グループの作り直し・入り直しの途中です';
    if (await metaGet('removedSelf')) return 'この端末はグループから外されています';
    if (await metaGet('familyClosed')) return 'グループが作り直されました';
    const j = await metaGet('join');
    if (j && j.state !== 'welcomed') return 'グループに加わる途中です';
    if (!(await getGroup())) return 'グループがありません';
    return null;
  }

  /** 写しの橋の印: 文字の短い hash（cyrb53・16 進）。元の中身が前回と同じかだけを見る（暗号の強さは要らない） */
  function mirrorHash(s) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }

  /**
   * 写しの橋（前の予定表 → むす日の一方向・ui-contract.md の「写しの橋」）。file は importFile と同じ形。
   * opt = { prefix（必須・/^[a-z0-9]+-$/）, maxDelete（既定 10）, allowDelete, dryRun, pingEveryHours（既定 12・1〜48） }
   * 上書きの決まりは前の予定表の Google への写し（cal_gsync.py）と同じ: 「元が変わった物だけ写す」。
   *  ・橋の端末に、前回写した元の中身の印（sanitizeEvent を通した形の hash・予定の id ごと・「この日だけ」の記録も）を覚える（meta mirrorMarks）。
   *  ・元の印が前回と同じ予定は、むす日の側で直した・消した・この日だけを作っても何もしない。
   *  ・元が変わった（足した・直した）予定だけ書く（むす日で消してあれば生き返る）。今の中身がもう同じなら印だけ付けて書かない。
   *  ・元で消えた予定（前回の印にあって今回の元に無い）は、むす日でも消して印から外す。
   *  ・初回（印が無い）: 今の中身と同じ物は印だけ。違う・無い物は書く。prefix の付く今の予定で元に無い物は、元で消えた物として扱う。
   *  ・消すのは1回で「maxDelete 件まで かつ 今の prefix の件数の1割まで」。超えたら消すのだけ止め（deleteBlocked・印は残して次も候補）、allowDelete で通す。
   *  ・prefix の無い予定・自分だけの予定は触らない。家族（メンバー）は無い人だけ足す（直さない・消さない）。
   *  ・書いた物は写し（snap）1本で静かに送る（通知は鳴らない）。書く物が無ければ送らない。
   *  ・家族に入っていて、外された・作り直された・加わる途中・作り直しの途中のどれでもない時だけ動く（それ以外は Error）。dryRun は何も書かずに数えるだけ（家族の状態は state に出す）。
   *  ・この端末を写しの橋の端末と覚え、確かめ合い（ping）の間を pingEveryHours に延ばす（dryRun では印も間も覚えない）。
   */
  async function mirrorImport(file, opt = {}) {
    const prefix = opt && opt.prefix;
    if (typeof prefix !== 'string' || !/^[a-z0-9]+-$/.test(prefix)) throw new Error('prefix は英小文字・数字の後に - を付けた形にしてください（例 pi5-）');
    const dryRun = !!opt.dryRun;
    const maxDelete = opt.maxDelete === undefined ? 10 : Number(opt.maxDelete);
    if (!Number.isInteger(maxDelete) || maxDelete < 0) throw new Error('maxDelete は 0 以上の整数にしてください');
    const pingHours = opt.pingEveryHours === undefined ? 12 : Number(opt.pingEveryHours);
    if (!(pingHours >= 1 && pingHours <= 48)) throw new Error('pingEveryHours は 1〜48 にしてください');
    if (!file) throw new Error('ファイルがありません');
    const text = typeof file === 'string' ? file : await file.text();
    let data;
    try { data = JSON.parse(text); } catch (_) { throw new Error('読み込めないファイルです'); }
    if (!data || !Array.isArray(data.events)) throw new Error('予定表の書き出しファイルではありません');
    const state = await mirrorBlocked();
    if (state && !dryRun) throw new Error('写せません: ' + state);
    const meId = await getMeId();
    const KEYS = ['title', 'allDay', 'start', 'end', 'members', 'color', 'memo', 'repeat', 'reminders', 'exclude', 'of', 'occ', 'cancel'];
    const sig = (r) => JSON.stringify(KEYS.map((k) => (r[k] === undefined ? null : r[k])));
    const saved = await metaGet('mirrorMarks');
    const prev = saved && saved.prefix === prefix && saved.marks && typeof saved.marks === 'object' ? saved.marks : null; // null＝初回
    const marks = {};
    const out = {
      dryRun, prefix, state, firstRun: !prev, fileEvents: 0, added: 0, updated: 0, unchanged: 0, kept: 0, skipped: 0, membersAdded: 0,
      deleted: 0, deleteCandidates: 0, deleteLimit: 0, deleteBlocked: false, sent: false, dupes: [],
    };
    const writes = []; // 書く物（[store, rec]）。数え終わってから、まとめて書いて送る（writeBulk）
    const newMembers = new Set();
    // 家族: 無い人だけ足す（消した人・名前や色を直した人は戻さない）
    for (const m of Array.isArray(data.members) ? data.members : []) {
      if (!m || !isId(m.id) || m.id === meId || newMembers.has(m.id)) continue;
      if (await st.get('members', m.id)) continue;
      out.membersAdded++;
      if (dryRun) continue;
      newMembers.add(m.id);
      writes.push(['members', { id: m.id, name: clip(m.name, KEEP_NAME), color: hexColor(m.color, '#2f6db5'), birthday: m.birthday || null, deleted: false }]);
    }
    // 予定: 元（写し）の印を前回と比べ、変わった物だけ今の記録と比べて書く
    const all = await st.getAll('events');
    const byId = new Map(all.map((r) => [r.id, r]));
    const seen = new Set();
    const fileSigs = new Map(); // 題と始まり → 写しの予定（手で入れた二重を探す）
    for (const e of data.events) {
      if (!e || typeof e.id !== 'string' || !e.id.startsWith(prefix) || e.private || seen.has(e.id)) { out.skipped++; continue; }
      const rec = sanitizeEvent({ ...e, deleted: false, updatedBy: meId || '', hlc: H.format(1, 0, 'x') });
      if (!rec) { out.skipped++; continue; }
      seen.add(rec.id);
      out.fileEvents++;
      fileSigs.set(rec.title + '\u0000' + rec.start, rec);
      const s = sig(rec);
      const h = mirrorHash(s);
      const cur = byId.get(rec.id);
      if (cur && cur.private) { out.skipped++; continue; } // この端末の自分だけの予定（橋では作らない）は触らない
      marks[rec.id] = h;
      if (prev && prev[rec.id] === h) { out.kept++; continue; } // 元が前回と同じ: むす日の側がどうでも触らない
      const curClean = cur ? sanitizeEvent(cur) : null;
      if (curClean && !curClean.deleted && sig(curClean) === s) { out.unchanged++; continue; } // もう同じ: 印だけ
      if (curClean && !curClean.deleted) out.updated++; else out.added++;
      if (dryRun) continue;
      writes.push(['events', rec]);
    }
    // 元で消えた予定: 前回の印にあって今回の元に無い物（初回は、prefix の付く今の予定で元に無い物）
    const live = all.filter((r) => r.id.startsWith(prefix) && !r.deleted && !r.private);
    const goneIds = prev ? Object.keys(prev).filter((id) => !seen.has(id)) : live.filter((r) => !seen.has(r.id)).map((r) => r.id);
    const gone = goneIds.map((id) => byId.get(id)).filter((r) => r && r.id.startsWith(prefix) && !r.deleted && !r.private); // 今も生きている物だけ消す
    out.deleteCandidates = gone.length;
    out.deleteLimit = Math.min(maxDelete, Math.floor(live.length / 10));
    if (gone.length > out.deleteLimit && !opt.allowDelete) {
      out.deleteBlocked = true;
      if (prev) for (const r of gone) marks[r.id] = prev[r.id]; // 印は残す（次の回もまた候補になる）
    } else {
      for (const r of gone) {
        out.deleted++;
        if (dryRun) continue;
        const { conflict, lw, gc, hlc, dev, ...rest } = r;
        writes.push(['events', { ...rest, deleted: true, updatedBy: meId || '' }]);
      }
    }
    // 題と始まりが写しと同じで prefix の無い予定（家族が手で入れた二重の見込み）
    for (const r of all) {
      if (r.deleted || r.private || r.id.startsWith(prefix)) continue;
      const f = fileSigs.get(String(r.title ?? '') + '\u0000' + String(r.start ?? ''));
      if (f && out.dupes.length < 100) out.dupes.push({ id: r.id, title: r.title, start: r.start, mirrorId: f.id });
    }
    if (dryRun) return out;
    await metaUpd('mirror', (cur) => {
      const next = { prefix, pingEvery: pingHours * 3600 * 1000 };
      return cur && cur.prefix === next.prefix && cur.pingEvery === next.pingEvery ? undefined : next;
    });
    // 書いた物を手元に入れた後に印を覚える（送るのは控えから＝落ちても送り直す。前の回が控えに積む前に閉じた分も、ここで送る）
    if (await writeBulk(writes)) {
      out.sent = true;
      fire('change', { type: 'import' });
    }
    const next = { prefix, marks };
    if (!saved || JSON.stringify(saved) !== JSON.stringify(next)) await metaSet('mirrorMarks', next);
    return out;
  }

  /** opt.occurrence を付けると、この日だけ直した回の「上書きされました」の印を消す（版5） */
  async function dismissConflict(eventId, opt) {
    const rid = opt && opt.occurrence ? overrideId(eventId, opt.occurrence) : eventId;
    await st.update('events', rid, (cur) => (cur && cur.conflict ? { ...cur, conflict: null } : undefined));
    fire('change', { type: 'event', id: eventId });
    return true;
  }

  /** ウィジェット用: 今から先の予定（開始が早い順に最大 n 件）{ title, start（ISO の瞬間）, by } */
  async function upcoming(n = 5) {
    const t = now();
    const today = new Date(t);
    const from = today.getFullYear() + '-' + C.pad(today.getMonth() + 1) + '-' + C.pad(today.getDate());
    const names = {};
    for (const m of await st.getAll('members')) names[m.id] = m.name;
    const list = (await events(from, C.addDaysIso(from, 400)))
      .map((e) => ({ title: e.title || '（タイトルなし）', start: instantOf(e.start), by: names[e.updatedBy] || '' }))
      .filter((e) => Date.parse(e.start) >= t)
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    return list.slice(0, n);
  }

  /**
   * ウィジェット用の「予定表の写し」（2026-12-20・アプリのウィジェットが端末の中だけで描く元）。
   * 今日を含む月の前 12 か月〜先 12 か月の升目（日曜始まり・月曜始まりの両方の升目を覆う幅）を、日ごとでなく予定 1 件ずつに戻して渡す。
   *   { v: 1, today, from, to, members: [{id, name, color}],
   *     events: [{ id, title, date, end_date, start_time?, end_time?, color?, members, private?, birthday? }],
   *     holidays: { 'YYYY-MM-DD': 名前 }, rokuyo: { 'YYYY-MM-DD': 名前 } }
   * - 繰り返しの回・この日だけ直した回は id が「元の id~回の始まりの日」（重ならない）。複数日の予定は日をまたいでも 1 件（date〜end_date）。
   * - 誕生日は設定 showBirthdays（既定オン）がオンの時だけ、祝日は showHolidays・六曜は showRokuyo がオンの時だけ載せる（画面の設定と同じ）。
   * - 自分だけの予定は private: true で載せる（この端末の持ち主の物だけ。他の端末へは出ない）。メモ・リマインダー・コメント・写真・更新者は載せない。
   * - 件数は limit（既定 1500）と、文字数 maxChars（既定 10 万字＝橋の 1 通がアプリの受け口で詰まらない大きさ）まで。
   *   超える時の優先は、今月の升目の全部 → 近い範囲（前 1 か月〜先 3 か月）の「今日から先」を日付順 → 近い範囲の過ぎた物を今日に近い順 → その先の月 → その前の月（遠い月から落とす）。
   *   削った時は from・to を残った範囲へ縮める＝削った予定のある日（一部だけ削れた日も）は範囲の外（アプリは範囲の外の日を「読み込まれていません」と出し、
   *   予定が無い日と見分ける）。過去を落とした時は from を、未来を落とした時は to を縮める。
   */
  async function widgetFeed(opt = {}) {
    const limit = Number.isInteger(opt.limit) && opt.limit > 0 ? opt.limit : 1500;
    const maxChars = Number.isInteger(opt.maxChars) && opt.maxChars > 0 ? opt.maxChars : 100000;
    const t = opt.now != null ? opt.now : now();
    const d0 = new Date(t);
    const today = d0.getFullYear() + '-' + C.pad(d0.getMonth() + 1) + '-' + C.pad(d0.getDate());
    // 升目の幅: 12 か月前の升目の頭（日曜始まり・月曜始まりの早い方）〜 12 か月先の升目の終わり（遅い方）。月ごとの幅は android 側 core/Month.range と同じ
    const monthRange = (y, m) => {
      const first = C.dayNum(y + '-' + C.pad(m) + '-01');
      const dow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); // 0=日
      const sun = first - dow, mon = first - ((dow + 6) % 7);
      return [Math.min(sun, mon), Math.max(sun, mon) + 41];
    };
    const ym = (add) => { const d = new Date(d0.getFullYear(), d0.getMonth() + add, 1); return [d.getFullYear(), d.getMonth() + 1]; };
    const from = C.isoOf(monthRange(...ym(-12))[0]);
    const to = C.isoOf(monthRange(...ym(12))[1]);
    const [m0, m1] = monthRange(...ym(0)).map((n) => C.isoOf(n)); // 今月の升目（ウィジェットが最初に出す月）
    const nearFrom = C.isoOf(monthRange(...ym(-1))[0]), nearTo = C.isoOf(monthRange(...ym(3))[1]);

    const settings = await getSettings();
    const mem = await members();
    const out = [];
    const seen = new Map();
    for (const e of await events(from, to)) {
      const occ = e.occurrence || '';
      const key = e.id + '|' + occ;
      if (seen.has(key)) continue; // 複数日の予定は日ごとに 1 件ずつ来る＝最初の 1 件だけ
      const start = String(e.start), end = String(e.end || e.start);
      const rec = {
        id: occ ? e.id + '~' + occ : e.id, title: e.title || '（タイトルなし）', date: start.slice(0, 10), end_date: end.slice(0, 10),
        members: e.members || [],
      };
      if (!e.allDay) { rec.start_time = start.slice(11, 16) || '09:00'; rec.end_time = end.slice(11, 16) || null; }
      if (e.color) rec.color = e.color;
      if (e.private) rec.private = true;
      seen.set(key, true);
      out.push(rec);
    }
    const info = await days(from, to);
    const byId = new Map(mem.map((m) => [m.id, m]));
    if (settings.showBirthdays !== false) {
      for (const di of info) {
        for (const b of di.birthdays || []) {
          const m = byId.get(b.memberId);
          if (!m) continue;
          out.push({
            id: 'birthday~' + b.memberId + '~' + di.date, title: m.name + 'の誕生日' + (b.age != null ? '（' + b.age + '歳）' : ''),
            date: di.date, end_date: di.date, members: [b.memberId], birthday: true,
          });
        }
      }
    }
    // 件数・大きさの上限（今月の升目が一番先＝過ぎた日も欠けさせない。次に近い範囲・その中は今日から先を日付順、過ぎた物は今日に近い順。遠い月は後）
    const byDate = (x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0);
    const future = out.filter((r) => r.end_date >= today).sort(byDate);
    const past = out.filter((r) => r.end_date < today).sort((x, y) => (x.end_date < y.end_date ? 1 : x.end_date > y.end_date ? -1 : 0));
    const inMonth = (r) => r.date <= m1 && r.end_date >= m0;
    const ranked = [].concat(future.filter(inMonth), past.filter(inMonth),
      future.filter((r) => !inMonth(r) && r.date <= nearTo), past.filter((r) => !inMonth(r) && r.end_date >= nearFrom),
      future.filter((r) => r.date > nearTo), past.filter((r) => r.end_date < nearFrom));
    const holidays0 = {}, rokuyo0 = {};
    for (const di of info) {
      if (settings.showHolidays !== false && di.holiday) holidays0[di.date] = di.holiday;
      if (settings.showRokuyo !== false && di.rokuyo) rokuyo0[di.date] = di.rokuyo;
    }
    const build = (n) => {
      const picked = ranked.slice(0, n).sort(byDate);
      // 削った予定のある日は範囲の外へ（過去を落としたら from を・未来を落としたら to を縮める。一部だけ削れた日も外）
      let f = from, tt = to;
      for (const r of ranked.slice(n)) {
        if (r.end_date < today) { const nx = C.addDaysIso(r.end_date, 1); if (nx > f) f = nx; }
        else { const pv = C.addDaysIso(r.date, -1); if (pv < tt) tt = pv; }
      }
      const within = (m) => Object.fromEntries(Object.entries(m).filter(([d]) => d >= f && d <= tt));
      return {
        v: 1, today, from: f, to: tt,
        members: mem.map((m) => ({ id: m.id, name: m.name, color: m.color })),
        events: picked, holidays: within(holidays0), rokuyo: within(rokuyo0),
      };
    };
    let n = Math.min(limit, out.length);
    let feed = build(n);
    while (n > 0 && JSON.stringify(feed).length > maxChars) { // 大きすぎる時は、優先の低い物から 1 割ずつ減らす
      n = Math.floor(n * 0.9);
      feed = build(n);
    }
    return feed;
  }

  async function onOpen() {
    // 家族の作り直し・入り直しが途中で止まっていれば（頁が閉じた・落ちた）、続きから
    await dropOldInvites();
    if (await metaGet('famReset')) { try { await runFamilyReset(); } catch (e) { lastError = e; } }
    try { await resumeJoin(); } catch (e) { lastError = e; }
    if (!(await getGroup()) && !(await metaGet('join'))) return; // 組も、加わる途中も無ければ何もしない
    await ensureSubscription({ ask: false });
    await republishSelf();
    await sync({ open: true });
  }

  const noList = () => Promise.resolve([]);

  return {
    // Store の形
    isSetupDone, getSettings, setSettings, members, saveMember, events, saveEvent, deleteEvent, days,
    syncStatus, devices, createInvite, joinWithQr, approveJoin, cancelJoin, removeDevice, exportFile, importFile, mirrorImport,
    completeSetup, removeMember, setMe, dismissConflict, pendingJoins, acceptJoin, rejectJoin,
    recreateFamily, rejoinWithQr, // 版4
    alarms, // 版5: リマインダーの時刻の一覧
    renameDevice, // 2026-12-19: この端末の名前を付け直す
    suggestEvents, // 予定の入力の候補
    appInfo: () => Promise.resolve({ version: APP_VERSION, buildDate: BUILD_DATE }),
    checkUpdate: () => Promise.resolve({ latest: APP_VERSION, hasUpdate: false, url: '' }),
    comments: noList, addComment: noList, photos: noList,
    // 中身の入口
    receive, afterPush, onOpen, sync, ensureSubscription, upcoming, widgetFeed, idle, bg,
    // 試験・点検用
    _lastError: () => lastError,
    _ensureSelf: ensureSelf,
  };
}
