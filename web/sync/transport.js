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
export const HELPER_URL = 'http://127.0.0.1:8793';
const APP_TIMEOUT_MS = 30000;
const HELPER_TIMEOUT_MS = 60000; // ブラウザが「ローカルネットワークへのアクセス」の許可を聞く間も待つ
const HELPER_RECHECK_MS = 60000;
const DEAD_RECHECK_MS = 60000;

export function createPageTransport({ bridge, fetchImpl, helperUrl = HELPER_URL, appTimeoutMs = APP_TIMEOUT_MS, deadRecheckMs = DEAD_RECHECK_MS } = {}) {
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  let seq = 0;
  const pending = new Map();
  let hooked = null;
  let deadPort = null; // 返事が来ないまま待ち切った port（アプリの前の版の橋）
  let deadAt = 0;      // 死んだと覚えた時刻・最後に確かめの1通を通した時刻
  const readyCbs = [];
  const ready = () => readyCbs.slice().forEach((cb) => { try { cb(); } catch (_) { /* 呼び手の例外で止めない */ } });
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
      if (deadPort !== port) deadPort = null;
      ready();
    });
  }

  function hook(port) {
    if (hooked === port) return;
    hooked = port;
    port.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch (_) { return; }
      const revived = deadPort === port;
      if (revived) deadPort = null; // 返事が来た＝生きている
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
        if (bridge.getPort() === port) { deadPort = port; deadAt = Date.now(); }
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
    /** ウィジェットへ渡す（橋がある時だけ） */
    postWidget(items) {
      const port = bridge && bridge.getPort();
      if (!port) return false;
      try { port.postMessage(JSON.stringify({ type: 'widget', items, at: new Date().toISOString() })); return true; } catch (_) { return false; }
    },
    /** アプリへリマインダーの一覧を渡す（橋がある時だけ・版5）。items = [{key, at（ミリ秒）, title, text}]。アプリが AlarmManager で予約する */
    postAlarms(items) {
      const port = bridge && bridge.getPort();
      if (!port) return false;
      try { port.postMessage(JSON.stringify({ type: 'alarms', items, at: new Date().toISOString() })); return true; } catch (_) { return false; }
    },
    /** アプリの橋が（開き直して）使えるようになった時に呼ぶ（engine が送り待ちをすぐ送る） */
    onReady(cb) { readyCbs.push(cb); },
    probeHelper,
  };
}
