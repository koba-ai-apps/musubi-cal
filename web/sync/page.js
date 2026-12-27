// page.js - 頁の側のつなぎ込み。engine に IndexedDB・送る道（TWA の橋か PC の送る係）・購読・サービスワーカーを渡して Store を作る。
import { b64u, unb64u } from './push-crypto.js';
import { APP_VERSION, createEngine, makeLocalLock } from './engine.js';
import { createIdbStorage } from './storage.js';
import { createPageTransport, helperStatusOf } from './transport.js';
import { createVersionWatch, refreshCache } from './version.js';

const SW_URL = new URL('../sw.js', import.meta.url);
const PERMISSION_WAIT_MS = 20000;
const SYNC_INTERVAL_MS = 60 * 60 * 1000;
const JOIN_RETRY_MS = 65 * 1000;
const BRIDGE_LATE_MS = 40 * 1000; // アプリは橋の頼み直しを約 30 秒まで続ける（Bridge.FINAL_MS）
const BACKUP_STORAGE_KEY = 'tsunagu.backup';
const BACKUP_AUTO_INTERVAL_MS = 20 * 60 * 60 * 1000;
const BACKUP_STALE_MS = 3 * 24 * 60 * 60 * 1000;
const BACKUP_RETRY_GAP_MS = 30 * 60 * 1000;
const APP_ALARM_LIMIT = 500; // Android の Alarms.MAX_ITEMS と同じ
const ALARM_TITLE_MAX = 100; // 通知に出る長さ。橋の1通（全件）が大きくなりすぎないように切る

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function loadBackupMeta() {
  try {
    const raw = localStorage.getItem(BACKUP_STORAGE_KEY);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (o && typeof o.hash === 'string' && typeof o.count === 'number') return { hash: o.hash, count: o.count };
  } catch (_) { /* 無視 */ }
  return null;
}

