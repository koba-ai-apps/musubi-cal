// calendar.js - 暦の計算（祝日・六曜・誕生日・繰り返しの広げ方）。日付は 'YYYY-MM-DD' の文字列で扱い、端末の時差に左右されない（UTC の日番号で数える）。
// 祝日: 日本の規則から計算（春分・秋分は 1980〜2099 の近似式・振替休日・国民の休日・2019〜2021 の特例）。
// 六曜: 旧暦（新月と二十四節気の中気から月を決める）を天文の近似式で求め、(旧暦の月 + 日) % 6 で決める。

const DAY = 86400000;

export function pad(n) { return n < 10 ? '0' + n : String(n); }

// ---------- 日付の部品（UTC の日番号） ----------
export function dayNum(s) {
  const p = String(s).slice(0, 10).split('-').map(Number);
  return Math.round(Date.UTC(p[0], p[1] - 1, p[2]) / DAY);
}
export function isoOf(n) {
  const d = new Date(n * DAY);
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}
export function addDaysIso(s, n) { return isoOf(dayNum(s) + n); }
function dowOf(n) { return ((n % 7) + 11) % 7; } // 0=日（1970-01-01 は木＝4）
function ymd(s) { const p = String(s).slice(0, 10).split('-').map(Number); return { y: p[0], m: p[1], d: p[2] }; }
function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

// ---------- 祝日 ----------
const yearCache = new Map();

function nthMonday(y, m, nth) {
  const first = dayNum(`${y}-${pad(m)}-01`);
  const off = (1 - dowOf(first) + 7) % 7;
  return first + off + 7 * (nth - 1);
}
function equinox(y, autumn) {
  const k = y - 1980;
  const base = autumn ? 23.2488 : 20.8431;
  return Math.floor(base + 0.242194 * k - Math.floor(k / 4));
}

function holidaysOfYear(y) {
  if (yearCache.has(y)) return yearCache.get(y);
  const h = new Map(); // 日番号 → 名前
  const add = (m, d, name) => h.set(dayNum(`${y}-${pad(m)}-${pad(d)}`), name);
  const addN = (n, name) => h.set(n, name);
  add(1, 1, '元日');
  addN(y >= 2000 ? nthMonday(y, 1, 2) : dayNum(`${y}-01-15`), '成人の日');
  if (y >= 1967) add(2, 11, '建国記念の日');
  if (y >= 2020) add(2, 23, '天皇誕生日');
  add(3, equinox(y, false), '春分の日');
  if (y >= 2007) add(4, 29, '昭和の日'); else if (y >= 1989) add(4, 29, 'みどりの日'); else add(4, 29, '天皇誕生日');
  add(5, 3, '憲法記念日');
  if (y >= 2007) add(5, 4, 'みどりの日');
  add(5, 5, 'こどもの日');
  if (y === 2020) addN(dayNum('2020-07-23'), '海の日');
  else if (y === 2021) addN(dayNum('2021-07-22'), '海の日');
  else if (y >= 2003) addN(nthMonday(y, 7, 3), '海の日');
  else if (y >= 1996) add(7, 20, '海の日');
  if (y === 2020) add(8, 10, '山の日');
  else if (y === 2021) add(8, 8, '山の日');
  else if (y >= 2016) add(8, 11, '山の日');
  addN(y >= 2003 ? nthMonday(y, 9, 3) : dayNum(`${y}-09-15`), '敬老の日');
  add(9, equinox(y, true), '秋分の日');
  if (y === 2020) addN(dayNum('2020-07-24'), 'スポーツの日');
  else if (y === 2021) addN(dayNum('2021-07-23'), 'スポーツの日');
  else if (y >= 2020) addN(nthMonday(y, 10, 2), 'スポーツの日');
  else if (y >= 2000) addN(nthMonday(y, 10, 2), '体育の日');
  else add(10, 10, '体育の日');
  add(11, 3, '文化の日');
  add(11, 23, '勤労感謝の日');
  if (y >= 1989 && y <= 2018) add(12, 23, '天皇誕生日');
  if (y === 2019) {
    add(4, 30, '休日'); add(5, 1, '天皇の即位の日'); add(5, 2, '休日'); add(10, 22, '即位礼正殿の儀の行われる日');
  }
  // 国民の休日（前後が祝日の平日）
  const days = [...h.keys()].sort((a, b) => a - b);
  for (const n of days) {
    const mid = n + 1;
    if (h.has(mid) || !h.has(n + 2) || dowOf(mid) === 0) continue;
    if (y >= 1986) h.set(mid, '国民の休日');
  }
  // 振替休日（日曜の祝日の次の、祝日でない日。1973 年から）
  if (y >= 1973) {
    for (const n of [...h.keys()].sort((a, b) => a - b)) {
      if (dowOf(n) !== 0) continue;
      let t = n + 1;
      while (h.has(t)) t++;
      h.set(t, '振替休日');
    }
  }
  yearCache.set(y, h);
  return h;
}

