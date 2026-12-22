// 共通ユーティリティ（トースト・2回押し確認・日付計算・コントラスト判定・本物 QR SVG 生成）
import { STR } from './strings.js';
import { iconEl } from './icons.js';
import { qrToSvg } from './qr.js';

export const THEME_ORDER = ['washi', 'sumi', 'shiro', 'ai', 'sakura'];
export const THEME_PREVIEW = {
  washi: { card: '#fbf8f2', fg: '#222226', accent: '#b4472f', line: '#d8d0c0' },
  sumi: { card: '#1e2025', fg: '#f3f1ed', accent: '#ee8a6f', line: '#3a3d45' },
  shiro: { card: '#ffffff', fg: '#1f1f1f', accent: '#0b57d0', line: '#dadce0' },
  ai: { card: '#fffdf8', fg: '#1a1a1e', accent: '#2f5d8c', line: '#cfc6b4' },
  sakura: { card: '#ffffff', fg: '#2a2224', accent: '#a3354f', line: '#ead3d7' },
};

export const VIEW_ORDER = ['list', 'family', 'week', 'month', 'year'];

export const TEXT_SCALE_MIN = 70;
export const TEXT_SCALE_MAX = 140;
export const TEXT_SCALE_STEP = 5;

export function clampTextScale(v, fallback = 100) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(TEXT_SCALE_MIN, Math.min(TEXT_SCALE_MAX, n));
  return Math.round(clamped / TEXT_SCALE_STEP) * TEXT_SCALE_STEP;
}

export function resolveTextScale(settings) {
  const s = settings || {};
  const legacy = s.textSize === 'small' ? 85 : s.textSize === 'large' ? 120 : 100;
  const ts = s.textScale && typeof s.textScale === 'object' ? s.textScale : null;
  return {
    head: ts && ts.head != null ? clampTextScale(ts.head, legacy) : legacy,
    date: ts && ts.date != null ? clampTextScale(ts.date, legacy) : legacy,
    event: ts && ts.event != null ? clampTextScale(ts.event, legacy) : legacy,
  };
}

export function textScaleLabel(v) {
  const n = clampTextScale(v, 100);
  const tier = n < 95 ? STR.set.textSmall : n > 105 ? STR.set.textLarge : STR.set.textNormal;
  return `${tier} ${n}%`;
}

export function textScaleSummary(scale) {
  const s = scale || {};
  const head = clampTextScale(s.head, 100);
  const date = clampTextScale(s.date, 100);
  const event = clampTextScale(s.event, 100);
  if (head === 100 && date === 100 && event === 100) return STR.set.textNormal;
  if (head === date && date === event) return STR.set.textScaleSummaryAll(head);
  return `${STR.set.textScaleShortHead} ${head}%・${STR.set.textScaleShortDate} ${date}%・${STR.set.textScaleShortEvent} ${event}%`;
}

export function pad(n) {
  return n < 10 ? '0' + n : String(n);
}

export function iso(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseIso(s) {
  const p = String(s || '').slice(0, 10).split('-').map(Number);
  return new Date(p[0], (p[1] || 1) - 1, p[2] || 1);
}

export function todayDate() {
  if (window.__MOCK_TODAY) return parseIso(window.__MOCK_TODAY);
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate());
}

export function addDays(d, n) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

export function startOfWeek(d) {
  return addDays(d, -d.getDay());
}

export function formatTime(isoStr) {
  if (!isoStr || isoStr.length < 16) return '';
  return isoStr.slice(11, 16);
}

export function formatDateJp(ds) {
  const d = parseIso(ds);
  return `${d.getMonth() + 1}月${d.getDate()}日（${STR.dow[d.getDay()]}）`;
}

