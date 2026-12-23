// sw.js - 通知（push）を受け取る係。module のサービスワーカー（頁から register(..., {type:'module'}) で登録される）。
// push が来たら: 組の鍵で開く → IndexedDB に反映 → 開いている頁へ知らせる → 必ず通知を1つ出す（出さないと Chrome が自分で通知を出す）。
//  ・他の人の予定の追加・変更・削除: 「{名前}さんが予定を追加／変更／削除」（本文は「{題}\n12月16日(水) 22:32〜23:32」＝アプリのウィジェットが読む形・作るのは sync/calendar.js の noticeWhen）
//  ・参加の申し込み（招いた側）: 「参加の申し込みがあります」（開くと相手の画面に数字が出る。その数字を打ち込む）
//  ・確認の数字が出た・招いた人が受け入れた（加わる側）: 数字そのものは通知に書かない
//  ・家族が作り直された（close の最初の1通）: 「家族が作り直されました」。頁が開いていれば、頁へ知らせて close をほかの端末へ回してもらう
//  ・それ以外（確かめ合い・自分の端末の変更・設定で切っている時・開けない中身・署名の通らない中身）: tag 'tsunagu-sync' の静かな通知を1つ（同じ tag で置き換わる）
// サービスワーカーからは送らない（Chrome の決まりとローカルネットワークの許可のため）。送るのはいつも頁。
import { createEngine } from './sync/engine.js';
import { createIdbStorage } from './sync/storage.js';

// transport なし＝受けて記録するだけ。lock は頁と同じ名前の navigator.locks（頁の家族の作り直し・入り直しと、受け取りを順番にする）
const lock = (name, fn) => (self.navigator && self.navigator.locks && self.navigator.locks.request ? self.navigator.locks.request(name, fn) : fn());
const engine = createEngine({ storage: createIdbStorage(), lock });

const FALLBACK = { title: '予定表を同期しました', body: '', tag: 'tsunagu-sync', silent: true };
// 通知の小さなアイコン（白一色の PNG・test/make-icons.mjs が作る）。付けないと Chrome のマークで出る（アプリの委任でも Chrome は vector のアイコンを読めない）
const ICON = new URL('icons/icon-192.png', self.registration.scope).href; // 付けないと、Chrome が住所の頭文字（K）の丸を出す。アプリの委任では、アプリの側で外す
const BADGE = new URL('icons/badge-96.png', self.registration.scope).href;

async function handlePush(event) {
  let result = null;
  let note = FALLBACK;
  try {
    const wrapper = event.data ? event.data.json() : null;
    result = await engine.receive(wrapper);
    note = result.notification || FALLBACK;
  } catch (e) {
    console.error('push の処理で例外', e);
  }
  // どの道でも、通知は必ず出す
  const opts = { body: note.body || '', tag: note.tag, silent: !!note.silent, badge: BADGE, icon: ICON, data: { url: './' } };
  try {
    await self.registration.showNotification(note.title, opts);
  } catch (e) {
    await self.registration.showNotification(FALLBACK.title, { tag: FALLBACK.tag, silent: true, badge: BADGE });
  }
  try {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const msg = { type: 'tsunagu-push', result: result ? { ok: result.ok, from: result.from, kind: result.kind, changed: !!result.changed, joinPending: !!result.joinPending, rewelcome: !!result.rewelcome, reveal: !!result.reveal, others: !!result.others, held: !!result.held, rejectPending: !!result.rejectPending, refused: result.refused || '', dup: !!result.dup, familyClosed: !!result.familyClosed, revived: Array.isArray(result.revived) ? result.revived : [] } : null };
    for (const c of list) c.postMessage(msg);
  } catch (_) { /* 頁が無くてよい */ }
}

self.addEventListener('push', (event) => {
  event.waitUntil(handlePush(event).catch((e) => {
    console.error('push 処理で例外', e);
    return self.registration.showNotification(FALLBACK.title, { tag: FALLBACK.tag, silent: true, badge: BADGE });
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (list.length) return list[0].focus();
    return self.clients.openWindow('./');
  })());
});

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