export function holidayName(dateStr) {
  const y = ymd(dateStr).y;
  const n = dayNum(dateStr);
  // 年またぎの振替（12/31 は無いが念のため前年も見る）
  return holidaysOfYear(y).get(n) || null;
}

// ---------- 六曜（旧暦） ----------
const ROKUYO = ['大安', '赤口', '先勝', '友引', '先負', '仏滅'];
const D2R = Math.PI / 180;
const DELTA_T_DAYS = 69 / 86400; // TT と UT の差（2020 年代の近似）
const JD_UNIX = 2440587.5;

function sinD(deg) { return Math.sin(deg * D2R); }

/** k 番目の新月（k=0 が 2000-01-06 の新月）の JST の日番号（UTC の日番号と同じ数え方） */
const newMoonCache = new Map();
function newMoonJstDay(k) {
  if (newMoonCache.has(k)) return newMoonCache.get(k);
  const T = k / 1236.85;
  let jde = 2451550.09766 + 29.530588861 * k + 0.00015437 * T * T - 0.00000015 * T * T * T + 0.00000000073 * T ** 4;
  const E = 1 - 0.002516 * T - 0.0000074 * T * T;
  const M = 2.5534 + 29.1053567 * k - 0.0000014 * T * T - 0.00000011 * T ** 3;
  const Mp = 201.5643 + 385.81693528 * k + 0.0107582 * T * T + 0.00001238 * T ** 3 - 0.000000058 * T ** 4;
  const F = 160.7108 + 390.67050284 * k - 0.0016118 * T * T - 0.00000227 * T ** 3 + 0.000000011 * T ** 4;
  const O = 124.7746 - 1.56375588 * k + 0.0020672 * T * T + 0.00000215 * T ** 3;
  jde += -0.4072 * sinD(Mp) + 0.17241 * E * sinD(M) + 0.01608 * sinD(2 * Mp) + 0.01039 * sinD(2 * F)
    + 0.00739 * E * sinD(Mp - M) - 0.00514 * E * sinD(Mp + M) + 0.00208 * E * E * sinD(2 * M)
    - 0.00111 * sinD(Mp - 2 * F) - 0.00057 * sinD(Mp + 2 * F) + 0.00056 * E * sinD(2 * Mp + M)
    - 0.00042 * sinD(3 * Mp) + 0.00042 * E * sinD(M + 2 * F) + 0.00038 * E * sinD(M - 2 * F)
    - 0.00024 * E * sinD(2 * Mp - M) - 0.00017 * sinD(O) - 0.00007 * sinD(Mp + 2 * M)
    + 0.00004 * sinD(2 * Mp - 2 * F) + 0.00004 * sinD(3 * M) + 0.00003 * sinD(Mp + M - 2 * F)
    + 0.00003 * sinD(2 * Mp + 2 * F) - 0.00003 * sinD(Mp + M + 2 * F) + 0.00003 * sinD(Mp - M + 2 * F)
    - 0.00002 * sinD(Mp - M - 2 * F) - 0.00002 * sinD(3 * Mp + M) + 0.00002 * sinD(4 * Mp);
  const jdUt = jde - DELTA_T_DAYS;
  const jstMs = (jdUt - JD_UNIX) * DAY + 9 * 3600 * 1000;
  const day = Math.floor(jstMs / DAY);
  newMoonCache.set(k, day);
  return day;
}

/** 太陽の見かけの黄経（度・0〜360）。日番号 n の JST 0 時（＝UT の前日 15 時）の時点。 */
function sunLongitudeAtJstMidnight(n) {
  const jd = n + JD_UNIX - 9 / 24;
  const T = (jd - 2451545) / 36525;
  const L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  const M = 357.52911 + 35999.05029 * T - 0.0001537 * T * T;
  const C = (1.914602 - 0.004817 * T - 0.000014 * T * T) * sinD(M) + (0.019993 - 0.000101 * T) * sinD(2 * M) + 0.000289 * sinD(3 * M);
  const om = 125.04 - 1934.136 * T;
  const lon = L0 + C - 0.00569 - 0.00478 * sinD(om);
  return ((lon % 360) + 360) % 360;
}