export function formatDateFullJp(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function formatRelativeTime(isoStr) {
  if (!isoStr) return '';
  const diffMs = Math.max(0, Date.now() - new Date(isoStr).getTime());
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return STR.sync.justNow;
  if (mins < 60) return STR.sync.minsAgo(mins);
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return STR.sync.hoursAgo(hrs);
  return STR.sync.daysAgo(Math.floor(hrs / 24));
}

export function reminderKey(r) {
  if (r && typeof r === 'object') {
    return `d${Number(r.days)}@${String(r.time || '09:00')}`;
  }
  return `m${Number(r)}`;
}

export function normalizeReminderItem(r) {
  if (typeof r === 'number' || (typeof r === 'string' && /^\d+$/.test(r))) {
    const m = Number(r);
    return Number.isInteger(m) && m >= 0 && m <= 28 * 1440 ? m : null;
  }
  if (r && typeof r === 'object') {
    const d = Number(r.days);
    const tm = typeof r.time === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(r.time) ? r.time : null;
    if (Number.isInteger(d) && d >= 0 && d <= 28 && tm) return { days: d, time: tm };
  }
  return null;
}

export function dedupeAndSortReminders(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  list.forEach((x) => {
    const norm = normalizeReminderItem(x);
    if (norm === null) return;
    const k = reminderKey(norm);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(norm);
  });
  out.sort((a, b) => {
    const ta = typeof a === 'number' ? a : (a.days * 1440 + 100000);
    const tb = typeof b === 'number' ? b : (b.days * 1440 + 100000);
    if (ta !== tb) return ta - tb;
    if (typeof a === 'object' && typeof b === 'object') return a.time.localeCompare(b.time);
    return 0;
  });
  return out;
}

export function reminderLabel(r) {
  if (r && typeof r === 'object') {
    const days = Number(r.days) || 0;
    const time = String(r.time || '09:00');
    if (days === 0) return STR.reminderDayZero(time);
    if (days === 1) return STR.reminderDayPrev(time);
    return STR.reminderDaysBefore(days, time);
  }
  const min = Number(r);
  const hit = STR.reminderOptions.find((o) => o.min === min);
  if (hit) return hit.label;
  if (min >= 1440 && min % 1440 === 0) return `${min / 1440}日前`;
  if (min >= 60 && min % 60 === 0) return `${min / 60}時間前`;
  return `${min}分前`;
}

/** yearDate: 毎年の時に月日も出す（入力の画面の要約） */
export function repeatSummary(rep, startDateStr, refDateStr, { yearDate = false } = {}) {
  if (!rep || !rep.freq) return '';
  const iv = Math.max(1, Number(rep.interval) || 1);
  let base = STR.repeatInterval(rep.freq, iv);
  if (rep.freq === 'yearly' && yearDate && startDateStr) {
    const d = parseIso(startDateStr);
    base = iv === 1 ? STR.repeatYearlyDate(d.getMonth() + 1, d.getDate()) : `${base} ${d.getMonth() + 1}月${d.getDate()}日`;
  } else if (rep.freq === 'weekly') {
    if (Array.isArray(rep.weekdays) && rep.weekdays.length > 0) {
      const days = [...new Set(rep.weekdays.map(Number))]
        .filter((x) => Number.isInteger(x) && x >= 0 && x <= 6)
        .sort((a, b) => a - b);
      const names = days.map((w) => STR.dow[w]);
      if (days.join() === '1,2,3,4,5') {
        base = `${base} ${STR.repeatWeekdaysPreset}`;
      } else if (names.length === 1 && iv === 1) {
        base = `毎週${names[0]}曜日`;
      } else if (names.length > 0) {
        base = `${base} ${STR.repeatWeeklyDays(names)}`;
      }
    } else if (iv === 1 && startDateStr) {
      const d = parseIso(startDateStr);
      base = `毎週${STR.dow[d.getDay()]}曜日`;
    }
  } else if (rep.freq === 'monthly') {
    if (rep.nth != null && rep.weekday != null) {
      const dowName = STR.dow[Number(rep.weekday)] || '';
      const part = Number(rep.nth) === -1
        ? STR.repeatMonthlyLast(dowName)
        : STR.repeatMonthlyNth(Number(rep.nth), dowName);
      base = `${base} ${part}`;
    } else if (startDateStr) {
      const d = parseIso(startDateStr);
      base = iv === 1 ? STR.repeatMonthlyDate(d.getDate()) : `${base} ${d.getDate()}日`;
    }
  }
  if (rep.until) {
    const u = parseIso(rep.until);
    const refYear = refDateStr
      ? parseIso(refDateStr).getFullYear()
      : (startDateStr ? parseIso(startDateStr).getFullYear() : todayDate().getFullYear());
    const datePart = u.getFullYear() !== refYear
      ? `${u.getFullYear()}年${u.getMonth() + 1}月${u.getDate()}日`
      : `${u.getMonth() + 1}月${u.getDate()}日`;
    return STR.repeatJoin(base, STR.repeatUntil(datePart));
  }
  return base;
}

// 背景色に対する文字色（白とのコントラスト比 3.0 未満の明るい色だけ濃い字）
export function contrastFg(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return '#ffffff';
  const v = parseInt(m[1], 16);
  const toLin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const lum = 0.2126 * toLin((v >> 16) & 255) + 0.7152 * toLin((v >> 8) & 255) + 0.0722 * toLin(v & 255);
  const ratioWhite = (1.0 + 0.05) / (lum + 0.05);
  return ratioWhite < 3.0 ? '#1a1a1e' : '#ffffff';
}

export function memberShort(name) {
  const s = String(name || '?').trim();
  return s ? Array.from(s)[0] : '?';
}

export function eventColor(ev, byId) {
  if (ev.color) return ev.color;
  if (Array.isArray(ev.members) && ev.members.length > 0) {
    const m = byId[ev.members[0]];
    if (m && m.color) return m.color;
  }
  return '#8a5a12';
}

export function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = String(text);
  return node;
}

