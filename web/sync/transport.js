// transport.js - 送る道（頁だけが使う。サービスワーカーからは送らない）
//   1. TWA の橋（port）があれば、{type:'send', reqId, endpoint, headers, bodyBase64} を port でアプリへ渡し、返事 {type:'result', ok, status} を待つ
//   2. 無ければ PC の送る係 http://127.0.0.1:8793/send（/hello で居るか確かめる）
//   3. どちらも無ければ送れない（例外）。呼び手は変更の控えに残し、syncStatus を offline にする
// bridge = { getPort() → port | null, onPort?(cb) }（頁の読み込みの最初に store.js が window の message を受けて作る）
// 死んだ橋: アプリを入れ直す（更新する）と、Chrome は頁を読み込み直さずに使い回し、頁は前のアプリの port を持ったまま（返事が来ない）。
//   返事が来ないまま待ち切った port は「死んだ」と覚え、以後その port へは送らずすぐ例外（呼び手は送り待ちに残す）。
//   新しい port が来たら（アプリの橋が開き直した）、古い port の待ちを止め、onReady の呼び手（engine）が送り待ちをすぐ送る。
//   死んだと覚えた port から遅れて返事が来たら、生きていた（また使う）。アプリが一時的に遅いだけの時のため、死んだ port にも
//   deadRecheckMs（既定 60 秒）ごとに1通だけ通して確かめる（返事が来れば生き返り、onReady で送り待ちを送る）。
//   ウィジェット・リマインダーの一覧も、アプリの受け取りの返事（widget-ok・alarms-ok）が ackTimeoutMs（既定 10 秒）来なければ
//   その port を死んだと覚える（送る物が無くても早く見切る・2026-12-18 試験機 で一覧が死んだ port へ渡って届かず通知が出なかった）。
//   受け取りの返事が来ていないリマインダーの一覧は覚えておき、橋が戻った時（新しい port・死んだ port の生き返り）に必ず渡し直す。
//   アプリから来る {type:'sync-now'}（ウィジェットの ↻・2026-12-21）: 頁を前に出さず読み込み直さずに同期させたい時の頼み。onSyncNow の呼び手が、確かめ合いと写しの送り直しをする。
//     受け取り口は橋が開いた時（新しい port）に付ける（何かを送る前でも受ける）。この頼みを知らない古い頁は黙って捨てる＝アプリは10秒来なければ頁を開き直す道へ落ちる。
//   橋の死活は onBridgeState(cb) で知らせる（'dead'＝返事が来ないまま見切った・'alive'＝新しい port か死んだ port からの返事）。画面は「アプリとのつながりが切れました」の案内に使う。
export const HELPER_URL = 'http://127.0.0.1:8793';
// PC の送る係の入れる係（Windows の exe）の置き場: 公開リポジトリの Releases の最新版（版ごとに同じ名前で置く）
export const HELPER_DOWNLOAD_URL = 'https://github.com/koba-ai-apps/musubi-cal/releases/latest/download/musubi-helper-windows-x64.exe';

/**
 * 送る道の有無を画面向けにそろえる（Store.helperStatus の中身）。state は transport.state()。
 * → { route: 'app'|'pc'|'none'|'unknown', needed（送る係を入れる案内を出す）, windows, downloadUrl（Windows の時だけ・ほかは ''） }
 * アプリ（TWA）の中は橋がまだ開いていなくても案内しない（inApp）。
 */
export function helperStatusOf(state, { inApp = false, platform = '' } = {}) {
  const route = state === 'twa' ? 'app' : state === 'helper' ? 'pc' : state === 'none' ? 'none' : 'unknown';
  const windows = /^win/i.test(String(platform));
  return { route, needed: !inApp && route === 'none', windows, downloadUrl: windows ? HELPER_DOWNLOAD_URL : '' };
}
const APP_TIMEOUT_MS = 30000;
const HELPER_TIMEOUT_MS = 60000; // ブラウザが「ローカルネットワークへのアクセス」の許可を聞く間も待つ
const HELPER_RECHECK_MS = 60000;
const DEAD_RECHECK_MS = 60000;
const ACK_TIMEOUT_MS = 10000;
const WIDGET_SAME_MS = 30 * 60 * 1000; // 同じ中身のウィジェットの写しを、同じ橋へ送り直すまでの間（アプリが取りこぼした時の保険）
const BACKUP_CHUNK_SIZE = 100000;
const BACKUP_TIMEOUT_MS = 20000;
const BACKUP_KEY_TIMEOUT_MS = 10000;