function saveBackupMeta(meta) {
  try {
    if (meta) localStorage.setItem(BACKUP_STORAGE_KEY, JSON.stringify({ hash: meta.hash, count: meta.count }));
    else localStorage.removeItem(BACKUP_STORAGE_KEY);
  } catch (_) { /* 無視 */ }
}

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
  // アプリ（TWA）の中: 今から 30 日の一覧（最大 500 件）を橋でアプリへ渡し、アプリが AlarmManager で予約して鳴らす（頁が閉じていても・再起動の後も）。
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
      const list = await engine.alarms({ from: nowMs, to: nowMs + 30 * 24 * 3600 * 1000, limit: APP_ALARM_LIMIT });
      const clip = (s) => (s.length > ALARM_TITLE_MAX ? Array.from(s).slice(0, ALARM_TITLE_MAX).join('') : s);
      transport.postAlarms(list.map((a) => ({ key: a.key, at: Date.parse(a.at), title: clip(a.title), text: a.when })));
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

  // ---------- 自動バックアップ（Android のアプリだけ・2026-12-24） ----------
  let rawBackup = null;        // アプリから受けた最後の backup-state（古いアプリ・アプリの外は null のまま）
  let autoCheckOnState = false; // 橋が開いた直後の backup-state で自動バックアップの判定をする印
  let backupInFlight = false;
  let pendingBackupMeta = null; // 送り始めた中身の { hash, count, prevAt }（at が進んだ時に localStorage を更新する）
  let autoRunning = false;
  let autoSentAt = 0;          // 自動で渡して、まだ書けたと分かっていない時刻（失敗が続く間、前に出すたびには渡し直さない）

  async function exportBackupSnapshot() {
    const res = await engine.exportFile();
    const text = await res.blob.text();
    const parsed = JSON.parse(text);
    const count = Array.isArray(parsed.events) ? parsed.events.length : 0;
    const { exportedAt: _, ...withoutTime } = parsed;
    const hash = await sha256Hex(JSON.stringify(withoutTime));
    return { text, hash, count };
  }

  async function sendBackupSnapshot(snap, { auto = false } = {}) {
    if (backupInFlight) throw new Error('バックアップを実行中です');
    backupInFlight = true;
    pendingBackupMeta = { hash: snap.hash, count: snap.count, prevAt: rawBackup ? rawBackup.at : 0 };
    try {
      await transport.sendBackup(snap.text, { hash: snap.hash, auto });
    } catch (e) {
      pendingBackupMeta = null;
      throw e;
    } finally {
      backupInFlight = false;
    }
  }

  // 前に書けた時の件数とハッシュ。アプリが覚えていればそれ（サイトのデータが消えても残る）・古いアプリは頁の控え
  function lastBackupMeta(st) {
    return st.count > 0 ? { hash: st.hash, count: st.count } : loadBackupMeta();
  }

  async function maybeAutoBackup() {
    if (autoRunning || !rawBackup || !rawBackup.on || rawBackup.busy || backupInFlight || !bridge.getPort()) return;
    if (rawBackup.at > 0 && Date.now() - rawBackup.at <= BACKUP_AUTO_INTERVAL_MS) return;
    if (autoSentAt && Date.now() - autoSentAt < BACKUP_RETRY_GAP_MS) return;
    autoRunning = true;
    try {
      const snap = await exportBackupSnapshot();
      if (snap.count === 0) return;
      const meta = lastBackupMeta(rawBackup);
      // 最後が失敗なら、中身が同じでも書き直す（保存先のファイルが壊れているかもしれない）
      if (meta && meta.hash === snap.hash && !rawBackup.failedAt) return;
      if (meta && meta.count > 0 && snap.count * 2 < meta.count) {
        emit('change', { type: 'backup' });
        return;
      }
      autoSentAt = Date.now();
      await sendBackupSnapshot(snap, { auto: true });
    } catch (_) {
      autoSentAt = 0; // 渡し切れていない: 次の機会にすぐ渡し直す
      // 自動バックアップの失敗は画面を止めない
    } finally {
      autoRunning = false;
    }
  }

  transport.onBackupState((st) => {
    const prev = rawBackup;
    const prevAt = prev ? prev.at : 0;
    const prevFailedAt = prev ? prev.failedAt : 0;
    if (st.on && st.at > prevAt) {
      autoSentAt = 0;
      if (pendingBackupMeta && st.at > pendingBackupMeta.prevAt) {
        saveBackupMeta({ hash: pendingBackupMeta.hash, count: pendingBackupMeta.count });
        pendingBackupMeta = null;
      }
    } else if (!st.on || (prev && prev.on && st.on && st.at === 0 && prev.at > 0)) {
      // 保存先をやめた・別の新しいファイルへ切り替えた: 前の控えを消す
      saveBackupMeta(null);
      pendingBackupMeta = null;
    } else if (!st.busy && st.failedAt > 0 && st.failedAt > prevFailedAt) {
      pendingBackupMeta = null;
    }
    const changed = !prev || prev.on !== st.on || prev.name !== st.name
      || prev.at !== st.at || prev.failedAt !== st.failedAt || prev.busy !== st.busy;
    rawBackup = st;
    if (changed) emit('change', { type: 'backup' });
    // 保存先を選んだ（替えた）直後: 最初の1回をすぐ保存する（失敗した後は、次に開いた時まで繰り返さない）。
    // 書き込み中に替えた時は、その書き込みが終わってから（prev.busy）
    const freshTarget = st.on && !st.at && !st.failedAt && !st.busy && !(prev && prev.on && !prev.at && !prev.busy && prev.name === st.name);
    if (freshTarget) autoSentAt = 0;
    // 開いた・前に出した時の判定は、書き込み中なら終わるまで待つ
    if ((autoCheckOnState && !st.busy) || freshTarget) {
      autoCheckOnState = false;
      maybeAutoBackup();
    }
  });

  function askBackupOnPort() {
    if (!bridge.getPort()) return;
    autoCheckOnState = true;
    transport.requestBackupState();
  }
  if (bridge.onPort) {
    bridge.onPort(() => {
      scheduleWidget();
      askBackupOnPort();
    });
  }
  if (bridge.getPort()) askBackupOnPort();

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
  // 頁だけ読み込み直された・アプリが止められていた: 橋が一度も開かない時も、同じ案内を出す（変更を送れないまま黙らない）
  if (inApp() && !bridge.getPort()) {
    const late = () => {
      if (bridge.getPort()) return;
      if (!document.hidden) { emit('bridge', { dead: true }); return; }
      // 裏にいる間は橋が開かないだけの事がある: 前に出てから数え直す
      document.addEventListener('visibilitychange', () => setTimeout(late, BRIDGE_LATE_MS), { once: true });
    };
    setTimeout(late, BRIDGE_LATE_MS);
    if (bridge.onPort) bridge.onPort(() => emit('bridge', { dead: false }));
  }

  // 新しい版（2026-12-27）: 頁は開いたままだと古いまま動き続けるので、戻ってきた時・つながり直した時・1時間おきに見に行き、
  // あれば画面へ知らせる（読み込み直すのは画面＝入力の途中では読み込み直さない）
  const versionWatch = createVersionWatch({
    current: APP_VERSION,
    async readText() {
      const r = await fetch(new URL('./engine.js', import.meta.url), { cache: 'no-cache' });
      if (!r.ok) throw new Error('engine.js ' + r.status);
      return r.text();
    },
  });
  const lookForUpdate = () => { versionWatch.check().then((latest) => { if (latest) emit('update', { latest }); }).catch(() => { /* つながっていない: 次の機会に */ }); };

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
  const open = () => { engine.bg(engine.onOpen()); scheduleWidget(); askBackupOnPort(); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { open(); lookForUpdate(); } });
  window.addEventListener('online', () => { open(); if (!document.hidden) lookForUpdate(); });
  setInterval(() => { if (!document.hidden) { engine.bg(engine.sync()); scheduleWidget(); maybeAutoBackup(); lookForUpdate(); } }, SYNC_INTERVAL_MS);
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
  /** 設定の「新しいバージョンを確認」。取れない時は例外（「最新です」と言わない） */
  store.checkUpdate = async () => {
    const latest = await versionWatch.check({ force: true });
    if (latest) emit('update', { latest });
    return { latest: latest || APP_VERSION, hasUpdate: !!latest, url: '' };
  };
  /** 約束への足し（2026-12-27）: 新しい版へ入れ替える（部品を取り直してから読み込み直す）。取り直せなければ例外で、今の画面のまま。
   *  still() が false を返せば（取り直す間に触り始めた）読み込み直さない。戻り値: 読み込み直したか */
  store.applyUpdate = async ({ still = () => true } = {}) => {
    const own = new URL('../', import.meta.url).href;
    const urls = performance.getEntriesByType('resource').map((x) => x.name).filter((u) => u.startsWith(own) && /\.(js|css)$/.test(u));
    await refreshCache({ urls, fetchImpl: (u, o) => fetch(u, o) });
    if (!still()) return false;
    location.reload();
    return true;
  };
  /** 約束への足し（2026-12-27）: アプリを開き直す住所（利用者が押した時に使う）。アプリの外・分からない時は ''。
   *  パッケージ名は、この置き場の公認のアプリの一覧（assetlinks.json）から読む（組みごとに名前が違う） */
  store.appOpenUrl = async () => {
    if (!inApp()) return '';
    try {
      const r = await fetch('/.well-known/assetlinks.json');
      const names = [...new Set((await r.json()).map((x) => x && x.target && x.target.package_name))]
        .filter((n) => typeof n === 'string' && /^[\w.]+$/.test(n) && /(^|\.)(musubi|tsunagu)$/.test(n));
      if (names.length !== 1) return '';
      const u = new URL('../', import.meta.url);
      return `intent://${u.host}${u.pathname}#Intent;scheme=https;package=${names[0]};end`;
    } catch (_) { return ''; }
  };
  // 設定のリマインダーの入り切り（notify.beforeEvent）で、予約し直す
  store.setSettings = async (patch) => { const r = await engine.setSettings(patch); scheduleWidget(); return r; };
  /** 約束への足し: 通知の許可を聞いて購読する（利用者の操作の中で呼ぶ）。戻り値は許可の状態 */
  store.requestNotifications = async () => {
    await engine.ensureSubscription({ ask: true });
    return 'Notification' in window ? Notification.permission : 'unsupported';
  };
  /** 約束への足し（2026-12-24・1.0.17）: Android アプリからの自動バックアップの状態。アプリの外・古いアプリは null */
  store.backupStatus = async () => {
    const cur = rawBackup; // 数えている間に状態が替わっても、混ぜて答えない（替わった分は change で読み直す）
    if (!cur) return null;
    if (!cur.on) {
      return { on: false, name: '', at: 0, failedAt: 0, busy: false, stale: false, shrunk: false };
    }
    const snap = await exportBackupSnapshot();
    const meta = lastBackupMeta(cur);
    const dirty = meta ? snap.hash !== meta.hash : snap.count > 0;
    const stale = cur.at > 0 && Date.now() - cur.at > BACKUP_STALE_MS && dirty;
    const shrunk = !!(meta && meta.count > 0 && snap.count * 2 < meta.count);
    return {
      on: true,
      name: cur.name,
      at: cur.at,
      failedAt: cur.failedAt,
      busy: !!(cur.busy || backupInFlight),
      stale,
      shrunk,
    };
  };
  /** ファイル選択を開く使い捨ての URL を用意する */
  store.backupPickUrl = async () => {
    const key = await transport.requestBackupKey();
    if (!key || !/^[0-9a-fA-F]{16,128}$/.test(key)) return '';
    return 'intent://pick?k=' + encodeURIComponent(key) + '#Intent;scheme=musubi-backup;end';
  };
  /** 今すぐ書き出してアプリへ渡す。予定が 0 件なら Error */
  store.backupNow = async () => {
    const snap = await exportBackupSnapshot();
    if (snap.count === 0) throw new Error('予定がないため、バックアップしませんでした');
    if (!rawBackup || !rawBackup.on) throw new Error('保存先が設定されていません');
    await sendBackupSnapshot(snap);
    transport.requestBackupState();
    return true;
  };
  /** 自動バックアップをやめる（保存先のファイル自体は消さない） */
  store.backupOff = async () => {
    pendingBackupMeta = null;
    saveBackupMeta(null);
    transport.postBackupOff();
    return true;
  };
  return store;
}