const monthNumCache = new Map();
/** k 番目の新月で始まる旧暦の月の { start, end(次の月の初日), num, leap } */
function lunarMonth(k) {
  if (monthNumCache.has(k)) return monthNumCache.get(k);
  const r = lunarMonthCalc(k);
  monthNumCache.set(k, r);
  return r;
}
function lunarMonthCalc(k) {
  const start = newMoonJstDay(k);
  const end = newMoonJstDay(k + 1);
  const a = sunLongitudeAtJstMidnight(start);
  const b = sunLongitudeAtJstMidnight(end);
  const ia = Math.floor(a / 30), ib = Math.floor(b / 30);
  if (ia !== ib) {
    // 中気（30 度の倍数）がこの月の中にある → 月の番号が決まる（黄経 330=1月・0=2月 … 270=11月・300=12月）
    const lam = (ib * 30) % 360;
    return { start, end, num: ((lam / 30 + 1) % 12) + 1, leap: false };
  }
  // 中気が無い月は閏月＝前の月と同じ番号
  const prev = lunarMonth(k - 1);
  return { start, end, num: prev.num, leap: true };
}

function lunarOf(dateStr) {
  const n = dayNum(dateStr);
  let k = Math.round((n - 10962) / 29.530588861); // 2000-01-06 ＝ 日番号 10962
  while (newMoonJstDay(k) > n) k--;
  while (newMoonJstDay(k + 1) <= n) k++;
  const m = lunarMonth(k);
  return { month: m.num, day: n - m.start + 1, leap: m.leap };
}

export function rokuyo(dateStr) {
  const l = lunarOf(dateStr);
  return ROKUYO[(l.month + l.day) % 6];
}

/** 旧暦の { month, day, leap }（試験用） */
export function lunarDate(dateStr) { return lunarOf(dateStr); }

// ---------- 誕生日 ----------
/** 日ごとの { date, rokuyo, holiday, birthdays:[{memberId, age}] }。members は [{id, birthday}] */
export function daysInfo(from, to, members) {
  const out = [];
  const a = dayNum(from), b = dayNum(to);
  for (let n = a; n <= b && n - a < 4000; n++) {
    const ds = isoOf(n);
    const mmdd = ds.slice(5);
    const y = Number(ds.slice(0, 4));
    const birthdays = [];
    for (const m of members) {
      if (m.birthday && m.birthday.slice(5) === mmdd) {
        const by = Number(m.birthday.slice(0, 4));
        const age = by > 1900 ? y - by : null;
        birthdays.push({ memberId: m.id, age: age !== null && age >= 0 ? age : null });
      }
    }
    out.push({ date: ds, rokuyo: rokuyo(ds), holiday: holidayName(ds), birthdays });
  }
  return out;
}

// ---------- 繰り返しの広げ方 ----------
// repeat の形（版5）: { freq: 'daily'|'weekly'|'monthly'|'yearly', interval, until,
//   weekdays?: [0..6]（weekly だけ・0=日。複数可。無い・空なら開始日の曜日＝今までの毎週）,
//   nth?: 1..5 か -1（monthly だけ・第N何曜日／-1＝最後の何曜日）, weekday?: 0..6（nth と組で使う） }
// 隔週（interval 2 以上の weekly）の週の数え方は、開始日の週（月曜はじまり）を 0 週目として interval おき（前の予定表と同じ）。
// 曜日の指定がある時は、開始日がその曜日でなくても開始日は回に入らない（開始日以降の、指定の曜日の日だけ）。