/** text を size 字までに分ける。絵文字などのサロゲートペアは割らない（片割れはアプリで UTF-8 にすると ? になる） */
function splitChunks(text, size) {
  const out = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + size, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && end - start > 1 && last >= 0xd800 && last <= 0xdbff) end--;
    out.push(text.slice(start, end));
    start = end;
  }
  return out.length ? out : [''];
}

export function createPageTransport({ bridge, fetchImpl, helperUrl = HELPER_URL, appTimeoutMs = APP_TIMEOUT_MS, deadRecheckMs = DEAD_RECHECK_MS, ackTimeoutMs = ACK_TIMEOUT_MS } = {}) {
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  let seq = 0;
  let backupSeq = 0;
  const pending = new Map();
  let hooked = null;
  let deadPort = null; // 返事が来ないまま待ち切った port（アプリの前の版の橋）
  let deadAt = 0;      // 死んだと覚えた時刻・最後に確かめの1通を通した時刻
  const readyCbs = [];
  const syncNowCbs = [];
  const stateCbs = [];
  const backupStateCbs = [];
  const backupKeyWaiters = [];
  let backupSending = false;
  let backupWait = null; // 今の分割送信で backup-next を待っている 1 件: { port, id, i, resolve, reject, timer }
  const tell = (st) => stateCbs.slice().forEach((cb) => { try { cb(st); } catch (_) { /* 呼び手の例外で止めない */ } });
  let lastWidget = null;    // アプリが受け取った（widget-ok の返事が来た）最後のウィジェットの中身（{port, key, at}）・同じ中身を続けて送らない
  let sentWidget = null;    // 渡したが、受け取りの返事がまだ来ていない中身（返事が来たら lastWidget になる）
  let alarmsMsg = null;     // 受け取りの返事（alarms-ok）がまだ来ていないリマインダーの一覧（橋が戻ったら渡し直す）
  const acks = new Map();   // port へ渡して受け取りの返事を待っている物: type（'widget-ok'|'alarms-ok'）→ { port, timer }
  const ready = () => {
    resendAlarms();
    readyCbs.slice().forEach((cb) => { try { cb(); } catch (_) { /* 呼び手の例外で止めない */ } });
  };
  function dropBackupWait(match, reason) {
    if (!backupWait || !match(backupWait.port)) return;
    const w = backupWait;
    backupWait = null;
    clearTimeout(w.timer);
    w.reject(new Error(reason));
  }
  function dropBackupKeys(match) {
    for (let idx = backupKeyWaiters.length - 1; idx >= 0; idx--) {
      if (!match(backupKeyWaiters[idx].port)) continue;
      const w = backupKeyWaiters.splice(idx, 1)[0];
      clearTimeout(w.timer);
      w.resolve(null);
    }
  }
  function markDead(port) {
    if (lastWidget && lastWidget.port === port) lastWidget = null; // 死んだ橋に渡した記録は、生き返っても使わない（送り直す）
    if (sentWidget && sentWidget.port === port) sentWidget = null;
    dropBackupWait((p) => p === port, 'アプリから返事がありません');
    dropBackupKeys((p) => p === port);
    if (bridge.getPort() === port && deadPort !== port) { deadPort = port; deadAt = Date.now(); tell('dead'); }
  }
  // 受け取りの返事を待つ（来なければ port を死んだと覚える）。同じ種類は最後の1つだけ待つ
  function expectAck(port, type) {
    const old = acks.get(type);
    if (old && old.port === port) return; // 前の分の待ちがまだ動いている（それで見切れる）
    if (old) clearTimeout(old.timer);
    acks.set(type, { port, timer: setTimeout(() => { acks.delete(type); markDead(port); }, ackTimeoutMs) });
  }
  function gotAck(type) {
    const a = acks.get(type);
    if (a) { clearTimeout(a.timer); acks.delete(type); }
  }
  // 返事の来ていないリマインダーの一覧を、今の port へ渡し直す（死んだ port へは渡さない）
  function resendAlarms() {
    const port = bridge && bridge.getPort();
    if (!alarmsMsg || !port || port === deadPort) return;
    postTo(port, alarmsMsg, 'alarms-ok');
  }
  function postTo(port, msg, ackType) {
    hook(port);
    try { port.postMessage(msg); } catch (_) { return false; }
    expectAck(port, ackType);
    return true;
  }
  let helperState = 'unknown'; // 'unknown' | 'ok' | 'none'
  let helperAt = 0;
  let probing = null;

  // 新しい port が来た: 古い port で待っている送りは止める（新しい橋で送り直される）・死んだ印を外す・呼び手へ知らせる
  if (bridge && bridge.onPort) {
    bridge.onPort((port) => {
      for (const [reqId, p] of [...pending]) {
        if (p.port === port) continue;
        pending.delete(reqId);
        clearTimeout(p.timer);
        p.reject(new Error('アプリとの橋がつなぎ直されました'));
      }
      for (const [type, a] of [...acks]) if (a.port !== port) { clearTimeout(a.timer); acks.delete(type); }
      dropBackupWait((p) => p !== port, 'アプリとの橋がつなぎ直されました');
      dropBackupKeys((p) => p !== port);
      const wasDead = deadPort !== null;
      if (deadPort !== port) deadPort = null;
      hook(port);          // アプリからの頼み（sync-now）を、何かを送る前でも受けられるように
      if (wasDead && deadPort === null) tell('alive');
      ready();
    });
    const p0 = bridge.getPort();
    if (p0) hook(p0);      // 頁の読み込みの最初に、橋がもう開いていた時
  }

  function hook(port) {
    if (hooked === port) return;
    hooked = port;
    port.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch (_) { return; }
      const revived = deadPort === port;
      if (revived) { deadPort = null; tell('alive'); } // 返事が来た＝生きている
      if (msg && msg.type === 'sync-now') syncNowCbs.slice().forEach((cb) => { try { cb(); } catch (_) { /* 呼び手の例外で止めない */ } });
      if (msg && msg.type === 'alarms-ok') { gotAck('alarms-ok'); alarmsMsg = null; }
      if (msg && msg.type === 'widget-ok') {
        gotAck('widget-ok');
        if (sentWidget && sentWidget.port === port) { lastWidget = sentWidget; sentWidget = null; } // アプリが受け取った中身だけ「送った」と覚える
      }
      const isCurrentPort = !bridge || bridge.getPort() === port;
      if (isCurrentPort && msg && msg.type === 'backup-state') {
        const st = {
          on: !!msg.on,
          name: typeof msg.name === 'string' ? msg.name : '',
          at: Number(msg.at) || 0,
          failedAt: Number(msg.failedAt) || 0,
          busy: !!msg.busy,
          count: Number(msg.count) || 0, // 前に書けた時の件数とハッシュ（古いアプリには無い）
          hash: typeof msg.hash === 'string' ? msg.hash : '',
        };
        backupStateCbs.slice().forEach((cb) => { try { cb(st); } catch (_) { /* 呼び手の例外で止めない */ } });
      }
      if (isCurrentPort && msg && msg.type === 'backup-key' && typeof msg.key === 'string') {
        for (let idx = backupKeyWaiters.length - 1; idx >= 0; idx--) {
          const w = backupKeyWaiters[idx];
          if (w.port !== port) continue;
          backupKeyWaiters.splice(idx, 1);
          clearTimeout(w.timer);
          w.resolve(msg.key);
        }
      }
      if (msg && msg.type === 'backup-next' && backupWait
        && backupWait.port === port && msg.id === backupWait.id && msg.i === backupWait.i) {
        const w = backupWait;
        backupWait = null;
        clearTimeout(w.timer);
        w.resolve();
      }
      if (msg && msg.type === 'result' && pending.has(msg.reqId)) {
        const p = pending.get(msg.reqId);
        pending.delete(msg.reqId);
        clearTimeout(p.timer);
        p.resolve(msg);
      }
      if (revived) ready(); // 一時的に遅かっただけ: 送り待ちを送ってもらう
    };
  }

  function callApp(port, req) {
    hook(port);
    return new Promise((resolve, reject) => {
      const reqId = 'r' + (++seq);
      const timer = setTimeout(() => {
        pending.delete(reqId);
        markDead(port);
        reject(new Error('アプリから返事がありません'));
      }, appTimeoutMs);
      pending.set(reqId, { resolve, reject, timer, port });
      port.postMessage(JSON.stringify({ type: 'send', ...req, reqId }));
    });
  }

  async function helperFetch(path, init = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), HELPER_TIMEOUT_MS);
    try { return await doFetch(helperUrl + path, { ...init, signal: ctl.signal, cache: 'no-store' }); } finally { clearTimeout(timer); }
  }

  async function probeHelper() {
    if (!doFetch) { helperState = 'none'; return; }
    if (probing) return probing;
    probing = (async () => {
      try {
        const r = await helperFetch('/hello');
        helperState = r.ok ? 'ok' : 'none';
      } catch (_) { helperState = 'none'; }
      helperAt = Date.now();
    })().finally(() => { probing = null; });
    return probing;
  }

  return {
    /** 'twa' | 'helper' | 'none' | 'unknown'（送る道を試す前） */
    state() {
      const port = bridge && bridge.getPort();
      if (port) return port === deadPort ? 'none' : 'twa';
      if (helperState === 'ok') return 'helper';
      if (helperState === 'none') return 'none';
      return 'unknown';
    },
    async send(req) {
      const port = bridge && bridge.getPort();
      if (port) {
        // 死んだ橋へは送らない（毎回 30 秒待たない）。アプリの橋が開き直して新しい port が来るまで、呼び手が送り待ちに残す
        // ただし deadRecheckMs ごとに1通だけ通して、生きているか確かめる
        if (port === deadPort) {
          if (Date.now() - deadAt < deadRecheckMs) throw new Error('アプリとの橋が切れています（つなぎ直しを待っています）');
          deadAt = Date.now();
        }
        const r = await callApp(port, req);
        return { ok: !!r.ok, status: Number(r.status) || 0 };
      }
      if (helperState !== 'ok' && (helperState === 'unknown' || Date.now() - helperAt > HELPER_RECHECK_MS)) await probeHelper();
      if (helperState !== 'ok') throw new Error('送る道がありません（アプリの中でも、PC の送る係もありません）');
      try {
        const r = await helperFetch('/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req) });
        const j = await r.json();
        return { ok: !!j.ok, status: Number(j.status) || 0 };
      } catch (e) {
        helperState = 'unknown';
        throw e;
      }
    },
    /**
     * ウィジェットへ渡す（橋がある時だけ）。{type:'widget', v:2, items, feed?, at}
     *   items … 今から先の5件（前の版のアプリのウィジェットが読む形・新しいアプリは feed が無い時だけ使う）
     *   feed … 予定表の写し（engine.widgetFeed の戻り・v:1）。作れなかった時は渡さない（アプリは前の写しを残す）
     * 中身が、アプリが受け取った（widget-ok の返事が来た）前の物と同じ（at を除く）で、同じ橋へ 30 分以内なら渡さない（編集や画面の行き来のたびに大きな写しを送らない）。
     */
    postWidget(items, feed, { force = false } = {}) {
      const port = bridge && bridge.getPort();
      if (!port || port === deadPort) return false;
      const body = { type: 'widget', v: 2, items, ...(feed ? { feed } : {}) };
      const key = JSON.stringify(body);
      // force＝アプリから同期を頼まれた時（sync-now）: 同じ中身でも送る（アプリは受け取った時刻を進める＝頭の時刻が新しくなる）
      if (!force && lastWidget && lastWidget.port === port && lastWidget.key === key && Date.now() - lastWidget.at < WIDGET_SAME_MS) return true;
      const ok = postTo(port, JSON.stringify({ ...body, at: new Date().toISOString() }), 'widget-ok');
      if (ok) sentWidget = { port, key, at: Date.now() };
      return ok;
    },
    /**
     * アプリへリマインダーの一覧を渡す（橋がある時だけ・版5）。items = [{key, at（ミリ秒）, title, text}]。アプリが AlarmManager で予約する。
     * 受け取りの返事（alarms-ok）が来るまで覚えておき、橋が死んでいれば戻った時に渡し直す（false＝今は渡せていない）
     */
    postAlarms(items) {
      alarmsMsg = JSON.stringify({ type: 'alarms', items, at: new Date().toISOString() });
      const port = bridge && bridge.getPort();
      if (!port) return false;
      if (port === deadPort) {
        // 死んだ port へは渡さない。ただし送る時と同じく deadRecheckMs ごとに1通だけ通して確かめる（返事が来れば生き返る）
        if (Date.now() - deadAt < deadRecheckMs) return false;
        deadAt = Date.now();
      }
      return postTo(port, alarmsMsg, 'alarms-ok');
    },
    /** アプリへ自動バックアップの状態を聞く（古いアプリは何も返さないので死活の見切りはしない） */
    requestBackupState() {
      const port = bridge && bridge.getPort();
      if (!port || port === deadPort) return false;
      hook(port);
      try { port.postMessage(JSON.stringify({ type: 'backup-state' })); return true; } catch (_) { return false; }
    },
    /** 保存先選択を開くための使い捨て番号を聞く（来なければ null） */
    requestBackupKey() {
      const port = bridge && bridge.getPort();
      if (!port || port === deadPort) return Promise.resolve(null);
      hook(port);
      return new Promise((resolve) => {
        const waiter = { port, resolve, timer: null };
        waiter.timer = setTimeout(() => {
          const idx = backupKeyWaiters.indexOf(waiter);
          if (idx >= 0) backupKeyWaiters.splice(idx, 1);
          resolve(null);
        }, BACKUP_KEY_TIMEOUT_MS);
        backupKeyWaiters.push(waiter);
        try {
          port.postMessage(JSON.stringify({ type: 'backup-key' }));
        } catch (_) {
          const idx = backupKeyWaiters.indexOf(waiter);
          if (idx >= 0) backupKeyWaiters.splice(idx, 1);
          clearTimeout(waiter.timer);
          resolve(null);
        }
      });
    },
    /** 自動バックアップをやめる（アプリへ backup-off を送る） */
    postBackupOff() {
      const port = bridge && bridge.getPort();
      if (!port || port === deadPort) return false;
      hook(port);
      try { port.postMessage(JSON.stringify({ type: 'backup-off' })); return true; } catch (_) { return false; }
    },
    /**
     * 書き出しの JSON を 10 万字ずつ分けて順に送る（backup-next を待って次を送る・1 つの分に 20 秒で時間切れ）。
     * hash は中身のハッシュ（アプリが件数と一緒に覚える）。auto は自動の書き込み（件数が半分未満ならアプリも書かない）。古いアプリはどちらも見ない
     */
    async sendBackup(text, { chunkSize = BACKUP_CHUNK_SIZE, timeoutMs = BACKUP_TIMEOUT_MS, hash = '', auto = false } = {}) {
      const port = bridge && bridge.getPort();
      if (!port || port === deadPort) throw new Error('アプリとつながっていないため、バックアップできません');
      if (backupSending) throw new Error('バックアップを実行中です');
      hook(port);
      backupSending = true;
      const parts = splitChunks(String(text), chunkSize);
      const n = parts.length;
      const id = 'b' + (++backupSeq) + '-' + Date.now().toString(36);
      try {
        for (let i = 0; i < n; i++) {
          if (!bridge || bridge.getPort() !== port || port === deadPort) {
            throw new Error('アプリとの橋が切れました');
          }
          const data = parts[i];
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              if (backupWait && backupWait.id === id && backupWait.i === i) backupWait = null;
              reject(new Error('バックアップの送信が時間切れになりました'));
            }, timeoutMs);
            backupWait = { port, id, i, resolve, reject, timer };
            try {
              port.postMessage(JSON.stringify({ type: 'backup', id, i, n, data, ...(hash ? { hash } : {}), ...(auto ? { auto: true } : {}) }));
            } catch (e) {
              backupWait = null;
              clearTimeout(timer);
              reject(e);
            }
          });
        }
      } finally {
        if (backupWait && backupWait.id === id) {
          clearTimeout(backupWait.timer);
          backupWait = null;
        }
        backupSending = false;
      }
    },
    /** アプリから {type:'backup-state', ...} が届いた時に呼ぶ */
    onBackupState(cb) { backupStateCbs.push(cb); },
    /** アプリの橋が（開き直して）使えるようになった時に呼ぶ（engine が送り待ちをすぐ送る） */
    onReady(cb) { readyCbs.push(cb); },
    /** アプリから {type:'sync-now'} が来た時に呼ぶ（頁が確かめ合いと写しの送り直しをする） */
    onSyncNow(cb) { syncNowCbs.push(cb); },
    /** 橋の死活: cb('dead') ＝返事が来ないまま見切った・cb('alive') ＝新しい橋が開いた／死んだ橋から返事が来た */
    onBridgeState(cb) { stateCbs.push(cb); },
    probeHelper,
  };
}
