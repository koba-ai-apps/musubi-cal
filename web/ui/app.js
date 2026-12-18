// むす日 メインアプリ（window.Store だけを通して読み書きする）
import { STR } from './strings.js';
import { ICONS, iconEl } from './icons.js';
import {
  addDays,
  el,
  iso,
  memberShort,
  parseIso,
  resolveTextScale,
  startOfWeek,
  syncStatusPresentation,
  THEME_ORDER,
  THEME_PREVIEW,
  todayDate,
  VIEW_ORDER,
} from './kit.js';
import { renderSetup } from './setup.js';
import { hideHoverPop, renderFamily, renderList, renderMonth, renderMonthAgenda, renderWeek, renderYear } from './views.js';
import { createPanelController } from './panels.js';

const FILTER_STORAGE_KEY = 'tsunagu.memberFilter';
const VIEW_STORAGE_KEY = 'tsunagu.lastView';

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
      applyTheme: (th, auto) => applyThemeAttr(th, auto),
      onDone: () => startMain(),
    });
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
    };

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

    // 右端アイコン群（パレット・検索・設定）
    const actions = el('div', 'tb-actions');

    const paletteBtn = el('button', 'tb-icon palette');
    paletteBtn.type = 'button';
    paletteBtn.setAttribute('aria-label', STR.switchTheme);
    paletteBtn.innerHTML = ICONS.palette(20);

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

    actions.appendChild(paletteBtn);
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

    // メンバー絞り込み
    const memberFilter = el('div', 'member-filter');

    rowSub.appendChild(viewSeg);
    rowSub.appendChild(memberFilter);

    topbar.appendChild(rowMain);
    topbar.appendChild(rowSub);
    root.appendChild(topbar);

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

    stage.appendChild(monthDow);
    stage.appendChild(calViewport);
    stage.appendChild(monthAgenda);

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

    // ============================================================
    // 下部バー（同期状態 ＋ 予定を追加）
    // ============================================================
    const bottombar = el('footer', 'bottombar');
    const syncEl = el('div', 'sync-status');
    const syncDot = el('span', 'sync-dot');
    const syncText = el('span', 'sync-text');
    const syncActionBtn = el('button', 'kit-btn sync-action-btn', STR.sync.rejoinBtn);
    syncActionBtn.type = 'button';
    syncActionBtn.hidden = true;
    syncEl.appendChild(syncDot);
    syncEl.appendChild(syncText);
    syncEl.appendChild(syncActionBtn);

    const addBtn = el('button', 'add-fab');
    addBtn.type = 'button';
    addBtn.textContent = `＋ ${STR.addEvent}`;

    bottombar.appendChild(syncEl);
    bottombar.appendChild(addBtn);
    root.appendChild(bottombar);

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

      window.addEventListener('popstate', () => {
        if (skipPop > 0) {
          skipPop--;
          return;
        }
        historyDepth = Math.max(0, historyDepth - 1);
        const top = layers.pop();
        if (top && typeof top.onPop === 'function') top.onPop();
      });

      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || !layers.length) return;
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        requestBack();
      });

      return { push, removeEntry, removeWhere, requestBack };
    })();

    // ============================================================
    // パネル管理
    // ============================================================
    const panel = createPanelController({
      panelEl: sidePanel,
      store,
      getState: () => state,
      refresh: () => refreshAll(),
      onStartViewChange: (vk) => saveView(vk),
      onPreviewTextScale: (scale) => applyTextScaleVars(scale),
      layerBridge: {
        onRootOpen: () => {
          layerStack.removeWhere((x) => x.kind === 'panel');
          layerStack.push({ kind: 'panel', onPop: () => panel.popOneFromHistory() });
        },
        onPush: () => {
          layerStack.push({ kind: 'panel', onPop: () => panel.popOneFromHistory() });
        },
        onPopDirect: (count) => {
          let rem = count;
          layerStack.removeWhere((x) => {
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
        const parsed = parseIso(ds);
        state.curDate = state.view === 'year'
          ? new Date(parsed.getFullYear(), 0, 1)
          : state.view === 'month'
            ? new Date(parsed.getFullYear(), parsed.getMonth(), 1)
            : startOfWeek(parsed);
        state.selectedDate = ds;
        loadAndRender({ keepCache: true });
      },
    });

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
    syncActionBtn.onclick = (e) => {
      e.stopPropagation();
      closePopover();
      panel.openRejoin();
    };
    syncEl.onclick = () => {
      const s = state.syncStatus;
      if (s && (s.familyClosed || s.maybeStranded)) {
        closePopover();
        panel.openRejoin();
      }
    };

    // ポップオーバー（テーマ切替・年月ジャンプ）
    let activePopover = null;
    const popoverLayer = {
      kind: 'popover',
      onPop: () => {
        if (activePopover) {
          activePopover.remove();
          activePopover = null;
        }
      },
    };
    function closePopover() {
      if (activePopover) {
        activePopover.remove();
        activePopover = null;
        layerStack.removeEntry(popoverLayer);
      }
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
      if (activePopover && !activePopover.contains(e.target) && !paletteBtn.contains(e.target) && !periodBtn.contains(e.target)) {
        closePopover();
      }
      if (searchWrap.classList.contains('open') && !searchWrap.contains(e.target) && !searchInput.value.trim()) {
        collapseSearchInline();
      }
    });

    function openThemePopover() {
      if (activePopover && activePopover.dataset.popKind === 'theme') {
        closePopover();
        return;
      }
      closePopover();
      const pop = el('div', 'popover');
      pop.dataset.popKind = 'theme';
      pop.appendChild(el('div', 'popover-title', STR.set.theme));
      const grid = el('div', 'theme-grid');
      THEME_ORDER.forEach((k) => {
        const p = THEME_PREVIEW[k];
        const b = el('button', 'theme-chip' + (state.settings.theme === k ? ' on' : ''));
        b.type = 'button';
        b.title = STR.themes[k].desc;
        b.style.background = p.card;
        b.style.color = p.fg;
        const sw = el('span', 'theme-swatch');
        sw.style.background = p.accent;
        b.appendChild(sw);
        b.appendChild(document.createTextNode(STR.themes[k].name));
        b.onclick = async () => {
          await store.setSettings({ theme: k, themeAuto: false });
          closePopover();
          await refreshAll();
        };
        grid.appendChild(b);
      });
      pop.appendChild(grid);
      const popThemeDesc = (STR.themes[state.settings.theme || 'washi'] || STR.themes.washi).desc;
      pop.appendChild(el('div', 'theme-desc popover-theme-desc', popThemeDesc));
      document.body.appendChild(pop);
      const r = paletteBtn.getBoundingClientRect();
      const pr = pop.getBoundingClientRect();
      pop.style.top = Math.min(window.innerHeight - pr.height - 12, r.bottom + 6) + 'px';
      pop.style.left = Math.max(12, Math.min(window.innerWidth - pr.width - 12, r.right - pr.width)) + 'px';
      activePopover = pop;
      layerStack.push(popoverLayer);
    }

    function openJumpPopover() {
      if (activePopover && activePopover.dataset.popKind === 'jump') {
        closePopover();
        return;
      }
      closePopover();
      let jy = state.curDate.getFullYear();
      const pop = el('div', 'popover');
      pop.dataset.popKind = 'jump';

      function drawJump() {
        pop.textContent = '';
        const bar = el('div', 'jump-year-bar');
        const py = el('button', 'tb-btn', '‹');
        py.type = 'button';
        py.setAttribute('aria-label', STR.prevYear);
        py.onclick = () => { jy -= 1; drawJump(); };
        const lb = el('b', '', `${jy}年`);
        lb.style.fontVariantNumeric = 'tabular-nums';
        const ny = el('button', 'tb-btn', '›');
        ny.type = 'button';
        ny.setAttribute('aria-label', STR.nextYear);
        ny.onclick = () => { jy += 1; drawJump(); };
        bar.appendChild(py);
        bar.appendChild(lb);
        bar.appendChild(ny);
        pop.appendChild(bar);

        const mgrid = el('div', 'jump-months');
        for (let m = 0; m < 12; m++) {
          const isCur = jy === state.curDate.getFullYear() && m === state.curDate.getMonth();
          const b = el('button', isCur ? 'on' : '', `${m + 1}月`);
          b.type = 'button';
          b.onclick = () => {
            state.curDate = new Date(jy, m, 1);
            state.selectedDate = defaultSelectedDateForMove('month', state.curDate);
            closePopover();
            loadAndRender({ keepCache: true });
          };
          mgrid.appendChild(b);
        }
        pop.appendChild(mgrid);
      }

      drawJump();
      document.body.appendChild(pop);
      const r = periodBtn.getBoundingClientRect();
      const pr = pop.getBoundingClientRect();
      pop.style.top = Math.min(window.innerHeight - pr.height - 12, r.bottom + 6) + 'px';
      pop.style.left = Math.max(12, Math.min(window.innerWidth - pr.width - 12, r.left)) + 'px';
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
    paletteBtn.onclick = openThemePopover;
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
      panel.close();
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

    function renderStrandedBanner() {
      const s = state.syncStatus || {};
      const show = Boolean(s.maybeStranded && !s.familyClosed && !strandedDismissed);
      strandedBanner.hidden = !show;
    }

    function renderSyncBar() {
      const s = state.syncStatus || { state: 'ok', lastReceivedAt: null, pendingCount: 0, joining: null };
      const pres = syncStatusPresentation(s);
      syncDot.className = pres.dotClass;
      const showFamilyHint = !s.joining && !s.familyClosed && !s.maybeStranded && s.state === 'ok' && state.view === 'family';
      const mainText = showFamilyHint ? STR.familyLongPressHint : pres.text;
      syncText.textContent = mainText;
      syncText.title = mainText;
      syncText.classList.toggle('is-warn', !!pres.isWarn);
      const hasRejoinAction = pres.action === 'rejoin';
      syncActionBtn.hidden = !hasRejoinAction;
      syncEl.classList.toggle('is-clickable', hasRejoinAction);
      renderStrandedBanner();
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

    // Store 購読（家族の変更・同期状態の変化）
    store.on('change', () => {
      refreshAll();
    });
    store.on('sync', async (nextSync) => {
      state.syncStatus = nextSync || (await store.syncStatus());
      renderSyncBar();
    });

    // 端末の明暗変化（themeAuto）
    if (darkMql && darkMql.addEventListener) {
      darkMql.addEventListener('change', () => {
        applyDisplayPrefs(state.settings);
      });
    }

    // 日付の変わり目・タブ復帰時の自動更新
    let lastDayIso = iso(todayDate());
    setInterval(() => {
      const nowIso = iso(todayDate());
      if (nowIso !== lastDayIso) {
        lastDayIso = nowIso;
        loadAndRender({ keepCache: false });
      } else {
        renderSyncBar();
      }
    }, 60 * 1000);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshAll();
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
        if (state.view === 'month' || state.view === 'week' || wChanged) {
          drawAllPanes();
          updateMonthAgenda();
        }
      }, 150);
    });

    renderMemberFilter();
    await loadAndRender();
  }
}

boot();
