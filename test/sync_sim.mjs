// sync_sim.mjs - 端末3台（A・B・C）を Node の中で動かして、同期の約束 v1 を確かめる。node test/sync_sim.mjs
// 本番と同じ中身（web/sync/engine.js）を、メモリの保存と偽の送る道で動かす。偽の送る道は本物の push サービスのまねをする:
//   RFC 8291 の暗号化と VAPID の署名を、受け手の購読の鍵で本当に検証・復号してから渡す（send.mjs は試作1の Node 版）。
//   各端末は「サービスワーカー（受けて記録するだけ）」と「頁（送る・送り直す）」の2つの engine が同じ保存を共有する（本番と同じ作り）。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createECDH, randomBytes } from 'node:crypto';
import * as sm from './send.mjs';
import { createEngine } from '../web/sync/engine.js';
import { createMemoryStorage } from '../web/sync/storage.js';
import * as C0 from '../web/sync/calendar.js';
import * as G from '../web/sync/group-crypto.js';
import * as H from '../web/sync/hlc.js';
import * as I from '../web/sync/identity.js';
import * as P from '../web/sync/protocol.js';
import { buildPushRequest, unb64u } from '../web/sync/push-crypto.js';
import { createPageTransport, helperStatusOf, HELPER_DOWNLOAD_URL } from '../web/sync/transport.js';

let pass = 0, fail = 0, seen = 0;
// 分けて並べて回す時: SHARD=0/4 … 3/4。最初の家族（A・B・C・net）を続けて使う試験は順番どおり 0 番だけで、ほかは順に配る
const [shard, shards] = (process.env.SHARD || '0/1').split('/').map(Number);
const SHARED = /\b[ABC]\.(page|sw|storage|results|snap|id|me|sub|pageOpen)\b|\(net\b/;
async function t(name, fn) {
  if ((SHARED.test(String(fn)) ? 0 : seen++ % shards) !== shard) return;
  try { await fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${(e && e.stack) || e}`); }
}

// ---------- 偽の世界 ----------
const T = { ms: Date.parse('2026-12-16T09:00:00Z') };
const DAY = 86400000;

class Net {
  routes = new Map(); // endpoint → { dev, ecdh, auth, vapidPub }
  goneEndpoints = new Set(); // 解約された購読の宛先（本物の push サービスは 410 を返す）
  log = [];           // { from, to, kind, size, status }
  hold = null;        // 配列にすると、届くのを止めて溜める（release で順に届ける）
  gate = null;        // 試験が配達に割り込む（entry を受けて、返事を返せばそれを使う・undefined なら普通に届ける）
  async deliver(from, req) {
    if (this.goneEndpoints.has(req.endpoint)) { this.log.push({ from: from.name, to: '?', kind: '?', status: 410 }); return { ok: false, status: 410 }; }
    const route = this.routes.get(req.endpoint);
    if (!route) return { ok: false, status: 404 };
    // 本物の push サービスと同じ検査: VAPID の鍵が購読の鍵と同じか・署名が合うか・本文が 4096 バイト以内か
    const m = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(req.headers.Authorization || '');
    if (!m || m[2] !== route.vapidPub) { this.log.push({ from: from.name, to: route.dev.name, kind: '?', status: 403 }); return { ok: false, status: 403 }; }
    sm.verifyVapidJwt(m[1], sm.unb64u(route.vapidPub));
    const body = Buffer.from(req.bodyBase64, 'base64');
    assert.ok(body.length <= 4096, `本文が大きすぎる ${body.length}`);
    if (route.dev.gone) { this.log.push({ from: from.name, to: route.dev.name, kind: '?', status: 410 }); return { ok: false, status: 410 }; }
    const plain = sm.decryptPayload({ body, uaPrivate: route.ecdh.getPrivateKey(), uaPublic: route.ecdh.getPublicKey(), authSecret: route.auth });
    const wrapper = JSON.parse(plain.toString('utf8'));
    assert.ok(plain.length <= 3993, `平文が大きすぎる ${plain.length}`);
    // ログ用に、送り手の組の鍵で中身の kind を読む（本物の push サービスには読めない）
    let kind = '?';
    if (wrapper && wrapper.t) kind = wrapper.t; // join・welcome の包み（組の鍵ではなく一時の鍵で包む）
    else {
      for (const k of from.groupsForLog()) {
        try {
          const o = await G.open(await k, wrapper);
          kind = typeof o.e === 'string' ? JSON.parse(o.e).kind : o.kind;
          break;
        } catch (_) { /* 鍵違い */ }
      }
    }
    const entry = { from: from.name, to: route.dev.name, kind, size: plain.length, status: 201, wrapper };
    this.log.push(entry);
    if (this.gate) { const g = await this.gate(entry); if (g) { entry.status = g.status; return g; } }
    if (this.hold) { this.hold.push({ route, endpoint: req.endpoint, wrapper }); return { ok: true, status: 201 }; }
    if (route.dev.dropIncoming) { route.dev.dropped.push(wrapper); entry.dropped = true; return { ok: true, status: 201 }; }
    await route.dev.pushIn(wrapper);
    return { ok: true, status: 201 };
  }
  /** 溜めた push を順に届ける。届ける時に、宛先の購読がまだ同じかを見る（溜めている間に解約・作り直した購読への push は、本物と同じく届かずに消える） */
  async release() {
    const q = this.hold; this.hold = null;
    for (const x of q) {
      if (this.routes.get(x.endpoint) !== x.route) { this.log.push({ from: '?', to: x.route.dev.name, kind: '?', status: 410, lost: true }); continue; }
      if (x.route.dev.dropIncoming) { x.route.dev.dropped.push(x.wrapper); continue; }
      await x.route.dev.pushIn(x.wrapper);
    }
  }
}

class Device {
  constructor(net, name, { offset = 0, kind = 'android', engineOpts = {}, engine: make = createEngine } = {}) {
    this.net = net; this.name = name; this.offset = offset;
    // 保存は「途中で落ちる」を試せるように包む（fault が真を返した書き込みで1回だけ例外）。
    // pause が真を返した書き込みの前で止まり、resume されるまで待つ（サービスワーカーと頁が入り混じる試験用・pauseAt）
    const raw = createMemoryStorage();
    const dev = this;
    this.fault = null;
    this.pause = null;
    const trip = async (op, s, k, v) => {
      if (dev.pause && dev.pause.pred(op, s, k, v)) { const p = dev.pause; dev.pause = null; p.hit(); await p.wait; }
      if (dev.fault && dev.fault(op, s, k, v)) { dev.fault = null; throw new Error('落ちた（試験）'); }
    };
    this.storage = {
      kind: 'memory',
      get: (s, k) => raw.get(s, k),
      getAll: (s) => raw.getAll(s),
      async put(s, k, v) { await trip('put', s, k, v); return raw.put(s, k, v); },
      async del(s, k) { await trip('del', s, k); return raw.del(s, k); },
      async update(s, k, fn) {
        if (dev.pause && dev.pause.pred('update', s, k, undefined)) { const p = dev.pause; dev.pause = null; p.hit(); await p.wait; }
        let err = null;
        const r = await raw.update(s, k, (old) => {
          const res = fn(old);
          if (res !== undefined && dev.fault && dev.fault('update', s, k, res)) { dev.fault = null; err = new Error('落ちた（試験）'); return undefined; }
          return res;
        });
        if (err) throw err;
        return r;
      },
    };
    this.oldGroups = []; // ログで kind を読むための、前の組の鍵（作り直し・入り直しの後も読めるように）
    this.pageOpen = true; this.dropIncoming = false; this.gone = false; this.dropped = []; this.results = [];
    this.sub = null; this.subscribed = true; this.subGen = 0;
    this.notified = []; // 頁（受け取りの道でない所）から出した端末の通知
    const now = () => T.ms + this.offset;
    const self = this;
    const transport = { state: () => (self.netDown ? 'none' : 'twa'), send: async (req) => { if (self.netDown) throw new Error('送る道がありません'); return net.deliver(self, req); } };
    // 本物（page.js）と同じく、VAPID の鍵が替わったら古い購読を解約してから購読し直す: 宛先（endpoint）も替わり、古い宛先へは 410
    const subscribe = async (vapidPub) => {
      if (self.subscribeGate) await self.subscribeGate; // 試験: 購読に時間がかかる（本物は最大 8 秒＋通信）
      if (!self.subscribed) return null;
      const cur = self.sub && net.routes.get(self.sub.endpoint);
      if (!self.sub || !cur || cur.vapidPub !== vapidPub) {
        if (self.sub) { net.routes.delete(self.sub.endpoint); net.goneEndpoints.add(self.sub.endpoint); }
        const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
        const auth = randomBytes(16);
        self.sub = { endpoint: `https://fcm.googleapis.com/fcm/send/${name}-${++self.subGen}`, p256dh: sm.b64u(ecdh.getPublicKey()), auth: sm.b64u(auth) };
        net.routes.set(self.sub.endpoint, { dev: self, ecdh, auth, vapidPub: vapidPub });
      }
      return self.sub;
    };
    // 本物（page.js）と同じく、許可の状態によらず今の購読を解約する（古い宛先へは 410）
    const unsubscribe = async () => {
      if (self.sub) { net.routes.delete(self.sub.endpoint); net.goneEndpoints.add(self.sub.endpoint); self.sub = null; }
    };
    // 本物の navigator.locks と同じ形の鍵（頁とサービスワーカーで共有・名前ごとに順番に）
    const tails = new Map();
    const lock = (lname, fn) => {
      const run = (tails.get(lname) || Promise.resolve()).then(() => fn());
      tails.set(lname, run.catch(() => {}));
      return run;
    };
    this.page = make({ storage: this.storage, now, transport, subscribe, unsubscribe, lock, kind, emit: () => {}, notify: (note) => { self.notified.push(note); }, ...engineOpts });
    this.sw = make({ storage: this.storage, now, lock });
    net.devices = net.devices || [];
    net.devices.push(this);
  }
  groupsForLog() { return [this.storage.get('meta', 'group'), ...this.oldGroups]; }
  /** push が届いた: まずサービスワーカー、頁が開いていれば頁が反応する */
  async pushIn(wrapper) {
    const r = await this.sw.receive(wrapper);
    this.results.push(r);
    if (this.pageOpen) await this.page.afterPush(r);
  }
  async settle() { await this.page.idle(); }
  async id() { return (await this.page._ensureSelf()).deviceId; }
  async me() { return (await this.page.members()).find((m) => m.isMe); }
  async snap() {
    // 中身だけを比べる（conflict は端末ごとの印。updatedAt は時計が進んだ端末の記録だけ受け側で丸められるので比べない）
    const evs = await this.page.events('2026-01-01', '2028-12-31');
    return JSON.stringify(evs.map((e) => { const { conflict, updatedAt, ...r } = e; return r; }));
  }
}
async function settle(net) {
  for (let i = 0; i < 20; i++) {
    await Promise.all(net.devices.map((d) => d.settle()));
    await new Promise((r) => setTimeout(r, 0));
    if (net.devices.every((d) => true)) { await Promise.all(net.devices.map((d) => d.settle())); }
    if (i >= 1) break;
  }
}

async function createFamily(net, name, color) {
  const A = new Device(net, name);
  await A.page.completeSetup({ name, color, isMe: true });
  await settle(net);
  return A;
}
/**
 * 招く側が、加わる側の画面の数字を打ち込んで受け入れ、加わる側が［はい］を押す（welcome が落ちた時は［はい］は押せない）。
 * id＝申し込みの id・yes: false なら［はい］を押さない
 */
async function accept(net, inviter, X, id, { yes = true } = {}) {
  const { joinCode } = await X.page.syncStatus();
  assert.match(String(joinCode), /^\d{3} \d{3}$/, '加わる側の画面に数字が出ている');
  assert.deepEqual(await inviter.page.acceptJoin(id, joinCode), { ok: true });
  await settle(net);
  if (yes) await sayYes(net, X);
}
async function sayYes(net, X) {
  if ((await X.page.syncStatus()).joining !== 'confirm') return false;
  await X.page.approveJoin();
  await settle(net);
  return true;
}
async function joinFamily(net, inviter, name, color, opts = {}) {
  const X = new Device(net, name, opts);
  await X.page.saveMember({ name, color, isMe: true });
  const inv = await inviter.page.createInvite();
  const j = await X.page.joinWithQr(inv.qrText);
  await settle(net);
  const pend = await inviter.page.pendingJoins();
  assert.equal(pend.length, 1, '招く側に参加の申し込みが1件');
  await accept(net, inviter, X, pend[0].id);
  await settle(net);
  return { X, inv };
}
const dayStr = (n) => new Date(T.ms + n * DAY).toISOString().slice(0, 10);
const ev = (title, day, extra = {}) => ({ title, allDay: false, start: `${dayStr(day)}T10:00`, end: `${dayStr(day)}T11:00`, members: [], reminders: [30], ...extra });
async function sameState(devs) {
  const first = await devs[0].snap();
  for (const d of devs.slice(1)) assert.equal(await d.snap(), first, `${d.name} が ${devs[0].name} と同じ中身`);
  return first;
}

// ---------- 家族を作る（A が作り、B・C が加わる） ----------
const net = new Net();
const A = await createFamily(net, 'パパ', '#2f6db5');
const { X: B } = await joinFamily(net, A, 'ママ', '#b4472f');
const { X: C } = await joinFamily(net, A, 'ゆい', '#2d7a35');
await settle(net);

await t('準備: 3台とも家族 3 人・端末 3 台・同じ組。確認コードが一致して参加できた', async () => {
  for (const d of [A, B, C]) {
    assert.equal((await d.page.members()).length, 3, `${d.name} の家族`);
    assert.equal((await d.page.devices()).length, 3, `${d.name} の端末`);
    assert.equal(await d.page.isSetupDone(), true);
  }
  const ga = await A.storage.get('meta', 'group'), gb = await B.storage.get('meta', 'group');
  assert.deepEqual(ga, gb);
  assert.equal((await A.me()).name, 'パパ');
  assert.equal((await B.me()).name, 'ママ');
  assert.equal((await C.page.devices()).filter((d) => d.isThis).length, 1);
});

let evId1;
await t('① A が足した予定が B・C に届く（通知の中身も正しい）', async () => {
  const saved = await A.page.saveEvent(ev('現場打合せ', 1, { members: [(await A.me()).id], memo: 'メモ' }));
  evId1 = saved.id;
  await settle(net);
  await sameState([A, B, C]);
  const list = await B.page.events(dayStr(0), dayStr(3));
  assert.equal(list.length, 1);
  assert.equal(list[0].title, '現場打合せ');
  // B の sw が作った通知
  const r = B.results.filter((x) => x.kind === 'ev' && x.changed).pop();
  assert.equal(r.notification.title, 'パパさんが予定を追加');
  const [first, second] = r.notification.body.split('\n');
  assert.equal(first, '現場打合せ');
  // 人が読む形（ISO ではない）: 12/17 10:00〜11:00（dayStr(1) = 12/17・木曜）
  assert.equal(second, '12月17日(木) 10:00〜11:00');
  assert.equal(r.notification.silent, false);
  // 変更・削除の文言
  await A.page.saveEvent({ ...list[0], title: '現場打合せ（変更）' });
  await settle(net);
  assert.equal(B.results.filter((x) => x.kind === 'ev' && x.changed).pop().notification.title, 'パパさんが予定を変更');
  await A.page.saveEvent({ id: evId1, title: '現場打合せ' });
  await settle(net);
});

await t('① 続き: 確かめ合い（ping）・自分の端末の変更・設定で切っている時は静かな同期の通知', async () => {
  await B.page.sync({ force: true });
  await settle(net);
  const ping = A.results.filter((x) => x.kind === 'ping').pop();
  assert.ok(ping, 'A に ping が届いた');
  assert.deepEqual(ping.notification, { title: '予定表を同期しました', body: '', tag: 'tsunagu-sync', silent: true });
  await C.page.setSettings({ notify: { familyChange: false } });
  await A.page.saveEvent(ev('通知を切った端末へ', 2));
  await settle(net);
  assert.equal(C.results.filter((x) => x.kind === 'ev').pop().notification.silent, true);
  await C.page.setSettings({ notify: { familyChange: true } });
  await A.page.deleteEvent((await A.page.events(dayStr(2), dayStr(2)))[0].id);
  await settle(net);
  await sameState([A, B, C]);
});

await t('① 続き: 通知の本文の日時が人の読む形（終日・日をまたぐ・削除の時も）', async () => {
  const bodyOf = (d) => d.results.filter((x) => x.kind === 'ev' && x.notice).pop().notification.body.split('\n');
  const all = await A.page.saveEvent({ title: '終日の予定', allDay: true, start: dayStr(5), end: dayStr(5), members: [], reminders: [] });
  await settle(net);
  assert.deepEqual(bodyOf(B), ['終日の予定', '12月21日(月) 終日']);
  const over = await A.page.saveEvent({ title: '夜またぎ', allDay: false, start: `${dayStr(6)}T22:30`, end: `${dayStr(7)}T01:00`, members: [], reminders: [] });
  await settle(net);
  assert.deepEqual(bodyOf(B), ['夜またぎ', '12月22日(火) 22:30〜12月23日(水) 01:00']);
  await A.page.deleteEvent(over.id);
  await settle(net);
  const del = B.results.filter((x) => x.kind === 'ev' && x.notice).pop().notification;
  assert.equal(del.title, 'パパさんが予定を削除');
  assert.deepEqual(del.body.split('\n'), ['夜またぎ', '12月22日(火) 22:30〜12月23日(水) 01:00'], '削除でも消した予定の日時を人の読む形で');
  await A.page.deleteEvent(all.id);
  await settle(net);
  assert.deepEqual(bodyOf(B), ['終日の予定', '12月21日(月) 終日']);
  await sameState([A, B, C]);
});

await t('② B が切れている間の A の変更が、B が戻って頁を開いた時の送り直しで届く', async () => {
  B.dropIncoming = true;
  const e1 = await A.page.saveEvent(ev('切れている間 1', 3));
  const e2 = await A.page.saveEvent(ev('切れている間 2', 4));
  await A.page.deleteEvent(evId1);
  await settle(net);
  assert.notEqual(await B.snap(), await A.snap(), 'B は届いていない');
  assert.equal((await B.page.events(dayStr(3), dayStr(4))).length, 0);
  assert.equal(B.dropped.length > 0, true);
  B.dropIncoming = false;
  T.ms += 6 * 60000;
  await B.page.onOpen(); // 頁を開いた
  await settle(net);
  await sameState([A, B, C]);
  assert.equal((await B.page.events(dayStr(3), dayStr(4))).map((e) => e.title).join(','), '切れている間 1,切れている間 2');
  assert.ok(e1.id && e2.id);
});

await t('② 続き: 同じ予定を何度も直しても（控えがまとまる）、25 件以上遅れても、20 件ずつ追いつく', async () => {
  B.dropIncoming = true;
  const target = await A.page.saveEvent(ev('何度も直す', 5));
  for (let i = 0; i < 30; i++) await A.page.saveEvent({ id: target.id, title: `何度も直す ${i}` });
  const many = [];
  for (let i = 0; i < 24; i++) many.push((await A.page.saveEvent(ev(`たくさん ${i}`, 6 + (i % 5)))).id);
  await settle(net);
  B.dropIncoming = false;
  T.ms += 11 * 60000;
  const before = net.log.filter((l) => l.from === 'パパ' && l.to === 'ママ').length;
  await B.page.onOpen();
  await settle(net);
  await sameState([A, B, C]);
  const sent = net.log.filter((l) => l.from === 'パパ' && l.to === 'ママ').length - before;
  assert.ok(sent <= 60, `送り直しが多すぎない（${sent} 通）`);
  const vb = await B.storage.get('meta', 'vec');
  const aId = await A.id();
  assert.equal(vb[aId].b, await A.storage.get('meta', 'seq'), 'B の「受け取り済み」が A の最新に届いた');
});

await t('③ 同じ予定を A と B がほぼ同時に直すと全員が同じ中身にそろい、負けた方（A）に conflict が付く', async () => {
  const base = await A.page.saveEvent(ev('同時に直す', 107));
  await settle(net);
  net.hold = [];
  await A.page.saveEvent({ id: base.id, title: 'A の案' });
  T.ms += 1000;
  await B.page.saveEvent({ id: base.id, title: 'B の案', memo: 'B が後' });
  await settle(net);
  await net.release();
  await settle(net);
  const state = await sameState([A, B, C]);
  assert.ok(state.includes('B の案') && !state.includes('A の案'), '後に直した B が残る');
  const rawA = await A.storage.get('events', base.id), rawB = await B.storage.get('events', base.id), rawC = await C.storage.get('events', base.id);
  assert.equal(rawA.conflict.by, (await B.me()).id);
  assert.equal(rawB.conflict, undefined, '勝った B には付かない');
  assert.equal(rawC.conflict, undefined);
  const shown = (await A.page.events(dayStr(107), dayStr(107)))[0];
  assert.equal(shown.conflict.by, (await B.me()).id, '画面の形にも出る');
  await A.page.dismissConflict(base.id);
  assert.equal((await A.page.events(dayStr(107), dayStr(107)))[0].conflict, null);
  // 10 分より前に直した記録が負けても conflict は付かない
  net.hold = [];
  await A.page.saveEvent({ id: base.id, title: 'A の古い案' });
  T.ms += 11 * 60000;
  await B.page.saveEvent({ id: base.id, title: 'B の新しい案' });
  await net.release();
  await settle(net);
  assert.equal((await A.storage.get('events', base.id)).conflict, undefined, '10 分を過ぎていれば付かない');
  await sameState([A, B, C]);
});

await t('④ 同じ中身が2回・順番違いで届いても壊れない（空の状態からでも同じに）', async () => {
  const D = (await joinFamily(net, A, 'ばあば', '#8a5a12')).X;
  D.dropIncoming = true;
  const p = await A.page.saveEvent(ev('順番', 108, { memo: 'v1' }));
  await A.page.saveEvent({ id: p.id, memo: 'v2' });
  await A.page.saveEvent({ id: p.id, memo: 'v3', title: '順番（最後）' });
  const q = await A.page.saveEvent(ev('消される', 109));
  await A.page.deleteEvent(q.id);
  await settle(net);
  assert.ok(D.dropped.length >= 4);
  D.dropIncoming = false;
  const seq = [...D.dropped].reverse().concat(D.dropped, [...D.dropped].reverse());
  for (const w of seq) await D.sw.receive(w);
  assert.equal((await D.page.events(dayStr(108), dayStr(109))).map((e) => `${e.title}:${e.memo}`).join(','), '順番（最後）:v3');
  const twice = await D.sw.receive(D.dropped[0]);
  assert.equal(twice.changed, false, '同じ物がもう一度届いても変わらない');
  // 消した後に古い版が届いても生き返らない
  const raw = await D.storage.get('events', q.id);
  assert.equal(raw.deleted, true);
  // 受け取り済みの表が壊れていない（同じ番号を何度受けても増えない）
  const v = await D.storage.get('meta', 'vec');
  assert.equal(v[await A.id()].e.length, 0);
  await D.page.onOpen();
  await settle(net);
  await sameState([A, B, C, D]);
});

await t('⑤ 時計が1日進んだ端末（C）の記録は、受け側（A・B）でも HLC をそのまま残し（全員が同じ印）、受け側の時計だけが「今＋5分」までしか進まない', async () => {
  C.offset = DAY;
  const fut = await C.page.saveEvent(ev('時計が進んだ端末の予定', 110));
  await settle(net);
  C.offset = 0;
  const rawC = await C.storage.get('events', fut.id);
  assert.ok(H.parse(rawC.hlc).p >= T.ms + DAY - 1000, 'C 自身の記録は進んだまま');
  for (const d of [A, B]) {
    const raw = await d.storage.get('events', fut.id);
    assert.ok(raw, `${d.name} に届いた`);
    assert.equal(raw.hlc, rawC.hlc, `${d.name} の記録の HLC は C の印のまま`);
    const hs = await d.storage.get('meta', 'hlc');
    assert.ok(hs.p <= T.ms + H.MAX_FUTURE_MS, `${d.name} の時計も1日先へ飛んでいない（上限は今＋5分）`);
    assert.ok(d.results.some((r) => r.kind === 'ev' && r.clamped), '丸めた印が結果に出る');
  }
  assert.equal((await A.page.events(dayStr(110), dayStr(110)))[0].title, '時計が進んだ端末の予定', '内容は届いている');
});

await t('⑥ 大きいメモ（3000字）が part に分かれて届き、組み立て直せる', async () => {
  // 圧縮しても小さくならないように、よく散らばる字で作る
  let seed = 12345;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const memo = Array.from({ length: 3000 }, () => String.fromCodePoint(0x4e00 + Math.floor(rnd() * 3000))).join('');
  const before = net.log.length;
  const big = await A.page.saveEvent(ev('大きいメモ', 111, { memo }));
  await settle(net);
  const kinds = net.log.slice(before).filter((l) => l.to === 'ママ').map((l) => l.kind);
  assert.ok(kinds.filter((k) => k === 'part').length >= 4 && !kinds.includes('ev'), `part で送られた（${kinds.length} 通）`);
  assert.ok(net.log.slice(before).every((l) => l.size <= 3993), '1通ごとの平文は RFC 8291 の上限以内');
  for (const d of [B, C]) assert.equal((await d.page.events(dayStr(111), dayStr(111)))[0].memo, memo, `${d.name} のメモが一致`);
  assert.equal((await B.storage.getAll('parts')).length, 0, '途中の分割は片付いた');
  await sameState([A, B, C]);
  assert.ok(big.id);
});

await t('⑥ 続き: part の順番が逆でも・一部が二重でも組み立つ。足りない間は反映されない', async () => {
  const E = new Device(net, 'テスト用', {});
  await E.page.saveMember({ name: 'テスト', color: '#000000', isMe: true });
  // E は A と同じ組に加わらず、A の組の鍵で作った part だけ受ける試験をするため、A の組を写す
  await E.storage.put('meta', 'group', await A.storage.get('meta', 'group'));
  await E.storage.put('meta', 'self', { ...(await E.storage.get('meta', 'self') || await E.page._ensureSelf()) });
  const g = await A.storage.get('meta', 'group');
  const { toWire } = await import('../web/sync/protocol.js');
  // 分ける前に gzip で縮めるので、縮まない（散らばる）字で作る
  let seed = 777;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const memo = Array.from({ length: 5000 }, () => String.fromCodePoint(0x4e00 + Math.floor(rnd() * 3000))).join('');
  const envp = { v: 1, g: g.groupId, from: await A.id(), seq: 0, hlc: H.format(T.ms, 0, await A.id()), kind: 'ev', vec: {},
    body: { id: 'p-1', title: 'パーツ', allDay: true, start: dayStr(112), end: dayStr(112), memo, members: [], reminders: [], hlc: H.format(T.ms, 0, await A.id()), dev: await A.id(), updatedBy: 'x' } };
  await E.storage.put('devices', await A.id(), await A.storage.get('devices', await A.id())); // E は A の端末の記録（署名の公開鍵）を知っている
  const aSelf = await A.page._ensureSelf();
  const wires = await toWire(g, envp, { sign: (text) => I.signText(aSelf.signKey, text) });
  assert.ok(wires.length >= 3);
  for (const w of wires.slice(0, -1).reverse()) { const r = await E.sw.receive(w); assert.equal(r.changed, false); }
  assert.equal((await E.page.events(dayStr(112), dayStr(112))).length, 0, '足りない間は反映されない');
  await E.sw.receive(wires[1]);
  const last = await E.sw.receive(wires[wires.length - 1]);
  assert.equal(last.changed, true);
  assert.equal((await E.page.events(dayStr(112), dayStr(112)))[0].memo.length, 5000);
  net.devices = net.devices.filter((d) => d !== E);
});

await t('⑦ 招待→参加→welcome で新しい端末が全部（予定・削除の印・家族・端末）を受け取り、他の端末にも知らされる', async () => {
  const kid = await A.page.saveMember({ name: 'そうた', color: '#7b4fa8', birthday: '2016-05-20' });
  await B.page.saveEvent(ev('毎週の習字', 113, { repeat: { freq: 'weekly', interval: 1, until: null }, members: [kid.id] }));
  await settle(net);
  const rep = (await A.page.events(dayStr(113), dayStr(113)))[0];
  await A.page.deleteEvent(rep.id, { date: dayStr(120) });
  await settle(net);
  const before = net.log.length;
  const { X: D2, inv } = await joinFamily(net, B, 'おじいちゃん', '#a3354f'); // B（頁は開いている）が招く
  await settle(net);
  assert.equal((await D2.page.members()).length, (await A.page.members()).length, '家族が同じ');
  assert.equal((await D2.page.devices()).length, (await A.page.devices()).length, '端末が同じ');
  assert.equal(await D2.snap(), await A.snap(), '予定が同じ（繰り返しの除外・削除の印も）');
  assert.equal((await D2.page.events(dayStr(120), dayStr(120))).filter((e) => e.title === '毎週の習字').length, 0, '除外した日は出ない');
  assert.ok(net.log.slice(before).some((l) => l.kind === 'welcome' || l.kind === 'part'), 'welcome が送られた');
  for (const d of [A, C]) assert.ok((await d.page.devices()).some((x) => x.name.startsWith('おじいちゃん')), `${d.name} も新しい端末を知った`);
  assert.equal((await D2.storage.get('meta', 'join')).state, 'welcomed');
  // 参加後は双方向に届く
  await D2.page.saveEvent(ev('新しい端末から', 14));
  await A.page.saveEvent(ev('新しい端末へ', 15));
  await settle(net);
  await sameState([A, B, C, D2]);
  // 同じ招待をもう一度使っても受け入れない（使い切り）
  const E2 = new Device(net, '横取り');
  await E2.page.saveMember({ name: '横取り', color: '#000000', isMe: true });
  await E2.page.joinWithQr(inv.qrText);
  await settle(net);
  assert.equal((await B.page.pendingJoins()).length, 0, '使い済みの招待には申し込みも立たない');
  assert.equal((await E2.page.events('2026-01-01', '2028-12-31')).length, 0, '使い済みの招待には welcome が来ない');
  assert.ok(!(await A.page.devices()).some((x) => x.name.startsWith('横取り')));
  net.devices = net.devices.filter((d) => d !== E2);
});

await t('⑦ 続き: 期限（10 分）切れの招待は断る・招く側の頁が閉じている間の join は記録だけ（通知は出る）で、頁が開いて受け入れた時に welcome を送る', async () => {
  const inv = await A.page.createInvite();
  T.ms += 11 * 60000;
  const Z = new Device(net, '遅い人');
  await Z.page.saveMember({ name: '遅い人', color: '#000000', isMe: true });
  await assert.rejects(Z.page.joinWithQr(inv.qrText), /期限/);
  await assert.rejects(Z.page.joinWithQr('でたらめ'), /読み取れません/);
  const inv2 = await A.page.createInvite();
  A.pageOpen = false;
  const jz = await Z.page.joinWithQr(inv2.qrText);
  await settle(net);
  assert.equal((await Z.storage.get('meta', 'join')).state, 'sent');
  const pend = await A.page.pendingJoins();
  assert.equal(pend.length, 1, 'sw は申し込みを控える');
  assert.equal(A.results[A.results.length - 1].notification.title, '参加の申し込みがあります', '閉じていても通知は出る');
  assert.equal((await Z.page.events('2026-01-01', '2028-12-31')).length, 0, 'まだ welcome は来ない');
  A.pageOpen = true;
  await A.page.onOpen();
  await settle(net);
  assert.equal((await Z.page.events('2026-01-01', '2028-12-31')).length, 0, '頁を開いただけでは受け入れない');
  await accept(net, A, Z, pend[0].id);
  await settle(net);
  assert.equal(await Z.snap(), await A.snap(), '受け入れて welcome が届いた');
  // 後始末: Z を外す
  await A.page.removeDevice((await Z.id()));
  await settle(net);
  net.devices = net.devices.filter((d) => d !== Z);
  await sameState([A, B, C]);
});

await t('⑧ 外した端末へは送らない（外した側も、他の端末も）。外された端末から来た中身は受けない', async () => {
  const cId = await C.id();
  C.dropIncoming = true; // 「外された」知らせが本人に届かなかった形（届けば本人は送らなくなる・123）
  await A.page.removeDevice(cId);
  await settle(net);
  C.dropIncoming = false; C.dropped = [];
  assert.ok(!(await A.page.devices()).some((d) => d.id === cId), 'A の一覧から消えた');
  assert.ok(!(await B.page.devices()).some((d) => d.id === cId), 'B にも伝わった');
  const mark = net.log.length;
  await A.page.saveEvent(ev('外したあとの A', 16));
  await B.page.saveEvent(ev('外したあとの B', 17));
  await settle(net);
  assert.equal(net.log.slice(mark).filter((l) => l.to === 'ゆい').length, 0, 'C へは1通も送られていない');
  assert.equal((await C.page.events(dayStr(16), dayStr(17))).length, 0);
  // 外された C が送ってきても受けない
  const r0 = await A.snap();
  await C.page.saveEvent(ev('外された端末から', 18));
  await settle(net);
  assert.equal(await A.snap(), r0, 'A は変わらない');
  assert.equal(await B.snap(), r0);
  assert.ok(A.results.some((r) => r.ignored === 'removed') && B.results.some((r) => r.ignored === 'removed'));
  await assert.rejects(A.page.removeDevice(await A.id()), /この端末は外せません/);
});

await t('⑨ 組の鍵の違う中身・別の組の中身・壊れた中身は捨てる', async () => {
  const g = await A.storage.get('meta', 'group');
  const other = G.generateGroup();
  const envp = { v: 1, g: g.groupId, from: await A.id(), seq: 0, hlc: H.format(T.ms, 0, await A.id()), kind: 'ev', vec: {},
    body: { id: 'x1', title: '偽物', allDay: true, start: dayStr(1), end: dayStr(1), hlc: H.format(T.ms + 5, 0, await A.id()), dev: 'z', updatedBy: 'z' } };
  const before = await B.snap();
  const wrongKey = await G.seal({ groupId: g.groupId, groupKey: other.groupKey }, envp);
  const wrongGroup = await G.seal(other, { ...envp, g: other.groupId });
  const good = await G.seal(g, envp);
  const tampered = { ...good, ct: good.ct.slice(0, -6) + 'AAAAAA' };
  for (const [name, w] of [['鍵違い', wrongKey], ['別の組', wrongGroup], ['改ざん', tampered], ['空', null], ['形違い', { a: 1 }]]) {
    const r = await B.sw.receive(w);
    assert.equal(r.ok, false, name);
    assert.equal(r.notification.tag, 'tsunagu-sync', `${name}でも通知は出す（静かに）`);
  }
  assert.equal(await B.snap(), before, '何も変わらない');
  // 正しい鍵でも、from が外した端末・hlc が壊れた物は捨てる
  const badHlc = await G.seal(g, { ...envp, hlc: 'x' });
  assert.equal((await B.sw.receive(badHlc)).ok, false);
});

await t('⑩ 自分だけの予定（private）は他の端末へ出ない。非公開にした時は他の端末から消える', async () => {
  const D = (await joinFamily(net, A, 'ひとり', '#445566')).X;
  const mine = await A.page.saveEvent(ev('自分だけ', 130, { private: true }));
  await settle(net);
  assert.equal((await A.page.events(dayStr(130), dayStr(130))).length, 1);
  assert.equal((await B.page.events(dayStr(130), dayStr(130))).length, 0);
  const pub = await A.page.saveEvent(ev('のちに非公開', 131));
  await settle(net);
  assert.equal((await B.page.events(dayStr(131), dayStr(131))).length, 1);
  await A.page.saveEvent({ id: pub.id, private: true });
  await settle(net);
  assert.equal((await B.page.events(dayStr(131), dayStr(131))).length, 0, '非公開にしたので B から消える');
  assert.equal((await A.page.events(dayStr(131), dayStr(131))).length, 1, 'A には残る');
  assert.ok(mine.id);
  net.devices = net.devices.filter((d) => d !== D);
});

await t('⑪ 届かない相手（410）は印が付き、画面の syncStatus に出る。以後は送らない。送れない間は offline・未送信の数', async () => {
  const bId = await B.id();
  B.gone = true;
  await A.page.saveEvent(ev('B が消えた後', 21));
  await settle(net);
  const st = await A.page.syncStatus();
  assert.deepEqual(st.unreachable, [bId]);
  assert.equal((await A.page.devices()).find((d) => d.id === bId).unreachable, true);
  const mark = net.log.length;
  await A.page.saveEvent(ev('もう送らない', 22));
  await settle(net);
  assert.equal(net.log.slice(mark).filter((l) => l.to === 'ママ').length, 0);
  B.gone = false;
  // 送る道が無い（transport が例外）時は控えに残って offline・未送信の数が出る。道が戻って頁を開けば届く
  const G1 = (await joinFamily(net, A, 'オフライン端末', '#445566')).X;
  G1.netDown = true;
  await G1.page.saveEvent(ev('道が無い間の予定', 143));
  await G1.page.saveEvent(ev('道が無い間の予定 2', 144));
  await settle(net);
  const off = await G1.page.syncStatus();
  assert.equal(off.state, 'offline');
  assert.ok(off.pendingCount >= 2, `未送信 ${off.pendingCount} 件`);
  assert.equal((await A.page.events(dayStr(143), dayStr(144))).map((e) => e.title).join(','), '', '道が無い間は届かない');
  G1.netDown = false;
  T.ms += 6 * 60000;
  await G1.page.onOpen();
  await settle(net);
  assert.equal((await A.page.events(dayStr(143), dayStr(144))).length, 2, '道が戻って届いた');
  const on = await G1.page.syncStatus();
  assert.equal(on.state, 'ok');
  assert.equal(on.pendingCount, 0);
  net.devices = net.devices.filter((d) => d !== G1);
});

await t('自動バックアップの分割: 境目が絵文字（サロゲートペア）を割らない（割れるとアプリで ?? になる）', async () => {
  const sent = [];
  const port = {
    onmessage: null,
    postMessage(s) {
      const m = JSON.parse(s);
      sent.push(m);
      queueMicrotask(() => this.onmessage({ data: JSON.stringify({ type: 'backup-next', id: m.id, i: m.i }) }));
    },
  };
  const transport = createPageTransport({ bridge: { getPort: () => port, onPort: () => {} } });
  for (const [text, chunkSize] of [['ab😀cd😀😀e', 3], ['😀😀😀', 2], ['a😀', 2], ['abcdef', 3]]) {
    sent.length = 0;
    await transport.sendBackup(text, { chunkSize });
    assert.equal(sent.map((m) => m.data).join(''), text);
    for (const m of sent) {
      assert.equal(Buffer.from(m.data, 'utf8').toString('utf8'), m.data, `ペアの片割れがある ${JSON.stringify(m.data)}`);
      assert.ok(m.data.length >= 1 && m.data.length <= chunkSize);
    }
    assert.deepEqual(sent.map((m) => [m.i, m.n]), sent.map((_, i) => [i, sent.length]));
  }
});

await t('Store の形: 約束の関数がそろい、画面が使う形で返る（設定・家族・予定・祝日・書き出し・読み込み）', async () => {
  const names = ['isSetupDone', 'getSettings', 'setSettings', 'members', 'saveMember', 'events', 'saveEvent', 'deleteEvent', 'days',
    'syncStatus', 'devices', 'createInvite', 'joinWithQr', 'approveJoin', 'cancelJoin', 'removeDevice', 'exportFile', 'importFile',
    'completeSetup', 'removeMember', 'appInfo', 'checkUpdate', 'dismissConflict', 'comments', 'addComment', 'photos',
    'pendingJoins', 'acceptJoin', 'rejectJoin'];
  for (const n of names) assert.equal(typeof A.page[n], 'function', n);
  const s = await A.page.getSettings();
  assert.equal(s.theme, 'washi'); assert.equal(s.serverUrl, ''); assert.equal(s.notify.familyChange, true);
  const s2 = await A.page.setSettings({ theme: 'sumi', notify: { mine: true } });
  assert.equal(s2.theme, 'sumi'); assert.deepEqual(s2.notify, { familyChange: true, beforeEvent: true, mine: true });
  assert.deepEqual(await A.page.appInfo(), { version: '1.0.23', buildDate: '2026-12-27' });
  assert.deepEqual(await A.page.checkUpdate(), { latest: '1.0.23', hasUpdate: false, url: '' });
  assert.deepEqual(await A.page.comments('x'), []); assert.deepEqual(await A.page.photos('x'), []);
  const mem = (await A.page.members()).find((m) => m.name === 'そうた');
  assert.deepEqual(Object.keys(mem).sort(), ['birthday', 'color', 'hasDevice', 'id', 'isMe', 'name']);
  assert.equal(mem.hasDevice, false, '端末の無い家族');
  const rem = await A.page.removeMember(mem.id);
  assert.equal(rem, true);
  assert.ok(!(await A.page.members()).some((m) => m.id === mem.id));
  const days = await A.page.days('2026-12-24', '2027-01-02');
  assert.equal(days.length, 10);
  assert.deepEqual(Object.keys(days[0]).sort(), ['birthdays', 'date', 'holiday', 'rokuyo']);
  assert.equal(days.find((d) => d.date === '2027-01-01').holiday, '元日');
  const e = (await A.page.events(dayStr(0), dayStr(30)))[0];
  for (const k of ['id', 'title', 'allDay', 'start', 'end', 'members', 'color', 'memo', 'repeat', 'reminders', 'private', 'commentCount', 'hasPhoto', 'date', 'updatedBy', 'updatedAt', 'conflict']) assert.ok(k in e, k);
  // 書き出し→別の組で読み込み
  const out = await A.page.exportFile();
  assert.match(out.filename, /^tsunagu-cal-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const G2 = await createFamily(net, 'べつの家', '#111111');
  await G2.page.importFile(out.blob);
  await settle(net);
  const orig = (await A.page.events('2026-01-01', '2028-12-31')).filter((x) => !x.private || true);
  const imp = await G2.page.events('2026-01-01', '2028-12-31');
  assert.equal(imp.length, orig.length, '全件戻る');
  assert.deepEqual(imp.map((x) => x.title), orig.map((x) => x.title));
  assert.deepEqual(await G2.page.importFile(JSON.stringify({ events: [] })), { clipped: 0 });
  await assert.rejects(G2.page.importFile('{"x":1}'), /書き出しファイル/);
  net.devices = net.devices.filter((d) => d !== G2);
});

// ======================================================================
// 査読で見つかった高い指摘の直し（2026-12-16）。それぞれ新しい世界（Net）で、3台の家族を作って確かめる。
// ======================================================================
async function threeFamily(names = ['A', 'B', 'C']) {
  const n = new Net();
  const a = await createFamily(n, names[0], '#2f6db5');
  const { X: b } = await joinFamily(n, a, names[1], '#b4472f');
  const { X: c } = await joinFamily(n, a, names[2], '#2d7a35');
  await settle(n);
  return { net: n, A: a, B: b, C: c };
}
const decodeQr = (text) => JSON.parse(new TextDecoder().decode(unb64u(text)));

await t('⑫ 時計が1日進んだ端末の予定を、他の端末が後から直しても全員が同じ中身にそろい、直した方が残る（記録の HLC は誰も書き換えない）', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  c.offset = DAY;
  const fut = await c.page.saveEvent(ev('future', 3));
  await settle(n);
  c.offset = 0;
  const hC = (await c.storage.get('events', fut.id)).hlc;
  for (const d of [a, b]) assert.equal((await d.storage.get('events', fut.id)).hlc, hC, `${d.name} の記録の HLC は C の印のまま`);
  T.ms += 60000;
  await a.page.saveEvent({ id: fut.id, title: 'A が後から直した' });
  await settle(n);
  const state = await sameState([a, b, c]);
  assert.ok(state.includes('A が後から直した') && !state.includes('"future"'), '直した方が全員に残る');
  const hs = [];
  for (const d of [a, b, c]) hs.push((await d.storage.get('events', fut.id)).hlc);
  assert.equal(new Set(hs).size, 1, `記録の印が全員同じ（${hs.join(' / ')}）`);
  T.ms += 60000;
  await b.page.saveEvent({ id: fut.id, title: 'B がさらに直した' });
  await settle(n);
  assert.ok((await sameState([a, b, c])).includes('B がさらに直した'));
  for (const d of [a, b]) assert.ok((await d.storage.get('meta', 'hlc')).p <= T.ms + H.MAX_FUTURE_MS, `${d.name} の時計は今＋5分より先へ飛ばない`);
});

await t('⑬ 28 日を超えて不在だった端末が戻ると、全部の写し（snap）で1回だけそろい（墓標も）、その後の送り合いにデータは0通', async () => {
  const n = new Net();
  const a = await createFamily(n, 'A', '#2f6db5');
  const { X: b } = await joinFamily(n, a, 'B', '#b4472f');
  const aId = await a.id();
  b.dropIncoming = true; b.pageOpen = false;
  const wa = await a.page.saveEvent(ev('不在の間の予定', 11));
  const gone = await a.page.saveEvent(ev('不在の間に消す予定', 12));
  await a.page.deleteEvent(gone.id);
  await settle(n);
  T.ms += 29 * DAY;
  await a.page.sync(); await settle(n);
  assert.equal((await a.storage.getAll('outbox')).length, 0, '28 日たった控えは掃除済み');
  b.dropIncoming = false; b.pageOpen = true; b.dropped = [];
  await b.page.onOpen(); await settle(n);
  assert.ok(await b.storage.get('events', wa.id), 'B に不在の間の予定が届いた');
  assert.equal((await b.storage.get('events', gone.id)).deleted, true, '墓標も届いた');
  await sameState([a, b]);
  assert.equal(b.results.filter((r) => r.kind === 'snap').length, 1, '全部の写しは1回だけ');
  assert.equal((await b.storage.get('meta', 'vec'))[aId].b, await a.storage.get('meta', 'seq'), 'B の「受け取り済み」が A の最新に届いた');
  await a.page.saveEvent(ev('戻った後の予定', 13)); await settle(n);
  assert.equal((await b.page.events(dayStr(13), dayStr(13))).length, 1, '戻った後の変更も普通に届く');
  for (let i = 0; i < 4; i++) {
    T.ms += 11 * 60000;
    const m = n.log.length;
    await a.page.sync(); await b.page.sync(); await settle(n); // 1 回目は B の「受け取り済み」を A が知る確かめ合い（最後の1件の送り直しだけは起こり得る）
    const sent = n.log.slice(m).filter((l) => l.kind !== 'ping').map((l) => l.from + '>' + l.to + ':' + l.kind);
    if (i === 0) assert.ok(sent.every((x) => x === 'A>B:ev') && sent.length <= 1, `1 回目: ${sent.join(' ')}`);
    else assert.equal(sent.length, 0, `${i + 1} 回目の確かめ合いにデータの送りは0通（${sent.join(' ')}）`);
  }
  assert.equal(b.results.filter((r) => r.kind === 'snap').length, 1, 'その後も全部の写しは増えない');
});

await t('⑭ welcome が落ちても、加わる側が頁を開くたびに join を送り直し（24 時間まで）、招く側が welcome を送り直す。落ちたままでも招く側は VAPID を替えない', async () => {
  const n = new Net();
  const a = await createFamily(n, 'A', '#2f6db5');
  const { X: b } = await joinFamily(n, a, 'B', '#b4472f');
  await a.page.saveEvent(ev('welcome に入る予定', 15));
  const X = new Device(n, 'D', {});
  await X.page.saveMember({ name: 'D', color: '#445566', isMe: true });
  const inv = await a.page.createInvite();
  await X.page.joinWithQr(inv.qrText);
  await settle(n);
  const [pend] = await a.page.pendingJoins();
  X.dropIncoming = true;                               // welcome が届かない（push は受け付けたが、端末が受け取れなかった）
  await accept(n, a, X, pend.id);
  await settle(n);
  assert.ok(X.dropped.length > 0, 'welcome は落ちた');
  assert.notEqual((await X.storage.get('meta', 'join')).state, 'welcomed');
  assert.equal((await X.page.syncStatus()).joining, 'code', '数字を伝えて、招いた人の受け入れ待ち');
  const vapidBefore = (await a.page._ensureSelf()).vapid.pub;
  assert.equal(vapidBefore, decodeQr(inv.qrText).inviter.vapid.pub, '受け取りが確かめられるまで VAPID は替えない');
  X.dropIncoming = false; X.dropped = [];
  T.ms += 15 * 60000;                                   // 招待の期限（10 分）は過ぎたが、24 時間以内
  const before = n.log.length;
  await X.page.onOpen(); await settle(n);
  assert.equal((await X.page.syncStatus()).joining, 'confirm', '頁を開いたら join を送り直して welcome が届いた');
  await sayYes(n, X);
  assert.equal(await X.snap(), await a.snap());
  assert.equal(n.log.slice(before).filter((l) => l.from === 'D' && l.kind === 'join').length >= 1, true, 'join の送り直し');
  assert.ok(n.log.slice(before).some((l) => l.from === 'A' && l.to === 'D' && (l.kind === 'welcome')), 'welcome の送り直し');
  assert.equal((await X.page.syncStatus()).joining, null);
  assert.notEqual((await a.page._ensureSelf()).vapid.pub, vapidBefore, '受け取りが確かめられたので VAPID を替えた');
  await sameState([a, b, X]);
  // 24 時間を過ぎたら送り直さない
  const Y = new Device(n, 'E', {});
  await Y.page.saveMember({ name: 'E', color: '#445566', isMe: true });
  const inv2 = await a.page.createInvite();
  await Y.page.joinWithQr(inv2.qrText);
  await settle(n);
  T.ms += 25 * 3600 * 1000;
  const m2 = n.log.length;
  await Y.page.onOpen(); await settle(n);
  assert.equal(n.log.slice(m2).filter((l) => l.from === 'E' && l.kind === 'join').length, 0, '24 時間を過ぎたら送り直さない');
  assert.equal((await Y.page.syncStatus()).joining, 'expired');
  await assert.rejects(X.page.joinWithQr((await a.page.createInvite()).qrText), /すでにグループに入っています/); // 入り終わった端末は断る
  // 24 時間たって諦めた端末は、新しい QR でやり直せる
  await Y.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  const [pY] = await a.page.pendingJoins();
  assert.ok(pY, '新しい申し込みが立つ');
  await accept(n, a, Y, pY.id);
  assert.equal((await Y.storage.get('meta', 'join')).state, 'welcomed');
  assert.equal((await Y.page.syncStatus()).joining, null);
});

await t('⑭ 続き: welcome の「受け取り済み」は組み立ての前の seq（組み立て中に変更があっても、後で届く）', async () => {
  const n = new Net();
  const a = await createFamily(n, 'A', '#2f6db5');
  const X = new Device(n, 'D', {});
  await X.page.saveMember({ name: 'D', color: '#445566', isMe: true });
  const inv = await a.page.createInvite();
  await X.page.joinWithQr(inv.qrText);
  await settle(n);
  const [pend] = await a.page.pendingJoins();
  const orig = a.storage.getAll.bind(a.storage);
  let armed = true;
  a.storage.getAll = async (s) => {
    const r = await orig(s);
    if (s === 'events' && armed) { armed = false; await a.page.saveEvent(ev('組み立て中の変更', 20)); } // 予定を読んだ「後」に変更が入る
    return r;
  };
  await accept(n, a, X, pend.id);
  a.storage.getAll = orig;
  await settle(n);
  assert.equal(armed, false, '組み立て中に変更を入れた');
  assert.equal((await X.page.events(dayStr(20), dayStr(20))).length, 1, '組み立て中の変更も X に届いた（取りこぼさない）');
  await sameState([a, X]);
});

await t('⑮ 送り手を確かめる: 外した C が A を名乗った予定・偽の端末の記録・他の端末を外す偽の中身を、B が全部捨てる（署名なし・他人の署名も）', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const aId = await a.id(), bId = await b.id(), cId = await c.id();
  await a.page.removeDevice(cId); await settle(n);
  const g = await c.storage.get('meta', 'group');
  const cSelf = await c.page._ensureSelf();
  const aSelf = await a.page._ensureSelf();
  let hlcN = 1;
  const nextH = (id) => H.format(T.ms + 1000 + (hlcN++), 0, id);
  /** victim へ、attacker が組の鍵で作った封筒を送る。sign: 署名に使う鍵（無ければ署名なし） */
  async function forge(victim, envp, sign) {
    const wires = await P.toWire(g, envp, { sign: sign ? (text) => I.signText(sign, text) : undefined });
    const vdev = await c.storage.get('devices', await victim.id());
    for (const w of wires) await n.deliver(c, await buildPushRequest({ sub: vdev.sub, vapidPublicKey: vdev.vapid.pub, vapidPrivateKey: vdev.vapid.priv, payload: w }));
    await settle(n);
  }
  const evBody = (id, title, by) => ({ id, title, allDay: true, start: dayStr(9), end: dayStr(9), hlc: nextH(by), dev: by, updatedBy: 'x' });
  const mk = (from, kind, body) => ({ v: 1, g: g.groupId, from, seq: 0, hlc: nextH(from), kind, vec: {}, body });
  const bDevBefore = JSON.stringify((await b.storage.getAll('devices')).map((d) => [d.id, d.removed]));

  // 道具の確かめ: A 本人の鍵で署名した同じ形の封筒は受け取られる（拒否が道具の不備のせいでない事）
  await forge(b, mk(aId, 'ev', evBody('ok-1', '本物の A の署名', aId)), aSelf.signKey);
  assert.equal((await b.storage.get('events', 'ok-1'))?.title, '本物の A の署名');

  // 1. 外した C が A を名乗った予定（C の鍵で署名・署名なし・でたらめな署名）
  await forge(b, mk(aId, 'ev', evBody('forged-1', 'C の鍵で A を名乗る', aId)), cSelf.signKey);
  await forge(b, mk(aId, 'ev', evBody('forged-2', '署名なし', aId)), null);
  await forge(b, mk(aId, 'ev', evBody('forged-3', 'C 自身（外された）', cId)), cSelf.signKey);
  const other = await I.generateSignKey();
  await forge(b, mk(aId, 'ev', evBody('forged-4', '知らない鍵', aId)), other);
  for (const id of ['forged-1', 'forged-2', 'forged-3', 'forged-4']) assert.equal(await b.storage.get('events', id), undefined, `${id} は捨てられた`);

  // 2. 偽の端末の記録（C 自身の購読・VAPID を持つ偽の端末を組へ入れようとする）
  const evil = { id: 'evil1', memberId: 'm-x', name: 'evil', kind: 'pc', sub: c.sub, vapid: cSelf.vapid, signPub: cSelf.signKey.pub, removed: false, hlc: nextH('evil1'), dev: 'evil1' };
  await forge(b, mk(aId, 'dev', evil), cSelf.signKey);
  await forge(b, mk('evil1', 'dev', evil), cSelf.signKey);
  await forge(b, mk(cId, 'dev', { ...evil, id: 'evil2' }), cSelf.signKey);
  assert.equal(await b.storage.get('devices', 'evil1'), undefined);
  assert.equal(await b.storage.get('devices', 'evil2'), undefined);

  // 3. 他の端末を外す偽の中身（A を外す・B 自身を外す）
  const aRec = await b.storage.get('devices', aId), bRec = await b.storage.get('devices', bId);
  await forge(b, mk(aId, 'dev', { ...aRec, removed: true, hlc: nextH(aId) }), cSelf.signKey);
  await forge(b, mk(cId, 'dev', { ...aRec, removed: true, hlc: nextH(cId) }), cSelf.signKey);
  await forge(b, mk(aId, 'dev', { ...bRec, removed: true, hlc: nextH(aId) }), null);
  assert.equal(JSON.stringify((await b.storage.getAll('devices')).map((d) => [d.id, d.removed])), bDevBefore, '端末の記録は変わらない');
  assert.ok(!(await b.storage.get('meta', 'removedSelf')), 'B は外された事にならない');

  // 捨てた理由が結果に残り、その後も A・B は普通に送り合える・C へは1通も送らない
  assert.ok(b.results.filter((r) => r.ignored).length >= 8, '捨てた物が結果に残る');
  const mark = n.log.length;
  await b.page.saveEvent(ev('偽物の後の B', 30)); await a.page.saveEvent(ev('偽物の後の A', 31)); await settle(n);
  assert.equal((await a.page.events(dayStr(30), dayStr(30))).length, 1);
  assert.equal((await b.page.events(dayStr(31), dayStr(31))).length, 1);
  assert.equal(n.log.slice(mark).filter((l) => l.to === 'C').length, 0, 'C へは送らない');
});

await t('⑯ 招待の QR に組の鍵は入らない。確認コードは6桁で両方の画面が同じ。受け入れていない端末には組の鍵も予定も渡さない', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const group = await a.storage.get('meta', 'group');
  const inv = await a.page.createInvite();
  const raw = new TextDecoder().decode(unb64u(inv.qrText));
  const qr = JSON.parse(raw);
  assert.ok(!raw.includes(group.groupKey), 'QR に組の鍵が入っていない');
  assert.equal(qr.k, undefined);
  assert.equal(qr.g, group.groupId);
  const aSelf = await a.page._ensureSelf();
  assert.equal(qr.inviter.id, aSelf.deviceId);
  assert.deepEqual(qr.inviter.sub, aSelf.sub);
  assert.deepEqual(qr.inviter.vapid, aSelf.vapid, '招く端末の VAPID の鍵対（push を送るのに要る）');
  assert.ok(typeof qr.ek === 'string' && typeof qr.nonce === 'string');
  assert.equal(qr.exp - T.ms, 10 * 60 * 1000, '期限は10分');
  assert.equal(inv.code, '', '確認の数字は加わる側の画面にだけ出る');
  // 同じ QR を読む2台（X と M）
  const X = new Device(n, 'D', {}); await X.page.saveMember({ name: 'D', color: '#445566', isMe: true });
  const M = new Device(n, 'M', {}); await M.page.saveMember({ name: 'M', color: '#000000', isMe: true });
  // M が先に申し込む: 申し込みは1件並び、数字は M の画面の物
  await M.page.joinWithQr(inv.qrText);
  await settle(n);
  let pend = await a.page.pendingJoins();
  assert.equal(pend.length, 1);
  assert.deepEqual(Object.keys(pend[0]).sort(), ['at', 'deviceName', 'id', 'left']);
  assert.match(pend[0].at, /^\d{4}-\d\d-\d\dT/);
  const pM = pend[0];
  assert.equal(pM.deviceName, 'スマホ', '名乗った名前は出さない');
  // 同じ招待に X も申し込む: X には数字が出ない（先の M だけ）。M の数字を聞いていない招く人は、招待を作り直す
  await X.page.joinWithQr(inv.qrText);
  await settle(n);
  assert.equal((await M.page.syncStatus()).joining, 'code');
  assert.deepEqual([(await X.page.syncStatus()).joining, (await X.page.syncStatus()).joinCode], ['waiting', null]);
  assert.equal((await a.page.pendingJoins()).length, 1, '控えは先の1件だけ');
  await a.page.rejectJoin(pM.id); await settle(n);
  await assert.rejects(a.page.acceptJoin(pM.id, '000000'), /受け入れられません/);
  // 招待を作り直して、X だけが申し込む
  const inv2 = await a.page.createInvite();
  await X.page.joinWithQr(inv2.qrText);
  await settle(n);
  pend = await a.page.pendingJoins();
  assert.equal(pend.length, 1);
  const pX = pend[0];
  // 受け入れる前は、組の鍵も予定も渡らない
  assert.equal(await X.storage.get('meta', 'group'), undefined);
  assert.equal((await X.page.events('2026-01-01', '2028-12-31')).length, 0);
  assert.equal((await a.page.devices()).length, 3, '端末はまだ増えない');
  assert.equal(await X.page.isSetupDone(), false, '［はい］を押すまで済みにしない');
  // X を受け入れる
  await accept(n, a, X, pX.id);
  await settle(n);
  assert.deepEqual(await X.storage.get('meta', 'group'), group, '受け入れで組の鍵が渡った');
  assert.equal((await X.page.syncStatus()).joining, null);
  assert.equal(await X.snap(), await a.snap());
  assert.equal((await a.page.devices()).length, 4);
  assert.equal(await X.page.isSetupDone(), true);
  // 受け入れていない M は何も受け取れない・端末にもならない
  await assert.rejects(a.page.acceptJoin(pM.id, '000000'), /受け入れられません/);
  await M.page.onOpen(); await settle(n);
  assert.equal(await M.storage.get('meta', 'group'), undefined, 'M は組の鍵を持たない');
  assert.equal((await M.page.events('2026-01-01', '2028-12-31')).length, 0);
  assert.ok(!(await a.page.devices()).some((d) => d.name.startsWith('M')), 'M は端末に入らない');
  assert.equal((await a.page.pendingJoins()).length, 0);
  // 新しい端末の記録は、招いた端末の署名つきで他の端末（B）へ回り、B はその端末の予定を受け取れる
  const xId = await X.id();
  assert.equal((await b.storage.get('devices', xId)).signPub, (await X.page._ensureSelf()).signKey.pub, 'B は新しい端末の署名の公開鍵を知った');
  await X.page.saveEvent(ev('新しい端末から B へ', 40)); await settle(n);
  assert.equal((await b.page.events(dayStr(40), dayStr(40))).length, 1);
  await b.page.saveEvent(ev('B から新しい端末へ', 41)); await settle(n);
  assert.equal((await X.page.events(dayStr(41), dayStr(41))).length, 1);
  await sameState([a, b, X]);
});

await t('⑯ 続き: 招待が済むと、招く端末の VAPID の鍵対と購読が替わり、古い宛先への送りは配達で 410 になる。新しい記録は署名つきで他の端末へ回る', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const oldSelf = await a.page._ensureSelf();
  const oldVapid = oldSelf.vapid, oldSub = oldSelf.sub;
  const inv = await a.page.createInvite();
  const qr = decodeQr(inv.qrText);
  const probe = async (label) => {
    const req = await buildPushRequest({ sub: qr.inviter.sub, vapidPublicKey: qr.inviter.vapid.pub, vapidPrivateKey: qr.inviter.vapid.priv, payload: { g: 'x', iv: 'x', ct: 'x' } });
    return n.deliver(b, req);
  };
  assert.equal((await probe()).status, 201, '招待の途中は宛先をまだ替えない');
  const X = new Device(n, 'D', {}); await X.page.saveMember({ name: 'D', color: '#445566', isMe: true });
  await X.page.joinWithQr(inv.qrText); await settle(n);
  const [pend] = await a.page.pendingJoins();
  await accept(n, a, X, pend.id);
  const nu = await a.page._ensureSelf();
  assert.notEqual(nu.vapid.pub, oldVapid.pub, 'VAPID の鍵対が替わった');
  assert.notEqual(nu.vapid.priv, oldVapid.priv);
  assert.notEqual(nu.sub.p256dh, oldSub.p256dh, '購読も作り直した');
  assert.equal((await probe()).status, 410, '古い宛先（QR に出た購読）への送りは配達で断られる');
  // 新しい記録（署名つき）が他の端末へ回った
  for (const d of [b, X]) {
    const rec = await d.storage.get('devices', oldSelf.deviceId);
    assert.equal(rec.vapid.pub, nu.vapid.pub, `${d.name} は A の新しい VAPID を知った`);
    assert.equal(rec.sub.p256dh, nu.sub.p256dh);
  }
  const mark = n.log.length;
  await b.page.saveEvent(ev('替えた後の B', 50)); await a.page.saveEvent(ev('替えた後の A', 51)); await settle(n);
  assert.equal((await a.page.events(dayStr(50), dayStr(50))).length, 1, 'B から A へ届く');
  assert.equal((await b.page.events(dayStr(51), dayStr(51))).length, 1, 'A から B へ届く');
  assert.ok(n.log.slice(mark).every((l) => l.status === 201));
  await sameState([a, b, X]);

  // 断る: 断った相手は参加できず、招待が済んだので VAPID は再び替わる
  const before = (await a.page._ensureSelf()).vapid.pub;
  const inv2 = await a.page.createInvite();
  const Y = new Device(n, 'E', {}); await Y.page.saveMember({ name: 'E', color: '#445566', isMe: true });
  await Y.page.joinWithQr(inv2.qrText); await settle(n);
  const [p2] = await a.page.pendingJoins();
  assert.equal((await a.page._ensureSelf()).vapid.pub, before, '申し込みの途中は替えない');
  await a.page.rejectJoin(p2.id); await settle(n);
  assert.equal((await a.page.pendingJoins()).length, 0);
  assert.notEqual((await a.page._ensureSelf()).vapid.pub, before, '断って済んだので VAPID を替えた');
  await assert.rejects(a.page.acceptJoin(p2.id), /受け入れられません/);
  T.ms += 20 * 60000;
  await Y.page.onOpen(); await settle(n);
  assert.equal(await Y.storage.get('meta', 'group'), undefined, '断られた端末は参加できない');
  assert.equal((await Y.page.events('2026-01-01', '2028-12-31')).length, 0);
  assert.ok(!(await a.page.devices()).some((d) => d.name.startsWith('E')));

  // 期限切れ: 誰も参加しないまま10分たつと、次に頁が開いた時に VAPID を替える
  const before2 = (await a.page._ensureSelf()).vapid.pub;
  await a.page.createInvite();
  T.ms += 25 * 60000;
  await a.page.onOpen(); await settle(n);
  assert.notEqual((await a.page._ensureSelf()).vapid.pub, before2, '期限切れで済んだので VAPID を替えた');
  await sameState([a, b, X]);
});

// ======================================================================
// 再査読の指摘の直し（2026-12-16 2回目）。test/probes/ の再現の台本（run1・run2）を、結果を確かめる試験の形にしたもの。
// ======================================================================
/** attacker（組に入っている端末・自分の署名の鍵で署名する）が、victim へ、kind の封筒を組の鍵で包んで直に送る。envHlc＝封筒の HLC */
async function forgeTo(n, attacker, victim, kind, body, { envHlc = H.format(T.ms, 0, 'f'), from = null } = {}) {
  const self = await attacker.page._ensureSelf();
  const g = await attacker.storage.get('meta', 'group');
  const to = await attacker.storage.get('devices', await victim.id());
  const envp = { v: 1, g: g.groupId, from: from || self.deviceId, seq: 0, hlc: envHlc, kind, vec: {}, body };
  for (const w of await P.toWire(g, envp, { sign: (text) => I.signText(self.signKey, text) })) {
    await n.deliver(attacker, await buildPushRequest({ sub: to.sub, vapidPublicKey: to.vapid.pub, vapidPrivateKey: to.vapid.priv, payload: w }));
  }
  await settle(n);
}
const bare = ({ hlc, dev, ...r }) => r; // 端末の記録から hlc・dev を外した物（署名つきで送り直す時の中身）

await t('⑰ HLC の回数が 99999 を超えても、物理の時刻を1つ進めて形が正しいまま（tick・after・receive）', async () => {
  const old = '0000001000000:99999:abcd';
  const a = H.after(old, 'x');
  assert.ok(H.isValid(a), `after: ${a}`);
  assert.ok(H.compare(a, old) > 0, 'after は元より後');
  const tk = H.tick({ p: 1000000, c: 99999 }, 1000000, 'x');
  assert.ok(H.isValid(tk.hlc), `tick: ${tk.hlc}`);
  assert.ok(H.compare(tk.hlc, old) > 0);
  const rc = H.receive({ p: 1000000, c: 99999 }, old, 1000000);
  assert.ok(rc.state.c <= 99999 && rc.state.p >= 1000000, `receive の状態 ${JSON.stringify(rc.state)}`);
  assert.ok(H.isValid(H.format(rc.state.p, rc.state.c, 'x')));
  const rc2 = H.receive(null, old, 1000000);
  assert.ok(rc2.state.c <= 99999);
});

await t('⑱ 高1: 外された端末（C）が先の時刻の自分の記録を配って居座ろうとしても、全員が外したままになり、外す知らせの送り直しも止まる。先の記録は保留（件数が syncStatus に出る）', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const D = (await joinFamily(n, a, 'D', '#2d7a99')).X;
  const cId = await c.id();
  const IMM = '9999999999999:99999:zzzz';
  const cr = bare(await c.storage.get('devices', cId));
  for (const to of [a, b, D]) await forgeTo(n, c, to, 'dev', { ...cr, removed: false, hlc: IMM, dev: cId });
  for (const d of [a, b, D]) {
    assert.notEqual((await d.storage.get('devices', cId)).hlc, IMM, `${d.name} は先の時刻の記録をそのまま入れない`);
    assert.equal((await d.page.syncStatus()).heldCount, 1, `${d.name} は保留 1 件`);
  }
  await a.page.removeDevice(cId); await settle(n);
  for (const d of [a, b, D]) {
    assert.equal((await d.storage.get('devices', cId)).removed, true, `${d.name} も C を外した`);
    assert.ok(!(await d.page.devices()).some((x) => x.id === cId));
    assert.equal((await d.page.syncStatus()).heldCount, 0, `${d.name}: 外した端末の保留は消える`);
  }
  const m = n.log.length;
  await b.page.saveEvent(ev('外した後の B', 2)); await settle(n);
  assert.equal(n.log.slice(m).filter((l) => l.to === 'C').length, 0, 'C へは送らない');
  // 外す知らせの送り直しが止まる: B・D が受け取れたので A の控えが空になる
  T.ms += 11 * 60000;
  for (const d of [b, D, a]) await d.page.sync();
  await settle(n);
  assert.equal((await a.storage.getAll('outbox')).length, 0, 'A の控え（外す知らせ）が片付いた');
  // 外した後に C が自分の記録をまた配っても（外された端末の署名は受けない・先の時刻でも）、外したまま
  await forgeTo(n, c, b, 'dev', { ...cr, removed: false, hlc: H.format(T.ms + 1000, 0, cId), dev: cId });
  assert.equal((await b.storage.get('devices', cId)).removed, true);
});

await t('⑲ 高2: 外す知らせが B へ届く前に、C が先の時刻の自分の記録を B へ送っても、知らせが届いた後は B も外したまま。B の写しや welcome で C が生き返らない', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const cId = await c.id();
  b.dropIncoming = true;                               // B へ「C を外す」知らせが届かない
  await a.page.removeDevice(cId); await settle(n);
  assert.ok(b.dropped.length > 0);
  b.dropIncoming = false;
  const q = b.dropped; b.dropped = [];                 // 外す知らせは、まだ B に届いていない（遅れている）
  const cr = bare(await c.storage.get('devices', cId));
  await forgeTo(n, c, b, 'dev', { ...cr, removed: false, hlc: H.format(T.ms + 365 * DAY, 0, cId), dev: cId }); // 1年先の自分の記録
  assert.equal((await b.storage.get('devices', cId)).removed, false, '知らせが届く前は、B から見て C は組の端末');
  for (const w of q) await b.pushIn(w);
  await settle(n);
  assert.equal((await b.storage.get('devices', cId)).removed, true, '外す知らせが届いたら B も外す');
  assert.equal((await b.page.syncStatus()).heldCount, 0);
  // B の写し（welcome）で新しい端末へ渡っても、C は外れたまま
  const E = (await joinFamily(n, b, 'E', '#445566')).X;
  assert.equal((await E.storage.get('devices', cId)).removed, true, 'B の welcome で C が生き返らない');
  assert.ok(!(await E.page.devices()).some((x) => x.id === cId));
  // B の全部の写し（snap）を A へ送っても、A の外した印は変わらない
  await b.page.sync({ force: true }); await settle(n);
  assert.equal((await a.storage.get('devices', cId)).removed, true);
  assert.equal((await b.storage.get('devices', cId)).removed, true);
});

await t('⑳ 今より1日を超えて先の記録（予定・家族）は書き換えずに保留し、時刻が追いついたら受ける。件数は syncStatus に出る', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  c.offset = 2 * DAY;
  const fut = await c.page.saveEvent(ev('先の予定', 5));
  const futM = await c.page.saveMember({ name: '先の人', color: '#123456' });
  await settle(n);
  c.offset = 0;
  const hC = (await c.storage.get('events', fut.id)).hlc;
  for (const d of [a, b]) {
    assert.equal(await d.storage.get('events', fut.id), undefined, `${d.name} の予定にはまだ入らない`);
    assert.equal((await d.page.members()).some((x) => x.id === futM.id), false, `${d.name} の家族にもまだ入らない`);
    assert.equal((await d.page.syncStatus()).heldCount, 2, `${d.name}: 保留 2 件`);
  }
  T.ms += 90 * 60000;
  await a.page.sync(); await settle(n);
  assert.equal((await a.page.syncStatus()).heldCount, 2, '1日以内まで追いつくまでは保留のまま');
  T.ms += 1.5 * DAY;                                    // 先の記録が「今から 1 日以内」になる
  await a.page.sync(); await b.page.onOpen(); await settle(n);
  for (const d of [a, b]) {
    const raw = await d.storage.get('events', fut.id);
    assert.ok(raw, `${d.name} に受け入れた`);
    assert.equal(raw.hlc, hC, `${d.name}: 記録の HLC は書き換えない`);
    assert.ok((await d.page.members()).some((x) => x.id === futM.id), `${d.name} の家族にも入った`);
    assert.equal((await d.page.syncStatus()).heldCount, 0, `${d.name}: 保留は空`);
  }
});

await t('㉑ 1つの招待に2件目の申し込みが来ても、控えも返事もせず、先の申し込みはそのまま（後から来た人は邪魔できない）。招く側に「ほかの端末からも申し込みがあった」印が立ち、作り直すと消える', async () => {
  const { net: n, A: a } = await threeFamily();
  const inv = await a.page.createInvite();
  const X = new Device(n, 'D', {}); await X.page.saveMember({ name: 'D', color: '#445566', isMe: true });
  const Y = new Device(n, 'E', {}); await Y.page.saveMember({ name: 'E', color: '#445566', isMe: true });
  await X.page.joinWithQr(inv.qrText); await settle(n);
  const [first] = await a.page.pendingJoins();
  assert.equal((await a.page.syncStatus()).joinOthers, false, '1件の間は印なし');
  const mark = n.log.length;
  await Y.page.joinWithQr(inv.qrText); await settle(n);
  assert.deepEqual((await a.page.pendingJoins()).map((p) => p.id), [first.id], '先の申し込みはそのまま');
  assert.equal((await a.page.syncStatus()).joinOthers, true);
  assert.equal(n.log.slice(mark).filter((l) => l.from === 'A').length, 0, '2件目へは何も返さない');
  assert.deepEqual([(await Y.page.syncStatus()).joining, (await Y.page.syncStatus()).joinCode], ['waiting', null], '数字は出ない');
  await accept(n, a, X, first.id);
  assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
  // 待っている2件目は、招待が済んだ後の送り直しで「使えなくなった」と伝わる。新しい QR で普通に加われる
  a.subscribed = true;
  const inv2 = await a.page.createInvite();
  assert.equal((await a.page.syncStatus()).joinOthers, false, '招待を作り直したら印は消える');
  await Y.page.joinWithQr(inv2.qrText); await settle(n);
  await accept(n, a, Y, (await a.page.pendingJoins())[0].id);
  assert.equal((await Y.page.syncStatus()).joining, null);
});

await t('㉒ 断りを加わる側へ伝える: rejectJoin で相手の joining が rejected になり join の送り直しも止まる。届かなかった時は、相手が join を送り直した時にもう一度伝える', async () => {
  const { net: n, A: a } = await threeFamily();
  const X = new Device(n, 'D', {}); await X.page.saveMember({ name: 'D', color: '#445566', isMe: true });
  const inv = await a.page.createInvite();
  await X.page.joinWithQr(inv.qrText); await settle(n);
  assert.equal((await X.page.syncStatus()).joining, 'code');
  const [p1] = await a.page.pendingJoins();
  const m = n.log.length;
  await a.page.rejectJoin(p1.id); await settle(n);
  assert.ok(n.log.slice(m).some((l) => l.from === 'A' && l.to === 'D' && l.kind === 'reject'), '断りが加わる側へ送られた');
  assert.equal((await X.page.syncStatus()).joining, 'rejected');
  assert.equal((await X.results.filter((r) => r.kind === 'reject').pop()).notification.silent, false, '断られた事は通知にも出る');
  T.ms += 5 * 60000;
  const m2 = n.log.length;
  await X.page.onOpen(); await settle(n);
  assert.equal(n.log.slice(m2).filter((l) => l.from === 'D' && l.kind === 'join').length, 0, '断られたら join を送り直さない');
  // 断りが落ちた場合（別の招待がまだ開いている間は、招く側の VAPID はそのまま＝相手の join の送り直しが届く）
  const Y = new Device(n, 'E', {}); await Y.page.saveMember({ name: 'E', color: '#445566', isMe: true });
  const inv2 = await a.page.createInvite();
  await Y.page.joinWithQr(inv2.qrText); await settle(n);
  const [p2] = await a.page.pendingJoins();
  await a.page.createInvite(); // 別の招待（まだ誰も申し込まない）
  Y.dropIncoming = true;
  await a.page.rejectJoin(p2.id); await settle(n);
  assert.equal((await Y.page.syncStatus()).joining, 'code', '断りが落ちたので、まだ待っている表示');
  Y.dropIncoming = false; Y.dropped = [];
  T.ms += 5 * 60000;
  await Y.page.onOpen(); await settle(n);
  assert.equal((await Y.page.syncStatus()).joining, 'rejected', 'join の送り直しに、断りがもう一度返った');
  // 断られた端末は、新しい QR でやり直せる
  const jY = await Y.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  const [p3] = await a.page.pendingJoins();
  await accept(n, a, Y, p3.id);
  assert.equal((await Y.storage.get('meta', 'join')).state, 'welcomed');
});

await t('㉓ 中2: VAPID の作り直しで購読が取れなかった時は、古い鍵と宛先のまま（空の宛先を配らない）。次に頁が開いた時にやり直して、新しい宛先を配る', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const aId = await a.id();
  const old = await a.page._ensureSelf();
  const oldRec = await b.storage.get('devices', aId);
  await a.page.createInvite();
  a.subscribed = false;                                   // 通知の許可が取れない・購読できない
  T.ms += 25 * 60000;
  const seq0 = await a.storage.get('meta', 'seq');
  await a.page.sync(); await settle(n);
  const s1 = await a.page._ensureSelf();
  assert.deepEqual(s1.vapid, old.vapid, '古い VAPID の鍵を消さない');
  assert.deepEqual(s1.sub, old.sub, '古い宛先を消さない');
  assert.equal(await a.storage.get('meta', 'vapidExposed'), true, '露出の印は残る（次にやり直す）');
  const r1 = await b.storage.get('devices', aId);
  assert.deepEqual(r1.sub, oldRec.sub, 'B が知る A の宛先は空にならない');
  assert.deepEqual(r1.vapid, oldRec.vapid);
  assert.equal(await a.storage.get('meta', 'seq'), seq0, '宛先の無い自分の記録を新しく作って配らない（変更の番号が進まない）');
  await b.page.saveEvent(ev('A の購読が失敗中に B が送る', 6)); await settle(n);
  assert.equal((await a.page.events(dayStr(6), dayStr(6))).length, 1, 'A は今までの宛先でまだ受け取れる');
  a.subscribed = true;
  await a.page.onOpen(); await settle(n);
  const s2 = await a.page._ensureSelf();
  assert.notEqual(s2.vapid.pub, old.vapid.pub, '次に開いた時に VAPID を作り直せた');
  assert.equal(await a.storage.get('meta', 'vapidExposed'), false);
  const r2 = await b.storage.get('devices', aId);
  assert.equal(r2.vapid.pub, s2.vapid.pub); assert.equal(r2.sub.p256dh, s2.sub.p256dh);
  await a.page.saveEvent(ev('作り直した後の A', 7)); await settle(n);
  assert.equal((await b.page.events(dayStr(7), dayStr(7))).length, 1);
  await sameState([a, b]);
});

await t('㉔ 中3: 端末の記録を変えられるのは本人の署名だけ。組の別の端末（B）が C の宛先や鍵を書き換えても受けない。外す時は印だけが付き、宛先・鍵は変わらない', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const aId = await a.id(), bId = await b.id(), cId = await c.id();
  const bSelf = await b.page._ensureSelf();
  const cr = bare(await a.storage.get('devices', cId));
  // 本人（C）が自分の記録を直すのは受ける
  await forgeTo(n, c, a, 'dev', { ...cr, name: 'ゆいのスマホ（名前を直した）', hlc: H.format(T.ms + 1000, 0, cId), dev: cId });
  assert.equal((await a.storage.get('devices', cId)).name, 'ゆいのスマホ（名前を直した）', '本人の署名なら受ける');
  const before = await a.storage.get('devices', cId);
  // B が C の記録を、自分の宛先・鍵に書き換える
  const evil = { ...bare(before), sub: bSelf.sub, vapid: bSelf.vapid, signPub: bSelf.signKey.pub, name: '乗っ取り', hlc: H.format(T.ms + 2000, 0, bId), dev: bId };
  await forgeTo(n, b, a, 'dev', evil);
  assert.deepEqual(await a.storage.get('devices', cId), before, '他の端末の署名では、記録は変わらない');
  // B 経由の全部の写し（snap）でも同じ
  await forgeTo(n, b, a, 'snap', { members: [], events: [], devices: [{ ...evil, hlc: H.format(T.ms + 3000, 0, bId) }], vec: {} });
  assert.deepEqual(await a.storage.get('devices', cId), before, '全部の写しの中でも書き換えられない');
  // 外す: 組の誰でもよい。ただし印だけ（宛先・鍵・名前は書き換えない）
  await forgeTo(n, b, a, 'dev', { ...evil, removed: true, hlc: H.format(T.ms + 4000, 0, bId) });
  const after = await a.storage.get('devices', cId);
  assert.equal(after.removed, true, '外す印は受ける');
  assert.deepEqual({ ...after, removed: false, hlc: before.hlc }, { ...before, hlc: before.hlc }, '印のほかは変わらない（宛先・鍵・名前）');
  assert.deepEqual(after.sub, before.sub); assert.deepEqual(after.vapid, before.vapid); assert.equal(after.signPub, before.signPub);
  // 招いた端末が新しい端末を受け入れて最初の記録を回す道は、今までどおり通る
  const D = (await joinFamily(n, a, 'D', '#2d7a99')).X;
  assert.equal((await b.storage.get('devices', await D.id())).signPub, (await D.page._ensureSelf()).signKey.pub, '新しい端末の最初の記録は届く');
  assert.ok(aId);
});

await t('㉕ 低: 同じ端末からの再申し込みでも、署名の公開鍵や一時の鍵が最初の申し込みと違えば捨てる（受け入れる前も後も）', async () => {
  const { net: n, A: a } = await threeFamily();
  const X = new Device(n, 'D', {}); await X.page.saveMember({ name: 'D', color: '#445566', isMe: true });
  const inv = await a.page.createInvite();
  const qr = decodeQr(inv.qrText);
  await X.page.joinWithQr(inv.qrText); await settle(n);
  const xId = await X.id();
  const xDev = await X.storage.get('devices', xId);
  async function rejoinAs(ek, signKey) {
    const key = await I.deriveKey(ek.priv, ek.pub, qr.ek, qr.nonce, 'tsunagu join v3');
    const envp = { v: 1, g: qr.g, from: xId, seq: 0, hlc: H.format(T.ms, 0, xId), kind: 'join', vec: {},
      body: { nonce: qr.nonce, device: { ...xDev, sub: (await X.page._ensureSelf()).sub, vapid: (await X.page._ensureSelf()).vapid, signPub: signKey.pub }, member: null } };
    const [w] = await P.toWire({ groupId: qr.g, groupKey: key }, envp, { sign: (text) => I.signText(signKey, text), tag: { t: 'join', n: qr.nonce, ek: ek.pub } });
    return a.sw.receive(w);
  }
  const atkEk = await I.generateEcdh(), atkSign = await I.generateSignKey();
  assert.equal((await rejoinAs(atkEk, atkSign)).ignored, 'join-mismatch', '受け入れる前: 別の鍵での再申し込みは捨てる');
  const [p] = await a.page.pendingJoins();
  assert.equal((await a.page.pendingJoins()).length, 1, '申し込みは1件のまま');
  await accept(n, a, X, p.id);
  assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
  assert.equal((await rejoinAs(atkEk, atkSign)).ignored, 'join-mismatch', '受け入れた後: 別の鍵での再申し込みに welcome を送り直さない');
  assert.deepEqual(await a.storage.get('meta', 'welcomePending') || {}, {}, 'welcome の送り直しの印も立たない');
});

// ======================================================================
// 鍵の取り替えの版（2026-12-17・枝の履歴に残す）から移した試験
// ======================================================================
await t('㉖ 全部の写し（snap）の 1 本目が長く止まって落ちても、その間に送れた 2 本目の「送った」印を消さない（元 ㊵）', async () => {
  const n = new Net();
  const a = await createFamily(n, 'A', '#2f6db5');
  const { X: b } = await joinFamily(n, a, 'B', '#b4472f');
  const bId = await b.id();
  b.dropIncoming = true; b.pageOpen = false;
  await a.page.saveEvent(ev('不在の間', 11)); await settle(n);
  T.ms += 29 * DAY;
  await a.page.sync(); await settle(n);                          // 控えは掃除済み（B へは全部の写しが要る）
  assert.equal((await a.storage.getAll('outbox')).length, 0);
  let snaps = 0, open1;
  const wait1 = new Promise((r) => { open1 = r; });
  n.gate = async (e) => {
    if (e.from !== 'A' || e.to !== 'B' || (e.kind !== 'snap' && e.kind !== 'part')) return undefined;
    snaps++;
    if (snaps === 1) { await wait1; return { ok: false, status: 500 }; }
    return undefined;
  };
  T.ms += 61 * 60000;                                            // 返事の無い相手への定期の送り直しは 1 時間あける
  const s1 = a.page.sync();                                      // 1 本目（配達で止まる）
  for (let i = 0; i < 400 && snaps < 1; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(snaps, 1, '1 本目が配達で止まっている');
  T.ms += 25 * 3600 * 1000;                                      // 1 本目が止まったまま 1 日たつ
  await a.page.sync();                                           // 2 本目（送れる）
  assert.ok(snaps >= 2, '2 本目を送った');
  const t2 = T.ms;
  open1(); await s1; n.gate = null; await settle(n);
  const pe = (await a.storage.get('meta', 'peers'))[bId];
  assert.ok(pe.snapSent && pe.snapSent.at === t2, `2 本目の「送った」印が残る（${JSON.stringify(pe.snapSent)}）`);
});

await t('㉗ devices() の端末に、招いた端末（invitedBy）と受け入れた時刻（invitedAt）が出る（最初の端末は null）。加わった端末が自分の記録を直しても消えない（元 53）', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const aId = await a.id(), bId = await b.id();
  const { X: x } = await joinFamily(n, b, 'X', '#556677');
  const xId = await x.id();
  // X が自分の記録を直す（VAPID を作り直して記録を回す）
  const sx = await x.page._ensureSelf();
  x.subscribed = true;
  await x.storage.put('meta', 'vapidExposed', true);
  T.ms += 25 * 60000;
  await x.page.sync(); await settle(n);
  assert.notEqual((await x.page._ensureSelf()).vapid.pub, sx.vapid.pub, 'X は自分の記録を直して回した');
  for (const y of [a, b, c, x]) {
    const list = await y.page.devices();
    const byId = Object.fromEntries(list.map((d) => [d.id, d]));
    assert.equal(byId[aId].invitedBy, null, `${y.name}: 最初の端末 A は招いた端末なし`);
    assert.equal(byId[aId].invitedAt, null);
    assert.equal(byId[bId].invitedBy, aId, `${y.name}: B を招いたのは A`);
    assert.equal(byId[xId].invitedBy, bId, `${y.name}: X を招いたのは B（X が自分の記録を直した後も残る）`);
    assert.match(byId[xId].invitedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/, `${y.name}: 受け入れた時刻は ISO 8601`);
  }
});

// ======================================================================
// 家族を作り直す・入り直す（約束 版4・2026-12-17）。計画「つなぐ予定表 家族を作り直す の計画」の5章と7章10
// ======================================================================
async function fourFamily(names = ['A', 'B', 'C', 'X'], opts = {}) {
  const n = new Net();
  const a = await createFamily(n, names[0], '#2f6db5');
  const { X: b } = await joinFamily(n, a, names[1], '#b4472f', opts[names[1]] || {});
  const { X: c } = await joinFamily(n, a, names[2], '#2d7a35', opts[names[2]] || {});
  const { X: x } = await joinFamily(n, a, names[3], '#8a5a12', opts[names[3]] || {});
  await settle(n);
  return { net: n, A: a, B: b, C: c, X: x };
}
const grp = (d) => d.storage.get('meta', 'group');
const st = (d) => d.page.syncStatus();
/** d が家族を作り直す（ログで古い組の中身を読めるよう、古い組の鍵を控えてから） */
async function recreate(d, lost, extra = {}) { d.oldGroups.push(await grp(d)); return d.page.recreateFamily({ lost, ...extra }); }
/** X が inviter の家族へ入り直す（QR を読む→確認コードを見比べる→受け入れ） */
async function rejoin(n, inviter, X, { qrText = null } = {}) {
  const q = qrText || (await inviter.page.createInvite()).qrText;
  X.oldGroups.push(await grp(X));
  const j = await X.page.rejoinWithQr(q);
  await settle(n);
  const pend = await inviter.page.pendingJoins();
  assert.equal(pend.length, 1, '招く側に入り直しの申し込みが1件');
  await accept(n, inviter, X, pend[0].id);
  await settle(n);
}
/** rec（端末の記録の宛先と VAPID）へ、from から中身の無い push を送ってみる（配達の返事だけ見る） */
async function probeTo(n, from, rec) {
  const req = await buildPushRequest({ sub: rec.sub, vapidPublicKey: rec.vapid.pub, vapidPrivateKey: rec.vapid.priv, payload: { g: 'x', iv: 'x', ct: 'x' } });
  return n.deliver(from, req);
}
const closesTo = (n, m, to) => n.log.slice(m).filter((l) => l.kind === 'close' && l.to === to);

await t('㉘ 家族を作り直すと、身元（端末の id・署名の鍵・VAPID・購読）と組の鍵が全部替わる。予定・家族・名前・設定・時計は残り、端末・控え・保留・外された印などの家族の情報は消える', async () => {
  const { net: n, A: a, B: b, C: c, X: x } = await fourFamily();
  const xId = await x.id();
  await a.page.saveEvent(ev('A の予定', 3)); await b.page.saveEvent(ev('B の予定', 4)); await settle(n);
  await a.page.setSettings({ theme: 'sumi' });
  c.offset = 2 * DAY; await c.page.saveEvent(ev('先の時刻の予定', 5)); await settle(n); c.offset = 0;
  assert.equal((await st(a)).heldCount, 1, '保留が 1 件ある');
  await a.page.createInvite();                               // 招待の控えもある
  await a.storage.put('meta', 'removedSelf', true);          // 外された印（消えるか見る）
  const s0 = await a.page._ensureSelf(); const g0 = await grp(a);
  const snap0 = await a.snap(); const meId0 = await a.storage.get('meta', 'meId');
  const memOf = async (d) => JSON.stringify((await d.page.members()).map(({ hasDevice, ...r }) => r)); // 端末があるかは、端末を消すので比べない
  const mem0 = await memOf(a);
  const hlc0 = await a.storage.get('meta', 'hlc');
  const oldRec = await b.storage.get('devices', s0.deviceId); // B が知る A の古い宛先
  await recreate(a, [xId]); await settle(n);
  const s1 = await a.page._ensureSelf(); const g1 = await grp(a);
  assert.notEqual(s1.deviceId, s0.deviceId, '端末の id が替わった');
  assert.notEqual(s1.signKey.pub, s0.signKey.pub, '署名の鍵が替わった');
  assert.notEqual(s1.vapid.pub, s0.vapid.pub, 'VAPID の鍵が替わった');
  assert.ok(s1.sub && s1.sub.endpoint !== s0.sub.endpoint, '購読（宛先）が替わった');
  assert.notEqual(g1.groupId, g0.groupId, '組の番号が替わった');
  assert.notEqual(g1.groupKey, g0.groupKey, '組の鍵が替わった');
  assert.equal((await probeTo(n, x, oldRec)).status, 410, '古い宛先は解約済み（410）');
  assert.equal(await a.snap(), snap0, '予定は残る');
  assert.equal(await memOf(a), mem0, '家族は残る');
  assert.equal(await a.storage.get('meta', 'meId'), meId0, '自分の家族の id も残る');
  assert.equal((await a.page.getSettings()).theme, 'sumi', '設定は残る');
  assert.equal(await a.page.isSetupDone(), true);
  assert.ok((await a.storage.get('meta', 'hlc')).p >= hlc0.p, '時計は残る');
  const devs = await a.page.devices();
  assert.equal(devs.length, 1, '端末は自分だけ');
  assert.equal(devs[0].isThis, true); assert.equal(devs[0].id, s1.deviceId);
  const s = await st(a);
  assert.equal(s.heldCount, 0, '保留は持ち込まない');
  assert.equal(s.familyClosed, null); assert.equal(s.maybeStranded, false);
  assert.equal(s.needRekey, false); assert.equal(s.rekeying, false); assert.equal(s.needRejoin, false);
  for (const k of ['removedSelf', 'invites', 'vapidExposed', 'held', 'join', 'famReset', 'lastReceivedAt']) assert.equal(await a.storage.get('meta', k), undefined, `${k} は消えた`);
  assert.ok((await a.storage.get('meta', 'closedGroups')).includes(g0.groupId), '古い組の番号は閉じた家族に残る');
  assert.ok((await a.storage.getAll('outbox')).every((e) => e.store === 'devices'), '古い家族の送り直しの控えは消えた');
});

await t('㉙ 作り直しの知らせ（close）が古い家族へ回る。外した X へは送らない。受けた端末は familyClosed を立てて家族へ送るのをやめ、close のほかは受けない。回すのは1回だけで、回した中身の送り手は作り直した端末のまま', async () => {
  const { net: n, A: a, B: b, C: c, X: x } = await fourFamily();
  const aOld = await a.id(), xId = await x.id();
  n.gate = async (e) => (e.from === 'A' && e.to === 'C' && e.kind === 'close' ? { ok: false, status: 500 } : undefined); // A から C への close だけ落ちる
  const m = n.log.length;
  await recreate(a, [xId]); await settle(n);
  n.gate = null;
  assert.equal(closesTo(n, m, 'X').length, 0, 'X へは誰も close を送らない');
  assert.ok(closesTo(n, m, 'B').some((l) => l.from === 'A' && l.status === 201), 'A から B へ close');
  assert.ok(closesTo(n, m, 'C').some((l) => l.from === 'B' && l.status === 201), 'B が C へ回した');
  for (const d of [b, c]) {
    const s = await st(d);
    assert.ok(s.familyClosed, `${d.name}: familyClosed`);
    assert.equal(s.familyClosed.byName, 'A', `${d.name}: 作り直したのは A（回した端末の名前ではない）`);
    assert.match(s.familyClosed.at, /^\d{4}-\d\d-\d\dT/);
    const r = d.results.find((x1) => x1.kind === 'close');
    assert.equal(r.from, aOld, `${d.name}: close の送り手は A の古い id`);
    assert.equal(r.notification.silent, false);
    assert.equal(r.notification.title, 'グループが作り直されました');
  }
  assert.equal((await st(x)).familyClosed, null, 'X は知らないまま');
  // 以後は家族へ送らない（予定は手元に書ける）
  const m2 = n.log.length;
  await b.page.saveEvent(ev('閉じた後の B', 6)); await b.page.sync({ force: true }); await settle(n);
  assert.equal(n.log.slice(m2).filter((l) => l.from === 'B').length, 0, 'B は何も送らない');
  assert.equal((await b.page.events(dayStr(6), dayStr(6))).length, 1, '手元には書ける');
  // close のほかは受けない
  await x.page.saveEvent(ev('X の予定', 7)); await settle(n);
  assert.equal((await b.page.events(dayStr(7), dayStr(7))).length, 0);
  assert.ok(b.results.some((r1) => r1.ignored === 'closed'), '閉じた家族の中身は捨てる');
  // 招待できない・作り直しは警告（force が要る）
  await assert.rejects(b.page.createInvite(), /作り直されました/);
  await assert.rejects(b.page.recreateFamily({ lost: [xId] }), /もうグループを作り直しています/);
  // 回すのは1回だけ
  const m3 = n.log.length;
  T.ms += 11 * 60000; await b.page.sync(); await c.page.sync(); await settle(n);
  assert.equal(n.log.slice(m3).filter((l) => l.kind === 'close').length, 0, 'もう回さない');
});

await t('㉚ 作り直した端末は、閉じる控えから close を開くたびに送り直す（同じ相手へ1日1回まで・宛先が無くなった相手へは送らない・28 日で控えを消す）', async () => {
  const { net: n, A: a, B: b, C: c, X: x } = await fourFamily();
  const xId = await x.id();
  n.gate = async (e) => (e.kind === 'close' && e.to === 'C' ? { ok: false, status: 500 } : undefined); // C へは誰からも届かない
  await recreate(a, [xId]); await settle(n);
  n.gate = null;
  assert.equal((await st(c)).familyClosed, null, 'C にはまだ届いていない');
  T.ms += 60 * 60000;
  let m = n.log.length;
  await a.page.sync(); await settle(n);
  assert.equal(closesTo(n, m, 'C').filter((l) => l.from === 'A').length, 1, '落ちた相手へは開いた時に送り直す');
  assert.equal(closesTo(n, m, 'B').filter((l) => l.from === 'A').length, 0, '届いた相手へは1日たつまで送らない');
  assert.ok((await st(c)).familyClosed, 'C に届いた');
  m = n.log.length;
  T.ms += 60 * 60000; await a.page.sync(); await settle(n);
  assert.equal(n.log.slice(m).filter((l) => l.kind === 'close' && l.from === 'A').length, 0, '同じ日にはもう送らない');
  await rejoin(n, a, b);                                         // B が入り直す（B の古い宛先は解約される）
  m = n.log.length;
  T.ms += 25 * 3600000; await a.page.sync(); await settle(n);
  assert.equal(closesTo(n, m, 'C').filter((l) => l.from === 'A').length, 1, '1日たつと送り直す');
  assert.equal(n.log.slice(m).filter((l) => l.from === 'A' && l.status === 410).length, 1, 'B の古い宛先は 410');
  m = n.log.length;
  T.ms += 25 * 3600000; await a.page.sync(); await settle(n);
  assert.equal(n.log.slice(m).filter((l) => l.from === 'A' && l.status === 410).length, 0, '410 の相手へはもう送らない');
  assert.equal(closesTo(n, m, 'C').filter((l) => l.from === 'A').length, 1);
  T.ms += 28 * DAY; await a.page.sync(); await settle(n);
  assert.equal(await a.storage.get('meta', 'closeOut'), undefined, '28 日で閉じる控えは消える');
  m = n.log.length;
  T.ms += 2 * DAY; await a.page.sync(); await settle(n);
  assert.equal(n.log.slice(m).filter((l) => l.from === 'A' && l.kind === 'close').length, 0);
});

await t('㉛ 入り直す: 自分で書いた予定（作った・直した・消した）は元の HLC のまま welcome の後に全部の写し1通で送り、自分で書いていない予定は新しい家族の物に置き換える（無ければ消す）。自分だけの予定は手元に残り外へ出ない。QR の家族の名前は使わない。通知は鳴らない', async () => {
  const { net: n, A: a, B: b, C: c, X: x } = await fourFamily();
  const xId = await x.id();
  const eA = await a.page.saveEvent(ev('A が作った予定', 10));
  const eA2 = await a.page.saveEvent(ev('A が作り B が直す予定', 11));
  const eDel = await a.page.saveEvent(ev('B が消す予定', 12));
  await settle(n);
  n.gate = async (e) => (e.from === 'C' && e.to === 'A' ? { ok: false, status: 500 } : undefined); // C の予定は A に届かない
  const eC = await c.page.saveEvent(ev('C の予定（A は持っていない）', 13)); await settle(n);
  n.gate = null;
  assert.ok(await b.storage.get('events', eC.id), 'B は C の予定を持っている');
  await recreate(a, [xId]); await settle(n);
  T.ms += 60000;
  await a.page.saveEvent({ id: eA.id, title: 'A が新しい家族で直した' });   // B は受け取らない（家族が違う）
  T.ms += 60000;
  await b.page.saveEvent({ id: eA2.id, title: 'B が閉じた後に直した' });     // B は送らない（閉じている）
  await b.page.deleteEvent(eDel.id);
  const ePriv = await b.page.saveEvent(ev('B だけの予定', 14, { private: true }));
  const eB = await b.page.saveEvent(ev('B が作った予定', 15));
  await settle(n);
  const hB2 = (await b.storage.get('events', eA2.id)).hlc;
  const meB = await b.storage.get('meta', 'meId');
  const inv = await a.page.createInvite();
  const m = n.log.length, na = a.results.length;
  await rejoin(n, a, b, { qrText: inv.qrText });
  // B の手元
  assert.equal(await b.storage.get('meta', 'meId'), meB, '自分は替わらない');
  assert.equal((await b.storage.get('events', eA.id)).title, 'A が新しい家族で直した', '自分で書いていない予定は新しい家族の物に置き換わる');
  assert.equal(await b.storage.get('events', eC.id), undefined, '新しい家族に無い（自分で書いていない）予定は消える');
  assert.equal((await b.storage.get('events', eA2.id)).title, 'B が閉じた後に直した');
  assert.equal((await b.storage.get('events', eDel.id)).deleted, true);
  assert.equal((await b.storage.get('events', ePriv.id)).private, true, '自分だけの予定は手元に残る');
  // A（新しい家族）に届いた物
  const r2 = await a.storage.get('events', eA2.id);
  assert.equal(r2.title, 'B が閉じた後に直した', '自分で直した予定を持ち越した');
  assert.equal(r2.hlc, hB2, '元の HLC のまま');
  assert.equal((await a.storage.get('events', eDel.id)).deleted, true, '消した印も持ち越した');
  assert.ok(await a.storage.get('events', eB.id), '自分で作った予定も持ち越した');
  assert.equal(await a.storage.get('events', ePriv.id), undefined, '自分だけの予定は外へ出ない');
  assert.equal(await a.storage.get('events', eC.id), undefined, '自分で書いていない予定は運ばない');
  // 送り方: welcome の後に全部の写し1通（1件ずつの ev は送らない）・通知は鳴らない
  const log = n.log.slice(m);
  const iW = log.findIndex((l) => l.from === 'A' && l.to === 'B' && l.kind === 'welcome');
  const iS = log.findIndex((l) => l.from === 'B' && l.to === 'A' && (l.kind === 'snap' || l.kind === 'part'));
  assert.ok(iW >= 0 && iS > iW, `welcome の後に持ち越しを送った（welcome ${iW}・写し ${iS}）`);
  assert.equal(log.filter((l) => l.from === 'B' && l.to === 'A' && l.kind === 'ev').length, 0, '1件ずつの ev は送らない');
  const loud = a.results.slice(na).filter((r) => r.kind !== 'join' && r.notification.silent === false);
  assert.equal(loud.length, 0, `入り直しで A の通知は鳴らない（${loud.map((r) => r.notification.title).join('・')}）`);
  // 招いた端末（invitedBy）は新しい家族の A
  const bNewId = await b.id();
  const bInA = (await a.page.devices()).find((d) => d.id === bNewId);
  assert.equal(bInA.invitedBy, await a.id());
  assert.equal((await b.page.devices()).find((d) => d.isThis).invitedBy, await a.id(), 'B の手元の自分の記録にも写る');
  assert.equal(await b.storage.get('meta', 'lwPending'), undefined, '持ち越しは済んだ');
  assert.equal((await st(b)).familyClosed, null);
});

await t('㉜ 作り直した後、外した X が送っても届かない（古い宛先は 410・新しい宛先に古い VAPID は 403・古い組の包みは開かない・新しい家族の送り手の表にいない）。漏れた QR で先に申し込まれても、本物の C の数字が出ないので受け入れない', async () => {
  const { net: n, A: a, B: b, C: c, X: x } = await fourFamily();
  const xId = await x.id();
  const aOldRec = await x.storage.get('devices', await a.id());
  const bOldRec = await x.storage.get('devices', await b.id());
  await recreate(a, [xId]); await settle(n);
  await rejoin(n, a, b);
  assert.equal((await probeTo(n, x, aOldRec)).status, 410, 'A の古い宛先は 410');
  assert.equal((await probeTo(n, x, bOldRec)).status, 410, 'B の古い宛先は 410（入り直しで解約）');
  const aNew = await a.storage.get('devices', await a.id());
  assert.equal((await probeTo(n, x, { sub: aNew.sub, vapid: aOldRec.vapid })).status, 403, '新しい宛先に古い VAPID は 403');
  // 古い組の包みを新しい宛先へ流しても（宛先と VAPID が漏れたとして）、A は開けずに捨てる
  const xSelf = await x.page._ensureSelf();
  const gOld = await grp(x);
  const envp = { v: 1, g: gOld.groupId, from: xSelf.deviceId, seq: 0, hlc: H.format(T.ms, 0, xSelf.deviceId), kind: 'ev', vec: {},
    body: { id: 'x-ev', title: 'X から', allDay: true, start: dayStr(3), end: dayStr(3), hlc: H.format(T.ms, 0, xSelf.deviceId), dev: xSelf.deviceId, updatedBy: 'x' } };
  const [w] = await P.toWire(gOld, envp, { sign: (text) => I.signText(xSelf.signKey, text) });
  assert.equal((await a.sw.receive(w)).ignored, 'decrypt', '古い組の包みは開かない');
  // 新しい組の鍵で包めたとしても（鍵が漏れたとして）、新しい家族の送り手の表に X はいない
  const gNew = await grp(a);
  const [w2] = await P.toWire(gNew, { ...envp, g: gNew.groupId }, { sign: (text) => I.signText(xSelf.signKey, text) });
  assert.equal((await a.sw.receive(w2)).ignored, 'unknown', '新しい家族の送り手の表に X はいない');
  assert.equal(await a.storage.get('events', 'x-ev'), undefined);
  // 漏れた QR: X が先に申し込むと、本物の C には数字が出ない（招く人は聞く数字が無いので受け入れず、作り直す）
  const inv = await a.page.createInvite();
  x.oldGroups.push(gOld); c.oldGroups.push(await grp(c));
  await x.page.rejoinWithQr(inv.qrText); await settle(n);
  await c.page.rejoinWithQr(inv.qrText); await settle(n);
  assert.deepEqual([(await st(c)).joining, (await st(c)).joinCode], ['waiting', null], 'C には数字が出ない');
  assert.equal((await st(a)).joinOthers, true);
  await a.page.rejectJoin((await a.page.pendingJoins())[0].id); await settle(n);
  assert.equal((await st(x)).joining, 'rejected');
  assert.equal(await grp(x), undefined, 'X は新しい組の鍵を持たない');
});

await t('㉝ close が届かなかった C は、家族の半分以上に 12 時間を超えて届かないと maybeStranded が立つ（既定は送るのを止めない・切り替えると止まる）。入り直すと、取り残された間に受けた X の予定は持ち越さない', async () => {
  const n = new Net();
  const a = await createFamily(n, 'A', '#2f6db5');
  const { X: b } = await joinFamily(n, a, 'B', '#b4472f');
  const { X: c } = await joinFamily(n, a, 'C', '#2d7a35');
  const { X: d } = await joinFamily(n, a, 'D', '#335577', { engineOpts: { stopWhenStranded: true } });
  const { X: x } = await joinFamily(n, a, 'X', '#8a5a12');
  await settle(n);
  const xId = await x.id();
  n.gate = async (e) => (e.kind === 'close' && (e.to === 'C' || e.to === 'D') ? { ok: false, status: 500 } : undefined);
  await recreate(a, [xId]); await settle(n);
  await rejoin(n, a, b);
  n.gate = null;
  for (const y of [c, d]) assert.equal((await st(y)).familyClosed, null, `${y.name} は close を受けていない`);
  const xe = await x.page.saveEvent(ev('X が足した予定', 20)); await settle(n);
  assert.equal((await c.page.events(dayStr(20), dayStr(20))).length, 1, '取り残された C は X の予定を受け取る');
  T.ms += 6 * 60000;
  await c.page.sync({ force: true }); await d.page.sync({ force: true }); await settle(n);
  assert.equal((await st(c)).unreachable.length, 2, 'A・B の古い宛先が 410');
  assert.equal((await st(c)).maybeStranded, false, '12 時間たつまでは出さない');
  T.ms += 13 * 3600000;
  assert.equal((await st(c)).maybeStranded, true, '家族の半分以上に 12 時間を超えて届かない');
  assert.equal((await st(d)).maybeStranded, true);
  const m = n.log.length;
  await c.page.saveEvent(ev('C が取り残された間の予定', 21)); await d.page.saveEvent(ev('D が取り残された間の予定', 22)); await settle(n);
  assert.ok(n.log.slice(m).some((l) => l.from === 'C' && l.to === 'X'), '既定の C は X へまだ送る（自動では止めない）');
  assert.equal(n.log.slice(m).filter((l) => l.from === 'D').length, 0, '切り替えた D は送らない');
  await rejoin(n, a, c);
  assert.equal(await c.storage.get('events', xe.id), undefined, 'X の予定は C の手元からも消える');
  assert.equal(await a.storage.get('events', xe.id), undefined, 'X の予定を新しい家族へ運ばない');
  assert.equal((await a.page.events(dayStr(21), dayStr(21))).length, 1, 'C の予定は持ち越す');
  assert.equal((await st(c)).maybeStranded, false);
});

await t('㉞ maybeStranded: 招待の後の VAPID の作り直しで一時的に 410 になっても、新しい記録が届けば数えない', async () => {
  {
    const { net: n, A: a, B: b, C: c } = await threeFamily();
    b.dropIncoming = true;                                  // B は A の新しい記録を受け取れない
    const { X: d } = await joinFamily(n, a, 'D', '#335577'); // A が招く → 済んで A は VAPID を作り直す
    b.dropIncoming = false; b.dropped = [];
    c.pageOpen = false; d.pageOpen = false;                 // C・D の頁は閉じている（A の新しい宛先を B へ中継しない＝試験 60）
    T.ms += 6 * 60000;
    await b.page.sync({ force: true }); await settle(n);    // B は A の古い宛先へ送って 410
    assert.deepEqual((await st(b)).unreachable, [await a.id()]);
    assert.equal((await st(b)).maybeStranded, false);
    T.ms += 60 * 60000;
    await a.page.sync(); await settle(n);                   // A が開くと、新しい記録が B へ届く
    T.ms += 13 * 3600000;
    const s = await st(b);
    assert.deepEqual(s.unreachable, [], '新しい記録が届いたので届かない端末ではない');
    assert.equal(s.maybeStranded, false, '誤報にならない');
  }
});

await t('㉟ 2台が同時に作り直すと、家族は2つに分かれる（どちらも相手の close を受けない）。ほかの端末は先に届いた方を familyClosed に出す。先に close を受けた端末の作り直しは force が要る', async () => {
  const { net: n, A: a, B: b, C: c, X: x } = await fourFamily();
  const xId = await x.id();
  a.oldGroups.push(await grp(a)); b.oldGroups.push(await grp(b));
  n.hold = [];
  await Promise.all([a.page.recreateFamily({ lost: [xId] }), b.page.recreateFamily({ lost: [xId] })]);
  await n.release(); await settle(n);
  const ga = await grp(a), gb = await grp(b);
  assert.notEqual(ga.groupId, gb.groupId, '別々の家族');
  assert.equal((await st(a)).familyClosed, null);
  assert.equal((await st(b)).familyClosed, null, '作り直した端末は相手の close を受けない（古い宛先は解約済み）');
  const sc = await st(c);
  assert.ok(sc.familyClosed && ['A・B', 'B・A'].includes(sc.familyClosed.byName), `C は作り直した2台の名前を届いた順に並べる（${sc.familyClosed && sc.familyClosed.byName}）`);
  assert.equal((await st(x)).familyClosed, null);
  await rejoin(n, a, c);
  assert.equal((await grp(c)).groupId, ga.groupId, 'C は片方へ入り直せる');
  // 先に close を受けた端末が作り直す時は force が要る
  const { net: n2, A: a2, B: b2, X: x2 } = await fourFamily();
  await recreate(a2, [await x2.id()]); await settle(n2);
  await assert.rejects(b2.page.recreateFamily({ lost: [await x2.id()] }), /もうグループを作り直しています/);
  b2.oldGroups.push(await grp(b2));
  await b2.page.recreateFamily({ lost: [await x2.id()], force: true }); await settle(n2);
  assert.notEqual((await grp(b2)).groupId, (await grp(a2)).groupId);
  assert.equal((await st(b2)).familyClosed, null, '作り直したので familyClosed は消える');
});

await t('㊱ 閉じた家族（作り直す前の家族）の QR は断る（入り直した端末も・作り直した端末も・最初の設定の口でも）。最初の設定の口は今いる家族の QR も断る', async () => {
  const { net: n, A: a, B: b, C: c, X: x } = await fourFamily();
  const xId = await x.id();
  n.gate = async (e) => (e.kind === 'close' && e.to === 'C' ? { ok: false, status: 500 } : undefined);
  await recreate(a, [xId]); await settle(n);
  n.gate = null;
  await rejoin(n, a, b);
  const oldQr = (await x.page.createInvite()).qrText;        // X は古い家族のまま招待を作れる
  await assert.rejects(b.page.rejoinWithQr(oldQr), /作り直す前のグループ/, '入り直した B は古い家族へ戻らない');
  await assert.rejects(b.page.joinWithQr(oldQr), /作り直す前のグループ/);
  await assert.rejects(a.page.rejoinWithQr(oldQr), /作り直す前のグループ/, '作り直した A も古い家族へ戻らない');
  const newQr = (await a.page.createInvite()).qrText;
  await assert.rejects(b.page.joinWithQr(newQr), /すでにグループに入っています/);
  await c.storage.put('meta', 'familyClosed', { by: await a.id(), at: T.ms, seen: [] });
  await assert.rejects(c.page.rejoinWithQr(oldQr), /作り直す前のグループ/, '作り直しの知らせを受けた端末は、今いる（閉じた）家族の QR も断る');
});

await t('㊲ 作り直し・入り直しが途中で落ちても、開いた時に続きから終わる（組を先に消す・lwPending は welcome を受けた印より先に書く）', async () => {
  { // 作り直し: close を送る前に落ちる
    const { net: n, A: a, B: b, X: x } = await fourFamily();
    const g0 = await grp(a); a.oldGroups.push(g0);
    a.fault = (op, s, k) => (op === 'put' || op === 'update') && s === 'meta' && k === 'closeOut';
    await assert.rejects(a.page.recreateFamily({ lost: [await x.id()] }), /落ちた/);
    assert.equal((await a.storage.get('meta', 'famReset')).step, 'close');
    assert.deepEqual(await grp(a), g0, 'まだ古い家族のまま');
    await a.page.onOpen(); await settle(n);
    assert.equal(await a.storage.get('meta', 'famReset'), undefined, '続きから終わった');
    assert.notEqual((await grp(a)).groupId, g0.groupId);
    assert.ok((await st(b)).familyClosed, 'close も届いた');
  }
  { // 作り直し: 組を消した直後に落ちる
    const { net: n, A: a, X: x } = await fourFamily();
    a.oldGroups.push(await grp(a));
    a.fault = (op, s, k) => op === 'del' && s === 'meta' && k === 'vec';
    await assert.rejects(a.page.recreateFamily({ lost: [await x.id()] }), /落ちた/);
    assert.equal((await a.storage.get('meta', 'famReset')).step, 'reset');
    assert.equal(await grp(a), undefined, '組は先に消えている（古い家族へ送らない）');
    const m = n.log.length;
    await a.page.saveEvent(ev('落ちている間の予定', 5)); await settle(n);
    assert.equal(n.log.slice(m).filter((l) => l.from === 'A').length, 0, '落ちている間は送らない');
    assert.equal(await grp(a), undefined, '落ちている間に予定を足しても、勝手に組を作らない');
    await a.page.onOpen(); await settle(n);
    assert.equal(await a.storage.get('meta', 'famReset'), undefined);
    assert.ok(await grp(a));
    assert.equal((await a.page.devices()).length, 1);
    assert.equal((await a.page.events(dayStr(5), dayStr(5))).length, 1);
  }
  { // 作り直し: 新しい組を作る所で落ちる
    const { net: n, A: a, X: x } = await fourFamily();
    a.oldGroups.push(await grp(a));
    a.fault = (op, s, k) => op === 'put' && s === 'meta' && k === 'group';
    await assert.rejects(a.page.recreateFamily({ lost: [await x.id()] }), /落ちた/);
    assert.equal((await a.storage.get('meta', 'famReset')).step, 'group');
    await a.page.onOpen(); await settle(n);
    assert.ok(await grp(a));
    assert.equal(await a.storage.get('meta', 'famReset'), undefined);
  }
  { // 入り直し: 消す途中で落ちる → 開いた時に続きから申し込む
    const { net: n, A: a, B: b, X: x } = await fourFamily();
    await recreate(a, [await x.id()]); await settle(n);
    const inv = await a.page.createInvite();
    b.oldGroups.push(await grp(b));
    b.fault = (op, s, k) => op === 'del' && s === 'meta' && k === 'vec';
    await assert.rejects(b.page.rejoinWithQr(inv.qrText), /落ちた/);
    assert.equal((await b.storage.get('meta', 'famReset')).step, 'reset');
    await b.page.onOpen(); await settle(n);
    assert.equal(await b.storage.get('meta', 'famReset'), undefined);
    const [p] = await a.page.pendingJoins();
    assert.ok(p, '続きから申し込んだ');
    await accept(n, a, b, p.id);
    assert.equal((await b.storage.get('meta', 'join')).state, 'welcomed');
  }
  { // 入り直し: welcome を受けた印を書く所で落ちても lwPending は先に書いてある。頁が閉じていて持ち越しを送れなくても、開いた時に送る
    const { net: n, A: a, B: b, X: x } = await fourFamily();
    await recreate(a, [await x.id()]); await settle(n);
    await b.page.saveEvent(ev('B の予定（持ち越す）', 8)); await settle(n);
    const inv = await a.page.createInvite();
    b.oldGroups.push(await grp(b));
    await b.page.rejoinWithQr(inv.qrText); await settle(n);
    const [p] = await a.page.pendingJoins();
    b.pageOpen = false;
    await accept(n, a, b, p.id, { yes: false });
    assert.equal(await b.storage.get('meta', 'lwPending'), undefined, '［はい］の前は持ち越しを積まない');
    b.fault = (op, s, k, v) => op === 'update' && s === 'meta' && k === 'join' && !!v && v.state === 'welcomed';
    await assert.rejects(b.page.approveJoin(), /落ちた/);
    assert.ok(await b.storage.get('meta', 'lwPending'), 'lwPending は welcome を受けた印より先に書いてある');
    assert.notEqual((await b.storage.get('meta', 'join')).state, 'welcomed', 'welcome を受けた印は落ちた');
    b.pageOpen = true;
    T.ms += 2 * 60000;
    await b.page.onOpen(); await settle(n);
    assert.equal((await b.storage.get('meta', 'join')).state, 'welcomed', '開いた時に［はい］の続きから加わった');
    assert.equal((await a.page.events(dayStr(8), dayStr(8))).length, 1, '持ち越しが届いた');
    assert.equal(await b.storage.get('meta', 'lwPending'), undefined);
  }
});

await t('㊳ 別の端末の close が先に届いていても、作り直した端末の close を捨てない（close で付く外した印は、ほかの close の受け取りに効かせない）', async () => {
  const { net: n, A: a, B: b, C: c, X: x } = await fourFamily();
  const aId = await a.id(), xId = await x.id();
  await forgeTo(n, x, b, 'close', { lost: [aId], at: T.ms });
  const s1 = await st(b);
  assert.ok(s1.familyClosed, 'close を受けると familyClosed が立つ');
  assert.equal(s1.familyClosed.byName, 'X');
  assert.equal((await st(a)).familyClosed, null, 'A へは回さない（close の lost）');
  const nb = b.results.length;
  await recreate(a, [xId]); await settle(n);
  const r = b.results.slice(nb).find((r1) => r1.kind === 'close');
  assert.ok(r && r.ok, `本物の close を受けた（${JSON.stringify(r)}）`);
  assert.equal(r.from, aId);
  assert.ok(c.results.some((r1) => r1.kind === 'close' && r1.from === aId && r1.ok), 'C も本物の close を受けた');
});

await t('㊴ 通知の許可が無い時も、作り直しは今の購読を解約する（古い宛先は 410）。新しい宛先は許可が戻ってから', async () => {
  const { net: n, A: a, B: b, X: x } = await fourFamily();
  const oldRec = await b.storage.get('devices', await a.id());
  a.subscribed = false;
  await recreate(a, [await x.id()]); await settle(n);
  assert.equal((await probeTo(n, b, oldRec)).status, 410, '許可が無くても古い購読は解約した');
  assert.equal((await a.page._ensureSelf()).sub, null, '新しい宛先はまだ無い');
  assert.equal((await st(a)).state, 'offline');
  a.subscribed = true;
  await a.page.onOpen(); await settle(n);
  const s = await a.page._ensureSelf();
  assert.ok(s.sub, '許可が戻ると購読する');
  assert.equal((await a.storage.get('devices', s.deviceId)).sub.endpoint, s.sub.endpoint, '自分の端末の記録にも入る');
});

// ======================================================================
// 作った後の opus の査読（2026-12-17）の直しと 作り手 の決定（2段構え・maybeStranded は止めない）
// ======================================================================
/** d の保存の、pred に合う書き込みの前で止める。hit＝止まった・resume で続ける */
function pauseAt(d, pred) {
  let hit, resume;
  const hitP = new Promise((r) => { hit = r; });
  const wait = new Promise((r) => { resume = r; });
  d.pause = { pred, hit, wait };
  return { hit: hitP, resume };
}
const ticks = (n = 20) => new Promise((r) => setTimeout(r, n));
/** devs の頁を k 回、step だけ時計を進めては同期する（送り直し・確かめ合いの続きを回す） */
async function rounds(n, devs, k, step = 11 * 60000) {
  for (let i = 0; i < k; i++) { T.ms += step; for (const d of devs) await d.page.sync(); await settle(n); }
}
/** attacker が victim のサービスワーカーへ、attacker の今の組の鍵と署名で kind の封筒を直に渡す（配達を通さない・結果の約束を返す） */
async function wireFrom(attacker, kind, body) {
  const self = await attacker.page._ensureSelf();
  const g = await attacker.storage.get('meta', 'group');
  const envp = { v: 1, g: g.groupId, from: self.deviceId, seq: 0, hlc: H.format(T.ms + Math.floor(Math.random() * 1000), 0, self.deviceId), kind, vec: {}, body };
  return (await P.toWire(g, envp, { sign: (text) => I.signText(self.signKey, text) }))[0];
}

await t('㊵ 査読1: 作り直しの最中に頁が開き直されても（onOpen）、作り直しは1本だけ走り、新しい家族の自分の記録は新しい身元になる', async () => {
  const { net: n, A: a, B: b, X: x } = await fourFamily();
  a.oldGroups.push(await grp(a));
  // 作り直しが閉じる控えを書く所で止まっている間に、頁が開き直される
  const pz = pauseAt(a, (op, s, k) => op === 'update' && s === 'meta' && k === 'closeOut');
  const pRc = a.page.recreateFamily({ lost: [await x.id()] });
  await pz.hit;
  const pOpen = a.page.onOpen();
  await ticks();
  pz.resume();
  await Promise.all([pRc, pOpen]);
  await settle(n);
  const s = await a.page._ensureSelf();
  assert.equal((await a.storage.get('meta', 'closedGroups')).length, 1, '作り直しは1回だけ');
  const devs = await a.storage.getAll('devices');
  assert.deepEqual(devs.map((d) => d.id), [s.deviceId], '端末は新しい身元の自分だけ');
  assert.equal(devs[0].signPub, s.signKey.pub, '自分の記録の署名の公開鍵は新しい物');
  assert.equal(devs[0].vapid.pub, s.vapid.pub);
  await rejoin(n, a, b);
  await b.page.saveEvent(ev('入り直した B の予定', 9)); await settle(n);
  assert.equal((await a.page.events(dayStr(9), dayStr(9))).length, 1, 'B の予定が A に届く');
});

await t('㊶ 査読2: 持ち越しの写しが push サービスで落ちても（先に届いた ping で招いた側が VAPID を作り直す）、相手の受け取り済みが届くまで送り直す', async () => {
  const { net: n, A: a, B: b, X: x } = await fourFamily();
  await recreate(a, [await x.id()]); await settle(n);
  const mine = await b.page.saveEvent(ev('B の持ち越す予定', 16)); await settle(n);
  let dropped = 0;
  n.gate = async (e) => {
    if (e.from === 'B' && e.to === 'A' && (e.kind === 'snap' || e.kind === 'part') && dropped < 50) { dropped++; return { ok: true, status: 201 }; } // 受け付けたが届かない
    return undefined;
  };
  await rejoin(n, a, b);
  n.gate = null;
  assert.ok(dropped > 0, '持ち越しの写しは落ちた');
  assert.equal(await a.storage.get('events', mine.id), undefined, 'まだ届いていない');
  assert.ok(await b.storage.get('meta', 'lwPending'), '201 だけでは済みにしない');
  await rounds(n, [a, b], 3);
  assert.ok(await a.storage.get('events', mine.id), '送り直しで届いた');
  assert.equal(await b.storage.get('meta', 'lwPending'), undefined, '相手の受け取り済みが届いて済みになった');
});

await t('㊷ 査読3: 入り直しの QR の確かめは家族を消す前（招く側が通知を受け取れない QR なら何も消さない）。続けられない段の印は消し、作り直し（force）は入り直しの印に横取りされない', async () => {
  const { net: n, A: a, B: b, X: x } = await fourFamily();
  a.subscribed = false;
  await recreate(a, [await x.id()]); await settle(n);
  const badQr = (await a.page.createInvite()).qrText;         // 招く側の宛先が無い QR
  const g0 = await grp(b);
  await assert.rejects(b.page.rejoinWithQr(badQr), /通知を受け取れる状態ではありません/);
  assert.deepEqual(await grp(b), g0, '家族は消していない');
  assert.equal(await b.storage.get('meta', 'famReset'), undefined, '段の印も残さない');
  // 前の版で残った続けられない印（入り直しの join の段・宛先の無い QR）は、開いた時に消す
  await b.storage.put('meta', 'famReset', { mode: 'rejoining', step: 'join', qr: badQr, at: T.ms });
  await b.page.onOpen(); await settle(n);
  assert.equal(await b.storage.get('meta', 'famReset'), undefined, '続けられない印は消した');
  // 入り直しの印（reset の段）が残っていても、作り直し（force）は作り直しをする
  await b.storage.put('meta', 'famReset', { mode: 'rejoining', step: 'reset', qr: badQr, at: T.ms });
  b.oldGroups.push(await grp(b));
  await b.page.recreateFamily({ lost: [await x.id()], force: true }); await settle(n);
  assert.ok(await grp(b), 'B は新しい家族を作った');
  assert.notEqual((await grp(b)).groupId, g0.groupId);
  assert.equal(await b.storage.get('meta', 'join'), undefined, '入り直しの申し込みはしていない');
  assert.equal((await a.page.pendingJoins()).length, 0);
});

await t('㊸ 査読4: 断られた・期限切れになった加わる途中の端末は、自分で家族を作れる（b1fcd665 と同じ）', async () => {
  const { net: n, A: a } = await threeFamily();
  const X = new Device(n, 'D', {}); await X.page.saveMember({ name: 'D', color: '#445566', isMe: true });
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  await a.page.rejectJoin((await a.page.pendingJoins())[0].id); await settle(n);
  assert.equal((await st(X)).joining, 'rejected');
  await X.page.completeSetup({ name: 'D', color: '#445566' });
  assert.ok(await grp(X), '断られた端末は自分で家族を作れる');
  const Y = new Device(n, 'E', {}); await Y.page.saveMember({ name: 'E', color: '#445566', isMe: true });
  await Y.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  T.ms += 25 * 3600000;
  await Y.page.onOpen(); await settle(n);
  assert.equal((await st(Y)).joining, 'expired');
  await Y.page.saveEvent(ev('期限切れの後の予定', 3));
  assert.ok(await grp(Y), '期限切れの端末も自分で家族を作れる');
});

await t('㊹ 査読5: サービスワーカーが古い家族の中身を受けている途中に、頁が入り直し・作り直しを始めても、順番になる（鍵）。古い家族の familyClosed や手先の端末の記録が新しい家族に残らない', async () => {
  { // 入り直し: 偽の close の受け取りの途中で入り直しを始める
    const { net: n, A: a, B: b, X: x } = await fourFamily();
    n.gate = async (e) => (e.kind === 'close' && e.to === 'B' ? { ok: false, status: 500 } : undefined);
    await recreate(a, [await x.id()]); await settle(n);
    n.gate = null;
    const qr = (await a.page.createInvite()).qrText;
    const g0 = await grp(b);
    const w = await wireFrom(x, 'close', { lost: [], at: T.ms });
    const pz = pauseAt(b, (op, s, k) => op === 'update' && s === 'meta' && k === 'familyClosed');
    const pRecv = b.sw.receive(w);
    await pz.hit;
    b.oldGroups.push(g0);
    const pRe = b.page.rejoinWithQr(qr);
    await ticks();
    assert.deepEqual(await grp(b), g0, 'サービスワーカーが受け終わるまで、入り直しは家族を消さない');
    pz.resume();
    await pRecv; await pRe; await settle(n);
    const [p] = await a.page.pendingJoins();
    await accept(n, a, b, p.id);
    const s = await st(b);
    assert.equal(s.familyClosed, null, '古い家族の familyClosed は新しい家族に残らない');
    assert.equal(await b.storage.get('meta', 'closeRelay'), undefined);
    await b.page.saveEvent(ev('入り直した後の B', 4)); await settle(n);
    assert.equal((await a.page.events(dayStr(4), dayStr(4))).length, 1, '新しい家族で送れる');
  }
  { // 作り直し: X の手先の端末の記録を受けている途中で作り直しを始める
    const { net: n, A: a, X: x } = await fourFamily();
    const xs = await x.page._ensureSelf();
    const puppet = { id: 'pup1', memberId: 'm-x', name: '手先', kind: 'pc', sub: xs.sub, vapid: xs.vapid, signPub: xs.signKey.pub, removed: false, hlc: H.format(T.ms + 500, 0, 'pup1'), dev: 'pup1' };
    const w = await wireFrom(x, 'dev', puppet);
    const pz = pauseAt(a, (op, s, k) => op === 'update' && s === 'devices' && k === 'pup1');
    const pRecv = a.sw.receive(w);
    await pz.hit;
    a.oldGroups.push(await grp(a));
    const pRc = a.page.recreateFamily({ lost: [xs.deviceId] });
    await ticks();
    assert.equal((await a.storage.get('meta', 'famReset') || {}).step || 'close', 'close', '作り直しは受け終わるまで家族を消さない');
    pz.resume();
    await pRecv; await pRc; await settle(n);
    const self = await a.page._ensureSelf();
    assert.deepEqual((await a.storage.getAll('devices')).map((d) => d.id), [self.deviceId], '手先の端末の記録は新しい家族に残らない');
  }
});

await t('㊺ 査読の軽微: 偽の close をたくさん送られても回すのは送り手ごとに1通。familyClosed には作り直した端末の名前が並ぶ。familyClosed の間は受け入れも止まる。ほかの端末から届いた家族の記録には lw を付けない。閉じた家族の一覧は消さない', async () => {
  const { net: n, A: a, B: b, C: c, X: x } = await fourFamily();
  const aId = await a.id(), xId = await x.id();
  // familyClosed の前に、B が招待を作り、申し込みが来ている
  const D = new Device(n, 'D', {}); await D.page.saveMember({ name: 'D', color: '#445566', isMe: true });
  await D.page.joinWithQr((await b.page.createInvite()).qrText); await settle(n);
  const [pD] = await b.page.pendingJoins();
  assert.ok(pD);
  const m = n.log.length;
  for (let i = 0; i < 40; i++) await forgeTo(n, x, b, 'close', { lost: [aId], at: T.ms + i }, { envHlc: H.format(T.ms + i, 0, xId) });
  const relayed = n.log.slice(m).filter((l) => l.from === 'B' && l.kind === 'close').length;
  assert.ok(relayed <= 2, `偽の close 40 通で B が回したのは ${relayed} 通（送り手ごとに1通）`);
  assert.equal((await st(b)).familyClosed.byName, 'X');
  await assert.rejects(b.page.acceptJoin(pD.id), /作り直されました/, 'familyClosed の間は受け入れも止まる');
  await recreate(a, [xId]); await settle(n);
  assert.equal((await st(b)).familyClosed.byName, 'X・A', '本物の作り直した端末の名前も出る');
  // 招く側（A）が書いた、B の家族の記録には lw が付かない
  const bMem = (await b.page.members()).find((y) => y.isMe);
  assert.equal((await a.storage.get('members', bMem.id)).lw, undefined, '招く側が書いた家族の記録は自分で書いた物ではない');
  // 閉じた家族の一覧は消さない（件数が多くても）
  const many = Array.from({ length: 70 }, (_, i) => 'old-' + i);
  await c.storage.put('meta', 'closedGroups', many);
  c.oldGroups.push(await grp(c));
  await c.page.recreateFamily({ lost: [xId], force: true }); await settle(n);
  const cl = await c.storage.get('meta', 'closedGroups');
  assert.equal(cl.length, 71); assert.ok(cl.includes('old-0'), '古い物も消さない');
});

await t('㊻ 端末を外した知らせ（removeDevice）は、電源の切れていた端末が戻って開いた時に、今の確かめ合いで届く（届いた確かめが取れるまで送り直す）', async () => {
  const { net: n, A: a, B: b, C: c, X: x } = await fourFamily();
  const xId = await x.id();
  c.dropIncoming = true;                                     // C は電源が切れていた
  await a.page.removeDevice(xId); await settle(n);
  c.dropIncoming = false; c.dropped = [];
  assert.ok((await c.page.devices()).some((d) => d.id === xId), 'C はまだ知らない');
  T.ms += 6 * 60000;
  await c.page.onOpen(); await settle(n);                     // C が開く→ C の ping で、開いている A が送り直す
  assert.ok(!(await c.page.devices()).some((d) => d.id === xId), 'C が開いた時に届いた');
  await rounds(n, [a, b, c], 2);
  assert.equal((await a.storage.getAll('outbox')).filter((e) => e.store === 'devices' && e.id === xId).length, 0, '全員の受け取りが確かめられて、外す知らせの控えが片付いた');
  // A の頁が閉じている間に C が開いた時は、A が次に開いた時に送り直す
  const { net: n2, A: a2, C: c2, X: x2 } = await fourFamily();
  c2.dropIncoming = true;
  await a2.page.removeDevice(await x2.id()); await settle(n2);
  c2.dropIncoming = false; c2.dropped = [];
  a2.pageOpen = false;
  T.ms += 6 * 60000;
  await c2.page.onOpen(); await settle(n2);
  a2.pageOpen = true;
  T.ms += 11 * 60000;
  await a2.page.onOpen(); await settle(n2);
  assert.ok(!(await c2.page.devices()).some((d) => d.name.startsWith('X')), 'A が開いた時の送り直しで届いた');
});

// ======================================================================
// 確かめの査読（2026-12-17）の小さい直し
// ======================================================================
await t('㊼ 重要1: 断られた・期限切れの後に自分で家族を作る（入り直しの時は「作り直す」で）と、加わる途中の記録と招こうとした端末の記録を消す（joining は null・端末は自分だけ・招こうとした家族へ送らない・遅れた welcome で組を上書きしない）', async () => {
  { // E1: 最初の設定で断られた後に、自分で家族を作る
    const { net: n, A: a } = await threeFamily();
    const X = new Device(n, 'D', {}); await X.page.saveMember({ name: 'D', color: '#445566', isMe: true });
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    await a.page.rejectJoin((await a.page.pendingJoins())[0].id); await settle(n);
    await X.page.completeSetup({ name: 'D', color: '#445566' });
    await X.page.createInvite();
    assert.equal((await st(X)).joining, null, '自分の家族を作ったら joining は null');
    assert.deepEqual((await X.page.devices()).map((d) => d.isThis), [true], '端末は自分だけ（招こうとした A の記録は消える）');
  }
  { // E1b: 入り直しが断られた後に、自分で家族を作る（A へ送り続けない・welcome で A を渡さない）
    const { net: n, A: a, B: b, X: x } = await fourFamily();
    await recreate(a, [await x.id()]); await settle(n);
    b.oldGroups.push(await grp(b));
    await b.page.rejoinWithQr((await a.page.createInvite()).qrText); await settle(n);
    await a.page.rejectJoin((await a.page.pendingJoins())[0].id); await settle(n);
    assert.equal((await st(b)).joining, 'rejected');
    const m = n.log.length;
    await b.page.saveEvent(ev('断られた後の B の予定', 5)); await settle(n);
    assert.equal(await grp(b), undefined, '入り直しが済むまで、予定を足しても自分の家族は作らない');
    await b.page.recreateFamily({ lost: [] }); await settle(n);
    assert.ok(await grp(b), 'B は「作り直す」で自分の家族を作った');
    assert.equal((await st(b)).joining, null);
    assert.deepEqual((await b.page.devices()).map((d) => d.isThis), [true], '端末は自分だけ');
    assert.equal(n.log.slice(m).filter((l) => l.from === 'B').length, 0, 'A へ送らない');
    const { X: y } = await joinFamily(n, b, 'Y', '#556677');
    assert.equal((await y.page.devices()).length, 2, 'welcome で A は渡らない（B と Y だけ）');
  }
  { // 期限切れの後に自分で家族を作ってから、遅れた welcome が届いても組を上書きしない
    const { net: n, A: a } = await threeFamily();
    const Y = new Device(n, 'E', {}); await Y.page.saveMember({ name: 'E', color: '#445566', isMe: true });
    await Y.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    Y.dropIncoming = true;
    await accept(n, a, Y, (await a.page.pendingJoins())[0].id);
    const late = Y.dropped; Y.dropIncoming = false; Y.dropped = [];
    assert.ok(late.length > 0, 'welcome は落ちた');
    T.ms += 25 * 3600000;
    await Y.page.onOpen(); await settle(n);
    assert.equal((await st(Y)).joining, 'expired');
    await Y.page.saveEvent(ev('期限切れの後の予定', 6));
    const gY = await grp(Y);
    for (const w of late) await Y.sw.receive(w);
    assert.deepEqual(await grp(Y), gY, '遅れた welcome で自分の家族の組を上書きしない');
    assert.equal((await st(Y)).joining, null);
  }
});

await t('㊽ 軽微: 作り直しの購読し直しの間も、サービスワーカーの受け取りは待たされない（鍵の外）。close を回す控えに全体の上限は無い（手先で枠を埋められない・送り手ごとの1通は残す）', async () => {
  { // 購読し直しに時間がかかっても、受け取りは進む
    const { net: n, A: a, B: b, X: x } = await fourFamily();
    const w = await wireFrom(b, 'ping', {});
    let open; a.subscribeGate = new Promise((r) => { open = r; });
    a.oldGroups.push(await grp(a));
    const pRc = a.page.recreateFamily({ lost: [await x.id()] });
    await ticks(50);
    let done = false;
    const pr = a.sw.receive(w).then(() => { done = true; });
    await ticks(50);
    assert.equal(done, true, '購読し直しを待つ間も受け取りは終わる');
    open(); a.subscribeGate = null;
    await pRc; await pr; await settle(n);
    assert.ok((await a.page._ensureSelf()).sub, '購読し直しは済んだ');
  }
  { // 手先 8 台の close で枠を埋められても、本物の close を回す
    const { net: n, A: a, B: b, X: x } = await fourFamily();
    const g = await grp(b);
    for (let i = 0; i < 8; i++) {
      const k = await I.generateSignKey();
      const id = 'pup' + i;
      await b.storage.put('devices', id, { id, memberId: '', name: '手先' + i, kind: 'pc', sub: null, vapid: null, signPub: k.pub, removed: false, hlc: H.format(T.ms, 0, id), dev: id });
      const envp = { v: 1, g: g.groupId, from: id, seq: 0, hlc: H.format(T.ms + i, 0, id), kind: 'close', vec: {}, body: { lost: [], at: T.ms } };
      const [wc] = await P.toWire(g, envp, { sign: (text) => I.signText(k, text) });
      assert.equal((await b.sw.receive(wc)).ok, true);
    }
    const aId = await a.id();
    await recreate(a, [await x.id()]); await settle(n);
    const rel = (await b.storage.get('meta', 'closeRelay')) || {};
    assert.ok(Object.values(rel).some((e) => e.from === aId), '本物の close も回す控えに入った');
    assert.ok(n.log.some((l) => l.from === 'B' && l.to === 'C' && l.kind === 'close'), 'B が C へ回した');
  }
});

// ======================================================================
// 版4 の足し: この端末の自分（me）を、家族の別の人（今ある Member）に付け替える setMe
// ======================================================================
await t('㊾ setMe: B が自分を X に付け替えると、全員の devices・members（isMe・hasDevice）が変わり、前の人は removeMember で全員から消える。存在しない・消された id は Error', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily(['パパ', '仮の人', 'ゆい']);
  const X = await a.page.saveMember({ name: '本物の人', color: '#7a3d9a', birthday: '1990-05-06' });
  await settle(n);
  const prev = (await b.page.members()).find((m) => m.isMe);
  assert.equal(prev.name, '仮の人');
  assert.equal((await b.page.members()).find((m) => m.id === X.id).hasDevice, false, '付け替える前は端末の無い人');
  const bId = await b.id();

  const me = await b.page.setMe(X.id);
  await settle(n);
  assert.deepEqual(me, { id: X.id, name: '本物の人', color: '#7a3d9a', isMe: true, hasDevice: true, birthday: '1990-05-06' });
  // B の手元: meId・profile・端末の記録・members
  assert.equal(await b.storage.get('meta', 'meId'), X.id);
  assert.deepEqual(await b.storage.get('meta', 'profile'), { memberId: X.id, name: '本物の人', color: '#7a3d9a', birthday: '1990-05-06' });
  assert.deepEqual((await b.page.members()).filter((m) => m.isMe).map((m) => m.id), [X.id], 'isMe は X だけ');
  assert.equal((await b.page.members()).find((m) => m.id === prev.id).hasDevice, false, '前の人は端末が無くなる');
  // A・C から見て
  for (const d of [a, c]) {
    assert.equal((await d.page.devices()).find((x) => x.id === bId).memberId, X.id, `${d.name}: B の端末の memberId が X`);
    const ms = await d.page.members();
    assert.equal(ms.find((m) => m.id === X.id).hasDevice, true, `${d.name}: X は端末のある人`);
    assert.equal(ms.find((m) => m.id === prev.id).hasDevice, false, `${d.name}: 前の人は端末が無い`);
    assert.equal(ms.find((m) => m.id === prev.id).isMe, false);
  }
  // 同じ人へもう一度（変わらない）
  assert.equal((await b.page.setMe(X.id)).id, X.id);
  // 前の人は消えていない → removeMember で全員から消える
  for (const d of [a, b, c]) assert.ok((await d.page.members()).some((m) => m.id === prev.id), `${d.name}: 付け替えただけでは前の人は残る`);
  assert.equal(await a.page.removeMember(prev.id), true);
  await settle(n);
  for (const d of [a, b, c]) assert.ok(!(await d.page.members()).some((m) => m.id === prev.id), `${d.name}: 前の人が消えた`);
  // 端末のある人は、先に付け替えてから（removeMember は Error）。自分は外せない
  await assert.rejects(a.page.removeMember(X.id), /端末のある人は、先にその端末で付け替えてください/);
  assert.ok((await a.page.members()).some((m) => m.id === X.id), 'X は残る');
  await assert.rejects(b.page.removeMember(X.id), /自分は外せません/);
  // 存在しない・消された・空の id は Error（何も変わらない）
  await assert.rejects(b.page.setMe('m-nothing'), /グループに居ない人/);
  await assert.rejects(b.page.setMe(prev.id), /グループに居ない人/);
  await assert.rejects(b.page.setMe(''), /グループに居ない人/);
  assert.equal(await b.storage.get('meta', 'meId'), X.id, 'Error の後も変わらない');
  // 送り直しても付け替えは戻らない（署名つきの本人の記録・自分の記録を回す道）
  T.ms += 6 * 60000;
  await b.page.onOpen(); await settle(n);
  assert.equal((await a.page.devices()).find((x) => x.id === bId).memberId, X.id);
  await sameState([a, b, c]);
});

await t('㊿ setMe: 組を作る前は付け替え先が無いので Error。ほかの端末が同じ人を自分にしていても壊れず（どちらも isMe は自分の端末の分だけ）、元の人の端末は残る', async () => {
  const D = new Device(new Net(), 'D', {});
  await D.page.saveMember({ name: 'D', color: '#445566', isMe: true });
  await assert.rejects(D.page.setMe('m-zzz'), /グループに居ない人/);
  const { net: n, A: a, B: b } = await threeFamily();
  const aMe = (await a.page.members()).find((m) => m.isMe);
  await b.page.setMe(aMe.id); await settle(n); // B が A と同じ人になる
  for (const d of [a, b]) {
    const m = (await d.page.members()).find((x) => x.id === aMe.id);
    assert.equal(m.isMe, true, `${d.name}: 自分の端末の分は isMe`);
    assert.equal(m.hasDevice, true);
  }
  const ds = await a.page.devices();
  for (const id of [await a.id(), await b.id()]) assert.equal(ds.find((x) => x.id === id).memberId, aMe.id, 'A と B の端末は同じ人');
  assert.equal(ds.length, 3, '端末は3台のまま');
});

await t('52 読み込み（importFile）は手元に入れた後、写し（snap）1本でまとめて送る。受け側は通知を鳴らさない。落ちた端末へも開いた時の送り直しで同じ1本が届く', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const evs = Array.from({ length: 300 }, (_, i) => ({ id: 'imp-' + i, title: '読み込んだ予定 ' + i, allDay: true, start: dayStr(200 + (i % 60)), end: dayStr(200 + (i % 60)), members: [], memo: '', reminders: [] }));
  const text = JSON.stringify({ app: 'tsunagu-cal', version: 1, members: [{ id: 'm-imp', name: 'おばあちゃん', color: '#123456' }], events: evs });
  c.dropIncoming = true; c.pageOpen = false; // C は電源が切れている
  const before = n.log.length;
  b.results = [];
  await a.page.importFile(text);
  await settle(n);
  const toB = n.log.slice(before).filter((l) => l.from === 'A' && l.to === 'B').map((l) => l.kind);
  assert.ok(!toB.includes('ev') && !toB.includes('mem'), `1件ずつは送らない（${[...new Set(toB)].join(',')}）`);
  assert.ok(toB.filter((k) => k === 'part' || k === 'snap').length <= 10, `B へは写し1本（${toB.length} 通）`);
  const ob = await a.storage.getAll('outbox');
  assert.equal(ob.filter((e) => e.bulk).length, 1, '控えはまとめた1件');
  assert.equal((await b.page.events(dayStr(200), dayStr(260))).length, 300, 'B に全部届いた');
  assert.ok((await b.page.members()).some((m) => m.name === 'おばあちゃん'), '家族も届いた');
  const snaps = b.results.filter((r) => r.kind === 'snap');
  assert.equal(snaps.length, 1, 'B が当てた写しは1本');
  for (const r of b.results) {
    assert.ok(!r.notice, '予定の通知の中身は付かない');
    assert.equal(r.notification.silent, true, `通知は鳴らない（${r.kind}）`);
  }
  // 落ちていた C は、開いた時の送り直しで同じ1本を受ける
  c.dropIncoming = false; c.pageOpen = true; c.dropped = []; c.results = [];
  T.ms += 11 * 60000;
  await c.page.onOpen(); await settle(n);
  assert.equal((await c.page.events(dayStr(200), dayStr(260))).length, 300, 'C にも全部届いた');
  assert.equal(c.results.filter((r) => r.kind === 'snap').length, 1);
  assert.ok(c.results.every((r) => !r.notice && r.notification.silent === true), 'C でも鳴らない');
  await sameState([a, b, c]);
  // 全員の受け取り済みが届けば、まとめた控えも片付く
  T.ms += 11 * 60000;
  await b.page.sync(); await c.page.sync(); await settle(n); await a.page.sync(); await settle(n);
  assert.equal((await a.storage.getAll('outbox')).filter((e) => e.bulk).length, 0, 'まとめた控えは片付いた');
});

/** ログの中の from→to の全部の写し（snap・part を組み立てた物）の body を並べる（送り手の今の組の鍵で開く） */
async function snapBodies(n, from, to, since) {
  const g = await from.storage.get('meta', 'group');
  const scratch = createMemoryStorage();
  const out = [];
  for (const l of n.log.slice(since)) {
    if (l.from !== from.name || l.to !== to.name || !l.wrapper || l.wrapper.t) continue;
    let envp;
    try { envp = (await P.openSigned(g, l.wrapper)).envp; } catch (_) { continue; }
    if (envp.kind === 'part') envp = await P.addPart(scratch, envp, T.ms);
    if (envp && envp.kind === 'snap') out.push(envp.body);
  }
  return out;
}

await t('53 全部の写し（snap）に、相手がもう受け取った消した印は入れない。入れる消した印は中身（題・メモ）を出さない形', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const e1 = await a.page.saveEvent(ev('前に消した予定', 30, { memo: '秘密のメモ' }));
  await settle(n);
  await a.page.deleteEvent(e1.id); await settle(n);
  T.ms += 11 * 60000;
  for (const d of [a, b, c, a]) { await d.page.sync({ force: true }); await settle(n); }
  assert.ok((await a.storage.get('events', e1.id)).gc, 'A の消した印に、運んだ番号の印（gc）が付いた');
  b.dropIncoming = true; b.pageOpen = false;
  const e2 = await a.page.saveEvent(ev('B の不在中に消す予定', 31, { memo: '中身のメモ' }));
  await a.page.deleteEvent(e2.id); await settle(n);
  T.ms += 29 * DAY;
  await a.page.sync(); await settle(n);
  assert.equal((await a.storage.getAll('outbox')).length, 0, '28 日たった控えは掃除済み');
  assert.ok(await a.storage.get('events', e1.id), '30 日たっていない消した印はまだ消さない');
  b.dropIncoming = false; b.pageOpen = true; b.dropped = [];
  const since = n.log.length;
  await b.page.onOpen(); await settle(n);
  const bodies = await snapBodies(n, a, b, since);
  assert.equal(bodies.length, 1, 'A から B へ全部の写しが1本');
  const ids = bodies[0].events.map((x) => x.id);
  assert.ok(!ids.includes(e1.id), 'B がもう受け取った消した印は入らない');
  const t2 = bodies[0].events.find((x) => x.id === e2.id);
  assert.ok(t2 && t2.deleted, 'B がまだの消した印は入る');
  assert.equal(t2.title, '');
  assert.ok(!('memo' in t2) && !('start' in t2), '消した印は中身を出さない');
  assert.ok(bodies[0].events.every((x) => !('gc' in x) && !('lw' in x)), '手元だけの印は出さない');
  assert.equal((await b.storage.get('events', e2.id)).deleted, true, 'B で消えた');
  await sameState([a, b, c]);
});

await t('54 消した印の掃除: 家族の端末全部の受け取り済みが届き、消してから 75 日たった印だけ消す。届いていない端末がいる間は消さない。90 日届かない端末は自動で外さず、人が外せば数えない', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const round = async () => { T.ms += 11 * 60000; for (const d of [a, b, c, a, b, c]) { await d.page.sync({ force: true }); await settle(n); } };
  const e1 = await a.page.saveEvent(ev('みんな受け取る', 40)); await settle(n);
  await a.page.deleteEvent(e1.id); await settle(n);
  await round();
  T.ms += 74 * DAY; await round();
  for (const d of [a, b, c]) assert.ok(await d.storage.get('events', e1.id), `${d.name}: 29 日では消さない`);
  T.ms += 2 * DAY; await round(); await round();
  for (const d of [a, b, c]) assert.equal(await d.storage.get('events', e1.id), undefined, `${d.name}: 全員が受け取り 75 日たった印は消えた`);
  // C が切れている間に消した印は、75 日たっても消さない
  c.dropIncoming = true; c.pageOpen = false; c.netDown = true;
  const e3 = await b.page.saveEvent(ev('C の不在中に消す', 41)); await settle(n);
  await b.page.deleteEvent(e3.id); await settle(n);
  const roundAB = async () => { T.ms += 11 * 60000; for (const d of [a, b, a, b]) { await d.page.sync({ force: true }); await settle(n); } };
  await roundAB();
  T.ms += 76 * DAY; await roundAB();
  for (const d of [a, b]) assert.ok(await d.storage.get('events', e3.id), `${d.name}: C の受け取りが無い間は消さない`);
  assert.equal((await a.page.devices()).length, 3, 'まだ C は外さない（31 日）');
  // C から 90 日を超えて何も届かない（A・B どうしは届き合っている）→ 印が付くだけで外さない。消した印も残る
  T.ms += 60 * DAY; await roundAB(); await roundAB();
  const cId = await c.id();
  for (const d of [a, b]) {
    assert.ok((await d.page.devices()).find((x) => x.id === cId).silentDays >= 90, `${d.name}: 90 日届かない C は外さず印`);
    assert.ok(await d.storage.get('events', e3.id), `${d.name}: C がいる間は消した印を消さない`);
  }
  // 人が外せば、残りの受け取りで掃除
  await a.page.removeDevice(cId); await settle(n); await roundAB(); await roundAB();
  for (const d of [a, b]) {
    assert.ok(!(await d.page.devices()).some((x) => x.id === cId), `${d.name}: C は外れた`);
    assert.equal(await d.storage.get('events', e3.id), undefined, `${d.name}: 外した C は数えず、消した印は消えた`);
  }
});

await t('55 この端末自身が長く閉じていた時は（ほかの端末から最後に届いたのも同じ頃）、90 日たっても誰にも「応答が無い」の印を付けない', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  await a.page.sync({ force: true }); await settle(n);
  for (const d of [b, c]) { d.dropIncoming = true; d.pageOpen = false; d.netDown = true; }
  T.ms += 100 * DAY;
  await a.page.sync({ force: true }); await settle(n);
  await a.page.sync({ force: true }); await settle(n);
  assert.equal((await a.page.devices()).length, 3, 'A は B・C を外さない');
  assert.ok((await a.page.devices()).every((x) => x.silentDays === undefined), 'この端末が閉じていた分は数えない');
});

await t('51 大きな写しの組み立ては part の数に比例（part ごとの別レコード・受けるたびに全部を書き直さない）。gzip で縮めて分け、z の無い前の版の part も組み立つ', async () => {
  const g = G.generateGroup();
  // 縮まない中身（散らばる字）で part を多く作る
  let seed = 4242;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const big = (len) => Array.from({ length: len }, () => String.fromCodePoint(0x4e00 + Math.floor(rnd() * 20000))).join('');
  const written = async (K) => {
    const raw = createMemoryStorage();
    let bytes = 0;
    const st = { ...raw, get: raw.get, getAll: raw.getAll, del: raw.del,
      put: async (s, k, v) => { bytes += JSON.stringify(v).length; return raw.put(s, k, v); },
      update: async (s, k, fn) => { const r = await raw.update(s, k, fn); if (r.changed && r.new) bytes += JSON.stringify(r.new).length; return r; } };
    const env = { v: 1, g: g.groupId, from: 'aaaaaa', seq: 0, hlc: H.format(T.ms, 0, 'aaaaaa'), kind: 'snap', vec: {}, body: { events: [{ memo: big(K * 330) }] } };
    const wires = await P.toWire(g, env);
    let inner = null;
    for (const w of wires) {
      const r = await P.addPart(st, (await P.openSigned(g, w)).envp, T.ms);
      if (r) inner = r;
    }
    assert.equal(inner && inner.body.events[0].memo.length, K * 330, '組み立て直せた');
    assert.equal((await raw.getAll('parts')).length, 0, '途中の分割は片付いた');
    return { n: wires.length, bytes };
  };
  const s = await written(20), l = await written(160);
  assert.ok(l.n >= 6 * s.n, `part の数 ${s.n} → ${l.n}`);
  const perS = s.bytes / s.n, perL = l.bytes / l.n;
  assert.ok(perL < perS * 1.5, `part 1通あたりの書き込みが part の数で増えない（${perS.toFixed(0)} → ${perL.toFixed(0)} バイト）`);
  // gzip: よく縮む中身（同じ形の予定がたくさん）は、縮めずに分けた時より大幅に少ない通数になる
  const evs = Array.from({ length: 600 }, (_, i) => ({ id: 'ev-' + i, title: '保育園の送り', allDay: false, start: '2026-12-20T08:00', end: '2026-12-20T09:00', members: [], memo: '', repeat: null, reminders: [30], hlc: H.format(T.ms, i, 'aaaaaa'), dev: 'aaaaaa', updatedBy: 'm-a' }));
  const envBig = { v: 1, g: g.groupId, from: 'aaaaaa', seq: 0, hlc: H.format(T.ms, 0, 'aaaaaa'), kind: 'snap', vec: {}, body: { events: evs } };
  const wiresBig = await P.toWire(g, envBig);
  const plainParts = Math.ceil(new TextEncoder().encode(JSON.stringify(envBig)).length / 1900);
  assert.ok(wiresBig.length * 5 <= plainParts, `gzip で縮めた（${wiresBig.length} 通・縮めなければ約 ${plainParts} 通）`);
  // 前の版の part（z が無い・縮めていない）も組み立つ
  const st2 = createMemoryStorage();
  const bytes = new TextEncoder().encode(JSON.stringify(envBig));
  const n = Math.ceil(bytes.length / 1900);
  let got = null;
  for (let i = n - 1; i >= 0; i--) {
    const r = await P.addPart(st2, { from: 'aaaaaa', body: { id: 'old', i, n, data: Buffer.from(bytes.subarray(i * 1900, (i + 1) * 1900)).toString('base64url') } }, T.ms);
    if (r) got = r;
  }
  assert.equal(got && got.body.events.length, 600, 'z の無い part も組み立つ');
});

// ---------- 版5: 繰り返しの「この日だけ直す・消す」とリマインダー ----------
const titlesOn = async (d, f, to) => (await d.page.events(f, to)).map((e) => `${e.date} ${e.title}${e.overridden ? '*' : ''}`);
const weeklyMonThu = (extra = {}) => ({
  title: '習い事', allDay: false, start: '2027-07-05T16:00', end: '2027-07-05T17:00', members: [], reminders: [30],
  repeat: { freq: 'weekly', interval: 1, until: null, weekdays: [1, 4] }, ...extra,
});

await t('56 この日だけ直す・消す: B が 1 回を直し、C が別の回を消し、同時に A が予定全体の題を直しても、全員が同じ中身にそろい、どれも消えない', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const base = await a.page.saveEvent(weeklyMonThu());
  await settle(n);
  n.hold = [];
  await a.page.saveEvent({ id: base.id, title: '習い事（新）' });
  T.ms += 1000;
  const ov = await b.page.saveEvent({ id: base.id, title: '習い事（振替）', start: '2027-07-09T10:00', end: '2027-07-09T11:00' }, { occurrence: '2027-07-08' });
  assert.equal(ov.id, base.id, '直した回の id は繰り返しの予定の id');
  assert.equal(ov.occurrence, '2027-07-08');
  assert.equal(ov.overridden, true);
  assert.deepEqual(ov.repeat, base.repeat, '繰り返しの形も付く（画面が「この日だけ／すべて」を出せる）');
  await c.page.deleteEvent(base.id, { date: '2027-07-12' }); // 前の版と同じ date だけでも、その日の回を消せる
  await settle(n);
  await n.release();
  await settle(n);
  await sameState([a, b, c]);
  assert.deepEqual(await titlesOn(a, '2027-07-05', '2027-07-19'), [
    '2027-07-05 習い事（新）', '2027-07-09 習い事（振替）*', '2027-07-15 習い事（新）', '2027-07-19 習い事（新）']);
  // 予定全体の記録は書き換わっていない（消した回は別の記録）
  const raw = await a.storage.get('events', base.id);
  assert.deepEqual(raw.exclude, []);
  // 消したのを 2 回押しても同じ・回でない日・直した回の元の日を date で消すと、何も起きない／直した回が消える
  await c.page.deleteEvent(base.id, { date: '2027-07-12' });
  await c.page.deleteEvent(base.id, { date: '2027-07-13' });
  await settle(n);
  await sameState([a, b, c]);
  await a.page.deleteEvent(base.id, { date: '2027-07-09' }); // 動かした先の日を押して消す
  await settle(n);
  assert.deepEqual(await titlesOn(c, '2027-07-05', '2027-07-15'), ['2027-07-05 習い事（新）', '2027-07-15 習い事（新）']);
  // 予定全体を消すと、直した回・消した回の記録も出ない
  await b.page.deleteEvent(base.id);
  await settle(n);
  assert.deepEqual(await titlesOn(a, '2027-07-01', '2027-07-31'), []);
  await sameState([a, b, c]);
});

await t('57 同じ回を 2 台で直すと後の方が残り、負けた端末に conflict が付く（occurrence を付けて消せる）。消すと直すが重なっても後の方', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const base = await a.page.saveEvent(weeklyMonThu());
  await settle(n);
  n.hold = [];
  await a.page.saveEvent({ id: base.id, title: 'A の案' }, { occurrence: '2027-07-15' });
  T.ms += 1000;
  await b.page.saveEvent({ id: base.id, title: 'B の案', memo: 'B が後' }, { occurrence: '2027-07-15' });
  await settle(n);
  await n.release();
  await settle(n);
  await sameState([a, b, c]);
  const shown = (await a.page.events('2027-07-15', '2027-07-15'))[0];
  assert.equal(shown.title, 'B の案');
  assert.equal(shown.memo, 'B が後');
  assert.equal(shown.start, '2027-07-15T16:00', '時刻は渡さなければその回の時刻のまま');
  assert.equal(shown.conflict.by, (await b.me()).id, 'A に「上書きされました」');
  assert.equal((await b.page.events('2027-07-15', '2027-07-15'))[0].conflict, null);
  await a.page.dismissConflict(base.id, { occurrence: '2027-07-15' });
  assert.equal((await a.page.events('2027-07-15', '2027-07-15'))[0].conflict, null);
  // 同じ回を、A が消して B が後から直す → B の直しが残る（回が戻る）
  n.hold = [];
  await a.page.deleteEvent(base.id, { occurrence: '2027-07-19' });
  T.ms += 1000;
  await b.page.saveEvent({ id: base.id, title: '残す' }, { occurrence: '2027-07-19' });
  await n.release();
  await settle(n);
  await sameState([a, b, c]);
  assert.deepEqual(await titlesOn(c, '2027-07-19', '2027-07-19'), ['2027-07-19 残す*']);
  // 逆の順（B が直して A が後から消す）→ 消える
  n.hold = [];
  await b.page.saveEvent({ id: base.id, title: '直す' }, { occurrence: '2027-07-22' });
  T.ms += 1000;
  await a.page.deleteEvent(base.id, { occurrence: '2027-07-22' });
  await n.release();
  await settle(n);
  await sameState([a, b, c]);
  assert.deepEqual(await titlesOn(c, '2027-07-22', '2027-07-22'), []);
  // 消した回を後から直す（同じ端末）と戻る
  await a.page.saveEvent({ id: base.id, title: '戻した' }, { occurrence: '2027-07-22' });
  await settle(n);
  assert.deepEqual(await titlesOn(b, '2027-07-22', '2027-07-22'), ['2027-07-22 戻した*']);
  // 回でない日は Error・繰り返しの規則を変えて回でなくなった日の記録は出ない
  await assert.rejects(a.page.saveEvent({ id: base.id, title: 'x' }, { occurrence: '2027-07-20' }), /その日は繰り返しの予定の回ではありません/);
  await a.page.saveEvent({ id: base.id, repeat: { freq: 'weekly', interval: 1, until: null, weekdays: [1] } });
  await settle(n);
  // 回でなくなった日（木曜）の「この日だけ直した回」は消えず、独立した1回の予定（* の付かない）として残る（2026-12-21 から。前は黙って出なかった）
  assert.deepEqual(await titlesOn(c, '2027-07-15', '2027-07-26'), ['2027-07-15 B の案', '2027-07-19 残す*', '2027-07-22 戻した', '2027-07-26 習い事']);
  await sameState([a, b, c]);
});

await t('58 自分だけの繰り返しの予定の回を直しても家族へ中身が出ない。家族の変更の通知: その回を消した時は「削除」', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const mine = await a.page.saveEvent(weeklyMonThu({ title: '秘密', private: true }));
  await a.page.saveEvent({ id: mine.id, title: '秘密の振替' }, { occurrence: '2027-07-08' });
  await settle(n);
  assert.equal((await a.page.events('2027-07-08', '2027-07-08'))[0].private, true);
  assert.deepEqual(await titlesOn(b, '2027-07-01', '2027-07-31'), [], 'B には出ない');
  assert.ok(!JSON.stringify(await b.storage.getAll('events')).includes('秘密'), 'B の保存にも中身が無い');
  const fam = await a.page.saveEvent(weeklyMonThu({ title: '家族の' }));
  await settle(n);
  const mark = b.results.length;
  await a.page.deleteEvent(fam.id, { occurrence: '2027-07-08' });
  await settle(n);
  const notes = b.results.slice(mark).map((r) => r.notice).filter(Boolean);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].action, 'delete');
  assert.equal(notes[0].title, '家族の');
  assert.equal(notes[0].start, '2027-07-08T16:00');
});

await t('59 リマインダー: alarms() は繰り返しの各回・この日だけ直した回・消した回・終日・人の絞り込み・設定の切を正しく数える。5つを超える・読めない値は Error', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const L = (date, hm) => new Date(...date.split('-').map((x, i) => (i === 1 ? Number(x) - 1 : Number(x))), ...hm.split(':').map(Number)).toISOString();
  const base = await a.page.saveEvent(weeklyMonThu({ reminders: [10, { days: 1, time: '20:00' }] }));
  await a.page.saveEvent({ id: base.id, start: '2027-07-08T09:00', end: '2027-07-08T10:00', reminders: [60] }, { occurrence: '2027-07-08' });
  await a.page.deleteEvent(base.id, { occurrence: '2027-07-12' });
  await a.page.saveEvent({ title: '終日', allDay: true, start: '2027-07-06', end: '2027-07-07', members: [], reminders: [{ days: 0, time: '07:00' }] });
  const bMe = (await b.me()).id;
  const kid = (await a.page.saveMember({ name: 'こども', color: '#112233' })).id; // 端末の無い人
  await a.page.saveEvent({ title: '子だけ', allDay: false, start: '2027-07-06T14:00', end: '2027-07-06T15:00', members: [kid], reminders: [30] });
  await a.page.saveEvent({ title: '子と B', allDay: false, start: '2027-07-06T17:00', end: '2027-07-06T18:00', members: [kid, bMe], reminders: [30] });
  await a.page.saveEvent({ title: 'B だけ', allDay: false, start: '2027-07-06T12:00', end: '2027-07-06T13:00', members: [bMe], reminders: [5] });
  await settle(n);
  const from = Date.parse(L('2027-07-04', '00:00')), to = Date.parse(L('2027-07-15', '23:59'));
  const got = (await a.page.alarms({ from, to })).map((x) => `${x.at} ${x.title} ${x.occurrence}`);
  assert.deepEqual(got, [
    `${L('2027-07-04', '20:00')} 習い事 2027-07-05`,
    `${L('2027-07-05', '15:50')} 習い事 2027-07-05`,
    `${L('2027-07-06', '07:00')} 終日 null`,
    `${L('2027-07-06', '13:30')} 子だけ null`, // 端末のある人がいない予定は、全員の端末で鳴る（誰にも鳴らない予定を作らない）
    `${L('2027-07-08', '08:00')} 習い事 2027-07-08`, // 直した回は直した時刻と直したリマインダー
    `${L('2027-07-14', '20:00')} 習い事 2027-07-15`, // 07-12 は消した＝07-11 20:00 も 07-12 15:50 も無い
    `${L('2027-07-15', '15:50')} 習い事 2027-07-15`,
  ]);
  const one = (await a.page.alarms({ from, to }))[0];
  assert.equal(one.key, `${base.id}|2027-07-05|d1@20:00`);
  assert.equal(one.when, '7月5日(月) 16:00〜17:00');
  assert.deepEqual(one.reminder, { days: 1, time: '20:00' });
  // B には「B だけ」も鳴る・A には鳴らない
  const gotB = (await b.page.alarms({ from, to })).map((x) => x.title);
  assert.ok(gotB.includes('B だけ') && !got.some((x) => x.includes('B だけ')));
  assert.ok(gotB.includes('子だけ') && gotB.includes('子と B') && !got.some((x) => x.includes('子と B')), '端末のある人が1人でも居れば、その人の端末だけ');
  // 範囲・件数・設定の切
  assert.equal((await a.page.alarms({ from, to, limit: 2 })).length, 2);
  assert.deepEqual(await a.page.alarms({ from: to, to: from }), []);
  await a.page.setSettings({ notify: { beforeEvent: false } });
  assert.deepEqual(await a.page.alarms({ from, to }), []);
  await a.page.setSettings({ notify: { beforeEvent: true } });
  // 送った先でも同じ形でそろう（リマインダーの形が同期で崩れない）
  const raw = await b.storage.get('events', base.id);
  assert.deepEqual(raw.reminders, [10, { days: 1, time: '20:00' }]);
  // Error
  await assert.rejects(a.page.saveEvent({ id: base.id, reminders: [1, 2, 3, 4, 5, 6] }), /リマインダーは5つまでです/);
  await assert.rejects(a.page.saveEvent({ id: base.id, reminders: [{ days: 1, time: '24:00' }] }), /リマインダーの設定が正しくありません/);
  await assert.rejects(a.page.saveEvent({ id: base.id, repeat: { freq: 'monthly', nth: 1 } }), /繰り返しの設定が正しくありません/);
  assert.equal(typeof a.page.alarms, 'function');
});

/** d の今の購読（宛先）が push サービスで無効になった（期限切れ・解約。古い宛先へは 410）。次に購読すると新しい宛先になる */
function expireSub(n, d) { n.routes.delete(d.sub.endpoint); n.goneEndpoints.add(d.sub.endpoint); }
const unreach = async (d) => (await st(d)).unreachable;

await t('60 2台（A・B）が同時に宛先を作り直して互いの古い宛先を「届かない」と覚えても、3台目（C）が新しい宛先を中継してそろう（C の頁が開いていても・閉じていても）', async () => {
  for (const cOpen of [true, false]) {
    const { net: n, A: a, B: b, C: c } = await threeFamily();
    const aId = await a.id(), bId = await b.id();
    T.ms += 60 * 60000;
    c.pageOpen = cOpen;
    expireSub(n, a); expireSub(n, b);                       // 2台の購読が同時に無効になった
    await Promise.all([a.page.ensureSubscription(), b.page.ensureSubscription()]); // 2台が同時に開いて宛先を作り直す
    await settle(n);
    await a.page.sync({ force: true }); await b.page.sync({ force: true }); await settle(n);
    if (!cOpen) { // C は受けて記録するだけ。後で頁を開く
      c.pageOpen = true;
      T.ms += 6 * 60000;
      await c.page.onOpen(); await settle(n);
    }
    const sa = await a.page._ensureSelf(), sb = await b.page._ensureSelf();
    assert.equal((await b.storage.get('devices', aId)).sub.endpoint, sa.sub.endpoint, `B が A の新しい宛先を知る（C ${cOpen ? '開' : '閉'}）`);
    assert.equal((await a.storage.get('devices', bId)).sub.endpoint, sb.sub.endpoint, `A が B の新しい宛先を知る（C ${cOpen ? '開' : '閉'}）`);
    assert.deepEqual(await unreach(a), [], 'A に届かない端末は無い');
    assert.deepEqual(await unreach(b), [], 'B に届かない端末は無い');
    await a.page.saveEvent(ev(`作り直しの後の A（C ${cOpen ? '開' : '閉'}）`, 8)); await settle(n);
    await b.page.saveEvent(ev(`作り直しの後の B（C ${cOpen ? '開' : '閉'}）`, 9)); await settle(n);
    assert.equal((await b.page.events(dayStr(8), dayStr(8))).length, 1, 'A の予定が B に届く');
    assert.equal((await a.page.events(dayStr(9), dayStr(9))).length, 1, 'B の予定が A に届く');
    await sameState([a, b, c]);
  }
});

await t('60 続き: 中継された端末の記録は本人の署名が要る。C が A の記録の宛先を自分の物に書き換えて B へ回しても受けない（署名の公開鍵を替えても・署名を外しても）', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const aId = await a.id(), cId = await c.id();
  T.ms += 60 * 60000;
  expireSub(n, a);
  await a.page.ensureSubscription(); await settle(n);     // 本人の署名つきの新しい記録（ssig）
  const rec = await c.storage.get('devices', aId);
  assert.ok(rec.ssig, '本人の記録に本人の署名が付く');
  const before = await b.storage.get('devices', aId);
  const cSelf = await c.page._ensureSelf();
  const tries = [
    { ...bare(rec), sub: cSelf.sub, hlc: H.format(T.ms + 1000, 0, aId), dev: aId },                       // 宛先だけ書き換え（署名が合わない）
    { ...bare(rec), sub: cSelf.sub, signPub: cSelf.signKey.pub, hlc: H.format(T.ms + 2000, 0, aId), dev: aId }, // 署名の公開鍵も替える
  ];
  const { ssig, ...noSig } = bare(rec);
  tries.push({ ...noSig, sub: cSelf.sub, hlc: H.format(T.ms + 3000, 0, aId), dev: aId });                  // 署名を外す
  tries[0].ssig = rec.ssig;
  for (const r of tries) await forgeTo(n, c, b, 'dev', r);
  assert.deepEqual(await b.storage.get('devices', aId), before, 'C が回した偽の A の記録は受けない');
  // 本物の記録（本人の署名のまま）を C が回すのは受ける
  await forgeTo(n, c, b, 'dev', rec);
  assert.equal((await b.storage.get('devices', aId)).hlc, rec.hlc);
  assert.ok(cId);
  // (a) 巻き戻し: A がもう一度宛先を作り直した後に、C が本物の古い版（rec）を回しても受けない
  T.ms += 60000;
  expireSub(n, a);
  await a.page.ensureSubscription(); await settle(n);
  const rec2 = await b.storage.get('devices', aId);
  assert.ok(H.compare(rec2.hlc, rec.hlc) > 0 && rec2.ssig);
  await forgeTo(n, c, b, 'dev', rec);
  assert.deepEqual(await b.storage.get('devices', aId), rec2, '本物でも古い版へは戻らない');
  // (b) 外した端末: B が A を外した後に、C が A の本物の署名つきの記録を回しても生き返らない
  await b.page.removeDevice(aId); await settle(n);
  const rec3 = await c.storage.get('devices', aId);
  await forgeTo(n, c, b, 'dev', { ...rec2, removed: false });
  await forgeTo(n, c, b, 'snap', { members: [], events: [], devices: [rec2], vec: {} });
  assert.equal((await b.storage.get('devices', aId)).removed, true, '外した端末は中継でも生き返らない');
  assert.ok(rec3);
});

await t('60 続き2: 中継できたら、その id を相手の lost から外す（相手が ping し直すまで同じ版を回し直さない）', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const aId = await a.id(), bId = await b.id(), cId = await c.id();
  // 回せたら相手の lost から外す（相手が ping し直すまで同じ版を回し直さない）
  const oldB = await a.storage.get('devices', bId);
  a.dropIncoming = true;                                  // A は B の新しい記録を受け取れない（古い版のまま）
  T.ms += 60000;
  expireSub(n, b);
  await b.page.ensureSubscription(); await settle(n);
  a.dropIncoming = false;
  await forgeTo(n, a, c, 'ping', { lost: { [bId]: oldB.hlc } }); // A から C へ「B に届かない」
  const toA = n.log.filter((e) => e.from === 'C' && e.to === 'A' && e.kind === 'dev').length;
  assert.ok(toA >= 1, 'C が B の新しい記録を A へ回した');
  assert.equal(((await c.storage.get('meta', 'peers'))[aId] || {}).lost, undefined, '回せた id は lost から外れる');
});

await t('60 続き3: 届かない知らせ（ping）が送れなかった時は、確かめ合いの時刻を進めない（次の sync ですぐ送り直す）', async () => {
  const { net: n, B: b, C: c } = await threeFamily();
  const cId = await c.id();
  const before = ((await b.storage.get('meta', 'peers'))[cId] || {}).lastPing;
  T.ms += 10 * 60000;
  b.netDown = true;
  await b.page.sync(); await settle(n);
  b.netDown = false;
  assert.equal(((await b.storage.get('meta', 'peers'))[cId] || {}).lastPing, before, '送れなかった ping で lastPing は進まない');
});

await t('60 続き4: 自分の端末の記録は、本人の署名まで済ませて1回で書く（途中で落ちても、署名なしの新しい版が残らない）', async () => {
  const { net: n, A: a } = await threeFamily();
  const aId = await a.id();
  const old = await a.storage.get('devices', aId);
  T.ms += 60000;
  expireSub(n, a);
  a.fault = (op, s, k, v) => op === 'update' && s === 'devices' && k === aId && v && v.ssig;
  await a.page.ensureSubscription().catch(() => {});
  a.fault = null;
  const now = await a.storage.get('devices', aId);
  assert.ok(now.hlc === old.hlc || now.ssig, '書けた新しい版には必ず本人の署名がある');
  await settle(n);
});

await t('61 アプリの入れ直しで頁が死んだ橋（返事の無い port）を持ったままでも、送り待ちに残し、新しい port が来たらすぐ送る。死んだ port へは毎回待たない', async () => {
  const n = new Net();
  const a = await createFamily(n, 'A', '#2f6db5');
  // B は TWA の中の頁: 送る道は橋の port だけ（PC の送る係は無い）
  const holder = {};
  const livePort = () => {
    const p = { onmessage: null, posted: 0 };
    p.postMessage = (s) => {
      p.posted++;
      const m = JSON.parse(s);
      if (m.type !== 'send') return;
      n.deliver(holder.dev || n.devices.find((d) => d.name === 'B'), { endpoint: m.endpoint, headers: m.headers, bodyBase64: m.bodyBase64 })
        .then((r) => p.onmessage && p.onmessage({ data: JSON.stringify({ type: 'result', reqId: m.reqId, ok: r.ok, status: r.status }) }));
    };
    return p;
  };
  const deadPort = () => ({ onmessage: null, posted: 0, postMessage() { this.posted++; } }); // アプリの前の版が持っていた port（返事が来ない）
  const bridge = { port: livePort(), cbs: [], getPort: () => bridge.port, onPort: (cb) => bridge.cbs.push(cb) };
  const give = (p) => { bridge.port = p; bridge.cbs.slice().forEach((cb) => cb(p)); }; // store.js と同じ: 新しい port を受けたら差し替えて知らせる
  const transport = createPageTransport({ bridge, fetchImpl: async () => { throw new Error('送る係は無い'); }, appTimeoutMs: 400 });
  const { X: b } = await joinFamily(n, a, 'B', '#b4472f', { engineOpts: { transport } });
  holder.dev = b;
  await settle(n);
  assert.equal((await a.page.devices()).length, 2);
  // アプリを入れ直した: Chrome は頁を読み込み直さず、頁は死んだ port を持ったまま
  const dead = deadPort();
  bridge.port = dead;
  await b.page.saveEvent(ev('橋が死んでいる間 1', 10)); await settle(n);
  await new Promise((r) => setTimeout(r, 450)); await settle(n);
  assert.equal((await st(b)).state, 'offline', '返事が無いので offline');
  const t0 = Date.now();
  await b.page.saveEvent(ev('橋が死んでいる間 2', 11)); await settle(n);
  assert.ok(Date.now() - t0 < 300, `死んだと分かった port へは待たずに送り待ちへ（${Date.now() - t0}ms）`);
  assert.equal(dead.posted, 1, '死んだ port へ送るのは最初の1回だけ');
  assert.equal((await a.page.events(dayStr(10), dayStr(11))).length, 0, 'まだ A には届かない');
  assert.ok((await st(b)).pendingCount >= 2, '送り待ちに残る');
  // アプリの橋が開き直した（新しい port が頁へ来た）→ すぐ送り待ちを送る（頁を開き直さなくても）
  give(livePort());
  await new Promise((r) => setTimeout(r, 10)); await settle(n);
  await new Promise((r) => setTimeout(r, 10)); await settle(n);
  assert.equal((await a.page.events(dayStr(10), dayStr(11))).length, 2, '新しい port で送り待ちが A へ届く');
  assert.notEqual((await st(b)).state, 'offline', 'offline が解ける');
  await sameState([a, b]);
});

await t('61 続き: アプリが一時的に遅いだけで返事を落としても、死んだ port に一定の間ごとに1通だけ通して確かめ、生きていれば送り待ちを送る（新しい port を待たない）', async () => {
  const n = new Net();
  const a = await createFamily(n, 'A', '#2f6db5');
  let drop = 0; // この数だけ返事を落とす（アプリが遅い）
  const port = { onmessage: null, posted: 0 };
  port.postMessage = (s) => {
    port.posted++;
    const m = JSON.parse(s);
    if (m.type !== 'send') return;
    if (drop > 0) { drop--; return; }
    n.deliver(n.devices.find((d) => d.name === 'B'), { endpoint: m.endpoint, headers: m.headers, bodyBase64: m.bodyBase64 })
      .then((r) => port.onmessage && port.onmessage({ data: JSON.stringify({ type: 'result', reqId: m.reqId, ok: r.ok, status: r.status }) }));
  };
  const bridge = { port, cbs: [], getPort: () => bridge.port, onPort: (cb) => bridge.cbs.push(cb) };
  const transport = createPageTransport({ bridge, fetchImpl: async () => { throw new Error('送る係は無い'); }, appTimeoutMs: 100, deadRecheckMs: 300 });
  const { X: b } = await joinFamily(n, a, 'B', '#b4472f', { engineOpts: { transport } });
  await settle(n);
  drop = 1;
  await b.page.saveEvent(ev('遅れて落ちた 1', 12)); await settle(n);
  await new Promise((r) => setTimeout(r, 150)); await settle(n);
  assert.equal(transport.state(), 'none', '返事が無かったので死んだ印');
  await b.page.saveEvent(ev('死んだ印の間 2', 13)); await settle(n);
  const posted = port.posted;
  assert.equal((await a.page.events(dayStr(12), dayStr(13))).length, 0);
  await new Promise((r) => setTimeout(r, 350));
  await b.page.sync(); await settle(n);                    // 確かめの1通が通る → 返事が来て生き返る → 送り待ちを送る
  await new Promise((r) => setTimeout(r, 20)); await settle(n);
  await new Promise((r) => setTimeout(r, 20)); await settle(n);
  assert.ok(port.posted > posted, '一定の間の後に確かめの1通を通した');
  assert.equal(transport.state(), 'twa', '返事が来て生き返った');
  assert.equal((await a.page.events(dayStr(12), dayStr(13))).length, 2, '送り待ちが届く（新しい port が来なくても）');
  assert.notEqual((await st(b)).state, 'offline');
});

await t('62 リマインダーの一覧を死んだ port（前のプロセスの橋）へ渡しても、受け取りの返事が無ければ早く見切り、新しい port が来たら必ず渡し直す', async () => {
  // アプリの代わりの port: alive なら alarms・widget に受け取りの返事（alarms-ok・widget-ok）を返す（Bridge.java と同じ）
  const mkPort = (alive) => {
    const p = { onmessage: null, got: [] };
    p.postMessage = (s) => {
      const m = JSON.parse(s);
      p.got.push(m);
      if (!alive) return;
      const ok = m.type === 'alarms' ? 'alarms-ok' : m.type === 'widget' ? 'widget-ok' : null;
      if (ok) setTimeout(() => p.onmessage && p.onmessage({ data: JSON.stringify({ type: ok }) }), 5);
    };
    return p;
  };
  const dead = mkPort(false);
  const bridge = { port: dead, cbs: [], getPort: () => bridge.port, onPort: (cb) => bridge.cbs.push(cb) };
  const give = (p) => { bridge.port = p; bridge.cbs.slice().forEach((cb) => cb(p)); };
  const transport = createPageTransport({ bridge, fetchImpl: async () => { throw new Error('送る係は無い'); }, appTimeoutMs: 400, ackTimeoutMs: 100, deadRecheckMs: 10000 });
  const items = [{ key: 'k1', at: Date.now() + 120000, title: '試しのリマインダー', text: '14:23' }];
  transport.postAlarms(items);
  assert.equal(dead.got.filter((m) => m.type === 'alarms').length, 1, '最初は今の port へ渡す');
  assert.equal(transport.state(), 'twa', '返事を待つ間はまだ生きている扱い');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(transport.state(), 'none', '受け取りの返事が来ないので死んだ port と見切る（送る物が無くても）');
  assert.equal(transport.postAlarms(items), false, '死んだ port へは渡さない');
  assert.equal(transport.postWidget([]), false, 'ウィジェットも死んだ port へは渡さない');
  assert.equal(dead.got.length, 1, '死んだ port へ渡したのは最初の1回だけ');
  // アプリの橋が開き直した（新しい port）→ 頁の呼び手が何もしなくても、返事の来ていない一覧を渡し直す
  const live = mkPort(true);
  give(live);
  const sent = live.got.filter((m) => m.type === 'alarms');
  assert.equal(sent.length, 1, '新しい port へ一覧を渡し直す');
  assert.deepEqual(sent[0].items, items);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(transport.state(), 'twa', '受け取りの返事が来たので生きている');
  // 受け取り済みなら、次に橋がつなぎ直っても同じ一覧を二重には渡さない
  const live2 = mkPort(true);
  give(live2);
  assert.equal(live2.got.filter((m) => m.type === 'alarms').length, 0, '受け取り済みの一覧は渡し直さない');
  transport.postWidget([]);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(transport.state(), 'twa', 'ウィジェットの受け取りの返事が来れば死んだ扱いにしない');
});

await t('62 続き: 死んだと見切った port が後で返事をした（生き返った）時も、返事の来ていないリマインダーの一覧を渡し直す', async () => {
  let alive = false;
  const port = { onmessage: null, got: [] };
  port.postMessage = (s) => {
    const m = JSON.parse(s);
    port.got.push(m);
    if (alive && m.type === 'alarms') setTimeout(() => port.onmessage && port.onmessage({ data: JSON.stringify({ type: 'alarms-ok' }) }), 5);
  };
  const bridge = { port, cbs: [], getPort: () => bridge.port, onPort: (cb) => bridge.cbs.push(cb) };
  const transport = createPageTransport({ bridge, fetchImpl: async () => { throw new Error('送る係は無い'); }, appTimeoutMs: 400, ackTimeoutMs: 50, deadRecheckMs: 10000 });
  transport.postAlarms([{ key: 'k1', at: Date.now() + 60000, title: 'A', text: 't' }]);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(transport.state(), 'none');
  transport.postAlarms([{ key: 'k2', at: Date.now() + 60000, title: 'B', text: 't' }]); // 死んでいる間に一覧が変わった（覚えるだけ）
  alive = true;
  port.onmessage({ data: JSON.stringify({ type: 'ready' }) }); // アプリから何か届いた＝生きている
  const last = port.got.filter((m) => m.type === 'alarms').pop();
  assert.equal(last.items[0].key, 'k2', '生き返った時に最新の一覧を渡し直す');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(transport.state(), 'twa');
});

// ---------- 1.0.4: 写しの橋（mirrorImport） ----------
const mirrorFile = (evs, members = []) => JSON.stringify({ app: 'tsunagu-cal', version: 1, members, events: evs });
const pi5ev = (i, extra = {}) => ({ id: 'pi5-' + i, title: '前の予定 ' + i, allDay: true, start: dayStr(300 + i), end: dayStr(300 + i), members: [], memo: '', reminders: [], ...extra });
const fromTo = (n, since, from, to) => n.log.slice(since).filter((l) => l.from === from && l.to === to).map((l) => l.kind);

await t('63 mirrorImport: 見るだけ（dryRun）は数えるだけ。本番は足す・直す・消すを写し1本で静かに送り、変わり無しは何も送らない。prefix の無い予定・自分だけの予定は触らない', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const evs = Array.from({ length: 30 }, (_, i) => pi5ev(i));
  evs.push(pi5ev(30, { allDay: false, start: `${dayStr(330)}T09:00`, end: `${dayStr(330)}T10:00`, repeat: { freq: 'weekly', interval: 1, until: null } }));
  evs.push({ ...pi5ev(30, { allDay: false, start: `${dayStr(337)}T09:00`, end: `${dayStr(337)}T10:00` }), id: 'pi5-30~' + dayStr(337), of: 'pi5-30', occ: dayStr(337), cancel: true });
  evs.push({ ...pi5ev(99), private: true }); // 写しの中の自分だけの予定は写さない
  evs.push({ ...pi5ev(98), id: 'other-1' }); // prefix の無い物は写さない
  const members = [{ id: 'pi5m-1', name: '前のパパ', color: '#123456' }];
  // 家族が手で入れた二重（題と始まりが同じ・prefix 無し）・家族の普通の予定・A の自分だけの予定
  const dup = await b.page.saveEvent({ title: '前の予定 3', allDay: true, start: dayStr(303), end: dayStr(303), members: [], reminders: [] });
  const fam = await c.page.saveEvent(ev('家族の予定', 2));
  const priv = await a.page.saveEvent({ ...ev('自分だけ', 3), private: true });
  await settle(n);
  T.ms += 11 * 60000;
  // 見るだけ
  const dry = await a.page.mirrorImport(mirrorFile(evs, members), { prefix: 'pi5-', dryRun: true });
  assert.equal(dry.state, null);
  assert.equal(dry.fileEvents, 32); assert.equal(dry.added, 32); assert.equal(dry.updated, 0); assert.equal(dry.deleted, 0);
  assert.equal(dry.skipped, 2, '自分だけ・prefix 無し'); assert.equal(dry.membersAdded, 1); assert.equal(dry.sent, false);
  assert.deepEqual(dry.dupes, [{ id: dup.id, title: '前の予定 3', start: dayStr(303), mirrorId: 'pi5-3' }]);
  assert.equal((await a.storage.getAll('events')).filter((r) => r.id.startsWith('pi5-')).length, 0, '見るだけは何も書かない');
  assert.equal(await a.storage.get('meta', 'mirror'), undefined, '見るだけは橋の端末と覚えない');
  // 本番
  let since = n.log.length;
  b.results = [];
  const r1 = await a.page.mirrorImport(mirrorFile(evs, members), { prefix: 'pi5-' });
  await settle(n);
  assert.equal(r1.added, 32); assert.equal(r1.sent, true);
  const toB = fromTo(n, since, 'A', 'B');
  assert.ok(!toB.includes('ev') && !toB.includes('mem'), `1件ずつは送らない（${toB.join(',')}）`);
  assert.equal(b.results.filter((r) => r.kind === 'snap').length, 1, 'B が当てた写しは1本');
  for (const r of b.results) { assert.ok(!r.notice, '予定の通知の中身は付かない'); assert.equal(r.notification.silent, true, `鳴らない（${r.kind}）`); }
  assert.equal((await b.page.events(dayStr(300), dayStr(329))).filter((e) => e.id.startsWith('pi5-')).length, 30);
  assert.ok(!(await b.page.events(dayStr(337), dayStr(337))).some((e) => e.id === 'pi5-30'), 'この日だけ消した回も届く');
  assert.ok((await b.page.members()).some((m) => m.id === 'pi5m-1'), '家族も届く');
  assert.ok(!(await b.storage.get('events', 'other-1')), 'prefix の無い物は写さない');
  // A には自分だけの予定がある＝それを除いて比べる
  const pubSnap = async (d) => JSON.stringify((await d.page.events('2026-01-01', '2028-12-31')).filter((e) => !e.private).map(({ conflict, updatedAt, ...r }) => r));
  const same3 = async () => { await sameState([b, c]); assert.equal(await pubSnap(a), await pubSnap(b), 'A と B が同じ中身（自分だけを除く）'); };
  await same3();
  // 変わり無し: 何も書かず・送らない
  T.ms += 11 * 60000;
  since = n.log.length;
  const ob = (await a.storage.getAll('outbox')).length;
  const r2 = await a.page.mirrorImport(mirrorFile(evs, members), { prefix: 'pi5-' });
  await settle(n);
  assert.deepEqual([r2.firstRun, r2.added, r2.updated, r2.deleted, r2.kept, r2.sent], [false, 0, 0, 0, 32, false]);
  assert.equal(n.log.length, since, '変わり無しは何も送らない');
  assert.equal((await a.storage.getAll('outbox')).length, ob, '控えも増えない');
  // 家族がむす日で pi5 の予定を直す・消す・この日だけ直す・家族の名前を直す（元は変わらない）
  await b.page.saveEvent({ ...(await b.page.events(dayStr(305), dayStr(305))).find((e) => e.id === 'pi5-5'), title: 'むす日で直した' });
  await b.page.deleteEvent('pi5-6');
  await b.page.saveEvent({ ...(await b.page.events(dayStr(344), dayStr(344))).find((e) => e.id === 'pi5-30'), title: 'この日だけ' }, { occurrence: dayStr(344) });
  await b.page.saveMember({ id: 'pi5m-1', name: 'パパ（直した）' });
  await settle(n);
  T.ms += 11 * 60000;
  // 前の予定表で 1 件直し・1 件消した → 元が変わった物だけ写す（むす日で直した・消した・この日だけは、元が同じなので残す）
  const evs2 = evs.filter((e) => e.id !== 'pi5-7').map((e) => (e.id === 'pi5-8' ? { ...e, memo: '前の予定表で直した' } : e));
  b.results = [];
  const r3 = await a.page.mirrorImport(mirrorFile(evs2, members), { prefix: 'pi5-' });
  await settle(n);
  assert.deepEqual([r3.updated, r3.added, r3.kept, r3.deleted, r3.deleteCandidates, r3.deleteLimit, r3.deleteBlocked, r3.membersAdded],
    [1, 0, 30, 1, 1, 3, false, 0], JSON.stringify(r3));
  for (const r of b.results) { assert.ok(!r.notice); assert.equal(r.notification.silent, true); }
  for (const d of [a, b, c]) {
    const list = await d.page.events(dayStr(300), dayStr(345));
    assert.equal(list.find((e) => e.id === 'pi5-5').title, 'むす日で直した', `${d.name}: 元が変わらなければむす日で直した物は残る`);
    assert.ok(!list.some((e) => e.id === 'pi5-6'), `${d.name}: 元が変わらなければむす日で消した物は消えたまま`);
    assert.ok(!list.some((e) => e.id === 'pi5-7'), `${d.name}: 前の予定表で消した物は消える`);
    assert.equal(list.find((e) => e.id === 'pi5-8').memo, '前の予定表で直した');
    assert.ok(list.some((e) => e.overridden && e.title === 'この日だけ'), `${d.name}: むす日のこの日だけは残る`);
    assert.ok(list.some((e) => e.id === dup.id), `${d.name}: prefix の無い二重は残す`);
    assert.ok((await d.page.events(dayStr(2), dayStr(2))).some((e) => e.id === fam.id), `${d.name}: 家族の普通の予定は残す`);
    assert.equal((await d.page.members()).find((m) => m.id === 'pi5m-1').name, 'パパ（直した）', '家族の名前の変更は戻さない');
  }
  assert.ok(!Object.hasOwn((await a.storage.get('meta', 'mirrorMarks')).marks, 'pi5-7'), '元で消えた物は印から外す');
  assert.ok((await a.page.events(dayStr(3), dayStr(3))).some((e) => e.id === priv.id), '自分だけの予定は残す');
  await same3();
  // 元が変わったら上書き（むす日で直した物）・生き返る（むす日で消した物）
  T.ms += 11 * 60000;
  const evs3 = evs2.map((e) => (e.id === 'pi5-5' ? { ...e, title: '前の予定表で直した 5' } : e.id === 'pi5-6' ? { ...e, memo: '前の予定表で直した 6' } : e));
  const r4 = await a.page.mirrorImport(mirrorFile(evs3, members), { prefix: 'pi5-' });
  await settle(n);
  assert.deepEqual([r4.updated, r4.added, r4.deleted, r4.sent], [1, 1, 0, true], JSON.stringify(r4));
  for (const d of [a, b, c]) {
    const list = await d.page.events(dayStr(300), dayStr(345));
    assert.equal(list.find((e) => e.id === 'pi5-5').title, '前の予定表で直した 5', `${d.name}: 元が変わったら上書き`);
    assert.equal(list.find((e) => e.id === 'pi5-6').memo, '前の予定表で直した 6', `${d.name}: 元が変わったら生き返る`);
    assert.ok(list.some((e) => e.overridden && e.title === 'この日だけ'), `${d.name}: 元が変わらない回のこの日だけは残る`);
  }
  await same3();
});

await t('63 続き3: 初回（印が無い）は、今の中身と同じ物は印だけ付けて送らず、違う物・無い物は書き、prefix の付く今の予定で元に無い物は消す（上限つき）', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const evs = Array.from({ length: 30 }, (_, i) => pi5ev(i));
  await a.page.importFile(mirrorFile(evs)); // 前に読み込んだ物（印は無い）
  await settle(n);
  T.ms += 11 * 60000;
  const src = evs.filter((e) => e.id !== 'pi5-9').map((e) => (e.id === 'pi5-2' ? { ...e, title: '直した 2' } : e)).concat([pi5ev(40)]);
  const dry = await a.page.mirrorImport(mirrorFile(src), { prefix: 'pi5-', dryRun: true });
  assert.deepEqual([dry.firstRun, dry.unchanged, dry.updated, dry.added, dry.deleted], [true, 28, 1, 1, 1], JSON.stringify(dry));
  assert.equal(await a.storage.get('meta', 'mirrorMarks'), undefined, '見るだけは印を覚えない');
  const since = n.log.length;
  b.results = [];
  const r1 = await a.page.mirrorImport(mirrorFile(src), { prefix: 'pi5-' });
  await settle(n);
  assert.deepEqual([r1.firstRun, r1.unchanged, r1.updated, r1.added, r1.deleted, r1.deleteLimit, r1.sent], [true, 28, 1, 1, 1, 3, true], JSON.stringify(r1));
  assert.equal(b.results.filter((r) => r.kind === 'snap').length, 1, '写しは1本');
  assert.ok(!fromTo(n, since, 'A', 'B').includes('ev'), '1件ずつは送らない');
  const list = await b.page.events(dayStr(300), dayStr(340));
  assert.equal(list.find((e) => e.id === 'pi5-2').title, '直した 2');
  assert.ok(list.some((e) => e.id === 'pi5-40') && !list.some((e) => e.id === 'pi5-9'));
  assert.equal(Object.keys((await a.storage.get('meta', 'mirrorMarks')).marks).length, 30, '同じ物にも印が付く');
  // 印が付いた後は、むす日で直した物が（元が変わらなければ）残る
  await b.page.saveEvent({ ...list.find((e) => e.id === 'pi5-1'), title: 'むす日で直した 1' });
  await settle(n);
  T.ms += 11 * 60000;
  const r2 = await a.page.mirrorImport(mirrorFile(src), { prefix: 'pi5-' });
  await settle(n);
  assert.deepEqual([r2.kept, r2.updated, r2.sent], [30, 0, false]);
  assert.equal((await b.page.events(dayStr(301), dayStr(301)))[0].title, 'むす日で直した 1');
});

await t('63 続き: 消す上限（10件まで かつ 1割まで）を超えたら消すのだけ止め、足す・直すは行う。allowDelete で通す。prefix・家族の状態を確かめる', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const evs = Array.from({ length: 200 }, (_, i) => pi5ev(i));
  await a.page.mirrorImport(mirrorFile(evs), { prefix: 'pi5-' });
  await settle(n);
  T.ms += 11 * 60000;
  // 12 件減った（10件を超える）＋1件直した: 消すのは止め、直すは行う
  const few = evs.slice(12).map((e) => (e.id === 'pi5-50' ? { ...e, title: '直した' } : e));
  const r1 = await a.page.mirrorImport(mirrorFile(few), { prefix: 'pi5-' });
  await settle(n);
  assert.deepEqual([r1.deleteCandidates, r1.deleteLimit, r1.deleteBlocked, r1.deleted, r1.updated], [12, 10, true, 0, 1]);
  assert.equal((await b.page.events(dayStr(300), dayStr(311))).length, 12, '消すのは止まった');
  assert.equal((await b.page.events(dayStr(350), dayStr(350)))[0].title, '直した', '直すは届いた');
  // 1割: 20 件しか無い時は 2 件まで
  const { A: a2 } = await threeFamily();
  await a2.page.mirrorImport(mirrorFile(evs.slice(0, 20)), { prefix: 'pi5-' });
  const r2 = await a2.page.mirrorImport(mirrorFile(evs.slice(0, 17)), { prefix: 'pi5-' });
  assert.deepEqual([r2.deleteLimit, r2.deleteBlocked, r2.deleted], [2, true, 0]);
  // 写しが空でも同じく止まる（前の予定表が一時的に読めないだけで消さない）
  const r3 = await a.page.mirrorImport(mirrorFile([]), { prefix: 'pi5-' });
  assert.deepEqual([r3.deleteBlocked, r3.deleted], [true, 0]);
  // 見るだけでも止まる数を出す
  const dry = await a.page.mirrorImport(mirrorFile(few), { prefix: 'pi5-', dryRun: true, allowDelete: true });
  assert.equal(dry.deleted, 12);
  assert.equal((await a.page.events(dayStr(300), dayStr(311))).length, 12, '見るだけは消さない');
  // 手で許す
  T.ms += 11 * 60000;
  const r4 = await a.page.mirrorImport(mirrorFile(few), { prefix: 'pi5-', allowDelete: true });
  await settle(n);
  assert.deepEqual([r4.deleteBlocked, r4.deleted], [false, 12]);
  assert.equal((await b.page.events(dayStr(300), dayStr(311))).length, 0);
  // prefix の形
  for (const p of ['PI5-', 'pi5', '', '../', 'pi5-x-', 'pi_5-']) await assert.rejects(a.page.mirrorImport(mirrorFile(few), { prefix: p }), /prefix/, p);
  await assert.rejects(a.page.mirrorImport(mirrorFile(few), {}), /prefix/);
  await assert.rejects(a.page.mirrorImport('{"x":1}', { prefix: 'pi5-' }), /書き出しファイル/);
  // 家族の状態: 組が無い端末は本番は Error・見るだけは state に訳を出して動く
  const lone = new Device(new Net(), 'ひとり');
  await assert.rejects(lone.page.mirrorImport(mirrorFile(evs), { prefix: 'pi5-' }), /写せません: グループがありません/);
  const ld = await lone.page.mirrorImport(mirrorFile(evs), { prefix: 'pi5-', dryRun: true });
  assert.equal(ld.state, 'グループがありません'); assert.equal(ld.added, 200);
  assert.equal((await lone.storage.getAll('events')).length, 0);
  for (const [k, v, msg] of [['familyClosed', { at: T.ms, by: [] }, /グループが作り直されました/], ['removedSelf', true, /外されています/],
    ['join', { state: 'waiting' }, /加わる途中/], ['famReset', { mode: 'recreating', step: 'reset' }, /作り直し・入り直しの途中/]]) {
    const { A: x } = await threeFamily();
    await x.storage.put('meta', k, v);
    await assert.rejects(x.page.mirrorImport(mirrorFile(evs), { prefix: 'pi5-' }), msg, k);
  }
});

await t('63 続き2: 橋の端末だけ確かめ合い（ping）の間が 12 時間に延びる（ほかの端末は今まで通り 5 分を超えたら送る）', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  await a.page.mirrorImport(mirrorFile([pi5ev(1)]), { prefix: 'pi5-' });
  await settle(n);
  assert.equal((await a.storage.get('meta', 'mirror')).pingEvery, 12 * 3600 * 1000);
  await a.page.sync({ force: true }); await b.page.sync({ force: true }); await settle(n);
  const pings = (from, since) => n.log.slice(since).filter((l) => l.from === from && l.kind === 'ping').length;
  T.ms += 2 * 3600 * 1000;
  let since = n.log.length;
  await a.page.sync(); await b.page.sync(); await settle(n);
  assert.equal(pings('A', since), 0, '橋は 2 時間では送らない');
  assert.equal(pings('B', since), 2, 'ほかの端末は今まで通り');
  T.ms += 11 * 3600 * 1000;
  since = n.log.length;
  await a.page.sync(); await settle(n);
  assert.equal(pings('A', since), 2, '12 時間を超えたら送る');
  await assert.rejects(a.page.mirrorImport(mirrorFile([pi5ev(1)]), { prefix: 'pi5-', pingEveryHours: 0 }), /pingEveryHours/);
  await a.page.mirrorImport(mirrorFile([pi5ev(1)]), { prefix: 'pi5-', pingEveryHours: 24 });
  assert.equal((await a.storage.get('meta', 'mirror')).pingEvery, 24 * 3600 * 1000);
});

// ---------- 2026-12-19: 送る係の有無（Store.helperStatus の中身） ----------
await t('64 送る係の有無: 無い（PC）＝案内を出す・Windows だけダウンロード先・アプリの中は出さない・入れて聞き直すと pc', async () => {
  assert.equal(HELPER_DOWNLOAD_URL, 'https://github.com/koba-ai-apps/musubi-cal/releases/latest/download/musubi-helper-windows-x64.exe');
  assert.deepEqual(helperStatusOf('none', { platform: 'Windows' }), { route: 'none', needed: true, windows: true, downloadUrl: HELPER_DOWNLOAD_URL });
  assert.deepEqual(helperStatusOf('none', { platform: 'Win32' }).downloadUrl, HELPER_DOWNLOAD_URL);
  assert.deepEqual(helperStatusOf('none', { platform: 'macOS' }), { route: 'none', needed: true, windows: false, downloadUrl: '' });
  assert.equal(helperStatusOf('none', { inApp: true, platform: 'Windows' }).needed, false, 'アプリの中で橋がまだ開いていないだけ');
  assert.deepEqual(helperStatusOf('twa'), { route: 'app', needed: false, windows: false, downloadUrl: '' });
  assert.equal(helperStatusOf('unknown').needed, false);
  // 送る係が無い → 入れた後に聞き直すと pc
  let up = false;
  const bridge = { getPort: () => null };
  const tr = createPageTransport({ bridge, fetchImpl: async (url) => { if (!up) throw new Error('つながらない'); assert.match(url, /\/hello$/); return { ok: true }; } });
  assert.equal(tr.state(), 'unknown');
  await tr.probeHelper();
  assert.equal(helperStatusOf(tr.state(), { platform: 'Windows' }).needed, true);
  up = true;
  await tr.probeHelper();
  assert.deepEqual(helperStatusOf(tr.state(), { platform: 'Windows' }), { route: 'pc', needed: false, windows: true, downloadUrl: HELPER_DOWNLOAD_URL });
});

// ---------- 2026-12-19: この端末の名前を付け直す（Store.renameDevice・画面の直し13） ----------
await t('65 renameDevice: 前後の空白を取って付け直し、ほかの端末の devices() にも届く。{type:device} の change。同じ名前は何もしない。空・41字以上・家族に入る前は Error', async () => {
  const n = new Net();
  const a = await createFamily(n, 'パパ', '#2f6db5');
  const fired = [];
  const { X: b } = await joinFamily(n, a, '新しい家族', '#b4472f', { engineOpts: { emit: (type, p) => fired.push([type, p && p.type]) } });
  const { X: c } = await joinFamily(n, a, 'ゆい', '#2d7a35');
  await settle(n);
  const bId = await b.id();
  assert.equal((await a.page.devices()).find((x) => x.id === bId).name, '新しい家族のスマホ', '加わった時の仮の名前');

  fired.length = 0;
  const d = await b.page.renameDevice('  ママのスマホ　');
  await settle(n);
  assert.equal(d.id, bId); assert.equal(d.isThis, true); assert.equal(d.name, 'ママのスマホ', '前後の空白（全角も）を取る');
  assert.ok(fired.some(([ty, k]) => ty === 'change' && k === 'device'), '{type:device} の change');
  for (const x of [a, b, c]) assert.equal((await x.page.devices()).find((y) => y.id === bId).name, 'ママのスマホ', `${x.name}: 新しい名前`);
  // 同じ名前は何もしない（change も来ない）
  fired.length = 0;
  assert.equal((await b.page.renameDevice('ママのスマホ')).name, 'ママのスマホ');
  assert.ok(!fired.some(([ty]) => ty === 'change'), '同じ名前は change が来ない');
  // 40字（絵文字は1字）まで通る・41字・空・空白だけ・字でない物は Error（何も変わらない）
  const forty = '🙂' + 'あ'.repeat(39);
  assert.equal((await b.page.renameDevice(forty)).name, forty);
  await settle(n);
  for (const bad of ['あ'.repeat(41), '', '   ', null, 12]) await assert.rejects(b.page.renameDevice(bad), /1〜40字で付けてください/);
  assert.equal((await a.page.devices()).find((y) => y.id === bId).name, forty, 'Error の後も変わらない');
  // 送り直しても戻らない（本人の署名つきの記録）・全員が同じ中身
  T.ms += 6 * 60000;
  await b.page.onOpen(); await c.page.onOpen(); await settle(n);
  assert.equal((await c.page.devices()).find((y) => y.id === bId).name, forty);
  await sameState([a, b, c]);
  // 家族に入る前は付け直す記録が無い
  const D = new Device(new Net(), 'D', {});
  await D.page.saveMember({ name: 'D', color: '#445566', isMe: true });
  await assert.rejects(D.page.renameDevice('Dのスマホ'), /まだグループに入っていません/);
});

// ---------- 2026-12-21: 全員が同時に宛先を失った時（中継役が居ない） ----------
// 2026-12-18 の実機: 互いの古い宛先へ送って 410 → 他人の記録（新しい宛先）を回す道が無いと永久に送り合えない。
// 3台のうち2台が同時に失う形は試験 60（3台目が中継する）で直っている。ここは「中継できる端末が1台も無い」形:
//  ・2台だけの家族で2台が同時に失う ・3台全員が同時に失う（どちらも、会話の道が1本も残らない＝プロトコルだけでは戻せない）
// 戻す手は、画面の［入り直す］（取り残された見込み maybeStranded が 12 時間後に立つ → 作り直す側が recreateFamily・もう片方が QR で rejoinWithQr）。
/** 2台（A・B）の家族 */
async function twoFamily() {
  const n = new Net();
  const a = await createFamily(n, 'A', '#2f6db5');
  const { X: b } = await joinFamily(n, a, 'B', '#b4472f');
  await settle(n);
  return { net: n, A: a, B: b };
}
const knows = async (x, y) => (await x.storage.get('devices', await y.id())).sub.endpoint === (await y.page._ensureSelf()).sub.endpoint;
/** devs の全員が同時に宛先を作り直し（全員の古い宛先が 410）、頁を開いて送り合ってみる */
async function allLoseSubs(n, devs) {
  T.ms += 60 * 60000;
  for (const d of devs) expireSub(n, d);
  await Promise.all(devs.map((d) => d.page.ensureSubscription()));
  await settle(n);
  for (const d of devs) await d.page.sync({ force: true });
  await settle(n);
  T.ms += 6 * 60000;
  for (const d of devs) await d.page.onOpen();
  await settle(n);
}

await t('66 2台（A・B）が同時に宛先を作り直すと、互いに 410 で戻せない（中継役が居ない）。12 時間後に取り残された見込みが両方に立ち、A が作り直して B が QR で入り直すと、また送り合える（予定は残る）', async () => {
  const { net: n, A: a, B: b } = await twoFamily();
  const before = await a.page.saveEvent(ev('同時に失う前の予定', 7)); await settle(n);
  await allLoseSubs(n, [a, b]);
  assert.equal(await knows(b, a), false, '【再現】B は A の新しい宛先を知らない');
  assert.equal(await knows(a, b), false, '【再現】A は B の新しい宛先を知らない');
  assert.deepEqual((await st(a)).unreachable, [await b.id()], 'A は B を「届かない」と覚えた');
  assert.deepEqual((await st(b)).unreachable, [await a.id()], 'B は A を「届かない」と覚えた');
  await a.page.saveEvent(ev('届かない間の A', 8)); await settle(n);
  assert.equal((await b.page.events(dayStr(8), dayStr(8))).length, 0, '届かない（中継役が居ない）');
  // 画面へ出す印: 12 時間まではまだ出さず、超えたら両方に立つ
  assert.equal((await st(a)).maybeStranded, false, '12 時間たつまでは出さない');
  T.ms += 13 * 3600000;
  assert.equal((await st(a)).maybeStranded, true, 'A に取り残された見込み');
  assert.equal((await st(b)).maybeStranded, true, 'B に取り残された見込み');
  // 戻す手: A が作り直し（B へ close は 410 で届かない）、B が A の QR で入り直す
  await recreate(a, []); await settle(n);
  await rejoin(n, a, b);
  assert.equal((await grp(a)).groupId, (await grp(b)).groupId, '同じ新しい家族');
  assert.equal((await st(a)).maybeStranded, false); assert.equal((await st(b)).maybeStranded, false);
  assert.ok((await b.page.events(before.start.slice(0, 10), before.start.slice(0, 10))).length >= 1, 'B の手元の予定は残る');
  await a.page.saveEvent(ev('戻った後の A', 9)); await settle(n);
  await b.page.saveEvent(ev('戻った後の B', 10)); await settle(n);
  assert.equal((await b.page.events(dayStr(9), dayStr(9))).length, 1, 'A の予定が B に届く');
  assert.equal((await a.page.events(dayStr(10), dayStr(10))).length, 1, 'B の予定が A に届く');
  assert.ok((await a.page.events(before.start.slice(0, 10), before.start.slice(0, 10))).some((e) => e.id === before.id), '前の予定は残る');
  await sameState([a, b]);
});

await t('66 続き: 3台とも同時に宛先を作り直しても中継できる端末が居ない。取り残された見込みが全員に立ち、A が作り直して B・C が QR で入り直すと戻る。1台だけ（C）が宛先を替えない時は C が中継してそろう', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  await allLoseSubs(n, [a, b, c]);
  for (const [x, y] of [[a, b], [a, c], [b, a], [b, c], [c, a], [c, b]]) assert.equal(await knows(x, y), false, `【再現】${x.name} は ${y.name} の新しい宛先を知らない`);
  T.ms += 13 * 3600000;
  for (const d of [a, b, c]) assert.equal((await st(d)).maybeStranded, true, `${d.name} に取り残された見込み`);
  await recreate(a, []); await settle(n);
  await rejoin(n, a, b); await rejoin(n, a, c);
  await a.page.saveEvent(ev('3台が戻った後の A', 8)); await settle(n);
  await c.page.saveEvent(ev('3台が戻った後の C', 9)); await settle(n);
  assert.equal((await c.page.events(dayStr(8), dayStr(8))).length, 1);
  assert.equal((await b.page.events(dayStr(9), dayStr(9))).length, 1);
  await sameState([a, b, c]);
  // 比べる: 同じ形で C だけ替えない（C の頁は閉じていて、宛先は今のまま受けられる）なら、中継で戻る（試験 60）
  const { net: n2, A: a2, B: b2, C: c2 } = await threeFamily();
  c2.pageOpen = false;
  T.ms += 60 * 60000;
  expireSub(n2, a2); expireSub(n2, b2);
  await Promise.all([a2.page.ensureSubscription(), b2.page.ensureSubscription()]); await settle(n2);
  await a2.page.sync({ force: true }); await b2.page.sync({ force: true }); await settle(n2);
  c2.pageOpen = true; T.ms += 6 * 60000; await c2.page.onOpen(); await settle(n2);
  assert.ok(await knows(b2, a2) && await knows(a2, b2), '3台目が居れば互いの新しい宛先がそろう');
});

// ---------- 2026-12-21: 繰り返しの予定を「すべての日」で直した時の、この日だけ直した回・消した回の持ち越し ----------
// 画面（panels.js）は、開いた回の中身（start・end はその回のもの）に repeat を付けて saveEvent し、opt に { scope: 'all', occurrence: 開いた回の日 } を渡す。
// 決め（前の予定表 cal_store.py の 2026-11-08 と同じ考え）: 日付を変えない直しは何も動かさない／並びの形が同じで開始日が動くなら全部の回が付いて動く／
// 並びの形が変わるなら、当たる回の記録だけそのまま・当たらない「この日だけ直した回」は独立した1回の予定で残し・当たらない消した回は捨てる。
const WK = '2027-03-01'; // 月曜
const wkDay = (k) => C0.addDaysIso(WK, k);
/** 画面と同じ形の「すべての日」の保存: item（events() の1件）の中身に patch を重ねて、繰り返しも渡す。legacy＝opt 無し（前の版の画面） */
async function uiAll(d, item, patch = {}, { legacy = false } = {}) {
  const payload = { id: item.id, title: item.title, allDay: item.allDay, start: item.start, end: item.end, members: item.members, color: item.color, memo: item.memo, reminders: item.reminders, repeat: item.repeat, private: item.private, ...patch };
  return d.page.saveEvent(payload, legacy ? undefined : { scope: 'all', occurrence: item.occurrence });
}
const occItem = async (d, id, occ) => (await d.page.events(C0.addDaysIso(occ, -1), C0.addDaysIso(occ, 3))).find((e) => e.id === id && e.occurrence === occ);
/** id の回の並び（occurrence・直した回は *）と、独立した1回の予定（別の id・題）。from〜to */
const shape = async (d, id, from = '2027-02-01', to = '2027-06-30') => (await d.page.events(from, to)).filter((e) => e.id === id).map((e) => e.occurrence + (e.overridden ? '*' : ''));
const loose = async (d, id, from = '2027-02-01', to = '2027-06-30') => (await d.page.events(from, to)).filter((e) => e.id !== id).map((e) => `${e.date} ${e.title}`);
/** 毎週月曜 10:00（3/1 から）・3/8 と 3/15 を直した（3/15 は題だけ・3/8 も題だけ）・3/22 を消した・4/12 を翌日 11:00 へ動かした */
async function weeklySeries(extra = {}) {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const base = await a.page.saveEvent({ title: '毎週', allDay: false, start: WK + 'T10:00', end: WK + 'T11:00', members: [], reminders: [], repeat: { freq: 'weekly', interval: 1, until: null }, ...extra });
  await settle(n);
  const at = (k, h) => ({ start: wkDay(k) + 'T' + h + ':00', end: wkDay(k) + 'T' + (Number(h) + 1) + ':00' });
  await a.page.saveEvent({ id: base.id, title: '3/8 だけ', ...at(7, '10') }, { occurrence: wkDay(7) });
  await a.page.saveEvent({ id: base.id, title: '3/15 だけ', ...at(14, '10') }, { occurrence: wkDay(14) });
  await a.page.deleteEvent(base.id, { occurrence: wkDay(21) });
  await a.page.saveEvent({ id: base.id, title: '4/12 は翌日', ...at(43, '11') }, { occurrence: wkDay(42) });
  await settle(n);
  return { n, a, b, c, id: base.id };
}
const WEEKLY_BEFORE = ['2027-03-01', '2027-03-08*', '2027-03-15*', '2027-03-29', '2027-04-05', '2027-04-12*', '2027-04-19'];

await t('67 すべての日: 題だけ直す（日付を変えない）なら、元の予定の開始日も直した回・消した回も動かず、過去の回も消えない（開いたのが後ろの回でも）', async () => {
  const { n, a, b, c, id } = await weeklySeries();
  assert.deepEqual((await shape(a, id)).slice(0, 7), WEEKLY_BEFORE);
  const recs = async () => JSON.stringify((await a.storage.getAll('events')).map((r) => [r.id, r.hlc]).sort());
  const before = await recs();
  const item = await occItem(a, id, wkDay(35)); // 4/5 を開いて「すべての日」で題だけ
  await uiAll(a, item, { title: '毎週（題を直した）' }); await settle(n);
  assert.equal((await a.storage.get('events', id)).start, WK + 'T10:00', '開始日は動かない');
  assert.deepEqual((await shape(b, id)).slice(0, 7), WEEKLY_BEFORE, '過去の回も直した回も消えた回もそのまま');
  const after = JSON.parse(await recs()).filter(([i]) => i !== id), was = JSON.parse(before).filter(([i]) => i !== id);
  assert.deepEqual(after, was, '直した回・消した回の記録は書き換えない');
  assert.equal((await occItem(c, id, wkDay(0))).title, '毎週（題を直した）');
  // 直した回（4/12 の回＝4/13 へ動かしてある）を開いて題だけ直しても、元の回の日がずれない
  const ov = await occItem(a, id, wkDay(42));
  assert.equal(ov.date, wkDay(43), '直した回は翌日に出る');
  await uiAll(a, ov, { title: '毎週（直した回から）' }); await settle(n);
  assert.equal((await a.storage.get('events', id)).start, WK + 'T11:00', '時刻は画面の値のまま（直した回の時刻）');
  assert.deepEqual((await shape(b, id)).slice(0, 7), WEEKLY_BEFORE, '直した回から開いても日付は動かない');
  await sameState([a, b, c]);
});

await t('67 続き: opt の無い保存（前の版の画面）は今まで通り start を開始日にする。記録の無い繰り返しは、何も持ち越さずに今まで通り', async () => {
  const { n, a, b, c, id } = await weeklySeries();
  const item = await occItem(a, id, wkDay(35));
  await uiAll(a, item, {}, { legacy: true }); await settle(n);
  assert.equal((await a.storage.get('events', id)).start, wkDay(35) + 'T10:00', 'start がそのまま開始日');
  await sameState([a, b, c]);
  const e = await a.page.saveEvent({ title: '記録なし', allDay: true, start: WK, end: WK, repeat: { freq: 'weekly', interval: 1, until: null }, reminders: [] });
  const before = (await a.storage.getAll('events')).length;
  await uiAll(a, await occItem(a, e.id, wkDay(14)), { start: wkDay(15), end: wkDay(15) }); await settle(n);
  assert.equal((await a.storage.getAll('events')).length, before, '直した回が無ければ記録は増えない');
  assert.equal((await a.storage.get('events', e.id)).start, wkDay(1), '14日目を15日目へ → 開始日も1日動く');
});

await t('67 続き2: 開いた回を後ろへ1日動かす → 全部の回（過去も）・直した回・消した回が1日動く。前へ5日動かしても同じ。2台目・3台目も同じ結果', async () => {
  const { n, a, b, c, id } = await weeklySeries();
  const item = await occItem(a, id, wkDay(35)); // 4/5
  await uiAll(a, item, { start: wkDay(36) + 'T10:00', end: wkDay(36) + 'T11:00' }); await settle(n);
  assert.equal((await a.storage.get('events', id)).start, wkDay(1) + 'T10:00');
  for (const d of [a, b, c]) {
    assert.deepEqual((await shape(d, id)).slice(0, 7), ['2027-03-02', '2027-03-09*', '2027-03-16*', '2027-03-30', '2027-04-06', '2027-04-13*', '2027-04-20'], `${d.name}: 1 日ずれる`);
    const moved = await occItem(d, id, wkDay(43));
    assert.equal(moved.title, '4/12 は翌日'); assert.equal(moved.date, wkDay(44), '直した中身も1日動く');
    assert.equal(moved.start, wkDay(44) + 'T11:00');
    assert.ok(!(await shape(d, id)).includes('2027-03-23'), '消した回は動いた先でも消えたまま（3/23 は出ない）');
    assert.deepEqual(await loose(d, id), [], '独立した予定は増えない');
  }
  assert.equal((await b.storage.get('events', id + '~' + wkDay(21))).deleted, true, '古い日付の消した回の記録は片付く');
  await sameState([a, b, c]);
  // 前へ 5 日（3/15 の回を 3/10 へ）
  const x = await weeklySeries();
  await uiAll(x.a, await occItem(x.a, x.id, wkDay(14)), { start: wkDay(9) + 'T10:00', end: wkDay(9) + 'T11:00' }); await settle(x.n);
  for (const d of [x.a, x.b, x.c]) {
    assert.deepEqual((await shape(d, x.id, '2027-02-01', '2027-04-30')).slice(0, 7), ['2027-02-24', '2027-03-03*', '2027-03-10*', '2027-03-24', '2027-03-31', '2027-04-07*', '2027-04-14'], `${d.name}: 前へ 5 日`);
  }
});

await t('67 続き3: 間隔を 1→2 週ごとにする → 新しい並びに当たる直した回はそのまま・当たらない直した回は独立した1回の予定で残り・当たらない消した回は捨てる', async () => {
  const { n, a, b, c, id } = await weeklySeries();
  await uiAll(a, await occItem(a, id, wkDay(14)), { repeat: { freq: 'weekly', interval: 2, until: null } }); await settle(n);
  assert.equal((await a.storage.get('events', id)).start, WK + 'T10:00', '3/15 は 3/1 の2週後＝開始日はそのまま（過去の回は消えない）');
  for (const d of [a, b, c]) {
    assert.deepEqual((await shape(d, id)).slice(0, 5), ['2027-03-01', '2027-03-15*', '2027-03-29', '2027-04-12*', '2027-04-26'], `${d.name}: 2 週ごと・当たる直した回は残る`);
    assert.deepEqual((await loose(d, id, '2027-03-01', '2027-03-10')), ['2027-03-08 3/8 だけ'], `${d.name}: 当たらない 3/8 の直した回は独立した1回の予定になる`);
  }
  assert.equal((await a.storage.get('events', id + '~' + wkDay(21))).deleted, true, '当たらない消した回の記録は捨てる');
  assert.equal((await a.storage.get('events', id + '~' + wkDay(7))).deleted, true, '直した回の古い記録は片付く（独立した予定へ移った）');
  await sameState([a, b, c]);
  // 2週ごとから間隔を戻しても、独立した予定は独立のまま（二重に出ない・消えない）
  await uiAll(a, await occItem(a, id, wkDay(14)), { repeat: { freq: 'weekly', interval: 1, until: null } }); await settle(n);
  assert.ok((await shape(a, id)).includes('2027-03-08'), '毎週に戻ると 3/8 の回がまた出る（直した回ではない）');
  assert.deepEqual(await loose(a, id, '2027-03-01', '2027-03-10'), ['2027-03-08 3/8 だけ'], '独立した予定は残る');
});

await t('67 続き4: 間隔を変えた時の開始日は、開いた回に乗る新しい並びの、元の開始日以降で一番早い回（3/29 を開いて 3 週ごと → 3/8 から。元の 3/1 は 3 週ごとに乗らないので過去の回の一部は変わる）', async () => {
  const { n, a, b, c, id } = await weeklySeries();
  await uiAll(a, await occItem(a, id, wkDay(28)), { repeat: { freq: 'weekly', interval: 3, until: null } }); await settle(n);
  // 3/29（28日目）に乗る 3 週ごとで、3/1 以降の一番早い回 ＝ 28 - 21 = 7 日目（3/8）
  assert.equal((await a.storage.get('events', id)).start.slice(0, 10), wkDay(7), '3/29 から 3 週ずつ戻って 3/8');
  for (const d of [a, b, c]) assert.deepEqual((await shape(d, id)).slice(0, 4), ['2027-03-08*', '2027-03-29', '2027-04-19', '2027-05-10'], `${d.name}: 3 週ごと`);
  await sameState([a, b, c]);
});

await t('67 続き5: 毎週→毎月（日付）に替える → 開いた回の日が毎月の日になり、当たらない直した回は独立した予定・消した回は捨てる。繰り返しを無くすと直した回は全部独立した予定になる', async () => {
  const { n, a, b, c, id } = await weeklySeries();
  await uiAll(a, await occItem(a, id, wkDay(14)), { repeat: { freq: 'monthly', interval: 1, until: null } }); await settle(n);
  assert.equal((await a.storage.get('events', id)).start, wkDay(14) + 'T10:00', '3/15 から毎月 15 日');
  for (const d of [a, b, c]) {
    assert.deepEqual((await shape(d, id)).slice(0, 4), ['2027-03-15*', '2027-04-15', '2027-05-15', '2027-06-15'], `${d.name}: 毎月 15 日`);
    assert.deepEqual(await loose(d, id, '2027-03-01', '2027-04-30'), ['2027-03-08 3/8 だけ', '2027-04-13 4/12 は翌日'], `${d.name}: 当たらない直した回は独立した予定`);
  }
  await sameState([a, b, c]);
  // 繰り返しを無くす（1回の予定にする）: 直した回は全部独立した予定・消した回は捨てる
  const x = await weeklySeries();
  await uiAll(x.a, await occItem(x.a, x.id, wkDay(35)), { repeat: null }); await settle(x.n);
  for (const d of [x.a, x.b, x.c]) {
    assert.deepEqual((await d.page.events('2027-02-01', '2027-06-30')).map((e) => `${e.date} ${e.title}`), ['2027-03-08 3/8 だけ', '2027-03-15 3/15 だけ', '2027-04-05 毎週', '2027-04-13 4/12 は翌日'], `${d.name}: 1回の予定と独立した予定`);
  }
  await sameState([x.a, x.b, x.c]);
});

await t('67 続き6: 毎月（日付）: 開いた回の日を変えなければ動かない（1/31 始まりの 2 月の回を開いても）。日を変えると月と日で動く。動かした先の始まりの月にその日が無いと止める。第5曜日の無い月へ動かす時も止める', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const m = await a.page.saveEvent({ title: '月末', allDay: true, start: '2027-01-31', end: '2027-01-31', repeat: { freq: 'monthly', interval: 1, until: null }, reminders: [] });
  await a.page.saveEvent({ id: m.id, title: '3/31 だけ' }, { occurrence: '2027-03-31' });
  await a.page.deleteEvent(m.id, { occurrence: '2027-04-30' });
  await settle(n);
  const feb = await occItem(a, m.id, '2027-02-28');
  await uiAll(a, feb, { title: '月末（直した）' }); await settle(n);
  assert.equal((await a.storage.get('events', m.id)).start, '2027-01-31', '2 月の 28 日を開いて題だけ → 開始日は 1/31 のまま（毎月 28 日にならない）');
  assert.deepEqual((await shape(b, m.id, '2027-01-01', '2027-05-31')), ['2027-01-31', '2027-02-28', '2027-03-31*', '2027-05-31']);
  // 3/31 の回を 3/30 へ → 毎月 30 日（1/30・2/28・3/30*）。直した回・消した回も付いて動く
  await uiAll(a, await occItem(a, m.id, '2027-03-31'), { start: '2027-03-30', end: '2027-03-30' }); await settle(n);
  assert.equal((await a.storage.get('events', m.id)).start, '2027-01-30');
  assert.deepEqual((await shape(c, m.id, '2027-01-01', '2027-05-31')), ['2027-01-30', '2027-02-28', '2027-03-30*', '2027-05-30'], '4/30 の消した回は同じ回（4/30）のまま');
  // 2/28 を開いて 3/1 へ動かす → 開始日は 1/31 + 1 か月… 2 月に 31 日は無い → 止める（何も変わらない）
  const before = JSON.stringify(await a.storage.getAll('events'));
  await assert.rejects(uiAll(a, await occItem(a, m.id, '2027-02-28'), { start: '2027-03-31', end: '2027-03-31' }), /動かせません/);
  assert.equal(JSON.stringify(await a.storage.getAll('events')), before, '止めた時は何も書かない');
  await sameState([a, b, c]);
  // 第5火曜（毎月）: 1 か月後ろへ動かすと、前の回（3/30）の動かした先の月（4 月）に第5火曜が無い → 止める（過去の回が消えるので）
  const q = await a.page.saveEvent({ title: '第5火', allDay: true, start: '2027-03-30', end: '2027-03-30', repeat: { freq: 'monthly', interval: 1, until: null, nth: 5, weekday: 2 }, reminders: [] });
  await settle(n);
  assert.deepEqual((await shape(a, q.id, '2027-03-01', '2027-09-30')), ['2027-03-30', '2027-06-29', '2027-08-31']);
  await assert.rejects(uiAll(a, await occItem(a, q.id, '2027-08-31'), { start: '2027-09-07', end: '2027-09-07' }), /動かせません/);
  assert.equal((await a.storage.get('events', q.id)).start, '2027-03-30', '止めた時は何も変わらない');
  await uiAll(a, await occItem(a, q.id, '2027-08-31'), { start: '2027-09-07', end: '2027-09-07', repeat: { freq: 'monthly', interval: 1, until: null, nth: 1, weekday: 2 } }); await settle(n);
  assert.equal((await a.storage.get('events', q.id)).start, '2027-04-06', '並びの形が変わる（第5→第1火曜）なら、元の始まり（3/30）以降で新しい並びに乗る一番早い回（4/6）から並べ直す');
});

await t('67 続き7: 前の版が残した除外（exclude）の日も、回に付いて動く（当たらなくなれば捨てる）。自分だけの予定の直した回は、独立した予定になっても自分だけのまま', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const e = await a.page.saveEvent({ title: '毎日', allDay: true, start: WK, end: WK, repeat: { freq: 'daily', interval: 1, until: null }, reminders: [] });
  await a.storage.update('events', e.id, (r) => ({ ...r, exclude: [wkDay(3), wkDay(10)] })); // 前の版の「この日だけ消す」
  await uiAll(a, await occItem(a, e.id, wkDay(5)), { start: wkDay(6), end: wkDay(6) }); await settle(n);
  assert.deepEqual((await a.storage.get('events', e.id)).exclude, [wkDay(4), wkDay(11)], '除外の日も 1 日動く');
  assert.ok(!(await shape(a, e.id, wkDay(0), wkDay(12))).includes(wkDay(4)));
  await uiAll(a, await occItem(a, e.id, wkDay(5)), { repeat: { freq: 'weekly', interval: 1, until: null } }); await settle(n);
  assert.deepEqual((await a.storage.get('events', e.id)).exclude, [wkDay(4), wkDay(11)].filter((d) => C0.isOccurrence({ start: wkDay(1), repeat: { freq: 'weekly', interval: 1, until: null } }, d)), '毎週にすると当たる除外だけ残る');
  const p = await a.page.saveEvent({ title: '秘密', allDay: true, start: WK, end: WK, repeat: { freq: 'weekly', interval: 1, until: null }, reminders: [], private: true });
  await a.page.saveEvent({ id: p.id, title: '秘密の直し' }, { occurrence: wkDay(7) });
  await uiAll(a, await occItem(a, p.id, wkDay(14)), { repeat: { freq: 'monthly', interval: 1, until: null } }); await settle(n);
  const mine = (await a.page.events(wkDay(5), wkDay(9))).find((x) => x.title === '秘密の直し');
  assert.ok(mine && mine.private === true && !mine.overridden, '独立した予定も自分だけ');
  assert.ok(!JSON.stringify(await b.storage.getAll('events')).includes('秘密の直し'), 'B の保存に中身は無い');
});

// ---------- 2026-12-21 査読（Antigravity）の指摘 7 件の確かめ ----------
const ovRec = async (d, id, occ) => d.storage.get('events', id + '~' + occ);
const leaks = async (d, text) => JSON.stringify(await d.storage.getAll('events')).includes(text);

await t('68-1 自分だけ（private）: 「すべての日」で自分だけにすると、直した回・消した回・動かした先・独立した予定も自分だけになる（他の端末の保存に中身が残らない）。共有へ戻すと全部共有に戻る', async () => {
  // (a) 日付も形も変えず自分だけにする
  const { n, a, b, c, id } = await weeklySeries();
  assert.ok(await leaks(b, '3/15 だけ'), '準備: 共有のうちは B に中身がある');
  await uiAll(a, await occItem(a, id, wkDay(35)), { private: true }); await settle(n);
  assert.equal((await ovRec(a, id, wkDay(14))).private, true, '直した回も自分だけ');
  assert.equal((await ovRec(a, id, wkDay(21))).private, true, '消した回も自分だけ');
  for (const d of [b, c]) { assert.ok(!(await leaks(d, '3/15 だけ')) && !(await leaks(d, '4/12 は翌日')), `${d.name}: 直した回の中身が残らない`); }
  // (b) 共有へ戻す（B は直した回を受け取れる）
  await uiAll(a, await occItem(a, id, wkDay(35)), { private: false }); await settle(n);
  assert.equal((await ovRec(a, id, wkDay(14))).private, false);
  assert.equal((await occItem(b, id, wkDay(14))).title, '3/15 だけ', '共有に戻ると B にも直した回が出る');
  // (c) 日付を動かしながら自分だけにする → 動かした先も、独立した予定も自分だけ
  const x = await weeklySeries();
  await uiAll(x.a, await occItem(x.a, x.id, wkDay(35)), { start: wkDay(36) + 'T10:00', end: wkDay(36) + 'T11:00', private: true }); await settle(x.n);
  assert.equal((await ovRec(x.a, x.id, wkDay(15))).private, true, '動かした先の直した回も自分だけ');
  assert.ok(!(await leaks(x.b, '3/15 だけ')), '動かした先の中身も B に出ない');
  const y = await weeklySeries();
  await uiAll(y.a, await occItem(y.a, y.id, wkDay(14)), { repeat: { freq: 'weekly', interval: 2, until: null }, private: true }); await settle(y.n);
  const lone = (await y.a.storage.getAll('events')).filter((r) => r.title === '3/8 だけ' && !r.of && !r.deleted);
  assert.equal(lone.length, 1); assert.equal(lone[0].private, true, '独立した予定も自分だけ');
  assert.ok(!(await leaks(y.b, '3/8 だけ')), '独立した予定の中身も B に出ない');
});

await t('68-2 開いた回が「この日だけ直した回」だった時: 繰り返しを無くしても 1 件だけ・題を直せばその回にも反映・月をまたぐ動かしでも日がずれない', async () => {
  // 重複: 3/15 の直した回を開いて「繰り返しなし」
  const { n, a, b, c, id } = await weeklySeries();
  await uiAll(a, await occItem(a, id, wkDay(14)), { repeat: null, title: '3/15 を単発に' }); await settle(n);
  for (const d of [a, b, c]) assert.equal((await d.page.events(wkDay(14), wkDay(14))).filter((e) => e.date === wkDay(14)).length, 1, `${d.name}: 3/15 は 1 件`);
  // 未反映: 直した回を開いて題を直す → その回にも新しい題が出る（他の回にも）
  const x = await weeklySeries();
  await uiAll(x.a, await occItem(x.a, x.id, wkDay(14)), { title: '全部の新しい題' }); await settle(x.n);
  for (const d of [x.a, x.b, x.c]) {
    assert.equal((await occItem(d, x.id, wkDay(14))).title, '全部の新しい題', `${d.name}: 開いた回にも反映`);
    assert.equal((await occItem(d, x.id, wkDay(0))).title, '全部の新しい題');
    assert.equal((await occItem(d, x.id, wkDay(7))).title, '3/8 だけ', 'ほかの直した回はそのまま残る');
  }
  // 月をまたぐ: 毎月 15 日（1/15 から）の 2/15 を 3/1 へ直してあり、それを開いて 4/1 へ → 1 か月後ろ（日は 15 のまま）
  const y = await threeFamily();
  const m = await y.A.page.saveEvent({ title: '毎月15日', allDay: true, start: '2027-01-15', end: '2027-01-15', repeat: { freq: 'monthly', interval: 1, until: null }, reminders: [] });
  await y.A.page.saveEvent({ id: m.id, title: '2/15 は 3/1', start: '2027-03-01', end: '2027-03-01' }, { occurrence: '2027-02-15' });
  await settle(y.net);
  const ov = (await y.A.page.events('2027-03-01', '2027-03-01')).find((e) => e.id === m.id);
  assert.equal(ov.occurrence, '2027-02-15');
  await uiAll(y.A, ov, { start: '2027-04-01', end: '2027-04-01' }); await settle(y.net);
  assert.equal((await y.A.storage.get('events', m.id)).start, '2027-02-15', '31 日の差を足さず、1 か月後ろの 2/15 から');
});

await t('68-3 毎週の曜日つき: 画面が付ける weekdays と元の予定（weekdays 無し）は同じ形・1 つの曜日を動かすと全部が付いて動く。複数曜日で同じ週の別の曜日へ直しても並びは動かない（雪崩れない）・週ごとの移動は付いて動く', async () => {
  // (a) 画面は weekdays を付ける。月曜の 4/5 を火曜の 4/6 へ（曜日が 1 つなので weekdays も [2] になる）→ 全部が 1 日動く
  const { n, a, b, c, id } = await weeklySeries();
  await uiAll(a, await occItem(a, id, wkDay(35)), { start: wkDay(36) + 'T10:00', end: wkDay(36) + 'T11:00', repeat: { freq: 'weekly', interval: 1, until: null, weekdays: [2] } }); await settle(n);
  for (const d of [a, b, c]) {
    assert.deepEqual((await shape(d, id)).slice(0, 7), ['2027-03-02', '2027-03-09*', '2027-03-16*', '2027-03-30', '2027-04-06', '2027-04-13*', '2027-04-20'], `${d.name}: 曜日つきでも直した回・消した回が付いて動く`);
    assert.deepEqual(await loose(d, id), [], '独立した予定は増えない');
  }
  // (a2) 題だけ（weekdays [1] を付けて）→ 何も動かない
  const x = await weeklySeries();
  await uiAll(x.a, await occItem(x.a, x.id, wkDay(35)), { title: '題だけ', repeat: { freq: 'weekly', interval: 1, until: null, weekdays: [1] } }); await settle(x.n);
  assert.deepEqual((await shape(x.b, x.id)).slice(0, 7), WEEKLY_BEFORE);
  assert.deepEqual(await loose(x.b, x.id), []);
  // (b) 月・水: 同じ週の別の曜日（月→水）へ直しても曜日の決まりが同じなら並びは動かない。1 週後ろへなら全部 1 週動く
  const { net: n2, A: a2, B: b2 } = await threeFamily();
  const wd = { freq: 'weekly', interval: 1, until: null, weekdays: [1, 3] };
  const m = await a2.page.saveEvent({ title: '月水', allDay: true, start: wkDay(0), end: wkDay(0), repeat: wd, reminders: [] });
  await a2.page.saveEvent({ id: m.id, title: '水曜だけ' }, { occurrence: wkDay(9) });
  await a2.page.deleteEvent(m.id, { occurrence: wkDay(14) });
  await settle(n2);
  const before = (await shape(a2, m.id)).slice(0, 8);
  assert.deepEqual(before, ['2027-03-01', '2027-03-03', '2027-03-08', '2027-03-10*', '2027-03-17', '2027-03-22', '2027-03-24', '2027-03-29']);
  await uiAll(a2, await occItem(a2, m.id, wkDay(7)), { start: wkDay(9), end: wkDay(9) }); await settle(n2);   // 3/8（月）を 3/10（水）へ
  assert.deepEqual((await shape(b2, m.id)).slice(0, 8), before, '同じ決まりの別の曜日へは動かない');
  assert.equal((await a2.storage.get('events', m.id)).start, wkDay(0));
  await uiAll(a2, await occItem(a2, m.id, wkDay(7)), { start: wkDay(14), end: wkDay(14) }); await settle(n2); // 3/8（月）を 3/15（月）へ＝1 週後ろ
  assert.equal((await a2.storage.get('events', m.id)).start, wkDay(7));
  assert.deepEqual((await shape(b2, m.id)).slice(0, 7), ['2027-03-08', '2027-03-10', '2027-03-15', '2027-03-17*', '2027-03-24', '2027-03-29', '2027-03-31'].map((s) => s), '全部が 1 週動く（直した回は 3/17 の水曜・消した回は 3/22 の月曜）');
});

await t('68-4 同時編集: 2 台が同じ直した回を同時に独立した予定にしても 1 件だけ（元の直した回から決まる ID）。開いた回が見つからない（別の端末で並びが変わった）時は、開始日を書き換えずに止める', async () => {
  const { n, a, b, c, id } = await weeklySeries();
  n.hold = [];
  await uiAll(a, await occItem(a, id, wkDay(14)), { repeat: { freq: 'weekly', interval: 2, until: null } });
  await uiAll(b, await occItem(b, id, wkDay(14)), { repeat: { freq: 'weekly', interval: 2, until: null } });
  await n.release(); await settle(n);
  await sameState([a, b, c]);
  for (const d of [a, b, c]) assert.equal((await d.storage.getAll('events')).filter((r) => r.title === '3/8 だけ' && !r.of && !r.deleted).length, 1, `${d.name}: 独立した予定は 1 件`);
  // 開いた回が今の並びに無い（別の端末が先に並びを変えた）
  const x = await weeklySeries();
  await assert.rejects(x.a.page.saveEvent({ id: x.id, title: 'x', start: wkDay(36) + 'T10:00', end: wkDay(36) + 'T11:00', repeat: { freq: 'weekly', interval: 1, until: null } }, { scope: 'all', occurrence: wkDay(36) }), /開き直して/);
  assert.equal((await x.a.storage.get('events', x.id)).start, WK + 'T10:00', '開始日はそのまま');
});

await t('68-5 毎月 31 日・毎年 2/29 を、切り詰められた回（2/28）から月・年だけ動かしても、決まりの日を縮めない（動かせないと止める）。日を自分で変えた時は、その日が新しい決まりになる', async () => {
  const { net: n, A: a } = await threeFamily();
  const m = await a.page.saveEvent({ title: '月末', allDay: true, start: '2027-01-31', end: '2027-01-31', repeat: { freq: 'monthly', interval: 1, until: null }, reminders: [] });
  await settle(n);
  await assert.rejects(uiAll(a, await occItem(a, m.id, '2027-02-28'), { start: '2027-03-28', end: '2027-03-28' }), /動かせません/);
  assert.equal((await a.storage.get('events', m.id)).start, '2027-01-31', '毎月 28 日にならない');
  await uiAll(a, await occItem(a, m.id, '2027-03-31'), { start: '2027-03-30', end: '2027-03-30' }); await settle(n); // 日を変えた（31→30）
  assert.equal((await a.storage.get('events', m.id)).start, '2027-01-30', '日を変えた時は、その日が新しい決まり');
  const y = await a.page.saveEvent({ title: 'うるう日', allDay: true, start: '2024-02-29', end: '2024-02-29', repeat: { freq: 'yearly', interval: 1, until: null }, reminders: [] });
  await assert.rejects(uiAll(a, await occItem(a, y.id, '2026-02-28'), { start: '2027-02-28', end: '2027-02-28' }), /動かせません/);
  assert.equal((await a.storage.get('events', y.id)).start, '2024-02-29', '毎年 2/28 にならない');
});

await t('68-6 until のある繰り返しを後ろへ動かすと、until を超える先へ動く直した回は独立した予定で残り（消えない）、消した回は捨てる', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const d = await a.page.saveEvent({ title: '毎日', allDay: true, start: WK, end: WK, repeat: { freq: 'daily', interval: 1, until: wkDay(9) }, reminders: [] });
  await a.page.saveEvent({ id: d.id, title: '8 日目の直し' }, { occurrence: wkDay(8) });
  await settle(n);
  await uiAll(a, await occItem(a, d.id, wkDay(2)), { start: wkDay(5), end: wkDay(5) }); await settle(n);   // 3 日後ろへ（until はそのまま）
  assert.equal((await a.storage.get('events', d.id)).start, wkDay(3));
  const out = (await b.page.events(wkDay(0), wkDay(30))).filter((e) => e.title === '8 日目の直し');
  assert.equal(out.length, 1, '直した回は消えない');
  assert.equal(out[0].date, wkDay(11), '3 日動いた先（until の外）の独立した予定として残る');
  assert.ok(!out[0].overridden && out[0].id !== d.id);
});

await t('68-7 毎月第5曜日: 開始月に第5曜日が無い月へ動かしても、回の並びは正しい（開始日は月の初めになるが、並びの計算の起点にだけ使う）', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const nth = { freq: 'monthly', interval: 1, until: null, nth: 5, weekday: 1 };
  const m = await a.page.saveEvent({ title: '第5月曜', allDay: true, start: '2026-03-30', end: '2026-03-30', repeat: nth, reminders: [] });
  await a.page.deleteEvent(m.id, { occurrence: '2026-03-30' });
  await settle(n);
  await uiAll(a, await occItem(a, m.id, '2026-06-29'), { start: '2026-08-31', end: '2026-08-31' }); await settle(n);
  const got = (await b.page.events('2026-01-01', '2026-12-31')).filter((e) => e.id === m.id).map((e) => e.occurrence);
  assert.deepEqual(got, ['2026-06-29', '2026-08-31', '2026-11-30'], '第5月曜のある月だけ（日付で決まる並びなので、動かしても 6/29 は第5月曜のまま）');
  assert.equal((await a.storage.get('events', m.id)).start, '2026-05-01', '開始月（5 月）に第5月曜は無いので月の初め＝並びの起点だけに使う');
});

await t('入力の候補: 他の人が入れた予定は出ない。他の人が直しても、最初に入れた人の物のまま（手元の欄 author は送らない）', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const mine = await a.page.saveEvent(ev('A の用事', 1, { members: [(await b.me()).id] }));
  const theirs = await b.page.saveEvent(ev('B の用事', 2, { members: [(await a.me()).id] }));
  await settle(n);
  const titles = async (d) => (await d.page.suggestEvents()).map((c) => c.title).sort();
  assert.deepEqual(await titles(a), ['A の用事'], '自分が参加者でも、他の人が入れた予定は出ない');
  assert.deepEqual(await titles(b), ['B の用事']);
  T.ms += 60000;
  await b.page.saveEvent({ id: mine.id, title: 'A の用事（B が直した）' });
  await a.page.saveEvent({ id: theirs.id, title: 'B の用事（A が直した）' });
  await settle(n);
  assert.deepEqual(await titles(a), ['A の用事（B が直した）']);
  assert.deepEqual(await titles(b), ['B の用事（A が直した）']);
  T.ms += 60000;
  await b.page.saveEvent({ id: mine.id, title: 'A の用事（B がまた直した）' });
  await settle(n);
  assert.deepEqual(await titles(a), ['A の用事（B がまた直した）']);
  await sameState([a, b]);
});

// ======================================================================
// 受け付けない物の決まり（端末の id・分割の上限・期限・申し込みの数・前の招待・色と長さ）
// ======================================================================
const newDevice = async (n, name) => { const d = new Device(n, name); await d.page.saveMember({ name, color: '#445566', isMe: true }); return d; };
/** 端末の id を指定の物にする（申し込みの前に） */
async function useId(d, id) { await d.page._ensureSelf(); await d.storage.update('meta', 'self', (s) => ({ ...s, deviceId: id })); }
const DEVICE_ID_ERR = /端末の ID/;

await t('71 端末の id の重なり: 招く端末の id・外した id・今ある id で署名の鍵が違う申し込みを断る（控えない・端末の記録を書き換えない）', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const aId = await a.id(), bId = await b.id(), cId = await c.id();
  await a.page.removeDevice(cId); await settle(n);
  const before = JSON.stringify((await a.storage.getAll('devices')).map((d) => [d.id, d.signPub, !!d.removed]));
  for (const [label, id] of [['招く端末の id', aId], ['今ある端末の id', bId], ['外した id', cId]]) {
    const X = await newDevice(n, 'D' + id.slice(0, 4));
    await useId(X, id);
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    assert.deepEqual(await a.page.pendingJoins(), [], `${label}の申し込みを断る`);
    assert.equal(JSON.stringify((await a.storage.getAll('devices')).map((d) => [d.id, d.signPub, !!d.removed])), before, `${label}: 端末の記録はそのまま`);
    n.devices = n.devices.filter((d) => d !== X);
  }
  await b.page.saveEvent(ev('その後の B', 5)); await settle(n);
  assert.equal((await a.page.events(dayStr(5), dayStr(5))).length, 1, 'B の予定は届く');
});

await t('71 続き: 申し込みの後で id が重なった物は、受け入れを断る。welcome が落ちた端末の招き直しは通す', async () => {
  const { net: n, A: a } = await threeFamily();
  // 2つの招待に、同じ id で鍵の違う端末が申し込む
  const Y = await newDevice(n, 'E'), Z = await newDevice(n, 'F');
  await useId(Y, 'abcdef012345'); await useId(Z, 'abcdef012345');
  await Y.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  await Z.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  const [pY, pZ] = await a.page.pendingJoins();
  await accept(n, a, Y, pY.id);
  const signY = (await Y.page._ensureSelf()).signKey.pub;
  await assert.rejects(a.page.acceptJoin(pZ.id), DEVICE_ID_ERR, '後の受け入れは断る');
  await settle(n);
  assert.equal((await a.storage.get('devices', 'abcdef012345')).signPub, signY, '端末の鍵は替わらない');
  assert.equal((await a.page.pendingJoins()).length, 0);
  assert.equal(await Z.storage.get('meta', 'group'), undefined);
  // 同じ端末の招き直し
  const X = await newDevice(n, 'D');
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  X.dropIncoming = true;
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  X.dropIncoming = false; X.dropped = [];
  const j = await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  const [p] = await a.page.pendingJoins();
  await accept(n, a, X, p.id);
  assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
});

await t('72 分割の上限: 展開すると大きすぎる中身は断る。題とメモは控える字数に上限があり、画面で入れる字数はそれより短く断る。どちらの後も同期は続く', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const bId = await b.id();
  const rec = (id, extra) => ({ id, title: id, allDay: true, start: dayStr(3), end: dayStr(3), hlc: H.format(T.ms, 0, bId), dev: bId, updatedBy: 'x', ...extra });
  await forgeTo(n, b, a, 'snap', { events: [rec('huge', { memo: 'a'.repeat(30 * 1024 * 1024) })], members: [], devices: [], vec: {} });
  assert.equal(await a.storage.get('events', 'huge'), undefined, '大きすぎる中身は断る');
  assert.equal((await a.storage.getAll('parts')).length, 0, '途中の物は残さない');
  await forgeTo(n, b, a, 'ev', rec('long', { title: 'た'.repeat(30000), memo: 'め'.repeat(200000) }));
  const got = await a.storage.get('events', 'long');
  assert.equal(got.title.length, 10000);
  assert.equal(got.memo.length, 100000);
  await assert.rejects(a.page.saveEvent(ev('x'.repeat(1001), 4)), /タイトルは1000文字まで/);
  await assert.rejects(a.page.saveEvent(ev('x', 4, { memo: 'x'.repeat(20001) })), /メモは20000文字まで/);
  await b.page.saveEvent(ev('その後の B', 5)); await settle(n);
  assert.equal((await a.page.events(dayStr(5), dayStr(5))).length, 1);
});

await t('72 続き: そろっていない分割は送り手ごとに100件まで（古い物から捨てる）。読めない中身でも残りを片付ける。通数が多すぎる物は受けない', async () => {
  const s = createMemoryStorage();
  const part = (id, i, nn, data = 'QUJD') => ({ from: 'f', body: { id, i, n: nn, data } });
  for (let k = 0; k < 120; k++) await P.addPart(s, part('m' + k, 0, 3), T.ms + k);
  await P.addPart(s, { from: 'g', body: { id: 'other', i: 0, n: 3, data: 'QUJD' } }, T.ms);
  const heads = (await s.getAll('parts')).filter((p) => p.n !== undefined).map((p) => p.k).sort();
  assert.deepEqual(heads, [...Array.from({ length: 100 }, (_, k) => 'f:m' + (k + 20)), 'g:other'].sort(), '新しい100件だけ・別の送り手の分は残る');
  assert.equal((await s.getAll('parts')).length, 202, '捨てた物は part も消す');
  const s2 = createMemoryStorage();
  await P.addPart(s2, part('b', 0, 3), T.ms);
  await P.addPart(s2, part('b', 1, 3, '!!!!'), T.ms);
  assert.equal(await P.addPart(s2, part('b', 2, 3), T.ms), null);
  assert.equal((await s2.getAll('parts')).length, 0, '読めない中身があっても残らない');
  assert.equal(await P.addPart(s2, part('c', 0, 5001), T.ms), null);
  assert.equal((await s2.getAll('parts')).length, 0, '通数が多すぎる物は控えない');
});

await t('72 続き: 正しい全部の写し（予定 5,000 件・中身はばらばら）は分割の上限の中で届く', async () => {
  const n = new Net();
  const a = await createFamily(n, 'A', '#2f6db5');
  const { X: b } = await joinFamily(n, a, 'B', '#b4472f');
  const events = Array.from({ length: 5000 }, (_, i) => ({
    id: 'bulk-' + i, title: '予定 ' + i + ' ' + randomBytes(12).toString('base64'), allDay: true,
    start: dayStr(i % 700), end: dayStr(i % 700), members: [], memo: randomBytes(150).toString('base64'), color: '#2f6db5',
  }));
  const mark = n.log.length;
  await a.page.importFile(JSON.stringify({ app: 'tsunagu-cal', version: 1, events }));
  await settle(n);
  const parts = n.log.slice(mark).filter((l) => l.from === 'A' && l.to === 'B').length;
  assert.equal((await b.storage.getAll('events')).length, 5000, `${parts} 通で届く`);
});

await t('73 期限（申し込みから 24 時間 10 分）を過ぎた welcome は断り、一時の秘密の鍵を消す。期限の内に遅れて届く welcome は受ける', async () => {
  for (const [label, wait, ok] of [['23 時間 55 分', 23 * 3600000 + 55 * 60000, true], ['24 時間 11 分', 24 * 3600000 + 11 * 60000, false]]) {
    const { net: n, A: a } = await threeFamily();
    const X = await newDevice(n, 'D');
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    X.dropIncoming = true;
    await accept(n, a, X, (await a.page.pendingJoins())[0].id);
    const late = X.dropped; X.dropIncoming = false; X.dropped = [];
    assert.ok(late.length > 0);
    T.ms += wait;
    for (const w of late) await X.sw.receive(w);
    if (ok) { // 受け取って置く。ただし［はい］を押せるのは 24 時間まで
      assert.equal((await X.storage.get('meta', 'join')).state, 'held', `${label}後の welcome は受ける`);
      await sayYes(n, X);
    }
    const j = await X.storage.get('meta', 'join');
    if (ok) {
      assert.equal(j.state, 'welcomed', `${label}後の welcome は受ける`);
    } else {
      assert.equal(await X.storage.get('meta', 'group'), undefined, `${label}後の welcome は断る`);
      assert.equal(j.state, 'expired');
      assert.equal(j.myEk, undefined, '一時の秘密の鍵は消える');
      assert.equal((await st(X)).joining, 'expired');
      // 新しい招待ではやり直せる
      await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
      await accept(n, a, X, (await a.page.pendingJoins())[0].id);
      assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
    }
  }
});

await t('74 無効になった招待への申し込みは、控えも断りの送信も上限まで。回数を使い切った申し込みへは送り直しを積まない', async () => {
  const { net: n, A: a } = await threeFamily();
  const X = await newDevice(n, 'D');
  const inv = await a.page.createInvite();
  const qr = decodeQr(inv.qrText);
  await X.page.ensureSubscription({ ask: true });
  const xs = await X.page._ensureSelf();
  /** 端末 id を名乗る申し込みの包み */
  async function joinWire(id) {
    const ek = await I.generateEcdh(), sign = await I.generateSignKey();
    const key = await I.deriveKey(ek.priv, ek.pub, qr.ek, qr.nonce, 'tsunagu join v3');
    const device = { id, memberId: 'm-' + id, name: id, kind: 'android', sub: xs.sub, vapid: xs.vapid, signPub: sign.pub, removed: false, hlc: H.format(T.ms, 0, id), dev: id };
    const envp = { v: 1, g: qr.g, from: id, seq: 0, hlc: H.format(T.ms, 0, id), kind: 'join', vec: {}, body: { nonce: qr.nonce, device, member: null } };
    return (await P.toWire({ groupId: qr.g, groupKey: key }, envp, { sign: (text) => I.signText(sign, text), tag: { t: 'join', n: qr.nonce, ek: ek.pub } }))[0];
  }
  const records = async () => Object.keys((await a.storage.get('meta', 'invites'))[qr.nonce].joins).length;
  const rejects = (from) => n.log.slice(from).filter((l) => l.from === 'A' && l.kind === 'reject').length;
  const wires = [];
  for (let i = 0; i < 30; i++) wires.push(await joinWire('flood' + String(i).padStart(3, '0')));
  const mark = n.log.length;
  n.gate = async (e) => (e.kind === 'reject' ? { ok: false, status: 500 } : undefined); // 断りが届かない
  for (const w of wires) await a.pushIn(w);
  await settle(n);
  assert.ok((await records()) <= 4, `控えは4件まで（${await records()}）`);
  for (let i = 0; i < 10; i++) { T.ms += 2000; for (const w of wires.slice(0, 4)) await a.pushIn(w); await a.page.sync(); await settle(n); }
  assert.ok(rejects(mark) <= 4 * 3, `断りの送信は1件につき3回まで（${rejects(mark)} 通）`);
  assert.deepEqual((await a.storage.get('meta', 'rejectPending')) || {}, {}, '送り待ちは残らない');
  // 回数を使い切った後の送り直しには、断りを積まない
  T.ms += 25 * 60000;
  n.gate = null;
  const m2 = n.log.length;
  for (const w of wires.slice(0, 4)) await a.pushIn(w);
  await a.page.sync(); await settle(n);
  assert.equal(rejects(m2), 1, '受け入れ待ちのままだった 1 件へ、期限切れの断りが 1 通だけ');
  assert.deepEqual((await a.storage.get('meta', 'rejectPending')) || {}, {});
});

await t('75 QR を作り直すと前の招待は閉じる（前の QR への新しい申し込みは断る）。もう届いている申し込みは残る', async () => {
  const { net: n, A: a } = await threeFamily();
  const inv1 = await a.page.createInvite();
  const inv2 = await a.page.createInvite();
  const X = await newDevice(n, 'D');
  await X.page.joinWithQr(inv1.qrText); await settle(n);
  assert.deepEqual(await a.page.pendingJoins(), [], '前の招待への申し込みは断る');
  assert.equal((await st(X)).joining, 'rejected', '申し込んだ側へも伝わる');
  const Y = await newDevice(n, 'E');
  await Y.page.joinWithQr(inv2.qrText); await settle(n);
  assert.equal((await a.page.pendingJoins()).length, 1);
  await a.page.createInvite();
  const pend = await a.page.pendingJoins();
  assert.equal(pend.length, 1, '作り直しの前に届いた申し込みは残る');
  assert.equal((await a.page.syncStatus()).joinOthers, false);
  await accept(n, a, Y, pend[0].id);
  assert.equal((await Y.storage.get('meta', 'join')).state, 'welcomed');
  // 同じ端末が作り直した QR を読み直すと、申し込みは新しい1件だけ
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  const again = await a.page.pendingJoins();
  assert.equal(again.length, 1);
  await accept(n, a, X, again[0].id);
  assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
});

await t('76 色は #rrggbb だけを受ける（ほかは既定の色）。長すぎる繰り返しは画面の保存を断り、受け取った物は消さずに上限の長さで広げる', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const bId = await b.id();
  const odd = 'url(https://example.invalid/x.png)';
  const rec = (id, extra) => ({ id, title: id, allDay: true, start: dayStr(3), end: dayStr(3), hlc: H.format(T.ms, 0, bId), dev: bId, updatedBy: 'x', ...extra });
  await forgeTo(n, b, a, 'ev', rec('col', { color: odd }));
  await forgeTo(n, b, a, 'mem', { id: 'm-col', name: '色', color: odd, hlc: H.format(T.ms, 0, bId), dev: bId });
  assert.equal((await a.storage.get('events', 'col')).color, null);
  assert.equal((await a.storage.get('members', 'm-col')).color, '#2f6db5');
  // 前の版が手元に書いていた記録も、画面へ出す時は形を見る
  await a.storage.put('events', 'old', rec('old', { color: 'red;x', members: [] }));
  await a.storage.put('members', 'm-old', { id: 'm-old', name: '古', color: odd, hlc: H.format(T.ms, 0, bId) });
  assert.equal((await a.page.events(dayStr(3), dayStr(3))).find((e) => e.id === 'old').color, null);
  assert.equal((await a.page.members()).find((m) => m.id === 'm-old').color, '#2f6db5');
  assert.equal((await a.page.saveEvent(ev('大文字の色', 4, { color: '#AbCdEf' }))).color, '#AbCdEf');
  const daily = { freq: 'daily', interval: 1, until: null };
  const long = { allDay: true, start: dayStr(3), end: dayStr(3 + 3650) };
  await assert.rejects(a.page.saveEvent(ev('毎日の長い予定', 3, { ...long, repeat: daily })), /1回の予定の長さは7日まで/);
  await assert.rejects(a.page.saveEvent(ev('長すぎる予定', 3, { allDay: true, start: '2026-01-01', end: '2230-01-01' })), /100年まで/);
  const loan = await a.page.saveEvent(ev('長い返済', 3, { allDay: true, start: dayStr(3), end: dayStr(3 + 35 * 365) }));
  assert.equal((await a.page.events(dayStr(5000), dayStr(5000))).filter((e) => e.id === loan.id).length, 1, '1回だけの長い予定はそのまま');
  await forgeTo(n, b, a, 'ev', rec('heavy', { ...long, repeat: daily }));
  assert.equal((await a.storage.get('events', 'heavy')).end, dayStr(3 + 3650), '記録は書き換えない');
  const month = (await a.page.events(dayStr(400), dayStr(430))).filter((e) => e.id === 'heavy');
  assert.ok(month.length > 0 && month.length <= 7 * 31, `1か月で ${month.length} 件`);
  await b.page.saveEvent(ev('その後の B', 6)); await settle(n);
  assert.equal((await a.page.events(dayStr(6), dayStr(6))).filter((e) => e.title === 'その後の B').length, 1, '同期は続く');
});

await t('77 受け入れ待ちが残る前の招待へ2台目が申し込んでも、作り直した後でも、先の申し込みはそのまま', async () => {
  const { net: n, A: a } = await threeFamily();
  const inv = await a.page.createInvite();
  const X = await newDevice(n, 'D'), Y = await newDevice(n, 'E');
  await X.page.joinWithQr(inv.qrText); await settle(n);
  const [pX] = await a.page.pendingJoins();
  await a.page.createInvite();
  await Y.page.joinWithQr(inv.qrText); await settle(n);
  assert.deepEqual((await a.page.pendingJoins()).map((p) => p.id), [pX.id]);
  assert.equal((await st(Y)).joinCode, null);
  await accept(n, a, X, pX.id);
  assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
});

await t('78 welcome が届かない端末を一覧から外し、QR を作り直して読み直させると、加われて同期もする（2台だけの時・ほかに2台いる時）。外した id は受けないまま', async () => {
  for (const others of [0, 2]) {
    const n = new Net();
    const a = await createFamily(n, 'A', '#2f6db5');
    const rest = [];
    for (let i = 0; i < others; i++) rest.push((await joinFamily(n, a, 'B' + i, '#b4472f')).X);
    const X = await newDevice(n, 'D');
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    await X.page.setSettings({ theme: 'sumi' });
    await X.page.saveEvent(ev('待っている間に入れた予定', 2));
    X.dropIncoming = true;
    await accept(n, a, X, (await a.page.pendingJoins())[0].id);
    X.dropIncoming = false; X.dropped = [];
    const oldId = await X.id();
    await a.page.removeDevice(oldId); await settle(n);
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    assert.notEqual(await X.id(), oldId, '端末の id を作り直す');
    const [p] = await a.page.pendingJoins();
    assert.ok(p, `ほかに ${others} 台: 1回の読み直しで申し込みが並ぶ`);
    await accept(n, a, X, p.id);
    assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
    assert.equal((await a.storage.get('devices', oldId)).removed, true, '外した記録はそのまま');
    await X.page.saveEvent(ev('入った後の D', 4)); await a.page.saveEvent(ev('入った後の A', 5)); await settle(n);
    const all = [a, X, ...rest];
    for (const d of all) await d.page.sync({ force: true });
    await settle(n);
    await sameState(all);
    assert.equal((await a.page.events(dayStr(2), dayStr(2))).length, 1, '待っている間に入れた予定も残って届く');
    assert.equal((await X.page.getSettings()).theme, 'sumi', '設定も残る');
    for (const d of all) assert.equal((await d.page.devices()).length, 2 + others, `${d.name} の一覧`);
  }
});

await t('78 続き: 外さずに招き直した時は、受け入れた時に前の端末の記録を外す（一覧に二重に残らない・届かない端末として数えない）', async () => {
  for (const others of [0, 2]) {
    const n = new Net();
    const a = await createFamily(n, 'A', '#2f6db5');
    const rest = [];
    for (let i = 0; i < others; i++) rest.push((await joinFamily(n, a, 'B' + i, '#b4472f')).X);
    const X = await newDevice(n, 'D');
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    X.dropIncoming = true;
    await accept(n, a, X, (await a.page.pendingJoins())[0].id);
    X.dropIncoming = false; X.dropped = [];
    const oldId = await X.id();
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    await accept(n, a, X, (await a.page.pendingJoins())[0].id);
    assert.equal((await a.storage.get('devices', oldId)).removed, true);
    const all = [a, X, ...rest];
    for (const d of all) assert.equal((await d.page.devices()).length, 2 + others, `${d.name} の一覧`);
    await X.page.saveEvent(ev('D の予定', 4)); await settle(n);
    T.ms += 13 * 3600000;
    for (const d of all) await d.page.sync();
    await settle(n);
    for (const d of all) assert.equal((await st(d)).maybeStranded, false, `${d.name} は取り残された扱いにならない`);
    await sameState(all);
  }
});

await t('78 続き: 身元を替えずに外した端末が申し込んだら（前の版の頁）、断りを返し、招く側にも分かる印を出す', async () => {
  const { net: n, A: a } = await threeFamily();
  const X = await newDevice(n, 'D');
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  X.dropIncoming = true;
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  X.dropIncoming = false; X.dropped = [];
  await a.page.removeDevice(await X.id()); await settle(n);
  await X.storage.del('meta', 'join');                         // 前の版の読み直し＝端末の id と鍵はそのまま
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  assert.deepEqual(await a.page.pendingJoins(), []);
  assert.equal((await st(X)).joining, 'rejected');
  assert.equal((await st(X)).joinReason, 'removed');
  assert.equal((await st(a)).joinRefused, 'removed');
  assert.equal((await st(a)).joinOthers, false);
  assert.equal(a.results.filter((r) => r.kind === 'join').pop().notification.silent, false);
  await a.page.createInvite();
  assert.equal((await st(a)).joinRefused, null, '招待を作り直すと消える');
});

await t('82 待っている途中で同じ QR をもう一度読んでも、確認コードは変わらず申し込みは1件のまま（受け入れれば加われる）', async () => {
  const { net: n, A: a } = await threeFamily();
  const X = await newDevice(n, 'D');
  const inv = await a.page.createInvite();
  await X.page.joinWithQr(inv.qrText); await settle(n);
  const { joinCode } = await st(X);
  assert.equal((await X.page.joinWithQr(inv.qrText)).code, joinCode); await settle(n);
  assert.equal((await st(X)).joinCode, joinCode);
  const pend = await a.page.pendingJoins();
  assert.equal(pend.length, 1);
  await accept(n, a, X, pend[0].id);
  assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
});

await t('83 招待の画面を開き直しても同じ QR を返す（reuse）。申し込みがある・期限が近い・作り直した時は新しい QR。前の QR を読んだ人には「作り直された」と伝わる', async () => {
  const { net: n, A: a } = await threeFamily();
  const one = await a.page.createInvite();
  const again = await a.page.createInvite({ reuse: true });
  assert.deepEqual([again.qrText, again.expiresAt], [one.qrText, one.expiresAt]);
  T.ms += 9 * 60000;
  const late = await a.page.createInvite({ reuse: true });
  assert.notEqual(late.qrText, one.qrText, '残り2分を切ったら新しくする');
  const renewed = await a.page.createInvite();
  assert.notEqual(renewed.qrText, late.qrText, '作り直しは新しくする');
  const X = await newDevice(n, 'D');
  await X.page.joinWithQr(late.qrText); await settle(n);
  assert.equal((await st(X)).joining, 'rejected');
  assert.equal((await st(X)).joinReason, 'replaced');
  assert.equal(X.results.filter((r) => r.kind === 'reject').pop().notification.title, 'この QR コードは使えなくなりました');
  const Y = await newDevice(n, 'E');
  await Y.page.joinWithQr(renewed.qrText); await settle(n);
  assert.notEqual((await a.page.createInvite({ reuse: true })).qrText, renewed.qrText, '申し込みのある招待は使い回さない');
  assert.equal((await a.page.pendingJoins()).length, 1, '届いた申し込みは残る');
  const [p] = await a.page.pendingJoins();
  await a.page.rejectJoin(p.id); await settle(n);
  assert.equal((await st(Y)).joinReason, null, '招く人が断った時は訳を付けない');
});

await t('84 控える字数で切った欄は、そのまま保存しない（元の端末の中身を短くしない）。読み込みは切った件数を返す', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const t0 = T.ms, day = (k) => new Date(t0 + k * DAY).toISOString().slice(0, 10); // 途中で時計を進めても同じ日
  const bId = await b.id();
  const memo = 'め'.repeat(150000);
  await forgeTo(n, b, a, 'ev', { id: 'huge-memo', title: '長いメモ', memo, allDay: true, start: day(3), end: day(3), hlc: H.format(T.ms, 0, bId), dev: bId, updatedBy: 'x' });
  const item = (await a.page.events(day(3), day(3))).find((e) => e.id === 'huge-memo');
  assert.equal(item.memo.length, 100000);
  T.ms += 60000;
  const form = { id: 'huge-memo', title: item.title, memo: item.memo, allDay: true, start: item.start, end: item.end };
  await assert.rejects(a.page.saveEvent({ ...form, title: '題を直す' }), /全部入っていません/);
  await assert.rejects(a.page.saveEvent({ id: 'huge-memo', title: '題を直す' }), /全部入っていません/);
  assert.equal((await a.storage.get('events', 'huge-memo')).title, '長いメモ');
  await a.page.saveEvent({ ...form, memo: '書き換えた' });
  assert.equal((await a.storage.get('events', 'huge-memo')).cut, undefined);
  await a.page.saveEvent({ ...form, memo: '書き換えた', title: 'もう直せる' });
  const file = JSON.stringify({ events: [{ id: 'imp-1', title: 'ふつう', start: day(3), memo: 'x'.repeat(30000) }, { id: 'imp-2', title: '長すぎ', start: day(3), memo: 'x'.repeat(150000) }] });
  assert.deepEqual(await a.page.importFile(file), { clipped: 1 });
  assert.equal((await a.storage.get('events', 'imp-1')).memo.length, 30000);
});

await t('78 続き: 断りが届かなかった時は、招待の期限の後でも、相手が申し込みを送り直せばもう一度伝える（24 時間まで・回数の上限まで）', async () => {
  const { net: n, A: a } = await threeFamily();
  const Y = await newDevice(n, 'E');
  await Y.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  const [p] = await a.page.pendingJoins();
  await a.page.createInvite();                                 // まだ開いている招待がある間は、招く側の宛先は替わらない
  Y.dropIncoming = true;
  await a.page.rejectJoin(p.id); await settle(n);
  Y.dropIncoming = false; Y.dropped = [];
  T.ms += 25 * 60000;
  await Y.page.onOpen(); await settle(n);
  assert.equal((await st(Y)).joining, 'rejected');
});

await t('79 分割が順序を混ぜて届いても、消し合わずに全部そろう（大きい中身が何件も同時・前の版の途中の記録が残っていても）', async () => {
  const s = createMemoryStorage();
  await s.put('parts', 'f:legacy', { k: 'f:legacy', n: 3, got: { 0: 'QUJD' }, at: T.ms - 1000 });
  const wires = [];
  for (let k = 0; k < 12; k++) {
    const data = Buffer.from(JSON.stringify({ from: 'f', k })).toString('base64url');
    const size = Math.ceil(data.length / 12) * 4;
    for (let i = 0; i < 3; i++) wires.push({ i, k, env: { from: 'f', body: { id: 'm' + k, i, n: 3, data: data.slice(i * size, (i + 1) * size) } } });
  }
  wires.sort((a, b) => a.i - b.i || a.k - b.k);                  // 全部の1通目、全部の2通目、…の順
  const got = [];
  for (const w of wires) { const r = await P.addPart(s, w.env, T.ms + w.i); if (r) got.push(r.k); }
  assert.deepEqual(got.sort((a, b) => a - b), Array.from({ length: 12 }, (_, k) => k));
  assert.equal((await s.getAll('parts')).filter((p) => p.k === 'f:legacy').length, 1, '前の版の途中の記録はそのまま');
});

await t('80 受け取った長い予定の、ほかの所だけを直しても、長い所は欠けない。画面で入れる長さは今までどおり断る', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const t0 = T.ms, day = (k) => new Date(t0 + k * DAY).toISOString().slice(0, 10); // 途中で時計を進めても同じ日
  const bId = await b.id();
  const title = 'た'.repeat(1500), memo = 'め'.repeat(30000);
  const long = { allDay: true, start: day(3), end: day(3 + 30), repeat: { freq: 'daily', interval: 1, until: null } };
  await forgeTo(n, b, a, 'ev', { id: 'old-long', title, memo, ...long, hlc: H.format(T.ms, 0, bId), dev: bId, updatedBy: 'x' });
  const item = (await a.page.events(day(3), day(3))).find((e) => e.id === 'old-long');
  assert.equal(item.end, day(33), '終わりの日は記録のまま');
  T.ms += 60000;
  // 画面の保存と同じ形（全部の欄を渡す）で、色だけ直す
  const form = { id: 'old-long', title: item.title, memo: item.memo, allDay: true, start: item.start, end: item.end, color: '#2d7a35', members: [], reminders: [], repeat: item.repeat };
  await a.page.saveEvent(form, { scope: 'all', occurrence: item.occurrence });
  let rec = await a.storage.get('events', 'old-long');
  assert.deepEqual([rec.color, rec.title.length, rec.memo.length, rec.end], ['#2d7a35', 1500, 30000, day(33)]);
  // その日だけの直し
  await a.page.saveEvent({ ...form, start: day(4), end: day(34), color: '#2f6db5' }, { occurrence: day(4) });
  rec = await a.storage.get('events', 'old-long~' + day(4));
  assert.deepEqual([rec.title.length, rec.memo.length, rec.end], [1500, 30000, day(34)]);
  await assert.rejects(a.page.saveEvent({ ...form, title: title + 'あ' }, { scope: 'all', occurrence: day(3) }), /タイトルは1000文字まで/);
  await assert.rejects(a.page.saveEvent({ ...form, memo: memo + 'あ' }, { scope: 'all', occurrence: day(3) }), /メモは20000文字まで/);
  await assert.rejects(a.page.saveEvent({ ...form, end: day(3 + 31) }, { scope: 'all', occurrence: day(3) }), /7日まで/);
  await assert.rejects(a.page.saveEvent({ ...form, title: 'x'.repeat(1001) }, { occurrence: day(5) }), /タイトルは1000文字まで/);
});

await t('81 メンバーの名前は控える字数に上限があり、画面で入れる名前は100文字まで', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const bId = await b.id();
  await forgeTo(n, b, a, 'mem', { id: 'm-long', name: 'な'.repeat(50000), color: '#2f6db5', hlc: H.format(T.ms, 0, bId), dev: bId });
  assert.equal((await a.storage.get('members', 'm-long')).name.length, 1000);
  await assert.rejects(a.page.saveMember({ name: 'あ'.repeat(101), color: '#2f6db5' }), /名前は100文字まで/);
  const kept = await a.page.saveMember({ id: 'm-long', name: 'な'.repeat(1000), color: '#2d7a35' });
  assert.equal(kept.color, '#2d7a35', '名前を変えない直しは通る');
});

/** 参加の受け取りを落として受け入れる（招く側の一覧には載るが、加わる端末には welcome が届かない） */
async function acceptButLose(n, a, X) {
  X.dropIncoming = true;
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  X.dropIncoming = false; X.dropped = [];
}
/** 全部の端末の一覧が count 台で、13 時間たっても取り残された見込みが出ず、同じ中身になる */
async function noLeftover(n, devs, count) {
  for (const d of devs) assert.equal((await d.page.devices()).length, count, `${d.name} の一覧`);
  T.ms += 13 * 3600000;
  for (const d of devs) await d.page.sync();
  await settle(n);
  for (const d of devs) assert.equal((await st(d)).maybeStranded, false, `${d.name} は取り残された扱いにならない`);
  await sameState(devs);
}
async function familyWith(others) {
  const n = new Net();
  const a = await createFamily(n, 'A', '#2f6db5');
  const rest = [];
  for (let i = 0; i < others; i++) rest.push((await joinFamily(n, a, 'B' + i, '#b4472f')).X);
  return { n, a, rest };
}

await t('85 断った後・使い終わった後の招待を読み直した端末は、待たせずに断る（作り直された扱い）', async () => {
  for (const stillOpen of [true, false]) { // 招く側の宛先がそのままの時・もう替わった時
    const { n, a } = await familyWith(1);
    const X = await newDevice(n, 'D');
    const inv = await a.page.createInvite();
    await X.page.joinWithQr(inv.qrText); await settle(n);
    const [p] = await a.page.pendingJoins();
    a.subscribed = !stillOpen;                                   // 宛先の作り直しに失敗すると、前の宛先のまま
    await a.page.rejectJoin(p.id); await settle(n);
    a.subscribed = true;
    assert.equal((await st(X)).joinReason, null, '断った時は訳を付けない');
    await X.page.joinWithQr(inv.qrText); await settle(n);
    assert.equal((await st(X)).joining, 'rejected', stillOpen ? '待たせない' : '宛先が替わった後も待たせない');
    assert.equal((await st(X)).joinReason, 'replaced');
    assert.deepEqual(await a.page.pendingJoins(), []);
    if (!stillOpen) assert.equal((await X.storage.get('meta', 'join')).myEk, undefined, '届かなかった申し込みの一時の秘密の鍵は消える');
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    await accept(n, a, X, (await a.page.pendingJoins())[0].id);
    assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
  }
  const { n, a } = await familyWith(0);
  const inv = await a.page.createInvite();
  const Y = await newDevice(n, 'E'), Z = await newDevice(n, 'F');
  await Y.page.joinWithQr(inv.qrText); await settle(n);
  a.subscribed = false;
  await accept(n, a, Y, (await a.page.pendingJoins())[0].id);
  a.subscribed = true;
  await Z.page.joinWithQr(inv.qrText); await settle(n);
  assert.equal((await st(Z)).joinReason, 'replaced', '使い終わった QR');
  assert.equal((await a.page.devices()).length, 2);
});

await t('85 続き: 申し込みが届いた後に招く側の宛先が替わっても、待っている表示のままで、welcome が届けば加わる', async () => {
  const { n, a } = await familyWith(1);
  const X = await newDevice(n, 'D');
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  X.dropIncoming = true;
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  const late = X.dropped; X.dropIncoming = false; X.dropped = [];
  n.goneEndpoints.add((await a.page._ensureSelf()).sub.endpoint); // 招く側の宛先が替わった
  T.ms += 5 * 60000;
  await X.page.sync(); await settle(n);                          // 送り直しは 410
  assert.equal((await st(X)).joining, 'code');
  for (const w of late) await X.sw.receive(w);
  await sayYes(n, X);
  assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
});

await t('86 設定を終えた後に「入り直す」で読み直しても、前の端末の記録は一覧に残らない（2台だけ・ほかに2台・作り直した後の入り直し）', async () => {
  for (const others of [0, 2]) {
    const { n, a, rest } = await familyWith(others);
    const X = await newDevice(n, 'D');
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    await acceptButLose(n, a, X);
    await X.page.rejoinWithQr((await a.page.createInvite()).qrText); await settle(n);
    await accept(n, a, X, (await a.page.pendingJoins())[0].id);
    assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
    await noLeftover(n, [a, X, ...rest], 2 + others);
  }
  const { n, a } = await familyWith(1);
  const { X } = await joinFamily(n, a, 'D', '#335577');
  await recreate(a, []); await settle(n);
  X.oldGroups.push(await grp(X));
  await X.page.rejoinWithQr((await a.page.createInvite()).qrText); await settle(n);
  await acceptButLose(n, a, X);
  await X.page.rejoinWithQr((await a.page.createInvite()).qrText); await settle(n);
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
  await noLeftover(n, [a, X], 2);
});

await t('87 期限切れになっても前の身元は覚えておき、読み直して加われば前の端末の記録は残らない（一時の秘密の鍵は消す）', async () => {
  for (const rejoin of [false, true]) {
    const { n, a } = await familyWith(0);
    const X = await newDevice(n, 'D');
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    await acceptButLose(n, a, X);
    const read = async () => { const qr = (await a.page.createInvite()).qrText; await (rejoin ? X.page.rejoinWithQr(qr) : X.page.joinWithQr(qr)); await settle(n); };
    await read();                                                 // 読み直し（受け入れられないまま）
    T.ms += 25 * 3600000;
    await X.page.onOpen(); await settle(n);
    assert.equal((await st(X)).joining, 'expired');
    assert.equal((await X.storage.get('meta', 'join')).myEk, undefined);
    await read();
    await accept(n, a, X, (await a.page.pendingJoins())[0].id);
    await noLeftover(n, [a, X], 2);
  }
});

await t('88 読み直しの途中で頁が閉じても「加わる途中」は消えず、もう一度読み取れば加われる（前の端末の記録も残らない）', async () => {
  const stops = [['招く端末の記録を書く所', (op, s) => op === 'put' && s === 'devices'], ['申し込みの控えを書く所', (op, s, k, v) => op === 'put' && s === 'meta' && k === 'join' && !!v && v.state === 'pending']];
  for (const [label, at] of stops) {
    const { n, a } = await familyWith(1);
    const X = await newDevice(n, 'D');
    const first = await a.page.createInvite();
    await X.page.joinWithQr(first.qrText); await settle(n);
    await acceptButLose(n, a, X);
    const qr = (await a.page.createInvite()).qrText;
    X.fault = at;
    await assert.rejects(X.page.joinWithQr(qr), /落ちた/, label);
    assert.equal((await st(X)).joining, 'code', `${label}で閉じても、加わる途中のまま`);
    await X.page.onOpen(); await settle(n);
    await X.page.joinWithQr(qr); await settle(n);
    const pend = await a.page.pendingJoins();
    assert.equal(pend.length, 1, `${label}: 読み直せる`);
    await accept(n, a, X, pend[0].id);
    assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
    assert.equal((await a.page.devices()).length, 3, `${label}: 前の端末の記録は残らない`);
  }
});

await t('89 前の版の「加わる途中」（どの身元の申し込みかの控えが無い）から読み直している途中で閉じても、前の身元あての welcome は受けない', async () => {
  const { n, a } = await familyWith(0);
  const X = await newDevice(n, 'D');
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  X.dropIncoming = true;
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  const late = X.dropped; X.dropIncoming = false; X.dropped = [];
  await X.storage.update('meta', 'join', ({ self, ...j }) => j);      // 前の版の控えの形
  const qr = (await a.page.createInvite()).qrText;
  X.fault = (op, s) => op === 'put' && s === 'devices';
  await assert.rejects(X.page.joinWithQr(qr), /落ちた/);
  for (const w of late) await X.sw.receive(w);
  assert.equal(await X.storage.get('meta', 'group'), undefined, '今の身元あてでない welcome は受けない');
  await X.page.joinWithQr(qr); await settle(n);
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  assert.equal((await X.storage.get('meta', 'join')).state, 'welcomed');
  await noLeftover(n, [a, X], 2);
});

await t('90 前の招待への送りの返事（宛先なし・成功）が、読み直した後に遅れて返っても、新しい申し込みの状態は変えない', async () => {
  for (const status of [410, 201]) {
    const { n, a } = await familyWith(0);
    const X = await newDevice(n, 'D');
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    let release, held = false;
    const wait = new Promise((r) => { release = r; });
    n.gate = async (e) => {
      if (held || e.kind !== 'join') return undefined;
      held = true;
      await wait;
      return { ok: status === 201, status };
    };
    T.ms += 2 * 60000;
    const resend = X.page.sync();                                 // 前の申し込みの送り直し（返事が遅れる）
    while (!held) await new Promise((r) => setTimeout(r, 1));
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    const fresh = await X.storage.get('meta', 'join');
    await X.storage.put('meta', 'join', { ...fresh, state: 'pending' }); // 新しい申し込みがまだ届いていない時
    release(); await resend; await settle(n);
    const after = await X.storage.get('meta', 'join');
    assert.deepEqual([after.nonce, after.state, !!after.myEk], [fresh.nonce, 'pending', true], `${status}: 新しい申し込みはそのまま`);
  }
});

await t('91 読み直しが何度も途中で閉じても、受け入れ済みだった前の身元は覚えていて、加われば一覧から外れる', async () => {
  const { n, a } = await familyWith(0);
  const X = await newDevice(n, 'D');
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  await acceptButLose(n, a, X);
  const qr = (await a.page.createInvite()).qrText;
  for (let i = 0; i < 4; i++) {
    X.fault = (op, s) => op === 'put' && s === 'devices';
    await assert.rejects(X.page.joinWithQr(qr), /落ちた/);
  }
  await X.page.joinWithQr(qr); await settle(n);
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  await noLeftover(n, [a, X], 2);
});

// ======================================================================
// 招待 v3（数字の元 r を後から明かす・数字を打ち込む・［はい］まで当てない）
// ======================================================================
const enc64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const digits = async (d) => (await st(d)).joinCode;
/** 招待 qr へ、好きな鍵と端末で申し込みの包みを作る */
async function craftJoin(qr, { id, ek, sign, sub, vapid }) {
  const key = await I.deriveKey(ek.priv, ek.pub, qr.ek, qr.nonce, 'tsunagu join v3');
  const device = { id, memberId: 'm-' + id, kind: 'android', sub, vapid, signPub: sign.pub };
  const envp = { v: 1, g: qr.g, from: id, seq: 0, hlc: H.format(T.ms, 0, id), kind: 'join', vec: {}, body: { nonce: qr.nonce, device } };
  return (await P.toWire({ groupId: qr.g, groupKey: key }, envp, { sign: (x) => I.signText(sign, x), tag: { t: 'join', n: qr.nonce, ek: ek.pub } }))[0];
}
const reveals = (n, from = 0) => n.log.slice(from).filter((l) => l.kind === 'reveal');

await t('92 招待には r の約束（hash）だけが入り、r は申し込みの後に1台へだけ渡る。招く側の口・控えの一覧に正しい数字は出ない。通知にも数字を書かない', async () => {
  const { n, a } = await familyWith(0);
  const inv = await a.page.createInvite();
  const qr = decodeQr(inv.qrText);
  const { r } = (await a.storage.get('meta', 'invites'))[qr.nonce];
  assert.equal(qr.v, 3);
  assert.equal(qr.c, await I.commitOf(r));
  assert.ok(!JSON.stringify(qr).includes(r), '招待に r は入っていない');
  const X = await newDevice(n, 'D');
  assert.equal((await X.page.joinWithQr(inv.qrText)).code, '', '申し込んだ時は数字がまだ無い');
  await settle(n);
  const code = await digits(X);
  assert.match(code, /^\d{3} \d{3}$/);
  const plain = code.replace(' ', '');
  for (const v of [await a.page.pendingJoins(), await st(a), a.results, X.results]) assert.ok(!JSON.stringify(v).includes(code) && !JSON.stringify(v).includes('"' + plain + '"'));
  assert.deepEqual(X.results.filter((x) => x.kind === 'reveal').map((x) => [x.notification.title, x.notification.silent]), [['確認の数字が出ました', false]]);
  // 申し込みに名前・誕生日は入っていない（控えにも無い）
  const j = Object.values((await a.storage.get('meta', 'invites'))[qr.nonce].joins)[0];
  assert.deepEqual([j.device.name, j.member], ['スマホ', undefined]);
  await accept(n, a, X, j.id);
  assert.ok((await a.page.members()).some((m) => m.name === 'D'), '名前は加わった後に届く');
  assert.ok((await a.page.devices()).some((d) => d.name === 'Dのスマホ'));
});

await t('93 すり替え: 間に入る人は、本物の招待へ出す鍵を r を見る前に決めるしかない。r を見た後に数字が合う鍵を見つけても、2組目としては受け付けられず r も数字も替わらない', async () => {
  const { n, a } = await familyWith(0);
  const M = await newDevice(n, 'M'); await M.page.ensureSubscription({ ask: true });
  const ms = await M.page._ensureSelf();
  const real = await a.page.createInvite();
  const qr = decodeQr(real.qrText);
  // 加わる人 X には、M が自分の鍵と自分の r で作った偽の招待を渡す
  const mEk = await I.generateEcdh(), mR = G.randomB64u(32), mNonce = G.randomB64u(16);
  const fake = enc64({ ...qr, inviter: { ...qr.inviter, id: ms.deviceId, sub: ms.sub, vapid: ms.vapid, signPub: ms.signKey.pub }, ek: mEk.pub, nonce: mNonce, c: await I.commitOf(mR) });
  const got = [];
  M.pushIn = async (w) => { got.push(w); };
  const X = await newDevice(n, 'D');
  await X.page.joinWithQr(fake); await settle(n);
  const xs = await X.page._ensureSelf();
  const xEk = (await X.storage.get('meta', 'join')).myEk.pub;
  assert.equal(got.length, 1, 'X の申し込みは M に届く');
  const codeX = await I.sasCode({ qr: fake, joinPub: xEk, devId: xs.deviceId, signPub: xs.signKey.pub, r: mR }); // X の画面に出せる数字は、この時点で1つに決まっている
  // M は1組だけ選んで本物へ申し込み、r を受け取る
  const ek1 = await I.generateEcdh(), sign1 = await I.generateSignKey();
  await a.pushIn(await craftJoin(qr, { id: 'mallory0', ek: ek1, sign: sign1, sub: ms.sub, vapid: ms.vapid })); await settle(n);
  const w = got.find((x) => x.t === 'reveal');
  const key = await I.deriveKey(ek1.priv, ek1.pub, qr.ek, qr.nonce, 'tsunagu join v3');
  const r = (await P.openSigned({ groupId: qr.g, groupKey: key }, w)).envp.body.r;
  assert.equal(await I.commitOf(r), qr.c);
  const code1 = await I.sasCode({ qr: real.qrText, joinPub: ek1.pub, devId: 'mallory0', signPub: sign1.pub, r });
  if (code1 === codeX) return; // 100 万分の1の当たり
  // r を知った後なら数字が合う端末の id は探せる（数が小さい3桁だけ合わせて、探せる事を示す）。でも2組目は受け付けない
  let id2 = null;
  for (let i = 0; i < 20000 && !id2; i++) { const id = 'mal' + i.toString(36).padStart(6, '0'); if ((await I.sasCode({ qr: real.qrText, joinPub: ek1.pub, devId: id, signPub: sign1.pub, r })).slice(0, 3) === codeX.slice(0, 3)) id2 = id; }
  assert.ok(id2, '後からなら合わせられる（だから順番が要）');
  const m = n.log.length;
  assert.equal((await a.sw.receive(await craftJoin(qr, { id: id2, ek: ek1, sign: sign1, sub: ms.sub, vapid: ms.vapid }))).others, true);
  assert.equal(reveals(n, m).length, 0);
  const [p] = await a.page.pendingJoins();
  for (const left of [2, 1, 0]) assert.deepEqual(await a.page.acceptJoin(p.id, codeX), { ok: false, left }, 'X から聞いた数字では受け入れられない');
  await settle(n);
  assert.deepEqual(await a.page.pendingJoins(), []);
  assert.equal((await a.page.devices()).length, 1, '端末は増えない');
  // 偽の招待の側から r と welcome を続けて送っても、［はい］を押すまで何も当てない・何も出さない
  const kx = await I.deriveKey(mEk.priv, mEk.pub, xEk, mNonce, 'tsunagu join v3'), kw = await I.deriveKey(mEk.priv, mEk.pub, xEk, mNonce, 'tsunagu welcome v3');
  const env = (kind, body) => ({ v: 1, g: qr.g, from: ms.deviceId, seq: 0, hlc: H.format(T.ms, 0, ms.deviceId), kind, body, vec: {} });
  const wire = async (k, kind, body) => (await P.toWire({ groupId: qr.g, groupKey: k }, env(kind, body), { sign: (x) => I.signText(ms.signKey, x), tag: { t: kind, n: mNonce } }))[0];
  const m2 = n.log.length;
  await X.pushIn(await wire(kx, 'reveal', { nonce: mNonce, r: mR }));
  await X.pushIn(await wire(kw, 'welcome', { group: { groupId: qr.g, groupKey: G.generateGroup().groupKey }, events: [], members: [], devices: [], vec: {} })); await settle(n);
  assert.deepEqual([(await st(X)).joining, await digits(X)], ['confirm', codeX], '［はい］を待つ間も数字は出たまま');
  assert.equal(await grp(X), undefined);
  assert.equal(n.log.slice(m2).filter((l) => l.from === 'D').length, 0);
  const oldId = await X.id(), oldEp = X.sub.endpoint;
  await X.page.cancelJoin();
  assert.deepEqual([(await st(X)).joining, (await st(X)).joinReason], ['rejected', 'cancel']);
  assert.equal(await X.storage.get('meta', 'welcomeHeld'), undefined);
  assert.ok(n.goneEndpoints.has(oldEp), '渡した宛先はすぐ使えなくなる');
  // 本物の招待で加わり直す時は、身元も替わる
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  assert.notEqual(await X.id(), oldId);
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  await sameState([a, X]);
});

await t('94 r を渡す相手は1つの招待で1組だけ: 鍵だけ・署名の鍵だけ・id だけを替えた物、断った後、頁とサービスワーカーが同時に受けた時も', async () => {
  const { n, a } = await familyWith(0);
  const M = await newDevice(n, 'M'); await M.page.ensureSubscription({ ask: true });
  const { sub, vapid } = await M.page._ensureSelf();
  const got = []; M.pushIn = async (w) => { if (w.t === 'reveal') got.push(w); };
  const ek = [await I.generateEcdh(), await I.generateEcdh()], sign = [await I.generateSignKey(), await I.generateSignKey()];
  const variants = [['aaaa1', 0, 0], ['aaaa1', 1, 0], ['aaaa1', 0, 1], ['bbbb2', 0, 0], ['bbbb2', 1, 1]];
  for (const order of [variants, [...variants].reverse()]) {
    got.length = 0;
    const qr = decodeQr((await a.page.createInvite()).qrText);
    const wires = await Promise.all(order.map(([id, e, g]) => craftJoin(qr, { id, ek: ek[e], sign: sign[g], sub, vapid })));
    const rs = await Promise.all(wires.flatMap((w) => [a.sw.receive(w), a.page.receive(w)]));
    for (const r of rs) await a.page.afterPush(r);
    await settle(n);
    const iv = (await a.storage.get('meta', 'invites'))[qr.nonce];
    const [id, e, g] = order[0];
    assert.deepEqual(iv.first, { id, ek: ek[e].pub, signPub: sign[g].pub });
    assert.ok(got.length >= 1);
    for (const w of got) { // 渡した物は全部、最初の1組の鍵でだけ開く
      const open = async (k) => P.openSigned({ groupId: qr.g, groupKey: await I.deriveKey(k.priv, k.pub, qr.ek, qr.nonce, 'tsunagu join v3') }, w);
      await open(ek[e]);
      await assert.rejects(open(ek[1 - e]));
    }
    await a.page.rejectJoin((await a.page.pendingJoins())[0].id); await settle(n);
    const k = got.length;
    T.ms += 60000;
    for (const w of wires) await a.pushIn(w);
    await a.page.sync(); await settle(n);
    assert.equal(got.length, k, '断った後は誰にも渡さない');
    T.ms += 3 * 60000;
  }
});

await t('95 受け入れ待ちの間の 100 通の申し込みで、控えは1件・返事は1通も出ない。先の人はそのまま加われる', async () => {
  const { n, a } = await familyWith(0);
  const X = await newDevice(n, 'D');
  const inv = await a.page.createInvite(), qr = decodeQr(inv.qrText);
  await X.page.joinWithQr(inv.qrText); await settle(n);
  const { sub, vapid } = await X.page._ensureSelf();
  const m = n.log.length;
  for (let i = 0; i < 100; i++) await a.pushIn(await craftJoin(qr, { id: 'flood' + i, ek: await I.generateEcdh(), sign: await I.generateSignKey(), sub, vapid }));
  await a.page.sync(); await settle(n);
  assert.equal(Object.keys((await a.storage.get('meta', 'invites'))[qr.nonce].joins).length, 1);
  assert.equal(n.log.slice(m).filter((l) => l.from === 'A').length, 0);
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  await sameState([a, X]);
});

await t('96 打ち込む数字: 全角・空白まじりも受ける。6桁に足りない物は数えない。違えば残りの回数だけ返り、開き直しても数え直さない。3回で招待は無効・相手へ伝わる', async () => {
  const { n, a } = await familyWith(0);
  const X = await newDevice(n, 'D');
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  let [p] = await a.page.pendingJoins();
  assert.equal(p.left, 3);
  for (const short of [undefined, '', '12345', '1234567', 'あいうえおか']) assert.deepEqual(await a.page.acceptJoin(p.id, short), { ok: false, left: 3, short: true });
  const code = (await digits(X)).replace(' ', '');
  const wrong = code === '000000' ? '000001' : '000000';
  assert.deepEqual(await a.page.acceptJoin(p.id, wrong), { ok: false, left: 2 });
  await a.page.onOpen(); await settle(n);
  assert.equal((await a.page.pendingJoins())[0].left, 2);
  const wide = [...code].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join('');
  assert.deepEqual(await a.page.acceptJoin(p.id, wide.slice(0, 3) + '　' + wide.slice(3)), { ok: true });
  await settle(n); await sayYes(n, X);
  await sameState([a, X]);
  const Y = await newDevice(n, 'E');
  await Y.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  [p] = await a.page.pendingJoins();
  const bad = (await digits(Y)).replace(' ', '') === '000000' ? '000001' : '000000';
  // 同時に押しても回数は1回ずつ減る
  const rs = await Promise.all([a.page.acceptJoin(p.id, bad), a.page.acceptJoin(p.id, bad), a.page.acceptJoin(p.id, bad)]);
  assert.deepEqual(rs.map((r) => r.left).sort(), [0, 1, 2]);
  await settle(n);
  await assert.rejects(a.page.acceptJoin(p.id, await digits(Y) || '123456'), /受け入れられません/, '無効になった後は正しい数字でも通らない');
  assert.deepEqual([(await st(Y)).joining, (await st(Y)).joinReason], ['rejected', 'code']);
  assert.equal(await grp(Y), undefined);
});

await t('97 ［はい］の前: 組の鍵・予定・端末・受け取り済み・時計を当てず、1通も出さない（最初の参加・入り直し）。入り直しで自分が書いた予定も出ない', async () => {
  for (const re of [false, true]) {
    const { n, a } = await familyWith(1);
    let X;
    await a.page.saveEvent(ev('A の予定', 3)); await settle(n);
    if (re) {
      X = (await joinFamily(n, a, 'D', '#335577')).X;
      await recreate(a, []); await settle(n);
      await X.page.saveEvent(ev('X が書いた予定', 6)); await settle(n);
      X.oldGroups.push(await grp(X));
      await X.page.rejoinWithQr((await a.page.createInvite()).qrText);
    } else {
      X = await newDevice(n, 'D');
      await X.page.joinWithQr((await a.page.createInvite()).qrText);
    }
    await settle(n);
    const look = async () => JSON.stringify([await grp(X), await X.storage.getAll('events'), await X.storage.getAll('members'), await X.storage.getAll('devices'), await X.storage.getAll('outbox'), await X.storage.get('meta', 'vec'), await X.storage.get('meta', 'peers'), await X.storage.get('meta', 'lwPending')]);
    const before = await look(), m = n.log.length;
    await accept(n, a, X, (await a.page.pendingJoins())[0].id, { yes: false });
    assert.equal((await st(X)).joining, 'confirm');
    assert.equal(X.results.at(-1).notification.title, '参加の返事が届きました');
    await X.page.onOpen(); await settle(n);
    assert.equal(await look(), before, '当てていない');
    assert.equal(n.log.slice(m).filter((l) => l.from === 'D').length, 0, '1通も出していない');
    // 待っている間に招く側で足した予定も、［はい］の後で届く
    await a.page.saveEvent(ev('待っている間の A の予定', 4)); await settle(n);
    T.ms += 3 * 3600000;
    await X.page.approveJoin(); await settle(n);
    assert.equal((await a.page.events(dayStr(6), dayStr(6))).length + (await a.page.events(dayStr(5), dayStr(5))).filter((e) => e.title === 'X が書いた予定').length, 0 + (re ? 1 : 0));
    await rounds(n, [a, X], 2);
    await sameState([a, X]);
    assert.equal(await X.page.isSetupDone(), true);
    await assert.rejects(X.page.approveJoin(), /確かめられません/, '二度目は何もしない');
  }
});

await t('98 期限: 受け入れの期限（20分）を過ぎたら r を渡さない・受け入れない。申し込みから 24 時間を過ぎたら［はい］を断り、置いてある物と鍵を消す', async () => {
  const { n, a } = await familyWith(0);
  const X = await newDevice(n, 'D');
  a.pageOpen = false;
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  assert.equal((await st(X)).joining, 'waiting', '招く側の頁が閉じている間は数字が出ない');
  const [p] = await a.page.pendingJoins();
  T.ms += 21 * 60000;
  a.pageOpen = true;
  const m = n.log.length;
  await a.page.onOpen(); await settle(n);
  assert.equal(reveals(n, m).length, 0);
  await assert.rejects(a.page.acceptJoin(p.id, '000000'), /受け入れられません/);
  // 開き直した頁が期限の内なら、数字が出る
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  await accept(n, a, X, (await a.page.pendingJoins())[0].id, { yes: false });
  T.ms += 24 * 3600000 + 1000;
  await assert.rejects(X.page.approveJoin(), /期限/);
  assert.equal((await st(X)).joining, 'expired');
  assert.equal(await X.storage.get('meta', 'welcomeHeld'), undefined);
  assert.equal((await X.storage.get('meta', 'join')).myEk, undefined);
  assert.equal(await grp(X), undefined);
});

await t('99 r が落ちた・招く側の頁が閉じていた時: 加わる側の送り直しか、招く側が開いた時に数字が出る。違う r は受けない（招待と食い違えば止める）', async () => {
  const { n, a } = await familyWith(0);
  const X = await newDevice(n, 'D');
  X.dropIncoming = true;
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  X.dropIncoming = false; X.dropped = [];
  assert.equal((await st(X)).joining, 'waiting');
  T.ms += 65000;
  await X.page.sync(); await settle(n);
  assert.equal((await st(X)).joining, 'code');
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  const Y = await newDevice(n, 'E');
  a.pageOpen = false;
  const inv = await a.page.createInvite(), qr = decodeQr(inv.qrText);
  await Y.page.joinWithQr(inv.qrText); await settle(n);
  a.pageOpen = true;
  await a.page.onOpen(); await settle(n);
  assert.equal((await st(Y)).joining, 'code');
  // 招く側の鍵で署名された、約束と違う r（招待と食い違う）
  const Z = await newDevice(n, 'F');
  const inv2 = await a.page.createInvite();
  await a.storage.update('meta', 'invites', (all) => { all[decodeQr(inv2.qrText).nonce].r = G.randomB64u(32); return all; });
  await Z.page.joinWithQr(inv2.qrText); await settle(n);
  assert.deepEqual([(await st(Z)).joining, (await st(Z)).joinReason, await digits(Z)], ['rejected', 'commit', null]);
  assert.ok(qr);
});

await t('100 前の版: v2 の招待は読まない。残っている v2 の招待と途中の参加は、頁を開く前（サービスワーカー）でも受けず、開いた時に閉じる', async () => {
  const { n, a } = await familyWith(0);
  const inv = await a.page.createInvite(), qr = decodeQr(inv.qrText);
  const X = await newDevice(n, 'D');
  const { c, ...rest } = qr;
  await assert.rejects(X.page.joinWithQr(enc64({ ...rest, v: 2 })), /招く側のむす日が古い版/);
  await assert.rejects(X.page.joinWithQr(enc64({ ...qr, v: 4 })), /この端末のむす日が古い版/);
  await assert.rejects(X.page.joinWithQr(enc64(rest)), /読み取れません/);
  await X.page.joinWithQr(inv.qrText); await settle(n);
  await a.storage.update('meta', 'invites', (all) => { const { r, first, ...old } = all[qr.nonce]; all[qr.nonce] = old; return all; });
  await X.storage.update('meta', 'join', ({ c: _c, qr: _q, ...j }) => ({ ...j, code: '123 456' }));
  const Y = await newDevice(n, 'E'); await Y.page.ensureSubscription({ ask: true });
  const ys = await Y.page._ensureSelf();
  assert.equal((await a.sw.receive(await craftJoin(qr, { id: 'yyyy1', ek: await I.generateEcdh(), sign: ys.signKey, sub: ys.sub, vapid: ys.vapid }))).ignored, 'oldinvite');
  await a.page.onOpen(); await X.page.onOpen(); await settle(n);
  assert.deepEqual(await a.page.pendingJoins(), []);
  assert.equal((await st(X)).joining, 'expired');
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  await sameState([a, X]);
});

await t('101 ［はい］の後の各書き込みで落ちても、開き直せば続きから加わり、名前と予定がそろう（最初の参加・入り直し）', async () => {
  for (const re of [false, true]) {
    for (let k = 0, done = false; !done; k++) {
      const { n, a } = await familyWith(0);
      let X;
      if (re) {
        X = (await joinFamily(n, a, 'D', '#335577')).X;
        await recreate(a, []); await settle(n);
        await X.page.saveEvent(ev('X が書いた予定', 6)); await settle(n);
        X.oldGroups.push(await grp(X));
        await X.page.rejoinWithQr((await a.page.createInvite()).qrText);
      } else {
        X = await newDevice(n, 'D');
        await X.page.joinWithQr((await a.page.createInvite()).qrText);
      }
      await settle(n);
      await a.page.saveEvent(ev('A の予定', 3)); await settle(n);
      await accept(n, a, X, (await a.page.pendingJoins())[0].id, { yes: false });
      let c = 0;
      X.fault = () => c++ === k;
      await X.page.approveJoin().catch(() => {});
      await settle(n);
      done = X.fault !== null; X.fault = null; // k 回目の書き込みが無かった＝全部試した
      T.ms += 6 * 60000;
      await X.page.onOpen(); await settle(n);
      assert.equal(await sayYes(n, X), k === 0, `${k}: 押し直しが要るのは、押した印を書く前に落ちた時だけ`);
      await rounds(n, [a, X], 2);
      assert.equal((await st(X)).joining, null, `${re ? '入り直し' : '最初'}・${k} 回目で落ちた後`);
      assert.equal(await X.page.isSetupDone(), true);
      assert.equal(await X.storage.get('meta', 'welcomeHeld'), undefined);
      assert.ok((await a.page.members()).some((m) => m.name === 'D'), `${k}: 名前が届く`);
      if (re) assert.equal((await a.page.events('2026-01-01', '2028-12-31')).filter((e) => e.title === 'X が書いた予定').length, 1, `${k}: 持ち越し`);
      await sameState([a, X]);
      if (k > 80) throw new Error('終わらない');
    }
  }
});

await t('102 2台だけのグループ: ［はい］が遅れても、招く側の宛先の作り直しの後に互いに届く。断られた後に自分のグループを作る時は身元を替える', async () => {
  const { n, a } = await familyWith(0);
  const X = await newDevice(n, 'D');
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  const vp = (await a.page._ensureSelf()).vapid.pub;
  await accept(n, a, X, (await a.page.pendingJoins())[0].id, { yes: false });
  T.ms += 23.9 * 3600000;
  await a.page.onOpen(); await settle(n);
  assert.equal((await a.page._ensureSelf()).vapid.pub, vp, '［はい］を待つ間は替えない');
  await X.page.approveJoin(); await settle(n);
  assert.notEqual((await a.page._ensureSelf()).vapid.pub, vp);
  await X.page.saveEvent(ev('X から', 4)); await a.page.saveEvent(ev('A から', 5)); await settle(n);
  await sameState([a, X]);
  const Y = await newDevice(n, 'E');
  await Y.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  await a.page.rejectJoin((await a.page.pendingJoins())[0].id); await settle(n);
  const id = await Y.id();
  await Y.page.completeSetup({ name: 'E', color: '#445566' });
  assert.notEqual(await Y.id(), id);
  await joinFamily(n, Y, 'F', '#2d7a35');
});

await t('103 前に読んだ別の招待の相手は、加わった後の端末の一覧にも送り先にも残らない（やめた・断られた・期限切れ・数字待ちのまま読み直した）', async () => {
  for (const how of ['やめた', '断られた', '期限切れ', '読み直した']) {
    const { n, a } = await familyWith(0);
    const M = await createFamily(n, 'M', '#000000');              // 別のグループの招待を先に読む
    const X = await newDevice(n, 'D');
    await X.page.joinWithQr((await M.page.createInvite()).qrText); await settle(n);
    if (how === 'やめた') { await accept(n, M, X, (await M.page.pendingJoins())[0].id, { yes: false }); await X.page.cancelJoin(); }
    if (how === '断られた') { await M.page.rejectJoin((await M.page.pendingJoins())[0].id); await settle(n); }
    if (how === '期限切れ') { T.ms += 25 * 3600000; await X.page.onOpen(); await settle(n); }
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    await accept(n, a, X, (await a.page.pendingJoins())[0].id);
    assert.deepEqual((await X.storage.getAll('devices')).map((d) => d.id).sort(), [await a.id(), await X.id()].sort(), how);
    assert.ok(!Object.keys((await X.storage.get('meta', 'peers')) || {}).includes(await M.id()));
    const m = n.log.length;
    await X.page.saveEvent(ev('本物のグループの予定', 4)); await settle(n);
    assert.equal(n.log.slice(m).filter((l) => l.to === 'M').length, 0, how + ': M へ送らない');
    await sameState([a, X]);
  }
});

await t('104 前の版の申し込みは、開いた時の片付けより前に画面が読んでも、出さない・受け入れない・数字も出さない', async () => {
  const { n, a } = await familyWith(0);
  const X = await newDevice(n, 'D');
  const inv = await a.page.createInvite(), { nonce } = decodeQr(inv.qrText);
  await X.page.joinWithQr(inv.qrText); await settle(n);
  const [p] = await a.page.pendingJoins();
  const code = await digits(X);
  await a.storage.update('meta', 'invites', (all) => { const { r, first, ...old } = all[nonce]; all[nonce] = old; return all; });
  await X.storage.update('meta', 'join', ({ c, qr, ...j }) => j);
  assert.deepEqual(await a.page.pendingJoins(), []);
  await assert.rejects(a.page.acceptJoin(p.id, code), /受け入れられません/);
  assert.equal((await a.page.devices()).length, 1);
  assert.deepEqual([(await st(X)).joining, await digits(X)], ['expired', null]);
});

await t('105 受け入れの各書き込みで招く側が落ちても、開き直せば続きをして、加わる側は加われる（読み直した端末の前の記録も外れる）', async () => {
  for (let k = 0, done = false; !done; k++) {
    const { n, a } = await familyWith(1);
    const X = await newDevice(n, 'D');
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    await acceptButLose(n, a, X);
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    const [p] = await a.page.pendingJoins(), code = await digits(X);
    let c = 0;
    a.fault = () => c++ === k;
    await a.page.acceptJoin(p.id, code).catch(() => {});
    await settle(n);
    done = a.fault !== null; a.fault = null;
    T.ms += 2 * 60000;
    await a.page.onOpen(); await settle(n);
    if ((await a.page.pendingJoins()).length) { assert.equal(k, 0, '受け入れを書く前に落ちた時だけ、もう一度打つ'); await a.page.acceptJoin(p.id, code); await settle(n); }
    assert.equal((await st(X)).joining, 'confirm', `${k} 回目で落ちた後に返事が届く`);
    await sayYes(n, X);
    await rounds(n, [a, X], 2);
    assert.equal((await a.page.devices()).length, 3, `${k}: 一覧に二重に残らない`);
    await sameState([a, X]);
    if (k > 80) throw new Error('終わらない');
  }
});

await t('106 別の招待への断りが確かめの途中で遅れても、読み直した新しい申し込みは断られない。待っている間に宛先や名前が替わっても、新しい方で加わる', async () => {
  const { n, a } = await familyWith(0);
  const X = await newDevice(n, 'D');
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  X.dropIncoming = true;
  await a.page.rejectJoin((await a.page.pendingJoins())[0].id); await settle(n);
  X.dropIncoming = false;
  const [late] = X.dropped.splice(0);
  const pz = pauseAt(X, (op, s, k) => op === 'update' && s === 'meta' && k === 'join');
  const slow = X.sw.receive(late);
  await pz.hit;
  const qr = (await a.page.createInvite()).qrText;
  const again = X.page.joinWithQr(qr);
  while (((await X.storage.get('meta', 'join')) || {}).nonce !== decodeQr(qr).nonce) await ticks(1);
  pz.resume(); await slow; await again; await settle(n);
  assert.equal((await st(X)).joining, 'code');
  // 待っている間に購読が失効して宛先が替わった・名前を直した
  await X.page.saveMember({ name: '直した名前', color: '#8a5a12', isMe: true });
  n.routes.delete(X.sub.endpoint); n.goneEndpoints.add(X.sub.endpoint); X.sub = null;
  T.ms += 2 * 60000;
  await X.page.onOpen(); await settle(n);
  await accept(n, a, X, (await a.page.pendingJoins())[0].id);
  assert.equal((await st(X)).joining, null);
  assert.ok((await a.page.members()).some((m) => m.name === '直した名前' && m.color === '#8a5a12'));
  await sameState([a, X]);
});

await t('107 1台目が加わった直後（宛先の作り直しの途中）に次の招待を作っても、その QR で加われる', async () => {
  const { n, a } = await familyWith(0);
  const X = await newDevice(n, 'D'), Y = await newDevice(n, 'E');
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  await accept(n, a, X, (await a.page.pendingJoins())[0].id, { yes: false });
  let go; a.subscribeGate = new Promise((r) => { go = r; });
  const yes = X.page.approveJoin();
  await ticks(); await ticks();
  const inv = a.page.createInvite();
  await ticks();
  a.subscribeGate = null; go();
  const qr = (await inv).qrText; await yes; await settle(n);
  await Y.page.joinWithQr(qr); await settle(n);
  await accept(n, a, Y, (await a.page.pendingJoins())[0].id);
  await sameState([a, X, Y]);
});

await t('108 通知を受け取れない端末は、申し込む前に断る（入り直しではグループも予定もそのまま）。数字が出ないまま期限を過ぎたら、待たせず期限切れにする', async () => {
  const { n, a } = await familyWith(0);
  const X = await newDevice(n, 'D');
  X.subscribed = false;
  const m = n.log.length;
  await assert.rejects(X.page.joinWithQr((await a.page.createInvite()).qrText), (e) => e.code === 'no-notify' && /通知を許可/.test(e.message));
  assert.deepEqual([(await st(X)).joining, n.log.length], [null, m]);
  X.subscribed = true;
  await joinFamily(n, a, 'E', '#2d7a35').then(async ({ X: Y }) => {
    await recreate(a, []); await settle(n);
    const g = await grp(Y);
    Y.subscribed = false;
    await assert.rejects(Y.page.rejoinWithQr((await a.page.createInvite()).qrText), /通知を許可/);
    assert.deepEqual(await grp(Y), g);
    Y.subscribed = true;
  });
  a.pageOpen = false;                                             // 招く側が開かないまま
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  T.ms += 19 * 60000;
  assert.equal((await st(X)).joining, 'waiting');
  T.ms += 2 * 60000;
  assert.equal((await st(X)).joining, 'expired');
  await X.page.onOpen(); await settle(n);
  assert.equal((await X.storage.get('meta', 'join')).myEk, undefined);
  a.pageOpen = true;
});

await t('109 受け入れた相手が加わるのをやめても、招く側は「届かなくなった」と言わない', async () => {
  const { n, a } = await familyWith(0);
  const X = await newDevice(n, 'D');
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  await accept(n, a, X, (await a.page.pendingJoins())[0].id, { yes: false });
  await X.page.cancelJoin();
  for (let i = 0; i < 3; i++) { T.ms += 7 * 3600000; await a.page.sync({ force: true }); await settle(n); }
  assert.equal((await st(a)).maybeStranded, false);
});

await t('110 新しい端末が加わると、ほかの端末に普通の通知が出る（予定の通知を切っていても）。招いた端末は、署名で確かめた送り手で出す＝名乗りでは替わらない。宛先の作り直しでは鳴らない', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  await b.page.setSettings({ notify: { familyChange: false } });
  const heard = (d) => d.results.filter((r) => r.newDevices).map((r) => r.notification);
  assert.equal(heard(b).length, 1, 'C が加わった時の1回');
  const { X } = await joinFamily(n, a, 'D', '#335577');
  await rounds(n, [a, b, c, X], 2);
  assert.equal(heard(b).length, 2);
  assert.equal(heard(c).length, 1);
  assert.equal(heard(b)[1].silent, false);
  assert.match(heard(b)[1].body, /^Aさんの端末からの招待です。/);
  assert.equal(heard(a).length + heard(X).length, 0, '招いた端末・加わった端末には出ない');
  // B が手先の端末を、A が招いた事にして足す
  const bId = await b.id(), aId = await a.id(), ps = await I.generateSignKey(), bs = await b.page._ensureSelf();
  await forgeTo(n, b, c, 'dev', { id: 'puppet1', memberId: 'm-x', name: '手先', kind: 'pc', sub: bs.sub, vapid: bs.vapid, signPub: ps.pub, removed: false, hlc: H.format(T.ms, 0, bId), dev: bId, invitedBy: aId, invitedAt: new Date(T.ms).toISOString() });
  assert.equal(heard(c).length, 2);
  assert.match(heard(c)[1].body, /^Bさんの端末からの招待です。/);
  assert.equal((await c.page.devices()).find((d) => d.id === 'puppet1').invitedBy, bId);
  // 書いた端末を偽った時は、名前を出さない
  await forgeTo(n, b, c, 'dev', { id: 'puppet2', memberId: 'm-x', name: '手先2', kind: 'pc', sub: bs.sub, vapid: bs.vapid, signPub: ps.pub, removed: false, hlc: H.format(T.ms, 0, aId), dev: aId, invitedBy: aId });
  assert.doesNotMatch(heard(c)[2].body, /招待です/);
  assert.equal((await c.page.devices()).find((d) => d.id === 'puppet2').invitedBy, null, '一覧にも偽の名前を出さない');
  // addedBy は手元だけの欄（ほかの端末へ送らない）
  assert.ok((await c.storage.get('devices', 'puppet1')).addedBy);
  const { X: Y } = await joinFamily(n, c, 'E', '#2d7a35');
  assert.equal((await Y.storage.get('devices', 'puppet1')).addedBy, undefined);
});

await t('111 消した予定は、昔の包みをもう一度送られても戻らない（消した印を片付ける前も後も）。56 日まで遅れた正しい変更は届く', async () => {
  const { n, a, rest: [b] } = await familyWith(1);
  const kept = [];
  n.gate = async (e) => { if (e.from === 'A' && e.kind === 'ev') kept.push(e.wrapper); return undefined; };
  const e1 = await a.page.saveEvent(ev('後で消す予定', 3)); await settle(n);
  n.gate = null;
  T.ms += 60000;
  await a.page.deleteEvent(e1.id); await settle(n);
  const gone = async () => ((await b.storage.get('events', e1.id)) || { deleted: true }).deleted;
  for (const days of [31, 28, 20]) {
    T.ms += days * DAY;
    await rounds(n, [a, b], 3);
    await b.sw.receive(kept[0]);
    assert.equal(await gone(), true, `さらに ${days} 日後`);
  }
  assert.equal(await b.storage.get('events', e1.id), undefined, '消した印は片付いている');
  n.hold = [];
  await a.page.saveEvent(ev('遅れて届く予定', 80)); await a.page.idle();
  T.ms += 56 * DAY;
  await n.release(); await settle(n);
  assert.equal((await b.storage.getAll('events')).filter((e) => e.title === '遅れて届く予定').length, 1);
});

// ---------- 1.0.20: 監査の直し（配り直し・写しの番号・取り込み・断り・応答の無い端末・送り直しの間・新しい端末の知らせ・長さの上限） ----------
/** 端末 x が知っている y の宛先が、y の今の宛先と同じか */
const knowsSub = async (x, y) => (await x.storage.get('devices', await y.id())).sub.endpoint === y.sub.endpoint;

await t('112 宛先を作り直した後、配り終える前に閉じても、次の起動で配り直す（VAPID の露出の印は配り終えるまで下ろさない）', async () => {
  const { n, a, rest: [b] } = await familyWith(1);
  const aId = await a.id();
  await a.page.createInvite();
  T.ms += 21 * 60000;
  a.fault = (op, s, k) => op === 'update' && s === 'devices' && k === aId;
  await a.page.sync().catch(() => {}); await settle(n);
  assert.equal(a.fault, null, '配る所で落ちた');
  assert.equal(await knowsSub(b, a), false);
  assert.equal(await a.storage.get('meta', 'vapidExposed'), true, '配り終えていないので露出の印は残る');
  await a.page.onOpen(); await settle(n);
  assert.ok(await knowsSub(b, a), 'B は新しい宛先を知った');
  assert.equal(await a.storage.get('meta', 'vapidExposed'), false);
  await b.page.saveEvent(ev('作り直した後に届くはず', 3)); await settle(n);
  assert.equal((await a.page.events(dayStr(3), dayStr(3))).length, 1);
});

await t('112 続き: ブラウザが購読を作り直した時も、配り終える前に閉じたら次の起動で配り直す（記録を書く前・書いた後で控えに積む前の両方）', async () => {
  const { n, a, rest: [b] } = await familyWith(1);
  const aId = await a.id();
  for (const [label, fault] of [
    ['記録を書く前', (op, s, k) => op === 'update' && s === 'devices' && k === aId],
    ['記録を書いた後・控えに積む前', (op, s, k) => s === 'meta' && k === 'seq'],
  ]) {
    T.ms += 11 * 60000;
    expireSub(n, a); a.sub = null;
    a.fault = fault;
    await a.page.onOpen().catch(() => {}); await settle(n);
    assert.equal(a.fault, null, label + ': 落ちた');
    assert.equal(await knowsSub(b, a), false, label);
    await a.page.onOpen(); await settle(n);
    assert.ok(await knowsSub(b, a), label + ': 次の起動で配り直した');
    const { hlc } = await a.storage.get('devices', aId);
    T.ms += 11 * 60000;
    await a.page.onOpen(); await settle(n);
    assert.equal((await a.storage.get('devices', aId)).hlc, hlc, label + ': 配り直しは繰り返さない');
  }
});

await t('113 先の時刻で保留している予定は、写し（welcome）にも入る＝受け手に番号だけ進んで中身が欠けない。外した端末の保留は入れない', async () => {
  const { n, a, rest: [b] } = await familyWith(1);
  a.offset = 3 * DAY;
  const fut = await a.page.saveEvent(ev('先の時刻の予定', 10)); await settle(n);
  a.offset = 0;
  assert.equal((await st(b)).heldCount, 1);
  const { X: c } = await joinFamily(n, b, 'C', '#2d7a35');
  assert.equal(await c.storage.get('events', fut.id), undefined, '受け手も時刻が追いつくまで保留');
  assert.equal((await st(c)).heldCount, 1);
  await rounds(n, [a, b, c], 2);
  T.ms += 3 * DAY;
  await rounds(n, [a, b, c], 3);
  assert.ok(await c.storage.get('events', fut.id), 'C にも入った');
  await sameState([a, b, c]);
  // 写しで受けた保留は、送り手を外した後の写しには入れない
  a.offset = 6 * DAY;
  await a.page.saveEvent(ev('送り手が外される先の予定', 20)); await settle(n);
  a.offset = 0;
  const { X: d } = await joinFamily(n, b, 'D', '#335577');
  assert.equal((await st(d)).heldCount, 1);
  await c.page.removeDevice(await b.id()); await settle(n);
  const { X: e } = await joinFamily(n, d, 'E', '#2d7a99');
  assert.equal((await st(e)).heldCount, 0);
});

await t('114 写し（welcome）を組んでいる間に届いた予定も欠けない', async () => {
  const { n, a, rest: [b] } = await familyWith(1);
  const c = await newDevice(n, 'C');
  await c.page.joinWithQr((await b.page.createInvite()).qrText); await settle(n);
  const getAll = b.storage.getAll;
  let armed = true, mid = null;
  b.storage.getAll = async (s) => {
    const r = await getAll(s);
    if (s === 'events' && armed) { armed = false; mid = await a.page.saveEvent(ev('組み立て中に届く', 6)); await a.page.idle(); }
    return r;
  };
  await accept(n, b, c, (await b.page.pendingJoins())[0].id);
  assert.ok(mid, '写しの組み立て中に A が足した');
  assert.ok(await b.storage.get('events', mid.id));
  await rounds(n, [a, b, c], 3);
  assert.ok(await c.storage.get('events', mid.id), 'C にも届く');
});

await t('115 読み込み・写しの橋が、書いた後・控えを積む前に閉じても、次の起動か次の回で家族へ送る', async () => {
  const { n, a, rest: [b] } = await familyWith(1);
  const has = async (id) => !!(await b.storage.get('events', id));
  const one = (id, title) => ({ id, title, allDay: true, start: dayStr(3), end: dayStr(3) });
  const beforeSeq = (op, s, k) => op === 'update' && s === 'meta' && k === 'seq';
  a.fault = beforeSeq;
  await assert.rejects(a.page.importFile(mirrorFile([one('imp-1', '読み込み')])), /落ちた/);
  await settle(n);
  assert.equal(await has('imp-1'), false);
  await a.page.sync(); await settle(n);
  assert.ok(await has('imp-1'), '読み込みは次の起動で送る');
  // 2件のうち1件だけ書いて閉じた
  a.fault = (op, s, k) => op === 'update' && s === 'events' && k === 'imp-3';
  await assert.rejects(a.page.importFile(mirrorFile([one('imp-2', '一つ目'), one('imp-3', '二つ目')])), /落ちた/);
  await a.page.onOpen(); await settle(n);
  assert.ok(await has('imp-2'), '書けた分は送る');
  // 写しの橋: やり直しは「同じ」で飛ばすが、送る
  const file = mirrorFile([one('pi5-1', '写しの予定')]);
  a.fault = beforeSeq;
  await assert.rejects(a.page.mirrorImport(file, { prefix: 'pi5-' }), /落ちた/);
  const r = await a.page.mirrorImport(file, { prefix: 'pi5-' }); await settle(n);
  assert.equal(r.unchanged, 1);
  assert.equal(r.sent, true);
  assert.ok(await has('pi5-1'), '写しの橋は次の回で送る');
  const since = n.log.length;
  assert.equal((await a.page.mirrorImport(file, { prefix: 'pi5-' })).sent, false, '送り終えた物は繰り返さない');
  await settle(n);
  assert.equal(n.log.slice(since).filter((l) => l.kind === 'snap').length, 0);
});

await t('116 招く側が期限内に数字を打たない: 申し込みを閉じる時に「断り（期限切れ）」を1通送り、加わる側はすぐ期限切れになる。送れなかった時は次の同期で送る', async () => {
  const { n, a } = await familyWith(0);
  for (const lost of [false, true]) {
    const X = await newDevice(n, lost ? 'E' : 'D');
    await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
    assert.equal((await st(X)).joining, 'code');
    T.ms += 21 * 60000;
    if (lost) n.gate = async (e) => (e.kind === 'reject' ? { ok: false, status: 500 } : undefined);
    const since = n.log.length;
    await a.page.sync(); await settle(n);
    assert.deepEqual(n.log.slice(since).filter((l) => l.to === X.name).map((l) => l.kind), ['reject']);
    if (lost) {
      assert.equal((await st(X)).joining, 'code');
      n.gate = null;
      T.ms += 2 * 60000;
      await a.page.sync(); await settle(n);
    }
    assert.equal((await st(X)).joining, 'expired');
    assert.match(X.results.at(-1).notification.title, /期限/);
    const after = n.log.length;
    await a.page.sync({ force: true }); await settle(n);
    assert.equal(n.log.slice(after).filter((l) => l.kind === 'reject').length, 0, '断りは繰り返さない');
  }
});

await t('117 90日何も応答の無い端末は自動で外さない（応答の無い日数の印だけ）。送り直しは止め、確かめ合いは1日1回まで。戻って来たら印が消えて間の予定が届く', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const cId = await c.id();
  const seen = async (d) => (await d.page.devices()).find((x) => x.id === cId);
  c.dropIncoming = true; c.pageOpen = false;
  const titles = [];
  for (let day = 0; day < 93; day += 3) {
    T.ms += 3 * DAY;
    await a.page.saveEvent(ev('不在中 ' + day, 1)); titles.push('不在中 ' + day);
    await rounds(n, [a, b], 2);
  }
  for (const d of [a, b]) {
    const x = await seen(d);
    assert.ok(x, d.name + ': 90 日応答が無くても外さない');
    assert.ok(x.silentDays >= 90, d.name + ': 印 ' + x.silentDays);
    const others = (await d.page.devices()).filter((y) => y.id !== cId);
    assert.ok(others.every((y) => y.silentDays === undefined), d.name + ': ほかの端末と自分には付けない');
  }
  const since = n.log.length;
  for (let h = 0; h < 24; h++) { T.ms += 3600000; await a.page.sync(); await b.page.sync(); await settle(n); }
  for (const from of ['A', 'B']) {
    const kinds = n.log.slice(since).filter((l) => l.from === from && l.to === 'C').map((l) => l.kind);
    assert.ok(kinds.length <= 1 && kinds.every((k) => k === 'ping'), from + ' → C: ' + kinds);
  }
  // 戻って来る: C が頁を開く
  c.dropIncoming = false; c.pageOpen = true;
  await c.page.onOpen(); await settle(n);
  await rounds(n, [a, b, c], 2);
  assert.equal((await seen(a)).silentDays, undefined, '印が消える');
  await sameState([a, b, c]);
  assert.equal((await c.page.events(dayStr(-93), dayStr(9))).filter((e) => titles.includes(e.title)).length, titles.length, '間の予定が届いた');
});

await t('117 続き: 応答の無い端末の宛先が無い（410）ままでも、maybeStranded は立てない（外さなくなっても誤報を続けない）', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  c.gone = true; c.pageOpen = false;
  await a.page.saveEvent(ev('届かない', 1)); await settle(n);
  T.ms += DAY; await rounds(n, [a, b], 2);
  assert.equal((await st(a)).maybeStranded, true, '90 日までは今までどおり');
  T.ms += 92 * DAY; await rounds(n, [a, b], 3);
  assert.equal((await st(a)).maybeStranded, false);
});

await t('118 受け取るだけで頁を開かない端末へは、定期の同期の送り直しの間を広げる（24時間に送る通数の上限）', async () => {
  const { n, a, rest: [b] } = await familyWith(1);
  b.pageOpen = false;
  for (let i = 0; i < 30; i++) await a.page.saveEvent(ev('予定 ' + i, 1 + (i % 9)));
  await settle(n);
  const hours = async (k) => {
    const since = n.log.length;
    for (let h = 0; h < k; h++) { T.ms += 3600000; await a.page.sync(); await settle(n); }
    const sent = n.log.slice(since).filter((l) => l.to === 'B0');
    return { ping: sent.filter((l) => l.kind === 'ping').length, rest: sent.filter((l) => l.kind !== 'ping').length };
  };
  const first = await hours(24);
  assert.ok(first.rest <= 100 && first.ping <= 5, '最初の 24 時間: 送り直し ' + first.rest + ' 通・確かめ合い ' + first.ping + ' 通');
  const later = await hours(72);
  assert.ok(later.rest <= 3 * 20 && later.ping <= 3, 'その後は 1 日 1 回まで（3 日で）: 送り直し ' + later.rest + ' 通・確かめ合い ' + later.ping + ' 通');
  // 送れなかった物は、間を待たずに次の同期で送る
  a.netDown = true;
  const off = await a.page.saveEvent(ev('圏外で足した', 2)); await settle(n);
  a.netDown = false;
  await a.page.sync(); await settle(n);
  assert.ok(await b.storage.get('events', off.id), '送れなかった物はすぐ');
});

await t('119 長く圏外だった端末が戻った時は、間を待たずに追いつく（送る側の頁が開いていても・閉じていても）', async () => {
  for (const pageOpen of [true, false]) {
    const { n, a, rest: [b] } = await familyWith(1);
    b.dropIncoming = true; b.pageOpen = false; b.netDown = true;
    for (let d = 0; d < 5; d++) {
      await a.page.saveEvent(ev('圏外の間 ' + d, 1 + d));
      for (let h = 0; h < 24; h++) { T.ms += 3600000; await a.page.sync(); await settle(n); }
    }
    b.dropIncoming = false; b.pageOpen = true; b.netDown = false;
    a.pageOpen = pageOpen;
    await b.page.onOpen(); await settle(n);
    if (!pageOpen) { T.ms += 11 * 60000; a.pageOpen = true; await a.page.sync(); await settle(n); } // 頁が閉じていた間の便りは、次の定期の同期で（今の静かな間 10 分のあと）
    await sameState([a, b]);
  }
});

await t('120 先の時刻で保留していた端末の記録が、頁の定期の同期で一覧に入る時も「新しい端末」の知らせを1回だけ出す', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const bs = await b.page._ensureSelf(), bId = await b.id(), ps = await I.generateSignKey();
  await forgeTo(n, b, c, 'dev', { id: 'puppet1', memberId: 'm-x', name: '手先', kind: 'pc', sub: bs.sub, vapid: bs.vapid, signPub: ps.pub, removed: false, hlc: H.format(T.ms + 2 * DAY, 0, bId), dev: bId });
  assert.equal((await st(c)).heldCount, 1);
  const heard = () => c.results.filter((r) => r.newDevices).length + c.notified.length;
  const before = heard();
  T.ms += 1.5 * DAY;
  await c.page.sync(); await settle(n);
  assert.ok((await c.page.devices()).some((d) => d.id === 'puppet1'), '一覧に入った');
  assert.equal(heard(), before + 1);
  assert.equal(c.notified.at(-1).title, '新しい端末がグループに加わりました');
  assert.equal(c.notified.at(-1).silent, false);
  await rounds(n, [a, b, c], 2);
  assert.equal(heard(), before + 1, '二重には出さない');
});

await t('121 受け取る記録の長さと形の上限: 今までの正しい記録（長い取り込みの id・時差つきの時刻・長い除外の並び）はそのまま・大きすぎる物は切るか断る', async () => {
  const { net: n, A: a, B: b } = await threeFamily();
  const hlc = () => H.format(++T.ms, 0, 'f');
  const me = (await a.me()).id;
  const base = { title: '予定', allDay: false, start: '2027-01-10T10:00', end: '2027-01-10T11:00', members: [me], reminders: [], updatedBy: me, deleted: false };
  const longId = 'pi5-' + 'x'.repeat(1020);
  const exclude = Array.from({ length: 5000 }, (_, i) => C0.addDaysIso('2027-01-01', i));
  const good = { ...base, id: longId, start: '2027-01-10T10:00:00.000+09:00', end: '2027-01-10T11:00:00.000+09:00', repeat: { freq: 'daily', interval: 1 }, exclude, hlc: hlc() };
  await forgeTo(n, a, b, 'ev', good);
  const got = await b.storage.get('events', longId);
  assert.ok(got, '長い id の記録を断らない');
  for (const k of ['start', 'end', 'members', 'updatedBy']) assert.deepEqual(got[k], good[k], k);
  assert.equal(got.exclude.length, 5000);
  const ov = longId + '~2027-01-11';
  await forgeTo(n, a, b, 'ev', { ...base, id: ov, of: longId, occ: '2027-01-11', hlc: hlc() });
  assert.equal((await b.storage.get('events', ov)).of, longId, 'この日だけの記録も');
  await forgeTo(n, a, b, 'ev', { ...base, id: 'y'.repeat(5000), hlc: hlc() });
  assert.equal(await b.storage.get('events', 'y'.repeat(5000)), undefined, '長すぎる id は断る');
  await forgeTo(n, a, b, 'ev', { ...base, id: 'ev-big', start: 'z'.repeat(1000), end: 'z'.repeat(1000), members: [me, 'm'.repeat(5000)], updatedBy: 'u'.repeat(5000), exclude: ['e'.repeat(500), '2027-01-02'], hlc: hlc() });
  const big = await b.storage.get('events', 'ev-big');
  assert.ok(big.start.length <= 64 && big.end.length <= 64, '時刻は切る');
  assert.deepEqual(big.members, [me]);
  assert.equal(big.updatedBy, '');
  assert.deepEqual(big.exclude, ['2027-01-02']);
  const bs = await a.page._ensureSelf(), ps = await I.generateSignKey();
  const dev = (id, name) => ({ id, memberId: 'm-x', name, kind: 'pc', sub: bs.sub, vapid: bs.vapid, signPub: ps.pub, removed: false, hlc: hlc(), dev: bs.deviceId });
  for (const id of ['Bad ID!', 'a'.repeat(33), 'abc']) {
    await forgeTo(n, a, b, 'dev', dev(id, 'x'));
    assert.equal(await b.storage.get('devices', id), undefined, '端末の id の形: ' + id.slice(0, 10));
  }
  await forgeTo(n, a, b, 'dev', dev('abcd', 'な'.repeat(5000)));
  assert.equal((await b.storage.get('devices', 'abcd')).name.length, 1000, '端末の名前は切る');
});

await t('122 入り直しの写しに保留（先の時刻）の版しか無い予定は、蔵へ直に書かず保留にする（自分で書いていない手元の版は残さない）', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const x = await a.page.saveEvent(ev('元の版', 3)); await settle(n);
  const old = await c.storage.get('events', x.id);
  await recreate(b, [await a.id()]); await settle(n);
  const { lw, author, conflict, ...rec } = old;
  const far = { ...rec, title: '先の版', hlc: H.format(T.ms + 30 * DAY, 0, old.dev) };
  await b.storage.del('events', x.id);
  await b.storage.put('meta', 'held', { ['events:' + x.id]: { store: 'events', rec: far, from: null } });
  await rejoin(n, b, c);
  assert.equal(await c.storage.get('events', x.id), undefined);
  assert.equal((await st(c)).heldCount, 1);
  T.ms += 31 * DAY; await rounds(n, [b, c], 2);
  assert.equal((await c.storage.get('events', x.id)).title, '先の版');
});

// ---------- 1.0.20: 外した端末が戻る道・入り直しの途中でやめた時・期限切れの後の予定・保留の送り手 ----------
const titleOf = async (d, id) => ((await d.storage.get('events', id)) || {}).title;
const liveDevs = async (d) => (await d.page.devices()).map((x) => x.id).sort();

await t('123 外すと本人へも「外された」記録を1回だけ送る（番号の表は付けず本人の記録だけ）。本人は removedSelf になり、QR を読むだけで戻れる', async () => {
  for (const door of ['rejoinWithQr', 'joinWithQr']) {
    const { n, a, rest: [b] } = await familyWith(1);
    const bId = await b.id();
    const g = await grp(a);
    const since = n.log.length;
    await a.page.removeDevice(bId); await settle(n);
    const told = n.log.slice(since).filter((l) => l.to === 'B0');
    assert.equal(told.length, 1, '本人へ1通');
    const envp = JSON.parse((await G.open(g, told[0].wrapper)).e);
    assert.deepEqual(envp.vec, {}, '番号の表は付けない');
    assert.equal(envp.seq, 0);
    assert.equal(envp.body.id, bId, '中身は本人の記録だけ');
    assert.equal((await st(b)).removedSelf, true);
    assert.equal((await st(a)).removedSelf, false);
    const later = n.log.length;
    await rounds(n, [a, b], 2);
    assert.equal(n.log.slice(later).filter((l) => l.to === 'B0' || l.from === 'B0').length, 0, 'その後は送り合わない');
    const q = (await a.page.createInvite()).qrText;
    b.oldGroups.push(g);
    await b.page[door](q); await settle(n);
    const [pend] = await a.page.pendingJoins();
    assert.ok(pend, door + ': 招く側に申し込み（数字の確かめは今までどおり）');
    await accept(n, a, b, pend.id);
    await rounds(n, [a, b], 2);
    assert.equal((await st(b)).removedSelf, false);
    assert.notEqual(await b.id(), bId, '新しい身元');
    assert.deepEqual(await liveDevs(a), await liveDevs(b));
    assert.equal((await liveDevs(a)).length, 2);
    const e = await b.page.saveEvent(ev('戻った後', 2)); await settle(n);
    assert.equal(await titleOf(a, e.id), '戻った後');
  }
});

await t('124 知らせが届かなかった端末も、「入り直す」で今のグループの QR を読めば戻れる（最初の設定の口は今の文のまま）', async () => {
  const { n, a, rest: [b] } = await familyWith(1);
  b.dropIncoming = true;
  await a.page.removeDevice(await b.id()); await settle(n);
  b.dropIncoming = false; b.dropped = [];
  assert.equal((await st(b)).removedSelf, false);
  const q = (await a.page.createInvite()).qrText;
  await assert.rejects(b.page.joinWithQr(q), /すでにグループに入っています/);
  await rejoin(n, a, b, { qrText: q });
  await rounds(n, [a, b], 2);
  assert.deepEqual(await liveDevs(a), await liveDevs(b));
  assert.equal((await liveDevs(a)).length, 2);
});

await t('125 外していない端末が今のグループへ入り直しても、前の身元は一覧から外れる（同じ端末が2つ並ばない）。予定は残る', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const e = await b.page.saveEvent(ev('B の予定', 3)); await settle(n);
  const oldId = await b.id();
  await rejoin(n, a, b);
  await rounds(n, [a, b, c], 3);
  for (const d of [a, b, c]) {
    assert.equal((await liveDevs(d)).length, 3, d.name);
    assert.ok(!(await liveDevs(d)).includes(oldId), d.name);
    assert.equal(await titleOf(d, e.id), 'B の予定', d.name);
  }
});

await t('126 外された後にその端末で直した分は、戻る時に家族の版が残る（家族に無い予定だけ持ち込む）。外される前に直して届いていない分は今までどおり新しい方', async () => {
  for (const told of [true, false]) {
    const { n, a, rest: [b] } = await familyWith(1);
    const e1 = await a.page.saveEvent(ev('元の1', 2));
    const e2 = await a.page.saveEvent(ev('元の2', 3));
    const e4 = await a.page.saveEvent(ev('元の4', 4)); await settle(n);
    T.ms += 60000;
    b.netDown = true;
    await b.page.saveEvent({ id: e4.id, title: '外される前の B の直し' }); await settle(n);
    b.netDown = false;
    T.ms += 60000;
    b.dropIncoming = !told;
    await a.page.removeDevice(await b.id()); await settle(n);
    b.dropIncoming = false; b.dropped = [];
    T.ms += 10 * 60000;
    await b.page.saveEvent({ id: e1.id, title: '外された後の B の直し' });
    await b.page.deleteEvent(e2.id);
    const e3 = await b.page.saveEvent(ev('外された後に B が足した', 5)); await settle(n);
    await rejoin(n, a, b);
    await rounds(n, [a, b], 3);
    for (const d of [a, b]) {
      const at = d.name + (told ? '（知らせあり）' : '（知らせなし）');
      assert.equal(await titleOf(d, e1.id), '元の1', at);
      assert.equal((await d.storage.get('events', e2.id)).deleted, false, at + ': 外された後の削除は持ち込まない');
      assert.equal(await titleOf(d, e3.id), '外された後に B が足した', at);
      assert.equal(await titleOf(d, e4.id), '外される前の B の直し', at);
    }
  }
});

await t('127 入り直しを途中でやめても、元のグループの QR で戻れる。別のグループに入り切ったら、元のグループの QR は断る', async () => {
  const { n, a, rest: [b] } = await familyWith(1);
  const other = await createFamily(n, 'F', '#123456');
  const oldId = await b.id(), g0 = await grp(a);
  b.oldGroups.push(g0);
  await b.page.rejoinWithQr((await other.page.createInvite()).qrText); await settle(n);
  await b.page.cancelJoin(); await settle(n);
  assert.equal((await st(b)).joining, 'rejected');
  await rejoin(n, a, b);
  await rounds(n, [a, b], 2);
  assert.equal((await grp(b)).groupId, g0.groupId, '元のグループへ戻った');
  assert.equal((await liveDevs(a)).length, 2);
  assert.ok(!(await liveDevs(a)).includes(oldId), '前の身元は残らない');
  await rejoin(n, other, b);
  await assert.rejects(b.page.rejoinWithQr((await a.page.createInvite()).qrText), /作り直す前のグループ/);
  // 途中でやめてから「作り直す」と、離れた元のグループは閉じた一覧に入る
  const f = await familyWith(1);
  const [m] = f.rest, gf = await grp(f.a);
  const far = await createFamily(f.n, 'F', '#123456');
  await m.page.rejoinWithQr((await far.page.createInvite()).qrText); await settle(f.n);
  await m.page.cancelJoin();
  await m.page.recreateFamily({ lost: [] }); await settle(f.n);
  assert.ok((await m.storage.get('meta', 'closedGroups')).includes(gf.groupId));
  await assert.rejects(m.page.rejoinWithQr((await f.a.page.createInvite()).qrText), /作り直す前のグループ/);
});

await t('128 入り直しが済まないまま（期限切れ・やめた）予定を足しても、1台だけのグループを作らない。「入り直す」で持ち込めて、「作り直す」でも抜けられる', async () => {
  for (const how of ['expired', 'rejected']) {
    for (const exit of ['rejoin', 'recreate']) {
      const { n, a, rest: [b] } = await familyWith(1);
      await recreate(a, []); await settle(n);
      b.oldGroups.push(await grp(b));
      const g0 = await grp(b);
      await b.page.rejoinWithQr((await a.page.createInvite()).qrText); await settle(n);
      if (how === 'expired') { T.ms += 2 * DAY; await b.page.sync(); await a.page.sync(); await settle(n); } else await b.page.cancelJoin();
      assert.equal((await st(b)).joining, how, how);
      const e = await b.page.saveEvent(ev('済んでいない間に足す', 3)); await settle(n);
      assert.equal(await grp(b), undefined, how + ': グループは作らない');
      assert.equal((await st(b)).joining, how);
      await assert.rejects(b.page.createInvite(), /招待できません/);
      if (exit === 'rejoin') {
        await rejoin(n, a, b);
        await rounds(n, [a, b], 3);
        assert.equal(await titleOf(a, e.id), '済んでいない間に足す', how);
      } else {
        await b.page.recreateFamily({ lost: [] }); await settle(n);
        assert.ok(await grp(b), how + ': 作り直せる');
        assert.notEqual((await grp(b)).groupId, g0.groupId);
        assert.equal((await st(b)).joining, null);
        assert.equal((await liveDevs(b)).length, 1);
        assert.equal(await titleOf(b, e.id), '済んでいない間に足す');
      }
    }
  }
});

await t('129 先の時刻で保留した予定・家族は、外した端末の物なら後で受け入れない（写しで受けた端末も）', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  b.offset = 3 * DAY;
  const fut = await b.page.saveEvent(ev('外される端末の先の予定', 10));
  const futM = await b.page.saveMember({ name: '先の人', color: '#123456' });
  await settle(n);
  b.offset = 0;
  const { X: d } = await joinFamily(n, a, 'D', '#335577');
  assert.equal((await st(d)).heldCount, 2);
  await a.page.removeDevice(await b.id()); await settle(n);
  T.ms += 3 * DAY;
  await rounds(n, [a, c, d], 2);
  for (const x of [a, c, d]) {
    assert.equal(await x.storage.get('events', fut.id), undefined, x.name);
    assert.equal(await x.storage.get('members', futM.id), undefined, x.name);
    assert.equal((await st(x)).heldCount, 0, x.name);
  }
});

// ---------- 前の版（1.0.19）の端末が混ざる ----------
let oldEngine = null;
try {
  const src = execFileSync('git', ['show', '068f37db:web/sync/engine.js'], { cwd: new URL('.', import.meta.url), encoding: 'utf8', maxBuffer: 1 << 24, stdio: ['ignore', 'pipe', 'ignore'] })
    .replace(/from '\.\/([\w-]+\.js)'/g, (m, f) => `from '${new URL('../web/sync/' + f, import.meta.url).href}'`);
  oldEngine = (await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))).createEngine;
} catch (e) { console.log('前の版の engine を取り出せないので、版の混ざりの試験は飛ばします: ' + e.message.split('\n')[0]); }
async function mixFamily(oldNames) {
  const n = new Net();
  const opt = (name) => (oldNames.includes(name) ? { engine: oldEngine } : {});
  const a = new Device(n, 'A', opt('A'));
  await a.page.completeSetup({ name: 'A', color: '#2f6db5', isMe: true }); await settle(n);
  const { X: b } = await joinFamily(n, a, 'B', '#b4472f', opt('B'));
  return { n, a, b };
}

if (oldEngine) await t('130 版の混ざり: 新しい版が外すと前の版の本人にも印が付く。新しい版の外された端末は、前の版の招く側へも入り直せる', async () => {
  {
    const { n, a, b } = await mixFamily(['B']);
    assert.equal((await b.page.appInfo()).version, '1.0.19');
    await a.page.removeDevice(await b.id()); await settle(n);
    assert.equal(await b.storage.get('meta', 'removedSelf'), true);
    b.oldGroups.push(await grp(b));
    await assert.rejects(b.page.rejoinWithQr((await a.page.createInvite()).qrText), /もうこのグループに入っています/, '前の版の外された端末は、更新するまで戻れない');
  }
  { // 前の版が外す（本人へは送らない）→ 新しい版の本人は入り直すで戻る
    const { n, a, b } = await mixFamily(['A']);
    const oldId = await b.id();
    await a.page.removeDevice(oldId); await settle(n);
    assert.equal((await st(b)).removedSelf, false);
    await b.page.saveEvent(ev('外された後', 4));
    await rejoin(n, a, b);
    await rounds(n, [a, b], 3);
    assert.equal((await a.page.devices()).length, 2);
    await sameState([a, b]);
  }
});

if (oldEngine) await t('130 続き: 保留の入った写しと期限切れの断りを、前の版の端末が受けても壊れない', async () => {
  const { n, a, b } = await mixFamily([]);
  b.offset = 3 * DAY;
  const fut = await b.page.saveEvent(ev('先の予定', 10)); await settle(n);
  b.offset = 0;
  const { X: old } = await joinFamily(n, a, 'D', '#335577', { engine: oldEngine });
  assert.equal((await old.page.syncStatus()).heldCount, 1);
  const X = new Device(n, 'E', { engine: oldEngine });
  await X.page.saveMember({ name: 'E', color: '#445566', isMe: true });
  await X.page.joinWithQr((await a.page.createInvite()).qrText); await settle(n);
  T.ms += 21 * 60000;
  await a.page.sync(); await settle(n);
  const s = await X.page.syncStatus();
  assert.equal(s.joining, 'rejected');
  assert.equal(s.joinReason, null);
  T.ms += 3 * DAY;
  await rounds(n, [a, b, old], 3);
  assert.ok(await old.storage.get('events', fut.id));
});

// ---------- 1.0.20: 入り直しの取り込み（時計のずれ・保留） ----------
const MIN10 = 10 * 60000 - 1000; // 招待の期限（10 分）の内
// [入り直す端末の時計のずれ, 招く側（外す側）の時計のずれ]。入り直す端末が大きく進んでいると招待が期限切れになるので、その向きは別の形で
const SKEWS = [[0, 0], [MIN10, 0], [0, -MIN10], [-MIN10, 0], [0, MIN10], [-2 * DAY, 0], [0, 2 * DAY]];
const skewName = ([b, a]) => '端末 ' + Math.round(b / 60000) + ' 分・招く側 ' + Math.round(a / 60000) + ' 分';

await t('131 外していない端末の入り直しは、時計がずれていても直前の自分の直しが残る（±10 分・±2 日・承認の後にやめてもう一度）', async () => {
  for (const skew of [...SKEWS, 'fixed', 'cancel']) {
    const { n, a, rest: [b] } = await familyWith(1);
    const e1 = await a.page.saveEvent(ev('元', 2)); await settle(n);
    const [bOff, aOff] = Array.isArray(skew) ? skew : [0, 0];
    const at = Array.isArray(skew) ? skewName(skew) : skew;
    a.offset = aOff; b.offset = skew === 'fixed' ? 2 * DAY : bOff;
    await rounds(n, [a, b], 1);
    T.ms += 10 * 60000;
    b.netDown = true;
    await b.page.saveEvent({ id: e1.id, title: 'B の直し' }); await settle(n);
    b.netDown = false;
    if (skew === 'fixed') b.offset = 0; // 進んでいた時計を直してから入り直す
    if (skew === 'cancel') { // 招く側が受け入れた（前の身元が置き換わる）後に［いいえ］、直してもう一度
      b.oldGroups.push(await grp(b));
      await b.page.rejoinWithQr((await a.page.createInvite()).qrText); await settle(n);
      await accept(n, a, b, (await a.page.pendingJoins())[0].id, { yes: false });
      await b.page.cancelJoin(); await settle(n);
      T.ms += 10 * 60000;
      await b.page.saveEvent({ id: e1.id, title: 'B の直し' });
    }
    await rejoin(n, a, b);
    assert.equal(await titleOf(b, e1.id), 'B の直し', at + ': 入り直した直後');
    T.ms += 3 * DAY; await rounds(n, [a, b], 3);
    for (const d of [a, b]) assert.equal(await titleOf(d, e1.id), 'B の直し', at + ' ' + d.name);
  }
});

await t('132 外された端末の入り直しは、時計がずれていても、外される前の直しは持ち込み、外された後の直しは家族の版にする', async () => {
  for (const told of [true, false]) {
    for (const skew of SKEWS) {
      const { n, a, rest: [b] } = await familyWith(1);
      const e1 = await a.page.saveEvent(ev('元の1', 2));
      const e4 = await a.page.saveEvent(ev('元の4', 4));
      const e5 = await a.page.saveEvent(ev('元の5', 5)); await settle(n);
      const [bOff, aOff] = skew;
      const at = skewName(skew) + (told ? '（知らせあり）' : '（知らせなし）');
      a.offset = aOff; b.offset = bOff;
      await rounds(n, [a, b], 1);
      b.netDown = true;
      await b.page.saveEvent({ id: e4.id, title: '外される前の B の直し' }); await settle(n);
      b.netDown = false;
      T.ms += 60000;
      b.dropIncoming = !told;
      await a.page.removeDevice(await b.id()); await settle(n);
      b.dropIncoming = false; b.dropped = [];
      T.ms += 60000;
      await a.page.saveEvent({ id: e5.id, title: '家族の直し' });
      T.ms += 10 * 60000;
      await b.page.saveEvent({ id: e1.id, title: '外された後の B の直し' });
      await b.page.saveEvent({ id: e5.id, title: '外された後の B の直し' });
      const e3 = await b.page.saveEvent(ev('外された後に B が足した', 6)); await settle(n);
      await rejoin(n, a, b);
      // 招く側の版が先の時刻（保留）の時、手元の外された後の版は残さない
      if (aOff > DAY) assert.equal(await b.storage.get('events', e5.id), undefined, at + ': 保留の版の下に手元の版を残さない');
      T.ms += 3 * DAY; await rounds(n, [a, b], 3);
      // 端末の時計が大きく遅れている時は、直した版の時刻が元の版の時刻になり、いつ書いたか分からない＝消さない側
      const first = bOff <= -DAY ? '外された後の B の直し' : '元の1';
      for (const d of [a, b]) {
        assert.equal(await titleOf(d, e1.id), first, at + ' ' + d.name + ' e1');
        assert.equal(await titleOf(d, e5.id), '家族の直し', at + ' ' + d.name + ' e5');
        assert.equal(await titleOf(d, e3.id), '外された後に B が足した', at + ' ' + d.name + ' e3');
        assert.equal(await titleOf(d, e4.id), '外される前の B の直し', at + ' ' + d.name + ' e4');
      }
    }
  }
});

await t('133 同じグループへ入り直しても、招く側と同じ版の自分の予定は持ち越す（3台目にだけ落ちていた予定が届く）', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  await rounds(n, [a, b, c], 2);
  c.dropIncoming = true;
  const e = await b.page.saveEvent(ev('C にだけ落ちた予定', 3)); await settle(n);
  c.dropIncoming = false; c.dropped = [];
  await rejoin(n, a, b);
  await rounds(n, [a, b, c], 6);
  T.ms += 2 * DAY; for (const d of [a, b, c]) await d.page.onOpen(); await rounds(n, [a, b, c], 4);
  for (const d of [a, b, c]) assert.equal(await titleOf(d, e.id), 'C にだけ落ちた予定', d.name);
});

await t('134 長く離れて外された端末が戻っても、家族が消して印も片付いた予定は戻らない（手元には「自分だけ」で残す）。新しい届いていない予定は持ち込む', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const x = await c.page.saveEvent(ev('C が作って家族が消した', 200)); await settle(n);
  c.dropIncoming = true; c.pageOpen = false;
  T.ms += 5 * DAY; await b.page.deleteEvent(x.id); await rounds(n, [a, b], 2);
  for (let d = 0; d < 95; d += 5) { T.ms += 5 * DAY; await a.page.saveEvent(ev('a' + d, 1)); await b.page.saveEvent(ev('b' + d, 1)); await rounds(n, [a, b], 2); }
  await a.page.removeDevice(await c.id()); await settle(n);
  await rounds(n, [a, b], 4);
  assert.equal(await a.storage.get('events', x.id), undefined, '消した印は片付いた');
  c.dropIncoming = false; c.dropped = [];
  c.netDown = true;
  const y = await c.page.saveEvent(ev('C が最近足した', 201)); await settle(n);
  c.netDown = false; c.pageOpen = true;
  await rejoin(n, a, c);
  await rounds(n, [a, b, c], 3);
  for (const d of [a, b]) {
    const r = await d.storage.get('events', x.id);
    assert.ok(!r || r.deleted, d.name + ': 消した予定は戻らない');
    assert.equal(await titleOf(d, y.id), 'C が最近足した', d.name);
  }
  const kept = await c.storage.get('events', x.id);
  assert.ok(kept && !kept.deleted && kept.private, '戻った端末の手元には自分だけの予定として残る');
});

await t('135 時計が 1 日以上進んだまま直した予定は、直した後に入り直しても家族に残る', async () => {
  const { net: n, A: a, B: b, C: c } = await threeFamily();
  const e = await a.page.saveEvent(ev('元', 9)); await settle(n);
  b.offset = 2 * DAY; await b.page.saveEvent({ id: e.id, title: '時計が進んだまま直した' }); await settle(n); b.offset = 0;
  await rejoin(n, a, b);
  T.ms += 4 * DAY; await rounds(n, [a, b, c], 6);
  for (const d of [a, b, c]) assert.equal(await titleOf(d, e.id), '時計が進んだまま直した', d.name);
});

await t('136 一度も送っていない予定が 20 件を超えても、先頭の 20 件だけを繰り返さず全部届く', async () => {
  for (const gap of [11, 61]) {
    const { n, a, rest: [b] } = await familyWith(1);
    await rounds(n, [a, b], 2);
    expireSub(n, b); // B の宛先が無い間に A が 45 件足す → B が新しい宛先を配ってすぐ閉じる
    for (let i = 0; i < 45; i++) await a.page.saveEvent(ev('w' + i, 1));
    await settle(n);
    a.pageOpen = false; await b.page.onOpen(); await settle(n); b.pageOpen = false; a.pageOpen = true;
    for (let k = 0; k < 4; k++) { T.ms += gap * 60000; await a.page.sync({ open: true }); await settle(n); }
    assert.equal((await b.storage.getAll('events')).length, 45, gap + ' 分おき');
  }
});

console.log(`\n${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
