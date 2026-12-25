// 5つのカレンダー表示（リスト B・家族 E・週 C・月 A・年）＋ ホバー詳細ポップアップ
import { STR } from './strings.js';
import { iconEl } from './icons.js';
import {
  addDays,
  contrastFg,
  el,
  eventColor,
  formatDateFullJp,
  formatDateJp,
  formatTime,
  iso,
  memberShort,
  parseIso,
  reminderLabel,
  repeatSummary,
  resolveTextScale,
  startOfWeek,
  todayDate,
} from './kit.js';

function effectiveScale(settings) {
  const cs = getComputedStyle(document.documentElement);
  const dev = parseFloat(cs.getPropertyValue('--z-dev')) || 1;
  const ts = resolveTextScale(settings);
  return {
    head: dev * (ts.head / 100),
    date: dev * (ts.date / 100),
    event: dev * (ts.event / 100),
  };
}

const CAN_HOVER = !!(window.matchMedia && window.matchMedia('(hover: hover)').matches);
const HOVER_SHOW_MS = 350;
const HOVER_HIDE_MS = 150;

let popEl = null;
let popTimer = 0;
let popHideTimer = 0;
let popCurX = 0;
let popCurY = 0;

export function hideHoverPop() {
  clearTimeout(popTimer);
  clearTimeout(popHideTimer);
  if (popEl) {
    popEl.remove();
    popEl = null;
  }
}

function scheduleHideHoverPop() {
  clearTimeout(popTimer);
  clearTimeout(popHideTimer);
  popHideTimer = setTimeout(hideHoverPop, HOVER_HIDE_MS);
}

function showHoverPopAt(buildContent) {
  hideHoverPop();
  const content = buildContent();
  if (!content) return;
  popEl = el('div', 'hover-pop');
  popEl.appendChild(content);
  popEl.addEventListener('mouseenter', () => clearTimeout(popHideTimer));
  popEl.addEventListener('mouseleave', scheduleHideHoverPop);
  document.body.appendChild(popEl);
  const r = popEl.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const G = 12;
  const M = 8;
  let left = popCurX > vw / 2 ? popCurX - G - r.width : popCurX + G;
  let top = popCurY > vh / 2 ? popCurY - G - r.height : popCurY + G;
  left = Math.max(M, Math.min(vw - r.width - M, left));
  top = Math.max(M, Math.min(vh - r.height - M, top));
  popEl.style.left = Math.round(left) + 'px';
  popEl.style.top = Math.round(top) + 'px';
  popEl.style.transformOrigin = `${popCurX > vw / 2 ? 'right' : 'left'} ${popCurY > vh / 2 ? 'bottom' : 'top'}`;
  popEl.classList.add('in');
}

function attachHoverPop(node, buildContent) {
  if (!CAN_HOVER) return;
  node.addEventListener('mouseenter', (e) => {
    clearTimeout(popHideTimer);
    clearTimeout(popTimer);
    popCurX = e.clientX;
    popCurY = e.clientY;
    popTimer = setTimeout(() => showHoverPopAt(buildContent), HOVER_SHOW_MS);
  });
  node.addEventListener('mousemove', (e) => {
    if (!popEl) {
      popCurX = e.clientX;
      popCurY = e.clientY;
    }
  });
  node.addEventListener('mouseleave', scheduleHideHoverPop);
  node.addEventListener('mousedown', hideHoverPop);
  node.addEventListener('click', hideHoverPop);
}

function dayDiffIso(aIso, bIso) {
  const pa = String(aIso).slice(0, 10).split('-').map(Number);
  const pb = String(bIso).slice(0, 10).split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}

const KIND_RANK = { bday: 0, bar: 1, timed: 2 };

function eventOrigDates(ev) {
  const s = String(ev.start || ev.date || '').slice(0, 10);
  const e = String(ev.end || ev.start || ev.date || '').slice(0, 10);
  return { origStart: s, origEnd: e >= s ? e : s };
}

function isSpanEvent(ev) {
  const { origStart, origEnd } = eventOrigDates(ev);
  return origStart !== origEnd;
}

function shortDateRangeLabel(sIso, eIso) {
  const sd = parseIso(sIso);
  const ed = parseIso(eIso);
  if (sd.getFullYear() !== ed.getFullYear()) {
    return `${sd.getFullYear()}/${sd.getMonth() + 1}/${sd.getDate()}〜${ed.getFullYear()}/${ed.getMonth() + 1}/${ed.getDate()}`;
  }
  return `${sd.getMonth() + 1}/${sd.getDate()}〜${ed.getMonth() + 1}/${ed.getDate()}`;
}

