// むす日 メインアプリ（window.Store だけを通して読み書きする）
import { STR } from './strings.js';
import { ICONS, iconEl } from './icons.js';
import {
  addDays,
  el,
  isJoiningInProgress,
  iso,
  memberShort,
  note,
  parseIso,
  resolveTextScale,
  startOfWeek,
  syncStatusPresentation,
  THEME_ORDER,
  todayDate,
  VIEW_ORDER,
} from './kit.js';
import { renderSetup } from './setup.js';
import { hideHoverPop, moveNowLines, renderFamily, renderList, renderMonth, renderMonthAgenda, renderWeek, renderYear } from './views.js';
import { createPanelController } from './panels.js';

const FILTER_STORAGE_KEY = 'tsunagu.memberFilter';
const VIEW_STORAGE_KEY = 'tsunagu.lastView';
const NEED_PICK_SELF_KEY = 'tsunagu.needPickSelf';

const darkMql = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function effectiveTheme(theme, themeAuto) {
  if (themeAuto && darkMql && darkMql.matches) return 'sumi';
  return THEME_ORDER.includes(theme) ? theme : 'washi';
}

function applyThemeAttr(theme, themeAuto) {
  const eff = effectiveTheme(theme, themeAuto);
  document.documentElement.dataset.theme = eff;
}

function fitPeriodLabel() {
  const textEl = document.querySelector('.tb-period-text');
  const btn = textEl && textEl.parentElement;
  if (!textEl || !btn || !btn.clientWidth) return;
  textEl.style.fontSize = '';
  const cs = getComputedStyle(btn);
  const availW = btn.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
  const availH = btn.clientHeight - 4;
  const rect = textEl.getBoundingClientRect();
  const curSize = parseFloat(getComputedStyle(textEl).fontSize) || 14;
  let ratio = 1;
  if (availW > 0 && rect.width > availW) ratio = Math.min(ratio, availW / rect.width);
  if (availH > 0 && rect.height > availH) ratio = Math.min(ratio, availH / rect.height);
  if (ratio < 1) {
    textEl.style.fontSize = `${Math.max(10, Math.floor(curSize * ratio * 0.97 * 100) / 100)}px`;
  }
}

function applyTextScaleVars(scale) {
  const rootEl = document.documentElement;
  rootEl.style.setProperty('--z-head-user', String((scale.head || 100) / 100));
  rootEl.style.setProperty('--z-date-user', String((scale.date || 100) / 100));
  rootEl.style.setProperty('--z-event-user', String((scale.event || 100) / 100));
  if ((scale.date || 100) >= 115) rootEl.dataset.scaleDateLg = '1';
  else delete rootEl.dataset.scaleDateLg;
  fitPeriodLabel();
}

function applyDisplayPrefs(settings, overrideScale = null) {
  const s = settings || {};
  applyThemeAttr(s.theme, s.themeAuto);
  applyTextScaleVars(overrideScale || resolveTextScale(s));
}

function loadSavedFilter() {
  try {
    const raw = localStorage.getItem(FILTER_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr : []);
  } catch (_) {
    return new Set();
  }
}

function saveFilter(set) {
  try {
    localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify(Array.from(set)));
  } catch (_) {}
}

function loadSavedView() {
  try {
    const v = localStorage.getItem(VIEW_STORAGE_KEY);
    return VIEW_ORDER.includes(v) ? v : null;
  } catch (_) {
    return null;
  }
}

function saveView(vk) {
  try {
    if (VIEW_ORDER.includes(vk)) localStorage.setItem(VIEW_STORAGE_KEY, vk);
  } catch (_) {}
}

/**
 * 起動の URL の ?d=YYYY-MM-DD（ホーム画面のウィジェットで押した日）を読み、URL から外す（開き直しや共有に残さない・他の値と # は残す）。
 * 日付として読めない値・存在しない日は無視（null）。外す処理は読めない値でもする。
 */
function takeLaunchDay() {
  try {
    const u = new URL(window.location.href);
    if (!u.searchParams.has('d')) return null;
    const v = u.searchParams.get('d');
    u.searchParams.delete('d');
    history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '')) return null;
    const y = Number(v.slice(0, 4));
    if (y < 1970 || y > 2100 || iso(parseIso(v)) !== v) return null;
    return v;
  } catch (_) {
    return null;
  }
}

/** 起動の絵を、今の画面が描かれてから薄くして取り除く。何度呼んでもよい */
function hideSplash() {
  const splash = document.getElementById('splash');
  if (!splash || splash.dataset.hiding) return;
  splash.dataset.hiding = '1';
  // 2 こま待つ＝描いた画面が出てから消し始める
  requestAnimationFrame(() => requestAnimationFrame(() => {
    splash.classList.add('done');
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTimeout(() => splash.remove(), still ? 0 : 220);
  }));
}

