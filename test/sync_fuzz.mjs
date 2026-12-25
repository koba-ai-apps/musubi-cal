// sync_fuzz.mjs - 端末3台にでたらめな順で操作させて、最後に全部つなぎ直した時に、3台の予定と家族が同じになるかを確かめる。
//   node test/sync_fuzz.mjs [--seed=1] [--runs=1] [--only=組の名前] [--verbose]
// 操作: 予定を足す・直す・消す・読み込み・頁の開け閉め・圏外・push の取りこぼし・通知の宛先の作り直し・時計のずれ・外して（または外さずに）入り直す・同期。
// 組（--only）: loss＝取りこぼし／rejoin＝取りこぼし＋入り直し／clock＝取りこぼし＋時計のずれ／all＝全部。
//   それぞれ、サービスワーカーがその場で受ける形（now）と、受け箱に積んで後で受ける形（queued）を回す。頁の反応はどちらも後（本物の配達と同じで、
//   送る側は受け手の反応を待たない）。1回の中の push が多すぎる時（送りが止まらない）も落とす。
// 同じ --seed なら、同じ操作の並びと同じ id になる。食い違いがあれば、種と組を出して 1 で終わる。
// 模型の端末と配達は sync_sim.mjs の頭の部分をそのまま使う（写しを持たない）。
import { readFileSync } from 'node:fs';

const simUrl = new URL('./sync_sim.mjs', import.meta.url);
const simSrc = readFileSync(simUrl, 'utf8');
const mark = simSrc.indexOf('// ---------- 家族を作る');
if (mark < 0) throw new Error('sync_sim.mjs の模型の部分の終わりが見つからない');
const harness = simSrc.slice(0, mark)
  .replace(/from '(\.\.?\/[^']+)'/g, (m, f) => `from '${new URL(f, simUrl).href}'`)
  .replaceAll('import.meta.url', JSON.stringify(simUrl.href))
  + '\nexport { T, DAY, Net, Device, settle, joinFamily, dayStr, ev };\n';
const { T, DAY, Net, Device, settle, joinFamily, dayStr, ev } = await import('data:text/javascript;base64,' + Buffer.from(harness).toString('base64'));

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, '').split('='); return [k, v ?? true]; }));
const SEED = Number(args.seed ?? 1);
const RUNS = Number(args.runs ?? 1); // 組ごとの回数
const START = Date.parse('2026-12-16T09:00:00Z');
const MAX_PUSH = 20000; // 1回の中で送る push の上限
let most = 0;           // 1回の中で送った push の一番多い数
const PROFILES = {
  loss: {},
  rejoin: { rejoin: true },
  clock: { clock: true },
  all: { rejoin: true, clock: true },
};