// ピル型スイッチ行（行全体のどこを押しても切り替わる）
export function makeSwitchRow({ label, sub, checked, onChange }) {
  const row = document.createElement('label');
  row.className = 'kit-row clickable';
  const main = el('span', 'kit-row-main');
  main.appendChild(el('span', 'kit-row-label', label));
  if (sub) main.appendChild(el('span', 'kit-row-sub', sub));
  const sw = el('span', 'kit-switch');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = !!checked;
  input.addEventListener('change', () => onChange(input.checked));
  sw.appendChild(input);
  sw.appendChild(document.createElement('i'));
  row.appendChild(main);
  row.appendChild(sw);
  return { row, input };
}

// トースト通知（画面下部に重ねて3秒表示）
let noteEl = null;
let noteTimer = 0;
export function note(msg) {
  if (!msg) return;
  if (!noteEl || !noteEl.isConnected) {
    noteEl = el('div', 'kit-note');
    noteEl.setAttribute('role', 'status');
    noteEl.setAttribute('aria-live', 'polite');
    document.body.appendChild(noteEl);
  }
  noteEl.textContent = msg;
  void noteEl.offsetWidth;
  noteEl.classList.add('on');
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => noteEl.classList.remove('on'), 3000);
}

// 2回押し確認（0.4秒未満の連打は無視・3秒で解除）
export function twoPress(btn, armedText, fn, ms = 3000) {
  let orig = null;
  let timer = 0;
  let armed = false;
  let armedAt = 0;

  function reset() {
    armed = false;
    clearTimeout(timer);
    btn.classList.remove('kit-armed');
    if (orig !== null) btn.textContent = orig;
  }

  btn.addEventListener('click', (e) => {
    e.preventDefault();
    if (armed && Date.now() - armedAt < 400) return;
    if (armed) {
      reset();
      fn(e);
      return;
    }
    orig = btn.textContent;
    armed = true;
    armedAt = Date.now();
    btn.textContent = armedText;
    btn.classList.add('kit-armed');
    timer = setTimeout(reset, ms);
  });

  return { reset };
}

// 本物の QR コード SVG 生成（ISO/IEC 18004・誤り訂正レベル M・クワイエットゾーン 4 モジュール）
export function renderQrSvg(qrText, sizePx = 240) {
  const s = String(qrText || '');
  const { svg, version, size } = qrToSvg(s, {
    sizePx,
    quietZone: 4,
    ariaLabel: STR.setup.inviteQrAria,
  });
  const box = el('div', 'qr-box');
  box.dataset.qrText = s;
  box.dataset.qrVersion = String(version);
  box.dataset.qrSize = String(size);
  box.innerHTML = svg;
  return box;
}

// SyncStatus の表示用ドット種別・ランプ色（ok / sending / offline / warn）とテキスト
export function syncStatusPresentation(s) {
  const st = s || { state: 'ok', lastReceivedAt: null, pendingCount: 0, joining: null };
  if (st.joining === 'rejected') {
    return { dotClass: 'sync-dot offline', tone: 'warn', text: STR.sync.joiningRejected, isWarn: true, action: null };
  }
  if (st.joining === 'expired') {
    return { dotClass: 'sync-dot offline', tone: 'warn', text: STR.sync.joiningExpired, isWarn: true, action: null };
  }
  if (st.joining === 'waiting') {
    return { dotClass: 'sync-dot sending', tone: 'sending', text: STR.sync.joiningWaiting, isWarn: false, action: null };
  }
  if (st.familyClosed) {
    return {
      dotClass: 'sync-dot offline',
      tone: 'warn',
      text: STR.sync.familyClosedBar(st.familyClosed.byName),
      isWarn: true,
      action: 'rejoin',
    };
  }
  if (st.maybeStranded) {
    return {
      dotClass: 'sync-dot sending',
      tone: 'warn',
      text: STR.sync.maybeStrandedBar,
      isWarn: false,
      action: 'rejoin',
    };
  }
  if (st.state === 'sending') {
    return { dotClass: 'sync-dot sending', tone: 'sending', text: STR.sync.sending(st.pendingCount || 0), isWarn: false, action: null };
  }
  if (st.state === 'offline') {
    return { dotClass: 'sync-dot offline', tone: 'offline', text: STR.sync.offline(st.pendingCount || 0), isWarn: false, action: null };
  }
  return {
    dotClass: 'sync-dot',
    tone: 'ok',
    text: STR.sync.ok(formatRelativeTime(st.lastReceivedAt)),
    isWarn: false,
    action: null,
  };
}

