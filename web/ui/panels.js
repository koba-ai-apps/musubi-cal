// 右パネル（PC・横画面） / 全面スライド（スマホ縦画面）
// 1枚だけ表示（開いたまま別のパネルを開くと重ねずに入れ替え・Esc で1段戻る／閉じる）
import { STR } from './strings.js';
import { iconEl } from './icons.js';
import {
  addDays,
  buildJoinStatusCard,
  buildPickSelfContent,
  clampTextScale,
  dedupeAndSortReminders,
  el,
  eventColor,
  formatDateFullJp,
  formatDateJp,
  formatRelativeTime,
  formatTime,
  isJoiningInProgress,
  iso,
  makeSwitchRow,
  memberShort,
  note,
  parseIso,
  reminderKey,
  reminderLabel,
  renderInviteContent,
  INVITE_BY_TEXT,
  buildCameraDeniedCard,
  isCameraDenied,
  repeatSummary,
  resolveTextScale,
  syncStatusPresentation,
  syncTempDeviceNameAfterPick,
  TEXT_SCALE_MAX,
  TEXT_SCALE_MIN,
  TEXT_SCALE_STEP,
  textScaleLabel,
  textScaleSummary,
  THEME_ORDER,
  THEME_PREVIEW,
  todayDate,
  twoPress,
  VIEW_ORDER,
} from './kit.js';
import { appendDayEventCards } from './views.js';

const AUTO_UPDATE_KEY = 'tsunagu.autoCheckUpdate';
/** 不具合・ご要望を送る先（公開リポジトリの新しい issue の画面） */
const FEEDBACK_ISSUE_URL = 'https://github.com/koba-ai-apps/musubi-cal/issues/new';

function buildSmartScreenSvg() {
  const wrap = el('div', 'helper-ss-wrap');
  wrap.innerHTML = `
    <svg class="helper-ss-svg" viewBox="0 0 360 184" width="100%" role="img" aria-label="${STR.helper.smartscreenNote}">
      <rect x="0" y="0" width="360" height="184" rx="10" fill="#0067c0"/>
      <text x="20" y="34" fill="#ffffff" font-size="15.5" font-weight="700" font-family="BIZ UDPGothic, Yu Gothic UI, sans-serif">${STR.helper.smartscreenTitle}</text>
      <rect x="20" y="50" width="268" height="8" rx="4" fill="rgba(255,255,255,0.42)"/>
      <rect x="20" y="66" width="212" height="8" rx="4" fill="rgba(255,255,255,0.32)"/>
      <g>
        <rect x="18" y="84" width="84" height="30" rx="6" fill="rgba(255,255,255,0.16)" stroke="#ffffff" stroke-width="2" stroke-dasharray="4 2"/>
        <text x="32" y="104" fill="#ffffff" font-size="13.5" font-weight="700" text-decoration="underline" font-family="BIZ UDPGothic, Yu Gothic UI, sans-serif">${STR.helper.smartscreenMore}</text>
        <circle cx="102" cy="84" r="11" fill="#b4472f" stroke="#ffffff" stroke-width="2"/>
        <text x="102" y="88.5" fill="#ffffff" font-size="12" font-weight="700" text-anchor="middle" font-family="BIZ UDPGothic, Yu Gothic UI, sans-serif">1</text>
      </g>
      <g>
        <rect x="164" y="132" width="88" height="34" rx="5" fill="#ffffff" stroke="#ffffff" stroke-width="2"/>
        <text x="208" y="154" fill="#005299" font-size="14" font-weight="700" text-anchor="middle" font-family="BIZ UDPGothic, Yu Gothic UI, sans-serif">${STR.helper.smartscreenRun}</text>
        <circle cx="164" cy="132" r="11" fill="#b4472f" stroke="#ffffff" stroke-width="2"/>
        <text x="164" y="136.5" fill="#ffffff" font-size="12" font-weight="700" text-anchor="middle" font-family="BIZ UDPGothic, Yu Gothic UI, sans-serif">2</text>
      </g>
      <rect x="262" y="132" width="80" height="34" rx="5" fill="rgba(255,255,255,0.14)" stroke="rgba(255,255,255,0.55)" stroke-width="1.5"/>
      <text x="302" y="154" fill="rgba(255,255,255,0.88)" font-size="12.5" text-anchor="middle" font-family="BIZ UDPGothic, Yu Gothic UI, sans-serif">実行しない</text>
    </svg>
  `;
  return wrap;
}

export function buildHelperGuideCard({ status, checking, justConnected, downloadStarted, showLater, onDownload, onRecheck, onLater, onCloseConnected }) {
  if (justConnected) {
    const card = el('div', 'helper-card helper-card-connected');
    const head = el('div', 'helper-connected-head');
    head.appendChild(iconEl('check', 24));
    const txt = el('div', 'helper-connected-text');
    txt.appendChild(el('div', 'helper-card-title', STR.helper.connectedTitle));
    txt.appendChild(el('div', 'helper-card-sub', STR.helper.connectedSub));
    head.appendChild(txt);
    card.appendChild(head);
    if (onCloseConnected) {
      const closeRow = el('div', 'helper-card-actions');
      const okBtn = el('button', 'kit-btn', STR.close);
      okBtn.type = 'button';
      okBtn.onclick = onCloseConnected;
      closeRow.appendChild(okBtn);
      card.appendChild(closeRow);
    }
    return card;
  }

  if (!status || !status.needed) return null;

  const card = el('div', 'helper-card');
  const head = el('div', 'helper-card-head');
  head.appendChild(iconEl('pc', 22));
  head.appendChild(el('div', 'helper-card-title', STR.helper.title));
  card.appendChild(head);

  if (!status.windows || !status.downloadUrl) {
    card.appendChild(el('p', 'helper-card-body', STR.helper.nonWindowsMsg));
    card.appendChild(el('p', 'helper-footnote', STR.helper.nonWindowsSub));
    if (showLater && onLater) {
      const acts = el('div', 'helper-card-actions');
      const laterBtn = el('button', 'kit-btn', STR.helper.laterBtn);
      laterBtn.type = 'button';
      laterBtn.onclick = onLater;
      acts.appendChild(laterBtn);
      card.appendChild(acts);
    }
    return card;
  }

  card.appendChild(el('p', 'helper-card-body', STR.helper.body));
  card.appendChild(el('p', 'helper-card-sub', STR.helper.receiveNote));

  const acts = el('div', 'helper-card-actions');
  const dlLink = document.createElement('a');
  dlLink.className = 'kit-btn primary helper-dl-btn';
  dlLink.href = status.downloadUrl;
  dlLink.setAttribute('download', '');
  dlLink.setAttribute('rel', 'noopener');
  dlLink.appendChild(iconEl('download', 18));
  dlLink.appendChild(document.createTextNode(STR.helper.downloadBtn));
  if (onDownload) dlLink.addEventListener('click', onDownload);
  acts.appendChild(dlLink);

  if (showLater && onLater) {
    const laterBtn = el('button', 'kit-btn', STR.helper.laterBtn);
    laterBtn.type = 'button';
    laterBtn.onclick = onLater;
    acts.appendChild(laterBtn);
  }
  card.appendChild(acts);

  if (downloadStarted || checking) {
    const waitBox = el('div', 'helper-wait-box');
    waitBox.appendChild(el('p', 'helper-wait-text', checking ? STR.helper.checking : STR.helper.waitingReturn));
    const recheckBtn = el('button', 'kit-btn', checking ? STR.helper.checking : STR.helper.recheckBtn);
    recheckBtn.type = 'button';
    recheckBtn.disabled = !!checking;
    if (onRecheck) recheckBtn.onclick = onRecheck;
    waitBox.appendChild(recheckBtn);
    card.appendChild(waitBox);
  }

  card.appendChild(el('div', 'helper-steps-heading', STR.helper.stepsHeading));
  const list = el('ol', 'helper-steps');
  STR.helper.steps.forEach((st, idx) => {
    const li = el('li', 'helper-step');
    const row = el('div', 'helper-step-row');
    row.appendChild(el('span', 'helper-step-num', st.n));
    const tx = el('div', 'helper-step-text');
    tx.appendChild(el('div', 'helper-step-title', st.title));
    tx.appendChild(el('div', 'helper-step-desc', st.desc));
    row.appendChild(tx);
    li.appendChild(row);
    if (idx === 1) li.appendChild(buildSmartScreenSvg());
    list.appendChild(li);
  });
  card.appendChild(list);

  card.appendChild(el('p', 'helper-footnote', STR.helper.footnote));
  return card;
}