async function boot() {
  const store = window.Store;
  const root = document.getElementById('app');
  if (!root) return;
  if (!store) {
    root.textContent = '';
    const shell = el('div', 'boot-error-shell');
    const card = el('div', 'kit-card boot-error-card');
    const row = el('div', 'kit-row');
    row.appendChild(iconEl('warn', 20));
    row.appendChild(el('span', 'kit-row-label', STR.storeLoadError));
    card.appendChild(row);
    const actRow = el('div', 'kit-row');
    const reloadBtn = el('button', 'kit-btn primary', STR.reloadApp);
    reloadBtn.type = 'button';
    reloadBtn.onclick = () => window.location.reload();
    actRow.appendChild(reloadBtn);
    card.appendChild(actRow);
    shell.appendChild(card);
    root.appendChild(shell);
    hideSplash();
    return;
  }

  let settings = await store.getSettings();
  let members = await store.members();
  let devices = await store.devices();
  let syncStatus = await store.syncStatus();
  applyDisplayPrefs(settings);

  const setupDone = await store.isSetupDone();
  if (!setupDone) {
    renderSetup({
      root,
      store,
      settings,
      members,
      syncStatus,
      applyTheme: (th, auto) => applyThemeAttr(th, auto),
      onDone: () => startMain(),
    });
    hideSplash();
    return;
  }

  await startMain();

  async function startMain() {
    settings = await store.getSettings();
    members = await store.members();
    devices = await store.devices();
    syncStatus = await store.syncStatus();
    applyDisplayPrefs(settings);

    const urlParams = new URLSearchParams(window.location.search);
    const savedView = urlParams.has('view') ? null : loadSavedView();
    const initialView = VIEW_ORDER.includes(savedView)
      ? savedView
      : VIEW_ORDER.includes(settings.startView) ? settings.startView : 'month';

    const isMobileUa = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
    const state = {
      settings,
      members,
      byId: {},
      devices,
      syncStatus,
      view: initialView,
      curDate: initialView === 'year'
        ? new Date(todayDate().getFullYear(), 0, 1)
        : initialView === 'month'
          ? new Date(todayDate().getFullYear(), todayDate().getMonth(), 1)
          : startOfWeek(todayDate()),
      selectedDate: iso(todayDate()),
      selectedMembers: loadSavedFilter(),
      events: [],
      dayMap: {},
      weekScrollTop: null,
      helperStatus: null,
      helperChecking: false,
      helperDownloadStarted: false,
      helperJustConnected: false,
    };
    let helperDismissed = false;
    let prevJoining = (state.syncStatus && state.syncStatus.joining) || null;
    let pickSelfPrompted = false;

    async function maybeOpenPickSelf(ss) {
      const cur = ss || state.syncStatus || {};
      const nextJoining = cur.joining || null;
      const transitioned = isJoiningInProgress(prevJoining) && nextJoining === null;
      prevJoining = nextJoining;
      if (pickSelfPrompted || nextJoining !== null || cur.familyClosed || cur.removedSelf) return;
      let flagged = false;
      try { flagged = localStorage.getItem(NEED_PICK_SELF_KEY) === '1'; } catch (_) {}
      if (!transitioned && !flagged) return;
      try {
        state.members = await store.members();
        rebuildById();
      } catch (_) {}
      if (state.members.some((m) => !m.isMe)) {
        pickSelfPrompted = true;
        panel.openPickSelfAfterJoin();
      }
    }

    function rebuildById() {
      state.byId = {};
      state.members.forEach((m) => { state.byId[m.id] = m; });
      // 消えたメンバー ID を絞り込みから掃除
      const valid = new Set(state.members.map((m) => m.id));
      Array.from(state.selectedMembers).forEach((id) => {
        if (!valid.has(id)) state.selectedMembers.delete(id);
      });
    }
    rebuildById();

    root.textContent = '';

    // ============================================================
    // ヘッダー構築
    // ============================================================
    const topbar = el('header', 'topbar');

    const rowMain = el('div', 'tb-row-main');
    const rowSub = el('div', 'tb-row-sub');

    // 今日ボタン
    const todayBtn = el('button', 'tb-btn tb-today', STR.today);
    todayBtn.type = 'button';

    // ‹ 年月 › ナビゲーション
    const navWrap = el('div', 'tb-nav');
    const prevBtn = el('button', 'tb-nav-arrow', '‹');
    prevBtn.type = 'button';
    const periodBtn = el('button', 'tb-period', '');
    periodBtn.type = 'button';
    periodBtn.setAttribute('aria-label', STR.jumpDate);
    const periodTextEl = el('span', 'tb-period-text', '');
    periodBtn.appendChild(periodTextEl);
    const nextBtn = el('button', 'tb-nav-arrow', '›');
    nextBtn.type = 'button';
    navWrap.appendChild(prevBtn);
    navWrap.appendChild(periodBtn);
    navWrap.appendChild(nextBtn);

    const spacer = el('div', 'tb-spacer');

    // 右端アイコン群（同期状態ランプ・検索・設定）
    const actions = el('div', 'tb-actions');

    const syncLampBtn = el('button', 'sync-lamp-btn');
    syncLampBtn.type = 'button';
    syncLampBtn.setAttribute('aria-haspopup', 'dialog');
    syncLampBtn.setAttribute('aria-expanded', 'false');
    syncLampBtn.setAttribute('aria-label', STR.sync.statusTitle);
    const syncLampDot = el('span', 'sync-lamp-dot is-ok');
    syncLampDot.setAttribute('aria-hidden', 'true');
    syncLampBtn.appendChild(syncLampDot);

    const searchWrap = el('div', 'search-inline');
    const searchInput = el('input', '');
    searchInput.type = 'search';
    searchInput.placeholder = STR.searchPlaceholder;
    searchInput.setAttribute('aria-label', STR.search);
    const searchClearBtn = el('button', 'search-clear-btn', '✕');
    searchClearBtn.type = 'button';
    searchClearBtn.setAttribute('aria-label', STR.searchClear);
    const searchBtn = el('button', 'tb-icon plain');
    searchBtn.type = 'button';
    searchBtn.setAttribute('aria-label', STR.search);
    searchBtn.innerHTML = ICONS.search(20);
    searchWrap.appendChild(searchInput);
    searchWrap.appendChild(searchClearBtn);
    searchWrap.appendChild(searchBtn);

    const settingsBtn = el('button', 'tb-icon plain');
    settingsBtn.type = 'button';
    settingsBtn.setAttribute('aria-label', STR.settings);
    settingsBtn.innerHTML = ICONS.settings(20);

    actions.appendChild(syncLampBtn);
    actions.appendChild(searchWrap);
    actions.appendChild(settingsBtn);

    rowMain.appendChild(todayBtn);
    rowMain.appendChild(navWrap);
    rowMain.appendChild(spacer);
    rowMain.appendChild(actions);

    // 表示切り替え 5つ（リスト｜家族｜週｜月｜年）
    const viewSeg = el('div', 'kit-seg view-seg');
    viewSeg.setAttribute('role', 'tablist');
    const viewBtns = {};
    VIEW_ORDER.forEach((vk) => {
      const b = el('button', state.view === vk ? 'on' : '', STR.views[vk]);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', state.view === vk ? 'true' : 'false');
      b.dataset.view = vk;
      b.onclick = () => {
        if (state.view === vk) return;
        if (vk === 'week' && state.view !== 'week') state.weekScrollTop = null;
        const anchor = parseIso(state.selectedDate || iso(todayDate()));
        state.curDate = vk === 'year'
          ? new Date(anchor.getFullYear(), 0, 1)
          : vk === 'month'
            ? new Date(anchor.getFullYear(), anchor.getMonth(), 1)
            : startOfWeek(anchor);
        state.view = vk;
        saveView(vk);
        loadAndRender({ keepCache: true });
      };
      viewBtns[vk] = b;
      viewSeg.appendChild(b);
    });

    // メンバー絞り込み（左端の「全員」から見せ、横スクロール可能時に端フェードと › を出す）
    const memberFilterWrap = el('div', 'member-filter-wrap');
    const memberFilter = el('div', 'member-filter');
    const mfFadeLeft = el('div', 'mf-fade-left');
    mfFadeLeft.setAttribute('aria-hidden', 'true');
    const mfFadeRight = el('div', 'mf-fade-right');
    const mfScrollPill = el('button', 'mf-scroll-pill', '›');
    mfScrollPill.type = 'button';
    mfScrollPill.setAttribute('aria-label', STR.scrollMembersRight);
    mfScrollPill.onclick = () => {
      memberFilter.scrollBy({ left: 120, behavior: reducedMotion() ? 'auto' : 'smooth' });
    };
    mfFadeRight.appendChild(mfScrollPill);
    memberFilterWrap.appendChild(memberFilter);
    memberFilterWrap.appendChild(mfFadeLeft);
    memberFilterWrap.appendChild(mfFadeRight);

    function updateMemberFilterEdges() {
      const hasLeft = memberFilter.scrollLeft > 2;
      const hasRight = memberFilter.scrollLeft + memberFilter.clientWidth < memberFilter.scrollWidth - 2;
      memberFilterWrap.classList.toggle('has-scroll-left', hasLeft);
      memberFilterWrap.classList.toggle('has-scroll-right', hasRight);
    }
    memberFilter.addEventListener('scroll', updateMemberFilterEdges, { passive: true });

    rowSub.appendChild(viewSeg);
    rowSub.appendChild(memberFilterWrap);

    topbar.appendChild(rowMain);
    topbar.appendChild(rowSub);
    root.appendChild(topbar);

    // グループ作り直し（familyClosed）・外された（removedSelf）バナー（常時表示で入り直しを見落とさない）
    const closedBanner = el('div', 'closed-banner');
    closedBanner.hidden = true;
    const closedHead = el('div', 'closed-banner-msg');
    closedHead.appendChild(iconEl('warn', 18));
    const closedMsgText = el('span', '', '');
    closedHead.appendChild(closedMsgText);
    const closedActs = el('div', 'closed-banner-actions');
    const closedRejoinBtn = el('button', 'kit-btn primary', STR.sync.rejoinBtn);
    closedRejoinBtn.type = 'button';
    closedActs.appendChild(closedRejoinBtn);
    closedBanner.appendChild(closedHead);
    closedBanner.appendChild(closedActs);
    root.appendChild(closedBanner);

    // 取り残され疑い（maybeStranded）バナー（起動時／変化時に2択・session内「このまま使う」で閉じる）
    let strandedDismissed = false;
    const strandedBanner = el('div', 'stranded-banner');
    strandedBanner.hidden = true;
    const strHead = el('div', 'stranded-banner-msg');
    strHead.appendChild(iconEl('warn', 18));
    strHead.appendChild(el('span', '', STR.sync.maybeStranded));
    const strActs = el('div', 'stranded-banner-actions');
    const strRejoinBtn = el('button', 'kit-btn primary', STR.sync.rejoinBtn);
    strRejoinBtn.type = 'button';
    const strKeepBtn = el('button', 'kit-btn', STR.sync.keepUsingBtn);
    strKeepBtn.type = 'button';
    strActs.appendChild(strRejoinBtn);
    strActs.appendChild(strKeepBtn);
    strandedBanner.appendChild(strHead);
    strandedBanner.appendChild(strActs);
    root.appendChild(strandedBanner);

    // 書きかけの予定の控えが残っている時（開いた時に1回だけ見る・選ぶか、予定の画面を開くと消える）
    const draftBanner = el('div', 'stranded-banner draft-banner');
    draftBanner.hidden = true;
    const draftHead = el('div', 'stranded-banner-msg');
    draftHead.appendChild(iconEl('edit', 18));
    const draftText = el('span', '', '');
    draftHead.appendChild(draftText);
    const draftActs = el('div', 'stranded-banner-actions');
    const draftResumeBtn = el('button', 'kit-btn primary', STR.draftResume);
    draftResumeBtn.type = 'button';
    const draftDropBtn = el('button', 'kit-btn', STR.discard);
    draftDropBtn.type = 'button';
    draftActs.appendChild(draftResumeBtn);
    draftActs.appendChild(draftDropBtn);
    draftBanner.appendChild(draftHead);
    draftBanner.appendChild(draftActs);
    root.appendChild(draftBanner);

    // 新しい版が公開されている時（入力や操作の途中で、自動で読み込み直さなかった時だけ出る）
    const updateBanner = el('div', 'stranded-banner update-banner');
    updateBanner.hidden = true;
    const updateHead = el('div', 'stranded-banner-msg');
    updateHead.appendChild(iconEl('warn', 18));
    const updateText = el('span', '', '');
    updateHead.appendChild(updateText);
    const updateActs = el('div', 'stranded-banner-actions');
    const updateBtn = el('button', 'kit-btn primary', STR.set.updateNow);
    updateBtn.type = 'button';
    updateActs.appendChild(updateBtn);
    updateBanner.appendChild(updateHead);
    updateBanner.appendChild(updateActs);
    root.appendChild(updateBanner);

    // アプリ（TWA）の橋が死んだ時の案内（文を押すと閉じる・画面へ戻った時にまだ切れていれば、また出す）。アプリの外には橋が無いので出ない
    let bridgeIsDead = false;
    const bridgeBanner = el('div', 'stranded-banner bridge-banner');
    bridgeBanner.hidden = true;
    bridgeBanner.setAttribute('role', 'button');
    bridgeBanner.tabIndex = 0;
    const bridgeHead = el('div', 'stranded-banner-msg');
    bridgeHead.appendChild(iconEl('warn', 18));
    bridgeHead.appendChild(el('span', '', STR.sync.bridgeDead));
    bridgeBanner.appendChild(bridgeHead);
    const bridgeActs = el('div', 'stranded-banner-actions');
    const bridgeBtn = el('button', 'kit-btn primary', STR.sync.bridgeReopen);
    bridgeBtn.type = 'button';
    let reopenUrl = '';
    bridgeBtn.onclick = async (e) => {
      e.stopPropagation();
      if (!reopenUrl && typeof store.appOpenUrl === 'function') reopenUrl = (await store.appOpenUrl().catch(() => '')) || '';
      if (reopenUrl) window.location.href = reopenUrl;
      else note(STR.sync.bridgeReopenFail);
    };
    bridgeBtn.addEventListener('keydown', (e) => e.stopPropagation());
    bridgeActs.appendChild(bridgeBtn);
    bridgeBanner.appendChild(bridgeActs);
    const closeBridgeBanner = () => { bridgeBanner.hidden = true; };
    bridgeBanner.addEventListener('click', closeBridgeBanner);
    bridgeBanner.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); closeBridgeBanner(); } });
    root.appendChild(bridgeBanner);

    // ============================================================
    // ワークスペース（左: 表示本体 / 右: 1枚パネル）
    // ============================================================
    const workspace = el('main', 'workspace');
    const stage = el('div', 'stage');

    const monthDow = el('div', 'month-dow');
    monthDow.hidden = true;
    STR.dow.forEach((label, i) => {
      monthDow.appendChild(el('span', i === 0 ? 'sun' : i === 6 ? 'sat' : '', label));
    });

    const calViewport = el('div', 'cal-viewport');
    const calTrack = el('div', 'cal-track');
    const calPanes = [-1, 0, 1].map((offset) => {
      const pane = el('div', 'cal-pane' + (offset === 0 ? ' is-center' : ''));
      pane.dataset.offset = String(offset);
      if (offset !== 0) pane.setAttribute('aria-hidden', 'true');
      calTrack.appendChild(pane);
      return { offset, el: pane };
    });
    calViewport.appendChild(calTrack);

    const monthAgenda = el('section', 'month-agenda');
    monthAgenda.hidden = true;
    monthAgenda.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('.ev-card, .month-agenda-head')) return;
      panel.openEditor({ date: state.selectedDate });
    });

    const addBtn = el('button', 'add-fab');
    addBtn.type = 'button';
    addBtn.textContent = `＋ ${STR.addEvent}`;

    stage.appendChild(monthDow);
    stage.appendChild(calViewport);
    stage.appendChild(monthAgenda);
    stage.appendChild(addBtn);

    const sidePanel = el('aside', 'side-panel');
    sidePanel.innerHTML = `
      <div class="panel-head">
        <button type="button" class="panel-close"></button>
        <h2 class="panel-title"></h2>
        <div class="panel-head-actions"></div>
      </div>
      <div class="panel-body"></div>
    `;

    workspace.appendChild(stage);
    workspace.appendChild(sidePanel);
    root.appendChild(workspace);

    // PC ヘルパー案内カード（左下フローティング）
    const helperDock = el('aside', 'helper-dock');
    helperDock.hidden = true;
    helperDock.setAttribute('aria-label', STR.helper.secHeading);
    root.appendChild(helperDock);

    // ============================================================
    // Android 戻るボタン・閉じる・Esc 共通の履歴スタック
    // ============================================================
    const layerStack = (() => {
      const layers = [];
      let historyDepth = 0;
      let skipPop = 0;
      let trimScheduled = false;

      function trimHistory() {
        trimScheduled = false;
        if (historyDepth > layers.length) {
          const delta = historyDepth - layers.length;
          historyDepth = layers.length;
          skipPop += 1;
          try {
            history.go(-delta);
          } catch (_) {
            skipPop = Math.max(0, skipPop - 1);
          }
        }
      }

      function scheduleTrim() {
        if (trimScheduled) return;
        trimScheduled = true;
        queueMicrotask(trimHistory);
      }

      function push(entry) {
        trimScheduled = false;
        if (layers.includes(entry)) return;
        layers.push(entry);
        if (layers.length > historyDepth) {
          try {
            history.pushState({ tsunaguLayer: layers.length }, '');
            historyDepth = layers.length;
          } catch (_) {}
        } else {
          try {
            history.replaceState({ tsunaguLayer: layers.length }, '');
          } catch (_) {}
        }
      }

      function removeEntry(entry) {
        const idx = layers.indexOf(entry);
        if (idx < 0) return;
        layers.splice(idx, 1);
        scheduleTrim();
      }

      function removeWhere(pred) {
        let changed = false;
        for (let i = layers.length - 1; i >= 0; i--) {
          if (pred(layers[i])) {
            layers.splice(i, 1);
            changed = true;
          }
        }
        if (changed) scheduleTrim();
      }

      function requestBack() {
        if (!layers.length) return false;
        if (historyDepth > 0) {
          history.back();
        } else {
          const top = layers.pop();
          if (top && typeof top.onPop === 'function') top.onPop();
        }
        return true;
      }

      window.addEventListener('popstate', (e) => {
        if (skipPop > 0) {
          skipPop--;
          return;
        }
        // 実際に戻った段まで外す（Chrome は、触らずに積んだ段を「戻る」1回でまとめて飛ばす事がある）
        const at = Number(e.state && e.state.tsunaguLayer) || 0;
        historyDepth = Math.max(0, Math.min(at, historyDepth - 1));
        let popped = layers.splice(historyDepth);
        if (popped.some((x) => x.kind !== 'guard')) popped = popped.filter((x) => x.kind !== 'guard'); // 小窓などと一緒に外れた guard は、確認を出さない
        popped.reverse().forEach((x) => { if (typeof x.onPop === 'function') x.onPop(); });
      });

      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || !layers.length) return;
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        requestBack();
      });

      const count = (kind) => layers.filter((x) => x.kind === kind).length;
      const topKind = () => (layers.length ? layers[layers.length - 1].kind : null);
      return { push, removeEntry, removeWhere, requestBack, count, topKind };
    })();

    // ============================================================
    // PC ヘルパー（PC で予定を送るための案内・復帰時の自動再確認）
    // ============================================================
    let helperInFlight = null;
    let helperPendingRecheck = false;
    let lastReturnCheckAt = 0;

    function startHelperDownload() {
      state.helperDownloadStarted = true;
      helperDismissed = false;
      renderHelperUi();
      panel.openHelperGuide();
    }

    function dismissHelperDock() {
      helperDismissed = true;
      renderHelperUi();
    }

    function dismissHelperConnected() {
      state.helperJustConnected = false;
      renderHelperUi();
    }

    function renderHelperDock() {
      helperDock.textContent = '';
      if (isMobileUa || panel.isHelperGuideOpen()) {
        helperDock.hidden = true;
        return;
      }
      const st = state.helperStatus;
      if (state.helperJustConnected) {
        helperDock.hidden = false;
        const card = el('div', 'helper-card helper-card-connected helper-dock-card');
        const head = el('div', 'helper-connected-head');
        head.appendChild(iconEl('check', 22));
        const txt = el('div', 'helper-connected-text');
        txt.appendChild(el('div', 'helper-card-title', STR.helper.connectedTitle));
        txt.appendChild(el('div', 'helper-card-sub', STR.helper.connectedSub));
        head.appendChild(txt);
        card.appendChild(head);
        const acts = el('div', 'helper-card-actions');
        const okBtn = el('button', 'kit-btn', STR.close);
        okBtn.type = 'button';
        okBtn.onclick = dismissHelperConnected;
        acts.appendChild(okBtn);
        card.appendChild(acts);
        helperDock.appendChild(card);
        return;
      }
      if (!st || !st.needed || helperDismissed) {
        helperDock.hidden = true;
        return;
      }
      helperDock.hidden = false;
      const card = el('div', 'helper-card helper-dock-card');
      const head = el('div', 'helper-card-head');
      head.appendChild(iconEl('pc', 20));
      head.appendChild(el('div', 'helper-card-title', STR.helper.title));
      card.appendChild(head);

      if (!st.windows || !st.downloadUrl) {
        card.appendChild(el('p', 'helper-card-sub', STR.helper.nonWindowsMsg));
        const acts = el('div', 'helper-card-actions');
        const guideBtn = el('button', 'kit-btn', STR.helper.guideBtn);
        guideBtn.type = 'button';
        guideBtn.onclick = () => panel.openHelperGuide();
        const laterBtn = el('button', 'kit-btn ghost', STR.helper.laterBtn);
        laterBtn.type = 'button';
        laterBtn.onclick = dismissHelperDock;
        acts.appendChild(guideBtn);
        acts.appendChild(laterBtn);
        card.appendChild(acts);
        helperDock.appendChild(card);
        return;
      }

      card.appendChild(el('p', 'helper-card-sub', STR.helper.receiveNote));
      if (state.helperDownloadStarted || state.helperChecking) {
        const waitEl = el('p', 'helper-wait-text', state.helperChecking ? STR.helper.checking : STR.helper.waitingReturn);
        card.appendChild(waitEl);
      }
      const acts = el('div', 'helper-card-actions');
      const dlLink = document.createElement('a');
      dlLink.className = 'kit-btn primary helper-dl-btn';
      dlLink.href = st.downloadUrl;
      dlLink.setAttribute('download', '');
      dlLink.setAttribute('rel', 'noopener');
      dlLink.appendChild(iconEl('download', 17));
      dlLink.appendChild(document.createTextNode(STR.helper.downloadBtn));
      dlLink.addEventListener('click', startHelperDownload);
      acts.appendChild(dlLink);

      if (state.helperDownloadStarted) {
        const chkBtn = el('button', 'kit-btn', state.helperChecking ? STR.helper.checking : STR.helper.recheckBtn);
        chkBtn.type = 'button';
        chkBtn.disabled = !!state.helperChecking;
        chkBtn.onclick = () => checkHelperStatus({ recheck: true });
        acts.appendChild(chkBtn);
      } else {
        const guideBtn = el('button', 'kit-btn', STR.helper.guideBtn);
        guideBtn.type = 'button';
        guideBtn.onclick = () => panel.openHelperGuide();
        acts.appendChild(guideBtn);
      }

      const laterBtn = el('button', 'kit-btn ghost', STR.helper.laterBtn);
      laterBtn.type = 'button';
      laterBtn.onclick = dismissHelperDock;
      acts.appendChild(laterBtn);
      card.appendChild(acts);
      helperDock.appendChild(card);
    }

    function renderHelperUi() {
      renderHelperDock();
      renderSyncBar();
      panel.syncHelperPanel();
    }

    async function checkHelperStatus({ recheck = false } = {}) {
      if (isMobileUa || typeof store.helperStatus !== 'function') return null;
      if (helperInFlight) {
        if (recheck) helperPendingRecheck = true;
        return helperInFlight;
      }
      const prev = state.helperStatus;
      const wasNeeding = !!(state.helperDownloadStarted || (prev && prev.needed));
      state.helperChecking = true;
      renderHelperUi();
      helperInFlight = (async () => {
        try {
          const res = await store.helperStatus({ recheck: !!recheck });
          state.helperStatus = res || null;
          if (res && res.route === 'pc' && wasNeeding) {
            state.helperJustConnected = true;
            state.helperDownloadStarted = false;
            helperDismissed = false;
            note(STR.helper.connectedToast);
            try {
              state.syncStatus = await store.syncStatus();
            } catch (_) {}
          } else if (res && res.route === 'app') {
            state.helperJustConnected = false;
            state.helperDownloadStarted = false;
          }
          return res;
        } catch (_) {
          return state.helperStatus;
        } finally {
          state.helperChecking = false;
          helperInFlight = null;
          renderHelperUi();
          if (helperPendingRecheck) {
            helperPendingRecheck = false;
            checkHelperStatus({ recheck: true });
          }
        }
      })();
      return helperInFlight;
    }

    function maybeRecheckHelperOnReturn() {
      if (isMobileUa || typeof store.helperStatus !== 'function') return;
      if (!state.helperDownloadStarted && !(state.helperStatus && state.helperStatus.needed)) return;
      const now = Date.now();
      if (now - lastReturnCheckAt < 2000) return;
      lastReturnCheckAt = now;
      checkHelperStatus({ recheck: true });
    }

    // ============================================================
    // パネル管理
    // ============================================================
    const panel = createPanelController({
      panelEl: sidePanel,
      store,
      getState: () => state,
      refresh: () => refreshAll(),
      onClose: () => renderHelperDock(),
      onStackChange: () => renderHelperDock(),
      onDraftTaken: () => { draftBanner.hidden = true; }, // 新しく書き始めた物が控えを置き換えた
      onStartViewChange: (vk) => saveView(vk),
      onPreviewTextScale: (scale) => applyTextScaleVars(scale),
      helperApi: {
        isMobile: isMobileUa,
        getState: () => ({
          status: state.helperStatus,
          checking: state.helperChecking,
          downloadStarted: state.helperDownloadStarted,
          justConnected: state.helperJustConnected,
        }),
        check: (opt) => checkHelperStatus(opt),
        startDownload: startHelperDownload,
        dismiss: dismissHelperDock,
        dismissConnected: dismissHelperConnected,
      },
      layerBridge: {
        onRootOpen: () => {
          layerStack.removeWhere((x) => x.kind === 'panel' || x.kind === 'guard');
          layerStack.push({ kind: 'panel', onPop: () => panel.popOneFromHistory() });
        },
        onPush: () => {
          layerStack.push({ kind: 'panel', onPop: () => panel.popOneFromHistory() });
        },
        onPopDirect: (count) => {
          let rem = count;
          layerStack.removeWhere((x) => {
            if (x.kind === 'guard') return true;
            if (rem > 0 && x.kind === 'panel') {
              rem--;
              return true;
            }
            return false;
          });
        },
        onRequestBack: () => layerStack.requestBack(),
      },
      jumpToDate: (ds) => {
        placeOnDate(ds);
        loadAndRender({ keepCache: true });
      },
    });

    // 書きかけの間は、確認を出すための「戻る」1回分（guard）を先に積んでおく。Chrome は、触らずに積んだ段を「戻る」で飛ばす＝戻った後に積み直すと、
    // 次の「戻る」でアプリごと閉じて書いた内容が消えた（2026-12-26 試験機）。だから積むのは触った時だけ・1回触るごとに1段
    let armedThisTouch = false;
    function armUnsaved() {
      if (armedThisTouch || !panel.hasUnsaved()) return;
      const top = layerStack.topKind();
      if (top !== null && top !== 'panel') return; // 小窓などが上にある間・もう積んである
      if (layerStack.count('panel') < panel.depth()) layerStack.push({ kind: 'panel', onPop: () => panel.popOneFromHistory() });
      else layerStack.push({ kind: 'guard', onPop: () => panel.popGuard() });
      armedThisTouch = true;
    }
    document.addEventListener('pointerdown', () => { armedThisTouch = false; }, true);
    document.addEventListener('keydown', () => { armedThisTouch = false; armUnsaved(); }, true);
    for (const type of ['pointerup', 'click', 'input', 'change']) document.addEventListener(type, armUnsaved);

    // 今の表示でその日を含む所（月ならその月・年ならその年・他はその週）を開く日にして、その日を選ぶ（描き直しは呼ぶ側）
    function placeOnDate(ds) {
      const parsed = parseIso(ds);
      state.curDate = state.view === 'year'
        ? new Date(parsed.getFullYear(), 0, 1)
        : state.view === 'month'
          ? new Date(parsed.getFullYear(), parsed.getMonth(), 1)
          : startOfWeek(parsed);
      state.selectedDate = ds;
    }

    closedRejoinBtn.onclick = () => {
      closePopover();
      panel.openRejoin();
    };
    draftResumeBtn.onclick = () => {
      closePopover();
      draftBanner.hidden = true;
      panel.resumeDraft().then((ok) => { if (!ok) draftBanner.hidden = false; });
    };
    draftDropBtn.onclick = () => {
      draftBanner.hidden = true;
      panel.clearDraft();
    };
    strRejoinBtn.onclick = () => {
      closePopover();
      panel.openRejoin();
    };
    strKeepBtn.onclick = () => {
      strandedDismissed = true;
      renderStrandedBanner();
      if (state.view === 'month') {
        drawAllPanes();
        updateMonthAgenda();
      }
    };

    // ポップオーバー（年月ジャンプ・同期状態）
    let activePopover = null;
    const popoverLayer = {
      kind: 'popover',
      onPop: () => {
        if (activePopover) {
          activePopover.remove();
          activePopover = null;
        }
        syncLampBtn.setAttribute('aria-expanded', 'false');
      },
    };
    function closePopover() {
      if (activePopover) {
        activePopover.remove();
        activePopover = null;
        layerStack.removeEntry(popoverLayer);
      }
      syncLampBtn.setAttribute('aria-expanded', 'false');
    }

    const searchInlineLayer = {
      kind: 'search-inline',
      onPop: () => {
        searchWrap.classList.remove('open');
      },
    };
    function collapseSearchInline() {
      if (searchWrap.classList.contains('open')) {
        searchWrap.classList.remove('open');
        layerStack.removeEntry(searchInlineLayer);
      }
    }

    document.addEventListener('click', (e) => {
      if (activePopover && !activePopover.contains(e.target) && !periodBtn.contains(e.target) && !syncLampBtn.contains(e.target)) {
        closePopover();
      }
      if (searchWrap.classList.contains('open') && !searchWrap.contains(e.target) && !searchInput.value.trim()) {
        collapseSearchInline();
      }
    });

    function openSyncPopover() {
      if (activePopover && activePopover.dataset.popKind === 'sync') {
        closePopover();
        return;
      }
      closePopover();
      const pop = el('div', 'popover sync-popover');
      pop.dataset.popKind = 'sync';
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', STR.sync.statusTitle);
      pop.addEventListener('click', (e) => {
        e.stopPropagation();
      });

      function positionSyncPop() {
        const r = syncLampBtn.getBoundingClientRect();
        const pr = pop.getBoundingClientRect();
        pop.style.top = Math.max(8, Math.min(window.innerHeight - pr.height - 8, r.bottom + 6)) + 'px';
        pop.style.left = Math.max(8, Math.min(window.innerWidth - pr.width - 8, r.right - pr.width)) + 'px';
      }

      function drawSyncPop() {
        pop.textContent = '';
        const s = state.syncStatus || { state: 'ok', lastReceivedAt: null, pendingCount: 0, joining: null };
        const pres = steadyPresentation();

        const head = el('div', 'sync-pop-head');
        const dot = el('span', `sync-lamp-dot is-${pres.tone}`);
        dot.setAttribute('aria-hidden', 'true');
        head.appendChild(dot);
        head.appendChild(el('span', 'sync-pop-title', STR.sync.statusTitle));
        pop.appendChild(head);

        const msgText = s.familyClosed
          ? STR.sync.familyClosedBar(s.familyClosed.byName)
          : s.maybeStranded && !s.removedSelf
            ? STR.sync.maybeStranded
            : pres.text;
        pop.appendChild(el('p', 'sync-pop-msg' + (pres.isWarn ? ' is-warn' : ''), msgText));

        if (s.heldCount >= 1) {
          pop.appendChild(el('p', 'sync-pop-sub', STR.sync.heldNotice(s.heldCount)));
        }

        const hasRejoin = pres.action === 'rejoin';
        const showHelper = !isMobileUa && !hasRejoin && !!(state.helperStatus && state.helperStatus.needed);
        if (hasRejoin || showHelper) {
          const acts = el('div', 'sync-pop-actions');
          if (hasRejoin) {
            const rejoinBtn = el('button', 'kit-btn primary', STR.sync.rejoinBtn);
            rejoinBtn.type = 'button';
            rejoinBtn.onclick = () => {
              closePopover();
              panel.openRejoin();
            };
            acts.appendChild(rejoinBtn);
          }
          if (showHelper) {
            const hBtn = el('button', 'kit-btn', STR.helper.barBtn);
            hBtn.type = 'button';
            hBtn.onclick = () => {
              closePopover();
              helperDismissed = false;
              panel.openHelperGuide();
              renderHelperDock();
            };
            acts.appendChild(hBtn);
          }
          pop.appendChild(acts);
        }

        if (pop.isConnected) positionSyncPop();
      }

      pop._refresh = drawSyncPop;
      document.body.appendChild(pop);
      drawSyncPop();
      activePopover = pop;
      syncLampBtn.setAttribute('aria-expanded', 'true');
      layerStack.push(popoverLayer);
    }

    syncLampBtn.onclick = () => openSyncPopover();

    function openJumpPopover() {
      if (activePopover && activePopover.dataset.popKind === 'jump') {
        closePopover();
        return;
      }
      closePopover();
      let jy = state.curDate.getFullYear();
      let mode = 'months';
      let yearCenter = jy;
      const pop = el('div', 'popover jump-popover');
      pop.dataset.popKind = 'jump';
      pop.addEventListener('click', (e) => {
        e.stopPropagation();
      });

      function positionJumpPop() {
        const r = periodBtn.getBoundingClientRect();
        const pr = pop.getBoundingClientRect();
        pop.style.top = Math.max(8, Math.min(window.innerHeight - pr.height - 8, r.bottom + 6)) + 'px';
        pop.style.left = Math.max(8, Math.min(window.innerWidth - pr.width - 8, r.left)) + 'px';
      }

      function drawJump() {
        pop.textContent = '';
        const bar = el('div', 'jump-year-bar');
        const py = el('button', 'tb-btn jump-nav-btn', '‹');
        py.type = 'button';
        const ny = el('button', 'tb-btn jump-nav-btn', '›');
        ny.type = 'button';

        if (mode === 'years') {
          const startY = yearCenter - 10;
          const endY = yearCenter + 10;
          py.setAttribute('aria-label', STR.jumpPrevYears);
          py.onclick = (e) => {
            e.stopPropagation();
            yearCenter -= 10;
            drawJump();
          };
          const toggle = el('button', 'jump-year-toggle is-open', `${startY}〜${endY}年 ▴`);
          toggle.type = 'button';
          toggle.setAttribute('aria-label', STR.jumpBackToMonths);
          toggle.setAttribute('aria-expanded', 'true');
          toggle.onclick = (e) => {
            e.stopPropagation();
            mode = 'months';
            drawJump();
          };
          ny.setAttribute('aria-label', STR.jumpNextYears);
          ny.onclick = (e) => {
            e.stopPropagation();
            yearCenter += 10;
            drawJump();
          };
          bar.appendChild(py);
          bar.appendChild(toggle);
          bar.appendChild(ny);
          pop.appendChild(bar);

          const ygrid = el('div', 'jump-years');
          let activeBtn = null;
          for (let y = startY; y <= endY; y++) {
            const isCur = y === jy;
            const b = el('button', isCur ? 'on' : '', `${y}年`);
            b.type = 'button';
            b.dataset.year = String(y);
            b.onclick = (e) => {
              e.stopPropagation();
              jy = y;
              mode = 'months';
              drawJump();
            };
            if (isCur) activeBtn = b;
            ygrid.appendChild(b);
          }
          pop.appendChild(ygrid);
          if (pop.isConnected) {
            positionJumpPop();
            if (activeBtn) {
              requestAnimationFrame(() => {
                if (activeBtn.isConnected) activeBtn.scrollIntoView({ block: 'center' });
              });
            }
          }
          return;
        }

        py.setAttribute('aria-label', STR.prevYear);
        py.onclick = (e) => {
          e.stopPropagation();
          jy -= 1;
          drawJump();
        };
        const toggle = el('button', 'jump-year-toggle', `${jy}年 ▾`);
        toggle.type = 'button';
        toggle.setAttribute('aria-label', STR.jumpYearList);
        toggle.setAttribute('aria-expanded', 'false');
        toggle.onclick = (e) => {
          e.stopPropagation();
          mode = 'years';
          yearCenter = jy;
          drawJump();
        };
        ny.setAttribute('aria-label', STR.nextYear);
        ny.onclick = (e) => {
          e.stopPropagation();
          jy += 1;
          drawJump();
        };
        bar.appendChild(py);
        bar.appendChild(toggle);
        bar.appendChild(ny);
        pop.appendChild(bar);

        const mgrid = el('div', 'jump-months');
        for (let m = 0; m < 12; m++) {
          const isCur = jy === state.curDate.getFullYear() && m === state.curDate.getMonth();
          const b = el('button', isCur ? 'on' : '', `${m + 1}月`);
          b.type = 'button';
          b.onclick = (e) => {
            e.stopPropagation();
            state.curDate = new Date(jy, m, 1);
            state.selectedDate = defaultSelectedDateForMove('month', state.curDate);
            closePopover();
            loadAndRender({ keepCache: true });
          };
          mgrid.appendChild(b);
        }
        pop.appendChild(mgrid);
        if (pop.isConnected) positionJumpPop();
      }

      document.body.appendChild(pop);
      drawJump();
      activePopover = pop;
      layerStack.push(popoverLayer);
    }

    // ============================================================
    // 3枚並び帯のスライド・スワイプ・日付移動
    // ============================================================
    function defaultSelectedDateForMove(view, curDate) {
      const t = todayDate();
      if (view === 'year') {
        return t.getFullYear() === curDate.getFullYear() ? iso(t) : `${curDate.getFullYear()}-01-01`;
      }
      if (view === 'month') {
        return (t.getFullYear() === curDate.getFullYear() && t.getMonth() === curDate.getMonth())
          ? iso(t)
          : iso(new Date(curDate.getFullYear(), curDate.getMonth(), 1));
      }
      return iso(startOfWeek(curDate));
    }

    function dateForOffset(view, baseDate, offset) {
      if (view === 'month') {
        return new Date(baseDate.getFullYear(), baseDate.getMonth() + offset, 1);
      }
      if (view === 'year') {
        return new Date(baseDate.getFullYear() + offset, 0, 1);
      }
      return startOfWeek(addDays(baseDate, offset * 7));
    }

    function rangeForDate(view, d) {
      if (view === 'month') {
        const first = new Date(d.getFullYear(), d.getMonth(), 1);
        const start = startOfWeek(first);
        return [iso(start), iso(addDays(start, 41))];
      }
      if (view === 'year') {
        return [`${d.getFullYear()}-01-01`, `${d.getFullYear()}-12-31`];
      }
      if (view === 'list') {
        const ws = startOfWeek(d);
        return [iso(ws), iso(addDays(ws, 31))];
      }
      const ws = startOfWeek(d);
      return [iso(ws), iso(addDays(ws, 6))];
    }

    function rangeKey(r) {
      return `${r[0]}|${r[1]}`;
    }

    const rangeCache = new Map();
    let sliding = false;
    const SLIDE_MS = 260;

    function reducedMotion() {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    function trackAt(px) {
      calTrack.style.transform = `translateX(calc(-100% + ${px}px))`;
    }

    function commitMove(delta) {
      state.curDate = dateForOffset(state.view, state.curDate, delta);
      state.selectedDate = defaultSelectedDateForMove(state.view, state.curDate);
      const centerKey = rangeKey(rangeForDate(state.view, state.curDate));
      const cached = rangeCache.get(centerKey);
      if (cached) {
        state.events = cached.events;
        state.dayMap = cached.dayMap;
        renderHeaderLabels();
        renderSyncBar();
        drawAllPanes();
        updateMonthAgenda();
      }
      loadAndRender({ keepCache: true });
    }

    function slide(delta) {
      if (sliding) return;
      hideHoverPop();
      if (reducedMotion()) {
        trackAt(0);
        commitMove(delta);
        return;
      }
      const w = calViewport.clientWidth || window.innerWidth;
      sliding = true;
      calTrack.classList.add('slide');
      trackAt(-delta * w);
      setTimeout(() => {
        calTrack.classList.remove('slide');
        sliding = false;
        commitMove(delta);
        trackAt(0);
      }, SLIDE_MS);
    }

    todayBtn.onclick = () => {
      const t = todayDate();
      state.selectedDate = iso(t);
      state.curDate = state.view === 'year'
        ? new Date(t.getFullYear(), 0, 1)
        : state.view === 'month'
          ? new Date(t.getFullYear(), t.getMonth(), 1)
          : startOfWeek(t);
      loadAndRender({ keepCache: true });
    };
    prevBtn.onclick = () => slide(-1);
    nextBtn.onclick = () => slide(1);
    periodBtn.onclick = openJumpPopover;
    settingsBtn.onclick = () => { closePopover(); panel.openSettings(); };
    addBtn.onclick = () => { closePopover(); panel.openEditor({ date: state.selectedDate }); };

    searchBtn.onclick = () => {
      closePopover();
      const isWide = window.innerWidth >= 900;
      if (isWide) {
        if (!searchWrap.classList.contains('open')) {
          searchWrap.classList.add('open');
          layerStack.push(searchInlineLayer);
          searchInput.focus();
        } else {
          panel.openSearch(searchInput.value);
        }
      } else {
        panel.openSearch(searchInput.value);
      }
    };
    searchInput.addEventListener('input', () => {
      if (searchInput.value.trim()) {
        panel.openSearch(searchInput.value);
      }
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        panel.openSearch(searchInput.value);
      }
    });
    searchClearBtn.onclick = () => {
      searchInput.value = '';
      collapseSearchInline();
      panel.closeSearch();
    };

    // 指に付いてくる横スワイプ（前・今・次の3枚並び帯。2本指は無視・縦は通常スクロール）
    let touchSx = 0;
    let touchSy = 0;
    let touchSt = 0;
    let touchDx = 0;
    let touchLock = 0; // 0: 判定前, 1: 横スワイプ確定, -1: 縦/無視

    function snapBackSwipe() {
      if (touchDx === 0) return;
      if (reducedMotion()) {
        trackAt(0);
        touchDx = 0;
        return;
      }
      sliding = true;
      calTrack.classList.add('slide');
      trackAt(0);
      setTimeout(() => {
        calTrack.classList.remove('slide');
        sliding = false;
        touchDx = 0;
      }, SLIDE_MS);
    }

    calViewport.addEventListener('touchstart', (e) => {
      if (sliding || !e.touches || e.touches.length !== 1) {
        touchLock = -1;
        return;
      }
      const famWrap = e.target.closest && e.target.closest('.family-wrap');
      if (famWrap && famWrap.scrollWidth > famWrap.clientWidth + 2) {
        touchLock = -1;
        return;
      }
      touchSx = e.touches[0].clientX;
      touchSy = e.touches[0].clientY;
      touchSt = Date.now();
      touchDx = 0;
      touchLock = 0;
    }, { passive: true });

    calViewport.addEventListener('touchmove', (e) => {
      if (touchLock < 0 || !e.touches || !e.touches.length) return;
      if (e.touches.length > 1) {
        if (touchLock === 1) snapBackSwipe();
        touchLock = -1;
        return;
      }
      const x = e.touches[0].clientX - touchSx;
      const y = e.touches[0].clientY - touchSy;
      if (!touchLock && (Math.abs(x) > 8 || Math.abs(y) > 8)) {
        touchLock = Math.abs(x) > Math.abs(y) ? 1 : -1;
        if (touchLock === 1) hideHoverPop();
      }
      if (touchLock !== 1) return;
      e.preventDefault();
      touchDx = x;
      trackAt(x);
    }, { passive: false });

    function releaseSwipe() {
      if (touchLock !== 1) return;
      touchLock = 0;
      const dx = touchDx;
      const w = calViewport.clientWidth || window.innerWidth;
      const fast = Math.abs(dx) > 30 && (Date.now() - touchSt) < 250;
      if (Math.abs(dx) > Math.min(80, w * 0.2) || fast) {
        touchDx = 0;
        slide(dx < 0 ? 1 : -1);
        return;
      }
      snapBackSwipe();
    }
    calViewport.addEventListener('touchend', releaseSwipe, { passive: true });
    calViewport.addEventListener('touchcancel', releaseSwipe, { passive: true });

    // ============================================================
    // レンダリング関数群
    // ============================================================
    function renderMemberFilter() {
      memberFilter.textContent = '';
      const noneSelected = state.selectedMembers.size === 0;
      const allBtn = el('button', 'mf-btn all-btn' + (noneSelected ? ' on' : ''), STR.allMembers);
      allBtn.type = 'button';
      allBtn.onclick = () => {
        state.selectedMembers.clear();
        saveFilter(state.selectedMembers);
        renderMemberFilter();
        drawAllPanes();
        updateMonthAgenda();
      };
      memberFilter.appendChild(allBtn);

      state.members.forEach((m) => {
        const isOn = !noneSelected && state.selectedMembers.has(m.id);
        const isOff = !noneSelected && !isOn;
        const btn = el('button', 'mf-btn' + (isOn ? ' on' : '') + (isOff ? ' off' : ''));
        btn.type = 'button';
        btn.title = m.name;
        btn.setAttribute('aria-label', `${STR.filterMemberPrefix}${m.name}`);
        btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
        const av = el('span', 'avatar', memberShort(m.name));
        av.style.setProperty('--mc', m.color);
        btn.appendChild(av);
        btn.appendChild(el('span', 'mf-name', m.name));
        btn.onclick = () => {
          if (state.selectedMembers.has(m.id)) state.selectedMembers.delete(m.id);
          else state.selectedMembers.add(m.id);
          if (state.selectedMembers.size === state.members.length) {
            state.selectedMembers.clear();
          }
          saveFilter(state.selectedMembers);
          renderMemberFilter();
          drawAllPanes();
          updateMonthAgenda();
        };
        memberFilter.appendChild(btn);
      });
      memberFilter.scrollLeft = 0;
      requestAnimationFrame(updateMemberFilterEdges);
    }

    function renderHeaderLabels() {
      const d = state.curDate;
      if (state.view === 'month') {
        periodTextEl.textContent = `${d.getFullYear()}年${d.getMonth() + 1}月`;
        prevBtn.setAttribute('aria-label', STR.prevMonth);
        nextBtn.setAttribute('aria-label', STR.nextMonth);
      } else if (state.view === 'year') {
        periodTextEl.textContent = `${d.getFullYear()}年`;
        prevBtn.setAttribute('aria-label', STR.prevYear);
        nextBtn.setAttribute('aria-label', STR.nextYear);
      } else {
        const ws = startOfWeek(d);
        const we = addDays(ws, 6);
        if (ws.getMonth() === we.getMonth()) {
          periodTextEl.textContent = `${ws.getMonth() + 1}月${ws.getDate()}日〜${we.getDate()}日`;
        } else {
          periodTextEl.textContent = `${ws.getMonth() + 1}/${ws.getDate()}〜${we.getMonth() + 1}/${we.getDate()}`;
        }
        prevBtn.setAttribute('aria-label', STR.prevWeek);
        nextBtn.setAttribute('aria-label', STR.nextWeek);
      }
      fitPeriodLabel();

      VIEW_ORDER.forEach((vk) => {
        const on = state.view === vk;
        viewBtns[vk].classList.toggle('on', on);
        viewBtns[vk].setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }

    function renderClosedBanner() {
      const s = state.syncStatus || {};
      // 入り直しをやめた・期限が切れた端末も、どのグループにも入っていない（予定が誰にも届かない）ので知らせる
      const notIn = s.joining === 'rejected' || s.joining === 'expired';
      const show = Boolean(s.familyClosed || s.removedSelf || notIn);
      const changed = closedBanner.hidden === show;
      closedBanner.hidden = !show;
      if (show) {
        closedMsgText.textContent = s.familyClosed ? STR.sync.familyClosedBar(s.familyClosed.byName) : s.removedSelf ? STR.sync.removedSelf : STR.sync.notInGroup;
      }
      return changed;
    }

    function renderStrandedBanner() {
      const s = state.syncStatus || {};
      const show = Boolean(s.maybeStranded && !s.familyClosed && !s.removedSelf && !strandedDismissed);
      const changed = strandedBanner.hidden === show;
      strandedBanner.hidden = !show;
      return changed;
    }

    // 送る・受けるが短い間に何度も続く間（開いた直後など）は、ランプを黄色のまま動かさない。落ち着いて3秒たってから、結果の色にする
    const LAMP_SETTLE_MS = 3000;
    const LAMP_RECHECK_MS = 10000; // 黄色のまま知らせが来ない時は、状態を読み直す（知らせの取りこぼし）
    const clock = () => performance.now(); // 端末の時計が直されても戻らない時計
    let lampBusyAt = -Infinity;
    let lampTimer = null;
    const lampLater = (fn, ms) => { clearTimeout(lampTimer); lampTimer = setTimeout(() => { lampTimer = null; fn(); }, ms); };
    function steadyPresentation() {
      const pres = syncStatusPresentation(state.syncStatus);
      if (pres.tone === 'sending') {
        lampBusyAt = clock();
        lampLater(async () => { try { state.syncStatus = await store.syncStatus(); } catch (_) {} renderSyncBar(); }, LAMP_RECHECK_MS);
        return pres;
      }
      const left = lampBusyAt + LAMP_SETTLE_MS - clock();
      if (left <= 0 || pres.tone === 'warn') { clearTimeout(lampTimer); lampTimer = null; return pres; }
      lampLater(renderSyncBar, left + 20);
      return { ...pres, tone: 'sending', text: STR.sync.checking };
    }

    function renderSyncBar() {
      const pres = steadyPresentation();
      syncLampDot.className = `sync-lamp-dot is-${pres.tone}`;
      syncLampBtn.dataset.syncTone = pres.tone;
      syncLampBtn.setAttribute('aria-label', STR.sync.lampAria(pres.text));
      syncLampBtn.title = pres.text;
      const cChanged = renderClosedBanner();
      const sChanged = renderStrandedBanner();
      if (activePopover && activePopover.dataset.popKind === 'sync' && typeof activePopover._refresh === 'function') {
        activePopover._refresh();
      }
      if ((cChanged || sChanged) && state.view === 'month') {
        drawAllPanes();
        updateMonthAgenda();
      }
    }

    function isPortraitMonth() {
      return state.view === 'month' && window.innerWidth < 900 && window.innerHeight > window.innerWidth;
    }

    function selectPortraitDay(ds) {
      state.selectedDate = ds;
      const centerPane = calPanes[1].el;
      centerPane.querySelectorAll('.mcell.sel').forEach((c) => c.classList.remove('sel'));
      const hit = centerPane.querySelector(`.mcell[data-date="${ds}"]`);
      if (hit) hit.classList.add('sel');
      updateMonthAgenda();
    }

    function updateMonthAgenda() {
      const portrait = isPortraitMonth();
      monthAgenda.hidden = !portrait;
      if (!portrait) {
        monthAgenda.textContent = '';
        return;
      }
      const centerRange = rangeForDate('month', state.curDate);
      const cached = rangeCache.get(rangeKey(centerRange));
      const data = cached || { events: state.events, dayMap: state.dayMap };
      monthAgenda.textContent = '';
      renderMonthAgenda(monthAgenda, {
        selectedDate: state.selectedDate,
        events: data.events,
        dayMap: data.dayMap,
        byId: state.byId,
        selectedMembers: state.selectedMembers,
        settings: state.settings,
        onOpenEvent: (ev) => {
          state.selectedDate = ev.date || String(ev.start).slice(0, 10);
          panel.openDetail(ev);
        },
        onQuickAdd: (ds) => {
          state.selectedDate = ds;
          panel.openEditor({ date: ds });
        },
      });
    }

    function syncStageLayout() {
      const portrait = isPortraitMonth();
      monthDow.hidden = state.view !== 'month';
      stage.classList.toggle('is-portrait-month', portrait);
      monthAgenda.hidden = !portrait;
    }

    function drawPane(offset) {
      const slot = calPanes.find((p) => p.offset === offset);
      if (!slot) return;
      const isCenter = offset === 0;
      const paneEl = slot.el;
      paneEl.textContent = '';

      const targetDate = dateForOffset(state.view, state.curDate, offset);
      const cached = rangeCache.get(rangeKey(rangeForDate(state.view, targetDate)));
      const data = cached || (isCenter ? { events: state.events, dayMap: state.dayMap } : { events: [], dayMap: {} });

      const portrait = isPortraitMonth();
      const ctx = {
        curDate: targetDate,
        selectedDate: state.selectedDate,
        events: data.events,
        dayMap: data.dayMap,
        members: state.members,
        byId: state.byId,
        selectedMembers: state.selectedMembers,
        settings: state.settings,
        omitDow: state.view === 'month',
        isCenter,
        isPortrait: portrait,
        getSelectedDate: () => state.selectedDate,
        weekScrollTop: state.weekScrollTop,
        onWeekScroll: (top) => {
          state.weekScrollTop = top;
          calPanes.forEach((p) => {
            if (p.el === paneEl) return;
            const wb = p.el.querySelector('.week-body');
            if (wb) wb.scrollTop = top;
          });
        },
        onSelectDay: (ds, keepClosed) => {
          if (portrait && keepClosed) {
            selectPortraitDay(ds);
          } else {
            state.selectedDate = ds;
            if (!keepClosed) panel.openDay(ds);
            else {
              drawAllPanes();
              updateMonthAgenda();
            }
          }
        },
        onOpenDay: (ds) => {
          if (portrait) selectPortraitDay(ds);
          else state.selectedDate = ds;
          panel.openDay(ds);
        },
        onOpenEvent: (ev) => {
          state.selectedDate = ev.date || String(ev.start).slice(0, 10);
          panel.openDetail(ev);
        },
        onQuickAdd: (ds, memberId, startTime) => {
          state.selectedDate = ds;
          if (portrait) selectPortraitDay(ds);
          panel.openEditor({ date: ds, memberId, startTime });
        },
        onJumpMonth: (year, monthIndex) => {
          state.curDate = new Date(year, monthIndex, 1);
          state.view = 'month';
          state.selectedDate = defaultSelectedDateForMove('month', state.curDate);
          saveView('month');
          loadAndRender({ keepCache: true });
        },
      };

      if (state.view === 'month') renderMonth(paneEl, ctx);
      else if (state.view === 'list') renderList(paneEl, ctx);
      else if (state.view === 'week') renderWeek(paneEl, ctx);
      else if (state.view === 'family') renderFamily(paneEl, ctx);
      else if (state.view === 'year') renderYear(paneEl, ctx);
    }

    function drawAllPanes() {
      hideHoverPop();
      syncStageLayout();
      [-1, 0, 1].forEach((off) => drawPane(off));
    }

    async function fetchRangeIntoCache(from, to) {
      const k = `${from}|${to}`;
      if (rangeCache.has(k)) return rangeCache.get(k);
      const [evs, dayInfos] = await Promise.all([
        store.events(from, to),
        store.days(from, to),
      ]);
      const dayMap = {};
      (dayInfos || []).forEach((di) => { dayMap[di.date] = di; });
      const val = { events: evs || [], dayMap };
      rangeCache.set(k, val);
      return val;
    }

    let loadSeq = 0;
    async function loadAndRender({ keepCache = false } = {}) {
      const mySeq = ++loadSeq;
      if (!keepCache) rangeCache.clear();
      const [from, to] = rangeForDate(state.view, state.curDate);
      const centerData = await fetchRangeIntoCache(from, to);
      if (mySeq !== loadSeq) return;
      state.events = centerData.events;
      state.dayMap = centerData.dayMap;

      renderHeaderLabels();
      renderSyncBar();
      drawAllPanes();
      updateMonthAgenda();

      // 前後の2枚をバックグラウンドで先読みし、完了後に描き足す
      [-1, 1].forEach((offset) => {
        const d = dateForOffset(state.view, state.curDate, offset);
        const [nf, nt] = rangeForDate(state.view, d);
        const nk = `${nf}|${nt}`;
        if (rangeCache.has(nk)) return;
        fetchRangeIntoCache(nf, nt).then(() => {
          if (mySeq !== loadSeq || sliding) return;
          drawPane(offset);
        }).catch(() => {});
      });
    }

    async function refreshAll() {
      const [s, ms, ds, ss] = await Promise.all([
        store.getSettings(),
        store.members(),
        store.devices(),
        store.syncStatus(),
      ]);
      state.settings = s;
      state.members = ms;
      state.devices = ds;
      state.syncStatus = ss;
      rebuildById();
      applyDisplayPrefs(state.settings);
      renderMemberFilter();
      await loadAndRender({ keepCache: false });
    }

    const draft = panel.readDraft();
    if (draft) {
      const t = Array.from(draft.form.title.trim());
      draftText.textContent = STR.draftMsg(t.length > 40 ? t.slice(0, 40).join('') + '…' : t.join(''));
      draftBanner.hidden = false;
    }

    // Store 購読（家族の変更・同期状態の変化）
    store.on('change', () => {
      refreshAll();
    });
    store.on('bridge', (st) => {
      bridgeIsDead = !!(st && st.dead);
      bridgeBanner.hidden = !bridgeIsDead; // 橋が戻ったら（新しい橋が開いた・返事が来た）消す
      if (bridgeIsDead && !reopenUrl && typeof store.appOpenUrl === 'function') {
        store.appOpenUrl().then((u) => { reopenUrl = u || ''; }).catch(() => {});
      }
    });

    // 新しい版: 何もしていない時（画面へ戻ってきてまだ触っていない・置きっぱなし）は、そのまま読み込み直して新しくする。
    // 予定の画面・メニューが開いている、触っている最中なら案内だけ出す。同じ版で自動の読み込み直しは1回だけ（繰り返さない）
    const UPDATE_IDLE_MS = 5 * 60 * 1000;
    const UPDATED_KEY = 'tsunagu.updatedTo';
    let touchedAt = Date.now();
    for (const type of ['pointerdown', 'keydown', 'wheel']) {
      document.addEventListener(type, () => { touchedAt = Date.now(); }, { capture: true, passive: true });
    }
    const isIdle = () => !document.hidden && !panel.isOpen() && !activePopover && Date.now() - touchedAt >= UPDATE_IDLE_MS;
    let updating = false;
    async function applyUpdate({ auto, latest = '' }) {
      if (updating) return;
      updating = true;
      try {
        // 印は読み込み直す直前に付ける（取り直せなかった・触り始めてやめた時は、次に戻った時にまた試す）
        const still = () => {
          if (!auto) return true;
          if (!isIdle()) return false;
          try { sessionStorage.setItem(UPDATED_KEY, latest); } catch (_) { return false; }
          return true;
        };
        if (!(await store.applyUpdate({ still }))) updateBanner.hidden = false;
      } catch (_) {
        if (!auto) note(STR.set.updateFailed);
      } finally {
        updating = false;
      }
    }
    updateBtn.onclick = () => applyUpdate({ auto: false });
    store.on('update', ({ latest }) => {
      updateText.textContent = STR.set.checkUpdateAvailable(latest);
      let tried = '';
      try { tried = sessionStorage.getItem(UPDATED_KEY) || ''; } catch (_) { tried = latest; }
      if (isIdle() && tried !== latest) {
        applyUpdate({ auto: true, latest });
        return;
      }
      updateBanner.hidden = false;
    });
    // 自動バックアップが続けてできていない時は、設定を開かなくても気づけるように1日1回だけ知らせる
    async function warnBackup() {
      if (typeof store.backupStatus !== 'function') return;
      const st = await store.backupStatus().catch(() => null);
      if (!st || !st.on || st.busy || !(st.stale || st.shrunk || st.failedAt)) return;
      const KEY = 'tsunagu.backupWarned', today = iso(todayDate());
      try { if (localStorage.getItem(KEY) === today) return; localStorage.setItem(KEY, today); } catch (_) {}
      note(STR.set.autoBackupTrouble);
    }
    setTimeout(warnBackup, 15000);
    store.on('sync', async (nextSync) => {
      state.syncStatus = nextSync || (await store.syncStatus());
      renderSyncBar();
      maybeOpenPickSelf(state.syncStatus);
    });

    // 端末の明暗変化（themeAuto）
    if (darkMql && darkMql.addEventListener) {
      darkMql.addEventListener('change', () => {
        applyDisplayPrefs(state.settings);
      });
    }

    // 日付の変わり目・タブ復帰時の自動更新
    let lastDayIso = iso(todayDate());
    // 日が変わっていたら true。選んだ日が前の「今日」のままなら新しい今日へ移す（自分で選んだ日は動かさない）
    function rollDay() {
      const nowIso = iso(todayDate());
      if (nowIso === lastDayIso) return false;
      if (state.selectedDate === lastDayIso) placeOnDate(nowIso);
      lastDayIso = nowIso;
      return true;
    }
    setInterval(() => {
      moveNowLines();
      if (rollDay()) {
        loadAndRender({ keepCache: false });
      } else {
        renderSyncBar();
      }
    }, 60 * 1000);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        rollDay();
        refreshAll();
        if (bridgeIsDead) bridgeBanner.hidden = false;
        maybeRecheckHelperOnReturn();
      }
    });
    window.addEventListener('focus', () => {
      maybeRecheckHelperOnReturn();
    });

    // 画面幅・縦幅や向きの変化で帯・縦長下部一覧・月マスの1マス件数を再描画する
    let lastWindowW = window.innerWidth;
    let lastWindowH = window.innerHeight;
    let resizeTimer = 0;
    window.addEventListener('resize', () => {
      const wChanged = window.innerWidth !== lastWindowW;
      const hChanged = window.innerHeight !== lastWindowH;
      if (!wChanged && !hChanged) return;
      lastWindowW = window.innerWidth;
      lastWindowH = window.innerHeight;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        fitPeriodLabel();
        updateMemberFilterEdges();
        if (activePopover && activePopover.dataset.popKind === 'sync' && typeof activePopover._refresh === 'function') {
          activePopover._refresh();
        }
        if (state.view === 'month' || state.view === 'week' || wChanged) {
          drawAllPanes();
          updateMonthAgenda();
        }
      }, 150);
    });

    renderMemberFilter();
    // ホーム画面のウィジェットで押した日（起動の URL の ?d=）: 最初の描き直しの前にその日へ移る。リストならその日の所まで送る
    const launchDay = takeLaunchDay();
    if (launchDay) placeOnDate(launchDay);
    await loadAndRender();
    if (launchDay && state.view === 'list') {
      const groups = Array.from(calPanes[1].el.querySelectorAll('[data-list-date]'));
      const hit = groups.find((g) => g.dataset.listDate >= launchDay);    // その日に予定が無ければ、次に予定のある日
      if (hit) hit.scrollIntoView({ block: 'start' });
    }
    hideSplash();
    maybeOpenPickSelf(state.syncStatus);
    checkHelperStatus({ recheck: false });
  }
}

boot().catch((e) => {
  hideSplash(); // 起動に失敗しても絵は残さない
  throw e;
});