/** 受け取った repeat を、決まった形にそろえる（読めない値は落とす）。繰り返し無しは null */
export function normalizeRepeat(r) {
  if (!r || typeof r !== 'object' || !['daily', 'weekly', 'monthly', 'yearly'].includes(r.freq)) return null;
  const out = {
    freq: r.freq, interval: Math.max(1, Math.min(99, Math.floor(Number(r.interval)) || 1)),
    until: typeof r.until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.until) ? r.until : null,
  };
  if (r.freq === 'weekly' && Array.isArray(r.weekdays)) {
    const w = [...new Set(r.weekdays.map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort();
    if (w.length) out.weekdays = w;
  }
  if (r.freq === 'monthly' && r.nth != null) {
    const n = Number(r.nth), wd = Number(r.weekday);
    if ((n === -1 || (Number.isInteger(n) && n >= 1 && n <= 5)) && Number.isInteger(wd) && wd >= 0 && wd <= 6) {
      out.nth = n;
      out.weekday = wd;
    }
  }
  return out;
}

/** 画面から来た repeat を確かめる（直せない値は Error）。null・undefined は繰り返し無し */
export function checkRepeat(r) {
  if (r == null) return null;
  const bad = () => { throw new Error('繰り返しの設定が正しくありません'); };
  if (typeof r !== 'object' || !['daily', 'weekly', 'monthly', 'yearly'].includes(r.freq)) bad();
  if (r.interval != null && !(Number.isInteger(Number(r.interval)) && Number(r.interval) >= 1 && Number(r.interval) <= 99)) bad();
  if (r.until != null && r.until !== '' && !(typeof r.until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.until))) bad();
  if (r.weekdays != null) {
    if (r.freq !== 'weekly' || !Array.isArray(r.weekdays)) bad();
    if (r.weekdays.some((x) => !(Number.isInteger(x) && x >= 0 && x <= 6))) bad();
  }
  if (r.nth != null || r.weekday != null) {
    if (r.freq !== 'monthly') bad();
    if (!(r.nth === -1 || (Number.isInteger(r.nth) && r.nth >= 1 && r.nth <= 5))) bad();
    if (!(Number.isInteger(r.weekday) && r.weekday >= 0 && r.weekday <= 6)) bad();
  }
  return normalizeRepeat(r);
}

/** y 年 m 月の第 nth（-1＝最後）の wd 曜日の日番号。その月に無ければ null（第5何曜日の無い月） */
export function nthWeekdayNum(y, m, nth, wd) {
  if (nth === -1) {
    const last = dayNum(`${y}-${pad(m)}-${pad(daysInMonth(y, m))}`);
    return last - ((dowOf(last) - wd + 7) % 7);
  }
  const first = dayNum(`${y}-${pad(m)}-01`);
  const n = first + ((wd - dowOf(first) + 7) % 7) + 7 * (nth - 1);
  return n - first < daysInMonth(y, m) ? n : null;
}

/**
 * 回の始まりの日番号の並び（早い順）。[f, t]（日番号）に、span 日の長さで掛かりうる回だけ。
 * 繰り返し無しは開始日だけ。until は含む。
 */
export function occurrenceStarts(ev, f, t) {
  const startDate = String(ev.start).slice(0, 10);
  const endDate = String(ev.end || ev.start).slice(0, 10);
  const span = Math.max(0, dayNum(endDate) - dayNum(startDate));
  const first = dayNum(startDate);
  const out = [];
  const rep = normalizeRepeat(ev.repeat);
  if (!rep) { if (first + span >= f && first <= t) out.push(first); return out; }
  const interval = rep.interval;
  const untilN = rep.until ? Math.min(dayNum(rep.until), t) : t;
  const lo = f - span; // この日より前に始まる回は [f, t] に掛からない
  const o = ymd(startDate);
  const take = (cur) => { if (cur >= first && cur >= lo && cur <= untilN) out.push(cur); };

  if (rep.freq === 'daily' || (rep.freq === 'weekly' && !rep.weekdays)) {
    const step = (rep.freq === 'daily' ? 1 : 7) * interval;
    let cur = first;
    if (lo > cur) cur += Math.floor((lo - cur) / step) * step; // 手前まで一気に進む（広い範囲でも数えすぎない）
    for (let g = 0; cur <= untilN && g < 5000; g++, cur += step) take(cur);
  } else if (rep.freq === 'weekly') {
    const mon0 = first - ((dowOf(first) + 6) % 7); // 開始日の週の月曜
    let w = 0;
    if (lo > mon0) w = Math.floor((lo - mon0) / 7 / interval) * interval;
    for (let g = 0; g < 5000; g++, w += interval) {
      const mon = mon0 + 7 * w;
      if (mon > untilN) break;
      for (const wd of rep.weekdays) take(mon + ((wd + 6) % 7));
    }
  } else if (rep.freq === 'monthly') {
    for (let i = 0, g = 0; g < 5000; i += interval, g++) {
      const mi = o.m - 1 + i;
      const y = o.y + Math.floor(mi / 12), m = (mi % 12) + 1;
      if (dayNum(`${y}-${pad(m)}-01`) > untilN) break;
      if (rep.nth != null) {
        const n = nthWeekdayNum(y, m, rep.nth, rep.weekday);
        if (n !== null) take(n);
      } else {
        take(dayNum(`${y}-${pad(m)}-${pad(Math.min(o.d, daysInMonth(y, m)))}`));
      }
    }
  } else if (rep.freq === 'yearly') {
    for (let i = 0, g = 0; g < 500; i += interval, g++) {
      const y = o.y + i;
      const cur = dayNum(`${y}-${pad(o.m)}-${pad(Math.min(o.d, daysInMonth(y, o.m)))}`);
      if (cur > untilN) break;
      take(cur);
    }
  }
  return out.sort((a, b) => a - b);
}