async function copyTextToClipboard(text) {
  const s = String(text || '');
  if (!s) return false;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(s);
      return true;
    } catch (_) {}
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = s;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return !!ok;
  } catch (_) {
    return false;
  }
}

/**
 * 招待コード（文字）で招く・加わる口を出すか。今は QR コードだけ（目の前で読み取る）。
 * true にすると、コピー・共有・貼り付けの欄が戻る。中身の口（joinWithQr 等）は変わらない
 */
export const INVITE_BY_TEXT = false;

/** カメラの使用を断った（許可すれば読み取れる）失敗か */
export const isCameraDenied = (err) => !!err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');

/** カメラの使用を断った時の案内（許可のし方）。「読み取れない端末」とは言わない */
export function buildCameraDeniedCard() {
  const card = el('div', 'join-warn-card camera-denied-card');
  const head = el('div', 'join-warn-head');
  head.appendChild(iconEl('warn', 20));
  head.appendChild(el('span', '', STR.setup.cameraDeniedTitle));
  card.appendChild(head);
  STR.setup.cameraDeniedHow.forEach((line) => card.appendChild(el('p', 'kit-row-sub', line)));
  return card;
}

// 招く側: QR・申し込み承認・重なり・作成失敗・受入後非表示・作り直し警告の共通描画（初期設定／設定／作り直しで使用）
export function renderInviteContent({
  container,
  invite,
  pendingJoins,
  joinCollided,
  joinRefused,
  acceptedName,
  inviteErr,
  inviteClosed,
  familyClosed,
  maybeStranded,
  recreateWarning,
  busy,
  qrSize = 220,
  onReissue,
  onAccept,
  onReject,
  onOpenRejoin,
}) {
  container.textContent = '';

  // ほかの端末で家族が作り直された時は招待不可
  if (familyClosed) {
    const warnCard = el('div', 'join-warn-card');
    const head = el('div', 'join-warn-head');
    head.appendChild(iconEl('warn', 20));
    head.appendChild(el('span', '', STR.sync.familyClosedInviteErr));
    warnCard.appendChild(head);
    if (onOpenRejoin) {
      const rejoinBtn = el('button', 'kit-btn primary', STR.sync.rejoinBtn);
      rejoinBtn.type = 'button';
      rejoinBtn.onclick = onOpenRejoin;
      warnCard.appendChild(rejoinBtn);
    }
    container.appendChild(warnCard);
    return;
  }

  // 取り残され疑いの間に招待を作る時も注意を出す
  if (maybeStranded) {
    const strCard = el('div', 'stranded-inline-card');
    const head = el('div', 'join-warn-head');
    head.appendChild(iconEl('warn', 18));
    head.appendChild(el('span', '', STR.sync.maybeStranded));
    strCard.appendChild(head);
    if (onOpenRejoin) {
      const rejoinBtn = el('button', 'kit-btn', STR.sync.rejoinBtn);
      rejoinBtn.type = 'button';
      rejoinBtn.onclick = onOpenRejoin;
      strCard.appendChild(rejoinBtn);
    }
    container.appendChild(strCard);
  }

  // 作り直し後の QR 画面では「チャットやメールで送らない」を目立たせる
  if (recreateWarning) {
    const warnBox = el('div', 'recreate-qr-warning');
    warnBox.appendChild(iconEl('warn', 20));
    const txt = el('div', 'recreate-qr-warning-text');
    txt.appendChild(document.createTextNode(STR.set.recreateQrWarnLead));
    txt.appendChild(el('strong', '', STR.set.recreateQrWarnStrong));
    txt.appendChild(document.createTextNode(STR.set.recreateQrWarnTail));
    warnBox.appendChild(txt);
    container.appendChild(warnBox);
  }

  // 申し込みが重なった時は安全のため古い QR を隠し、作り直しを案内
  if (joinCollided) {
    const warnCard = el('div', 'join-warn-card');
    const head = el('div', 'join-warn-head');
    head.appendChild(iconEl('warn', 20));
    head.appendChild(el('span', '', STR.setup.inviteCollidedMsg));
    warnCard.appendChild(head);
    const reissueBtn = el('button', 'kit-btn primary', STR.setup.inviteReissue);
    reissueBtn.type = 'button';
    reissueBtn.disabled = !!busy;
    reissueBtn.onclick = onReissue;
    warnCard.appendChild(reissueBtn);
    container.appendChild(warnCard);
    return;
  }

  // 受け付けなかった申し込みがある時は、短い案内と次にする事
  if (joinRefused) {
    const refusedCard = el('div', 'join-warn-card join-refused-card');
    const head = el('div', 'join-warn-head');
    head.appendChild(iconEl('warn', 20));
    head.appendChild(el('span', '', joinRefused === 'removed' ? STR.setup.joinRefusedRemoved : STR.setup.joinRefusedClash));
    refusedCard.appendChild(head);
    refusedCard.appendChild(el('p', 'kit-row-sub', STR.setup.joinRefusedNext));
    container.appendChild(refusedCard);
  }

  // 参加申し込みが届いていたら最上部に確認コードと「受け入れる」「断る」を出す
  if (Array.isArray(pendingJoins) && pendingJoins.length > 0) {
    pendingJoins.forEach((req) => {
      const card = el('div', 'join-req-card');
      card.appendChild(el('div', 'join-req-title', STR.setup.inviteReqTitle(req.memberName, req.deviceName)));
      const codeBox = el('div', 'join-req-code-box');
      codeBox.appendChild(el('span', 'join-req-code-label', STR.setup.inviteCodeLabel));
      codeBox.appendChild(el('div', 'qr-code-num', req.code));
      codeBox.appendChild(el('span', 'kit-row-sub', STR.setup.inviteCodeCaption));
      card.appendChild(codeBox);

      const acts = el('div', 'join-req-actions');
      const acceptBtn = el('button', 'kit-btn primary', STR.setup.inviteAcceptBtn);
      acceptBtn.type = 'button';
      acceptBtn.disabled = !!busy;
      acceptBtn.onclick = () => onAccept(req);

      const rejectBtn = el('button', 'kit-btn danger-sm', STR.setup.inviteRejectBtn);
      rejectBtn.type = 'button';
      rejectBtn.disabled = !!busy;
      rejectBtn.onclick = () => onReject(req);

      acts.appendChild(acceptBtn);
      acts.appendChild(rejectBtn);
      card.appendChild(acts);
      container.appendChild(card);
    });
  } else if (acceptedName !== null) {
    const doneCard = el('div', 'join-done-card');
    doneCard.appendChild(iconEl('check', 18));
    doneCard.appendChild(el('span', '', STR.setup.inviteAcceptedDone(acceptedName)));
    container.appendChild(doneCard);
  }

  // QR コードと操作ボタン（版3: 確認コードは申し込みが来てから上に出す）
  if (invite) {
    const canShare = typeof navigator.share === 'function';
    const qrWrap = el('div', 'invite-qr-block');

    if (!recreateWarning) {
      const stepsBox = el('div', 'invite-steps-box');
      const otherStep = canShare ? STR.setup.inviteStepOtherShare : STR.setup.inviteStepOtherCopy;
      (INVITE_BY_TEXT ? [STR.setup.inviteStepPhone, otherStep] : [STR.setup.inviteStepPhone]).forEach((line) => {
        const p = el('p', 'invite-step-line');
        const idx = line.indexOf(': ');
        if (idx > 0) {
          p.appendChild(el('strong', 'invite-step-head', line.slice(0, idx + 1)));
          p.appendChild(document.createTextNode(line.slice(idx + 1)));
        } else {
          p.textContent = line;
        }
        stepsBox.appendChild(p);
      });
      qrWrap.appendChild(stepsBox);
    }

    qrWrap.appendChild(renderQrSvg(invite.qrText, qrSize));
    const mins = Math.max(1, Math.round((new Date(invite.expiresAt).getTime() - Date.now()) / 60000));
    qrWrap.appendChild(el('span', 'kit-row-sub invite-expire', STR.setup.inviteExpire(mins)));

    if (!recreateWarning) {
      const notes = el('div', 'invite-code-notes');
      notes.appendChild(el('p', 'invite-code-note-warn', INVITE_BY_TEXT ? STR.setup.inviteSecurityNote : STR.setup.inviteFaceOnly));
      qrWrap.appendChild(notes);

      const actStack = el('div', 'invite-actions-stack');
      if (INVITE_BY_TEXT && canShare) {
        const shareBtn = el('button', 'kit-btn primary invite-action-main', '');
        shareBtn.type = 'button';
        shareBtn.appendChild(iconEl('share', 18));
        shareBtn.appendChild(document.createTextNode(STR.setup.inviteShareBtn));
        shareBtn.onclick = async () => {
          try {
            await navigator.share({
              title: STR.setup.inviteShareTitle,
              text: invite.qrText,
            });
          } catch (err) {
            if (err && err.name === 'AbortError') return;
            note(STR.setup.inviteCopyErr);
          }
        };
        actStack.appendChild(shareBtn);
      }

      const copyBlock = el('div', 'invite-copy-block');
      const copyBtn = el('button', canShare ? 'kit-btn invite-btn-subtle' : 'kit-btn primary invite-action-main', '');
      copyBtn.type = 'button';
      copyBtn.appendChild(iconEl('copy', 17));
      copyBtn.appendChild(document.createTextNode(STR.setup.inviteCopyCode));
      copyBtn.onclick = async () => {
        const ok = await copyTextToClipboard(invite.qrText);
        note(ok ? STR.setup.inviteCopiedToast : STR.setup.inviteCopyErr);
      };
      copyBlock.appendChild(copyBtn);
      copyBlock.appendChild(el('p', 'kit-row-sub invite-copy-hint', STR.setup.inviteCopyHint));
      if (INVITE_BY_TEXT) actStack.appendChild(copyBlock);

      const reissueBtn = el('button', 'kit-btn invite-btn-reissue', STR.setup.inviteReissue);
      reissueBtn.type = 'button';
      reissueBtn.disabled = !!busy;
      reissueBtn.onclick = onReissue;
      actStack.appendChild(reissueBtn);

      qrWrap.appendChild(actStack);
    } else {
      const rowActs = el('div', 'chip-group invite-qr-actions');
      const copyBtn = el('button', 'kit-btn', '');
      copyBtn.type = 'button';
      copyBtn.appendChild(iconEl('copy', 17));
      copyBtn.appendChild(document.createTextNode(STR.setup.inviteCopyCode));
      copyBtn.onclick = async () => {
        const ok = await copyTextToClipboard(invite.qrText);
        note(ok ? STR.setup.inviteCopiedToast : STR.setup.inviteCopyErr);
      };
      if (INVITE_BY_TEXT) rowActs.appendChild(copyBtn);

      const reissueBtn = el('button', 'kit-btn', STR.setup.inviteReissue);
      reissueBtn.type = 'button';
      reissueBtn.disabled = !!busy;
      reissueBtn.onclick = onReissue;
      rowActs.appendChild(reissueBtn);
      qrWrap.appendChild(rowActs);
    }

    container.appendChild(qrWrap);
  } else if (inviteErr) {
    const errCard = el('div', 'join-warn-card');
    const head = el('div', 'join-warn-head');
    head.appendChild(iconEl('warn', 20));
    head.appendChild(el('span', '', inviteErr));
    errCard.appendChild(head);
    const retryBtn = el('button', 'kit-btn primary', STR.setup.inviteRetryCreate);
    retryBtn.type = 'button';
    retryBtn.disabled = !!busy;
    retryBtn.onclick = onReissue;
    errCard.appendChild(retryBtn);
    container.appendChild(errCard);
  } else if (inviteClosed === 'rejected') {
    // 断った後の QR コードは使えないので隠し、作り直しを出す
    const deadCard = el('div', 'join-warn-card invite-dead-card');
    const head = el('div', 'join-warn-head');
    head.appendChild(iconEl('warn', 20));
    head.appendChild(el('span', '', STR.setup.inviteDeadMsg));
    deadCard.appendChild(head);
    const reissueBtn = el('button', 'kit-btn primary', STR.setup.inviteReissue);
    reissueBtn.type = 'button';
    reissueBtn.disabled = !!busy;
    reissueBtn.onclick = onReissue;
    deadCard.appendChild(reissueBtn);
    container.appendChild(deadCard);
  } else if (inviteClosed) {
    const closedCard = el('div', 'kit-card invite-closed-card');
    const row = el('div', 'kit-row');
    row.appendChild(el('span', 'kit-row-sub', STR.setup.inviteClosedHint));
    closedCard.appendChild(row);
    const actRow = el('div', 'kit-row');
    const reissueBtn = el('button', 'kit-btn', STR.setup.inviteReissue);
    reissueBtn.type = 'button';
    reissueBtn.disabled = !!busy;
    reissueBtn.onclick = onReissue;
    actRow.appendChild(reissueBtn);
    closedCard.appendChild(actRow);
    container.appendChild(closedCard);
  }

  // 申し込みも完了もエラーも閉鎖も無い時は待ち状態カードを表示
  if ((!pendingJoins || pendingJoins.length === 0) && acceptedName === null && !inviteErr && !inviteClosed) {
    const statusCard = el('div', 'kit-card invite-wait-card');
    const statusRow = el('div', 'kit-row');
    statusRow.appendChild(el('span', 'sync-dot'));
    statusRow.appendChild(el('span', 'kit-row-main', STR.setup.inviteWaiting));
    statusCard.appendChild(statusRow);
    container.appendChild(statusCard);
  }
}

