// calendar.mjs - 暦（祝日・六曜・繰り返しの広げ方）の試験。node test/calendar.mjs
// 祝日: 内閣府の「国民の祝日」CSV（https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv・2026-12-16 に取得）の 2000〜2027 年と
//   全日付が一致すること。内閣府の表は翌年分までなので、2028〜2030 年は規則から手で出した値と照らす。
import assert from 'node:assert/strict';
import * as C from '../web/sync/calendar.js';

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.message}`); }
}

const OFFICIAL = {
  2000: '01-01 01-10 02-11 03-20 04-29 05-03 05-04 05-05 07-20 09-15 09-23 10-09 11-03 11-23 12-23',
  2001: '01-01 01-08 02-11 02-12 03-20 04-29 04-30 05-03 05-04 05-05 07-20 09-15 09-23 09-24 10-08 11-03 11-23 12-23 12-24',
  2002: '01-01 01-14 02-11 03-21 04-29 05-03 05-04 05-05 05-06 07-20 09-15 09-16 09-23 10-14 11-03 11-04 11-23 12-23',
  2003: '01-01 01-13 02-11 03-21 04-29 05-03 05-05 07-21 09-15 09-23 10-13 11-03 11-23 11-24 12-23',
  2004: '01-01 01-12 02-11 03-20 04-29 05-03 05-04 05-05 07-19 09-20 09-23 10-11 11-03 11-23 12-23',
  2005: '01-01 01-10 02-11 03-20 03-21 04-29 05-03 05-04 05-05 07-18 09-19 09-23 10-10 11-03 11-23 12-23',
  2006: '01-01 01-02 01-09 02-11 03-21 04-29 05-03 05-04 05-05 07-17 09-18 09-23 10-09 11-03 11-23 12-23',
  2007: '01-01 01-08 02-11 02-12 03-21 04-29 04-30 05-03 05-04 05-05 07-16 09-17 09-23 09-24 10-08 11-03 11-23 12-23 12-24',
  2008: '01-01 01-14 02-11 03-20 04-29 05-03 05-04 05-05 05-06 07-21 09-15 09-23 10-13 11-03 11-23 11-24 12-23',
  2009: '01-01 01-12 02-11 03-20 04-29 05-03 05-04 05-05 05-06 07-20 09-21 09-22 09-23 10-12 11-03 11-23 12-23',
  2010: '01-01 01-11 02-11 03-21 03-22 04-29 05-03 05-04 05-05 07-19 09-20 09-23 10-11 11-03 11-23 12-23',
  2011: '01-01 01-10 02-11 03-21 04-29 05-03 05-04 05-05 07-18 09-19 09-23 10-10 11-03 11-23 12-23',
  2012: '01-01 01-02 01-09 02-11 03-20 04-29 04-30 05-03 05-04 05-05 07-16 09-17 09-22 10-08 11-03 11-23 12-23 12-24',
  2013: '01-01 01-14 02-11 03-20 04-29 05-03 05-04 05-05 05-06 07-15 09-16 09-23 10-14 11-03 11-04 11-23 12-23',
  2014: '01-01 01-13 02-11 03-21 04-29 05-03 05-04 05-05 05-06 07-21 09-15 09-23 10-13 11-03 11-23 11-24 12-23',
  2015: '01-01 01-12 02-11 03-21 04-29 05-03 05-04 05-05 05-06 07-20 09-21 09-22 09-23 10-12 11-03 11-23 12-23',
  2016: '01-01 01-11 02-11 03-20 03-21 04-29 05-03 05-04 05-05 07-18 08-11 09-19 09-22 10-10 11-03 11-23 12-23',
  2017: '01-01 01-02 01-09 02-11 03-20 04-29 05-03 05-04 05-05 07-17 08-11 09-18 09-23 10-09 11-03 11-23 12-23',
  2018: '01-01 01-08 02-11 02-12 03-21 04-29 04-30 05-03 05-04 05-05 07-16 08-11 09-17 09-23 09-24 10-08 11-03 11-23 12-23 12-24',
  2019: '01-01 01-14 02-11 03-21 04-29 04-30 05-01 05-02 05-03 05-04 05-05 05-06 07-15 08-11 08-12 09-16 09-23 10-14 10-22 11-03 11-04 11-23',
  2020: '01-01 01-13 02-11 02-23 02-24 03-20 04-29 05-03 05-04 05-05 05-06 07-23 07-24 08-10 09-21 09-22 11-03 11-23',
  2021: '01-01 01-11 02-11 02-23 03-20 04-29 05-03 05-04 05-05 07-22 07-23 08-08 08-09 09-20 09-23 11-03 11-23',
  2022: '01-01 01-10 02-11 02-23 03-21 04-29 05-03 05-04 05-05 07-18 08-11 09-19 09-23 10-10 11-03 11-23',
  2023: '01-01 01-02 01-09 02-11 02-23 03-21 04-29 05-03 05-04 05-05 07-17 08-11 09-18 09-23 10-09 11-03 11-23',
  2024: '01-01 01-08 02-11 02-12 02-23 03-20 04-29 05-03 05-04 05-05 05-06 07-15 08-11 08-12 09-16 09-22 09-23 10-14 11-03 11-04 11-23',
  2025: '01-01 01-13 02-11 02-23 02-24 03-20 04-29 05-03 05-04 05-05 05-06 07-21 08-11 09-15 09-23 10-13 11-03 11-23 11-24',
  2026: '01-01 01-12 02-11 02-23 03-20 04-29 05-03 05-04 05-05 05-06 07-20 08-11 09-21 09-22 09-23 10-12 11-03 11-23',
  2027: '01-01 01-11 02-11 02-23 03-21 03-22 04-29 05-03 05-04 05-05 07-19 08-11 09-20 09-23 10-11 11-03 11-23',
};
// 内閣府の表にまだ無い年（規則どおりに手で出した値。2029 の 2/12・4/30・9/24 と 2030 の 5/6・8/12・11/4 は日曜に当たった祝日の振替）
const BY_RULE = {
  2028: '01-01 01-10 02-11 02-23 03-20 04-29 05-03 05-04 05-05 07-17 08-11 09-18 09-22 10-09 11-03 11-23',
  2029: '01-01 01-08 02-11 02-12 02-23 03-20 04-29 04-30 05-03 05-04 05-05 07-16 08-11 09-17 09-23 09-24 10-08 11-03 11-23',
  2030: '01-01 01-14 02-11 02-23 03-20 04-29 05-03 05-04 05-05 05-06 07-15 08-11 08-12 09-16 09-23 10-14 11-03 11-04 11-23',
};

function computed(y) {
  const out = [];
  for (const d of C.daysInfo(`${y}-01-01`, `${y}-12-31`, [])) if (d.holiday) out.push(d.date.slice(5));
  return out.join(' ');
}

await t('祝日: 内閣府の表（2000〜2027 年）と全日付が一致', () => {
  for (const [y, list] of Object.entries(OFFICIAL)) assert.equal(computed(y), list, `${y} 年`);
});
await t('祝日: 内閣府の表にまだ無い 2028〜2030 年は規則どおりの値と一致', () => {
  for (const [y, list] of Object.entries(BY_RULE)) assert.equal(computed(y), list, `${y} 年`);
});
await t('祝日の名前（2026〜2027 年・内閣府の表の「休日」は振替休日か国民の休日）と山の日 2027-08-11', () => {
  const exp = {
    '2026-01-12': '成人の日', '2026-02-23': '天皇誕生日', '2026-05-06': '振替休日', '2026-08-11': '山の日',
    '2026-09-21': '敬老の日', '2026-09-22': '国民の休日', '2026-10-12': 'スポーツの日',
    '2027-03-21': '春分の日', '2027-03-22': '振替休日', '2027-08-11': '山の日', '2027-09-23': '秋分の日',
  };
  for (const [d, n] of Object.entries(exp)) assert.equal(C.holidayName(d), n, d);
  assert.equal(C.holidayName('2027-08-12'), null);
});

// ---- 六曜（旧暦の計算・近似の天文式）。旧暦の元日（先勝）で確かめる。日本の旧暦は日本時間の日付で決まる（中国の春節と 1 日ずれる年がある） ----
await t('六曜: 旧暦の元日は先勝（2018〜2026・2029・2030）', () => {
  for (const d of ['2018-02-16', '2019-02-05', '2020-01-25', '2021-02-12', '2022-02-01', '2023-01-22', '2024-02-10',
    '2025-01-29', '2026-02-17', '2029-02-13', '2030-02-03']) {
    assert.equal(C.rokuyo(d), '先勝', d);
    assert.deepEqual(C.lunarDate(d), { month: 1, day: 1, leap: false }, d);
  }
});
await t('六曜: 新月が日本時間の 0 時過ぎの年（2027・2028）は元日が 1 日後（2/7・1/27）', () => {
  assert.equal(C.rokuyo('2027-02-07'), '先勝');
  assert.equal(C.rokuyo('2028-01-27'), '先勝');
});
await t('六曜: 2025 年の閏 6 月（7/25〜8/22）のあと 8/23 が 7 月 1 日', () => {
  assert.deepEqual(C.lunarDate('2025-07-25'), { month: 6, day: 1, leap: true });
  assert.deepEqual(C.lunarDate('2025-08-22'), { month: 6, day: 29, leap: true });
  assert.deepEqual(C.lunarDate('2025-08-23'), { month: 7, day: 1, leap: false });
});
await t('六曜: 6 つが順に巡る（月の変わり目以外は前の日の次）', () => {
  const order = ['大安', '赤口', '先勝', '友引', '先負', '仏滅'];
  let prev = null;
  for (const d of C.daysInfo('2026-12-01', '2027-01-20', [])) {
    if (prev !== null && C.lunarDate(d.date).day !== 1) assert.equal(order.indexOf(d.rokuyo), (prev + 1) % 6, d.date);
    prev = order.indexOf(d.rokuyo);
  }
});

// ---- 繰り返し ----
await t('繰り返し: 毎週・毎月（31 日は月末へ）・毎年・除外した日・複数日・広い範囲でも欠けない', () => {
  const wk = C.expandEvent({ id: 'a', allDay: false, start: '2026-12-16T10:00', end: '2026-12-16T11:00', repeat: { freq: 'weekly', interval: 1, until: null }, exclude: ['2026-12-30'] }, '2026-12-01', '2027-01-14');
  assert.deepEqual(wk.map((e) => e.date), ['2026-12-16', '2026-12-23', '2027-01-06', '2027-01-13']);
  assert.equal(wk[0].start, '2026-12-16T10:00');
  const mo = C.expandEvent({ id: 'b', allDay: true, start: '2026-01-31', end: '2026-01-31', repeat: { freq: 'monthly', interval: 1, until: '2026-04-30' } }, '2026-01-01', '2026-12-31');
  assert.deepEqual(mo.map((e) => e.date), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  const yr = C.expandEvent({ id: 'c', allDay: true, start: '2024-02-29', end: '2024-02-29', repeat: { freq: 'yearly', interval: 1, until: null } }, '2026-01-01', '2028-12-31');
  assert.deepEqual(yr.map((e) => e.date), ['2026-02-28', '2027-02-28', '2028-02-29']);
  const multi = C.expandEvent({ id: 'd', allDay: true, start: '2026-12-30', end: '2027-01-02', repeat: null }, '2026-12-31', '2027-01-01');
  assert.deepEqual(multi.map((e) => e.date), ['2026-12-31', '2027-01-01']);
  const daily = C.expandEvent({ id: 'e', allDay: true, start: '2026-01-01', end: '2026-01-01', repeat: { freq: 'daily', interval: 1, until: null } }, '2026-01-01', '2028-12-31');
  assert.equal(daily.length, 1096);
});

// ---- 繰り返しの細かい設定（版5） ----
const dates = (ev, f, t) => C.expandEvent(ev, f, t).map((e) => e.date);
await t('繰り返し（版5）: 曜日の複数（月・水・金）・開始日が指定の曜日でなければ開始日は回に入らない・occurrence が付く', () => {
  // 2026-12-16 は水
  const ev = { id: 'w', allDay: false, start: '2026-12-15T07:00', end: '2026-12-15T08:00', repeat: { freq: 'weekly', interval: 1, until: null, weekdays: [1, 3, 5] } };
  assert.deepEqual(dates(ev, '2026-12-14', '2026-12-27'), ['2026-12-16', '2026-12-18', '2026-12-21', '2026-12-23', '2026-12-25']);
  const it = C.expandEvent(ev, '2026-12-16', '2026-12-16')[0];
  assert.equal(it.occurrence, '2026-12-16');
  assert.equal(it.start, '2026-12-16T07:00');
  assert.equal(it.end, '2026-12-16T08:00');
  assert.equal(C.expandEvent({ id: 'n', allDay: true, start: '2026-12-16', end: '2026-12-16', repeat: null }, '2026-12-16', '2026-12-16')[0].occurrence, null, '繰り返し無しは null');
});
await t('繰り返し（版5）: 隔週の複数曜日（火・木）は開始日の週（月曜はじまり）から1週おき・until を含む・遠い範囲でも同じ週の並び', () => {
  // 2026-12-14（月）の週が 0 週目。開始は 12-17（木）
  const ev = { id: 'b', allDay: true, start: '2026-12-17', end: '2026-12-17', repeat: { freq: 'weekly', interval: 2, until: '2027-01-14', weekdays: [4, 2] } };
  assert.deepEqual(dates(ev, '2026-12-01', '2027-02-28'), ['2026-12-17', '2026-12-29', '2026-12-31', '2027-01-12', '2027-01-14']);
  const far = { ...ev, repeat: { freq: 'weekly', interval: 2, until: null, weekdays: [2, 4] } };
  // 2027-12-13（月）は 12-14 から 52 週後＝偶数＝回の週
  assert.deepEqual(dates(far, '2027-12-13', '2027-12-26'), ['2027-12-14', '2027-12-16']);
  assert.deepEqual(dates(far, '2027-12-20', '2027-12-26'), []);
  // 曜日1つだけ＝今までの毎週と同じ
  const one = { id: 'o', allDay: true, start: '2026-12-16', end: '2026-12-16', repeat: { freq: 'weekly', interval: 2, until: null, weekdays: [3] } };
  const old = { ...one, repeat: { freq: 'weekly', interval: 2, until: null } };
  assert.deepEqual(dates(one, '2026-12-01', '2027-06-30'), dates(old, '2026-12-01', '2027-06-30'));
});
await t('繰り返し（版5）: 第N何曜日（第2火）・第5の無い月は飛ばす・最後の何曜日（最終金）・隔月・年をまたぐ', () => {
  const second = { id: 's', allDay: false, start: '2026-01-13T19:00', end: '2026-01-13T20:00', repeat: { freq: 'monthly', interval: 1, until: null, nth: 2, weekday: 2 } };
  assert.deepEqual(dates(second, '2026-01-01', '2026-06-30'), ['2026-01-13', '2026-02-10', '2026-03-10', '2026-04-14', '2026-05-12', '2026-06-09']);
  const fifth = { id: 'f', allDay: true, start: '2026-01-01', end: '2026-01-01', repeat: { freq: 'monthly', interval: 1, until: null, nth: 5, weekday: 4 } };
  assert.deepEqual(dates(fifth, '2026-01-01', '2026-12-31'), ['2026-01-29', '2026-04-30', '2026-07-30', '2026-10-29', '2026-12-31']);
  const last = { id: 'l', allDay: true, start: '2026-11-01', end: '2026-11-01', repeat: { freq: 'monthly', interval: 1, until: null, nth: -1, weekday: 5 } };
  assert.deepEqual(dates(last, '2026-11-01', '2027-03-31'), ['2026-11-27', '2026-12-25', '2027-01-29', '2027-02-26', '2027-03-26']);
  const bi = { ...last, repeat: { freq: 'monthly', interval: 2, until: '2027-03-31', nth: -1, weekday: 5 } };
  assert.deepEqual(dates(bi, '2026-01-01', '2027-12-31'), ['2026-11-27', '2027-01-29', '2027-03-26']);
  // 開始日より前の回は出さない（開始 1/20 は第2火 1/13 の後）
  assert.deepEqual(dates({ ...second, start: '2026-01-20T19:00', end: '2026-01-20T20:00' }, '2026-01-01', '2026-02-28'), ['2026-02-10']);
  assert.equal(C.nthWeekdayNum(2026, 2, 5, 0), null, '2026 年 2 月に第5日曜は無い');
});
await t('繰り返し（版5）: 何日か続く回は範囲の手前から掛かる分も出る・isOccurrence・skip で回を丸ごと除く', () => {
  const ev = { id: 'm', allDay: true, start: '2026-12-18', end: '2026-12-20', repeat: { freq: 'weekly', interval: 1, until: null, weekdays: [5] } };
  assert.deepEqual(dates(ev, '2026-12-27', '2026-12-27'), ['2026-12-27'], '12-25（金）からの回の3日目');
  assert.equal(C.expandEvent(ev, '2026-12-27', '2026-12-27')[0].occurrence, '2026-12-25');
  assert.equal(C.isOccurrence(ev, '2026-12-25'), true);
  assert.equal(C.isOccurrence(ev, '2026-12-26'), false, '回の途中の日は回の始まりではない');
  assert.equal(C.isOccurrence(ev, '2026-12-11'), false, '開始より前');
  assert.deepEqual(C.expandEvent(ev, '2026-12-18', '2027-01-03', new Set(['2026-12-25'])).map((e) => e.date),
    ['2026-12-18', '2026-12-19', '2026-12-20', '2027-01-01', '2027-01-02', '2027-01-03']);
});
await t('繰り返しの形: normalizeRepeat は読めない値を落とし、checkRepeat は Error', () => {
  assert.deepEqual(C.normalizeRepeat({ freq: 'weekly', interval: '2', weekdays: [5, 1, 1, 9], until: '' }), { freq: 'weekly', interval: 2, until: null, weekdays: [1, 5] });
  assert.deepEqual(C.normalizeRepeat({ freq: 'monthly', nth: 6, weekday: 1 }), { freq: 'monthly', interval: 1, until: null }, '第6は無い＝日付の毎月');
  assert.deepEqual(C.normalizeRepeat({ freq: 'weekly', nth: 1, weekday: 1 }), { freq: 'weekly', interval: 1, until: null }, 'nth は monthly だけ');
  assert.equal(C.normalizeRepeat({ freq: 'hourly' }), null);
  assert.equal(C.checkRepeat(null), null);
  assert.deepEqual(C.checkRepeat({ freq: 'monthly', interval: 1, nth: -1, weekday: 0 }), { freq: 'monthly', interval: 1, until: null, nth: -1, weekday: 0 });
  for (const bad of [{ freq: 'x' }, { freq: 'weekly', weekdays: [7] }, { freq: 'daily', weekdays: [1] }, { freq: 'monthly', nth: 0, weekday: 1 },
    { freq: 'monthly', nth: 1 }, { freq: 'weekly', interval: 0 }, { freq: 'weekly', until: '12/31' }]) {
    assert.throws(() => C.checkRepeat(bad), /繰り返しの設定が正しくありません/, JSON.stringify(bad));
  }
});

// ---- リマインダー（版5） ----
const at = (y, m, d, hh, mm) => new Date(y, m - 1, d, hh, mm).getTime();
await t('リマインダー: 何分前・前の日の 20 時・当日の朝・終日の予定（0:00 が基準）・月と年をまたぐ', () => {
  const occ = { start: '2027-01-01T09:30', allDay: false, reminders: [10, { days: 1, time: '20:00' }, { days: 0, time: '07:00' }, 0] };
  assert.deepEqual(C.reminderTimes(occ).map((r) => r.at), [at(2027, 1, 1, 9, 20), at(2026, 12, 31, 20, 0), at(2027, 1, 1, 7, 0), at(2027, 1, 1, 9, 30)]);
  const allDay = { start: '2026-03-01', allDay: true, reminders: [{ days: 1, time: '20:00' }, 60, { days: 7, time: '09:00' }] };
  assert.deepEqual(C.reminderTimes(allDay).map((r) => r.at), [at(2026, 2, 28, 20, 0), at(2026, 2, 28, 23, 0), at(2026, 2, 22, 9, 0)]);
  assert.equal(C.reminderTimes({ start: '2026-12-16T10:00', allDay: false, reminders: [] }).length, 0);
});
await t('リマインダーの形: normalizeReminders は読めない物・同じ物を落として5つまで。checkReminders は6つ以上・読めない値で Error', () => {
  assert.deepEqual(C.normalizeReminders([30, '15', -5, 1.5, { days: 1, time: '20:00' }, { days: 1, time: '20:00' }, { days: 1, time: '25:00' }, 30, null]),
    [30, 15, { days: 1, time: '20:00' }]);
  assert.deepEqual(C.normalizeReminders([1, 2, 3, 4, 5, 6]), [1, 2, 3, 4, 5]);
  assert.deepEqual(C.normalizeReminders('x'), []);
  assert.deepEqual(C.checkReminders([10, 10, { days: 0, time: '07:00' }]), [10, { days: 0, time: '07:00' }]);
  assert.throws(() => C.checkReminders([1, 2, 3, 4, 5, 6]), /リマインダーは5つまでです/);
  assert.throws(() => C.checkReminders([{ days: 1 }]), /リマインダーの設定が正しくありません/);
  assert.throws(() => C.checkReminders([-1]), /リマインダーの設定が正しくありません/);
  assert.throws(() => C.checkReminders({}), /リマインダーの設定が正しくありません/);
});

// ---- 通知の本文の日時（人が読む形・アプリのウィジェットが読む形） ----
await t('通知の本文の日時: 同じ日・日をまたぐ・終日・何日か続く終日・終わりが無い・読めない', () => {
  assert.equal(C.noticeWhen('2026-12-16T22:32', '2026-12-16T23:32', false), '12月16日(水) 22:32〜23:32');
  assert.equal(C.noticeWhen('2026-12-16T22:32', '2026-12-17T01:00', false), '12月16日(水) 22:32〜12月17日(木) 01:00');
  assert.equal(C.noticeWhen('2026-12-31T23:00', '2027-01-01T01:00', false), '12月31日(木) 23:00〜1月1日(金) 01:00');
  assert.equal(C.noticeWhen('2026-12-16', '2026-12-16', true), '12月16日(水) 終日');
  assert.equal(C.noticeWhen('2026-12-16', undefined, true), '12月16日(水) 終日');
  assert.equal(C.noticeWhen('2026-12-16', '2026-12-18', true), '12月16日(水)〜12月18日(金) 終日');
  assert.equal(C.noticeWhen('2026-12-16T09:05', undefined, false), '12月16日(水) 09:05');
  assert.equal(C.noticeWhen('2026-12-16T09:05', '2026-12-16T09:05', false), '12月16日(水) 09:05');
  assert.equal(C.noticeWhen('2027-01-01', '2027-01-01', false), '1月1日(金) 終日', '時刻の無い値は終日として読む');
  assert.equal(C.noticeWhen('へんな値', 'x', false), 'へんな値');
  assert.ok(!/T\d\d:\d\d|Z\b|\d{4}-\d\d-\d\d/.test(C.noticeWhen('2026-12-16T22:32', '2026-12-16T23:32', false)), 'ISO の形を含まない');
});


// ---- 「すべての日」で繰り返しを直す時の、並びの動かし方と回の写し（2026-12-21） ----
await t('reanchorStart: 日付を変えなければ動かさない・同じ形なら開いた回を動かした分だけ（毎日・毎週は日数・毎月は月と日・毎年は年）・形が変われば開いた回に乗る一番早い回', () => {
  const wk = { freq: 'weekly', interval: 1, until: null };
  assert.equal(C.reanchorStart('2027-03-01T10:00', wk, wk, '2027-04-05', '2027-04-05'), '2027-03-01', '日付が同じなら元の開始日のまま');
  assert.equal(C.reanchorStart('2027-03-01', wk, wk, '2027-04-05', '2027-04-06'), '2027-03-02');
  assert.equal(C.reanchorStart('2027-03-01', wk, wk, '2027-03-15', '2027-03-10'), '2027-02-24');
  const mo = { freq: 'monthly', interval: 1, until: null };
  assert.equal(C.reanchorStart('2027-01-31', mo, mo, '2027-02-28', '2027-02-28'), '2027-01-31', '2/28 に切り詰められた回を開いても 31 日のまま');
  assert.equal(C.reanchorStart('2027-01-31', mo, mo, '2027-03-31', '2027-03-30'), '2027-01-30');
  assert.equal(C.reanchorStart('2027-01-31', mo, mo, '2027-02-28', '2027-03-31'), null, '動かした先の 2 月に 31 日が無い');
  const ye = { freq: 'yearly', interval: 1, until: null };
  assert.equal(C.reanchorStart('2024-02-29', ye, ye, '2027-02-28', '2027-03-01'), '2024-03-01');
  assert.equal(C.reanchorStart('2024-02-29', ye, ye, '2027-02-28', '2028-02-29'), null, '動かした先の年に 2/29 が無い');
  const nth = { freq: 'monthly', interval: 1, until: null, nth: 5, weekday: 2 };
  assert.equal(C.reanchorStart('2027-03-30', nth, nth, '2027-08-31', '2027-09-07'), '2027-04-01', '動かした先の月に第5火曜が無い時は月の初め（mapOccurrence が止める）');
  // 形が変わる
  assert.equal(C.reanchorStart('2027-03-01', wk, { ...wk, interval: 2 }, '2027-03-15', '2027-03-15'), '2027-03-01');
  assert.equal(C.reanchorStart('2027-03-01', wk, { ...wk, interval: 3 }, '2027-03-29', '2027-03-29'), '2027-03-08');
  assert.equal(C.reanchorStart('2027-03-01', wk, mo, '2027-03-15', '2027-03-15'), '2027-03-15');
  assert.equal(C.reanchorStart('2027-03-20', wk, { ...wk, interval: 2 }, '2027-03-27', '2027-03-13'), '2027-03-13', '元の始まりより前へ動かした時は動かした日');
  assert.equal(C.reanchorStart('2027-03-01', wk, null, '2027-03-15', '2027-03-15'), '2027-03-15', '繰り返しが無くなる時は動かした日');
});

await t('mapOccurrence: 同じ形で開始日が動いた時の、元の回の行き先（毎日・毎週は番号・曜日つきの毎週は並びの番号・毎月は月・毎年は年）。回の無い月・年は null', () => {
  const wk = { freq: 'weekly', interval: 2, until: null };
  assert.equal(C.mapOccurrence('2027-03-01', '2027-03-02', wk, '2027-03-15'), '2027-03-16');
  assert.equal(C.mapOccurrence('2027-03-01', '2027-03-02', wk, '2027-03-08'), null, '並びに乗らない日');
  assert.equal(C.mapOccurrence('2027-03-01', '2027-03-02', wk, '2027-02-22'), null, '開始より前');
  const wd = { freq: 'weekly', interval: 1, until: null, weekdays: [1, 3] };
  assert.equal(C.mapOccurrence('2027-03-01', '2027-03-08', wd, '2027-03-10'), '2027-03-17', '月・水の 2 番目＝水曜は 1 週後ろの水曜');
  const mo = { freq: 'monthly', interval: 1, until: null };
  assert.equal(C.mapOccurrence('2027-01-31', '2027-01-30', mo, '2027-02-28'), '2027-02-28');
  assert.equal(C.mapOccurrence('2027-01-31', '2027-01-30', mo, '2027-03-31'), '2027-03-30');
  const nth = { freq: 'monthly', interval: 1, until: null, nth: 5, weekday: 2 };
  assert.equal(C.mapOccurrence('2027-03-30', '2027-04-01', nth, '2027-03-30'), null, '4 月に第5火曜は無い');
  assert.equal(C.mapOccurrence('2027-03-30', '2027-06-01', nth, '2027-03-30'), '2027-06-29');
  const ye = { freq: 'yearly', interval: 2, until: null };
  assert.equal(C.mapOccurrence('2024-02-29', '2024-03-01', ye, '2026-02-28'), '2026-03-01');
  assert.equal(C.mapOccurrence('2024-02-29', '2024-03-01', ye, '2025-02-28'), null, '2 年ごとの並びに乗らない年');
  assert.ok(C.sameShape(wk, { ...wk, until: '2030-01-01' }), '終わりの日は形に含めない');
  assert.ok(!C.sameShape(wk, { ...wk, interval: 1 }));
  assert.ok(!C.sameShape(null, null));
});


await t('査読の直し（2026-12-21）: 曜日つきの毎週の形・直した回を開いた時の動かした分・日を変えない月（年）の移動・形が変わる時の曜日つき毎週の最初の回', () => {
  const wk = { freq: 'weekly', interval: 1, until: null };
  assert.ok(C.sameShape(wk, { ...wk, weekdays: [1] }, '2027-03-01', '2027-03-01'), '曜日の無い毎週＝開始日の曜日');
  assert.ok(C.sameShape(wk, { ...wk, weekdays: [2] }, '2027-03-01', '2027-03-02'), '月曜1つ→火曜1つで開始日も1日動いた形は同じ形');
  assert.ok(!C.sameShape(wk, { ...wk, weekdays: [2] }, '2027-03-01', '2027-03-01'), '開始日が動かないのに曜日だけ変わったら別の形');
  assert.ok(!C.sameShape(wk, { ...wk, weekdays: [2] }), '開始日が無ければ今まで通り（曜日の有無で別）');
  const wd = { ...wk, weekdays: [1, 3] };
  assert.equal(C.reanchorStart('2027-03-01', wd, wd, '2027-03-08', '2027-03-10'), '2027-03-01', '同じ週の別の曜日へは動かさない');
  assert.equal(C.reanchorStart('2027-03-01', wd, wd, '2027-03-08', '2027-03-15'), '2027-03-08', '1週後ろへは動かす');
  assert.equal(C.reanchorStart('2027-03-01', wk, { ...wk, weekdays: [2] }, '2027-04-05', '2027-04-06'), '2027-03-02');
  // 毎日（日曜 2/28 始まり）の水曜 3/17 を開いて「毎週 月・水」に → 元の始まり以降で一番早い回は 3/1（月曜）。開いた回と同じ水曜の 3/3 から始めない
  assert.equal(C.reanchorStart('2027-02-28', { freq: 'daily', interval: 1, until: null }, { ...wk, weekdays: [1, 3] }, '2027-03-17', '2027-03-17'), '2027-03-01');
  const mo = { freq: 'monthly', interval: 1, until: null };
  assert.equal(C.reanchorStart('2027-01-31', mo, mo, '2027-02-28', '2027-03-28'), null, '2/28 に切り詰められた回の月だけ動かしても決まりの 31 日を縮めない');
  assert.equal(C.reanchorStart('2027-01-15', mo, mo, '2027-02-15', '2027-03-15'), '2027-02-15');
  const ye = { freq: 'yearly', interval: 1, until: null };
  assert.equal(C.reanchorStart('2024-02-29', ye, ye, '2026-02-28', '2027-02-28'), null, '毎年 2/29 を 2/28 の年だけ動かしても縮めない');
  assert.equal(C.reanchorStart('2024-02-29', ye, ye, '2028-02-29', '2029-02-28'), '2025-02-28', '日を変えたら、その日が決まり');
  assert.equal(C.movedOpened(mo, '2027-02-15', '2027-03-01', '2027-04-01'), '2027-03-15', '直した回（3/1）を 4/1 へ＝1 か月後ろ・日は 15 のまま');
  assert.equal(C.movedOpened(wk, '2027-03-08', '2027-03-09', '2027-03-12'), '2027-03-11', '毎週は日数');
  assert.equal(C.movedOpened(mo, '2027-02-15', '2027-02-15', '2027-03-20'), '2027-03-20', '直していない回は画面の日のまま');
  assert.equal(C.mapOccurrence('2027-03-01', '2027-03-02', { ...wk, weekdays: [2] }, '2027-03-15'), '2027-03-16', '曜日つき毎週の回は開始日が動いた日数のまま');
});

await t('入力の候補: 題と時刻が同じ物は1つ・消した予定とこの日だけの記録は数えない・繰り返しは1件・新しい順（入れた時と予定の日の早い方）', () => {
  const hlc = (ms, c = 0) => `${String(ms).padStart(13, '0')}:${String(c).padStart(5, '0')}:a`;
  const now = Date.parse('2027-06-15T12:00');
  let n = 0;
  const ev = (title, start, end, extra = {}) => ({ id: 'ev-' + String(++n).padStart(12, '0'), title, allDay: start.length === 10, start, end, members: [], color: null, memo: '', reminders: [], private: false, updatedBy: 'me', hlc: hlc(now), ...extra });
  const list = C.suggestEvents([
    ev('歯医者', '2027-05-01T10:00', '2027-05-01T11:00', { memo: '古い' }),
    ev('歯医者', '2027-05-20T10:00', '2027-05-20T11:00', { memo: '新しい' }),
    ev('歯医者', '2027-05-10T15:00', '2027-05-10T16:00'),
    ev('習字', '2027-01-05T16:00', '2027-01-05T17:00', { repeat: { freq: 'weekly', interval: 1, until: null } }),
    ev('旅行', '2027-04-01', '2027-04-03'),
    ev('夜勤', '2027-03-01T22:00', '2027-03-02T06:00'),
    ev('消した', '2027-06-01T10:00', '2027-06-01T11:00', { deleted: true }),
    ev('直した回', '2027-06-02T10:00', '2027-06-02T11:00', { of: 'x', occ: '2027-06-02' }),
    ev('  ', '2027-06-03T10:00', '2027-06-03T11:00'),
    ev('先の予定', '2027-12-01T10:00', '2027-12-01T11:00', { hlc: hlc(now - 1000) }),
    ev('後に入れた先の予定', '2027-11-01T10:00', '2027-11-01T11:00'),
  ], 'me');
  assert.deepEqual(list.map((c) => [c.title, c.startTime, c.count]), [
    ['後に入れた先の予定', '10:00', 1], ['先の予定', '10:00', 1], ['歯医者', '10:00', 2], ['歯医者', '15:00', 1], ['旅行', '', 1], ['夜勤', '22:00', 1], ['習字', '16:00', 1],
  ]);
  assert.equal(list[2].memo, '新しい', 'まとめた物は一番新しい中身');
  assert.deepEqual([list[4].allDay, list[4].spanDays, list[5].spanDays, list[5].endTime], [true, 2, 1, '06:00']);
});

await t('入力の候補: 持ち主の予定だけ。作った予定は最初に入れた人（自分が参加者でも他の人の物は出ない）・取り込んだ予定は参加する人に自分がいる時だけ・持ち主が決まらなければ出ない', () => {
  const ev = (id, title, extra) => ({ id, title, allDay: true, start: '2027-05-01', end: '2027-05-01', members: [], hlc: '1800000000000:00000:a', ...extra });
  const records = [
    ev('ev-000000000001', '自分が入れた', { updatedBy: 'me', members: ['mama'] }),
    ev('ev-000000000002', '相手が入れた（自分も参加）', { updatedBy: 'mama', members: ['me'] }),
    ev('ev-000000000003', '自分が入れて相手が直した', { updatedBy: 'mama', author: 'me' }),
    ev('ev-000000000004', '相手が入れて自分が直した', { updatedBy: 'me', author: 'mama' }),
    ev('ev-000000000005~s~2027-05-01~abc', '独立させた回', { updatedBy: 'me' }),
    ev('pi5-1', '取り込み・自分が参加', { updatedBy: 'mama', members: ['mama', 'me'] }),
    ev('pi5-2', '取り込み・相手だけ', { updatedBy: 'me', members: ['mama'] }),
    ev('pi5-3', '取り込み・全員', { updatedBy: 'me', members: [] }),
  ];
  const titles = (me) => C.suggestEvents(records, me).map((c) => c.title).sort();
  assert.deepEqual(titles('me'), ['取り込み・自分が参加', '独立させた回', '自分が入れた', '自分が入れて相手が直した'].sort());
  assert.deepEqual(titles('mama'), ['取り込み・相手だけ', '取り込み・自分が参加', '相手が入れた（自分も参加）', '相手が入れて自分が直した'].sort());
  assert.deepEqual(titles(null), []);
});

await t('終わりの日が読めない予定も、始まりの日には出る（表示から消えない）', () => {
  const list = C.expandEvent({ id: 'x', title: 'x', allDay: true, start: '2027-05-01', end: 'zz' }, '2027-05-01', '2027-05-31');
  assert.deepEqual(list.map((e) => [e.date, e.end]), [['2027-05-01', '2027-05-01']]);
});

await t('2/29 生まれの誕生日: 平年は 2/28・うるう年は 2/29 だけ', () => {
  const on = (y) => C.daysInfo(`${y}-02-27`, `${y}-03-01`, [{ id: 'm', birthday: '2016-02-29' }]).filter((d) => d.birthdays.length).map((d) => [d.date, d.birthdays[0].age]);
  assert.deepEqual(on(2027), [['2027-02-28', 11]]);
  assert.deepEqual(on(2028), [['2028-02-29', 12]]);
});

console.log(`\n${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