/** その日（'YYYY-MM-DD'）が繰り返しの予定の回の始まりか（この日だけ直した記録が、今の繰り返しの規則に合うかを見る） */
export function isOccurrence(ev, date) {
  const n = dayNum(date);
  return occurrenceStarts({ ...ev, end: ev.start }, n, n).includes(n);
}

/**
 * 予定1件を from〜to（両端を含む）の日ごとに広げる。複数日にまたがる予定は日ごとに1件。
 * 繰り返しは ev.repeat・除外した日は ev.exclude（['YYYY-MM-DD']・前の版の「この日だけ消す」）。
 * skip（Set of 'YYYY-MM-DD'）は回の始まりの日で、その回を丸ごと出さない（この日だけ直した・消した回）。
 * 各件に date（その日）と occurrence（繰り返しの回の始まりの日・繰り返し無しは null）を付ける。
 */
export function expandEvent(ev, from, to, skip) {
  const out = [];
  const startDate = String(ev.start).slice(0, 10);
  const endDate = String(ev.end || ev.start).slice(0, 10);
  const startTime = ev.allDay ? '' : (String(ev.start).slice(11, 16) || '09:00');
  const endTime = ev.allDay ? '' : (String(ev.end || ev.start).slice(11, 16) || '10:00');
  const span = Math.max(0, dayNum(endDate) - dayNum(startDate));
  const excl = new Set(ev.exclude || []);
  const f = dayNum(from), t = dayNum(to);
  const repeating = !!normalizeRepeat(ev.repeat);

  for (const occ of occurrenceStarts(ev, f, t)) {
    const occIso = isoOf(occ);
    if (excl.has(occIso) || (skip && skip.has(occIso))) continue;
    const occEnd = occ + span;
    for (let i = 0; i <= span; i++) {
      const dn = occ + i;
      if (dn < f || dn > t) continue;
      if (excl.has(isoOf(dn))) continue;
      const item = JSON.parse(JSON.stringify(ev));
      delete item.exclude;
      item.date = isoOf(dn);
      item.occurrence = repeating ? occIso : null;
      item.start = ev.allDay ? occIso : occIso + 'T' + startTime;
      item.end = ev.allDay ? isoOf(occEnd) : isoOf(occEnd) + 'T' + endTime;
      out.push(item);
    }
  }
  return out;
}

// ---------- リマインダー（予定の前の知らせ） ----------
// reminders の1つは次のどちらか（版5・1つの予定に5つまで）:
//   数      … 開始の何分前（0＝開始の時刻）。終日の予定は、その日の 0:00 の何分前
//   {days, time} … 開始の日の days 日前の time（'HH:MM'）。例 {days: 1, time: '20:00'}＝前の日の 20 時・{days: 0, time: '07:00'}＝当日の 7 時
// 時刻は端末の時刻（日本では夏時間が無いので、日付と時刻をそのまま端末の時計の瞬間にする）。
export const MAX_REMINDERS = 5;
const MAX_REMIND_DAYS = 28;
const MAX_REMIND_MIN = MAX_REMIND_DAYS * 1440;

function oneReminder(x) {
  if (typeof x === 'number' || (typeof x === 'string' && /^\d+$/.test(x))) {
    const m = Number(x);
    return Number.isInteger(m) && m >= 0 && m <= MAX_REMIND_MIN ? m : null;
  }
  if (x && typeof x === 'object') {
    const d = Number(x.days);
    const tm = typeof x.time === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(x.time) ? x.time : null;
    if (Number.isInteger(d) && d >= 0 && d <= MAX_REMIND_DAYS && tm) return { days: d, time: tm };
  }
  return null;
}
const reminderKey = (r) => (typeof r === 'number' ? 'm' + r : 'd' + r.days + '@' + r.time);

