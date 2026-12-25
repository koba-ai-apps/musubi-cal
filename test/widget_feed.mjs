// widget_feed.mjs - 頁が作るウィジェットの写し（engine.js の widgetFeed）を、アプリが読む部品（android の core の Feed・Plan・Month）へ本当に通す試験。
//   node test/widget_feed.mjs        … 頁の側の約束（形・範囲・件数・設定・自分だけの予定）は javac が無くても確かめる
//   BUILD_HOST=<ssh の名前> node test/widget_feed.mjs   … さらに、写しを Java で読んだ形を、頁の events・days と日ごとに照らす
// 家族と予定は全部作り物（架空の名前）。
import assert from 'node:assert/strict';
import { createEngine } from '../web/sync/engine.js';
import { createMemoryStorage } from '../web/sync/storage.js';
import { runJava } from './javarun.mjs';

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${(e && e.stack) || e}`); }
}

const NOW = Date.parse('2026-12-20T12:00:00+09:00'); // 日曜
const TODAY = '2026-12-20';
const iso = (s) => new Date(s).toISOString();

async function family(settings = {}) {
  const eng = createEngine({ storage: createMemoryStorage(), now: () => NOW, kind: 'pc', emit() {} });
  await eng.completeSetup({ name: 'あおい', color: '#2f6db5', isMe: true, birthday: '2019-12-25' });
  await eng.saveMember({ name: 'ひなた', color: '#f2c94c', birthday: '2021-01-03' });
  const mem = await eng.members();
  const ids = Object.fromEntries(mem.map((m) => [m.name, m.id]));
  if (Object.keys(settings).length) await eng.setSettings(settings);
  return { eng, ids };
}
const ev = (title, start, end, extra = {}) => ({ title, allDay: !start.includes('T'), start, end: end || start, members: [], reminders: [], ...extra });

const { eng, ids } = await family();
await eng.saveEvent(ev('会議', '2026-12-21T10:00', '2026-12-21T11:00', { members: [ids['あおい']], color: '#c05a38' }));
await eng.saveEvent(ev('旅行', '2026-12-28', '2026-12-30'));                                    // 複数日（日ごとでなく1件）
await eng.saveEvent(ev('ごみ', '2026-12-22T07:30', '2026-12-22T08:00', { repeat: { freq: 'weekly', interval: 1 } }));
await eng.saveEvent(ev('夜の作業', '2026-12-23T23:00', '2026-12-24T01:00'));                   // 日をまたぐ時刻つき
await eng.saveEvent(ev('通院', '2026-12-24T09:00', '2026-12-24T10:00', { private: true }));    // 自分だけ
await eng.saveEvent(ev('メモ付き', '2026-12-26T15:00', '2026-12-26T16:00', { memo: 'ひみつのメモ', reminders: [15] }));
await eng.saveEvent(ev('帰省', '2027-01-02', '2027-01-04', { members: [ids['ひなた']] }));
await eng.saveEvent(ev('前月の予定', '2026-11-28', '2026-11-29'));
// 繰り返しの1回だけ直す（12/29 の回を 12/30 の 7:45 へ）・もう1回は消す（1/5）
await eng.saveEvent({ id: (await eng.events('2026-12-22', '2026-12-22'))[0].id, title: 'ごみ（直し）', start: '2026-12-30T07:45', end: '2026-12-30T08:15' }, { occurrence: '2026-12-29' });
await eng.deleteEvent((await eng.events('2026-12-22', '2026-12-22'))[0].id, { occurrence: '2027-01-05' });

const feed = await eng.widgetFeed();
const byTitle = (title) => feed.events.filter((e) => e.title === title);

await t('形: v・今日・範囲（今月の前 12 か月〜先 12 か月の升目）・家族・祝日・六曜', () => {
  assert.equal(feed.v, 1);
  assert.equal(feed.today, TODAY);
  // 2025 年 12 月の升目の頭（12/1 は月曜＝日曜始まりの 11/30 が早い）〜 2027 年 12 月の升目の終わり（月曜始まり 11/29 から 42 日＝1/9）
  assert.equal(feed.from, '2025-11-30');
  assert.equal(feed.to, '2028-01-09');
  assert.deepEqual(feed.members.map((m) => m.name).sort(), ['あおい', 'ひなた']);
  for (const m of feed.members) assert.deepEqual(Object.keys(m).sort(), ['color', 'id', 'name']);
  assert.equal(feed.holidays['2027-01-01'], '元日');
  assert.match(feed.rokuyo['2026-12-20'], /^(大安|赤口|先勝|友引|先負|仏滅)$/);
  assert.ok(Object.keys(feed.rokuyo).length >= 160, '範囲の全部の日に六曜');
});

await t('複数日の予定は日をまたいでも1件（date〜end_date）・日をまたぐ時刻つきも1件', () => {
  const trip = byTitle('旅行');
  assert.equal(trip.length, 1);
  assert.deepEqual([trip[0].date, trip[0].end_date, trip[0].start_time], ['2026-12-28', '2026-12-30', undefined]);
  const night = byTitle('夜の作業');
  assert.equal(night.length, 1);
  assert.deepEqual([night[0].date, night[0].end_date, night[0].start_time, night[0].end_time], ['2026-12-23', '2026-12-24', '23:00', '01:00']);
  const home = byTitle('帰省')[0];
  assert.deepEqual([home.date, home.end_date, home.members], ['2027-01-02', '2027-01-04', [ids['ひなた']]]);
});

await t('繰り返しは回ごとに1件（id は 元の id~回の始まりの日）・直した回と消した回が重ならない', () => {
  const g = byTitle('ごみ');
  const ids2 = g.map((e) => e.id);
  assert.equal(new Set(ids2).size, ids2.length, 'id が重ならない');
  for (const e of g) assert.match(e.id, /^ev-[0-9a-f]+~\d{4}-\d{2}-\d{2}$/);
  const dates = g.map((e) => e.date);
  assert.ok(dates.includes('2026-12-22') && dates.includes('2027-01-12'), '毎週の回');
  assert.ok(!dates.includes('2026-12-29'), '直した回の元の日は出ない（重ならない）');
  assert.ok(!dates.includes('2027-01-05'), '消した回は出ない');
  const fixed = byTitle('ごみ（直し）');
  assert.equal(fixed.length, 1);
  assert.deepEqual([fixed[0].date, fixed[0].start_time, fixed[0].end_time], ['2026-12-30', '07:45', '08:15']);
  assert.match(fixed[0].id, /~2026-12-29$/, '直した回の id は元の回の始まりの日');
});

await t('誕生日は設定がオンの時だけ（名前・年齢つき・birthday: true）。祝日・六曜も設定で消える', async () => {
  const b = feed.events.filter((e) => e.birthday);
  assert.deepEqual(b.map((e) => [e.date, e.title, e.members.length]).sort(), [['2025-12-25', 'あおいの誕生日（6歳）', 1], ['2026-01-03', 'ひなたの誕生日（5歳）', 1], ['2026-12-25', 'あおいの誕生日（7歳）', 1],
    ['2027-01-03', 'ひなたの誕生日（6歳）', 1], ['2027-12-25', 'あおいの誕生日（8歳）', 1], ['2028-01-03', 'ひなたの誕生日（7歳）', 1]]);
  const off = await (await family({ showBirthdays: false, showHolidays: false, showRokuyo: false })).eng.widgetFeed();
  assert.equal(off.events.filter((e) => e.birthday).length, 0);
  assert.deepEqual(off.holidays, {});
  assert.deepEqual(off.rokuyo, {});
  assert.equal(off.members.length, 2, '家族は設定に依らず載る');
});

await t('自分だけの予定は private: true で載る・メモ・リマインダー・更新者などは載せない', () => {
  const p = byTitle('通院');
  assert.equal(p.length, 1);
  assert.equal(p[0].private, true);
  assert.equal(byTitle('会議')[0].private, undefined);
  const allowed = new Set(['id', 'title', 'date', 'end_date', 'start_time', 'end_time', 'color', 'members', 'private', 'birthday']);
  for (const e of feed.events) for (const k of Object.keys(e)) assert.ok(allowed.has(k), `載せない欄 ${k}`);
  assert.ok(!JSON.stringify(feed).includes('ひみつのメモ'), 'メモは載らない');
  assert.equal(byTitle('会議')[0].color, '#c05a38');
});

await t('範囲の外の予定は載らない・範囲の中の前月の予定は載る', () => {
  assert.equal(byTitle('前月の予定').length, 1);
  for (const e of feed.events) assert.ok(e.end_date >= feed.from && e.date <= feed.to, `${e.title} が範囲の外`);
});

await t('大きすぎる時は遠い月から落とす: 近い範囲（前 1 か月〜先 3 か月）は、遠い月の予定が増えても残る', async () => {
  const { eng: big } = await family();
  for (const [title, start] of [['先月', '2026-11-20'], ['明日', '2026-12-21'], ['3か月先', '2027-03-20'], ['10か月先', '2027-10-05'], ['10か月前', '2026-02-05']]) await big.saveEvent(ev(title, start));
  const names = async (n) => { const f = await big.widgetFeed({ limit: n }); return [f, f.events.filter((e) => !e.birthday).map((e) => e.title)]; };
  const [f6, n6] = await names(6);      // 近い 3 件＋誕生日 2 件＋先の 1 件（誕生日は 2 人・先 12 か月には 2027-12-25 もある）
  assert.ok(n6.includes('先月') && n6.includes('明日') && n6.includes('3か月先') && n6.includes('10か月先') && !n6.includes('10か月前'), n6.join('・'));
  assert.equal(f6.from, '2026-02-06', '落とした日の次の日から');
  const [f5, n5] = await names(5);
  assert.deepEqual(n5.sort(), ['3か月先', '先月', '明日'].sort());
  assert.equal(f5.to, '2027-10-04', '落とした日の前の日まで');
});

await t('繰り返しが多くて削る時も、今月の升目は過ぎた日まで全部残る', async () => {
  const { eng: many } = await family();
  for (let i = 0; i < 12; i++) await many.saveEvent(ev('毎日' + i, '2026-01-01T0' + (i % 10) + ':00', '2026-01-01T0' + (i % 10) + ':30', { repeat: { freq: 'daily', interval: 1 } }));
  const f = await many.widgetFeed();
  assert.ok(JSON.stringify(f).length <= 100000 && f.to < '2027-04-11', '削っている');
  assert.ok(f.from <= '2026-11-29' && f.to >= '2027-01-02', `今月の升目が範囲の中: ${f.from}〜${f.to}`);
  assert.equal(f.events.filter((e) => e.date === '2026-12-01').length, 12);
});

await t('件数の上限: 今日から先を優先し、過ぎた物から落とす（余りの枠は今日に近い過去から）', async () => {
  const small = await eng.widgetFeed({ limit: 6 });
  assert.equal(small.events.length, 6);
  const past = small.events.filter((e) => e.end_date < TODAY);
  const future = small.events.filter((e) => e.end_date >= TODAY);
  assert.ok(future.length >= 5, '今日から先を先に詰める');
  assert.ok(past.length <= 1);
  // 先の予定を日付順に最初の 6 件まで入れてから過去を入れるので、6 件ぴったりなら全部が今日から先
  const all = feed.events.filter((e) => e.end_date >= TODAY).sort((a, b) => (a.date < b.date ? -1 : 1));
  assert.ok(all.length > 6);
  const tiny = await eng.widgetFeed({ limit: all.length + 1 });
  assert.equal(tiny.events.filter((e) => e.end_date < TODAY).length, 1, '余りの 1 枠に今日に近い過去');
  assert.equal(tiny.events.find((e) => e.end_date < TODAY).title, '前月の予定');
  // 文字数の上限（橋の 1 通の大きさ）
  const chars = await eng.widgetFeed({ maxChars: 5000 });
  assert.ok(JSON.stringify(chars).length <= 5000, JSON.stringify(chars).length);
  assert.ok(chars.events.length > 0 && chars.events.length < feed.events.length, '減らすが全部は捨てない');
  assert.equal((await eng.widgetFeed()).events.length, feed.events.length, '既定の上限（10 万字・1500 件）では削らない');
  assert.ok(JSON.stringify(feed).length < 50000, '普通の家族の写しは橋の 1 通に収まる大きさ（' + JSON.stringify(feed).length + '字）');
});

// 削った後の範囲（from〜to）の中に、削られた予定のある日が無い（一部だけ削れた日も範囲の外）
const daysOf = (e) => { const out = []; for (let d = e.date; d <= e.end_date; d = new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)) out.push(d); return out; };
function assertNoDroppedDays(full, cut, label) {
  const keptIds = new Set(cut.events.map((e) => e.id));
  for (const e of full.events) {
    if (keptIds.has(e.id)) continue;
    for (const d of daysOf(e)) assert.ok(d < cut.from || d > cut.to, `${label}: 削った「${e.title}」の ${d} が範囲 ${cut.from}〜${cut.to} の中`);
  }
}
await t('削った時は範囲（from・to）も縮める: 削った予定のある日は範囲の外・削らなければ範囲はそのまま', async () => {
  assert.deepEqual([(await eng.widgetFeed({ limit: 1000 })).from, (await eng.widgetFeed({ limit: 1000 })).to], [feed.from, feed.to], '削らなければ縮めない');
  const sizes = [1, 2, 3, 4, 6, 9, 12, 15];
  for (const limit of sizes) {
    const cut = await eng.widgetFeed({ limit });
    assert.equal(cut.events.length, Math.min(limit, feed.events.length));
    assertNoDroppedDays(feed, cut, `limit ${limit}`);
    assert.ok(cut.from >= feed.from && cut.to <= feed.to, '縮めるだけ（広げない）');
    for (const d of [...Object.keys(cut.holidays), ...Object.keys(cut.rokuyo)]) assert.ok(d >= cut.from && d <= cut.to, '祝日・六曜も範囲の中だけ');
  }
  // 過去から落とした時は from が縮み、未来から落とした時は to が縮む
  const nPast = feed.events.filter((e) => e.end_date >= '2026-10-26').length;     // 遠い過去（前 1 か月より前）だけを落とす件数
  const pastCut = await eng.widgetFeed({ limit: nPast });
  assert.ok(pastCut.from > feed.from && pastCut.to === feed.to, '過去だけ落とした: from が縮む・to はそのまま');
  const futCut = await eng.widgetFeed({ limit: 3 });
  assert.ok(futCut.to < feed.to, '未来を落とした: to が縮む');
  assert.ok(futCut.from > feed.from, '（過去も落ちた）');
  // 同じ日の予定の一部だけ削れた時は、その日ごと範囲の外
  const sameDay = feed.events.filter((e) => e.date === '2026-12-30' || e.end_date === '2026-12-30').length;
  assert.ok(sameDay >= 1);
  // 文字数の上限でも同じ（大きさで削った時も、削った日は範囲の外）
  const chars = await eng.widgetFeed({ maxChars: 5000 });
  assertNoDroppedDays(feed, chars, 'maxChars');
});

await t('既定の上限（10 万字）: 大きな写しは 10 万字以内に収まり、削った日は範囲の外', async () => {
  const big = (await family()).eng;
  const long = 'とても長い題名の予定'.repeat(8);
  for (let i = 0; i < 700; i++) {
    const day = new Date(Date.UTC(2026, 11, 1) + (i % 120) * 86400000 - 20 * 86400000).toISOString().slice(0, 10);
    await big.saveEvent(ev(long + i, day + 'T' + String(8 + (i % 10)).padStart(2, '0') + ':00', day + 'T' + String(9 + (i % 10)).padStart(2, '0') + ':00'));
  }
  const full = await big.widgetFeed({ maxChars: 1e9, limit: 100000 });
  assert.ok(JSON.stringify(full).length > 100000, '削らない時は 10 万字を超える（試験の用意）: ' + JSON.stringify(full).length);
  const cut = await big.widgetFeed();
  assert.ok(JSON.stringify(cut).length <= 100000, String(JSON.stringify(cut).length));
  assert.ok(cut.events.length < full.events.length && cut.events.length > 300);
  assertNoDroppedDays(full, cut, '既定の上限');
});

await t('橋の約束: {type, v:2, items, feed, at}・同じ中身は同じ橋へ続けて送らない・写しが作れなければ items だけ', async () => {
  const { createPageTransport } = await import('../web/sync/transport.js');
  const got = [];
  const port = { onmessage: null, postMessage(m) { got.push(JSON.parse(m)); } };
  const bridge = { getPort: () => port, onPort: () => {} };
  const tr = createPageTransport({ bridge, fetchImpl: async () => { throw new Error('なし'); }, ackTimeoutMs: 100000 });
  const items = await eng.upcoming(5);
  assert.equal(tr.postWidget(items, feed), true);
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].type, got[0].v], ['widget', 2]);
  assert.deepEqual(got[0].items, items);
  assert.equal(got[0].feed.v, 1);
  assert.match(got[0].at, /^\d{4}-\d{2}-\d{2}T/);
  tr.postWidget(items, feed);
  assert.equal(got.length, 2, 'アプリの受け取りの返事（widget-ok）がまだ来ない中身は、同じでも送り直す（取りこぼしの保険）');
  port.onmessage({ data: JSON.stringify({ type: 'widget-ok' }) });   // アプリが受け取った
  tr.postWidget(items, feed);
  assert.equal(got.length, 2, '受け取り済みの同じ中身は送り直さない');
  tr.postWidget(items, { ...feed, today: '2026-12-21' });
  assert.equal(got.length, 3, '中身が変われば送る');
  tr.postWidget(items.slice(1), null);
  assert.equal(got.length, 4);
  assert.equal('feed' in got[3], false, '写しが作れなかった時は feed を付けない（アプリは前の写しを残す）');
  // 前の版のアプリが読む形（items だけを読む）
  for (const m of got) for (const it of m.items) assert.match(it.start, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
});

// ---- Java（android の core）で読んだ形を、頁の events・days と日ごとに照らす
const DAYS = [];
for (let d = new Date(feed.from + 'T00:00:00Z'); d <= new Date(feed.to + 'T00:00:00Z'); d = new Date(d.getTime() + 86400000)) DAYS.push(d.toISOString().slice(0, 10));
const input = [JSON.stringify(feed), DAYS.join(','), '2026-12-20 09:00',
  JSON.stringify(feed), '2026-12-21', '2026-12-21 09:30',
  JSON.stringify(feed), '2026-12-29', '2026-12-28 12:00',
  JSON.stringify(feed), '2026-12-29', '2026-12-31 23:30'].join('\n') + '\n';
const r = runJava({ tests: ['FeedCheck.java'], main: 'FeedCheck', input });
if (!r) {
  console.log('飛ばした: Java で読む照らし（javac が無く、BUILD_HOST も無い・例: BUILD_HOST=<ssh の名前> node test/widget_feed.mjs）');
} else {
  const blocks = [];
  let cur = null;
  for (const line of r.out.split('\n')) {
    if (!line) continue;
    if (line.startsWith('S\t')) cur = { s: line.split('\t').slice(1), d: new Map(), n: null };
    else if (line.startsWith('D\t')) { const [, d, list] = line.split('\t'); cur.d.set(d, list ? list.split(';') : []); }
    else if (line.startsWith('N\t')) cur.n = line.split('\t').slice(1);
    else if (line === 'E') blocks.push(cur);
  }
  await t('Java が写しを読める（件数・家族・祝日・六曜・範囲・範囲の升目は core/Month.range と同じ）', () => {
    assert.equal(blocks.length, 4, r.out);
    const [n, mem, hol, rk, from, to, today, grid] = blocks[0].s;
    assert.deepEqual([+n, +mem, +hol, +rk], [feed.events.length, feed.members.length, Object.keys(feed.holidays).length, Object.keys(feed.rokuyo).length]);
    assert.deepEqual([from, to, today], [feed.from, feed.to, feed.today]);
    assert.equal(grid, `${feed.from}~${feed.to}`, '頁の範囲と、アプリが月送りで使う升目の幅が同じ作り方');
  });
  await t('日ごとの中身が頁の events・days と同じ（題・時刻・終日・誕生日・複数日・繰り返し・直した回・自分だけの鍵）', async () => {
    const want = new Map();
    for (const d of DAYS) want.set(d, []);
    for (const e of await eng.events(feed.from, feed.to)) {
      const title = (e.private ? '🔒' : '') + (e.title || '（タイトルなし）');
      want.get(e.date).push(`${title}@${e.allDay ? '終日' : String(e.start).slice(11, 16)}`);
    }
    for (const di of await eng.days(feed.from, feed.to)) for (const b of di.birthdays) {
      const m = feed.members.find((x) => x.id === b.memberId);
      want.get(di.date).push(`${m.name}の誕生日${b.age != null ? `（${b.age}歳）` : ''}@誕生日`);
    }
    const bad = [];
    for (const d of DAYS) {
      const got = (blocks[0].d.get(d) || []).slice().sort().join(' | '), exp = want.get(d).slice().sort().join(' | ');
      if (got !== exp) bad.push(`${d}\n  Java: ${got}\n  頁:   ${exp}`);
    }
    assert.deepEqual(bad.slice(0, 3), [], `${bad.length} 日が違う`);
  });
  await t('次の予定・「あと◯分」を端末の今で決める（写しの today が古くても）', () => {
    assert.deepEqual(blocks[0].n, ['会議', '明日'], '12/20 9:00 の次は明日の会議（今日の予定は無い）');
    assert.deepEqual(blocks[1].n, ['会議', 'あと30分'], '12/21 9:30 は会議（10:00）の30分前');
    assert.deepEqual(blocks[2].n[0], '旅行', '12/28 12:00 は終日の旅行');
    assert.equal(blocks[3].n[0], '帰省', '12/31 23:30（写しの today の 11 日後）でも先の予定を拾う');
  });
}

console.log(`\n${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
