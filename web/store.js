// store.js - 本物の window.Store（ui-contract.md の 3 章）。画面（ui/*.js）は Store だけを通して読み書きする。
// 中身は sync/ のモジュール（engine.js ほか）。ここは普通のスクリプト（index.html が <script> で読む）なので、
//  ・TWA の橋（アプリから最初に来る message と port）を、頁の読み込みの最初に受け取っておく
//  ・window.Store を同期的に作り、中身の読み込み（動的 import）が済むまで呼び出しを待たせる
(function () {
  'use strict';

  // ---------- TWA の橋 ----------
  // 実機（Chrome）では最初の window の message は data が空で port だけ付いて来る。port を受けた時点で接続とみなす。
  var bridge = {
    port: null,
    cbs: [],
    getPort: function () { return bridge.port; },
    onPort: function (cb) { bridge.cbs.push(cb); },
  };
  window.__tsunaguBridge = bridge;
  // 橋の相手は、この頁のホストの公認の Android のアプリだけ。origin は android-app://<ホスト>（古い Chrome は続きに /<パッケージ名>）で、
  // ホストは Chrome が assetlinks.json（アプリと署名の一覧）で確かめてから入れる。パッケージ名は付かない事があるので見ない。
  // 受けた値は bridge.origin に、断った値は bridge.refused に控え、設定の「アプリ情報」に出す
  function isOwnApp(origin) {
    var m = /^android-app:\/\/([^/?#]+)(?:\/[^?#]*)?$/.exec(origin);
    return !!m && m[1].toLowerCase() === location.hostname.toLowerCase();
  }
  window.addEventListener('message', function (e) {
    var p = e.ports && e.ports[0];
    var from = String(e.origin || '');
    if (!p || from.indexOf('android-app://') !== 0) return;
    if (!isOwnApp(from)) { bridge.refused = from; return; }
    bridge.origin = from;
    p.onmessage = function () { /* 返事は transport.js が port.onmessage を付け替えて受ける */ };
    bridge.port = p;
    try { localStorage.setItem('tsunagu-twa', '1'); } catch (_) { /* 無くてよい */ }
    bridge.cbs.slice().forEach(function (cb) { try { cb(p); } catch (_) { /* 無視 */ } });
  });

  // ---------- manifest（index.html には link が無いので足す） ----------
  try {
    if (!document.querySelector('link[rel="manifest"]')) {
      var l = document.createElement('link');
      l.rel = 'manifest';
      l.href = './manifest.webmanifest';
      document.head.appendChild(l);
    }
  } catch (_) { /* 無くても動く */ }

  // ---------- Store ----------
  var listeners = { change: [], sync: [], join: [] };
  function emit(type, payload) {
    (listeners[type] || []).slice().forEach(function (fn) {
      try { fn(payload); } catch (err) { console.error(err); }
    });
  }

  var core = import('./sync/page.js').then(function (m) {
    return m.createPageStore({ bridge: bridge, emit: emit });
  });

  var METHODS = [
    'isSetupDone', 'getSettings', 'setSettings', 'members', 'saveMember', 'events', 'saveEvent', 'deleteEvent', 'days',
    'syncStatus', 'devices', 'createInvite', 'joinWithQr', 'approveJoin', 'cancelJoin', 'removeDevice', 'exportFile', 'importFile',
    'completeSetup', 'removeMember', 'appInfo', 'checkUpdate', 'dismissConflict',
    'comments', 'addComment', 'photos',
    'requestNotifications', // 約束への足し（通知の許可を聞く・利用者の操作の中で）
    'pendingJoins', 'acceptJoin', 'rejectJoin', // 版3: 招く側が、相手の画面の数字を打ち込んで受け入れる・断る
    'recreateFamily', 'rejoinWithQr', // 版4: なくした・盗まれた端末がある時に家族を作り直す・作り直した家族へ入り直す
    'setMe', // 版4: この端末の自分を、家族の別の人（今ある Member）に付け替える
    'alarms', // 版5: リマインダーの時刻の一覧（Android のアプリの予約・PC の頁の通知の元）
    'mirrorImport', // 1.0.4: 写しの橋（前の予定表から一方向に写す・画面は使わない）
    'helperStatus', // 2026-12-19: 送る道（アプリの橋・PC の送る係）の有無と、送る係のダウンロード先
    'renameDevice', // 2026-12-19: この端末の名前を付け直す（画面の直し13）
    'suggestEvents', // 予定の入力の候補（この端末の持ち主が入れた予定）
    'applyUpdate', 'appOpenUrl', // 2026-12-27: 新しい版へ入れ替える・切れたアプリを開き直す住所
    'backupStatus', 'backupPickUrl', 'backupNow', 'backupOff', // 2026-12-24: Android アプリからの自動バックアップ
  ];

  var Store = {};
  METHODS.forEach(function (name) {
    Store[name] = function () {
      var args = arguments;
      return core.then(function (s) { return s[name].apply(s, args); });
    };
  });
  Store.on = function (type, cb) {
    if (!listeners[type]) listeners[type] = [];
    listeners[type].push(cb);
    return function () {
      listeners[type] = (listeners[type] || []).filter(function (fn) { return fn !== cb; });
    };
  };

  window.Store = Store;
})();