function extractWeekItems({ events, bdByDate, weekStartDate, selectedMembers, settings, includeTimed }) {
  const sIso = iso(weekStartDate);
  const eIso = iso(addDays(weekStartDate, 6));
  const filterOn = selectedMembers && selectedMembers.size > 0;

  const grouped = new Map();
  (events || []).forEach((ev) => {
    const ds = ev.date || String(ev.start || '').slice(0, 10);
    if (!ds || ds < sIso || ds > eIso) return;
    if (filterOn) {
      const mList = ev.members || [];
      const match = mList.length === 0 || mList.some((id) => selectedMembers.has(id));
      if (!match) return;
    }
    const { origStart, origEnd } = eventOrigDates(ev);
    const key = `${ev.id}|${ev.occurrence || ''}|${origStart}|${origEnd}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = { sample: ev, origStart, origEnd, dates: new Set() };
      grouped.set(key, entry);
    }
    entry.dates.add(ds);
  });

  const items = [];
  grouped.forEach(({ sample, origStart, origEnd, dates }) => {
    const sortedDates = Array.from(dates).sort();
    const span = origStart !== origEnd;
    const kind = (span || sample.allDay) ? 'bar' : 'timed';
    if (!includeTimed && kind === 'timed') return;

    // 週の中で連続する日ごとの帯にまとめる（途中の日除外にも対応）
    let runStart = sortedDates[0];
    let runEnd = sortedDates[0];
    const pushRun = (segStart, segEnd) => {
      const a = Math.max(0, dayDiffIso(sIso, segStart));
      const b = Math.min(6, dayDiffIso(sIso, segEnd));
      items.push({
        ev: Object.assign({}, sample, { date: segStart }),
        kind,
        isSpan: span,
        contLeft: span && segStart > origStart,
        contRight: span && segEnd < origEnd,
        origStart,
        origEnd,
        segStart,
        segEnd,
        t: sample.allDay ? '' : (formatTime(sample.start) || ''),
        sortTitle: sample.title || '',
        a,
        b,
      });
    };

    for (let i = 1; i < sortedDates.length; i++) {
      if (dayDiffIso(runEnd, sortedDates[i]) === 1) {
        runEnd = sortedDates[i];
      } else {
        pushRun(runStart, runEnd);
        runStart = sortedDates[i];
        runEnd = sortedDates[i];
      }
    }
    pushRun(runStart, runEnd);
  });

  if (settings && settings.showBirthdays && bdByDate) {
    for (let i = 0; i < 7; i++) {
      const ds = iso(addDays(weekStartDate, i));
      const list = bdByDate[ds] || [];
      list.forEach((b) => {
        items.push({
          bd: b,
          ds,
          kind: 'bday',
          isSpan: false,
          contLeft: false,
          contRight: false,
          t: '',
          sortTitle: b.memberId || '',
          a: i,
          b: i,
        });
      });
    }
  }

  items.sort((x, y) => (
    KIND_RANK[x.kind] - KIND_RANK[y.kind]
    || x.a - y.a
    || (y.b - y.a) - (x.b - x.a)
    || (x.t || '').localeCompare(y.t || '')
    || String(x.sortTitle || '').localeCompare(String(y.sortTitle || ''))
  ));
  return items;
}

// 1週分の予定と誕生日を、重ならない上の行から順に詰める（pi5 の placeLanes と同算法）
function placeLanes(items, fit) {
  const lanes = [];
  items.forEach((it) => {
    let L = 0;
    while (lanes[L] && lanes[L].some((o) => !(it.b < o.a || it.a > o.b))) L++;
    (lanes[L] = lanes[L] || []).push(it);
    it.L = L;
  });
  if (fit == null) {
    return {
      shown: items,
      hidden: [0, 0, 0, 0, 0, 0, 0],
      row: Math.max(0, lanes.length - 1),
      laneCount: lanes.length,
      inlineMore: false,
    };
  }
  const hidden = [0, 0, 0, 0, 0, 0, 0];
  if (fit <= 1) {
    const hide = [];
    items.forEach((it, i) => {
      if (it.L > 0) {
        hide[i] = true;
        for (let k = it.a; k <= it.b; k++) hidden[k]++;
      }
    });
    return {
      shown: items.filter((_, i) => !hide[i]),
      hidden,
      row: 0,
      laneCount: lanes.length,
      inlineMore: true,
    };
  }
  const row = Math.max(0, fit - 1);
  const hide = [];
  function off(i) {
    hide[i] = true;
    for (let k = items[i].a; k <= items[i].b; k++) hidden[k]++;
  }
  items.forEach((it, i) => {
    if (it.L > row) off(i);
  });
  for (let changed = true; changed;) {
    changed = false;
    items.forEach((it, i) => {
      if (hide[i] || it.L !== row) return;
      for (let k = it.a; k <= it.b; k++) {
        if (hidden[k]) {
          off(i);
          changed = true;
          return;
        }
      }
    });
  }
  return {
    shown: items.filter((_, i) => !hide[i]),
    hidden,
    row,
    laneCount: lanes.length,
    inlineMore: false,
  };
}

function buildSpanChip(it, { byId, settings, isPortrait, onSelectDay, onOpenDay, onOpenEvent, showTime = true }) {
  if (it.bd) {
    const bev = makeBirthdayEvent(it.bd, it.ds, byId);
    const col = bev.color;
    const chip = el('button', 'mchip mchip-bday');
    chip.type = 'button';
    chip.style.setProperty('--ec', col);
    chip.style.setProperty('--ec-fg', contrastFg(col));
    chip.appendChild(el('span', 'mchip-title', bev.shortTitle));
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isPortrait) onSelectDay(it.ds, true);
      else onOpenDay(it.ds);
    });
    return chip;
  }

  const ev = it.ev;
  const col = eventColor(ev, byId);
  const isTimed = it.kind === 'timed';
  const cls = 'mchip'
    + (isTimed ? ' is-timed' : '')
    + (it.isSpan ? ' is-span' : '')
    + (it.contLeft ? ' cont-left' : '')
    + (it.contRight ? ' cont-right' : '')
    + (ev.overridden ? ' is-overridden' : '');
  const chip = el('button', cls);
  chip.type = 'button';
  chip.style.setProperty('--ec', col);
  if (!isTimed) chip.style.setProperty('--ec-fg', contrastFg(col));
  if (ev.id) chip.dataset.eventId = ev.id;
  if (ev.overridden) {
    chip.dataset.overridden = '1';
    chip.title = `${ev.title}（${STR.overriddenBadge}）`;
  }
  if (it.contLeft) {
    const cl = el('span', 'mchip-cont', '‹');
    cl.setAttribute('aria-hidden', 'true');
    chip.appendChild(cl);
  }
  if (ev.overridden) chip.appendChild(iconEl('edit', 9));
  if (ev.private) chip.appendChild(iconEl('lock', 9));
  if (showTime && !ev.allDay && !it.contLeft) {
    chip.appendChild(el('span', 'mchip-time', formatTime(ev.start)));
  }
  chip.appendChild(el('span', 'mchip-title', ev.title));
  if (it.contRight) {
    const cr = el('span', 'mchip-cont is-right', '›');
    cr.setAttribute('aria-hidden', 'true');
    chip.appendChild(cr);
  }
  chip.addEventListener('click', (e) => {
    e.stopPropagation();
    onOpenEvent(ev);
  });
  attachHoverPop(chip, () => buildEventHoverNode(ev, byId));
  return chip;
}

function buildEventHoverNode(ev, byId) {
  const wrap = document.createDocumentFragment();
  const hd = el('div', 'hover-pop-hd');
  const dot = el('span', 'hover-pop-dot');
  dot.style.setProperty('--ec', eventColor(ev, byId));
  hd.appendChild(dot);
  if (ev.private) hd.appendChild(iconEl('lock', 13));
  hd.appendChild(document.createTextNode(ev.title));
  wrap.appendChild(hd);

  const { origStart, origEnd } = eventOrigDates(ev);
  let when;
  if (ev.allDay) {
    when = origStart === origEnd
      ? `${formatDateJp(origStart)} ・ ${STR.allDay}`
      : `${formatDateJp(origStart)} 〜 ${formatDateJp(origEnd)}（${STR.allDay}）`;
  } else {
    when = origStart === origEnd
      ? `${formatDateJp(origStart)} ・ ${formatTime(ev.start)}〜${formatTime(ev.end)}`
      : `${formatDateJp(origStart)} ${formatTime(ev.start)} 〜 ${formatDateJp(origEnd)} ${formatTime(ev.end)}`;
  }
  wrap.appendChild(el('div', 'hover-pop-sub', when));

  const names = (ev.members || []).map((id) => (byId[id] ? byId[id].name : '')).filter(Boolean);
  if (names.length) {
    wrap.appendChild(el('div', 'hover-pop-sub', names.join('・')));
  }
  if (ev.overridden) {
    const ov = el('span', 'ev-override-tag');
    ov.appendChild(iconEl('edit', 12));
    ov.appendChild(document.createTextNode(STR.overriddenBadge));
    wrap.appendChild(ov);
  }
  if (ev.memo) {
    const firstLine = String(ev.memo).split(/\r?\n/)[0];
    wrap.appendChild(el('div', 'hover-pop-sub', firstLine));
  }
  return wrap;
}

function buildDayHoverNode(ds, dayInfo, evs, bdays, byId, settings) {
  const wrap = document.createDocumentFragment();
  const hd = el('div', 'hover-pop-hd');
  hd.appendChild(document.createTextNode(formatDateJp(ds)));
  if (settings.showRokuyo && dayInfo && dayInfo.rokuyo) {
    const rk = el('span', 'hover-pop-sub', dayInfo.rokuyo);
    hd.appendChild(rk);
  }
  wrap.appendChild(hd);

  if (settings.showHolidays && dayInfo && dayInfo.holiday) {
    const h = el('div', 'hover-pop-sub', dayInfo.holiday);
    h.style.color = 'var(--sun)';
    h.style.fontWeight = '700';
    wrap.appendChild(h);
  }

  bdays.forEach((b) => {
    const m = byId[b.memberId];
    if (!m) return;
    const row = el('div', 'hover-pop-row');
    const dot = el('span', 'hover-pop-dot');
    dot.style.setProperty('--ec', m.color);
    row.appendChild(dot);
    row.appendChild(document.createTextNode(STR.birthdayTitle(m.name, b.age)));
    wrap.appendChild(row);
  });

  evs.slice(0, 6).forEach((ev) => {
    const row = el('div', 'hover-pop-row');
    const dot = el('span', 'hover-pop-dot');
    dot.style.setProperty('--ec', eventColor(ev, byId));
    row.appendChild(dot);
    if (ev.private) row.appendChild(iconEl('lock', 12));
    const t = ev.allDay ? STR.allDay : formatTime(ev.start);
    row.appendChild(document.createTextNode(`${t} ${ev.title}`));
    wrap.appendChild(row);
    if (ev.memo && evs.length <= 2) {
      const mLine = el('div', 'hover-pop-sub', String(ev.memo).split(/\r?\n/)[0]);
      mLine.style.paddingLeft = '14px';
      wrap.appendChild(mLine);
    }
  });
  if (evs.length > 6) {
    wrap.appendChild(el('div', 'hover-pop-sub', STR.moreEvents(evs.length - 6)));
  }
  if (!bdays.length && !evs.length && !(settings.showHolidays && dayInfo && dayInfo.holiday)) {
    wrap.appendChild(el('div', 'hover-pop-sub', STR.noEvents));
  }
  return wrap;
}

// 共通: イベントと誕生日を日付ごとにグループ化（メンバー絞り込み反映）
function groupByDate(events, dayMap, members, selectedIds, settings) {
  const filterOn = selectedIds.size > 0;
  const evByDate = {};
  events.forEach((ev) => {
    if (filterOn) {
      const mList = ev.members || [];
      const match = mList.length === 0 || mList.some((id) => selectedIds.has(id));
      if (!match) return;
    }
    (evByDate[ev.date] = evByDate[ev.date] || []).push(ev);
  });

  const bdByDate = {};
  if (settings.showBirthdays) {
    Object.keys(dayMap).forEach((ds) => {
      const info = dayMap[ds];
      if (!info || !info.birthdays || !info.birthdays.length) return;
      const list = info.birthdays.filter((b) => !filterOn || selectedIds.has(b.memberId));
      if (list.length) bdByDate[ds] = list;
    });
  }
  return { evByDate, bdByDate };
}

function makeBirthdayEvent(b, ds, byId) {
  const m = byId[b.memberId] || { name: '?', color: '#8a5a12' };
  return {
    id: '__bday__' + b.memberId + '__' + ds,
    isBirthday: true,
    title: STR.birthdayTitle(m.name, b.age),
    shortTitle: STR.birthdayShort(m.name, b.age),
    allDay: true,
    start: ds,
    end: ds,
    date: ds,
    members: [b.memberId],
    color: m.color,
    memo: '',
    repeat: { freq: 'yearly', interval: 1, until: null },
    reminders: [],
    private: false,
    commentCount: 0,
    hasPhoto: false,
    age: b.age,
  };
}

// 共通: 指定日の誕生日・予定カード群を描画（詳細パネル・縦長下部一覧で共用）
export function appendDayEventCards(container, { ds, events, dayMap, byId, selectedMembers, settings, onOpenEvent, stopProp = false, emptyClass = 'kit-row-sub' }) {
  const info = (dayMap && dayMap[ds]) || {};
  const filterOn = selectedMembers && selectedMembers.size > 0;
  const bdays = settings.showBirthdays
    ? (info.birthdays || []).filter((b) => !filterOn || selectedMembers.has(b.memberId))
    : [];
  const dayEvs = (events || []).filter((ev) => {
    if (ev.date !== ds) return false;
    if (!filterOn) return true;
    return !ev.members || ev.members.length === 0 || ev.members.some((id) => selectedMembers.has(id));
  });

  bdays.forEach((b) => {
    const m = byId[b.memberId];
    if (!m) return;
    const card = el('div', 'ev-card');
    const bar = el('div', 'ev-bar');
    bar.style.setProperty('--ec', m.color);
    card.appendChild(bar);
    card.appendChild(el('div', 'ev-time-col', STR.allDay));
    const main = el('div', 'ev-main-col');
    main.appendChild(el('div', 'ev-title-line', STR.birthdayTitle(m.name, b.age)));
    main.appendChild(el('div', 'ev-meta', STR.birthdayEveryYear));
    card.appendChild(main);
    container.appendChild(card);
  });

  dayEvs.forEach((ev) => {
    const c = eventColor(ev, byId);
    const card = el('button', 'ev-card');
    card.type = 'button';
    const bar = el('div', 'ev-bar');
    bar.style.setProperty('--ec', c);
    card.appendChild(bar);
    card.appendChild(el('div', 'ev-time-col', ev.allDay ? STR.allDay : `${formatTime(ev.start)}\n${formatTime(ev.end)}`));
    const main = el('div', 'ev-main-col');
    const tl = el('div', 'ev-title-line');
    if (ev.private) tl.appendChild(iconEl('lock', 14));
    tl.appendChild(el('span', 'ev-title-text', ev.title));
    main.appendChild(tl);
    const names = (ev.members || []).map((id) => (byId[id] ? byId[id].name : '')).filter(Boolean);
    main.appendChild(el('div', 'ev-meta', names.length ? names.join('・') : STR.detailMembersAll));
    if (ev.overridden) {
      const ovTag = el('span', 'ev-override-tag');
      ovTag.appendChild(iconEl('edit', 12));
      ovTag.appendChild(document.createTextNode(STR.overriddenBadge));
      main.appendChild(ovTag);
    }
    if (ev.memo) main.appendChild(el('div', 'ev-memo-preview', String(ev.memo).split(/\r?\n/)[0]));
    card.appendChild(main);
    card.onclick = (e) => {
      if (stopProp) e.stopPropagation();
      onOpenEvent(ev);
    };
    container.appendChild(card);
  });

  if (!bdays.length && !dayEvs.length) {
    const empty = el('p', emptyClass, STR.noEvents);
    if (emptyClass === 'kit-row-sub') empty.style.padding = '12px 4px';
    container.appendChild(empty);
  }
}

export function renderMonthAgenda(container, ctx) {
  const { selectedDate, events, dayMap, byId, selectedMembers, settings, onOpenEvent } = ctx;
  const info = (dayMap && dayMap[selectedDate]) || {};
  const d = parseIso(selectedDate);
  const w = d.getDay();
  const hol = settings.showHolidays ? info.holiday : null;
  const rk = settings.showRokuyo ? info.rokuyo : null;

  const head = el('div', 'month-agenda-head');
  const titleWrap = el('div', 'month-agenda-title');
  const dateCls = 'list-day-title' + (w === 0 || hol ? ' sun' : w === 6 ? ' sat' : '');
  titleWrap.appendChild(el('span', dateCls, formatDateFullJp(selectedDate)));
  if (rk) titleWrap.appendChild(el('span', 'rokuyo', rk));
  if (hol) titleWrap.appendChild(el('span', 'list-hol', hol));
  head.appendChild(titleWrap);
  container.appendChild(head);

  const list = el('div', 'month-agenda-list');
  appendDayEventCards(list, {
    ds: selectedDate,
    events,
    dayMap,
    byId,
    selectedMembers,
    settings,
    onOpenEvent,
    stopProp: true,
    emptyClass: 'kit-row-sub month-agenda-empty',
  });
  container.appendChild(list);
}

// ============================================================
// 案 A: 月表示（Month）
// ============================================================
export function renderMonth(container, ctx) {
  const {
    curDate,
    selectedDate,
    events,
    dayMap,
    members,
    byId,
    selectedMembers,
    settings,
    omitDow = false,
    isCenter = true,
    isPortrait = false,
    getSelectedDate,
    onSelectDay,
    onOpenDay,
    onOpenEvent,
    onQuickAdd,
  } = ctx;
  const openDayHandler = onOpenDay || onSelectDay;
  const todayStr = iso(todayDate());
  const { evByDate, bdByDate } = groupByDate(events, dayMap, members, selectedMembers, settings);

  // 曜日見出し（帯の外に固定表示しない場合のみ描く）
  if (!omitDow) {
    const dowBar = el('div', 'month-dow');
    STR.dow.forEach((label, i) => {
      dowBar.appendChild(el('span', i === 0 ? 'sun' : i === 6 ? 'sat' : '', label));
    });
    container.appendChild(dowBar);
  }

  const grid = el('div', 'month-grid');
  const first = new Date(curDate.getFullYear(), curDate.getMonth(), 1);
  const start = startOfWeek(first);
  const targetMonth = curDate.getMonth();
  const weekRows = [];

  for (let w = 0; w < 6; w++) {
    const weekStartDate = addDays(start, w * 7);
    const weekEl = el('div', 'mweek');
    const dayEntries = [];
    const topEls = [];

    for (let colIdx = 0; colIdx < 7; colIdx++) {
      const d = addDays(weekStartDate, colIdx);
      const ds = iso(d);
      const inMonth = d.getMonth() === targetMonth;
      const isToday = ds === todayStr;
      const isSel = isCenter && ds === selectedDate;
      const dow = d.getDay();
      const info = dayMap[ds] || {};
      const hol = settings.showHolidays ? info.holiday : null;
      const rk = settings.showRokuyo ? info.rokuyo : null;

      const cell = el(
        'div',
        'mcell' + (!inMonth ? ' out' : '') + (isToday ? ' today' : '') + (isSel ? ' sel' : '') + (colIdx === 6 ? ' is-last-col' : '')
      );
      cell.dataset.date = ds;
      cell.style.gridColumn = String(colIdx + 1);
      cell.style.gridRow = '1 / -1';

      const topEl = el('div', 'mcell-top' + (!inMonth ? ' out' : '') + (hol ? ' has-hol' : ''));
      topEl.style.gridColumn = String(colIdx + 1);
      topEl.style.gridRow = '1';

      const head = el('div', 'mcell-head');
      const numCls = 'day-num' + (isToday ? ' today' : (dow === 0 || hol) ? ' sun' : dow === 6 ? ' sat' : '');
      head.appendChild(el('span', numCls, d.getDate()));
      if (rk) head.appendChild(el('span', 'rokuyo', rk));
      topEl.appendChild(head);
      if (hol) topEl.appendChild(el('span', 'mcell-hol', hol));

      cell.addEventListener('click', (e) => {
        if (isPortrait) {
          const curSel = typeof getSelectedDate === 'function' ? getSelectedDate() : selectedDate;
          if (isCenter && ds === curSel && onQuickAdd) {
            onQuickAdd(ds);
          } else {
            onSelectDay(ds, true);
          }
          return;
        }
        if (window.innerWidth >= 900 && onQuickAdd) {
          const headBottom = topEl.getBoundingClientRect().bottom;
          const hitHead = e.clientY <= headBottom + 2;
          if (hitHead) openDayHandler(ds);
          else onQuickAdd(ds);
          return;
        }
        openDayHandler(ds);
      });

      weekEl.appendChild(cell);
      weekEl.appendChild(topEl);
      dayEntries.push({ ds, inMonth });
      topEls.push(topEl);
    }

    grid.appendChild(weekEl);
    weekRows.push({ weekStartDate, weekEl, dayEntries, topEls });
  }
  container.appendChild(grid);

  // 実際の週の高さ・ヘッダー高・チップ高さを1回だけ計測し、週内の段数を決める
  let chipH = 0;
  let timedH = 0;
  let moreH = 0;
  let rowGap = 1;
  const firstWeek = weekRows[0] && weekRows[0].weekEl;
  if (firstWeek) {
    rowGap = parseFloat(getComputedStyle(firstWeek).rowGap) || 1;
    const probeChip = el('button', 'mchip');
    probeChip.type = 'button';
    probeChip.style.visibility = 'hidden';
    probeChip.style.gridColumn = '1';
    probeChip.style.gridRow = '2';
    probeChip.style.alignSelf = 'start';
    if (settings.showTimeInMonth) {
      probeChip.appendChild(el('span', 'mchip-time', '00:00'));
    }
    probeChip.appendChild(el('span', 'mchip-title', 'あ'));
    const probeTimed = el('button', 'mchip is-timed');
    probeTimed.type = 'button';
    probeTimed.style.visibility = 'hidden';
    probeTimed.style.gridColumn = '2';
    probeTimed.style.gridRow = '2';
    probeTimed.style.alignSelf = 'start';
    if (settings.showTimeInMonth) {
      probeTimed.appendChild(el('span', 'mchip-time', '00:00'));
    }
    probeTimed.appendChild(el('span', 'mchip-title', 'あ'));
    const probeMore = el('button', 'mchip-more', STR.moreEvents(1));
    probeMore.type = 'button';
    probeMore.style.visibility = 'hidden';
    probeMore.style.gridColumn = '3';
    probeMore.style.gridRow = '2';
    probeMore.style.alignSelf = 'start';
    firstWeek.appendChild(probeChip);
    firstWeek.appendChild(probeTimed);
    firstWeek.appendChild(probeMore);
    chipH = probeChip.getBoundingClientRect().height;
    timedH = probeTimed.getBoundingClientRect().height;
    moreH = probeMore.getBoundingClientRect().height;
    probeChip.remove();
    probeTimed.remove();
    probeMore.remove();
  }
  const laneH = Math.ceil(Math.max(chipH, timedH, moreH, 11));
  const fallbackFit = window.innerHeight <= 430 ? 1 : (window.innerHeight <= 560 ? 2 : 4);
  const padBottom = 1;

  const weekMetrics = weekRows.map(({ weekEl, topEls }) => {
    const weekH = weekEl.getBoundingClientRect().height;
    let headH = 0;
    topEls.forEach((t) => {
      const h = t.getBoundingClientRect().height;
      if (h > headH) headH = h;
    });
    const headPx = Math.ceil(headH) || 24;
    const fit = weekH > 0
      ? Math.max(1, Math.floor((weekH - headPx - rowGap - padBottom) / (laneH + rowGap)))
      : fallbackFit;
    return { headPx, fit };
  });

  weekRows.forEach(({ weekStartDate, weekEl, dayEntries, topEls }, idx) => {
    const { headPx, fit } = weekMetrics[idx];
    weekEl.style.gridTemplateRows = `${headPx}px repeat(${fit}, ${laneH}px) minmax(0, 1fr)`;

    const items = extractWeekItems({
      events,
      bdByDate,
      weekStartDate,
      selectedMembers,
      settings,
      includeTimed: true,
    });
    const pl = placeLanes(items, fit);

    pl.shown.forEach((it) => {
      const chip = buildSpanChip(it, {
        byId,
        settings,
        isPortrait,
        onSelectDay,
        onOpenDay: openDayHandler,
        onOpenEvent,
        showTime: !!settings.showTimeInMonth,
      });
      let allOut = true;
      for (let k = it.a; k <= it.b; k++) {
        if (dayEntries[k] && dayEntries[k].inMonth) {
          allOut = false;
          break;
        }
      }
      if (allOut) chip.classList.add('is-out');
      chip.style.gridColumn = `${it.a + 1} / ${it.b + 2}`;
      chip.style.gridRow = String(it.L + 2);
      weekEl.appendChild(chip);
    });

    pl.hidden.forEach((n, colIdx) => {
      if (!n) return;
      const entry = dayEntries[colIdx];
      if (pl.inlineMore) {
        const topEl = topEls[colIdx];
        const head = topEl && topEl.querySelector('.mcell-head');
        if (head) {
          topEl.classList.add('has-inline-more');
          const moreInline = el('button', 'mchip-more is-inline' + (entry && !entry.inMonth ? ' is-out' : ''), `+${n}`);
          moreInline.type = 'button';
          moreInline.title = STR.moreEvents(n);
          moreInline.setAttribute('aria-label', STR.moreEvents(n));
          moreInline.addEventListener('click', (e) => {
            e.stopPropagation();
            if (entry) openDayHandler(entry.ds);
          });
          head.appendChild(moreInline);
          return;
        }
      }
      const moreBtn = el('button', 'mchip-more' + (entry && !entry.inMonth ? ' is-out' : ''), STR.moreEvents(n));
      moreBtn.type = 'button';
      moreBtn.style.gridColumn = String(colIdx + 1);
      moreBtn.style.gridRow = String(pl.row + 2);
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (entry) openDayHandler(entry.ds);
      });
      weekEl.appendChild(moreBtn);
    });
  });
  fitRokuyo(grid);
}

// 六曜は全部入る時だけ出す（「大…」のように半端に切らない）。3 分の 1 より多くの升目で入らなければ、まばらに見えるので全部出さない。升目の幅や書体が替わったら見直す
function fitRokuyo(grid) {
  const fit = () => {
    const all = [...grid.querySelectorAll('.mcell-head .rokuyo')];
    const cut = all.map((rk) => {
      const range = document.createRange();
      range.selectNodeContents(rk);
      const text = range.getBoundingClientRect();
      return text.width > rk.getBoundingClientRect().width + 0.1
        || text.right > rk.closest('.mcell-top').getBoundingClientRect().right + 0.1;
    });
    const none = cut.filter(Boolean).length * 3 > all.length;
    all.forEach((rk, i) => { rk.style.visibility = none || cut[i] ? 'hidden' : ''; });
  };
  fit();
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fit).observe(grid);
  if (document.fonts) document.fonts.ready.then(fit);
}

// ============================================================
// 案 B: リスト表示（List）
// ============================================================
export function renderList(container, ctx) {
  const { curDate, selectedDate, events, dayMap, members, byId, selectedMembers, settings, onSelectDay, onOpenEvent } = ctx;
  const todayStr = iso(todayDate());
  const { evByDate, bdByDate } = groupByDate(events, dayMap, members, selectedMembers, settings);

  // 1週間ミニストリップ
  const weekStart = startOfWeek(curDate);
  const strip = el('div', 'list-strip');
  for (let i = 0; i < 7; i++) {
    const d = addDays(weekStart, i);
    const ds = iso(d);
    const isToday = ds === todayStr;
    const isSel = ds === selectedDate;
    const w = d.getDay();
    const info = dayMap[ds] || {};
    const hol = settings.showHolidays ? info.holiday : null;

    const btn = el('button', 'strip-day' + (isToday ? ' today' : '') + (isSel ? ' sel' : ''));
    btn.type = 'button';
    btn.appendChild(el('span', 'strip-dow' + (w === 0 || hol ? ' sun' : w === 6 ? ' sat' : ''), STR.dow[w]));
    btn.appendChild(el('span', 'strip-num' + (isToday ? ' today' : (w === 0 || hol) ? ' sun' : w === 6 ? ' sat' : ''), d.getDate()));

    const dots = el('span', 'strip-dots');
    const colors = [];
    (bdByDate[ds] || []).forEach((b) => {
      const m = byId[b.memberId];
      if (m && !colors.includes(m.color)) colors.push(m.color);
    });
    (evByDate[ds] || []).forEach((ev) => {
      const c = eventColor(ev, byId);
      if (!colors.includes(c)) colors.push(c);
    });
    colors.slice(0, 4).forEach((c) => {
      const dot = document.createElement('i');
      dot.style.setProperty('--dc', c);
      dots.appendChild(dot);
    });
    btn.appendChild(dots);
    btn.onclick = () => {
      onSelectDay(ds, true);
      const target = container.querySelector(`[data-list-date="${ds}"]`);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    strip.appendChild(btn);
  }
  container.appendChild(strip);

  // 日ごとの予定カード一覧（表示開始日から 31 日分）
  const scroll = el('div', 'list-scroll');
  const inner = el('div', 'list-inner');
  let renderedCount = 0;

  for (let i = 0; i < 31; i++) {
    const d = addDays(weekStart, i);
    const ds = iso(d);
    const isToday = ds === todayStr;
    const w = d.getDay();
    const info = dayMap[ds] || {};
    const hol = settings.showHolidays ? info.holiday : null;
    const rk = settings.showRokuyo ? info.rokuyo : null;
    const bdays = (bdByDate[ds] || []).map((b) => makeBirthdayEvent(b, ds, byId));
    const dayEvs = bdays.concat(evByDate[ds] || []);

    // 今日・祝日・予定ありの日を表示
    if (!isToday && !hol && dayEvs.length === 0) continue;
    renderedCount++;

    const group = el('section', 'list-day-group');
    group.dataset.listDate = ds;

    const head = el('div', 'list-day-head');
    const dCls = 'list-day-title' + (w === 0 || hol ? ' sun' : w === 6 ? ' sat' : '');
    head.appendChild(el('span', dCls, formatDateJp(ds)));
    if (isToday) head.appendChild(el('span', 'today-pill', STR.today));
    if (rk) head.appendChild(el('span', 'rokuyo', rk));
    if (hol) head.appendChild(el('span', 'list-hol', hol));
    group.appendChild(head);

    if (dayEvs.length === 0) {
      const empty = el('div', 'kit-row-sub', STR.noEvents);
      empty.style.padding = '2px 4px';
      group.appendChild(empty);
    }

    dayEvs.forEach((ev) => {
      const col = eventColor(ev, byId);
      const card = el('button', 'ev-card' + (isToday ? ' today-card' : ''));
      card.type = 'button';
      const bar = el('div', 'ev-bar');
      bar.style.setProperty('--ec', col);
      card.appendChild(bar);

      const timeStr = ev.allDay ? STR.allDay : `${formatTime(ev.start)}\n${formatTime(ev.end)}`;
      card.appendChild(el('div', 'ev-time-col', timeStr));

      const main = el('div', 'ev-main-col');
      const titleLine = el('div', 'ev-title-line');
      if (ev.private) titleLine.appendChild(iconEl('lock', 15));
      titleLine.appendChild(el('span', 'ev-title-text', ev.title));
      main.appendChild(titleLine);

      // メタ情報（人・自分だけ・繰り返し・通知・コメント・写真）
      const meta = el('div', 'ev-meta');
      const names = (ev.members || []).map((id) => (byId[id] ? byId[id].name : '')).filter(Boolean);
      if (ev.isBirthday) {
        meta.appendChild(el('span', 'ev-meta-item', STR.birthdayEveryYear));
      } else {
        meta.appendChild(el('span', 'ev-meta-item', names.length ? names.join('・') : STR.detailMembersAll));
      }
      if (ev.private) {
        meta.appendChild(el('span', 'ev-meta-item', STR.privateLabel));
      }
      if (!ev.isBirthday && ev.repeat) {
        const rep = el('span', 'ev-meta-item');
        rep.appendChild(iconEl('repeat', 13));
        rep.appendChild(document.createTextNode(repeatSummary(ev.repeat, ev.start, ev.date)));
        meta.appendChild(rep);
      }
      if (ev.reminders && ev.reminders.length) {
        const rem = el('span', 'ev-meta-item');
        rem.appendChild(iconEl('bell', 13));
        rem.appendChild(document.createTextNode(STR.notifyPrefix + ev.reminders.map(reminderLabel).join('・')));
        meta.appendChild(rem);
      }
      if (ev.commentCount > 0) {
        const cm = el('span', 'ev-meta-item');
        cm.appendChild(iconEl('comment', 13));
        cm.appendChild(document.createTextNode(STR.commentCount(ev.commentCount)));
        meta.appendChild(cm);
      }
      if (ev.hasPhoto) {
        const ph = el('span', 'ev-meta-item');
        ph.appendChild(iconEl('photo', 13));
        ph.appendChild(document.createTextNode(STR.hasPhoto));
        meta.appendChild(ph);
      }
      main.appendChild(meta);

      // メモの1行目
      if (ev.memo) {
        const firstLine = String(ev.memo).split(/\r?\n/)[0];
        main.appendChild(el('div', 'ev-memo-preview', firstLine));
      }

      if (ev.overridden) {
        const ovTag = el('span', 'ev-override-tag');
        ovTag.appendChild(iconEl('edit', 12));
        ovTag.appendChild(document.createTextNode(STR.overriddenBadge));
        main.appendChild(ovTag);
      }
      // 同時編集の上書き通知
      if (ev.conflict) {
        const tag = el('span', 'ev-conflict-tag');
        tag.appendChild(iconEl('warn', 13));
        tag.appendChild(document.createTextNode(STR.conflictShort));
        main.appendChild(tag);
      }

      card.appendChild(main);
      card.onclick = () => {
        if (ev.isBirthday) onSelectDay(ds);
        else onOpenEvent(ev);
      };
      group.appendChild(card);
    });

    inner.appendChild(group);
  }

  if (renderedCount === 0) {
    const empty = el('div', 'kit-row-sub', STR.noUpcoming);
    empty.style.textAlign = 'center';
    empty.style.padding = '36px 12px';
    inner.appendChild(empty);
  }

  scroll.appendChild(inner);
  container.appendChild(scroll);
}

// ============================================================
// 案 E: 家族ごとの列（Family・6人以上は横スクロール）
// ============================================================
export function renderFamily(container, ctx) {
  const { curDate, events, dayMap, members, byId, selectedMembers, settings, onOpenEvent, onQuickAdd } = ctx;
  const todayStr = iso(todayDate());
  const weekStart = startOfWeek(curDate);
  const visibleMembers = selectedMembers.size > 0
    ? members.filter((m) => selectedMembers.has(m.id))
    : members;
  const cols = visibleMembers.length ? visibleMembers : members;

  const { evByDate, bdByDate } = groupByDate(events, dayMap, members, selectedMembers, settings);
  const filterOn = selectedMembers.size > 0;

  const outer = el('div', 'family-outer');
  const wrap = el('div', 'family-wrap');
  const isScrollable = cols.length >= 5;
  const table = el('div', 'family-table family-grid ' + (isScrollable ? 'is-scrollable' : 'is-fit'));
  table.style.setProperty('--fam-cols', String(cols.length));
  // 4人までは画面幅に収め、5人以上は横スクロールで見やすくする
  if (isScrollable) {
    const eff = effectiveScale(settings);
    const minColPx = Math.round((window.innerWidth <= 560 ? 84 : 116) * Math.max(0.85, Math.min(1.3, eff.event)));
    table.style.setProperty('--fam-min', minColPx + 'px');
  }

  // ヘッダー（Row 1: 左上の空白と家族の顔と名前）
  const corner = el('div', 'family-corner');
  corner.style.gridRow = '1';
  corner.style.gridColumn = '1';
  table.appendChild(corner);

  cols.forEach((m, mIdx) => {
    const mh = el('div', 'family-mhead');
    mh.style.gridRow = '1';
    mh.style.gridColumn = String(mIdx + 2);
    const av = el('span', 'avatar', memberShort(m.name));
    av.style.setProperty('--mc', m.color);
    mh.appendChild(av);
    mh.appendChild(el('span', 'family-mname', m.name));
    table.appendChild(mh);
  });

  // メンバー列ごとの複数日予定を抽出し、重ならない縦レーンに配置
  const spanPlByMember = cols.map((m) => {
    const memberSpanEvents = (events || []).filter((ev) => {
      if (!isSpanEvent(ev)) return false;
      const mList = ev.members || [];
      if (filterOn && mList.length > 0 && !mList.some((id) => selectedMembers.has(id))) return false;
      return mList.length === 0 || mList.includes(m.id);
    });
    const spanItems = extractWeekItems({
      events: memberSpanEvents,
      bdByDate: null,
      weekStartDate: weekStart,
      selectedMembers: new Set(),
      settings,
      includeTimed: true,
    });
    return placeLanes(spanItems, null);
  });

  // 7日分の行（Row 2..8）
  const cellMatrix = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(weekStart, i);
    const ds = iso(d);
    const isToday = ds === todayStr;
    const w = d.getDay();
    const info = dayMap[ds] || {};
    const hol = settings.showHolidays ? info.holiday : null;
    const rk = settings.showRokuyo ? info.rokuyo : null;
    const rowNum = i + 2;

    const rowBg = el('div', 'family-row-bg' + (isToday ? ' today' : ''));
    rowBg.style.gridRow = String(rowNum);
    rowBg.style.gridColumn = '1 / -1';
    table.appendChild(rowBg);

    const dcol = el('div', 'family-date-col' + (isToday ? ' today' : ''));
    dcol.style.gridRow = String(rowNum);
    dcol.style.gridColumn = '1';
    const dline = el('div', 'family-dline');
    const numCls = 'day-num' + (isToday ? ' today' : (w === 0 || hol) ? ' sun' : w === 6 ? ' sat' : '');
    dline.appendChild(el('span', numCls, d.getDate()));
    dline.appendChild(el('span', 'family-dow' + (w === 0 || hol ? ' sun' : w === 6 ? ' sat' : ''), `（${STR.dow[w]}）`));
    dcol.appendChild(dline);
    if (rk) dcol.appendChild(el('span', 'rokuyo', rk));
    if (hol) dcol.appendChild(el('span', 'family-hol', hol));
    table.appendChild(dcol);

    const rowCells = [];
    cols.forEach((m, mIdx) => {
      const cell = el('div', 'family-cell');
      cell.style.gridRow = String(rowNum);
      cell.style.gridColumn = String(mIdx + 2);

      let activeLanes = 0;
      spanPlByMember[mIdx].shown.forEach((it) => {
        if (it.a <= i && i <= it.b && it.L + 1 > activeLanes) {
          activeLanes = it.L + 1;
        }
      });
      cell.style.setProperty('--rail-lanes', String(activeLanes));
      cell.addEventListener('click', () => onQuickAdd(ds, m.id));
      table.appendChild(cell);
      rowCells.push(cell);
    });
    cellMatrix.push({ ds, rowCells });
  }

  // 各メンバー列の複数日予定を「縦の連続帯レール + 開始日のタイトル札1枚」として配置
  cols.forEach((m, mIdx) => {
    spanPlByMember[mIdx].shown.forEach((it) => {
      const ev = it.ev;
      const col = ev.color || m.color;
      const isAll = !ev.members || ev.members.length === 0;
      const rangeText = shortDateRangeLabel(it.origStart, it.origEnd);

      const rail = el(
        'button',
        'family-span-rail' + (it.contLeft ? ' cont-top' : '') + (it.contRight ? ' cont-bottom' : '')
      );
      rail.type = 'button';
      rail.style.gridColumn = String(mIdx + 2);
      rail.style.gridRow = `${it.a + 2} / ${it.b + 3}`;
      rail.style.setProperty('--rail-lane', String(it.L));
      rail.style.setProperty('--ec', col);
      rail.setAttribute('aria-label', `${ev.title}（${rangeText}）`);
      rail.onclick = (e) => {
        e.stopPropagation();
        onOpenEvent(ev);
      };
      attachHoverPop(rail, () => buildEventHoverNode(ev, byId));
      table.appendChild(rail);

      const headChip = el(
        'button',
        'family-ev family-span-head' + (it.contLeft ? ' cont-top' : '') + (it.contRight ? ' cont-bottom' : '')
      );
      headChip.type = 'button';
      headChip.style.setProperty('--ec', col);
      headChip.style.setProperty('--ec-fg', contrastFg(col));
      const metaParts = [
        it.contLeft ? `‹ ${rangeText}` : rangeText,
        !ev.allDay && !it.contLeft ? formatTime(ev.start) : null,
        isAll ? STR.everyoneTag : null,
      ].filter(Boolean);
      const tMeta = el('span', 'family-ev-time', metaParts.join(' ・ '));
      headChip.appendChild(tMeta);
      const tLine = el('span', 'family-ev-title');
      if (ev.private) tLine.appendChild(iconEl('lock', 12));
      tLine.appendChild(document.createTextNode(ev.title));
      if (it.contRight) {
        const cr = el('span', 'family-span-cont-arrow', '›');
        cr.setAttribute('aria-hidden', 'true');
        tLine.appendChild(cr);
      }
      headChip.appendChild(tLine);
      headChip.onclick = (e) => {
        e.stopPropagation();
        onOpenEvent(ev);
      };
      attachHoverPop(headChip, () => buildEventHoverNode(ev, byId));

      const setHover = (on) => {
        rail.classList.toggle('is-span-hover', on);
        headChip.classList.toggle('is-span-hover', on);
      };
      rail.addEventListener('mouseenter', () => setHover(true));
      rail.addEventListener('mouseleave', () => setHover(false));
      headChip.addEventListener('mouseenter', () => setHover(true));
      headChip.addEventListener('mouseleave', () => setHover(false));

      cellMatrix[it.a].rowCells[mIdx].appendChild(headChip);
    });
  });

  // 誕生日と単日予定を日別セルへ配置
  cellMatrix.forEach(({ ds, rowCells }) => {
    const dayEvs = (evByDate[ds] || []).filter((ev) => !isSpanEvent(ev));
    const dayBdays = bdByDate[ds] || [];

    cols.forEach((m, mIdx) => {
      const cell = rowCells[mIdx];

      dayBdays.filter((b) => b.memberId === m.id).forEach((b) => {
        const bev = makeBirthdayEvent(b, ds, byId);
        const card = el('button', 'family-ev');
        card.type = 'button';
        card.style.setProperty('--ec', m.color);
        card.appendChild(el('span', 'family-ev-time', STR.allDay));
        card.appendChild(el('span', 'family-ev-title', bev.shortTitle));
        card.onclick = (e) => { e.stopPropagation(); onQuickAdd(ds, m.id); };
        cell.appendChild(card);
      });

      const mine = dayEvs.filter((ev) => !ev.members || ev.members.length === 0 || ev.members.includes(m.id));
      mine.forEach((ev) => {
        const c = ev.color || m.color;
        const card = el('button', 'family-ev');
        card.type = 'button';
        card.style.setProperty('--ec', c);
        const tLabel = ev.allDay ? STR.allDay : formatTime(ev.start);
        const isAll = !ev.members || ev.members.length === 0;
        card.appendChild(el('span', 'family-ev-time', isAll ? `${tLabel} ・ ${STR.everyoneTag}` : tLabel));
        const tLine = el('span', 'family-ev-title');
        if (ev.overridden) tLine.appendChild(iconEl('edit', 11));
        if (ev.private) tLine.appendChild(iconEl('lock', 12));
        tLine.appendChild(document.createTextNode(ev.title));
        card.appendChild(tLine);
        if (ev.overridden) {
          card.dataset.overridden = '1';
          card.title = `${ev.title}（${STR.overriddenBadge}）`;
        }
        card.onclick = (e) => {
          e.stopPropagation();
          onOpenEvent(ev);
        };
        attachHoverPop(card, () => buildEventHoverNode(ev, byId));
        cell.appendChild(card);
      });
    });
  });

  wrap.appendChild(table);
  outer.appendChild(wrap);

  // 横スクロール時の続きを示す視覚的な印（影・薄いグラデーション帯・右矢印）
  const edgeLeft = el('div', 'family-edge-left');
  edgeLeft.setAttribute('aria-hidden', 'true');
  const edgeRight = el('div', 'family-edge-right');
  edgeRight.setAttribute('aria-hidden', 'true');
  const edgePill = el('span', 'family-edge-pill', '›');
  edgeRight.appendChild(edgePill);
  outer.appendChild(edgeLeft);
  outer.appendChild(edgeRight);

  const updateScrollHints = () => {
    const maxScroll = Math.max(0, wrap.scrollWidth - wrap.clientWidth);
    outer.classList.toggle('has-scroll-left', wrap.scrollLeft > 2);
    outer.classList.toggle('has-scroll-right', maxScroll > 2 && wrap.scrollLeft < maxScroll - 2);
  };
  wrap.addEventListener('scroll', updateScrollHints, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(updateScrollHints);
    ro.observe(wrap);
    ro.observe(table);
  }
  requestAnimationFrame(updateScrollHints);

  container.appendChild(outer);
}

/** 週の時刻の線の位置（1時間の高さ --wk-h は週の表が持つ） */
function nowLineTop() {
  const mock = /^(\d{2}):(\d{2})$/.exec(window.__MOCK_NOW || '');
  const now = new Date();
  const mins = mock ? Number(mock[1]) * 60 + Number(mock[2]) : now.getHours() * 60 + now.getMinutes();
  return `calc(var(--wk-h) * ${mins / 60})`;
}
/** 時刻の線を今の位置へ動かす（1分ごと・画面に戻った時） */
export function moveNowLines() {
  document.querySelectorAll('.wk-now').forEach((x) => { x.style.top = nowLineTop(); });
}

// ============================================================
// 案 C: 週表示（時間目盛り Week Timeline）
// ============================================================
export function renderWeek(container, ctx) {
  const { curDate, events, dayMap, members, byId, selectedMembers, settings, onSelectDay, onOpenEvent, onQuickAdd } = ctx;
  const todayStr = iso(todayDate());
  const weekStart = startOfWeek(curDate);
  const { evByDate, bdByDate } = groupByDate(events, dayMap, members, selectedMembers, settings);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const isNarrow = vw <= 560;
  const eff = effectiveScale(settings);
  const scaleH = Math.max(0.85, Math.min(1.45, eff.event));
  const HOUR_H = Math.round((vh <= 520 ? 48 : (isNarrow ? 54 : 56)) * scaleH);

  // 日付・六曜・祝日ヘッダー
  const head = el('div', 'week-head');
  head.appendChild(el('div', ''));
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(weekStart, i);
    const ds = iso(d);
    const isToday = ds === todayStr;
    const w = d.getDay();
    const info = dayMap[ds] || {};
    const hol = settings.showHolidays ? info.holiday : null;
    const rk = settings.showRokuyo ? info.rokuyo : null;
    days.push({ d, ds, isToday, w, hol, rk });

    const col = el('button', 'wk-col-head' + (isToday ? ' today' : ''));
    col.type = 'button';
    col.appendChild(el('span', 'wk-dow' + (w === 0 || hol ? ' sun' : w === 6 ? ' sat' : ''), STR.dow[w]));
    const numCls = 'day-num' + (isToday ? ' today' : (w === 0 || hol) ? ' sun' : w === 6 ? ' sat' : '');
    col.appendChild(el('span', numCls, d.getDate()));
    if (rk) col.appendChild(el('span', 'rokuyo', rk));
    if (hol) col.appendChild(el('span', 'wk-hol', hol));
    col.onclick = () => onSelectDay(ds);
    head.appendChild(col);
  }
  container.appendChild(head);

  // 終日・複数日・誕生日の段（横1本の帯で連結）
  const alldayItems = extractWeekItems({
    events,
    bdByDate,
    weekStartDate: weekStart,
    selectedMembers,
    settings,
    includeTimed: false,
  });
  const alldayPl = placeLanes(alldayItems, null);
  const alldayRows = Math.max(1, alldayPl.laneCount);
  const allday = el('div', 'week-allday' + (alldayPl.shown.length === 0 ? ' is-empty' : ''));
  allday.style.gridTemplateRows = alldayPl.shown.length > 0 ? `repeat(${alldayRows}, auto)` : 'minmax(24px, auto)';

  const alldayLbl = el('span', 'wk-allday-label', STR.allDay);
  alldayLbl.style.gridColumn = '1';
  alldayLbl.style.gridRow = `1 / ${alldayRows + 1}`;
  allday.appendChild(alldayLbl);

  for (let i = 0; i < 7; i++) {
    const bg = el('div', 'wk-allday-bg');
    bg.style.gridColumn = String(i + 2);
    bg.style.gridRow = `1 / ${alldayRows + 1}`;
    allday.appendChild(bg);
  }

  alldayPl.shown.forEach((it) => {
    const chip = buildSpanChip(it, {
      byId,
      settings,
      isPortrait: false,
      onSelectDay,
      onOpenDay: onSelectDay,
      onOpenEvent,
      showTime: true,
    });
    chip.style.gridColumn = `${it.a + 2} / ${it.b + 3}`;
    chip.style.gridRow = String(it.L + 1);
    allday.appendChild(chip);
  });
  container.appendChild(allday);

  // 時刻グリッド（0〜24時）
  const body = el('div', 'week-body');
  const grid = el('div', 'week-grid');
  grid.style.setProperty('--wk-h', HOUR_H + 'px');
  grid.style.height = (24 * HOUR_H) + 'px';

  const hoursCol = el('div', 'wk-hours');
  for (let h = 1; h <= 23; h++) {
    const lb = el('span', 'wk-hour-label', `${h}:00`);
    lb.style.top = (h * HOUR_H) + 'px';
    hoursCol.appendChild(lb);
  }
  grid.appendChild(hoursCol);

  days.forEach(({ ds, isToday }) => {
    const col = el('div', 'wk-col' + (isToday ? ' today' : ''));
    col.addEventListener('click', (e) => {
      const rect = col.getBoundingClientRect();
      const y = Math.max(0, e.clientY - rect.top);
      const h = Math.min(23, Math.floor(y / HOUR_H));
      onQuickAdd(ds, null, `${String(h).padStart(2, '0')}:00`);
    });

    // 単日の時刻付き予定の重なりレーン計算（複数日予定は上の終日段に帯表示）
    const timed = (evByDate[ds] || []).filter((e) => !e.allDay && !isSpanEvent(e)).map((ev) => {
      const st = formatTime(ev.start) || '09:00';
      const en = formatTime(ev.end) || st;
      const [sh, sm] = st.split(':').map(Number);
      const [eh, em] = en.split(':').map(Number);
      const startMin = sh * 60 + (sm || 0);
      const endMin = Math.max(startMin + 30, eh * 60 + (em || 0));
      return { ev, startMin, endMin };
    }).sort((a, b) => a.startMin - b.startMin || (b.endMin - b.startMin) - (a.endMin - a.startMin));

    const lanes = [];
    timed.forEach((item) => {
      let lane = 0;
      while (lanes[lane] && lanes[lane] > item.startMin) lane++;
      item.lane = lane;
      lanes[lane] = item.endMin;
    });
    const totalLanes = Math.max(1, lanes.length);

    timed.forEach(({ ev, startMin, endMin, lane }) => {
      const c = eventColor(ev, byId);
      const boxH = Math.max(Math.round(25 * eff.event), ((endMin - startMin) / 60) * HOUR_H - 2);
      const gutterW = Math.round((isNarrow ? 40 : 46) * eff.event);
      const estColW = ((vw - gutterW) / 7) / totalLanes;
      const isCompactRow = boxH < 46 * eff.event && estColW >= 88 * eff.event;
      const isCompactNarrow = !isCompactRow && boxH < 36 * eff.event;

      const box = el('button', 'wk-ev' + (isCompactRow ? ' compact' : isCompactNarrow ? ' compact-narrow' : '') + (totalLanes > 1 ? ' split' : '') + (ev.overridden ? ' is-overridden' : ''));
      box.type = 'button';
      box.style.setProperty('--ec', c);
      box.style.setProperty('--ec-fg', contrastFg(c));
      if (ev.overridden) {
        box.dataset.overridden = '1';
        box.title = `${ev.title}（${STR.overriddenBadge}）`;
      }
      box.style.top = ((startMin / 60) * HOUR_H + 1) + 'px';
      box.style.height = boxH + 'px';
      const wPct = 100 / totalLanes;
      const padX = isNarrow ? 1 : 2;
      box.style.left = `calc(${lane * wPct}% + ${padX}px)`;
      box.style.width = `calc(${wPct}% - ${padX * 2}px)`;

      const tLine = el('span', 'wk-ev-time');
      tLine.appendChild(document.createTextNode(formatTime(ev.start)));
      if (isNarrow && ev.private && !isCompactNarrow) tLine.appendChild(iconEl('lock', 10));
      if (!isNarrow && !isCompactRow && ev.overridden) tLine.appendChild(iconEl('edit', 11));
      if (!isNarrow && !isCompactRow && ev.repeat) tLine.appendChild(iconEl('repeat', 11));
      if (!isNarrow && !isCompactRow && ev.commentCount > 0) tLine.appendChild(iconEl('comment', 11));
      box.appendChild(tLine);

      const titleLine = el('span', 'wk-ev-title');
      if (ev.overridden && (isNarrow || isCompactRow)) titleLine.appendChild(iconEl('edit', 11));
      if (ev.private && (!isNarrow || isCompactNarrow)) titleLine.appendChild(iconEl('lock', 11));
      titleLine.appendChild(document.createTextNode(ev.title));
      // 細く割れて時刻を省いた時に、題を出せる行数（style.css の .wk-ev.split）
      if (totalLanes > 1) titleLine.style.setProperty('--wk-fit', String(Math.max(1, Math.floor((boxH - 4) / (16.1 * eff.event)))));
      if (!isCompactRow && !isCompactNarrow) {
        const lines = Math.max(1, Math.floor((boxH - 18 * eff.event) / (16 * eff.event)));
        titleLine.style.setProperty('--wk-lines', String(lines));
      }
      box.appendChild(titleLine);

      box.onclick = (e) => {
        e.stopPropagation();
        onOpenEvent(ev);
      };
      attachHoverPop(box, () => buildEventHoverNode(ev, byId));
      col.appendChild(box);
    });

    if (isToday) {
      const line = el('div', 'wk-now');
      line.style.top = nowLineTop();
      col.appendChild(line);
    }

    grid.appendChild(col);
  });

  body.appendChild(grid);
  container.appendChild(body);
  // 初期表示で朝7時の位置（または現在の週スクロール位置）へ合わせる
  const targetTop = ctx.weekScrollTop != null ? ctx.weekScrollTop : Math.max(0, 7 * HOUR_H - 10);
  body.scrollTop = targetTop;
  requestAnimationFrame(() => {
    body.scrollTop = targetTop;
  });
  if (ctx.isCenter !== false && typeof ctx.onWeekScroll === 'function') {
    body.addEventListener('scroll', () => {
      if (body.isConnected) ctx.onWeekScroll(body.scrollTop);
    }, { passive: true });
  }
}

// ============================================================
// 年表示（Year・12か月の小さな暦）
// ============================================================
export function renderYear(container, ctx) {
  const { curDate, events, dayMap, members, byId, selectedMembers, settings, onSelectDay, onJumpMonth } = ctx;
  const year = curDate.getFullYear();
  const todayStr = iso(todayDate());
  const nowD = todayDate();
  const { evByDate, bdByDate } = groupByDate(events, dayMap, members, selectedMembers, settings);

  container.appendChild(el('div', 'year-head', `${year}年`));

  const scroll = el('div', 'year-scroll');
  const grid = el('div', 'year-grid');

  for (let mo = 0; mo < 12; mo++) {
    const card = el('section', 'ymon');
    const isNowMonth = year === nowD.getFullYear() && mo === nowD.getMonth();
    const mh = el('button', 'ymh' + (isNowMonth ? ' now' : ''), `${mo + 1}月`);
    mh.type = 'button';
    mh.onclick = () => onJumpMonth(year, mo);
    card.appendChild(mh);

    const daysGrid = el('div', 'ydays');
    STR.dow.forEach((lbl, wi) => {
      daysGrid.appendChild(el('span', 'yw' + (wi === 0 ? ' sun' : wi === 6 ? ' sat' : ''), lbl));
    });

    const first = new Date(year, mo, 1);
    const start = startOfWeek(first);
    for (let d = start; d.getMonth() === mo || d < first; d = addDays(d, 1)) {
      if (d < first) {
        daysGrid.appendChild(el('span', 'yd blank'));
        continue;
      }
      const ds = iso(d);
      const isToday = ds === todayStr;
      const w = d.getDay();
      const info = dayMap[ds] || {};
      const hol = settings.showHolidays ? info.holiday : null;
      const bdays = bdByDate[ds] || [];
      const dayEvs = evByDate[ds] || [];

      const cls = 'yd' + (isToday ? ' today' : (w === 0 || hol) ? ' sun' : w === 6 ? ' sat' : '') + (hol ? ' hol' : '');
      const btn = el('button', cls, d.getDate());
      btn.type = 'button';
      btn.dataset.date = ds;
      if (isToday) btn.setAttribute('aria-current', 'date');

      // 予定・誕生日の色ドット（誕生日優先・最大3点）
      const colors = [];
      bdays.forEach((b) => {
        const m = byId[b.memberId];
        if (m && !colors.includes(m.color)) colors.push(m.color);
      });
      dayEvs.forEach((ev) => {
        const c = eventColor(ev, byId);
        if (!colors.includes(c)) colors.push(c);
      });
      if (colors.length) {
        const dots = el('span', 'ydots');
        colors.slice(0, 3).forEach((c) => {
          const dot = document.createElement('i');
          dot.style.setProperty('--dc', c);
          dots.appendChild(dot);
        });
        btn.appendChild(dots);
      }

      btn.onclick = () => onSelectDay(ds);
      attachHoverPop(btn, () => buildDayHoverNode(ds, info, dayEvs, bdays, byId, settings));
      daysGrid.appendChild(btn);
    }

    card.appendChild(daysGrid);
    grid.appendChild(card);
  }

  scroll.appendChild(grid);
  container.appendChild(scroll);
}
