// page.js - 頁の側のつなぎ込み。engine に IndexedDB・送る道（TWA の橋か PC の送る係）・購読・サービスワーカーを渡して Store を作る。
import { b64u, unb64u } from './push-crypto.js';
import { createEngine, makeLocalLock } from './engine.js';
import { createIdbStorage } from './storage.js';
import { createPageTransport, helperStatusOf } from './transport.js';

const SW_URL = new URL('../sw.js', import.meta.url);
const PERMISSION_WAIT_MS = 20000;
const SYNC_INTERVAL_MS = 60 * 60 * 1000;
const JOIN_RETRY_MS = 65 * 1000;

function detectKind() {
  return /Android/i.test(navigator.userAgent || '') ? 'android' : 'pc';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let swReg = null;
async function registerSw() {
  if (swReg) return swReg;
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return null;
  swReg = navigator.serviceWorker.register(SW_URL, { type: 'module' }).then(async (reg) => {
    await Promise.race([navigator.serviceWorker.ready, sleep(8000)]);
    return reg;
  }).catch((e) => { console.warn('sw.js を登録できません', e); swReg = null; return null; });
  return swReg;
}

/** 通知の許可（ask の時だけ聞く）と、push の購読。できなければ null（画面は止めない） */
async function pageSubscribe(vapidPublicKey, { ask }) {
  if (!('PushManager' in window) || !('Notification' in window)) return null;
  const reg = await registerSw();
  if (!reg || !reg.pushManager) return null;
  let perm = Notification.permission;
  if (perm === 'default' && ask) {
    perm = await Promise.race([Notification.requestPermission().catch(() => 'denied'), sleep(PERMISSION_WAIT_MS).then(() => 'default')]);
  }
  if (perm !== 'granted') return null;
  const key = unb64u(vapidPublicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub) {
    const cur = sub.options && sub.options.applicationServerKey ? b64u(sub.options.applicationServerKey) : null;
    if (cur !== vapidPublicKey) { await sub.unsubscribe(); sub = null; }
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const j = sub.toJSON();
  return { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth };
}

/** 頁とサービスワーカーで共有する鍵（navigator.locks）。無い古いブラウザーでは頁の中だけの鍵に落とす（頁とサービスワーカーの順番は守られない） */
const localLock = makeLocalLock();
function webLock(name, fn) {
  return navigator.locks && navigator.locks.request ? navigator.locks.request(name, fn) : localLock(name, fn);
}

/** 今の購読を解約する（通知の許可の状態によらない）。家族を作り直す・入り直す時に、古い宛先（外した端末が知っている）を使えなくする */
async function pageUnsubscribe() {
  if (!('PushManager' in window)) return;
  const reg = await registerSw();
  if (!reg || !reg.pushManager) return;
  const sub = await reg.pushManager.getSubscription();
  if (sub) await sub.unsubscribe();
}

/** Store を作る。bridge = { getPort(), onPort(cb) }・emit(type, payload) は画面への知らせ */
export async function createPageStore({ bridge, emit }) {
  const storage = createIdbStorage();
  const transport = createPageTransport({ bridge });
  let widgetTimer = null;
  const engine = createEngine({
    storage, transport, kind: detectKind(), subscribe: pageSubscribe, unsubscribe: pageUnsubscribe, lock: webLock,
    emit(type, payload) {
      if (type === 'change') scheduleWidget();
      emit(type, payload);
    },
  });

  function scheduleWidget() {
    if (widgetTimer) return;
    widgetTimer = setTimeout(async () => {
      widgetTimer = null;
      try {
        if (bridge.getPort()) {
          // 古いアプリ向けの「今から先の5件」と、新しいアプリのウィジェットが描く予定表の写し。写しが作れなくても5件は渡す（アプリは写し無しで前の写しを消さない）
          const items = await engine.upcoming(5);
          let feed = null;
          try { feed = await engine.widgetFeed(); } catch (_) { /* 5件だけ渡す */ }
          transport.postWidget(items, feed);
        }
      } catch (_) { /* ウィジェットが古いだけ */ }
      try { await planAlarms(); } catch (_) { /* 次の機会に組み直す */ }
    }, 300);
  }

  // ---------- リマインダー（版5） ----------
  // アプリ（TWA）の中: 今から 30 日の一覧（最大 100 件）を橋でアプリへ渡し、アプリが AlarmManager で予約して鳴らす（頁が閉じていても・再起動の後も）。
  // それ以外（PC の Chrome・Edge、アプリでない Chrome）: 頁が開いている間だけ、次の 24 時間の分をタイマーで鳴らす（閉じている間は鳴らない）。
  // アプリの中かは、橋が一度でも開いた印（store.js の localStorage 'tsunagu-twa'）で見る＝橋が開く前に頁でも鳴らして二重にならないように。
  const PAGE_ALARM_SPAN = 24 * 3600 * 1000;
  let alarmTimers = [];
  const firedAlarms = new Set();
  const inApp = () => { try { return localStorage.getItem('tsunagu-twa') === '1'; } catch (_) { return false; } };
  async function planAlarms() {
    alarmTimers.forEach(clearTimeout);
    alarmTimers = [];
    const nowMs = Date.now();
    if (bridge.getPort()) {
      const list = await engine.alarms({ from: nowMs, to: nowMs + 30 * 24 * 3600 * 1000, limit: 100 });
      transport.postAlarms(list.map((a) => ({ key: a.key, at: Date.parse(a.at), title: a.title, text: a.when })));
      return;
    }
    if (inApp()) return; // アプリの中で橋がまだ開いていない: 予約はアプリが持っている
    for (const a of await engine.alarms({ from: nowMs, to: nowMs + PAGE_ALARM_SPAN, limit: 50 })) {
      if (firedAlarms.has(a.key)) continue;
      alarmTimers.push(setTimeout(() => ringInPage(a), Math.max(0, Date.parse(a.at) - Date.now())));
    }
  }
  async function ringInPage(a) {
    if (firedAlarms.has(a.key)) return;
    firedAlarms.add(a.key);
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const reg = await registerSw();
    const opts = { body: a.when, tag: 'remind-' + a.key, badge: new URL('icons/badge-96.png', location.href).href, icon: new URL('icons/icon-192.png', location.href).href, data: { url: './' } };
    try {
      if (reg && reg.showNotification) await reg.showNotification(a.title, opts);
      else new Notification(a.title, opts);
    } catch (_) { /* 出せない環境 */ }
  }
  // 時間がたって次の 24 時間に入った分を拾う（頁が後ろにあっても組み直す）
  setInterval(() => { planAlarms().catch(() => {}); }, 15 * 60 * 1000);
  if (bridge.onPort) bridge.onPort(() => scheduleWidget());

  // アプリのウィジェットの ↻（アプリから {type:'sync-now'}）: 頁を前に出さず・読み込み直さずに同期する。
  // 予定表の写しを先にすぐ渡し（同じ中身でも・アプリは受け取った時刻を進める＝ウィジェットの頭の時刻が新しくなる）、続けて確かめ合い。
  // 確かめ合いで予定が変われば、いつもの 'change' → scheduleWidget が新しい写しを渡す。
  transport.onSyncNow(async () => {
    try {
      const items = await engine.upcoming(5);
      let feed = null;
      try { feed = await engine.widgetFeed(); } catch (_) { /* 5件だけ渡す */ }
      transport.postWidget(items, feed, { force: true });
    } catch (_) { /* 次の機会に */ }
    engine.bg(engine.sync({ force: true }));
  });
  // 橋が死んだ・戻った: 画面が「アプリとのつながりが切れました」の案内を出す・消す（アプリの外では橋が無いので起きない）
  transport.onBridgeState((st) => emit('bridge', { dead: st === 'dead' }));

  // サービスワーカーが push を受けて反映した知らせ
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'tsunagu-push') engine.bg(engine.afterPush(e.data.result));
    });
  }
  // 通知の許可が後から変わった（最初の設定の「通知」の段で画面が許可を聞いた後など）→ 購読して他の端末へ知らせる
  try {
    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: 'notifications' }).then((st) => {
        st.onchange = () => engine.bg(engine.ensureSubscription({ ask: false }));
      }).catch(() => {});
    }
  } catch (_) { /* 対応していない版 */ }

  registerSw();
  // ウィジェットへ「今から先の5件」を渡す時（どれも橋が無ければ何もしない）:
  //   予定が変わった時・家族の変更を受けた時（engine の 'change'）・橋が開いた時（onPort）・頁を開いた時（下の scheduleWidget）・
  //   頁へ戻ってきた時・つながり直した時・1時間おき（時間がたって過ぎた予定を外し、次の予定を繰り上げるため）
  const open = () => { engine.bg(engine.onOpen()); scheduleWidget(); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) open(); });
  window.addEventListener('online', open);
  setInterval(() => { if (!document.hidden) { engine.bg(engine.sync()); scheduleWidget(); } }, SYNC_INTERVAL_MS);
  // 加わる途中で確認の数字がまだ来ない間は、申し込みを送り直す（1分に1回まで＝engine の JOIN_RETRY_GAP）
  setInterval(() => {
    if (!document.hidden) engine.bg(engine.syncStatus().then((s) => (s.joining === 'waiting' || s.joining === 'code' ? engine.sync() : null)));
  }, JOIN_RETRY_MS);
  open();
  scheduleWidget();

  // 画面が通知の許可を直接聞いた後に devices()/syncStatus() を呼ぶので、その時に購読の取りこぼしを拾う（組があって購読が無い時だけ）
  let lastSubCheck = 0;
  const lazySub = async () => {
    if (Date.now() - lastSubCheck < 5000 || !('Notification' in window) || Notification.permission !== 'granted') return;
    lastSubCheck = Date.now();
    const self = await engine._ensureSelf();
    if (!self.sub) await engine.ensureSubscription({ ask: false });
  };
  const store = { ...engine };
  store.devices = async () => { await lazySub().catch(() => {}); return engine.devices(); };
  store.syncStatus = async () => { await lazySub().catch(() => {}); return engine.syncStatus(); };
  /** 約束への足し（2026-12-19）: 送る道（アプリの橋・PC の送る係）の有無。recheck で送る係に聞き直す（入れた後に画面へ戻った時など） */
  store.helperStatus = async ({ recheck = false } = {}) => {
    if (!bridge.getPort() && (recheck || transport.state() === 'unknown')) await transport.probeHelper();
    const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    return helperStatusOf(transport.state(), { inApp: inApp(), platform });
  };
  // 送る道が無い PC では申し込みを送れない: 身元や予定を触る前に止める（画面は code を見て PC ヘルパーの案内を出す）
  // 続けて2回押しても、申し込みは1つだけにする（鍵が2組できると数字が出なくなる）
  let applying = null;
  for (const name of ['joinWithQr', 'rejoinWithQr']) {
    const apply = async (text) => {
      if ((await store.helperStatus({ recheck: true })).needed) {
        throw Object.assign(new Error('このパソコンから参加の申し込みを送れません。先に PC ヘルパーを入れてください'), { code: 'no-route' });
      }
      return engine[name](text);
    };
    store[name] = (text) => {
      if (!applying) applying = apply(text).finally(() => { applying = null; });
      return applying;
    };
  }
  // 設定のリマインダーの入り切り（notify.beforeEvent）で、予約し直す
  store.setSettings = async (patch) => { const r = await engine.setSettings(patch); scheduleWidget(); return r; };
  /** 約束への足し: 通知の許可を聞いて購読する（利用者の操作の中で呼ぶ）。戻り値は許可の状態 */
  store.requestNotifications = async () => {
    await engine.ensureSubscription({ ask: true });
    return 'Notification' in window ? Notification.permission : 'unsupported';
  };
  return store;
}