export function createPanelController({ panelEl, onClose, onStackChange, onDraftTaken, getState, store, refresh, jumpToDate, layerBridge, onStartViewChange, onPreviewTextScale, helperApi }) {
  const headEl = panelEl.querySelector('.panel-head');
  const closeBtn = panelEl.querySelector('.panel-close');
  const titleEl = panelEl.querySelector('.panel-title');
  const actionsEl = panelEl.querySelector('.panel-head-actions');
  const bodyEl = panelEl.querySelector('.panel-body');

  let stack = [];
  let activeStream = null;
  let activeCleanups = [];
  let helperSyncHandler = null;
  let discardCard = null; // 「保存していない内容があります」の確認

  function syncHelperPanel() {
    if (typeof helperSyncHandler === 'function') helperSyncHandler();
  }

  function isHelperGuideOpen() {
    if (!isOpen() || !stack.length) return false;
    const top = stack[stack.length - 1];
    return top.kind === 'helper-guide' || (top.kind === 'settings-sub' && !!top.isFamilySubpage);
  }

  function runCleanups() {
    activeCleanups.splice(0).forEach((fn) => {
      try { if (typeof fn === 'function') fn(); } catch (_) {}
    });
  }

  function addCleanup(fn) {
    if (typeof fn === 'function') activeCleanups.push(fn);
  }

  function stopCamera() {
    if (activeStream) {
      activeStream.getTracks().forEach((tr) => tr.stop());
      activeStream = null;
    }
  }

  function isOpen() {
    return panelEl.classList.contains('open');
  }

  // 書きかけの予定の控え（1件・この端末の中だけ）。触らずに「戻る」を続けて押した時や、OS がアプリを終わらせた時に、次に開いた所から書ける。
  // 保存した・破棄した・元の中身へ戻した時に消す
  const DRAFT_KEY = 'tsunagu.draft';
  const DRAFT_KEEP_MS = 7 * 86400000;
  let draftTimer = 0;
  let draftOwner = null; // 控えの元の画面。前に開いた時の控えは、別の予定を開いて閉じただけでは消さない
  function clearDraft() {
    clearTimeout(draftTimer);
    draftOwner = null;
    try { localStorage.removeItem(DRAFT_KEY); } catch (_) {}
  }
  function keepDraft() {
    clearTimeout(draftTimer);
    const top = stack[stack.length - 1];
    if (!isOpen() || !top || !top.draft) return;
    if (!hasUnsaved()) { dropOwnDraft(); return; }
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(top.draft())); } catch (_) {}
    if (draftOwner !== top && onDraftTaken) onDraftTaken();
    draftOwner = top;
  }
  /** 今の画面が書いた控えだけを消す */
  function dropOwnDraft() {
    if (draftOwner && draftOwner === stack[stack.length - 1]) clearDraft();
  }
  /** 残っている控え（無い・古い・読めない時は null） */
  function readDraft() {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY));
      if (d && d.v === 1 && d.form && typeof d.form.title === 'string' && Date.now() - d.at < DRAFT_KEEP_MS) return d;
    } catch (_) {}
    return null;
  }
  /** 続きを開く。戻り値: 開けたか（予定を読めなかった時は false＝控えも帯も残す） */
  async function resumeDraft() {
    const draft = readDraft();
    if (!draft) return true;
    let event = draft.event || undefined;
    if (event && event.id) {
      // 直していた予定は、今の中身を取り直す（ほかの人が別の日へ動かしていても見つかるように、前後を広く見る）
      const day = parseIso(String(event.start).slice(0, 10));
      const { id, occurrence } = event;
      let list;
      try {
        list = await store.events(iso(addDays(day, -400)), iso(addDays(day, 800)));
      } catch (_) {
        note(STR.draftErr);
        return false;
      }
      event = list.find((x) => x.id === id && (x.occurrence || null) === (occurrence || null));
      if (!event) note(STR.draftGone);
    }
    openEditor({ event, draft: draft.form });
    draftOwner = stack[stack.length - 1] || null;
    return true;
  }
  for (const type of ['input', 'change', 'click']) {
    panelEl.addEventListener(type, () => {
      clearTimeout(draftTimer);
      draftTimer = setTimeout(keepDraft, 300);
    });
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) keepDraft(); });

  function hideDiscard() {
    if (discardCard) discardCard.remove();
    discardCard = null;
  }

  /** 見出しの下に出す（下まで送っていても見える・入力の中身と位置はそのまま）。discard＝「破棄する」を押した時にする事 */
  function showDiscard(discard) {
    hideDiscard();
    const card = el('div', 'owner-confirm-card discard-confirm');
    card.setAttribute('role', 'alertdialog');
    card.style.margin = '10px 16px 0';
    card.style.flexShrink = '0';
    card.appendChild(el('p', 'owner-confirm-msg', STR.unsavedMsg));
    const discardBtn = el('button', 'kit-btn danger-sm', STR.discard);
    discardBtn.type = 'button';
    discardBtn.onclick = discard;
    const keepBtn = el('button', 'kit-btn ghost', STR.keepEditing);
    keepBtn.type = 'button';
    keepBtn.onclick = hideDiscard;
    card.appendChild(discardBtn);
    card.appendChild(keepBtn);
    panelEl.insertBefore(card, bodyEl);
    discardCard = card;
  }

  function renderCurrent(turnClass) {
    hideDiscard();
    runCleanups();
    stopCamera();
    helperSyncHandler = null;
    if (!stack.length) {
      panelEl.classList.remove('open', 'is-settings');
      if (onClose) onClose();
      if (onStackChange) onStackChange();
      return;
    }
    const top = stack[stack.length - 1];
    const isSettings = top.kind === 'settings' || top.kind === 'settings-sub';
    panelEl.classList.toggle('is-settings', isSettings);

    if (stack.length > 1) {
      closeBtn.textContent = `‹ ${stack[stack.length - 2].title}`;
      closeBtn.setAttribute('aria-label', `${stack[stack.length - 2].title}へ戻る`);
    } else if (isSettings) {
      closeBtn.textContent = `‹ ${STR.back}`;
      closeBtn.setAttribute('aria-label', STR.back);
    } else {
      closeBtn.textContent = '✕';
      closeBtn.setAttribute('aria-label', STR.close);
    }

    titleEl.textContent = top.title;
    actionsEl.textContent = '';
    bodyEl.textContent = '';

    if (turnClass) {
      bodyEl.classList.remove('turn', 'turn-back');
      void bodyEl.offsetWidth;
      bodyEl.classList.add(turnClass);
    }

    top.render(bodyEl, actionsEl);
    bodyEl.scrollTop = 0;
    panelEl.classList.add('open');
    if (onStackChange) onStackChange();
  }

  function hasUnsaved() {
    const top = stack[stack.length - 1];
    return isOpen() && !!top && !!top.unsaved && top.unsaved();
  }

  /** 画面を入れ替える fn の前に、書きかけなら確認する（PC の幅では、書きかけのまま別の予定・設定・上の帯のボタンを押せる）。「破棄する」を押したら fn をする */
  function leaveThen(fn) {
    const top = stack[stack.length - 1];
    if (!hasUnsaved()) {
      fn();
      return;
    }
    showDiscard(() => {
      top.unsaved = null;
      fn();
    });
  }

  function openRoot(page) {
    leaveThen(() => replaceRoot(page));
  }

  function replaceRoot(page) {
    dropOwnDraft(); // 書きかけを離れる（破棄した・元の中身へ戻した・保存した）
    const prevLen = stack.length;
    stack = [page];
    renderCurrent(null);
    if (layerBridge && typeof layerBridge.onRootOpen === 'function') {
      layerBridge.onRootOpen(prevLen);
    }
  }

  function push(page) {
    stack.push(page);
    renderCurrent('turn');
    if (layerBridge && typeof layerBridge.onPush === 'function') {
      layerBridge.onPush();
    }
  }

  function closeUiOnly() {
    dropOwnDraft();
    hideDiscard();
    runCleanups();
    stopCamera();
    if (!isOpen()) {
      stack = [];
      return 0;
    }
    const closedCount = stack.length;
    stack = [];
    panelEl.classList.remove('open', 'is-settings');
    if (onClose) onClose();
    return closedCount;
  }

  /** 「✕」「‹」・端末の戻る・Esc はどれもここに来る */
  function popOneFromHistory() {
    const top = stack[stack.length - 1];
    if (top && top.unsaved && top.unsaved()) {
      // 画面は閉じない。外れた1段は、次に触った時に積み直す（app.js の armUnsaved）。確認が出ている時の戻るは確認を消すだけ
      if (discardCard) hideDiscard();
      else showDiscard(() => back());
      return;
    }
    if (stack.length <= 1) {
      closeUiOnly();
      return;
    }
    stack.pop();
    renderCurrent('turn-back');
  }

  function back() {
    if (stack.length <= 1) {
      const closedCount = closeUiOnly();
      if (closedCount > 0 && layerBridge && typeof layerBridge.onPopDirect === 'function') {
        layerBridge.onPopDirect(closedCount);
      }
      return;
    }
    stack.pop();
    renderCurrent('turn-back');
    if (layerBridge && typeof layerBridge.onPopDirect === 'function') {
      layerBridge.onPopDirect(1);
    }
  }

  function close() {
    const closedCount = closeUiOnly();
    if (closedCount > 0 && layerBridge && typeof layerBridge.onPopDirect === 'function') {
      layerBridge.onPopDirect(closedCount);
    }
  }

  closeBtn.addEventListener('click', () => {
    if (layerBridge && typeof layerBridge.onRequestBack === 'function') {
      layerBridge.onRequestBack();
    } else {
      back();
    }
  });

  // ============================================================
  // 1. その日の予定一覧パネル（月・年の日付クリック時）
  // ============================================================
  function openDay(ds) {
    openRoot({
      kind: 'day',
      title: STR.dayEventsTitle(formatDateJp(ds)),
      render(body, acts) {
        const { events, dayMap, byId, selectedMembers, settings } = getState();
        const addBtn = el('button', 'tb-btn', `＋ ${STR.addEventShort}`);
        addBtn.type = 'button';
        addBtn.onclick = () => openEditor({ date: ds });
        acts.appendChild(addBtn);

        const info = dayMap[ds] || {};
        const metaRow = el('div', 'list-day-head');
        if (settings.showRokuyo && info.rokuyo) {
          metaRow.appendChild(el('span', 'rokuyo', info.rokuyo));
        }
        if (settings.showHolidays && info.holiday) {
          metaRow.appendChild(el('span', 'list-hol', info.holiday));
        }
        if (metaRow.childNodes.length) {
          metaRow.style.marginBottom = '10px';
          body.appendChild(metaRow);
        }

        const stackEl = el('div', 'list-day-group');
        appendDayEventCards(stackEl, {
          ds,
          events,
          dayMap,
          byId,
          selectedMembers,
          settings,
          onOpenEvent: openDetail,
        });
        body.appendChild(stackEl);
      },
    });
  }

  // ============================================================
  // 2. 予定の詳細パネル
  // ============================================================
  function openDetail(ev) {
    openRoot({
      kind: 'detail',
      title: STR.detailTitle,
      render(body, acts) {
        const { byId } = getState();
        const editBtn = el('button', 'tb-btn', STR.edit);
        editBtn.type = 'button';
        editBtn.onclick = () => openEditor({ event: ev });
        // 複製: 中身を写した新しい予定の入力を開く（日付はここで選び直す・保存するまで何も作らない・繰り返しは写さない）
        const copyBtn = el('button', 'tb-btn detail-copy-btn', STR.duplicate);
        copyBtn.type = 'button';
        copyBtn.onclick = () => openEditor({ event: { ...ev, id: undefined, occurrence: null, overridden: false, repeat: null, conflict: null } });
        acts.appendChild(copyBtn);
        acts.appendChild(editBtn);

        const col = eventColor(ev, byId);
        const band = el('div', 'detail-band');
        band.style.setProperty('--ec', col);
        body.appendChild(band);

        if (ev.overridden) {
          const badges = el('div', 'detail-badges');
          const ovTag = el('span', 'ev-override-tag');
          ovTag.appendChild(iconEl('edit', 12));
          ovTag.appendChild(document.createTextNode(STR.overriddenBadge));
          badges.appendChild(ovTag);
          body.appendChild(badges);
        }

        // 競合（同時編集で上書きされた時）
        if (ev.conflict) {
          const who = (byId[ev.conflict.by] && byId[ev.conflict.by].name) || 'メンバー';
          const when = formatRelativeTime(ev.conflict.at);
          const box = el('div', 'conflict-box');
          const msg = el('div', 'conflict-msg');
          msg.appendChild(iconEl('warn', 15));
          msg.appendChild(document.createTextNode(STR.conflictBanner(who, when)));
          box.appendChild(msg);
          if (typeof store.dismissConflict === 'function') {
            const okBtn = el('button', 'kit-btn conflict-dismiss-btn', STR.conflictDismiss);
            okBtn.type = 'button';
            okBtn.onclick = async () => {
              if (ev.overridden && ev.occurrence) {
                await store.dismissConflict(ev.id, { occurrence: ev.occurrence });
              } else {
                await store.dismissConflict(ev.id);
              }
              ev.conflict = null;
              note(STR.conflictDismissed);
              await refresh();
              openDetail(ev);
            };
            box.appendChild(okBtn);
          }
          body.appendChild(box);
        }

        const h = el('h2', 'detail-title');
        if (ev.private) h.appendChild(iconEl('lock', 18));
        h.appendChild(document.createTextNode(ev.title));
        body.appendChild(h);

        const dl = el('dl', 'detail-dl');
        function addRow(k, nodeOrText) {
          const box = el('div', 'detail-item');
          box.appendChild(el('dt', '', k));
          const dd = document.createElement('dd');
          if (typeof nodeOrText === 'string') dd.textContent = nodeOrText;
          else dd.appendChild(nodeOrText);
          box.appendChild(dd);
          dl.appendChild(box);
        }

        // 日時
        const sDate = String(ev.start).slice(0, 10);
        const eDate = String(ev.end || ev.start).slice(0, 10);
        let whenText = '';
        if (ev.allDay) {
          whenText = sDate === eDate ? `${formatDateJp(sDate)}（${STR.allDay}）` : `${formatDateJp(sDate)} 〜 ${formatDateJp(eDate)}（${STR.allDay}）`;
        } else {
          whenText = sDate === eDate
            ? `${formatDateJp(sDate)} ${formatTime(ev.start)}〜${formatTime(ev.end)}`
            : `${formatDateJp(sDate)} ${formatTime(ev.start)} 〜 ${formatDateJp(eDate)} ${formatTime(ev.end)}`;
        }
        addRow(STR.detailWhen, whenText);

        // 参加者
        const pills = el('div', 'member-pill-list');
        if (ev.members && ev.members.length) {
          ev.members.forEach((id) => {
            const m = byId[id];
            if (!m) return;
            const p = el('span', 'member-pill');
            const av = el('span', 'avatar sm', memberShort(m.name));
            av.style.setProperty('--mc', m.color);
            p.appendChild(av);
            p.appendChild(document.createTextNode(m.name));
            pills.appendChild(p);
          });
        } else {
          pills.appendChild(el('span', 'kit-row-sub', STR.detailMembersAll));
        }
        addRow(STR.detailMembers, pills);

        // 繰り返し
        if (ev.repeat && ev.repeat.freq) {
          const rBox = el('span', 'ev-meta-item');
          rBox.appendChild(iconEl('repeat', 14));
          rBox.appendChild(document.createTextNode(repeatSummary(ev.repeat, ev.start, ev.date)));
          addRow(STR.detailRepeat, rBox);
        }

        // 通知
        const remBox = el('span', 'ev-meta-item');
        remBox.appendChild(iconEl('bell', 14));
        remBox.appendChild(document.createTextNode(ev.reminders && ev.reminders.length ? ev.reminders.map(reminderLabel).join('・') : STR.reminderNone));
        addRow(STR.detailNotify, remBox);

        // 公開範囲
        addRow(STR.detailVisibility, ev.private ? STR.privateDesc : STR.publicDesc);

        // コメント・写真（モック/任意サーバー連携時）
        if (ev.commentCount > 0 || ev.hasPhoto) {
          const ex = el('div', 'ev-meta');
          if (ev.commentCount > 0) {
            const cm = el('span', 'ev-meta-item');
            cm.appendChild(iconEl('comment', 14));
            cm.appendChild(document.createTextNode(STR.commentCount(ev.commentCount)));
            ex.appendChild(cm);
          }
          if (ev.hasPhoto) {
            const ph = el('span', 'ev-meta-item');
            ph.appendChild(iconEl('photo', 14));
            ph.appendChild(document.createTextNode(STR.hasPhoto));
            ex.appendChild(ph);
          }
          addRow(STR.detailExtras, ex);
        }

        // メモ
        if (ev.memo) {
          const memoEl = el('div', '', ev.memo);
          memoEl.style.whiteSpace = 'pre-wrap';
          addRow(STR.detailMemo, memoEl);
        }

        // 最終更新
        if (ev.updatedBy || ev.updatedAt) {
          const who = (byId[ev.updatedBy] && byId[ev.updatedBy].name) || '';
          const rel = formatRelativeTime(ev.updatedAt);
          addRow(STR.detailUpdated, [who, rel].filter(Boolean).join(' ・ '));
        }

        body.appendChild(dl);

        // 任意サーバー利用時のコメント・写真（Settings.serverUrl が空でない時のみ）
        const { settings: curSettings } = getState();
        if (curSettings && curSettings.serverUrl && typeof store.comments === 'function') {
          const sec = el('div', 'detail-comments');
          sec.appendChild(el('div', 'kit-sec', STR.detailComments));
          const listBox = el('div', 'kit-card');
          sec.appendChild(listBox);

          const loadComments = async () => {
            const items = (await store.comments(ev.id)) || [];
            listBox.textContent = '';
            items.forEach((cm) => {
              const row = el('div', 'kit-row');
              const m = el('div', 'kit-row-main');
              const author = (byId[cm.memberId] && byId[cm.memberId].name) || '';
              m.appendChild(el('span', 'kit-row-sub', [author, formatRelativeTime(cm.createdAt)].filter(Boolean).join(' ・ ')));
              m.appendChild(el('span', 'kit-row-label', cm.body));
              row.appendChild(m);
              listBox.appendChild(row);
            });
            if (typeof store.addComment === 'function') {
              const formRow = el('div', 'kit-row');
              const inp = el('input', 'kit-input');
              inp.type = 'text';
              inp.placeholder = STR.commentPlaceholder;
              const sendBtn = el('button', 'kit-btn', STR.commentSend);
              sendBtn.type = 'button';
              sendBtn.onclick = async () => {
                if (!inp.value.trim()) return;
                await store.addComment(ev.id, inp.value.trim());
                inp.value = '';
                await loadComments();
              };
              formRow.appendChild(inp);
              formRow.appendChild(sendBtn);
              listBox.appendChild(formRow);
            }
          };
          loadComments();
          body.appendChild(sec);
        }

        // 削除（控えめに・繰り返しは「この日だけ／すべての日」の2択、単発は2回押し確認）
        const dActs = el('div', 'detail-actions');
        if (ev.repeat && ev.repeat.freq) {
          const delTrigger = el('button', 'kit-btn danger-sm', STR.delete);
          delTrigger.type = 'button';
          const delBox = el('div', 'detail-delete-box');
          delBox.hidden = true;
          delBox.appendChild(el('p', 'detail-delete-question', STR.deleteScopeQuestion));

          const choices = el('div', 'detail-delete-choices');
          const delOne = el('button', 'kit-btn', STR.deleteThisDayBtn);
          delOne.type = 'button';
          const delAll = el('button', 'kit-btn danger-sm kit-armed', STR.deleteAllDaysBtn);
          delAll.type = 'button';
          choices.appendChild(delOne);
          choices.appendChild(delAll);
          delBox.appendChild(choices);

          const cancelDel = el('button', 'kit-btn ghost', STR.cancel);
          cancelDel.type = 'button';
          delBox.appendChild(cancelDel);

          let openedAt = 0;
          delTrigger.onclick = () => {
            openedAt = Date.now();
            delTrigger.hidden = true;
            delBox.hidden = false;
            try { delBox.scrollIntoView({ block: 'nearest' }); } catch (_) {}
          };
          cancelDel.onclick = () => {
            delBox.hidden = true;
            delTrigger.hidden = false;
          };

          async function execDelete(scope) {
            if (Date.now() - openedAt < 400) return;
            delOne.disabled = true;
            delAll.disabled = true;
            cancelDel.disabled = true;
            try {
              if (scope === 'this') {
                const delOpt = ev.occurrence ? { occurrence: ev.occurrence } : { date: ev.date };
                await store.deleteEvent(ev.id, delOpt);
              } else {
                await store.deleteEvent(ev.id);
              }
              note(STR.toastDeleted);
              close();
              await refresh();
            } catch (err) {
              delOne.disabled = false;
              delAll.disabled = false;
              cancelDel.disabled = false;
              note((err && err.message) || STR.errDeleteFailed);
            }
          }
          delOne.onclick = () => execDelete('this');
          delAll.onclick = () => execDelete('all');

          dActs.appendChild(delTrigger);
          dActs.appendChild(delBox);
        } else {
          const delBtn = el('button', 'kit-btn danger-sm', STR.delete);
          delBtn.type = 'button';
          twoPress(delBtn, STR.deleteArmed, async () => {
            try {
              await store.deleteEvent(ev.id);
              note(STR.toastDeleted);
              close();
              await refresh();
            } catch (err) {
              note((err && err.message) || STR.errDeleteFailed);
            }
          });
          dActs.appendChild(delBtn);
        }
        body.appendChild(dActs);
      },
    });
  }

  // ============================================================
  // 3. 予定の作成・編集パネル
  // ============================================================
  /** 'HH:MM' の1時間後。{ time, next: 日をまたぐか }。読めない（欄を空にした）時は null */
  function hourAfter(time) {
    const m = /^(\d{2}):(\d{2})/.exec(String(time || ''));
    if (!m) return null;
    const min = Number(m[1]) * 60 + Number(m[2]) + 60;
    const t = min % 1440;
    return { time: `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`, next: min >= 1440 };
  }

  const dayAfter = (ds, n) => iso(addDays(parseIso(ds), n));
  /** 候補を絞る時の字（大文字小文字・全角半角の違いは見ない） */
  const foldText = (s) => String(s || '').normalize('NFKC').toLowerCase().trim();
  const SUGGEST_MAX = 8;

  function openEditor({ event, date, memberId, startTime, draft } = {}) {
    const isEdit = !!(event && event.id);
    const { members } = getState();
    const defDate = date || (event ? String(event.start).slice(0, 10) : iso(todayDate()));
    const me = members.find((m) => m.isMe) || members[0];
    const origStartDate = event ? String(event.start).slice(0, 10) : defDate;
    const origRepeat = event && event.repeat && event.repeat.freq
      ? JSON.parse(JSON.stringify(event.repeat))
      : null;
    const canScope = isEdit && !!(origRepeat && event.occurrence);
    const initAllDay = event ? !!event.allDay : false;
    // 曜日の指定が無い毎週の曜日は、並びの回の日から取る（この日だけ別の日へ直した回の日ではない）
    const initDow = parseIso(event && event.overridden && event.occurrence ? event.occurrence : origStartDate).getDay();
    const initWeekdays = origRepeat && origRepeat.freq === 'weekly' && Array.isArray(origRepeat.weekdays) && origRepeat.weekdays.length > 0
      ? [...new Set(origRepeat.weekdays.map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort((a, b) => a - b)
      : [initDow];
    const initMonthlyMode = origRepeat && origRepeat.freq === 'monthly' && origRepeat.nth != null
      ? (Number(origRepeat.nth) === -1 ? 'last' : 'nth')
      : 'date';
    const initReminders = event && Array.isArray(event.reminders)
      ? dedupeAndSortReminders(event.reminders).slice(0, STR.reminderMax)
      : (initAllDay ? [{ days: 1, time: '20:00' }] : [30]);

    // 新しい予定は今の時刻から（週表示の時間の枠を押した時はその時刻）。終わりは1時間後
    const now = new Date();
    const isTimed = !!(event && !event.allDay);
    const initStartTime = isTimed
      ? (formatTime(event.start) || '09:00')
      : (startTime || `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`);
    const initHourAfter = hourAfter(initStartTime);
    const initEndDate = event ? String(event.end || event.start).slice(0, 10) : (initHourAfter.next ? dayAfter(defDate, 1) : defDate);
    const initEndTime = isTimed ? (formatTime(event.end) || '10:00') : initHourAfter.time;
    // 終了日を「1時間後が日をまたぐ」分だけ翌日にしているか（何日も続く予定と区別する。何日も続く予定の終了は自動で動かさない）
    let endRolled = !(event && event.allDay) && initHourAfter.next && initEndTime === initHourAfter.time
      && initEndDate === dayAfter(origStartDate, 1);

    const form = {
      id: isEdit ? event.id : undefined,
      editScope: canScope ? 'this' : 'all',
      title: event ? event.title : '',
      allDay: initAllDay,
      startDate: origStartDate,
      startTime: initStartTime,
      endDate: initEndDate,
      endTime: initEndTime,
      members: event ? (event.members || []).slice() : (memberId ? [memberId] : (me ? [me.id] : [])),
      color: event ? (event.color || null) : null,
      repeatFreq: origRepeat ? origRepeat.freq : '',
      repeatInterval: origRepeat ? Math.max(1, Math.min(99, Number(origRepeat.interval) || 1)) : 1,
      repeatWeekdays: initWeekdays,
      repeatMonthlyMode: initMonthlyMode,
      repeatUntil: origRepeat && origRepeat.until ? origRepeat.until : '',
      reminders: initReminders,
      remindersTouched: !!event,
      private: event ? !!event.private : false,
      memo: event ? (event.memo || '') : '',
    };
    let prevStartDow = initDow;
    // 保存していない内容があるかは、開いた時の中身と比べる（「この日だけ／すべて」の選び・使わない繰り返しの欄は中身に数えない）
    const content = () => JSON.stringify([
      form.title, form.memo, form.allDay, form.startDate, form.endDate,
      form.allDay ? '' : [form.startTime, form.endTime],
      [...form.members].sort(), form.color, form.private,
      form.reminders.map(reminderKey).sort(),
      form.repeatFreq && [
        form.repeatFreq, form.repeatInterval, form.repeatUntil,
        form.repeatFreq === 'weekly' ? [...form.repeatWeekdays].sort() : '',
        form.repeatFreq === 'monthly' ? form.repeatMonthlyMode : '',
      ],
    ]);
    const openedContent = content();
    if (draft) {
      for (const k of Object.keys(form)) if (k !== 'id' && draft[k] !== undefined) form[k] = draft[k];
      form.members = form.members.filter((id) => members.some((m) => m.id === id));
      if (!canScope) form.editScope = 'all';
      endRolled = false;
      if (form.startDate) prevStartDow = parseIso(form.startDate).getDay();
    }
    let stored = false; // 保存できた後は確認を出さない（詳細へ移るまでの間の戻るも）
    let spanFrom = form.startDate || origStartDate; // 終了日までの日数を数える元の開始日（打ちかけ・空の間は前の値のまま）
    let saving = false; // 保存の処理中（二度押しで同じ予定が2件できないように）

    // 入力の候補（新しい予定だけ）。集めるのは開いた時の1回で、打つたびの絞り込みは手元だけ
    const suggestLoad = !isEdit && typeof store.suggestEvents === 'function'
      ? Promise.resolve(store.suggestEvents()).then((list) => (list || []).map((c) => ({ ...c, key: foldText(c.title) }))).catch(() => [])
      : null;
    let suggestions = null;
    let suggestOpen = false; // 候補は、題に字を打った時だけ出す（開いた時・候補を選んだ後は出さない）
    let privateFromSuggest = false; // 今の「自分だけ」は候補が入れた物

    function applySuggestion(c) {
      suggestOpen = false;
      form.title = c.title;
      form.allDay = c.allDay;
      if (!c.allDay && c.startTime) {
        form.startTime = c.startTime;
        form.endTime = c.endTime || hourAfter(c.startTime).time;
      }
      const after = hourAfter(form.startTime);
      endRolled = !c.allDay && c.spanDays === 1 && !!after && after.next && form.endTime === after.time;
      if (form.startDate) form.endDate = dayAfter(form.startDate, c.spanDays);
      form.members = (c.members || []).filter((id) => members.some((m) => m.id === id));
      form.color = c.color || null;
      form.reminders = dedupeAndSortReminders(c.reminders || []);
      form.remindersTouched = true;
      form.memo = c.memo || '';
      // 「自分だけ」は入れる向きだけ写す。前の候補が入れた分は元へ戻し、手で入れた分は残す
      if (privateFromSuggest) form.private = false;
      privateFromSuggest = !!c.private && !form.private;
      if (c.private) form.private = true;
      renderCurrent(null);
    }

    function monthlyCandidates() {
      const d = parseIso(form.startDate || origStartDate);
      const computedNth = Math.min(5, Math.ceil(d.getDate() / 7));
      const computedDow = d.getDay();
      const keepOrig = form.startDate === origStartDate && origRepeat && origRepeat.freq === 'monthly' && origRepeat.nth != null && origRepeat.weekday != null;
      const nthVal = keepOrig && Number(origRepeat.nth) > 0 ? Number(origRepeat.nth) : computedNth;
      const dowIdx = keepOrig ? Number(origRepeat.weekday) : computedDow;
      return { dayNum: d.getDate(), nthVal, dowIdx, dowName: STR.dow[dowIdx] || '' };
    }

    function buildRepeatPayload() {
      if (!form.repeatFreq) return null;
      const iv = Math.max(1, Math.min(99, Math.floor(Number(form.repeatInterval)) || 1));
      const rep = {
        freq: form.repeatFreq,
        interval: iv,
        until: form.repeatUntil || null,
      };
      if (form.repeatFreq === 'weekly') {
        const days = form.repeatWeekdays.length
          ? [...new Set(form.repeatWeekdays)].sort((a, b) => a - b)
          : [parseIso(form.startDate).getDay()];
        rep.weekdays = days;
      } else if (form.repeatFreq === 'monthly' && form.repeatMonthlyMode !== 'date') {
        const mc = monthlyCandidates();
        rep.nth = form.repeatMonthlyMode === 'last' ? -1 : mc.nthVal;
        rep.weekday = mc.dowIdx;
      }
      return rep;
    }

    openRoot({
      kind: 'editor',
      title: isEdit ? STR.editEventTitle : STR.newEventTitle,
      unsaved: () => !stored && content() !== openedContent,
      draft: () => ({ v: 1, at: Date.now(), event: event || null, form }),
      render(body, acts) {
        const saveBtn = el('button', 'tb-btn', STR.save);
        saveBtn.type = 'button';
        saveBtn.style.background = 'var(--accent)';
        saveBtn.style.color = 'var(--on-accent)';
        saveBtn.style.borderColor = 'transparent';
        acts.appendChild(saveBtn);

        const errEl = el('div', 'form-err');
        errEl.hidden = true;

        function showErr(msg) {
          errEl.textContent = msg;
          errEl.hidden = false;
          try { errEl.scrollIntoView({ block: 'nearest' }); } catch (_) {}
        }

        async function doSave() {
          if (saving) return;
          if (!form.title.trim()) {
            showErr(STR.errTitleRequired);
            return;
          }
          if (!form.startDate || !form.endDate) {
            showErr(STR.errDateRequired);
            return;
          }
          if (!form.allDay && (!form.startTime || !form.endTime)) {
            showErr(STR.errTimeRequired);
            return;
          }
          const isThisOnly = canScope && form.editScope === 'this';
          let startDateVal = form.startDate;
          let endDateVal = form.endDate;
          let rep = null;

          if (!isThisOnly) {
            rep = buildRepeatPayload();
            // 開始日が繰り返しの回でない時は、最初の回の日へそろえる（毎週は選んだ曜日・毎月の「最後の◯曜日」はその日）。
            // この日だけ直した回を開いて日付を変えていない時は、そろえない（全部の回がずれ、前の回が消える）
            const keepDate = !!(event && event.overridden) && startDateVal === origStartDate;
            let shift = 0;
            if (rep && !keepDate && rep.freq === 'weekly' && Array.isArray(rep.weekdays) && rep.weekdays.length > 0) {
              const sDow = parseIso(startDateVal).getDay();
              for (let offset = 0; offset <= 6; offset++) {
                if (rep.weekdays.includes((sDow + offset) % 7)) {
                  shift = offset;
                  break;
                }
              }
            } else if (rep && !keepDate && rep.freq === 'monthly' && rep.nth === -1) {
              const s = parseIso(startDateVal);
              const lastOf = (month) => {
                const end = new Date(s.getFullYear(), month + 1, 0);
                return addDays(end, -((end.getDay() - rep.weekday + 7) % 7));
              };
              let first = lastOf(s.getMonth());
              if (first < s) first = lastOf(s.getMonth() + 1);
              shift = Math.round((first - s) / 86400000);
            }
            if (shift > 0) {
              const spanDays = Math.max(0, Math.round((parseIso(endDateVal) - parseIso(startDateVal)) / 86400000));
              startDateVal = dayAfter(startDateVal, shift);
              endDateVal = dayAfter(startDateVal, spanDays);
            }
            // 開始日より前で終わる繰り返しは、1件も出ない予定になる
            if (rep && rep.until && rep.until < startDateVal && rep.until !== (origRepeat && origRepeat.until)) {
              showErr(STR.errRepeatUntil);
              return;
            }
          }

          const startVal = form.allDay ? startDateVal : `${startDateVal}T${form.startTime}`;
          const endVal = form.allDay ? endDateVal : `${endDateVal}T${form.endTime}`;
          if (endVal < startVal) {
            showErr(STR.errDateRange);
            return;
          }
          errEl.hidden = true;

          const basePayload = {
            title: form.title.trim(),
            allDay: form.allDay,
            start: startVal,
            end: endVal,
            members: form.members.slice(),
            color: form.color,
            memo: form.memo,
            reminders: dedupeAndSortReminders(form.reminders),
          };
          if (form.id) basePayload.id = form.id;

          saving = true;
          saveBtn.disabled = true;
          try {
            let saved;
            if (isThisOnly) {
              saved = await store.saveEvent(basePayload, { occurrence: event.occurrence });
            } else {
              // 開いた回の日を渡す（繰り返しの開始日を、開いた回を動かした分だけ動かす・日付を変えなければ動かさない）
              saved = await store.saveEvent(Object.assign(basePayload, {
                repeat: rep,
                private: form.private,
              }), event && event.occurrence ? { scope: 'all', occurrence: event.occurrence } : undefined);
            }
            stored = true;
            dropOwnDraft();
            note(STR.toastSaved);
            await refresh();
            const curEvents = (getState().events || []);
            const matched = saved && curEvents.find((x) => (
              x.id === saved.id
              && (saved.occurrence ? x.occurrence === saved.occurrence : true)
              && x.date === String(saved.start).slice(0, 10)
            ));
            openDetail(matched || saved);
          } catch (err) {
            saving = false;
            saveBtn.disabled = false;
            const msg = (err && err.message) || STR.errSaveFailed;
            showErr(msg);
            note(msg);
          }
        }
        saveBtn.onclick = doSave;

        const stackEl = el('div', 'form-stack');
        stackEl.appendChild(errEl);

        // 繰り返し予定編集時の範囲選択（この日だけ／すべての日）
        let scopeHintEl = null;
        let scopeBtns = {};
        if (canScope) {
          const scopeCard = el('div', 'scope-card');
          scopeCard.appendChild(el('span', 'form-label', STR.editScopeLabel));
          const seg = el('div', 'kit-seg scope-seg');
          seg.setAttribute('role', 'radiogroup');
          seg.setAttribute('aria-label', STR.editScopeLabel);

          [
            ['this', STR.scopeThisDay],
            ['all', STR.scopeAllDays],
          ].forEach(([val, lbl]) => {
            const b = el('button', form.editScope === val ? 'on' : '', lbl);
            b.type = 'button';
            b.setAttribute('role', 'radio');
            b.setAttribute('aria-checked', form.editScope === val ? 'true' : 'false');
            b.onclick = () => {
              form.editScope = val;
              syncScopeState();
            };
            scopeBtns[val] = b;
            seg.appendChild(b);
          });
          scopeCard.appendChild(seg);
          scopeHintEl = el('p', 'scope-hint', '');
          scopeCard.appendChild(scopeHintEl);
          stackEl.appendChild(scopeCard);
        }

        // タイトル
        const fTitle = el('label', 'form-field');
        fTitle.appendChild(el('span', 'form-label', STR.fieldTitle));
        const inTitle = el('input', 'kit-input');
        inTitle.type = 'text';
        inTitle.value = form.title;
        inTitle.placeholder = STR.fieldTitlePlaceholder;
        fTitle.appendChild(inTitle);
        stackEl.appendChild(fTitle);

        // 入力の候補（題の欄のすぐ下・新しい予定だけ）
        const sugBox = el('div', 'suggest-box');
        sugBox.hidden = true;
        function drawSuggest() {
          if (!suggestions) return;
          sugBox.textContent = '';
          const q = foldText(form.title);
          // 打った字で始まる物・よく使う物・新しい物の順
          const list = !suggestOpen || !q ? [] : suggestions.filter((c) => c.key.includes(q))
            .sort((a, b) => b.key.startsWith(q) - a.key.startsWith(q) || b.count - a.count).slice(0, SUGGEST_MAX);
          if (list.length) {
            const chipsEl = el('div', 'chip-group');
            chipsEl.setAttribute('role', 'group');
            chipsEl.setAttribute('aria-label', STR.suggestLabel);
            list.forEach((c) => {
              const b = el('button', 'chip-btn suggest-chip');
              b.type = 'button';
              b.appendChild(el('span', '', c.title));
              b.appendChild(el('span', 'suggest-time', c.allDay ? STR.allDay : `${c.startTime}〜${c.endTime}`));
              b.onclick = () => applySuggestion(c);
              chipsEl.appendChild(b);
            });
            sugBox.appendChild(chipsEl);
          }
          sugBox.hidden = !sugBox.childNodes.length;
        }
        inTitle.oninput = () => { form.title = inTitle.value; suggestOpen = true; drawSuggest(); };
        if (suggestLoad) {
          stackEl.appendChild(sugBox);
          if (suggestions) drawSuggest();
          else suggestLoad.then((list) => { suggestions = list; drawSuggest(); });
        }

        // 終日スイッチ
        const swCard = el('div', 'kit-card');
        const { row: allDayRow } = makeSwitchRow({
          label: STR.fieldAllDay,
          checked: form.allDay,
          onChange: (v) => {
            form.allDay = v;
            inStartTime.hidden = v;
            inEndTime.hidden = v;
            // 翌日にした終了日は、終日の間は開始日に戻し、終日を外したらまた翌日にする
            const after = hourAfter(form.startTime);
            if (v) {
              if (endRolled) form.endDate = form.startDate;
            } else if (form.startDate && (endRolled || (form.endDate === form.startDate && !!after && after.next && form.endTime === after.time))) {
              endRolled = true;
              form.endDate = dayAfter(form.startDate, 1);
            }
            inEndDate.value = form.endDate;
            if (!form.remindersTouched) {
              form.reminders = v ? [{ days: 1, time: '20:00' }] : [30];
            }
            if (v && selRemUnit.value !== 'd') {
              selRemUnit.value = 'd';
              inRemTime.hidden = false;
            }
            renderReminders();
          },
        });
        swCard.appendChild(allDayRow);
        stackEl.appendChild(swCard);

        // 開始・終了
        const fStart = el('div', 'form-field');
        fStart.appendChild(el('span', 'form-label', STR.fieldStart));
        const rStart = el('div', 'form-row-2');
        const inStartDate = el('input', 'kit-input');
        inStartDate.type = 'date';
        inStartDate.value = form.startDate;
        inStartDate.onchange = () => {
          form.startDate = inStartDate.value;
          // 開始日を動かしたら、終了日も同じ日数だけ動かす。年を打ちかけの日付（0002 など）の間は動かさない
          if (Number(form.startDate.split('-')[0]) >= 1000) {
            const days = Math.round((parseIso(form.endDate) - parseIso(spanFrom)) / 86400000);
            if (form.endDate && days >= 0) form.endDate = dayAfter(form.startDate, days);
            else if (form.endDate < form.startDate) form.endDate = form.startDate;
            inEndDate.value = form.endDate;
            spanFrom = form.startDate;
          }
          if (form.startDate) {
            const newDow = parseIso(form.startDate).getDay();
            if (form.repeatWeekdays.length === 1 && form.repeatWeekdays[0] === prevStartDow) {
              form.repeatWeekdays = [newDow];
              renderWeekdayBtns();
            }
            prevStartDow = newDow;
            refreshMonthlyOptions();
            refreshRepeatPreview();
          }
        };
        const inStartTime = el('input', 'kit-input');
        inStartTime.type = 'time';
        inStartTime.value = form.startTime;
        inStartTime.hidden = form.allDay;
        // 開始の時刻を変えたら終了は1時間後（日をまたげば終了日も翌日）。何日も続く予定の終了は触らない
        inStartTime.onchange = () => {
          form.startTime = inStartTime.value;
          const after = hourAfter(form.startTime);
          if (!after || !form.startDate || (!endRolled && form.endDate > form.startDate)) return;
          endRolled = after.next;
          form.endTime = after.time;
          form.endDate = after.next ? dayAfter(form.startDate, 1) : form.startDate;
          inEndTime.value = form.endTime;
          inEndDate.value = form.endDate;
        };
        rStart.appendChild(inStartDate);
        rStart.appendChild(inStartTime);
        fStart.appendChild(rStart);
        stackEl.appendChild(fStart);

        const fEnd = el('div', 'form-field');
        fEnd.appendChild(el('span', 'form-label', STR.fieldEnd));
        const rEnd = el('div', 'form-row-2');
        const inEndDate = el('input', 'kit-input');
        inEndDate.type = 'date';
        inEndDate.value = form.endDate;
        inEndDate.onchange = () => { form.endDate = inEndDate.value; endRolled = false; };
        const inEndTime = el('input', 'kit-input');
        inEndTime.type = 'time';
        inEndTime.value = form.endTime;
        inEndTime.hidden = form.allDay;
        inEndTime.onchange = () => { form.endTime = inEndTime.value; };
        rEnd.appendChild(inEndDate);
        rEnd.appendChild(inEndTime);
        fEnd.appendChild(rEnd);
        stackEl.appendChild(fEnd);

        // 参加する人
        const fMem = el('div', 'form-field');
        fMem.appendChild(el('span', 'form-label', STR.fieldMembers));
        const mGroup = el('div', 'chip-group');
        members.forEach((m) => {
          const b = el('button', 'chip-btn' + (form.members.includes(m.id) ? ' on' : ''));
          b.type = 'button';
          const av = el('span', 'avatar sm', memberShort(m.name));
          av.style.setProperty('--mc', m.color);
          b.appendChild(av);
          b.appendChild(document.createTextNode(m.name));
          b.onclick = () => {
            if (form.members.includes(m.id)) form.members = form.members.filter((x) => x !== m.id);
            else form.members.push(m.id);
            b.classList.toggle('on', form.members.includes(m.id));
          };
          mGroup.appendChild(b);
        });
        fMem.appendChild(mGroup);
        fMem.appendChild(el('span', 'kit-row-sub', STR.fieldMembersHint));
        stackEl.appendChild(fMem);

        // 色
        const fCol = el('div', 'form-field');
        fCol.appendChild(el('span', 'form-label', STR.fieldColor));
        const autoBtn = el('button', 'chip-btn' + (form.color === null ? ' on' : ''), STR.fieldColorAuto);
        autoBtn.type = 'button';
        const cGrid = el('div', 'color-grid');
        function refreshColorBtns() {
          autoBtn.classList.toggle('on', form.color === null);
          cGrid.querySelectorAll('button').forEach((b) => {
            b.classList.toggle('on', b.dataset.hex === form.color);
          });
        }
        autoBtn.onclick = () => { form.color = null; refreshColorBtns(); };
        STR.palette.forEach((p) => {
          const b = el('button', 'color-swatch-btn' + (form.color === p.hex ? ' on' : ''), p.name);
          b.type = 'button';
          b.dataset.hex = p.hex;
          b.style.background = p.hex;
          b.onclick = () => { form.color = p.hex; refreshColorBtns(); };
          cGrid.appendChild(b);
        });
        fCol.appendChild(autoBtn);
        fCol.appendChild(cGrid);
        stackEl.appendChild(fCol);

        // 繰り返し（版5: 毎週複数曜日・隔週複数曜日・毎月第N/最後の曜日）
        const fRep = el('div', 'form-field');
        fRep.appendChild(el('span', 'form-label', STR.fieldRepeat));
        const selRep = el('select', 'kit-select');
        selRep.setAttribute('aria-label', STR.fieldRepeat);
        [
          ['', STR.repeatNone],
          ['daily', STR.repeatFreqs.daily],
          ['weekly', STR.repeatFreqs.weekly],
          ['monthly', STR.repeatFreqs.monthly],
          ['yearly', STR.repeatFreqs.yearly],
        ].forEach(([val, lbl]) => {
          const op = document.createElement('option');
          op.value = val;
          op.textContent = lbl;
          if (form.repeatFreq === val) op.selected = true;
          selRep.appendChild(op);
        });
        fRep.appendChild(selRep);

        const repDetailBox = el('div', 'rep-detail-box');
        const intField = el('label', 'form-field');
        intField.appendChild(el('span', 'kit-row-sub', STR.fieldRepeatInterval));
        const selInt = el('select', 'kit-select');
        selInt.setAttribute('aria-label', STR.fieldRepeatInterval);
        selInt.onchange = () => {
          form.repeatInterval = Math.max(1, Math.min(99, Number(selInt.value) || 1));
          refreshRepeatPreview();
        };
        intField.appendChild(selInt);

        const untilField = el('label', 'form-field');
        untilField.appendChild(el('span', 'kit-row-sub', STR.fieldRepeatUntil));
        const inUntil = el('input', 'kit-input');
        inUntil.type = 'date';
        inUntil.value = form.repeatUntil;
        inUntil.onchange = () => {
          form.repeatUntil = inUntil.value;
          refreshRepeatPreview();
        };
        untilField.appendChild(inUntil);
        untilField.appendChild(el('span', 'kit-row-sub', STR.fieldRepeatUntilHint));

        repDetailBox.appendChild(intField);
        repDetailBox.appendChild(untilField);

        // 毎週の曜日複数選択（0=日..6=土）
        const wkField = el('div', 'form-field');
        wkField.appendChild(el('span', 'kit-row-sub', STR.fieldRepeatWeekdays));
        const wkPreset = el('button', 'chip-btn weekday-preset', STR.repeatWeekdaysPreset);
        wkPreset.type = 'button';
        wkPreset.onclick = () => {
          form.repeatWeekdays = [1, 2, 3, 4, 5];
          renderWeekdayBtns();
          refreshRepeatPreview();
        };
        wkField.appendChild(wkPreset);
        const wkGrid = el('div', 'dow-toggle-grid');
        wkGrid.setAttribute('role', 'group');
        wkGrid.setAttribute('aria-label', STR.fieldRepeatWeekdays);
        function renderWeekdayBtns() {
          const isWorkdays = [...form.repeatWeekdays].sort((a, b) => a - b).join() === '1,2,3,4,5';
          wkPreset.classList.toggle('on', isWorkdays);
          wkPreset.setAttribute('aria-pressed', isWorkdays ? 'true' : 'false');
          wkGrid.textContent = '';
          STR.dow.forEach((lbl, dowIdx) => {
            const isOn = form.repeatWeekdays.includes(dowIdx);
            const cls = 'dow-btn' + (dowIdx === 0 ? ' sun' : dowIdx === 6 ? ' sat' : '') + (isOn ? ' on' : '');
            const b = el('button', cls, lbl);
            b.type = 'button';
            b.dataset.dow = String(dowIdx);
            b.setAttribute('aria-pressed', isOn ? 'true' : 'false');
            b.onclick = () => {
              if (form.repeatWeekdays.includes(dowIdx)) {
                if (form.repeatWeekdays.length <= 1) {
                  note(STR.errRepeatNeedWeekday);
                  return;
                }
                form.repeatWeekdays = form.repeatWeekdays.filter((x) => x !== dowIdx);
              } else {
                form.repeatWeekdays = form.repeatWeekdays.concat([dowIdx]).sort((a, b) => a - b);
              }
              renderWeekdayBtns();
              refreshRepeatPreview();
            };
            wkGrid.appendChild(b);
          });
        }
        wkField.appendChild(wkGrid);
        repDetailBox.appendChild(wkField);

        // 毎月の繰り返し方（◯日／第N◯曜日／最後の◯曜日）
        const moField = el('label', 'form-field');
        moField.appendChild(el('span', 'kit-row-sub', STR.fieldRepeatMonthlyBy));
        const selMo = el('select', 'kit-select');
        selMo.setAttribute('aria-label', STR.fieldRepeatMonthlyBy);
        selMo.onchange = () => {
          form.repeatMonthlyMode = selMo.value;
          refreshRepeatPreview();
        };
        moField.appendChild(selMo);
        repDetailBox.appendChild(moField);

        const repPreview = el('div', 'repeat-summary-preview');
        repPreview.setAttribute('aria-live', 'polite');
        repDetailBox.appendChild(repPreview);
        fRep.appendChild(repDetailBox);

        function refreshIntervalOptions() {
          if (!form.repeatFreq) return;
          selInt.textContent = '';
          for (let n = 1; n <= 99; n++) {
            const op = document.createElement('option');
            op.value = String(n);
            op.textContent = STR.repeatIntervalOption(form.repeatFreq, n);
            if (form.repeatInterval === n) op.selected = true;
            selInt.appendChild(op);
          }
        }

        function refreshMonthlyOptions() {
          const mc = monthlyCandidates();
          selMo.textContent = '';
          [
            ['date', STR.repeatMonthlyDate(mc.dayNum)],
            ['nth', STR.repeatMonthlyNth(mc.nthVal, mc.dowName)],
            ['last', STR.repeatMonthlyLast(mc.dowName)],
          ].forEach(([val, lbl]) => {
            const op = document.createElement('option');
            op.value = val;
            op.textContent = lbl;
            if (form.repeatMonthlyMode === val) op.selected = true;
            selMo.appendChild(op);
          });
        }

        function refreshRepeatPreview() {
          const hasFreq = !!form.repeatFreq;
          repDetailBox.hidden = !hasFreq;
          wkField.hidden = form.repeatFreq !== 'weekly';
          moField.hidden = form.repeatFreq !== 'monthly';
          if (!hasFreq) {
            repPreview.textContent = '';
            return;
          }
          const rep = buildRepeatPayload();
          repPreview.textContent = repeatSummary(rep, form.startDate, form.startDate, { yearDate: true });
        }

        selRep.onchange = () => {
          form.repeatFreq = selRep.value;
          refreshIntervalOptions();
          refreshMonthlyOptions();
          renderWeekdayBtns();
          refreshRepeatPreview();
        };
        refreshIntervalOptions();
        refreshMonthlyOptions();
        renderWeekdayBtns();
        refreshRepeatPreview();
        stackEl.appendChild(fRep);

        // リマインダー（版5: 最大5つ・分/時間前 + 日と時刻）
        const fRem = el('div', 'form-field');
        const remLabel = el('span', 'form-label', '');
        fRem.appendChild(remLabel);
        const remGroup = el('div', 'chip-group');
        fRem.appendChild(remGroup);

        const customRow = el('div', 'remind-custom-row');
        const inRemNum = el('input', 'kit-input remind-num-inp');
        inRemNum.type = 'number';
        inRemNum.min = '0';
        inRemNum.max = '40320';
        inRemNum.placeholder = STR.reminderCustomNumberPlaceholder;
        inRemNum.setAttribute('aria-label', STR.reminderCustomLabel);

        const selRemUnit = el('select', 'kit-select remind-unit-sel');
        selRemUnit.setAttribute('aria-label', STR.reminderCustomLabel);
        [
          ['m', STR.reminderUnitMin],
          ['h', STR.reminderUnitHour],
          ['d', STR.reminderUnitDay],
        ].forEach(([val, lbl]) => {
          const op = document.createElement('option');
          op.value = val;
          op.textContent = lbl;
          if ((form.allDay && val === 'd') || (!form.allDay && val === 'm')) op.selected = true;
          selRemUnit.appendChild(op);
        });

        const inRemTime = el('input', 'kit-input remind-time-inp');
        inRemTime.type = 'time';
        inRemTime.value = '09:00';
        inRemTime.hidden = selRemUnit.value !== 'd';
        inRemTime.setAttribute('aria-label', STR.reminderUnitDay);
        selRemUnit.onchange = () => {
          inRemTime.hidden = selRemUnit.value !== 'd';
        };

        const addRemBtn = el('button', 'kit-btn remind-add-btn', STR.reminderAddBtn);
        addRemBtn.type = 'button';

        customRow.appendChild(inRemNum);
        customRow.appendChild(selRemUnit);
        customRow.appendChild(inRemTime);
        customRow.appendChild(addRemBtn);
        fRem.appendChild(customRow);

        const remMaxNote = el('span', 'kit-row-sub', STR.reminderMaxNote);
        remMaxNote.hidden = true;
        fRem.appendChild(remMaxNote);

        function renderReminders() {
          form.reminders = dedupeAndSortReminders(form.reminders);
          const count = form.reminders.length;
          remLabel.textContent = STR.reminderCountLabel(count, STR.reminderMax);
          remGroup.textContent = '';

          const presets = form.allDay ? STR.reminderAlldayPresets : STR.reminderTimedPresets;
          const activeKeys = new Set(form.reminders.map(reminderKey));
          const presetKeys = new Set();

          presets.forEach((p) => {
            const val = p.type === 'min' ? p.min : { days: p.days, time: p.time };
            const k = reminderKey(val);
            presetKeys.add(k);
            const isOn = activeKeys.has(k);
            const b = el('button', 'chip-btn' + (isOn ? ' on' : ''), p.label);
            b.type = 'button';
            b.dataset.remKey = k;
            b.setAttribute('aria-pressed', isOn ? 'true' : 'false');
            b.onclick = () => {
              form.remindersTouched = true;
              if (activeKeys.has(k)) {
                form.reminders = form.reminders.filter((x) => reminderKey(x) !== k);
                errEl.hidden = true;
              } else {
                if (form.reminders.length >= STR.reminderMax) {
                  showErr(STR.errReminderMax);
                  note(STR.errReminderMax);
                  return;
                }
                form.reminders.push(val);
                errEl.hidden = true;
              }
              renderReminders();
            };
            remGroup.appendChild(b);
          });

          // プリセット以外のカスタム済みリマインダーもチップとして表示（タップで外せる）
          form.reminders.forEach((r) => {
            const k = reminderKey(r);
            if (presetKeys.has(k)) return;
            const b = el('button', 'chip-btn on', `${reminderLabel(r)} ✕`);
            b.type = 'button';
            b.dataset.remKey = k;
            b.setAttribute('aria-pressed', 'true');
            b.onclick = () => {
              form.remindersTouched = true;
              form.reminders = form.reminders.filter((x) => reminderKey(x) !== k);
              errEl.hidden = true;
              renderReminders();
            };
            remGroup.appendChild(b);
          });

          const atMax = form.reminders.length >= STR.reminderMax;
          customRow.hidden = atMax;
          remMaxNote.hidden = !atMax;
        }

        addRemBtn.onclick = () => {
          form.remindersTouched = true;
          const raw = inRemNum.value.trim();
          if (!raw || !/^\d+$/.test(raw)) {
            showErr(STR.errReminderInvalid);
            note(STR.errReminderInvalid);
            return;
          }
          const n = Number(raw);
          const unit = selRemUnit.value;
          let candidate = null;
          if (unit === 'm') {
            if (!Number.isInteger(n) || n < 0 || n > 28 * 1440) {
              showErr(STR.errReminderInvalid);
              note(STR.errReminderInvalid);
              return;
            }
            candidate = n;
          } else if (unit === 'h') {
            if (!Number.isInteger(n) || n < 0 || n * 60 > 28 * 1440) {
              showErr(STR.errReminderInvalid);
              note(STR.errReminderInvalid);
              return;
            }
            candidate = n * 60;
          } else {
            const tm = String(inRemTime.value || '').trim();
            if (!Number.isInteger(n) || n < 0 || n > 28 || !/^([01]\d|2[0-3]):([0-5]\d)$/.test(tm)) {
              showErr(STR.errReminderInvalid);
              note(STR.errReminderInvalid);
              return;
            }
            candidate = { days: n, time: tm };
          }
          const ck = reminderKey(candidate);
          if (form.reminders.some((x) => reminderKey(x) === ck)) {
            note(STR.toastReminderDup);
            inRemNum.value = '';
            return;
          }
          if (form.reminders.length >= STR.reminderMax) {
            showErr(STR.errReminderMax);
            note(STR.errReminderMax);
            return;
          }
          form.reminders.push(candidate);
          inRemNum.value = '';
          errEl.hidden = true;
          renderReminders();
        };

        renderReminders();
        stackEl.appendChild(fRem);

        // 自分だけ
        const privCard = el('div', 'kit-card');
        const { row: privRow } = makeSwitchRow({
          label: STR.fieldPrivate,
          sub: STR.fieldPrivateHint,
          checked: form.private,
          onChange: (v) => { form.private = v; privateFromSuggest = false; },
        });
        privCard.appendChild(privRow);
        stackEl.appendChild(privCard);

        // メモ
        const fMemo = el('label', 'form-field');
        fMemo.appendChild(el('span', 'form-label', STR.fieldMemo));
        const ta = el('textarea', 'kit-textarea');
        ta.value = form.memo;
        ta.placeholder = STR.fieldMemoPlaceholder;
        ta.oninput = () => { form.memo = ta.value; };
        fMemo.appendChild(ta);
        stackEl.appendChild(fMemo);

        // 下部保存ボタン
        const footSave = el('button', 'kit-btn primary', STR.save);
        footSave.type = 'button';
        footSave.onclick = doSave;
        stackEl.appendChild(footSave);

        function syncScopeState() {
          if (!canScope) return;
          const isThisOnly = form.editScope === 'this';
          Object.keys(scopeBtns).forEach((k) => {
            const on = k === form.editScope;
            scopeBtns[k].classList.toggle('on', on);
            scopeBtns[k].setAttribute('aria-checked', on ? 'true' : 'false');
          });
          if (scopeHintEl) {
            scopeHintEl.textContent = isThisOnly
              ? STR.editScopeThisHint(formatDateJp(event.occurrence || form.startDate))
              : (event.overridden ? `${STR.editScopeAllHint}（${STR.editScopeOverrideAllNote}）` : STR.editScopeAllHint);
          }
          fRep.hidden = isThisOnly;
          privCard.hidden = isThisOnly;
          footSave.textContent = isThisOnly ? STR.saveThisDay : STR.saveAllDays;
        }
        syncScopeState();

        body.appendChild(stackEl);
      },
    });
  }

  // ============================================================
  // 4. 検索パネル
  // ============================================================
  function openSearch(initialQuery = '') {
    let q = initialQuery;
    openRoot({
      kind: 'search',
      title: STR.searchTitle,
      render(body) {
        const inp = el('input', 'kit-input');
        inp.type = 'search';
        inp.value = q;
        inp.placeholder = STR.searchPlaceholder;
        body.appendChild(inp);

        const countEl = el('div', 'kit-sec', '');
        body.appendChild(countEl);
        const listEl = el('div', 'list-day-group');
        body.appendChild(listEl);

        let searchSeq = 0; // 打つたびに読み直すので、後から返った前の語の結果は捨てる
        async function runSearch() {
          const seq = ++searchSeq;
          const kw = inp.value.trim().toLowerCase();
          listEl.textContent = '';
          if (!kw) {
            countEl.textContent = STR.searchEmpty;
            return;
          }
          const t = todayDate();
          const all = await store.events(iso(addDays(t, -365)), iso(addDays(t, 730)));
          if (seq !== searchSeq) return;
          const { byId, selectedMembers } = getState();
          const filterOn = selectedMembers.size > 0;
          const hits = all.filter((ev) => {
            if (filterOn && ev.members && ev.members.length && !ev.members.some((id) => selectedMembers.has(id))) return false;
            const hay = `${ev.title || ''} ${ev.memo || ''}`.toLowerCase();
            return hay.includes(kw);
          });

          // 今日以降を近い順に先、過ぎた物は新しい順に後ろ
          const today = iso(t);
          const ordered = hits.filter((ev) => ev.date >= today)
            .concat(hits.filter((ev) => ev.date < today).sort((a, b) => b.date.localeCompare(a.date)));

          // 同じ繰り返しは最大3件まで見やすくまとめる（nth は予定ごとの何件目か）
          const seen = {};
          const trimmed = ordered.map((ev) => ({ ev, nth: (seen[ev.id] = (seen[ev.id] || 0) + 1) }))
            .filter((x) => x.nth <= 3);
          // 出すのは60件まで。切る時は各予定の1件目（次の回）を先に残し、並びは変えない
          const kept = new Set(trimmed.slice().sort((a, b) => a.nth - b.nth).slice(0, 60));

          countEl.textContent = trimmed.length ? STR.searchCount(trimmed.length) : STR.searchNoHit;
          trimmed.filter((x) => kept.has(x)).forEach(({ ev }) => {
            const c = eventColor(ev, byId);
            const card = el('button', 'ev-card');
            card.type = 'button';
            const bar = el('div', 'ev-bar');
            bar.style.setProperty('--ec', c);
            card.appendChild(bar);
            card.appendChild(el('div', 'ev-time-col', `${ev.date.slice(5).replace('-', '/')}\n${ev.allDay ? STR.allDay : formatTime(ev.start)}`));
            const main = el('div', 'ev-main-col');
            const tl = el('div', 'ev-title-line');
            if (ev.private) tl.appendChild(iconEl('lock', 14));
            tl.appendChild(el('span', 'ev-title-text', ev.title));
            main.appendChild(tl);
            if (ev.overridden) {
              const ovTag = el('span', 'ev-override-tag');
              ovTag.appendChild(iconEl('edit', 12));
              ovTag.appendChild(document.createTextNode(STR.overriddenBadge));
              main.appendChild(ovTag);
            }
            if (ev.memo) main.appendChild(el('div', 'ev-memo-preview', String(ev.memo).split(/\r?\n/)[0]));
            card.appendChild(main);
            card.onclick = () => {
              jumpToDate(ev.date);
              openDetail(ev);
            };
            listEl.appendChild(card);
          });
        }

        inp.addEventListener('input', runSearch);
        runSearch();
      },
    });
  }

  // ============================================================
  // 5. 設定パネル（画面の決まり 7本柱 + 子ページ）
  // ============================================================
  function openSettings() {
    openRoot({
      kind: 'settings',
      title: STR.set.title,
      render(body) {
        const { settings, members, devices, syncStatus } = getState();
        const wrap = el('div', 'kit-set-wrap');
        let alive = true;
        addCleanup(() => { alive = false; });

        // ---- セクション1: 見た目と表示 ----
        wrap.appendChild(el('div', 'kit-sec', STR.set.secLook));
        const lookCard = el('div', 'kit-card');

        // テーマ5種（折り返しグリッド）
        const themeRow = el('div', 'kit-row');
        const tMain = el('div', 'kit-row-main');
        tMain.appendChild(el('span', 'kit-row-label', STR.set.theme));
        const tGrid = el('div', 'theme-grid');
        tGrid.style.marginTop = '8px';
        THEME_ORDER.forEach((k) => {
          const p = THEME_PREVIEW[k];
          const b = el('button', 'theme-chip' + (settings.theme === k ? ' on' : ''));
          b.type = 'button';
          b.title = STR.themes[k].desc;
          b.style.background = p.card;
          b.style.color = p.fg;
          const sw = el('span', 'theme-swatch');
          sw.style.background = p.accent;
          b.appendChild(sw);
          b.appendChild(document.createTextNode(STR.themes[k].name));
          b.onclick = async () => {
            await store.setSettings({ theme: k });
            await refresh();
            renderCurrent(null);
          };
          tGrid.appendChild(b);
        });
        tMain.appendChild(tGrid);
        const themeDesc = (STR.themes[settings.theme || 'washi'] || STR.themes.washi).desc;
        tMain.appendChild(el('span', 'kit-row-sub theme-desc', themeDesc));
        themeRow.appendChild(tMain);
        lookCard.appendChild(themeRow);

        // 端末の明暗に合わせる
        lookCard.appendChild(makeSwitchRow({
          label: STR.set.themeAuto,
          sub: STR.set.themeAutoSub,
          checked: settings.themeAuto,
          onChange: async (v) => { await store.setSettings({ themeAuto: v }); await refresh(); },
        }).row);

        // 最初に開く表示（窪み枠セグメント）
        const svRow = el('div', 'kit-row');
        const svMain = el('div', 'kit-row-main');
        svMain.appendChild(el('span', 'kit-row-label', STR.set.startView));
        const svSeg = el('div', 'kit-seg');
        svSeg.style.marginTop = '8px';
        svSeg.style.width = '100%';
        VIEW_ORDER.forEach((vk) => {
          const b = el('button', settings.startView === vk ? 'on' : '', STR.views[vk]);
          b.type = 'button';
          b.style.flex = '1';
          b.onclick = async () => {
            await store.setSettings({ startView: vk });
            if (typeof onStartViewChange === 'function') onStartViewChange(vk);
            await refresh();
            renderCurrent(null);
          };
          svSeg.appendChild(b);
        });
        svMain.appendChild(svSeg);
        svRow.appendChild(svMain);
        lookCard.appendChild(svRow);

        // 文字の大きさ（子ページ「文字の大きさ」へ）
        const scaleState = resolveTextScale(settings);
        const tsBtn = el('button', 'kit-row clickable text-scale-nav-row');
        tsBtn.type = 'button';
        tsBtn.dataset.settingsRow = 'text-scale';
        const tsMain = el('span', 'kit-row-main');
        tsMain.appendChild(el('span', 'kit-row-label', STR.set.textScaleRow));
        tsBtn.appendChild(tsMain);
        const tsVal = el('span', 'kit-row-val text-scale-summary');
        const summaryText = textScaleSummary(scaleState);
        const summaryParts = summaryText.split('・');
        summaryParts.forEach((part, idx) => {
          const sp = el('span', 'text-scale-summary-part', idx < summaryParts.length - 1 ? `${part}・` : part);
          tsVal.appendChild(sp);
        });
        tsBtn.appendChild(tsVal);
        tsBtn.appendChild(el('span', 'kit-chev', '›'));
        tsBtn.onclick = () => pushTextScaleSubpage();
        lookCard.appendChild(tsBtn);

        // 六曜・祝日・誕生日・月表示の時刻
        [
          ['showRokuyo', STR.set.showRokuyo, STR.set.showRokuyoSub],
          ['showHolidays', STR.set.showHolidays, STR.set.showHolidaysSub],
          ['showBirthdays', STR.set.showBirthdays, STR.set.showBirthdaysSub],
          ['showTimeInMonth', STR.set.showTimeInMonth, STR.set.showTimeInMonthSub],
        ].forEach(([key, label, sub]) => {
          lookCard.appendChild(makeSwitchRow({
            label,
            sub,
            checked: !!settings[key],
            onChange: async (v) => { await store.setSettings({ [key]: v }); await refresh(); },
          }).row);
        });
        wrap.appendChild(lookCard);

        // ---- セクション2: 通知 ----
        wrap.appendChild(el('div', 'kit-sec', STR.set.secNotify));
        const notifCard = el('div', 'kit-card');
        const nf = settings.notify || {};
        const isAndroid = /Android/i.test(navigator.userAgent || '');
        [
          ['familyChange', STR.set.notifyFamily, STR.set.notifyFamilySub],
          ['beforeEvent', STR.set.notifyBefore, isAndroid ? STR.set.notifyBeforeSubAndroid : STR.set.notifyBeforeSub],
          ['mine', STR.set.notifyMine, STR.set.notifyMineSub],
        ].forEach(([key, label, sub]) => {
          notifCard.appendChild(makeSwitchRow({
            label,
            sub,
            checked: !!nf[key],
            onChange: async (v) => {
              await store.setSettings({ notify: Object.assign({}, nf, { [key]: v }) });
              await refresh();
            },
          }).row);
        });
        wrap.appendChild(notifCard);

        // ---- セクション3: 家族と端末（子ページへ） ----
        wrap.appendChild(el('div', 'kit-sec', STR.set.secFamily));
        const famCard = el('div', 'kit-card');

        function addNavRow(card, label, sub, onClick) {
          const btn = el('button', 'kit-row clickable');
          btn.type = 'button';
          const m = el('span', 'kit-row-main');
          m.appendChild(el('span', 'kit-row-label', label));
          const subEl = sub ? el('span', 'kit-row-sub', sub) : null;
          if (subEl) m.appendChild(subEl);
          btn.appendChild(m);
          btn.appendChild(el('span', 'kit-chev', '›'));
          btn.onclick = onClick;
          card.appendChild(btn);
          return { btn, subEl };
        }

        addNavRow(famCard, STR.set.familyRow, STR.set.familyRowSub(members.length, devices.length), () => pushFamilySubpage());
        const inviteNav = addNavRow(famCard, STR.set.inviteRow, STR.set.inviteRowSub, () => {
          const cur = getState().syncStatus;
          if (cur && cur.familyClosed) {
            note(STR.sync.familyClosedInviteErr);
            return;
          }
          if (cur && cur.removedSelf) {
            note(STR.sync.removedSelfInviteErr);
            return;
          }
          pushInviteSubpage();
        });
        addNavRow(famCard, STR.set.recreateRow, STR.set.recreateRowSub, () => pushRecreateSubpage());
        addNavRow(famCard, STR.set.rejoinRow, STR.set.rejoinRowSub, () => pushRejoinSubpage());

        const familyClosedRow = el('div', 'kit-row sync-closed-row');
        familyClosedRow.appendChild(iconEl('warn', 16));
        const familyClosedMain = el('div', 'kit-row-main');
        const familyClosedTextEl = el('span', 'kit-row-sub sync-closed-note', '');
        familyClosedMain.appendChild(familyClosedTextEl);
        familyClosedRow.appendChild(familyClosedMain);
        const closedRejoinBtn = el('button', 'kit-btn primary', STR.sync.rejoinBtn);
        closedRejoinBtn.type = 'button';
        closedRejoinBtn.onclick = () => pushRejoinSubpage();
        familyClosedRow.appendChild(closedRejoinBtn);
        famCard.appendChild(familyClosedRow);

        const strandedRow = el('div', 'kit-row sync-stranded-row');
        strandedRow.appendChild(iconEl('warn', 16));
        const strandedMain = el('div', 'kit-row-main');
        strandedMain.appendChild(el('span', 'kit-row-sub sync-stranded-note', STR.sync.maybeStranded));
        strandedRow.appendChild(strandedMain);
        const strandedRejoinBtn = el('button', 'kit-btn', STR.sync.rejoinBtn);
        strandedRejoinBtn.type = 'button';
        strandedRejoinBtn.onclick = () => pushRejoinSubpage();
        strandedRow.appendChild(strandedRejoinBtn);
        famCard.appendChild(strandedRow);

        const heldRow = el('div', 'kit-row sync-held-row');
        heldRow.appendChild(iconEl('warn', 16));
        const heldNoteEl = el('span', 'kit-row-sub sync-held-note', '');
        heldRow.appendChild(heldNoteEl);
        famCard.appendChild(heldRow);

        function applySettingsSync(ss) {
          const cur = ss || {};
          if (cur.familyClosed || cur.removedSelf) {
            inviteNav.btn.classList.add('is-disabled-row');
            if (inviteNav.subEl) inviteNav.subEl.textContent = cur.familyClosed ? STR.set.inviteDisabledClosedSub : STR.sync.removedSelfInviteErr;
            familyClosedTextEl.textContent = cur.familyClosed ? STR.sync.familyClosedFull(cur.familyClosed.byName) : STR.sync.removedSelf;
            familyClosedRow.hidden = false;
            strandedRow.hidden = true;
          } else {
            inviteNav.btn.classList.remove('is-disabled-row');
            if (inviteNav.subEl) inviteNav.subEl.textContent = STR.set.inviteRowSub;
            familyClosedRow.hidden = true;
            strandedRow.hidden = !cur.maybeStranded;
          }
          if (cur.heldCount >= 1) {
            heldNoteEl.textContent = STR.sync.heldNotice(cur.heldCount);
            heldRow.hidden = false;
          } else {
            heldRow.hidden = true;
          }
        }
        applySettingsSync(syncStatus);

        if (typeof store.on === 'function') {
          addCleanup(store.on('sync', async (nextSync) => {
            const cur = nextSync || (await store.syncStatus());
            if (!alive) return;
            applySettingsSync(cur);
          }));
        }
        wrap.appendChild(famCard);

        // ---- セクション4: バックアップ ----
        wrap.appendChild(el('div', 'kit-sec', STR.set.secBackup));
        const bkCard = el('div', 'kit-card');

        // Android アプリからの自動バックアップ（アプリから backup-state が届いた時だけ一番上に出す）
        const autoBackupRow = el('div', 'kit-row auto-backup-row');
        let lastBackupJson = '';
        let lastBackupStatus = null;
        let pickUrl = '';
        let pickFetching = false;
        let pickRefreshTimer = 0;
        let backupNowRunning = false;
        let backupReads = 0;

        function formatBackupTime(ms) {
          if (!ms || !Number.isFinite(ms)) return STR.set.autoBackupNever;
          const d = new Date(ms);
          if (Number.isNaN(d.getTime())) return STR.set.autoBackupNever;
          const hh = String(d.getHours()).padStart(2, '0');
          const mm = String(d.getMinutes()).padStart(2, '0');
          return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
        }

        async function refreshPickUrl() {
          if (!alive || pickFetching || typeof store.backupPickUrl !== 'function') return;
          pickFetching = true;
          try {
            const url = await store.backupPickUrl();
            if (alive) pickUrl = typeof url === 'string' ? url : '';
          } catch (_) {
            if (alive) pickUrl = '';
          } finally {
            pickFetching = false;
          }
        }

        function openPickUrl() {
          if (!pickUrl) {
            note(STR.set.autoBackupPickWait);
            refreshPickUrl();
            return;
          }
          const url = pickUrl;
          pickUrl = '';
          window.location.href = url;
          clearTimeout(pickRefreshTimer);
          pickRefreshTimer = setTimeout(() => { if (alive) refreshPickUrl(); }, 1500);
        }

        function paintAutoBackup(st) {
          lastBackupStatus = st;
          if (!st) {
            if (autoBackupRow.parentNode) autoBackupRow.remove();
            lastBackupJson = '';
            return;
          }
          const key = JSON.stringify({ ...st, _running: backupNowRunning });
          if (key === lastBackupJson && autoBackupRow.parentNode === bkCard) return;
          lastBackupJson = key;
          autoBackupRow.textContent = '';

          const main = el('div', 'kit-row-main auto-backup-main');
          main.appendChild(el('span', 'kit-row-label', STR.set.autoBackupTitle));

          if (!st.on) {
            main.appendChild(el('span', 'kit-row-sub', STR.set.autoBackupOffDesc));
            main.appendChild(el('span', 'kit-row-sub', STR.set.autoBackupPrivacyNote));
            autoBackupRow.appendChild(main);

            const acts = el('div', 'auto-backup-actions');
            const pickBtn = el('button', 'kit-btn primary', STR.set.autoBackupPickBtn);
            pickBtn.type = 'button';
            pickBtn.onclick = openPickUrl;
            acts.appendChild(pickBtn);
            autoBackupRow.appendChild(acts);
          } else {
            if (st.name) main.appendChild(el('span', 'kit-row-sub auto-backup-name', STR.set.autoBackupFileLabel(st.name)));
            main.appendChild(el('span', 'kit-row-sub auto-backup-last', STR.set.autoBackupLast(formatBackupTime(st.at))));
            if (st.busy || backupNowRunning) {
              main.appendChild(el('span', 'kit-row-sub', STR.set.autoBackupBusyNote));
            }
            if (st.failedAt > 0) {
              main.appendChild(el('span', 'auto-backup-warn', STR.set.autoBackupFailedWarn));
            }
            if (st.stale) {
              main.appendChild(el('span', 'auto-backup-warn', STR.set.autoBackupStaleWarn));
            }
            if (st.shrunk) {
              main.appendChild(el('span', 'auto-backup-warn', STR.set.autoBackupShrunkWarn));
            }
            main.appendChild(el('span', 'kit-row-sub', STR.set.autoBackupRestoreNote));
            main.appendChild(el('span', 'kit-row-sub', STR.set.autoBackupPrivacyNote));
            autoBackupRow.appendChild(main);

            const acts = el('div', 'auto-backup-actions');
            const nowBtn = el('button', 'kit-btn primary', (st.busy || backupNowRunning) ? STR.set.autoBackupBusyBtn : STR.set.autoBackupNowBtn);
            nowBtn.type = 'button';
            nowBtn.disabled = !!(st.busy || backupNowRunning);
            nowBtn.onclick = async () => {
              if (backupNowRunning || typeof store.backupNow !== 'function') return;
              backupNowRunning = true;
              paintAutoBackup(lastBackupStatus);
              try {
                await store.backupNow();
                note(STR.set.autoBackupNowStarted);
              } catch (err) {
                note((err && err.message) || STR.set.autoBackupNowErr);
              } finally {
                backupNowRunning = false;
                if (alive) loadBackupUi();
              }
            };

            const changeBtn = el('button', 'kit-btn', STR.set.autoBackupChangeBtn);
            changeBtn.type = 'button';
            changeBtn.onclick = openPickUrl;

            const offBtn = el('button', 'kit-btn danger-sm', STR.set.autoBackupOffBtn);
            offBtn.type = 'button';
            twoPress(offBtn, STR.set.autoBackupOffArmed, async () => {
              if (typeof store.backupOff !== 'function') return;
              try {
                await store.backupOff();
                note(STR.set.autoBackupOffDone);
                if (alive) loadBackupUi();
              } catch (err) {
                note((err && err.message) || STR.set.autoBackupNowErr);
              }
            });

            acts.appendChild(nowBtn);
            acts.appendChild(changeBtn);
            acts.appendChild(offBtn);
            autoBackupRow.appendChild(acts);
          }

          if (autoBackupRow.parentNode !== bkCard) {
            bkCard.insertBefore(autoBackupRow, bkCard.firstChild);
          }
        }

        async function loadBackupUi() {
          if (!alive || typeof store.backupStatus !== 'function') return;
          try {
            const mine = ++backupReads;
            const st = await store.backupStatus();
            if (!alive || mine !== backupReads) return; // 後から読み始めた方だけを出す
            paintAutoBackup(st);
            if (st && !pickUrl && !pickFetching) refreshPickUrl();
          } catch (_) {
            // 読めない時は出さない
          }
        }

        if (typeof store.on === 'function') {
          addCleanup(store.on('change', (ev) => {
            if (!alive) return;
            if (!ev || ev.type === 'backup' || ev.type === 'event' || ev.type === 'delete' || ev.type === 'import') {
              loadBackupUi();
            }
          }));
        }
        const onBackupVis = () => {
          if (document.hidden || !alive) return;
          clearTimeout(pickRefreshTimer);
          if (lastBackupStatus) {
            refreshPickUrl();
            loadBackupUi();
          }
        };
        document.addEventListener('visibilitychange', onBackupVis);
        addCleanup(() => {
          clearTimeout(pickRefreshTimer);
          document.removeEventListener('visibilitychange', onBackupVis);
        });
        loadBackupUi();

        addNavRow(bkCard, STR.set.exportRow, STR.set.exportRowSub, async () => {
          const res = await store.exportFile();
          if (res && (res.blob || typeof res === 'string' || res instanceof Blob)) {
            const blob = res.blob || (res instanceof Blob ? res : new Blob([res], { type: 'application/json' }));
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = (res && res.filename) || 'tsunagu-cal-backup.json';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
          note(STR.set.exportDone);
        });

        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = 'application/json,.json';
        fileInput.hidden = true;
        // 読み込みは家族の新しい変更も巻き戻すので、選んだ後に確認を出す
        const importConfirm = el('div', 'owner-confirm-card import-confirm');
        importConfirm.hidden = true;
        const closeImportConfirm = () => {
          importConfirm.hidden = true;
          importConfirm.textContent = '';
        };
        const importNow = async (file) => {
          try {
            clippedRow.hidden = true;
            const result = await store.importFile(file);
            note(STR.set.importDone);
            if (result && result.clipped >= 1) {
              clippedText.textContent = STR.set.importClipped(result.clipped);
              clippedRow.hidden = false;
            }
            await refresh();
          } catch (_) {
            note(STR.set.importErr);
          }
        };
        fileInput.onchange = () => {
          const file = fileInput.files && fileInput.files[0];
          fileInput.value = '';
          if (!file) return;
          closeImportConfirm();
          importConfirm.appendChild(el('p', 'owner-confirm-msg', STR.set.importConfirmMsg));
          const okBtn = el('button', 'kit-btn primary', STR.set.importConfirmBtn);
          okBtn.type = 'button';
          okBtn.onclick = () => { closeImportConfirm(); return importNow(file); };
          const cancelBtn = el('button', 'kit-btn ghost', STR.cancel);
          cancelBtn.type = 'button';
          cancelBtn.onclick = closeImportConfirm;
          importConfirm.appendChild(okBtn);
          importConfirm.appendChild(cancelBtn);
          importConfirm.hidden = false;
          try { importConfirm.scrollIntoView({ block: 'nearest' }); } catch (_) {}
        };
        wrap.appendChild(fileInput);
        addNavRow(bkCard, STR.set.importRow, STR.set.importRowSub, () => fileInput.click());
        const clippedRow = el('div', 'kit-row import-clipped');
        const clippedText = el('span', 'kit-row-label', '');
        clippedRow.appendChild(clippedText);
        clippedRow.hidden = true;
        clippedRow.setAttribute('role', 'status');
        bkCard.appendChild(clippedRow);
        wrap.appendChild(bkCard);
        wrap.appendChild(importConfirm);

        // ---- セクション5: アプリ情報（画面の決まり 共通仕様） ----
        wrap.appendChild(el('div', 'kit-sec', STR.set.secApp));
        const appCard = el('div', 'kit-card');

        const appNameRow = el('div', 'kit-row app-about-row');
        const appNameMain = el('div', 'kit-row-main');
        appNameMain.appendChild(el('span', 'kit-row-label', STR.appFullName));
        appNameMain.appendChild(el('span', 'kit-row-sub', STR.appNameReading));
        appNameRow.appendChild(appNameMain);
        appCard.appendChild(appNameRow);

        const verRow = el('div', 'kit-row');
        verRow.appendChild(el('span', 'kit-row-label', STR.set.versionLabel));
        const verVal = el('span', 'kit-row-val', STR.appVersionFallback);
        verRow.appendChild(verVal);
        appCard.appendChild(verRow);
        // Android のアプリとのつながり（store.js が受けた相手）。つながらない時に、何が届いているかを見る
        const link = window.__tsunaguBridge;
        if (link && (link.origin || link.refused)) {
          const linkRow = el('div', 'kit-row');
          const linkMain = el('div', 'kit-row-main');
          linkMain.appendChild(el('span', 'kit-row-label', STR.set.appLinkRow));
          linkMain.appendChild(el('span', 'kit-row-sub', link.origin || STR.set.appLinkRefused(link.refused)));
          linkRow.appendChild(linkMain);
          appCard.appendChild(linkRow);
        }
        if (typeof store.appInfo === 'function') {
          store.appInfo().then((info) => {
            if (info && info.version) {
              verVal.textContent = info.buildDate ? `${info.version}（${info.buildDate}）` : info.version;
            }
          }).catch(() => {});
        }

        const updRow = el('div', 'kit-row');
        const updBtn = el('button', 'kit-btn', STR.set.checkUpdate);
        updBtn.type = 'button';
        updBtn.onclick = async () => {
          updBtn.textContent = STR.set.checkUpdateChecking;
          updBtn.disabled = true;
          try {
            if (typeof store.checkUpdate === 'function') {
              const res = await store.checkUpdate();
              if (res && res.hasUpdate) {
                note(STR.set.checkUpdateAvailable(res.latest || ''));
                if (res.url) window.open(res.url, '_blank', 'noopener');
              } else {
                note(STR.set.checkUpdateLatest);
              }
            } else {
              note(STR.set.checkUpdateLatest);
            }
          } catch (_) {
            note(STR.set.checkUpdateLatest);
          } finally {
            updBtn.textContent = STR.set.checkUpdate;
            updBtn.disabled = false;
          }
        };
        updRow.appendChild(updBtn);
        appCard.appendChild(updRow);

        // 不具合・ご要望: GitHub の新しい issue の画面を、版と端末の種類を書き入れた形で開く（送るには GitHub のアカウントが要る・2026-12-21）
        addNavRow(appCard, STR.set.feedbackRow, STR.set.feedbackRowSub, async () => {
          let ver = STR.appVersionFallback;
          try { const info = typeof store.appInfo === 'function' ? await store.appInfo() : null; if (info && info.version) ver = info.version; } catch (_) { /* 版が分からなくても開く */ }
          const body = STR.set.feedbackBody(ver, navigator.userAgent || '');
          const url = FEEDBACK_ISSUE_URL + '?title=' + encodeURIComponent(STR.set.feedbackTitle) + '&body=' + encodeURIComponent(body);
          window.open(url, '_blank', 'noopener');
        });

        const autoUpd = localStorage.getItem(AUTO_UPDATE_KEY) !== '0';
        appCard.appendChild(makeSwitchRow({
          label: STR.set.autoCheckUpdate,
          sub: STR.set.autoCheckUpdateSub,
          checked: autoUpd,
          onChange: (v) => { localStorage.setItem(AUTO_UPDATE_KEY, v ? '1' : '0'); },
        }).row);

        const licRow = el('div', 'kit-row');
        const licMain = el('div', 'kit-row-main');
        licMain.appendChild(el('span', 'kit-row-label', STR.set.licenseRow));
        licMain.appendChild(el('span', 'kit-row-sub', STR.set.licenseSub));
        licMain.appendChild(el('span', 'kit-row-sub', STR.set.privacyNote));
        licRow.appendChild(licMain);
        appCard.appendChild(licRow);

        wrap.appendChild(appCard);
        body.appendChild(wrap);
      },
    });
  }

  // ---- 設定子ページ: 文字の大きさ ----
  function pushTextScaleSubpage() {
    push({
      kind: 'settings-sub',
      title: STR.set.textScaleTitle,
      render(body) {
        const { settings } = getState();
        const scaleState = resolveTextScale(settings);
        const wrap = el('div', 'kit-set-wrap');

        // 上部: 見出し・日付・予定の見本
        wrap.appendChild(el('div', 'kit-sec', STR.set.textScalePreviewSec));
        const previewCard = el('div', 'kit-card text-scale-preview');

        // 見出しの見本行
        const headRow = el('div', 'kit-row ts-prev-row');
        headRow.appendChild(el('span', 'ts-prev-tag', STR.set.textScaleShortHead));
        const headSample = el('div', 'ts-prev-sample ts-prev-head');
        headSample.appendChild(el('span', 'ts-prev-month', STR.set.textScalePreviewMonth));
        const dowSample = el('span', 'ts-prev-dow');
        STR.dow.forEach((d, idx) => {
          dowSample.appendChild(el('span', idx === 0 ? 'sun' : idx === 6 ? 'sat' : '', d));
        });
        headSample.appendChild(dowSample);
        headRow.appendChild(headSample);
        previewCard.appendChild(headRow);

        // 日付の見本行
        const dateRow = el('div', 'kit-row ts-prev-row');
        dateRow.appendChild(el('span', 'ts-prev-tag', STR.set.textScaleShortDate));
        const dateSample = el('div', 'ts-prev-sample ts-prev-date');
        dateSample.appendChild(el('span', 'ts-prev-daynum', STR.set.textScalePreviewDay));
        dateSample.appendChild(el('span', 'ts-prev-rokuyo', STR.set.textScalePreviewRokuyo));
        dateSample.appendChild(el('span', 'ts-prev-holiday', STR.set.textScalePreviewHoliday));
        dateRow.appendChild(dateSample);
        previewCard.appendChild(dateRow);

        // 予定の見本行
        const evRow = el('div', 'kit-row ts-prev-row');
        evRow.appendChild(el('span', 'ts-prev-tag', STR.set.textScaleShortEvent));
        const evSample = el('div', 'ts-prev-sample ts-prev-event');
        const chip1 = el('span', 'ts-prev-chip', STR.set.textScalePreviewEvent1);
        chip1.style.setProperty('--ec', '#2f6db5');
        const chip2 = el('span', 'ts-prev-chip', STR.set.textScalePreviewEvent2);
        chip2.style.setProperty('--ec', '#b4472f');
        evSample.appendChild(chip1);
        evSample.appendChild(chip2);
        evRow.appendChild(evSample);
        previewCard.appendChild(evRow);

        wrap.appendChild(previewCard);

        // スライダー3本
        wrap.appendChild(el('div', 'kit-sec', STR.set.textScaleSlidersSec));
        const slidersCard = el('div', 'kit-card');
        const sliderRefs = {};
        const resetBtn = el('button', 'kit-btn text-scale-reset-btn', STR.set.textScaleReset);
        resetBtn.type = 'button';

        function syncResetBtn() {
          resetBtn.disabled = scaleState.head === 100 && scaleState.date === 100 && scaleState.event === 100;
        }

        async function commitScale() {
          const next = Object.assign({}, scaleState);
          const curState = getState();
          if (curState && curState.settings) {
            curState.settings = Object.assign({}, curState.settings, { textScale: next });
          }
          await store.setSettings({ textScale: next });
          await refresh();
        }

        [
          { key: 'head', label: STR.set.textScaleHead, sub: STR.set.textScaleHeadSub },
          { key: 'date', label: STR.set.textScaleDate, sub: STR.set.textScaleDateSub },
          { key: 'event', label: STR.set.textScaleEvent, sub: STR.set.textScaleEventSub },
        ].forEach(({ key, label, sub }) => {
          const row = el('div', 'kit-row kit-row-range');
          const main = el('div', 'kit-row-main');
          main.appendChild(el('span', 'kit-row-label', label));
          main.appendChild(el('span', 'kit-row-sub', sub));
          const valEl = el('span', 'kit-range-val', textScaleLabel(scaleState[key]));
          valEl.dataset.scaleVal = key;

          const slider = document.createElement('input');
          slider.type = 'range';
          slider.className = 'kit-range';
          slider.min = String(TEXT_SCALE_MIN);
          slider.max = String(TEXT_SCALE_MAX);
          slider.step = String(TEXT_SCALE_STEP);
          slider.value = String(scaleState[key]);
          slider.dataset.scaleKey = key;
          slider.setAttribute('aria-label', label);

          slider.addEventListener('input', () => {
            const nextVal = clampTextScale(slider.value, 100);
            scaleState[key] = nextVal;
            valEl.textContent = textScaleLabel(nextVal);
            syncResetBtn();
            if (typeof onPreviewTextScale === 'function') {
              onPreviewTextScale(Object.assign({}, scaleState));
            }
          });

          slider.addEventListener('change', async () => {
            const nextVal = clampTextScale(slider.value, 100);
            scaleState[key] = nextVal;
            valEl.textContent = textScaleLabel(nextVal);
            syncResetBtn();
            await commitScale();
          });

          sliderRefs[key] = { slider, valEl };
          row.appendChild(main);
          row.appendChild(valEl);
          row.appendChild(slider);
          slidersCard.appendChild(row);
        });

        wrap.appendChild(slidersCard);

        const foot = el('div', 'text-scale-foot');
        foot.appendChild(el('p', 'kit-row-sub text-scale-note', STR.set.textScaleDeviceNote));
        resetBtn.onclick = async () => {
          scaleState.head = 100;
          scaleState.date = 100;
          scaleState.event = 100;
          Object.keys(sliderRefs).forEach((k) => {
            sliderRefs[k].slider.value = '100';
            sliderRefs[k].valEl.textContent = textScaleLabel(100);
          });
          syncResetBtn();
          if (typeof onPreviewTextScale === 'function') {
            onPreviewTextScale(Object.assign({}, scaleState));
          }
          await commitScale();
          note(STR.set.textScaleResetDone);
        };
        syncResetBtn();
        foot.appendChild(resetBtn);
        wrap.appendChild(foot);

        body.appendChild(wrap);
      },
    });
  }

  // ---- 設定子ページ: 家族メンバーと端末 ----
  function pushFamilySubpage() {
    let afterLostInfo = null;

    push({
      kind: 'settings-sub',
      isFamilySubpage: true,
      title: STR.set.familyRow,
      render(body) {
        let alive = true;
        addCleanup(() => { alive = false; });
        const { members, devices, byId, syncStatus } = getState();
        const wrap = el('div', 'kit-set-wrap');

        // なくした・盗まれた端末を外した直後の「家族を作り直す」おすすめ案内
        if (afterLostInfo) {
          const lostCard = el('div', 'lost-after-card');
          const head = el('div', 'join-warn-head');
          head.appendChild(iconEl('warn', 20));
          head.appendChild(el('span', '', STR.set.deviceLostAfterMsg));
          lostCard.appendChild(head);
          const acts = el('div', 'device-remove-actions');
          const laterBtn = el('button', 'kit-btn', STR.set.deviceLostAfterLater);
          laterBtn.type = 'button';
          laterBtn.onclick = () => {
            afterLostInfo = null;
            lostCard.remove();
          };
          const recBtn = el('button', 'kit-btn primary', STR.set.deviceLostAfterRecreate);
          recBtn.type = 'button';
          recBtn.onclick = () => {
            const lostList = afterLostInfo ? afterLostInfo.removedDevices : [];
            pushRecreateSubpage({
              preselectedLost: lostList,
              onRecreated: () => { afterLostInfo = null; },
            });
          };
          acts.appendChild(laterBtn);
          acts.appendChild(recBtn);
          lostCard.appendChild(acts);
          wrap.appendChild(lostCard);
        }

        // 同期の状態（familyClosed / maybeStranded / heldCount をリアルタイム表示）
        wrap.appendChild(el('div', 'kit-sec', STR.set.syncStatusHeading));
        const syncCard = el('div', 'kit-card');
        const syncRow = el('div', 'kit-row sync-card-row');
        const dotEl = el('span', 'sync-dot');
        const syncMain = el('div', 'kit-row-main');
        const syncTextEl = el('span', 'kit-row-label', '');
        syncMain.appendChild(syncTextEl);
        const heldEl = el('span', 'kit-row-sub sync-held-note', '');
        syncMain.appendChild(heldEl);
        const syncActionWrap = el('div', 'sync-card-action');
        syncActionWrap.hidden = true;
        const syncRejoinBtn = el('button', 'kit-btn primary', STR.sync.rejoinBtn);
        syncRejoinBtn.type = 'button';
        syncRejoinBtn.onclick = () => pushRejoinSubpage();
        syncActionWrap.appendChild(syncRejoinBtn);
        syncMain.appendChild(syncActionWrap);
        syncRow.appendChild(dotEl);
        syncRow.appendChild(syncMain);
        syncCard.appendChild(syncRow);
        wrap.appendChild(syncCard);

        function applyFamilySync(ss) {
          const cur = ss || {};
          if (cur.familyClosed || cur.removedSelf) {
            dotEl.className = 'sync-dot offline';
            syncTextEl.textContent = cur.familyClosed ? STR.sync.familyClosedFull(cur.familyClosed.byName) : STR.sync.removedSelf;
            syncTextEl.className = 'kit-row-label is-warn';
            syncActionWrap.hidden = false;
          } else if (cur.maybeStranded) {
            dotEl.className = 'sync-dot sending';
            syncTextEl.textContent = STR.sync.maybeStranded;
            syncTextEl.className = 'kit-row-label';
            syncActionWrap.hidden = false;
          } else {
            const p = syncStatusPresentation(cur);
            dotEl.className = p.dotClass;
            syncTextEl.textContent = p.text;
            syncTextEl.className = 'kit-row-label' + (p.isWarn ? ' is-warn' : '');
            syncActionWrap.hidden = p.action !== 'rejoin';
          }
          if (cur.heldCount >= 1) {
            heldEl.textContent = STR.sync.heldNotice(cur.heldCount);
            heldEl.hidden = false;
          } else {
            heldEl.hidden = true;
          }
        }
        applyFamilySync(syncStatus);

        const helperHost = el('div', 'family-helper-host');
        function paintFamilyHelper() {
          helperHost.textContent = '';
          if (!helperApi || helperApi.isMobile) return;
          const hs = helperApi.getState();
          if (!hs.justConnected && !(hs.status && hs.status.needed)) return;
          helperHost.appendChild(el('div', 'kit-sec', STR.helper.secHeading));
          const hCard = buildHelperGuideCard({
            status: hs.status,
            checking: hs.checking,
            justConnected: hs.justConnected,
            downloadStarted: hs.downloadStarted,
            showLater: false,
            onDownload: () => helperApi.startDownload(),
            onRecheck: () => helperApi.check({ recheck: true }),
            onCloseConnected: () => helperApi.dismissConnected(),
          });
          if (hCard) helperHost.appendChild(hCard);
        }
        paintFamilyHelper();
        helperSyncHandler = paintFamilyHelper;
        addCleanup(() => { if (helperSyncHandler === paintFamilyHelper) helperSyncHandler = null; });
        if (helperApi && !helperApi.isMobile) {
          helperApi.check({ recheck: false });
        }
        wrap.appendChild(helperHost);

        if (typeof store.on === 'function') {
          addCleanup(store.on('sync', async (nextSync) => {
            const cur = nextSync || (await store.syncStatus());
            if (!alive) return;
            applyFamilySync(cur);
          }));
        }

        wrap.appendChild(el('div', 'kit-sec', STR.set.membersHeading));
        const mCard = el('div', 'kit-card');
        members.forEach((m) => {
          const btn = el('button', 'kit-row clickable');
          btn.type = 'button';
          const av = el('span', 'avatar', memberShort(m.name));
          av.style.setProperty('--mc', m.color);
          btn.appendChild(av);
          const main = el('span', 'kit-row-main');
          const tags = [m.isMe ? STR.set.memberMeBadge : null, !m.hasDevice ? STR.set.memberNoDevice : null, m.birthday ? `誕生日 ${m.birthday}` : null].filter(Boolean).join(' ・ ');
          main.appendChild(el('span', 'kit-row-label', m.name));
          if (tags) main.appendChild(el('span', 'kit-row-sub', tags));
          btn.appendChild(main);
          btn.appendChild(el('span', 'kit-chev', '›'));
          btn.onclick = () => pushMemberEditor(m);
          mCard.appendChild(btn);
        });

        const addRow = el('button', 'kit-row clickable');
        addRow.type = 'button';
        const addMain = el('span', 'kit-row-main');
        const addLbl = el('span', 'kit-row-label', `＋ ${STR.set.memberAdd}`);
        addLbl.style.color = 'var(--accent-text)';
        addMain.appendChild(addLbl);
        addMain.appendChild(el('span', 'kit-row-sub', STR.set.memberAddSub));
        addRow.appendChild(addMain);
        addRow.onclick = () => pushMemberEditor(null);
        mCard.appendChild(addRow);
        wrap.appendChild(mCard);

        // 接続されている端末
        wrap.appendChild(el('div', 'kit-sec', STR.set.devicesHeading));
        const dCard = el('div', 'kit-card');
        const devById = {};
        devices.forEach((x) => { devById[x.id] = x; });
        let openConfirmId = null;
        let closeThisRename = null;
        const confirmClosers = {};

        devices.forEach((d) => {
          const entry = el('div', 'device-entry');
          const row = el('div', 'kit-row');
          row.appendChild(iconEl(d.kind === 'pc' ? 'pc' : 'phone', 20));
          const main = el('div', 'kit-row-main');
          const owner = byId[d.memberId] ? byId[d.memberId].name : '';
          const kindLbl = d.kind === 'pc' ? STR.set.deviceKindPc : STR.set.deviceKindAndroid;
          main.appendChild(el('span', 'kit-row-label', d.name));
          main.appendChild(el('span', 'kit-row-sub', [owner, kindLbl, d.isThis ? STR.set.deviceThis : STR.set.deviceLastSeen(formatRelativeTime(d.lastSeen))].filter(Boolean).join(' ・ ')));
          if (d.silentDays) { // 90 日以上（自動では外さない・外すかは人が決める）
            const silent = el('span', 'kit-row-sub device-silent-note', STR.set.deviceSilent(d.silentDays));
            silent.style.color = 'var(--bad-text)';
            main.appendChild(silent);
          }
          if (d.invitedBy != null) {
            const inviter = devById[d.invitedBy];
            const inviterName = (inviter && inviter.name) || STR.set.deviceUnknownInviter;
            const dateText = formatDateFullJp(d.invitedAt);
            main.appendChild(el('span', 'kit-row-sub device-invited-meta', STR.set.deviceInvitedBy(inviterName, dateText)));
          }
          if (!d.isThis) {
            main.appendChild(el('span', 'kit-row-sub device-rename-other-note', STR.set.deviceRenameOtherNote));
          }
          row.appendChild(main);
          entry.appendChild(row);

          if (d.isThis) {
            row.classList.add('device-this-row');
            const actWrap = el('div', 'device-this-actions');
            const renameBtn = el('button', 'kit-btn device-rename-btn', STR.set.deviceRenameBtn);
            renameBtn.type = 'button';
            const ownerBtn = el('button', 'kit-btn device-owner-btn', STR.set.deviceChangeOwnerBtn);
            ownerBtn.type = 'button';
            ownerBtn.onclick = () => pushChangeOwnerSubpage(d);
            actWrap.appendChild(renameBtn);
            actWrap.appendChild(ownerBtn);
            row.appendChild(actWrap);

            const renameBox = el('div', 'device-rename-box');
            renameBox.hidden = true;
            entry.appendChild(renameBox);

            const closeRename = () => {
              renameBox.hidden = true;
              renameBox.textContent = '';
              renameBtn.hidden = false;
            };
            closeThisRename = closeRename;

            renameBtn.onclick = () => {
              if (openConfirmId && confirmClosers[openConfirmId]) {
                confirmClosers[openConfirmId]();
              }
              renameBtn.hidden = true;
              renameBox.textContent = '';

              const inputId = `device-rename-input-${d.id}`;
              const head = el('div', 'device-rename-head');
              const lbl = document.createElement('label');
              lbl.className = 'form-label';
              lbl.htmlFor = inputId;
              lbl.textContent = STR.set.deviceRenameLabel;
              const countEl = el('span', 'device-rename-count', '');
              head.appendChild(lbl);
              head.appendChild(countEl);
              renameBox.appendChild(head);

              const inp = document.createElement('input');
              inp.id = inputId;
              inp.type = 'text';
              inp.className = 'kit-input device-rename-input';
              inp.maxLength = 40;
              inp.value = d.name || '';
              inp.placeholder = STR.set.deviceRenamePlaceholder;
              renameBox.appendChild(inp);

              const errEl = el('div', 'form-err');
              errEl.hidden = true;
              renameBox.appendChild(errEl);

              const syncCount = () => {
                const len = Array.from(inp.value).length;
                countEl.textContent = STR.set.deviceRenameCounter(len, 40);
                countEl.classList.toggle('is-over', len > 40);
              };
              syncCount();
              inp.addEventListener('input', () => {
                syncCount();
                errEl.hidden = true;
              });

              const rActs = el('div', 'device-rename-actions');
              const saveBtn = el('button', 'kit-btn primary', STR.save);
              saveBtn.type = 'button';
              const cancelBtn = el('button', 'kit-btn', STR.set.deviceRenameCancel);
              cancelBtn.type = 'button';
              rActs.appendChild(saveBtn);
              rActs.appendChild(cancelBtn);
              renameBox.appendChild(rActs);

              let saving = false;
              async function submitRename() {
                if (saving) return;
                if (typeof store.renameDevice !== 'function') {
                  errEl.textContent = STR.set.deviceRenameUnavailable;
                  errEl.hidden = false;
                  return;
                }
                saving = true;
                saveBtn.disabled = true;
                cancelBtn.disabled = true;
                errEl.hidden = true;
                const trimmedNext = inp.value.trim();
                const changed = trimmedNext !== d.name;
                try {
                  await store.renameDevice(inp.value);
                  if (changed) note(STR.set.deviceRenameDone);
                  await refresh();
                  if (alive) renderCurrent(null);
                } catch (err) {
                  errEl.textContent = (err && err.message) || STR.set.deviceRenameErr;
                  errEl.hidden = false;
                  saving = false;
                  saveBtn.disabled = false;
                  cancelBtn.disabled = false;
                  try { inp.focus(); } catch (_) {}
                }
              }

              saveBtn.onclick = submitRename;
              cancelBtn.onclick = closeRename;
              inp.addEventListener('keydown', (e) => {
                if (e.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submitRename();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  closeRename();
                }
              });

              renameBox.hidden = false;
              try {
                inp.focus();
                renameBox.scrollIntoView({ block: 'nearest' });
              } catch (_) {}
            };
          } else {
            const rmBtn = el('button', 'kit-btn danger-sm', STR.remove);
            rmBtn.type = 'button';
            row.appendChild(rmBtn);

            const confirmBox = el('div', 'device-remove-confirm');
            confirmBox.hidden = true;
            entry.appendChild(confirmBox);

            let openedAt = 0;
            const closeThisConfirm = () => {
              confirmBox.hidden = true;
              confirmBox.textContent = '';
              rmBtn.hidden = false;
              if (openConfirmId === d.id) openConfirmId = null;
            };
            confirmClosers[d.id] = closeThisConfirm;

            rmBtn.onclick = () => {
              if (closeThisRename) closeThisRename();
              if (openConfirmId && openConfirmId !== d.id && confirmClosers[openConfirmId]) {
                confirmClosers[openConfirmId]();
              }
              openConfirmId = d.id;
              openedAt = Date.now();
              rmBtn.hidden = true;
              confirmBox.textContent = '';

              confirmBox.appendChild(el('p', 'device-remove-question', STR.set.deviceRemoveQuestion));

              const invitedChildren = devices.filter((x) => x.invitedBy === d.id && !x.isThis && x.id !== d.id);
              const selectedChildren = new Set();

              const atHandBtn = el('button', 'kit-btn', STR.set.deviceRemoveAtHandBtn);
              atHandBtn.type = 'button';
              const lostBtn = el('button', 'kit-btn danger-sm kit-armed', STR.set.deviceRemoveLostBtn);
              lostBtn.type = 'button';

              function refreshChoiceLabels() {
                const count = 1 + selectedChildren.size;
                atHandBtn.textContent = count > 1 ? STR.set.deviceRemoveAtHandMultiBtn(count) : STR.set.deviceRemoveAtHandBtn;
                lostBtn.textContent = count > 1 ? STR.set.deviceRemoveLostMultiBtn(count) : STR.set.deviceRemoveLostBtn;
              }

              if (invitedChildren.length > 0) {
                const childWrap = el('div', 'device-invite-children');
                childWrap.appendChild(el('div', 'device-invite-children-title', STR.set.deviceInvitedChildrenHeading));
                invitedChildren.forEach((child) => {
                  const lbl = document.createElement('label');
                  lbl.className = 'device-invite-child-row';
                  const cb = document.createElement('input');
                  cb.type = 'checkbox';
                  cb.checked = false;
                  const childOwner = byId[child.memberId] ? byId[child.memberId].name : '';
                  const childDate = STR.set.deviceInvitedChildDate(formatDateFullJp(child.invitedAt));
                  const info = el('span', 'device-invite-child-info');
                  info.appendChild(el('span', 'device-invite-child-name', child.name));
                  info.appendChild(el('span', 'kit-row-sub', [childOwner, childDate].filter(Boolean).join(' ・ ')));
                  const tag = el('span', 'device-invite-child-tag', STR.set.deviceRemoveTogether);
                  cb.addEventListener('change', () => {
                    if (cb.checked) selectedChildren.add(child.id);
                    else selectedChildren.delete(child.id);
                    refreshChoiceLabels();
                  });
                  lbl.appendChild(cb);
                  lbl.appendChild(info);
                  lbl.appendChild(tag);
                  childWrap.appendChild(lbl);
                });
                confirmBox.appendChild(childWrap);
              }

              const choices = el('div', 'device-remove-choices');
              const cancelBtn = el('button', 'kit-btn ghost', STR.cancel);
              cancelBtn.type = 'button';
              cancelBtn.onclick = closeThisConfirm;

              async function executeRemove(isLost) {
                if (Date.now() - openedAt < 400) return;
                cancelBtn.disabled = true;
                atHandBtn.disabled = true;
                lostBtn.disabled = true;
                const targets = [d.id, ...Array.from(selectedChildren)];
                const removedDevices = targets.map((tid) => {
                  const dev = devById[tid];
                  return {
                    id: tid,
                    name: dev ? dev.name : tid,
                    owner: dev && byId[dev.memberId] ? byId[dev.memberId].name : '',
                  };
                });
                try {
                  for (const tid of targets) {
                    await store.removeDevice(tid);
                  }
                  if (isLost) {
                    afterLostInfo = { removedDevices };
                  }
                  note(targets.length > 1 ? STR.set.devicesRemovedCount(targets.length) : STR.set.deviceRemoved);
                } catch (err) {
                  note((err && err.message) || STR.set.deviceRemoveErr);
                } finally {
                  await refresh();
                  renderCurrent(null);
                }
              }

              atHandBtn.onclick = () => executeRemove(false);
              lostBtn.onclick = () => executeRemove(true);

              choices.appendChild(atHandBtn);
              choices.appendChild(lostBtn);
              choices.appendChild(cancelBtn);
              confirmBox.appendChild(choices);
              confirmBox.hidden = false;
              try {
                confirmBox.scrollIntoView({ block: 'nearest' });
              } catch (_) {}
            };
          }
          dCard.appendChild(entry);
        });
        wrap.appendChild(dCard);
        body.appendChild(wrap);
      },
    });
  }

  // ---- 設定子ページ: メンバー編集・追加（インライン・ダイアログ不使用） ----
  function pushMemberEditor(member) {
    const isNew = !member;
    const f = {
      id: member ? member.id : undefined,
      name: member ? member.name : '',
      color: member ? member.color : STR.palette[2].hex,
      isMe: member ? !!member.isMe : false,
      hasDevice: member ? !!member.hasDevice : false,
      birthday: member && member.birthday ? member.birthday : '',
    };
    push({
      kind: 'settings-sub',
      title: isNew ? STR.set.memberNewTitle : STR.set.memberEditTitle,
      render(body) {
        const wrap = el('div', 'kit-set-wrap form-stack');
        const err = el('div', 'form-err');
        err.hidden = true;
        wrap.appendChild(err);

        const fName = el('label', 'form-field');
        fName.appendChild(el('span', 'form-label', STR.setup.profileName));
        const inName = el('input', 'kit-input');
        inName.type = 'text';
        inName.value = f.name;
        inName.maxLength = 100;
        inName.oninput = () => { f.name = inName.value; };
        fName.appendChild(inName);
        wrap.appendChild(fName);

        const fColor = el('div', 'form-field');
        fColor.appendChild(el('span', 'form-label', STR.setup.profileColor));
        const grid = el('div', 'color-grid');
        STR.palette.forEach((p) => {
          const b = el('button', 'color-swatch-btn' + (f.color === p.hex ? ' on' : ''), p.name);
          b.type = 'button';
          b.style.background = p.hex;
          b.onclick = () => {
            f.color = p.hex;
            grid.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
            b.classList.add('on');
          };
          grid.appendChild(b);
        });
        fColor.appendChild(grid);
        wrap.appendChild(fColor);

        const fBd = el('label', 'form-field');
        fBd.appendChild(el('span', 'form-label', STR.set.memberBirthday));
        const inBd = el('input', 'kit-input');
        inBd.type = 'date';
        inBd.value = f.birthday;
        inBd.onchange = () => { f.birthday = inBd.value; };
        fBd.appendChild(inBd);
        wrap.appendChild(fBd);

        const saveBtn = el('button', 'kit-btn primary', STR.save);
        saveBtn.type = 'button';
        saveBtn.onclick = async () => {
          if (!f.name.trim()) {
            err.textContent = STR.setup.profileErrName;
            err.hidden = false;
            return;
          }
          try {
            await store.saveMember({
              id: f.id,
              name: f.name.trim(),
              color: f.color,
              isMe: f.isMe,
              hasDevice: f.hasDevice,
              birthday: f.birthday || null,
            });
          } catch (e) {
            err.textContent = (e && e.message) || STR.errSaveGeneric;
            err.hidden = false;
            try { err.scrollIntoView({ block: 'nearest' }); } catch (_) {}
            return;
          }
          note(STR.set.memberSaved);
          await refresh();
          back();
        };
        wrap.appendChild(saveBtn);

        if (!isNew && member && !member.isMe && typeof store.removeMember === 'function') {
          if (!member.hasDevice) {
            const rmActs = el('div', 'detail-actions');
            const rmBtn = el('button', 'kit-btn danger-sm', STR.set.memberRemove);
            rmBtn.type = 'button';
            twoPress(rmBtn, STR.set.memberRemoveArmed, async () => {
              try {
                await store.removeMember(member.id);
                note(STR.set.memberRemoved);
                await refresh();
                back();
              } catch (err) {
                note((err && err.message) || STR.set.memberRemoveErr);
              }
            });
            rmActs.appendChild(rmBtn);
            wrap.appendChild(rmActs);
          } else {
            wrap.appendChild(el('p', 'kit-row-sub', STR.set.memberRemoveNeedDevice));
          }
        }

        body.appendChild(wrap);
      },
    });
  }

  // ---- 設定子ページ: この端末の持ち主を変える（版4 setMe） ----
  function pushChangeOwnerSubpage(thisDevice) {
    let selectedId = null;
    let busy = false;
    let armedReset = null;

    push({
      kind: 'settings-sub',
      title: STR.set.changeOwnerTitle,
      render(body) {
        const { members, byId } = getState();
        const wrap = el('div', 'kit-set-wrap form-stack');
        addCleanup(() => {
          if (armedReset) {
            armedReset.reset();
            armedReset = null;
          }
        });

        const currentOwner = (thisDevice && byId[thisDevice.memberId])
          || members.find((m) => m.isMe)
          || null;
        const devName = (thisDevice && thisDevice.name) || STR.set.deviceThis;

        const infoCard = el('div', 'kit-card');
        const infoRow = el('div', 'kit-row');
        const infoMain = el('div', 'kit-row-main');
        infoMain.appendChild(el('span', 'kit-row-label', STR.set.changeOwnerCurrent(currentOwner ? currentOwner.name : '', devName)));
        infoMain.appendChild(el('span', 'kit-row-sub', STR.set.changeOwnerNote));
        infoRow.appendChild(infoMain);
        infoCard.appendChild(infoRow);
        wrap.appendChild(infoCard);

        wrap.appendChild(el('div', 'kit-sec', STR.set.changeOwnerMembersHeading));
        const listCard = el('div', 'kit-card');
        listCard.setAttribute('role', 'radiogroup');
        listCard.setAttribute('aria-label', STR.set.changeOwnerMembersHeading);

        const optionBtns = [];
        const candidates = members.filter((m) => !m.isMe);
        const confirmHost = el('div', 'owner-confirm-host');
        confirmHost.hidden = true;

        function renderConfirm() {
          if (armedReset) {
            armedReset.reset();
            armedReset = null;
          }
          confirmHost.textContent = '';
          const target = members.find((m) => m.id === selectedId && !m.isMe);
          if (!target) {
            confirmHost.hidden = true;
            return;
          }
          confirmHost.hidden = false;
          const card = el('div', 'owner-confirm-card');
          card.appendChild(el('p', 'owner-confirm-msg', STR.set.changeOwnerConfirmMsg(target.name)));
          const btn = el('button', 'kit-btn primary', STR.set.changeOwnerBtn(target.name));
          btn.type = 'button';
          armedReset = twoPress(btn, STR.set.changeOwnerBtnArmed(target.name), async () => {
            if (busy) return;
            if (typeof store.setMe !== 'function') {
              note(STR.set.changeOwnerErr);
              return;
            }
            busy = true;
            btn.disabled = true;
            try {
              await store.setMe(target.id);
              note(STR.set.changeOwnerDone(target.name));
              await refresh();
              back();
            } catch (err) {
              note((err && err.message) || STR.set.changeOwnerErr);
              busy = false;
              btn.disabled = false;
            }
          });
          card.appendChild(btn);
          confirmHost.appendChild(card);
        }

        members.forEach((m) => {
          if (m.isMe) {
            const curRow = el('div', 'kit-row owner-option is-current');
            curRow.setAttribute('aria-disabled', 'true');
            const av = el('span', 'avatar', memberShort(m.name));
            av.style.setProperty('--mc', m.color);
            curRow.appendChild(av);
            const main = el('div', 'kit-row-main');
            main.appendChild(el('span', 'kit-row-label', m.name));
            main.appendChild(el('span', 'kit-row-sub', STR.set.changeOwnerCurrentTag));
            curRow.appendChild(main);
            listCard.appendChild(curRow);
            return;
          }

          const btn = el('button', 'kit-row clickable owner-option');
          btn.type = 'button';
          btn.setAttribute('role', 'radio');
          btn.setAttribute('aria-checked', 'false');
          const radio = el('span', 'owner-radio');
          radio.setAttribute('aria-hidden', 'true');
          btn.appendChild(radio);
          const av = el('span', 'avatar', memberShort(m.name));
          av.style.setProperty('--mc', m.color);
          btn.appendChild(av);
          const main = el('span', 'kit-row-main');
          main.appendChild(el('span', 'kit-row-label', m.name));
          main.appendChild(el('span', 'kit-row-sub', m.hasDevice ? STR.set.changeOwnerHasDeviceTag : STR.set.memberNoDevice));
          btn.appendChild(main);

          btn.onclick = () => {
            if (busy) return;
            selectedId = m.id;
            optionBtns.forEach(({ el: optEl, id }) => {
              const on = id === selectedId;
              optEl.classList.toggle('is-selected', on);
              optEl.setAttribute('aria-checked', on ? 'true' : 'false');
            });
            renderConfirm();
          };
          optionBtns.push({ el: btn, id: m.id });
          listCard.appendChild(btn);
        });

        if (candidates.length === 0) {
          const emptyRow = el('div', 'kit-row');
          emptyRow.appendChild(el('span', 'kit-row-sub', STR.set.changeOwnerEmpty));
          listCard.appendChild(emptyRow);
        }

        wrap.appendChild(listCard);
        wrap.appendChild(confirmHost);
        body.appendChild(wrap);
      },
    });
  }

  // ---- 設定子ページ: メンバーを招待（QR コード・版6対応） ----
  function pushInviteSubpage() {
    let inv = null;
    let pendingJoins = [];
    let joinOthers = false;
    let joinRefused = null;
    let familyClosed = null;
    let maybeStranded = false;
    let accepted = false;
    let inviteErr = '';
    let inviteClosed = false;
    let busy = false;
    let codeDrafts = {};
    let codeFeedback = {};

    push({
      kind: 'settings-sub',
      title: STR.set.inviteRow,
      render(body) {
        let alive = true;
        addCleanup(() => { alive = false; });

        const wrap = el('div', 'kit-set-wrap invite-stack');
        body.appendChild(wrap);

        function paint() {
          if (!alive) return;
          renderInviteContent({
            container: wrap,
            invite: inv,
            pendingJoins,
            joinOthers,
            joinRefused,
            familyClosed,
            maybeStranded,
            accepted,
            inviteErr,
            inviteClosed,
            busy,
            codeDrafts,
            codeFeedback,
            qrSize: 220,
            onOpenRejoin: () => pushRejoinSubpage(),
            onReissue: async () => {
              if (busy) return;
              busy = true;
              inviteErr = '';
              paint();
              try {
                inv = await store.createInvite();
                accepted = false;
                inviteClosed = false;
                inviteErr = '';
                codeDrafts = {};
                codeFeedback = {};
                await syncInviteState();
              } catch (err) {
                inv = null;
                accepted = false;
                inviteClosed = false;
                const msg = (err && err.message) || STR.setup.inviteCreateErr;
                inviteErr = msg;
                note(msg);
              } finally {
                busy = false;
                paint();
              }
            },
            onAccept: async (req, digits, inputEl) => {
              if (busy) return;
              busy = true;
              paint();
              let focusInput = false;
              try {
                const res = await store.acceptJoin(req.id, digits);
                if (!alive) return;
                if (res && res.ok === false) {
                  if (res.left === 0) {
                    inv = null;
                    inviteClosed = 'code-failed';
                    delete codeDrafts[req.id];
                    delete codeFeedback[req.id];
                    await syncInviteState();
                  } else {
                    codeFeedback[req.id] = { left: res.left, short: !!res.short };
                    focusInput = true;
                    if (!res.short) await syncInviteState();
                  }
                } else {
                  delete codeDrafts[req.id];
                  delete codeFeedback[req.id];
                  inv = null;
                  inviteClosed = true;
                  inviteErr = '';
                  accepted = true;
                  note(STR.setup.inviteAcceptedToast);
                  await refresh();
                  await syncInviteState();
                }
              } catch (err) {
                note((err && err.message) || STR.setup.inviteActionErr);
                await syncInviteState();
              } finally {
                busy = false;
                paint();
                if (focusInput && inputEl && inputEl.isConnected) {
                  try { inputEl.focus(); } catch (_) {}
                }
              }
            },
            onReject: async (req) => {
              if (busy) return;
              busy = true;
              paint();
              try {
                await store.rejectJoin(req.id);
                delete codeDrafts[req.id];
                delete codeFeedback[req.id];
                inv = null;
                inviteClosed = 'rejected';
                note(STR.setup.inviteRejectedToast);
                await syncInviteState();
              } catch (err) {
                note((err && err.message) || STR.setup.inviteActionErr);
                await syncInviteState();
              } finally {
                busy = false;
                paint();
              }
            },
          });
        }

        async function syncInviteState({ createIfMissing = false } = {}) {
          try {
            const [ss, pj] = await Promise.all([
              typeof store.syncStatus === 'function' ? store.syncStatus() : Promise.resolve({}),
              typeof store.pendingJoins === 'function' ? store.pendingJoins() : Promise.resolve([]),
            ]);
            if (!alive) return;
            joinOthers = !!(ss && ss.joinOthers);
            joinRefused = (ss && ss.joinRefused) || null;
            familyClosed = (ss && ss.familyClosed) || null;
            maybeStranded = !!(ss && ss.maybeStranded);
            pendingJoins = Array.isArray(pj) ? pj : [];
            if (familyClosed) {
              inv = null;
              inviteErr = '';
              inviteClosed = false;
            }
            if (createIfMissing && !familyClosed && !inv && !inviteErr && !inviteClosed && !busy) {
              try {
                inv = await store.createInvite({ reuse: true }); // 画面を開き直しただけなら同じ QR
                inviteErr = '';
              } catch (err) {
                inv = null;
                const msg = (err && err.message) || STR.setup.inviteCreateErr;
                inviteErr = msg;
                note(msg);
              }
            }
          } catch (err) {
            if (!alive) return;
            const msg = (err && err.message) || STR.setup.inviteCreateErr;
            if (!inv) inviteErr = msg;
            note(msg);
          }
          paint();
        }

        if (typeof store.on === 'function') {
          addCleanup(store.on('join', () => { syncInviteState(); }));
          addCleanup(store.on('sync', () => { syncInviteState(); }));
        }

        syncInviteState({ createIfMissing: true });
      },
    });
  }

  // ---- 設定子ページ: グループを作り直す（版4/版6: なくした端末選択 → 2回押し確認 → QR を出し続け受け入れ） ----
  function pushRecreateSubpage({ preselectedLost = [], onRecreated } = {}) {
    let stage = 'confirm'; // 'confirm' | 'invite'
    const preIds = new Set(preselectedLost.map((x) => x.id));
    const selectedLost = new Set(preIds);
    let recreateErr = '';
    let needForce = false;

    let inv = null;
    let pendingJoins = [];
    let joinOthers = false;
    let joinRefused = null;
    let accepted = false;
    let inviteErr = '';
    let inviteClosed = false;
    let busy = false;
    let codeDrafts = {};
    let codeFeedback = {};

    push({
      kind: 'settings-sub',
      title: STR.set.recreateTitle,
      render(body) {
        let alive = true;
        addCleanup(() => { alive = false; });

        const wrap = el('div', 'kit-set-wrap form-stack');
        body.appendChild(wrap);

        if (stage === 'confirm') {
          const { devices, byId } = getState();
          const candidates = [];
          const seenIds = new Set();
          preselectedLost.forEach((p) => {
            if (!p || !p.id || seenIds.has(p.id)) return;
            seenIds.add(p.id);
            candidates.push({ id: p.id, name: p.name || p.id, owner: p.owner || '', preRemoved: true });
          });
          devices.filter((d) => !d.isThis).forEach((d) => {
            if (seenIds.has(d.id)) return;
            seenIds.add(d.id);
            const owner = byId[d.memberId] ? byId[d.memberId].name : '';
            candidates.push({ id: d.id, name: d.name, owner, preRemoved: false });
          });

          const confirmTextEl = el('p', 'device-remove-warn', '');
          // Windows のパソコンは QR コードを読み取れないので、作り直すと入り直せない（新しいグループに残る端末だけ数える）
          const pcWarnEl = el('div', 'join-warn-card recreate-pc-warning');
          const pcWarnHead = el('div', 'join-warn-head');
          pcWarnHead.appendChild(iconEl('warn', 20));
          const pcWarnText = el('span', '', '');
          pcWarnHead.appendChild(pcWarnText);
          pcWarnEl.appendChild(pcWarnHead);
          function refreshPcWarn() {
            const staying = devices.filter((d) => !d.isThis && d.kind !== 'android' && !selectedLost.has(d.id));
            pcWarnEl.hidden = !staying.length;
            pcWarnText.textContent = STR.set.recreatePcWarn(staying.filter((d) => d.kind === 'pc').map((d) => d.name).join('・'));
          }
          function refreshConfirmMsg() {
            refreshPcWarn();
            const names = candidates
              .filter((c) => selectedLost.has(c.id))
              .map((c) => c.name)
              .join('・');
            confirmTextEl.textContent = STR.set.recreateConfirmMsg(names);
          }

          wrap.appendChild(el('div', 'kit-sec', STR.set.recreateLostHeading));
          const listCard = el('div', 'kit-card');
          if (candidates.length === 0) {
            const emptyRow = el('div', 'kit-row');
            emptyRow.appendChild(el('span', 'kit-row-sub', STR.set.recreateLostEmpty));
            listCard.appendChild(emptyRow);
          } else {
            candidates.forEach((c) => {
              const lbl = document.createElement('label');
              lbl.className = 'kit-row clickable device-invite-child-row';
              const cb = document.createElement('input');
              cb.type = 'checkbox';
              cb.checked = selectedLost.has(c.id);
              cb.addEventListener('change', () => {
                if (cb.checked) selectedLost.add(c.id);
                else selectedLost.delete(c.id);
                refreshConfirmMsg();
              });
              const info = el('span', 'kit-row-main');
              info.appendChild(el('span', 'kit-row-label', c.name));
              const subParts = [c.owner, c.preRemoved ? STR.set.recreateAlreadyRemovedTag : null].filter(Boolean);
              if (subParts.length) info.appendChild(el('span', 'kit-row-sub', subParts.join(' ・ ')));
              lbl.appendChild(cb);
              lbl.appendChild(info);
              listCard.appendChild(lbl);
            });
          }
          wrap.appendChild(listCard);

          refreshConfirmMsg();
          const msgCard = el('div', 'kit-card');
          const msgRow = el('div', 'kit-row');
          msgRow.appendChild(confirmTextEl);
          msgCard.appendChild(msgRow);
          wrap.appendChild(msgCard);
          wrap.appendChild(pcWarnEl);

          async function runRecreate(force) {
            try {
              const lost = Array.from(selectedLost);
              if (typeof store.recreateFamily === 'function') {
                await store.recreateFamily(force ? { lost, force: true } : { lost });
              }
              recreateErr = '';
              needForce = false;
              note(STR.set.recreateDoneToast);
              if (onRecreated) onRecreated();
              await refresh();
              if (!alive) return;
              stage = 'invite';
              inv = null;
              accepted = false;
              inviteClosed = false;
              inviteErr = '';
              codeDrafts = {};
              codeFeedback = {};
              renderCurrent(null);
            } catch (err) {
              const msg = (err && err.message) || STR.set.recreateErr;
              recreateErr = msg;
              note(msg);
              const ss = typeof store.syncStatus === 'function' ? await store.syncStatus().catch(() => ({})) : {};
              needForce = !!(ss && ss.familyClosed);
              if (alive) renderCurrent(null);
            }
          }

          if (recreateErr) {
            const errCard = el('div', 'join-warn-card');
            const head = el('div', 'join-warn-head');
            head.appendChild(iconEl('warn', 20));
            head.appendChild(el('span', '', recreateErr));
            errCard.appendChild(head);
            if (needForce) {
              const errActs = el('div', 'device-remove-actions');
              const rejoinBtn = el('button', 'kit-btn primary', STR.sync.rejoinBtn);
              rejoinBtn.type = 'button';
              rejoinBtn.onclick = () => pushRejoinSubpage();
              const forceBtn = el('button', 'kit-btn danger-sm', STR.set.recreateForceBtn);
              forceBtn.type = 'button';
              twoPress(forceBtn, STR.set.recreateForceBtnArmed, () => runRecreate(true));
              errActs.appendChild(rejoinBtn);
              errActs.appendChild(forceBtn);
              errCard.appendChild(errActs);
            }
            wrap.appendChild(errCard);
          }

          const recreateBtn = el('button', 'kit-btn danger-sm', STR.set.recreateBtn);
          recreateBtn.type = 'button';
          twoPress(recreateBtn, STR.set.recreateBtnArmed, () => runRecreate(false));
          wrap.appendChild(recreateBtn);
          return;
        }

        // stage === 'invite': QR を出し続け、pendingJoins で受け入れる
        const invHost = el('div', 'invite-stack');
        wrap.appendChild(invHost);

        function paintInvite() {
          if (!alive) return;
          renderInviteContent({
            container: invHost,
            invite: inv,
            pendingJoins,
            joinOthers,
            joinRefused,
            accepted,
            inviteErr,
            inviteClosed,
            recreateWarning: true,
            busy,
            codeDrafts,
            codeFeedback,
            qrSize: 220,
            onReissue: async () => {
              if (busy) return;
              busy = true;
              inviteErr = '';
              paintInvite();
              try {
                inv = await store.createInvite();
                accepted = false;
                inviteClosed = false;
                inviteErr = '';
                codeDrafts = {};
                codeFeedback = {};
                await syncRecreateInvite();
              } catch (err) {
                inv = null;
                accepted = false;
                inviteClosed = false;
                const msg = (err && err.message) || STR.setup.inviteCreateErr;
                inviteErr = msg;
                note(msg);
              } finally {
                busy = false;
                paintInvite();
              }
            },
            onAccept: async (req, digits, inputEl) => {
              if (busy) return;
              busy = true;
              paintInvite();
              let focusInput = false;
              try {
                const res = await store.acceptJoin(req.id, digits);
                if (!alive) return;
                if (res && res.ok === false) {
                  if (res.left === 0) {
                    inv = null;
                    inviteClosed = 'code-failed';
                    delete codeDrafts[req.id];
                    delete codeFeedback[req.id];
                    await syncRecreateInvite();
                  } else {
                    codeFeedback[req.id] = { left: res.left, short: !!res.short };
                    focusInput = true;
                    if (!res.short) await syncRecreateInvite();
                  }
                } else {
                  delete codeDrafts[req.id];
                  delete codeFeedback[req.id];
                  inv = null;
                  inviteClosed = true;
                  inviteErr = '';
                  accepted = true;
                  note(STR.setup.inviteAcceptedToast);
                  await refresh();
                  await syncRecreateInvite();
                }
              } catch (err) {
                note((err && err.message) || STR.setup.inviteActionErr);
                await syncRecreateInvite();
              } finally {
                busy = false;
                paintInvite();
                if (focusInput && inputEl && inputEl.isConnected) {
                  try { inputEl.focus(); } catch (_) {}
                }
              }
            },
            onReject: async (req) => {
              if (busy) return;
              busy = true;
              paintInvite();
              try {
                await store.rejectJoin(req.id);
                delete codeDrafts[req.id];
                delete codeFeedback[req.id];
                inv = null;
                inviteClosed = 'rejected';
                note(STR.setup.inviteRejectedToast);
                await syncRecreateInvite();
              } catch (err) {
                note((err && err.message) || STR.setup.inviteActionErr);
                await syncRecreateInvite();
              } finally {
                busy = false;
                paintInvite();
              }
            },
          });
        }

        async function syncRecreateInvite({ createIfMissing = false } = {}) {
          try {
            const [ss, pj] = await Promise.all([
              typeof store.syncStatus === 'function' ? store.syncStatus() : Promise.resolve({}),
              typeof store.pendingJoins === 'function' ? store.pendingJoins() : Promise.resolve([]),
            ]);
            if (!alive) return;
            joinOthers = !!(ss && ss.joinOthers);
            joinRefused = (ss && ss.joinRefused) || null;
            pendingJoins = Array.isArray(pj) ? pj : [];
            if (createIfMissing && !inv && !inviteErr && !inviteClosed && !busy) {
              try {
                inv = await store.createInvite({ reuse: true }); // 画面を開き直しただけなら同じ QR
                inviteErr = '';
              } catch (err) {
                inv = null;
                const msg = (err && err.message) || STR.setup.inviteCreateErr;
                inviteErr = msg;
                note(msg);
              }
            }
          } catch (err) {
            if (!alive) return;
            const msg = (err && err.message) || STR.setup.inviteCreateErr;
            if (!inv) inviteErr = msg;
            note(msg);
          }
          paintInvite();
        }

        if (typeof store.on === 'function') {
          addCleanup(store.on('join', () => { syncRecreateInvite(); }));
          addCleanup(store.on('sync', () => { syncRecreateInvite(); }));
        }

        syncRecreateInvite({ createIfMissing: true });
      },
    });
  }

  // ---- 設定子ページ: グループに入り直す（版4/版6: 事前確認 → QR 読み取り → 確認の数字と最終確認） ----
  function pushRejoinSubpage() {
    let confirmed = false;
    let joinCode = null;
    let joinText = '';
    let joining = null;
    let joinReason = null;
    let wasWaiting = false;
    let rejoinDone = false;
    let actionBusy = false;
    let noRoute = false;
    let localHelperStatus = null;
    let errText = '';
    let camError = ''; // ''｜'denied'（カメラの使用を断った）｜'failed'（ほかの理由で使えない）

    push({
      kind: 'settings-sub',
      title: STR.set.rejoinTitle,
      render(body) {
        let alive = true;
        let cameraStarting = false;
        let joinRefs = null;
        addCleanup(() => {
          alive = false;
          cameraStarting = false;
          joinRefs = null;
        });

        const wrap = el('div', 'kit-set-wrap form-stack');
        body.appendChild(wrap);

        async function syncRejoinState() {
          const ss = typeof store.syncStatus === 'function' ? await store.syncStatus() : {};
          if (!alive) return { done: false, changed: false };
          const next = (ss && ss.joining) || null;
          const nextCode = (ss && ss.joinCode) || null;
          const nextReason = (ss && ss.joinReason) || null;
          const changed = next !== joining || nextCode !== joinCode || nextReason !== joinReason;
          joining = next;
          joinCode = nextCode;
          joinReason = nextReason;
          if (isJoiningInProgress(next) || next === 'rejected' || next === 'expired') {
            confirmed = true;
          }
          if (isJoiningInProgress(next)) {
            wasWaiting = true;
            noRoute = false;
          }
          if (wasWaiting && next === null) {
            wasWaiting = false;
            rejoinDone = true;
            actionBusy = false;
            cameraStarting = false;
            stopCamera();
            note(STR.set.rejoinDoneToast);
            await refresh();
            if (alive) close();
            return { done: true, changed: true };
          }
          return { done: false, changed };
        }

        function paintJoinStatus(host) {
          if (!host) return;
          host.textContent = '';
          const statusCard = buildJoinStatusCard({
            joinCode,
            joining,
            joinReason,
            busy: actionBusy,
            onRetry: () => {
              cameraStarting = false;
              stopCamera();
              joinCode = null;
              joinText = '';
              joining = null;
              joinReason = null;
              wasWaiting = false;
              noRoute = false;
              errText = '';
              drawRejoin();
            },
            onApprove: async () => {
              if (actionBusy) return;
              actionBusy = true;
              wasWaiting = true;
              paintJoinStatus(host);
              try {
                await store.approveJoin();
                if (rejoinDone || !alive) return;
                const { done } = await syncRejoinState();
                if (!done && !rejoinDone && alive) {
                  actionBusy = false;
                  drawRejoin();
                }
              } catch (err) {
                note((err && err.message) || STR.setup.joinApproveErr);
                const { done } = await syncRejoinState();
                actionBusy = false;
                if (!done && !rejoinDone && alive) drawRejoin();
              }
            },
            onCancel: async () => {
              if (actionBusy) return;
              actionBusy = true;
              paintJoinStatus(host);
              try {
                await store.cancelJoin();
                await syncRejoinState();
              } catch (err) {
                note((err && err.message) || STR.setup.joinCancelErr);
                await syncRejoinState();
              } finally {
                actionBusy = false;
                if (alive) drawRejoin();
              }
            },
          });
          if (statusCard) host.appendChild(statusCard);
        }

        async function submitRejoinCode(raw) {
          const trimmed = String(raw || '').trim();
          if (!trimmed) {
            errText = STR.setup.joinErrCode;
            note(STR.setup.joinErrCode);
            drawRejoin();
            return;
          }
          try {
            const fn = typeof store.rejoinWithQr === 'function' ? store.rejoinWithQr : store.joinWithQr;
            await fn.call(store, trimmed);
            noRoute = false;
            wasWaiting = true;
            errText = '';
            const { done } = await syncRejoinState();
            if (!done && alive) {
              if (isJoiningInProgress(joining)) {
                cameraStarting = false;
                stopCamera();
              }
              drawRejoin();
            }
          } catch (err) {
            const msg = (err && err.message) || STR.setup.joinErrFailed;
            errText = msg;
            note(msg);
            if (err && err.code === 'no-route') {
              noRoute = true;
              if (helperApi && !helperApi.isMobile) {
                await helperApi.check({ recheck: false });
              } else if (typeof store.helperStatus === 'function') {
                localHelperStatus = await store.helperStatus({ recheck: false }).catch(() => null);
              }
            }
            if (alive) drawRejoin();
          }
        }

        function paintRejoinHelper(host) {
          if (!host) return;
          host.textContent = '';
          const hs = helperApi && !helperApi.isMobile ? helperApi.getState() : null;
          if (hs && hs.status && hs.status.route === 'pc' && noRoute) {
            noRoute = false;
            errText = '';
          }
          if (!noRoute && !(hs && hs.justConnected)) return;
          const fallbackWin = /Win/i.test(navigator.userAgent || '') || /Win/i.test(navigator.platform || '');
          const st = (hs && hs.status && hs.status.needed ? hs.status : null)
            || (localHelperStatus && localHelperStatus.needed ? localHelperStatus : null)
            || {
              route: 'none',
              needed: true,
              windows: fallbackWin,
              downloadUrl: fallbackWin ? 'https://github.com/koba-ai-apps/musubi-cal/releases/latest/download/musubi-helper-windows-x64.exe' : '',
            };
          const hCard = buildHelperGuideCard({
            status: st,
            checking: hs ? hs.checking : false,
            justConnected: hs ? hs.justConnected : false,
            downloadStarted: hs ? hs.downloadStarted : false,
            showLater: false,
            onDownload: () => { if (helperApi) helperApi.startDownload(); },
            onRecheck: async () => {
              if (helperApi) {
                await helperApi.check({ recheck: true });
              } else if (typeof store.helperStatus === 'function') {
                localHelperStatus = await store.helperStatus({ recheck: true }).catch(() => null);
                if (localHelperStatus && localHelperStatus.route === 'pc') {
                  noRoute = false;
                  errText = '';
                  note(STR.helper.connectedToast);
                }
                if (alive) drawRejoin();
              }
            },
            onCloseConnected: () => {
              if (helperApi) helperApi.dismissConnected();
              if (alive) drawRejoin();
            },
          });
          if (hCard) host.appendChild(hCard);
        }

        function drawRejoin() {
          if (!alive) return;
          joinRefs = null;
          wrap.textContent = '';

          if (!confirmed) {
            const warnCard = el('div', 'join-warn-card rejoin-confirm-card');
            const head = el('div', 'join-warn-head');
            head.appendChild(iconEl('warn', 20));
            head.appendChild(el('span', '', STR.set.rejoinConfirmMsg));
            warnCard.appendChild(head);
            warnCard.appendChild(el('p', 'kit-row-sub', STR.set.rejoinConfirmQrNote));
            const goBtn = el('button', 'kit-btn primary', STR.set.rejoinReadQrBtn);
            goBtn.type = 'button';
            goBtn.onclick = () => {
              confirmed = true;
              drawRejoin();
            };
            warnCard.appendChild(goBtn);
            wrap.appendChild(warnCard);
            return;
          }

          const statusHost = el('div', 'join-status-host');
          paintJoinStatus(statusHost);
          wrap.appendChild(statusHost);

          if (isJoiningInProgress(joining)) {
            cameraStarting = false;
            stopCamera();
            joinRefs = { statusHost };
            return;
          }

          const helperHost = el('div', 'rejoin-helper-host');
          paintRejoinHelper(helperHost);
          wrap.appendChild(helperHost);

          const camFrame = el('div', 'camera-frame');
          const video = document.createElement('video');
          video.playsInline = true;
          video.muted = true;
          camFrame.appendChild(video);
          camFrame.appendChild(el('div', 'camera-reticle'));
          const noScanText = INVITE_BY_TEXT ? STR.setup.joinCameraUnavailable : STR.set.rejoinNoScan;
          const noScan = !('BarcodeDetector' in window) || !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
          const denied = camError === 'denied' && !noScan;
          const deniedEl = denied ? buildCameraDeniedCard() : null;
          if (deniedEl) wrap.appendChild(deniedEl);
          camFrame.hidden = denied;
          if (!noScan) wrap.appendChild(camFrame);

          const camMsg = el('div', 'kit-row-sub', noScan || camError === 'failed' ? noScanText : STR.setup.joinCameraHint);
          camMsg.hidden = denied;
          const camBtn = el('button', 'kit-btn', activeStream ? STR.setup.joinCameraStop : (denied ? STR.setup.cameraRetry : STR.setup.joinCameraStart));
          camBtn.type = 'button';
          camBtn.onclick = async () => {
            if (activeStream) {
              cameraStarting = false;
              stopCamera();
              try { video.srcObject = null; } catch (_) {}
              camBtn.textContent = STR.setup.joinCameraStart;
              return;
            }
            stopCamera();
            if (!('BarcodeDetector' in window) || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
              camMsg.textContent = noScanText;
              return;
            }
            cameraStarting = true;
            camError = '';
            let stream = null;
            try {
              stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
              if (!alive || !cameraStarting || !video.isConnected) {
                stream.getTracks().forEach((tr) => tr.stop());
                return;
              }
              cameraStarting = false;
              activeStream = stream;
              // 前に断られた時の案内は消して、映像の枠を出す
              if (deniedEl) deniedEl.remove();
              camFrame.hidden = false;
              camMsg.hidden = false;
              video.srcObject = activeStream;
              await video.play();
              camBtn.textContent = STR.setup.joinCameraStop;
              camMsg.textContent = STR.setup.joinCameraHint;
              const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
              const tick = async () => {
                if (!activeStream || !alive) return;
                try {
                  const codes = await detector.detect(video);
                  if (codes && codes.length && codes[0].rawValue) {
                    stopCamera();
                    try { video.srcObject = null; } catch (_) {}
                    camBtn.textContent = STR.setup.joinCameraStart;
                    joinText = codes[0].rawValue;
                    await submitRejoinCode(joinText);
                    return;
                  }
                } catch (_) {}
                if (activeStream && alive) requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            } catch (err) {
              cameraStarting = false;
              stopCamera();
              camError = !stream && isCameraDenied(err) ? 'denied' : 'failed';
              if (alive) drawRejoin();
            }
          };
          if (!noScan) wrap.appendChild(camBtn);
          wrap.appendChild(camMsg);

          joinRefs = { statusHost, helperHost, videoEl: video, camBtn, camMsg };

          const pasteField = el('div', 'form-field');
          pasteField.appendChild(el('label', 'form-label', STR.setup.joinPasteLabel));
          const inp = el('input', 'kit-input');
          inp.type = 'text';
          inp.value = joinText;
          inp.placeholder = STR.setup.joinPastePlaceholder;
          inp.oninput = () => { joinText = inp.value; errText = ''; };
          pasteField.appendChild(inp);

          const parseBtn = el('button', 'kit-btn', STR.setup.joinPasteBtn);
          parseBtn.type = 'button';
          parseBtn.onclick = () => {
            cameraStarting = false;
            stopCamera();
            try { video.srcObject = null; } catch (_) {}
            camBtn.textContent = STR.setup.joinCameraStart;
            submitRejoinCode(joinText);
          };
          pasteField.appendChild(parseBtn);
          if (INVITE_BY_TEXT) wrap.appendChild(pasteField);

          if (errText && !noRoute) wrap.appendChild(el('div', 'form-err', errText));
        }

        const onHelperSync = () => {
          if (!alive || !joinRefs || !joinRefs.helperHost || !joinRefs.helperHost.isConnected) return;
          paintRejoinHelper(joinRefs.helperHost);
        };
        helperSyncHandler = onHelperSync;
        addCleanup(() => { if (helperSyncHandler === onHelperSync) helperSyncHandler = null; });

        async function onRejoinStoreEvent() {
          const { done, changed } = await syncRejoinState();
          if (done || !changed || !alive) return;
          if (isJoiningInProgress(joining)) {
            cameraStarting = false;
            stopCamera();
            drawRejoin();
          } else if ((activeStream || cameraStarting) && joinRefs && joinRefs.statusHost && joinRefs.statusHost.isConnected) {
            paintJoinStatus(joinRefs.statusHost);
          } else {
            drawRejoin();
          }
        }

        if (typeof store.on === 'function') {
          addCleanup(store.on('sync', onRejoinStoreEvent));
          addCleanup(store.on('change', onRejoinStoreEvent));
        }

        syncRejoinState().then(({ done }) => { if (!done && alive) drawRejoin(); });
      },
    });
  }

  // ============================================================
  // 6. PC ヘルパーの入れ方パネル
  // ============================================================
  function openHelperGuide() {
    if (!helperApi || helperApi.isMobile) return;
    openRoot({
      kind: 'helper-guide',
      title: STR.helper.guideTitle,
      render(body) {
        const wrap = el('div', 'kit-set-wrap helper-panel-wrap');
        function paint() {
          wrap.textContent = '';
          const hs = helperApi.getState();
          const card = buildHelperGuideCard({
            status: hs.status,
            checking: hs.checking,
            justConnected: hs.justConnected,
            downloadStarted: hs.downloadStarted,
            showLater: !!(hs.status && hs.status.needed),
            onDownload: () => helperApi.startDownload(),
            onRecheck: () => helperApi.check({ recheck: true }),
            onLater: () => {
              helperApi.dismiss();
              close();
            },
            onCloseConnected: () => {
              helperApi.dismissConnected();
              close();
            },
          });
          if (card) wrap.appendChild(card);
        }
        paint();
        helperSyncHandler = paint;
        addCleanup(() => { if (helperSyncHandler === paint) helperSyncHandler = null; });
        body.appendChild(wrap);
      },
    });
  }

  // ============================================================
  // 7. 加わった後に家族の中から自分を選ぶパネル
  // ============================================================
  function openPickSelfAfterJoin() {
    openRoot({
      kind: 'pick-self',
      title: STR.setup.pickSelfTitle,
      render(body) {
        const { members } = getState();
        const me = members.find((m) => m.isMe) || null;
        const wrap = el('div', 'kit-set-wrap');
        wrap.appendChild(buildPickSelfContent({
          members,
          initialName: (me && me.name) || '',
          initialColor: (me && me.color) || '#b4472f',
          onSelectExisting: async (target) => {
            const latest = await store.members();
            const tempMe = latest.find((m) => m.isMe);
            const tempMeName = tempMe ? tempMe.name : '';
            await store.setMe(target.id);
            if (tempMe && tempMe.id && tempMe.id !== target.id && typeof store.removeMember === 'function') {
              try { await store.removeMember(tempMe.id); } catch (_) {}
            }
            await syncTempDeviceNameAfterPick(store, target.name, tempMeName);
            try { localStorage.removeItem('tsunagu.needPickSelf'); } catch (_) {}
            note(STR.setup.pickSelfDoneToast(target.name));
            await refresh();
            close();
          },
          onSelectNew: async ({ name, color }) => {
            const latest = await store.members();
            const tempMe = latest.find((m) => m.isMe);
            const tempMeName = tempMe ? tempMe.name : '';
            await store.saveMember({
              id: tempMe ? tempMe.id : null,
              name,
              color,
              isMe: true,
              hasDevice: true,
              birthday: tempMe ? (tempMe.birthday || null) : null,
            });
            await syncTempDeviceNameAfterPick(store, name, tempMeName);
            try { localStorage.removeItem('tsunagu.needPickSelf'); } catch (_) {}
            note(STR.setup.pickSelfDoneToast(name));
            await refresh();
            close();
          },
        }));
        body.appendChild(wrap);
      },
    });
  }

  return {
    isOpen,
    isHelperGuideOpen,
    syncHelperPanel,
    openDay,
    openDetail,
    openEditor,
    openSearch,
    openSettings,
    openHelperGuide,
    openPickSelfAfterJoin,
    openFamilySettings: () => leaveThen(() => {
      openSettings();
      pushFamilySubpage();
    }),
    openRecreate: (opts) => leaveThen(() => {
      openSettings();
      pushRecreateSubpage(opts);
    }),
    openRejoin: () => leaveThen(() => {
      openSettings();
      pushRejoinSubpage();
    }),
    /** 検索の画面が出ている時だけ閉じる（ほかの画面・書きかけの予定は閉じない） */
    closeSearch: () => {
      if (stack.length && stack[0].kind === 'search') close();
    },
    popOneFromHistory,
    /** 書きかけの間だけ先に積んである「戻る」1回分（app.js の guard）で戻った時: 確認を出す。元の中身へ戻してあれば閉じる */
    popGuard: () => {
      if (discardCard) hideDiscard(); // 確認が出ている時の戻るは確認を消すだけ
      else if (hasUnsaved()) showDiscard(() => back());
      else back();
    },
    hasUnsaved,
    readDraft,
    resumeDraft,
    clearDraft,
    depth: () => stack.length,
    close,
  };
}