// 加わる側: 確認コード待ち・断られた・期限切れカード（初期設定と設定の両方で使用）
export function buildJoinStatusCard({ joinCode, joining, joinReason, onRetry, onConfirmLater, showConfirmLater }) {
  if (joining === 'rejected' || joining === 'expired') {
    const warnCard = el('div', 'join-warn-card');
    const head = el('div', 'join-warn-head');
    head.appendChild(iconEl('warn', 20));
    // 断られた訳: 'replaced'（招く側が QR コードを作り直した）・'removed'（前に外した端末）・null（断った・申し込みが重なった）
    const rejectedMsg = { replaced: STR.setup.joinReplacedMsg, removed: STR.setup.joinRemovedMsg }[joinReason] || STR.setup.joinRejectedMsg;
    head.appendChild(el('span', '', joining === 'rejected' ? rejectedMsg : STR.setup.joinExpiredMsg));
    warnCard.appendChild(head);
    if (onRetry) {
      const retryBtn = el('button', 'kit-btn primary', STR.setup.joinRetryBtn);
      retryBtn.type = 'button';
      retryBtn.onclick = onRetry;
      warnCard.appendChild(retryBtn);
    }
    return warnCard;
  }

  if (joinCode || joining === 'waiting') {
    const card = el('div', 'join-wait-card');
    if (joinCode) {
      card.appendChild(el('span', 'join-req-code-label', STR.setup.joinVerifyTitle));
      const codeEl = el('div', 'qr-code-num', joinCode);
      card.appendChild(codeEl);
    }
    const waitRow = el('div', 'join-wait-row');
    waitRow.appendChild(el('span', 'sync-dot sending'));
    waitRow.appendChild(el('span', 'join-wait-text', STR.setup.joinWaitingDesc));
    card.appendChild(waitRow);
    if (showConfirmLater && onConfirmLater) {
      const laterBtn = el('button', 'kit-btn', STR.setup.joinConfirmLaterBtn);
      laterBtn.type = 'button';
      laterBtn.onclick = onConfirmLater;
      card.appendChild(laterBtn);
    }
    return card;
  }

  return null;
}