/** 受け取った reminders をそろえる（読めない物は落とす・同じ物は1つ・5つまで） */
export function normalizeReminders(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const x of list) {
    const r = oneReminder(x);
    if (r === null || seen.has(reminderKey(r))) continue;
    seen.add(reminderKey(r));
    out.push(r);
    if (out.length >= MAX_REMINDERS) break;
  }
  return out;
}

/** 画面から来た reminders を確かめる（読めない値・6つ以上は Error） */
export function checkReminders(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error('リマインダーの設定が正しくありません');
  for (const x of list) if (oneReminder(x) === null) throw new Error('リマインダーの設定が正しくありません');
  const out = normalizeReminders(list);
  if (new Set(list.map((x) => reminderKey(oneReminder(x)))).size > MAX_REMINDERS) throw new Error('リマインダーは5つまでです');
  return out;
}

/** 端末の時刻の 'YYYY-MM-DD' と 'HH:MM' → 瞬間（ミリ秒） */
export function localMs(date, time) {
  const p = ymd(date);
  const [hh, mm] = (time || '00:00').split(':').map(Number);
  return new Date(p.y, p.m - 1, p.d, hh, mm, 0, 0).getTime();
}

/**
 * 回1つ（start は 'YYYY-MM-DD' か 'YYYY-MM-DDTHH:mm'・allDay・reminders）のリマインダーの時刻。
 * → [{ at（ミリ秒）, reminder }]（reminders の並びのまま）
 */
export function reminderTimes(occ) {
  const date = String(occ.start).slice(0, 10);
  const time = occ.allDay ? '00:00' : (String(occ.start).slice(11, 16) || '00:00');
  const startMs = localMs(date, time);
  return normalizeReminders(occ.reminders).map((r) => ({
    at: typeof r === 'number' ? startMs - r * 60000 : localMs(addDaysIso(date, -r.days), r.time),
    reminder: r,
  }));
}
/** リマインダーが開始より最大で何日前になりうるか（広げる範囲を決める時に使う） */
export const REMIND_LEAD_DAYS = MAX_REMIND_DAYS + 1;

/** 日付順 → 終日が先 → 開始の順に並べる（store-mock.js と同じ並び） */
export function sortOccurrences(list) {
  return list.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    return String(a.start).localeCompare(String(b.start));
  });
}

// ---------- 通知の本文の日時 ----------
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/**
 * 通知の本文の2行目（人が読む形）。アプリのウィジェット（android の NoticeText.java）がこの形から予定を足すので、形を変える時は両方を直す。
 *   同じ日       「12月16日(水) 22:32〜23:32」（終わりが無い・開始と同じなら「12月16日(水) 22:32」）
 *   日をまたぐ   「12月16日(水) 22:32〜12月17日(木) 01:00」
 *   終日         「12月16日(水) 終日」・何日か続く時は「12月16日(水)〜12月18日(金) 終日」
 * start・end は予定の 'YYYY-MM-DD' か 'YYYY-MM-DDTHH:mm'（書いた人の端末の時刻のまま・時差の換算はしない）。読めなければ start をそのまま返す。
 */
export function noticeWhen(start, end, allDay) {
  const sm = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(String(start));
  if (!sm) return String(start);
  const em = end ? /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(String(end)) : null;
  const dateText = (m) => `${Number(m[2])}月${Number(m[3])}日(${WEEKDAYS[dowOf(dayNum(`${m[1]}-${m[2]}-${m[3]}`))]})`;
  const timeText = (m) => `${m[4]}:${m[5]}`;
  const sd = dateText(sm);
  const ed = em ? dateText(em) : sd;
  const sameDay = !em || ed === sd && em[1] === sm[1];
  if (allDay || sm[4] === undefined) return sameDay ? `${sd} 終日` : `${sd}〜${ed} 終日`;
  const st = timeText(sm);
  if (!em || em[4] === undefined) return `${sd} ${st}`;
  if (sameDay) return em[4] + ':' + em[5] === st ? `${sd} ${st}` : `${sd} ${st}〜${timeText(em)}`;
  return `${sd} ${st}〜${ed} ${timeText(em)}`;
}