/** 種から決まる乱数（mulberry32） */
function rng(seed) {
  let s = seed;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 配達と裏の仕事が全部終わるまで待つ */
async function drain(devs) {
  for (let i = 0, calm = 0; calm < 3; i++) {
    await Promise.all(devs.map((d) => d.page.idle()));
    await Promise.all(devs.map((d) => d.chain));
    await new Promise((r) => setTimeout(r, 0));
    calm = devs.every((d) => !d.pending) ? calm + 1 : 0;
    if (i > 4000) throw new Error('配達が止まらない');
  }
}

/** 届いた push の受け方を替える: サービスワーカーが受け（queued なら受け箱に積んで後で順に）、頁の反応は配達を待たせずに走らせる */
function setDelivery(d, queued) {
  const take = async (wrapper) => {
    const r = await d.sw.receive(wrapper);
    if (d.pageOpen) d.page.bg(d.page.afterPush(r));
  };
  d.pushIn = queued
    ? (wrapper) => {
      d.pending++;
      d.chain = d.chain.then(async () => { try { await take(wrapper); } finally { d.pending--; } });
    }
    : take;
}

async function replayDropped(d, lossy, r) {
  const q = d.dropped;
  d.dropped = [];
  if (!lossy || r() < 0.6) for (const w of q) await d.pushIn(w);
}

/** d が a のグループへ入り直す。はい まで済まなければ例外 */
async function rejoin(devs, a, d) {
  const q = (await a.page.createInvite()).qrText;
  d.oldGroups.push(await d.storage.get('meta', 'group'));
  await d.page.rejoinWithQr(q);
  await drain(devs);
  const pend = await a.page.pendingJoins();
  const { joinCode } = await d.page.syncStatus();
  if (!pend.length || !joinCode) throw new Error('入り直しの申し込みが届かない');
  await a.page.acceptJoin(pend.at(-1).id, joinCode);
  await drain(devs);
  if ((await d.page.syncStatus()).joining !== 'confirm') throw new Error('招く側の返事が届かない');
  await d.page.approveJoin();
  await drain(devs);
}

const live = async (d, store, keys) => (await d.storage.getAll(store)).filter((e) => !e.deleted && !e.private)
  .map((e) => keys.map((k) => e[k])).sort((x, y) => (x[0] < y[0] ? -1 : 1));

async function run(seed, { rejoin: withRejoin = false, clock = false }, queued, history) {
  T.ms = START;
  const r = rng(seed);
  const pick = (l) => l[Math.floor(r() * l.length)];
  const ids = rng(seed ^ 0x5eed);
  const engineOpts = { randomHex: (bytes) => Array.from({ length: bytes * 2 }, () => Math.floor(ids() * 16).toString(16)).join('') };
  const net = new Net();
  const a = new Device(net, 'A', { engineOpts });
  await a.page.completeSetup({ name: 'A', color: '#2f6db5', isMe: true });
  await settle(net);
  const { X: b } = await joinFamily(net, a, 'B', '#b4472f', { engineOpts });
  const { X: c } = await joinFamily(net, a, 'C', '#2d7a35', { engineOpts });
  const devs = [a, b, c];
  for (const d of devs) { d.pending = 0; d.chain = Promise.resolve(); setDelivery(d, queued); }
  const deliver = net.deliver.bind(net);
  let storm = false;
  net.deliver = async (from, req) => {
    if (net.log.length < MAX_PUSH) return deliver(from, req);
    storm = true;
    return { ok: false, status: 500 };
  };
  const rounds = async (k) => { for (let i = 0; i < k; i++) { T.ms += 11 * 60000; for (const d of devs) await d.page.sync(); await drain(devs); } };
  await rounds(2);

  const lossy = true;
  let next = 0;
  const steps = 20 + Math.floor(r() * 30);
  for (let s = 0; s < steps; s++) {
    const d = pick(devs);
    const op = r();
    T.ms += Math.floor(r() * r() * DAY * (r() < 0.1 ? 6 : 0.5));
    const known = (await d.storage.getAll('events')).filter((e) => !e.deleted).sort((x, y) => (x.id < y.id ? -1 : 1));
    if (op < 0.35) {
      const e = await d.page.saveEvent(ev('n' + next++, 1));
      history.push(d.name + ' 足す ' + e.id);
    } else if (op < 0.5 && known.length) {
      const e = pick(known);
      await d.page.saveEvent({ id: e.id, title: 'u' + next++ });
      history.push(d.name + ' 直す ' + e.id);
    } else if (op < 0.56 && known.length) {
      const e = pick(known);
      await d.page.deleteEvent(e.id);
      history.push(d.name + ' 消す ' + e.id);
    } else if (op < 0.62) {
      const id = 'imp' + next++;
      await d.page.importFile(JSON.stringify({ app: 'tsunagu-cal', version: 1, members: [], events: [{ id, title: id, allDay: true, start: dayStr(1), end: dayStr(1) }] }));
      history.push(d.name + ' 読み込み ' + id);
    } else if (op < 0.69) {
      d.pageOpen = !d.pageOpen;
      if (d.pageOpen) await d.page.onOpen();
      history.push(d.name + ' 頁 ' + (d.pageOpen ? '開く' : '閉じる'));
    } else if (op < 0.75) {
      d.netDown = !d.netDown;
      history.push(d.name + (d.netDown ? ' 圏外' : ' 圏内'));
    } else if (op < 0.81) {
      d.dropIncoming = !d.dropIncoming;
      if (!d.dropIncoming) await replayDropped(d, lossy, r);
      history.push(d.name + (d.dropIncoming ? ' 受け取れない' : ' 受け取れる'));
    } else if (op < 0.84) {
      if (!d.netDown && d.sub) { // ブラウザが購読を作り直した
        net.routes.delete(d.sub.endpoint);
        net.goneEndpoints.add(d.sub.endpoint);
        await d.page.ensureSubscription({ ask: false });
        history.push(d.name + ' 宛先の作り直し');
      }
    } else if (op < 0.87 && clock) {
      d.offset = r() < 0.5 ? 0 : Math.floor((r() - 0.3) * 4 * DAY);
      history.push(d.name + ' 時計のずれ ' + d.offset);
    } else if (op < 0.9 && withRejoin) {
      if (d !== a) {
        for (const x of [a, d]) {
          x.netDown = false; x.dropIncoming = false;
          await replayDropped(x, false, r);
          x.pageOpen = true; x.offset = 0;
        }
        await drain(devs);
        const removed = r() < 0.5;
        if (removed) { await a.page.removeDevice(await d.id()); await drain(devs); }
        await rejoin(devs, a, d);
        history.push(d.name + (removed ? ' 外されて入り直す' : ' 入り直す'));
      }
    } else {
      await d.page.sync();
      history.push(d.name + ' 同期');
    }
    if (r() < 0.6) await drain(devs);
  }

  // 全部つなぎ直して、追いつくまで回す
  for (const d of devs) {
    d.netDown = false; d.dropIncoming = false;
    await replayDropped(d, false, r); // 取りこぼしは途中の操作まで。最後に残った分は届ける
    d.pageOpen = true; d.offset = 0;
  }
  await drain(devs);
  T.ms += 6 * DAY;
  for (let i = 0; i < 6; i++) { for (const d of devs) await d.page.onOpen(); await drain(devs); T.ms += 2 * 3600000; }
  T.ms += 26 * 3600000;
  await rounds(3);

  const state = await Promise.all(devs.map(async (d) => ({
    events: await live(d, 'events', ['id', 'title', 'start', 'hlc']),
    members: await live(d, 'members', ['id', 'name', 'hlc']),
  })));
  const diff = storm ? ['push が ' + MAX_PUSH + ' 通を超えた（送りが止まらない）'] : [];
  for (const store of ['events', 'members']) {
    const maps = state.map((s) => new Map(s[store].map((e) => [e[0], JSON.stringify(e)])));
    for (const id of new Set(maps.flatMap((m) => [...m.keys()]))) {
      if (new Set(maps.map((m) => m.get(id))).size > 1) diff.push(`${store} ${id}: ${devs.map((d, i) => d.name + '=' + (maps[i].get(id) || '無し')).join(' ')}`);
    }
  }
  most = Math.max(most, net.log.length);
  return diff;
}

const began = Date.now();
let total = 0, bad = 0;
for (const [name, profile] of Object.entries(PROFILES)) {
  if (args.only && args.only !== name) continue;
  for (const queued of [false, true]) {
    let failed = 0;
    for (let i = 0; i < RUNS; i++) {
      const seed = SEED + i;
      const history = [];
      let diff;
      try { diff = await run(seed, profile, queued, history); } catch (e) { diff = ['例外: ' + (e && e.message)]; }
      total++;
      if (!diff.length) continue;
      bad++; failed++;
      console.log(`FAIL ${name} ${queued ? 'queued' : 'now'} --seed=${seed}\n     ${diff.slice(0, 6).join('\n     ')}`);
      if (args.verbose) console.log('     ' + history.join('\n     '));
    }
    console.log(`${failed ? 'FAIL' : 'ok  '} ${name} ${queued ? 'queued' : 'now'}: ${RUNS} 回・食い違い ${failed}`);
  }
}
console.log(`\n${total} 回 / 食い違い ${bad}（push は 1 回に最大 ${most} 通・${Math.round((Date.now() - began) / 1000)} 秒）`);
process.exit(bad ? 1 : 0);