// 加わる側: 受け入れ後に家族の中から自分を選ぶ共通部品（初期設定と設定パネルで共用）
export function buildPickSelfContent({ members, initialName = '', initialColor = '#b4472f', busy = false, onSelectExisting, onSelectNew }) {
  const wrap = el('div', 'pick-self-stack');
  wrap.appendChild(el('p', 'setup-lead pick-self-lead', STR.setup.pickSelfLead));

  const candidates = (Array.isArray(members) ? members : []).filter((m) => !m.isMe);
  const NEW_ID = '__new__';
  let selectedId = null;
  let newName = initialName && initialName !== STR.setup.profileTempName ? initialName : '';
  let newColor = initialColor || '#b4472f';
  let isBusy = !!busy;

  const listCard = el('div', 'kit-card');
  listCard.setAttribute('role', 'radiogroup');
  listCard.setAttribute('aria-label', STR.setup.pickSelfTitle);

  const optionBtns = [];
  const newForm = el('div', 'pick-self-new-form');
  newForm.hidden = true;
  const errEl = el('div', 'form-err');
  errEl.hidden = true;
  const submitBtn = el('button', 'kit-btn primary pick-self-submit', STR.setup.pickSelfSelectPrompt);
  submitBtn.type = 'button';
  submitBtn.disabled = true;

  function syncUi() {
    optionBtns.forEach(({ el: b, id }) => {
      const on = id === selectedId;
      b.classList.toggle('is-selected', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    newForm.hidden = selectedId !== NEW_ID;
    if (!selectedId) {
      submitBtn.textContent = STR.setup.pickSelfSelectPrompt;
      submitBtn.disabled = true;
    } else if (selectedId === NEW_ID) {
      submitBtn.textContent = STR.setup.pickSelfUseNewBtn;
      submitBtn.disabled = isBusy;
    } else {
      const target = candidates.find((m) => m.id === selectedId);
      submitBtn.textContent = target ? STR.setup.pickSelfUseExistingBtn(target.name) : STR.setup.pickSelfSelectPrompt;
      submitBtn.disabled = isBusy || !target;
    }
  }

  function makeRadioRow(id, avatarNode, label, sub) {
    const btn = el('button', 'kit-row clickable owner-option');
    btn.type = 'button';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', 'false');
    btn.dataset.pickId = id;
    const radio = el('span', 'owner-radio');
    radio.setAttribute('aria-hidden', 'true');
    btn.appendChild(radio);
    if (avatarNode) btn.appendChild(avatarNode);
    const main = el('span', 'kit-row-main');
    main.appendChild(el('span', 'kit-row-label', label));
    if (sub) main.appendChild(el('span', 'kit-row-sub', sub));
    btn.appendChild(main);
    btn.onclick = () => {
      if (isBusy) return;
      selectedId = id;
      errEl.hidden = true;
      syncUi();
    };
    optionBtns.push({ el: btn, id });
    listCard.appendChild(btn);
  }

  candidates.forEach((m) => {
    const av = el('span', 'avatar', memberShort(m.name));
    av.style.setProperty('--mc', m.color);
    makeRadioRow(m.id, av, m.name, m.hasDevice ? STR.set.changeOwnerHasDeviceTag : STR.set.memberNoDevice);
  });

  const newAvatar = el('span', 'avatar pick-self-new-avatar', '＋');
  makeRadioRow(NEW_ID, newAvatar, STR.setup.pickSelfNewLabel, STR.setup.pickSelfNewSub);
  wrap.appendChild(listCard);

  // 新しい人として入る時の表示名・色入力欄
  const nameField = el('label', 'form-field');
  nameField.appendChild(el('span', 'form-label', STR.setup.profileName));
  const inName = el('input', 'kit-input');
  inName.type = 'text';
  inName.value = newName;
  inName.maxLength = 100;
  inName.placeholder = STR.setup.profileNamePlaceholder;
  inName.addEventListener('input', () => {
    newName = inName.value;
    errEl.hidden = true;
  });
  nameField.appendChild(inName);
  newForm.appendChild(nameField);

  const colorField = el('div', 'form-field');
  colorField.appendChild(el('span', 'form-label', STR.setup.profileColor));
  const cgrid = el('div', 'color-grid');
  const swatchBtns = [];
  STR.palette.forEach((c) => {
    const b = el('button', 'color-swatch-btn' + (newColor === c.hex ? ' on' : ''), newColor === c.hex ? STR.setup.profilePicked : '');
    b.type = 'button';
    b.setAttribute('aria-label', c.name);
    b.style.background = c.hex;
    b.onclick = () => {
      newColor = c.hex;
      swatchBtns.forEach(({ el: sb, hex }) => {
        const on = hex === newColor;
        sb.classList.toggle('on', on);
        sb.textContent = on ? STR.setup.profilePicked : '';
      });
    };
    swatchBtns.push({ el: b, hex: c.hex });
    cgrid.appendChild(b);
  });
  colorField.appendChild(cgrid);
  newForm.appendChild(colorField);
  wrap.appendChild(newForm);

  wrap.appendChild(errEl);

  submitBtn.onclick = async () => {
    if (isBusy || !selectedId) return;
    if (selectedId === NEW_ID) {
      const trimmed = newName.trim();
      if (!trimmed) {
        errEl.textContent = STR.setup.profileErrName;
        errEl.hidden = false;
        inName.focus();
        return;
      }
      isBusy = true;
      errEl.hidden = true;
      syncUi();
      try {
        await onSelectNew({ name: trimmed, color: newColor });
      } catch (err) {
        errEl.textContent = (err && err.message) || STR.setup.pickSelfErr;
        errEl.hidden = false;
        isBusy = false;
        syncUi();
      }
      return;
    }
    const target = candidates.find((m) => m.id === selectedId);
    if (!target) return;
    isBusy = true;
    errEl.hidden = true;
    syncUi();
    try {
      await onSelectExisting(target);
    } catch (err) {
      errEl.textContent = (err && err.message) || STR.setup.pickSelfErr;
      errEl.hidden = false;
      isBusy = false;
      syncUi();
    }
  };
  wrap.appendChild(submitBtn);

  syncUi();
  return wrap;
}

export function defaultDeviceNameFor(memberName, kind) {
  const suffix = kind === 'pc' ? STR.set.deviceKindPcLabel : STR.set.deviceKindPhoneLabel;
  const base = String(memberName || '').trim();
  if (!base) return suffix;
  const tail = `の${suffix}`;
  const full = `${base}${tail}`;
  if (Array.from(full).length <= 40) return full;
  const keep = Math.max(0, 40 - Array.from(tail).length);
  return Array.from(base).slice(0, keep).join('') + tail;
}

export function isAutoTempDeviceName(device, tempMemberName = '') {
  if (!device) return false;
  const cur = String(device.name || '').trim();
  if (!cur) return true;
  const suffix = device.kind === 'pc' ? STR.set.deviceKindPcLabel : STR.set.deviceKindPhoneLabel;
  const tempCandidates = new Set([
    suffix,
    `${STR.setup.profileTempName}の${suffix}`,
    `自分の${suffix}`,
    '新しい端末',
  ]);
  const tm = String(tempMemberName || '').trim();
  if (tm) tempCandidates.add(`${tm}の${suffix}`);
  return tempCandidates.has(cur);
}

export async function syncTempDeviceNameAfterPick(store, memberName, tempMemberName = '') {
  if (!store || typeof store.renameDevice !== 'function' || typeof store.devices !== 'function') return false;
  const devs = await store.devices().catch(() => []);
  const thisDev = Array.isArray(devs) ? devs.find((d) => d.isThis) : null;
  if (!thisDev || !isAutoTempDeviceName(thisDev, tempMemberName)) return false;
  const nextName = defaultDeviceNameFor(memberName, thisDev.kind);
  if (!nextName || nextName === thisDev.name) return false;
  try {
    await store.renameDevice(nextName);
    return true;
  } catch (_) {
    return false;
  }
}
