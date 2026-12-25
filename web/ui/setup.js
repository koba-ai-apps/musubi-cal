// 最初の設定（6段ウィザード: ようこそ → 表示名と色 → 作る/加わる → QR/読み取り → 通知 → 見た目と表示 → 完了）
import { STR } from './strings.js';
import { ICONS } from './icons.js';
import {
  buildJoinStatusCard,
  buildPickSelfContent,
  el,
  isJoiningInProgress,
  makeSwitchRow,
  note,
  renderInviteContent,
  INVITE_BY_TEXT,
  buildCameraDeniedCard,
  isCameraDenied,
  syncTempDeviceNameAfterPick,
  THEME_ORDER,
  THEME_PREVIEW,
  VIEW_ORDER,
} from './kit.js';
import { buildHelperGuideCard } from './panels.js';

const NEED_PICK_SELF_KEY = 'tsunagu.needPickSelf';
const HELPER_DOWNLOAD_URL = 'https://github.com/koba-ai-apps/musubi-cal/releases/latest/download/musubi-helper-windows-x64.exe';

export function renderSetup({ root, store, settings, members, syncStatus, applyTheme, onDone }) {
  const me = members.find((m) => m.isMe) || members[0] || { id: null, name: '', color: '#b4472f', isMe: true, hasDevice: true, birthday: null };
  const initJoining = (syncStatus && syncStatus.joining) || null;
  const resumeJoin = initJoining !== null;

  const st = {
    step: resumeJoin ? 3 : 0,
    mode: resumeJoin ? 'join' : 'create', // 'create' | 'join'
    name: me.name || '',
    color: me.color || '#b4472f',
    invite: null,
    pendingJoins: [],
    joinOthers: false,
    accepted: false,
    inviteErr: '',
    inviteClosed: false,
    joinRefused: null,
    joinReason: (syncStatus && syncStatus.joinReason) || null,
    inviteBusy: false,
    codeDrafts: {},
    codeFeedback: {},
    joinInput: '',
    joinCode: (syncStatus && syncStatus.joinCode) || null,
    joining: initJoining,
    wasWaitingJoin: isJoiningInProgress(initJoining),
    joinedOk: false,
    joinActionBusy: false,
    noRoute: false,
    helperStatus: null,
    helperChecking: false,
    helperDownloadStarted: false,
    helperJustConnected: false,
    usedTempProfile: false,
    pickMemberStage: false,
    pickMembers: [],
    pickBusy: false,
    pickedExistingMember: false,
    cameraStream: null,
    cameraActive: false,
    cameraStarting: false,
    cameraMsg: '',
    cameraDenied: false,
    notify: Object.assign({ familyChange: true, beforeEvent: true, mine: false }, settings.notify || {}),
    theme: settings.theme || 'washi',
    startView: settings.startView || 'month',
    showRokuyo: settings.showRokuyo !== false,
    showHolidays: settings.showHolidays !== false,
    showBirthdays: settings.showBirthdays !== false,
    err: '',
  };

  let disposed = false;
  let joinRefs = null;
  let inviteHost = null;
  let lastHelperRecheckAt = 0;
  const unsubs = [];

  function stopCamera() {
    st.cameraStarting = false;
    if (st.cameraStream) {
      st.cameraStream.getTracks().forEach((tr) => tr.stop());
      st.cameraStream = null;
    }
    st.cameraActive = false;
    if (joinRefs && joinRefs.videoEl) {
      try { joinRefs.videoEl.srcObject = null; } catch (_) {}
    }
    if (joinRefs && joinRefs.camBtn && joinRefs.camBtn.isConnected) {
      joinRefs.camBtn.textContent = STR.setup.joinCameraStart;
    }
  }

  function cleanup() {
    disposed = true;
    joinRefs = null;
    inviteHost = null;
    stopCamera();
    unsubs.splice(0).forEach((fn) => {
      try { if (typeof fn === 'function') fn(); } catch (_) {}
    });
  }

  function fallbackHelperStatus() {
    const isWin = /Win/i.test(navigator.userAgent || '') || /Win/i.test(navigator.platform || '');
    return {
      route: 'none',
      needed: true,
      windows: isWin,
      downloadUrl: isWin ? HELPER_DOWNLOAD_URL : '',
    };
  }

  async function checkSetupHelper({ recheck = false } = {}) {
    if (st.helperChecking) return;
    st.helperChecking = true;
    if (!disposed) draw();
    try {
      const res = typeof store.helperStatus === 'function'
        ? await store.helperStatus({ recheck: !!recheck })
        : fallbackHelperStatus();
      if (disposed) return;
      st.helperStatus = res || fallbackHelperStatus();
      if (st.helperStatus.route === 'pc') {
        st.helperJustConnected = true;
        st.helperDownloadStarted = false;
        st.noRoute = false;
        st.err = '';
        note(STR.helper.connectedToast);
      } else if (!st.helperStatus.needed && st.noRoute) {
        st.helperStatus = fallbackHelperStatus();
      }
    } catch (_) {
      if (!st.helperStatus) st.helperStatus = fallbackHelperStatus();
    } finally {
      st.helperChecking = false;
      if (!disposed) draw();
    }
  }

  function maybeRecheckSetupHelper() {
    if (disposed || st.step !== 3 || st.mode !== 'join' || isJoiningInProgress(st.joining)) return;
    if (!st.noRoute && !st.helperDownloadStarted) return;
    const now = Date.now();
    if (now - lastHelperRecheckAt < 2000) return;
    lastHelperRecheckAt = now;
    checkSetupHelper({ recheck: true });
  }

  const onVisChange = () => { if (!document.hidden) maybeRecheckSetupHelper(); };
  const onWinFocus = () => { maybeRecheckSetupHelper(); };
  document.addEventListener('visibilitychange', onVisChange);
  window.addEventListener('focus', onWinFocus);
  unsubs.push(() => {
    document.removeEventListener('visibilitychange', onVisChange);
    window.removeEventListener('focus', onWinFocus);
  });

  async function refreshInviteState({ createIfMissing = false } = {}) {
    try {
      const [ss, pj] = await Promise.all([
        typeof store.syncStatus === 'function' ? store.syncStatus() : Promise.resolve({}),
        typeof store.pendingJoins === 'function' ? store.pendingJoins() : Promise.resolve([]),
      ]);
      if (disposed) return;
      st.joinOthers = !!(ss && ss.joinOthers);
      st.joinRefused = (ss && ss.joinRefused) || null;
      st.pendingJoins = Array.isArray(pj) ? pj : [];
      if (createIfMissing && !st.invite && !st.inviteErr && !st.inviteClosed && !st.inviteBusy) {
        try {
          st.invite = await store.createInvite({ reuse: true }); // 画面を開き直しただけなら同じ QR
          st.inviteErr = '';
        } catch (err) {
          st.invite = null;
          const msg = (err && err.message) || STR.setup.inviteCreateErr;
          st.inviteErr = msg;
          note(msg);
        }
      }
    } catch (err) {
      if (disposed) return;
      const msg = (err && err.message) || STR.setup.inviteCreateErr;
      if (!st.invite) st.inviteErr = msg;
      note(msg);
    }
  }

  function paintInvite(container) {
    if (!container || disposed) return;
    renderInviteContent({
      container,
      invite: st.invite,
      pendingJoins: st.pendingJoins,
      joinOthers: st.joinOthers,
      joinRefused: st.joinRefused,
      accepted: st.accepted,
      inviteErr: st.inviteErr,
      inviteClosed: st.inviteClosed,
      busy: st.inviteBusy,
      codeDrafts: st.codeDrafts,
      codeFeedback: st.codeFeedback,
      qrSize: 220,
      onReissue: async () => {
        if (st.inviteBusy) return;
        st.inviteBusy = true;
        st.inviteErr = '';
        paintInvite(container);
        try {
          st.invite = await store.createInvite();
          st.accepted = false;
          st.inviteClosed = false;
          st.inviteErr = '';
          st.codeDrafts = {};
          st.codeFeedback = {};
          await refreshInviteState();
        } catch (err) {
          st.invite = null;
          st.accepted = false;
          st.inviteClosed = false;
          const msg = (err && err.message) || STR.setup.inviteCreateErr;
          st.inviteErr = msg;
          note(msg);
        } finally {
          st.inviteBusy = false;
          paintInvite(container);
        }
      },
      onAccept: async (req, digits, inputEl) => {
        if (st.inviteBusy) return;
        st.inviteBusy = true;
        paintInvite(container);
        let focusInput = false;
        try {
          const res = await store.acceptJoin(req.id, digits);
          if (disposed) return;
          if (res && res.ok === false) {
            if (res.left === 0) {
              st.invite = null;
              st.inviteClosed = 'code-failed';
              delete st.codeDrafts[req.id];
              delete st.codeFeedback[req.id];
              await refreshInviteState();
            } else {
              st.codeFeedback[req.id] = { left: res.left, short: !!res.short };
              focusInput = true;
              if (!res.short) await refreshInviteState();
            }
          } else {
            delete st.codeDrafts[req.id];
            delete st.codeFeedback[req.id];
            st.invite = null;
            st.inviteClosed = true;
            st.inviteErr = '';
            st.accepted = true;
            note(STR.setup.inviteAcceptedToast);
            await refreshInviteState();
          }
        } catch (err) {
          note((err && err.message) || STR.setup.inviteActionErr);
          await refreshInviteState();
        } finally {
          st.inviteBusy = false;
          paintInvite(container);
          if (focusInput && inputEl && inputEl.isConnected) {
            try { inputEl.focus(); } catch (_) {}
          }
        }
      },
      onReject: async (req) => {
        if (st.inviteBusy) return;
        st.inviteBusy = true;
        paintInvite(container);
        try {
          await store.rejectJoin(req.id);
          delete st.codeDrafts[req.id];
          delete st.codeFeedback[req.id];
          st.invite = null;
          st.inviteClosed = 'rejected';
          note(STR.setup.inviteRejectedToast);
          await refreshInviteState();
        } catch (err) {
          note((err && err.message) || STR.setup.inviteActionErr);
          await refreshInviteState();
        } finally {
          st.inviteBusy = false;
          paintInvite(container);
        }
      },
    });
  }

  async function refreshJoinState() {
    const ss = typeof store.syncStatus === 'function' ? await store.syncStatus() : {};
    if (disposed) return { advanced: false, changed: false };
    const ended = !!ss && (ss.joining === 'rejected' || ss.joining === 'expired');
    if (!ended) st.hideEnded = false;
    const nextJoining = (st.hideEnded ? null : ss && ss.joining) || null; // ［もう一度 QR を読み取る］を押した後は、前の断りを出さない
    const nextCode = (ss && ss.joinCode) || null;
    const nextReason = (ss && ss.joinReason) || null;
    const changed = nextJoining !== st.joining || nextCode !== st.joinCode || nextReason !== st.joinReason;
    st.joining = nextJoining;
    st.joinCode = nextCode;
    st.joinReason = nextReason;
    if (isJoiningInProgress(nextJoining)) {
      st.wasWaitingJoin = true;
      st.noRoute = false;
    }
    if (st.step === 3 && st.mode === 'join' && st.wasWaitingJoin && nextJoining === null) {
      st.wasWaitingJoin = false;
      st.joinedOk = true;
      st.joinActionBusy = false;
      stopCamera();
      note(STR.setup.joinAcceptedToast);
      const latest = typeof store.members === 'function' ? await store.members().catch(() => []) : [];
      if (disposed) return { advanced: true, changed: true };
      if (Array.isArray(latest) && latest.some((m) => !m.isMe)) {
        st.pickMemberStage = true;
        st.pickMembers = latest;
        st.step = 3;
      } else {
        try { localStorage.removeItem(NEED_PICK_SELF_KEY); } catch (_) {}
        st.step = 4;
      }
      draw();
      return { advanced: true, changed: true };
    }
    return { advanced: false, changed };
  }

  function paintJoinStatus(host) {
    if (!host) return;
    host.textContent = '';
    const statusCard = buildJoinStatusCard({
      joinCode: st.joinCode,
      joining: st.joining,
      joinReason: st.joinReason,
      busy: st.joinActionBusy,
      onRetry: () => {
        stopCamera();
        st.joinCode = null;
        st.joinInput = '';
        st.joining = null;
        st.joinReason = null;
        st.wasWaitingJoin = false;
        st.hideEnded = true;
        st.noRoute = false;
        st.err = '';
        draw();
      },
      onApprove: async () => {
        if (st.joinActionBusy) return;
        st.joinActionBusy = true;
        st.wasWaitingJoin = true;
        paintJoinStatus(host);
        try { localStorage.setItem(NEED_PICK_SELF_KEY, '1'); } catch (_) {}
        try {
          await store.approveJoin();
          if (st.joinedOk || disposed) return;
          const { advanced } = await refreshJoinState();
          if (!advanced && !st.joinedOk && !disposed) {
            st.joinActionBusy = false;
            draw();
          }
        } catch (err) {
          note((err && err.message) || STR.setup.joinApproveErr);
          const { advanced } = await refreshJoinState();
          if (!advanced && !st.joinedOk && st.joining !== null) {
            try { localStorage.removeItem(NEED_PICK_SELF_KEY); } catch (_) {}
          }
          st.joinActionBusy = false;
          if (!advanced && !st.joinedOk && !disposed) draw();
        }
      },
      onCancel: async () => {
        if (st.joinActionBusy) return;
        st.joinActionBusy = true;
        paintJoinStatus(host);
        try {
          await store.cancelJoin();
          await refreshJoinState();
        } catch (err) {
          note((err && err.message) || STR.setup.joinCancelErr);
          await refreshJoinState();
        } finally {
          st.joinActionBusy = false;
          if (!disposed) draw();
        }
      },
    });
    if (statusCard) host.appendChild(statusCard);
  }

  async function onJoinStoreEvent() {
    if (disposed || st.step !== 3 || st.mode !== 'join' || st.pickMemberStage) return;
    const { advanced, changed } = await refreshJoinState();
    if (advanced || !changed || disposed) return;
    if (isJoiningInProgress(st.joining)) {
      stopCamera();
      draw();
    } else if ((st.cameraActive || st.cameraStarting) && joinRefs && joinRefs.statusHost && joinRefs.statusHost.isConnected) {
      paintJoinStatus(joinRefs.statusHost);
    } else {
      draw();
    }
  }

  if (typeof store.on === 'function') {
    unsubs.push(store.on('join', async () => {
      if (disposed) return;
      if (st.step === 3 && st.mode === 'create') {
        await refreshInviteState();
        if (!disposed) {
          if (inviteHost && inviteHost.isConnected) paintInvite(inviteHost);
          else draw();
        }
      }
    }));
    unsubs.push(store.on('sync', async () => {
      if (disposed) return;
      if (st.step === 3 && st.mode === 'create') {
        await refreshInviteState();
        if (!disposed) {
          if (inviteHost && inviteHost.isConnected) paintInvite(inviteHost);
          else draw();
        }
      } else if (st.step === 3 && st.mode === 'join' && !st.pickMemberStage) {
        await onJoinStoreEvent();
      }
    }));
    unsubs.push(store.on('change', async () => {
      if (disposed) return;
      if (st.step === 3 && st.mode === 'join' && !st.pickMemberStage) {
        await onJoinStoreEvent();
      }
    }));
  }

  async function handleJoinCodeSubmit(rawText) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) {
      st.err = STR.setup.joinErrCode;
      draw();
      return;
    }
    try {
      await store.joinWithQr(trimmed);
      st.hideEnded = false;
      st.noRoute = false;
      st.helperJustConnected = false;
      st.wasWaitingJoin = true;
      st.err = '';
      const { advanced } = await refreshJoinState();
      if (!advanced && !disposed) {
        if (isJoiningInProgress(st.joining)) stopCamera();
        draw();
      }
    } catch (err) {
      const msg = (err && err.message) || STR.setup.joinErrFailed;
      st.err = msg;
      note(msg);
      if (err && err.code === 'no-route') {
        st.noRoute = true;
        st.helperJustConnected = false;
        await checkSetupHelper({ recheck: false });
        return;
      }
      if (!disposed) draw();
    }
  }

  /** カメラで読み取れない時の案内の字（招待コードの欄がある間は、そちらへ案内する） */
  const noScanText = () => (INVITE_BY_TEXT ? STR.setup.joinCameraUnavailable : STR.setup.joinNoScan);
  const canScan = () => 'BarcodeDetector' in window && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

  async function startCamera(videoEl) {
    stopCamera();
    st.cameraMsg = '';
    st.cameraDenied = false;
    if (!canScan()) {
      st.cameraMsg = noScanText();
      if (joinRefs && joinRefs.camMsgEl && joinRefs.camMsgEl.isConnected) {
        joinRefs.camMsgEl.textContent = st.cameraMsg;
      } else {
        draw();
      }
      return;
    }
    st.cameraStarting = true;
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (disposed || !st.cameraStarting || !videoEl.isConnected) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      st.cameraStarting = false;
      st.cameraStream = stream;
      st.cameraActive = true;
      // 前に断られた時の案内は消して、映像の枠を出す
      if (joinRefs && joinRefs.deniedEl) joinRefs.deniedEl.remove();
      videoEl.parentElement.hidden = false;
      videoEl.srcObject = stream;
      await videoEl.play();
      if (joinRefs && joinRefs.camBtn && joinRefs.camBtn.isConnected) {
        joinRefs.camBtn.textContent = STR.setup.joinCameraStop;
      }
      if (joinRefs && joinRefs.camMsgEl && joinRefs.camMsgEl.isConnected) {
        joinRefs.camMsgEl.textContent = STR.setup.joinCameraHint;
      }
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      const tick = async () => {
        if (!st.cameraActive || !st.cameraStream || disposed) return;
        try {
          const codes = await detector.detect(videoEl);
          if (codes && codes.length > 0 && codes[0].rawValue) {
            stopCamera();
            st.joinInput = codes[0].rawValue;
            await handleJoinCodeSubmit(st.joinInput);
            return;
          }
        } catch (_) {}
        if (st.cameraActive && !disposed) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } catch (err) {
      stopCamera();
      // 使用を断られた時は許可のし方を出す。ほかの失敗（カメラが無いなど）は読み取れない端末の案内
      if (!stream && isCameraDenied(err)) st.cameraDenied = true;
      else st.cameraMsg = noScanText();
      draw();
    }
  }

  /** 今の自分。開いた時は id がまだ無いので、保存の前に取り直す（戻って直した時に、もう1人増えないように） */
  async function currentMe() {
    const latest = await store.members().catch(() => []);
    return (Array.isArray(latest) && latest.find((m) => m.isMe)) || me;
  }

  async function draw() {
    if (disposed) return;
    if (st.step === 3 && st.mode === 'create') {
      await refreshInviteState({ createIfMissing: true });
      if (disposed) return;
    } else if (st.step === 3 && st.mode === 'join' && !st.pickMemberStage) {
      const { advanced } = await refreshJoinState();
      if (advanced || disposed) return;
    }

    joinRefs = null;
    inviteHost = null;
    root.textContent = '';

    const shell = el('div', 'setup-shell');
    const inner = el('div', 'setup-inner');

    // 上部バー（戻る・ステップ名）
    const top = el('div', 'setup-top');
    const hideBack = (st.step === 3 && st.mode === 'join' && (st.pickMemberStage || isJoiningInProgress(st.joining)))
      || (st.step === 4 && st.joinedOk); // 加わり終えた後に加わる画面へ戻すと、先へ進むボタンが無い
    if (st.step > 0 && st.step < 6 && !hideBack) {
      const backBtn = el('button', 'panel-close', `‹ ${STR.back}`);
      backBtn.type = 'button';
      backBtn.onclick = () => {
        stopCamera();
        st.err = '';
        st.step -= 1;
        draw();
      };
      top.appendChild(backBtn);
    }
    const sp = el('div', 'tb-spacer');
    top.appendChild(sp);
    top.appendChild(el('span', 'setup-step-label', STR.setup.steps[st.step]));
    inner.appendChild(top);

    // 進行バー（6本）
    const dots = el('div', 'setup-dots');
    for (let i = 1; i <= 6; i++) {
      dots.appendChild(el('span', i <= st.step ? 'on' : ''));
    }
    inner.appendChild(dots);

    // 中身
    const body = el('div', 'setup-body');

    if (st.step === 0) {
      const brand = el('div', 'setup-brand');
      const icon = el('div', 'setup-icon-badge');
      icon.innerHTML = ICONS.calendar(36);
      const brandText = el('div', 'setup-brand-text');
      brandText.appendChild(el('div', 'setup-brand-name', STR.appFullName));
      brandText.appendChild(el('div', 'setup-brand-reading', STR.appNameReading));
      brand.appendChild(icon);
      brand.appendChild(brandText);
      body.appendChild(brand);
      body.appendChild(el('h1', 'setup-h1', STR.setup.welcomeTitle));
      body.appendChild(el('p', 'setup-lead', STR.setup.welcomeLead));

      const card = el('div', 'kit-card');
      STR.setup.welcomePoints.forEach((pt) => {
        const row = el('div', 'kit-row');
        const num = el('b', '', pt.n);
        num.style.color = 'var(--accent-text)';
        num.style.fontSize = '16px';
        num.style.alignSelf = 'flex-start';
        const main = el('div', 'kit-row-main');
        main.appendChild(el('span', 'kit-row-label', pt.title));
        main.appendChild(el('span', 'kit-row-sub', pt.desc));
        row.appendChild(num);
        row.appendChild(main);
        card.appendChild(row);
      });
      body.appendChild(card);
    } else if (st.step === 1) {
      body.appendChild(el('h1', 'setup-h1', STR.setup.profileTitle));
      body.appendChild(el('p', 'setup-lead', STR.setup.profileLead));
      body.appendChild(el('p', 'setup-note-box', STR.setup.profileSkipJoinHint));

      const nameField = el('label', 'form-field');
      nameField.appendChild(el('span', 'form-label', STR.setup.profileName));
      const inp = el('input', 'kit-input');
      inp.type = 'text';
      inp.value = st.name;
      inp.maxLength = 100;
      inp.placeholder = STR.setup.profileNamePlaceholder;
      inp.addEventListener('input', () => { st.name = inp.value; st.err = ''; });
      nameField.appendChild(inp);
      body.appendChild(nameField);

      const colorField = el('div', 'form-field');
      colorField.appendChild(el('span', 'form-label', STR.setup.profileColor));
      const grid = el('div', 'color-grid');
      STR.palette.forEach((c) => {
        const b = el('button', 'color-swatch-btn' + (st.color === c.hex ? ' on' : ''), st.color === c.hex ? STR.setup.profilePicked : '');
        b.type = 'button';
        b.setAttribute('aria-label', c.name);
        b.style.background = c.hex;
        b.onclick = () => { st.color = c.hex; draw(); };
        grid.appendChild(b);
      });
      colorField.appendChild(grid);
      body.appendChild(colorField);
      if (st.err) body.appendChild(el('div', 'form-err', st.err));
    } else if (st.step === 2) {
      body.appendChild(el('h1', 'setup-h1', STR.setup.familyTitle));
      body.appendChild(el('p', 'setup-lead', STR.setup.familyLead));

      const btnCreate = el('button', 'setup-choice-card');
      btnCreate.type = 'button';
      btnCreate.appendChild(el('b', '', STR.setup.familyCreateTitle));
      btnCreate.appendChild(el('span', '', STR.setup.familyCreateDesc));
      btnCreate.onclick = () => {
        if (st.usedTempProfile && !st.name.trim()) {
          st.err = STR.setup.profileErrNameForCreate;
          st.step = 1;
          draw();
          return;
        }
        st.mode = 'create';
        st.step = 3;
        st.inviteErr = '';
        draw();
      };
      body.appendChild(btnCreate);

      const btnJoin = el('button', 'setup-choice-card');
      btnJoin.type = 'button';
      btnJoin.appendChild(el('b', '', STR.setup.familyJoinTitle));
      btnJoin.appendChild(el('span', '', STR.setup.familyJoinDesc));
      btnJoin.onclick = () => { st.mode = 'join'; st.step = 3; draw(); };
      body.appendChild(btnJoin);

      body.appendChild(el('p', 'kit-row-sub', STR.setup.familyPcNote));
    } else if (st.step === 3 && st.mode === 'create') {
      body.appendChild(el('h1', 'setup-h1', STR.setup.inviteTitle));
      const invBox = el('div', 'invite-stack');
      body.appendChild(invBox);
      inviteHost = invBox;
      paintInvite(invBox);
    } else if (st.step === 3 && st.mode === 'join' && st.pickMemberStage) {
      body.appendChild(el('h1', 'setup-h1', STR.setup.pickSelfTitle));
      const picker = buildPickSelfContent({
        members: st.pickMembers,
        initialName: st.name,
        initialColor: st.color,
        busy: st.pickBusy,
        onSelectExisting: async (target) => {
          const latest = await store.members();
          const tempMe = latest.find((m) => m.isMe);
          const tempMeName = tempMe ? tempMe.name : '';
          await store.setMe(target.id);
          if (tempMe && tempMe.id && tempMe.id !== target.id && typeof store.removeMember === 'function') {
            try { await store.removeMember(tempMe.id); } catch (_) {}
          }
          await syncTempDeviceNameAfterPick(store, target.name, tempMeName);
          try { localStorage.removeItem(NEED_PICK_SELF_KEY); } catch (_) {}
          st.name = target.name;
          st.color = target.color;
          st.pickedExistingMember = true;
          st.pickMemberStage = false;
          st.step = 4;
          note(STR.setup.pickSelfDoneToast(target.name));
          draw();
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
          try { localStorage.removeItem(NEED_PICK_SELF_KEY); } catch (_) {}
          st.name = name;
          st.color = color;
          st.usedTempProfile = false;
          st.pickedExistingMember = false;
          st.pickMemberStage = false;
          st.step = 4;
          note(STR.setup.pickSelfDoneToast(name));
          draw();
        },
      });
      body.appendChild(picker);
    } else if (st.step === 3 && st.mode === 'join') {
      const inProgress = isJoiningInProgress(st.joining);
      body.appendChild(el('h1', 'setup-h1', inProgress ? STR.setup.joinProgressTitle : STR.setup.joinTitle));

      const statusHost = el('div', 'join-status-host');
      paintJoinStatus(statusHost);
      body.appendChild(statusHost);

      if (inProgress) {
        stopCamera();
        joinRefs = { statusHost };
      } else {
        if (st.noRoute || st.helperJustConnected) {
          const helperCard = buildHelperGuideCard({
            status: st.helperStatus,
            checking: st.helperChecking,
            justConnected: st.helperJustConnected,
            downloadStarted: st.helperDownloadStarted,
            showLater: false,
            onDownload: () => {
              st.helperDownloadStarted = true;
              draw();
            },
            onRecheck: () => checkSetupHelper({ recheck: true }),
            onCloseConnected: () => {
              st.helperJustConnected = false;
              draw();
            },
          });
          if (helperCard) body.appendChild(helperCard);
        }

        const camFrame = el('div', 'camera-frame');
        const video = document.createElement('video');
        video.playsInline = true;
        video.muted = true;
        camFrame.appendChild(video);
        camFrame.appendChild(el('div', 'camera-reticle'));
        // 読み取れない端末には案内だけを出す（使えないカメラの枠とボタンは出さない）
        const noScan = !canScan();
        const denied = st.cameraDenied && !noScan;
        const deniedEl = denied ? buildCameraDeniedCard() : null;
        if (deniedEl) body.appendChild(deniedEl);
        camFrame.hidden = denied;
        if (!noScan) body.appendChild(camFrame);

        const camBtn = el('button', 'kit-btn', st.cameraActive ? STR.setup.joinCameraStop : (denied ? STR.setup.cameraRetry : STR.setup.joinCameraStart));
        camBtn.type = 'button';
        camBtn.onclick = () => {
          if (st.cameraActive) stopCamera();
          else startCamera(video);
        };
        if (!noScan) body.appendChild(camBtn);

        const camMsgEl = el('p', 'kit-row-sub', noScan ? noScanText() : (st.cameraMsg || STR.setup.joinCameraHint));
        camMsgEl.hidden = denied;
        body.appendChild(camMsgEl);

        joinRefs = { statusHost, videoEl: video, camBtn, camMsgEl, deniedEl };

        const pasteField = el('div', 'form-field');
        pasteField.appendChild(el('label', 'form-label', STR.setup.joinPasteLabel));
        pasteField.appendChild(el('p', 'kit-row-sub join-paste-hint', STR.setup.joinPasteHint));
        const inp = el('input', 'kit-input');
        inp.type = 'text';
        inp.value = st.joinInput;
        inp.placeholder = STR.setup.joinPastePlaceholder;
        inp.addEventListener('input', () => { st.joinInput = inp.value; st.err = ''; });
        pasteField.appendChild(inp);

        const parseBtn = el('button', 'kit-btn', STR.setup.joinPasteBtn);
        parseBtn.type = 'button';
        parseBtn.onclick = () => {
          stopCamera();
          handleJoinCodeSubmit(st.joinInput);
        };
        pasteField.appendChild(parseBtn);
        if (INVITE_BY_TEXT) body.appendChild(pasteField);

        const choiceBtn = el('button', 'kit-btn', STR.setup.joinBackToChoice);
        choiceBtn.type = 'button';
        choiceBtn.onclick = () => {
          stopCamera();
          st.cameraMsg = '';
          st.cameraDenied = false;
          st.noRoute = false;
          st.err = '';
          st.step = 2;
          draw();
        };
        body.appendChild(choiceBtn);

        if (st.err && !st.noRoute) body.appendChild(el('div', 'form-err', st.err));
      }
    } else if (st.step === 4) {
      const isAndroid = /Android/i.test(navigator.userAgent || '');
      body.appendChild(el('h1', 'setup-h1', STR.setup.notifyTitle));
      body.appendChild(el('p', 'setup-lead', STR.setup.notifyLead));
      body.appendChild(el('p', 'setup-note-box', isAndroid ? STR.setup.notifyBeforeNoteAndroid : STR.setup.notifyBeforeNotePc));

      const card = el('div', 'kit-card');
      [
        ['familyChange', STR.set.notifyFamily, STR.set.notifyFamilySub],
        ['beforeEvent', STR.set.notifyBefore, isAndroid ? STR.set.notifyBeforeSubAndroid : STR.set.notifyBeforeSub],
        ['mine', STR.set.notifyMine, STR.set.notifyMineSub],
      ].forEach(([key, label, sub]) => {
        const { row } = makeSwitchRow({
          label,
          sub,
          checked: st.notify[key],
          onChange: (val) => { st.notify[key] = val; },
        });
        card.appendChild(row);
      });
      body.appendChild(card);
    } else if (st.step === 5) {
      body.appendChild(el('h1', 'setup-h1', STR.setup.lookTitle));

      body.appendChild(el('span', 'form-label', STR.setup.lookThemeLabel));
      const tgrid = el('div', 'theme-grid');
      THEME_ORDER.forEach((k) => {
        const p = THEME_PREVIEW[k];
        const b = el('button', 'theme-chip' + (st.theme === k ? ' on' : ''));
        b.type = 'button';
        b.title = STR.themes[k].desc;
        b.style.background = p.card;
        b.style.color = p.fg;
        const sw = el('span', 'theme-swatch');
        sw.style.background = p.accent;
        b.appendChild(sw);
        b.appendChild(document.createTextNode(STR.themes[k].name));
        b.onclick = () => {
          st.theme = k;
          applyTheme(k, false);
          draw();
        };
        tgrid.appendChild(b);
      });
      body.appendChild(tgrid);
      const activeThemeDesc = (STR.themes[st.theme] || STR.themes.washi).desc;
      body.appendChild(el('div', 'theme-desc', activeThemeDesc));

      body.appendChild(el('span', 'form-label', STR.setup.lookStartViewLabel));
      const vseg = el('div', 'kit-seg');
      vseg.style.width = '100%';
      VIEW_ORDER.forEach((vk) => {
        const b = el('button', st.startView === vk ? 'on' : '', STR.views[vk]);
        b.type = 'button';
        b.style.flex = '1';
        b.onclick = () => { st.startView = vk; draw(); };
        vseg.appendChild(b);
      });
      body.appendChild(vseg);

      body.appendChild(el('span', 'form-label', STR.setup.lookInfoLabel));
      const icard = el('div', 'kit-card');
      [
        ['showRokuyo', STR.set.showRokuyo, STR.set.showRokuyoSub],
        ['showHolidays', STR.set.showHolidays, STR.set.showHolidaysSub],
        ['showBirthdays', STR.set.showBirthdays, STR.set.showBirthdaysSub],
      ].forEach(([key, label, sub]) => {
        const { row } = makeSwitchRow({
          label,
          sub,
          checked: st[key],
          onChange: (val) => { st[key] = val; },
        });
        icard.appendChild(row);
      });
      body.appendChild(icard);
    } else if (st.step === 6) {
      const icon = el('div', 'setup-icon-badge done');
      icon.innerHTML = ICONS.check(36);
      body.appendChild(icon);
      body.appendChild(el('h1', 'setup-h1', STR.setup.doneTitle));
      body.appendChild(el('p', 'setup-lead', STR.setup.doneLead));

      const card = el('div', 'kit-card');
      const devCount = (await store.devices()).length;
      const latestMembers = await store.members().catch(() => []);
      const curMe = Array.isArray(latestMembers) ? latestMembers.find((m) => m.isMe) : null;
      if (disposed) return;
      [
        [STR.setup.doneSummaryName, (curMe && curMe.name) || st.name || me.name || '自分'],
        [STR.setup.doneSummaryDevices, STR.setup.doneDevicesUnit(devCount)],
        [STR.setup.doneSummaryTheme, STR.themes[st.theme].name],
        [STR.setup.doneSummaryView, STR.views[st.startView]],
      ].forEach(([k, v]) => {
        const r = el('div', 'kit-row');
        r.appendChild(el('span', 'kit-row-sub', k));
        r.appendChild(el('b', '', v));
        card.appendChild(r);
      });
      body.appendChild(card);
    }

    inner.appendChild(body);

    // フッターボタン
    const foot = el('div', 'setup-foot');
    // 加わる画面では、加わり終わる（joining が null になって自動で先へ進む）まで「次へ進む」を出さない
    const isJoinStep = st.step === 3 && st.mode === 'join';
    if (st.step !== 2 && !isJoinStep) {
      const primary = el('button', 'setup-primary-btn');
      primary.type = 'button';
      if (st.step === 0) primary.textContent = STR.setup.btnStart;
      else if (st.step === 3) primary.textContent = STR.setup.btnInviteNext;
      else if (st.step === 4) primary.textContent = STR.setup.notifyAllowBtn;
      else if (st.step === 5) primary.textContent = STR.setup.lookFinishBtn;
      else if (st.step === 6) primary.textContent = STR.setup.doneOpenBtn;
      else primary.textContent = STR.next;

      const goNext = async () => {
        stopCamera();
        if (st.step === 1) {
          if (!st.name.trim()) {
            st.err = STR.setup.profileErrName;
            draw();
            return;
          }
          st.usedTempProfile = false;
          const curMe = await currentMe();
          await store.saveMember({
            id: curMe.id,
            name: st.name.trim(),
            color: st.color,
            isMe: true,
            hasDevice: true,
            birthday: curMe.birthday || null,
          });
          st.step = 2;
          draw();
          return;
        }
        if (st.step === 4) {
          if (typeof store.requestNotifications === 'function') {
            try { await store.requestNotifications(); } catch (_) {}
          }
          st.step = 5;
          draw();
          return;
        }
        if (st.step === 5) {
          if (st.mode === 'create' && typeof store.completeSetup === 'function') {
            await store.completeSetup({
              id: me.id,
              name: st.name.trim() || me.name || '自分',
              color: st.color,
              isMe: true,
              hasDevice: true,
              birthday: me.birthday || null,
            });
          } else if (st.mode === 'join' && !st.pickedExistingMember && st.name.trim()) {
            const latest = await store.members().catch(() => []);
            const curMe = Array.isArray(latest) ? latest.find((m) => m.isMe) : null;
            await store.saveMember({
              id: curMe ? curMe.id : me.id,
              name: st.name.trim(),
              color: st.color,
              isMe: true,
              hasDevice: true,
              birthday: (curMe && curMe.birthday) || me.birthday || null,
            });
          }
          await store.setSettings({
            theme: st.theme,
            startView: st.startView,
            showRokuyo: st.showRokuyo,
            showHolidays: st.showHolidays,
            showBirthdays: st.showBirthdays,
            notify: st.notify,
          });
          st.step = 6;
          draw();
          return;
        }
        if (st.step === 6) {
          cleanup();
          onDone();
          return;
        }
        st.step += 1;
        draw();
      };
      primary.onclick = async () => {
        try {
          await goNext();
        } catch (err) {
          const msg = (err && err.message) || STR.errSaveGeneric;
          st.err = msg;
          note(msg);
          if (!disposed) draw();
        }
      };
      foot.appendChild(primary);
    }

    if (st.step === 1) {
      const skipPick = el('button', 'kit-btn ghost', STR.setup.profileSkipBtn);
      skipPick.type = 'button';
      skipPick.onclick = async () => {
        st.err = '';
        st.usedTempProfile = true;
        st.name = '';
        const curMe = await currentMe();
        await store.saveMember({
          id: curMe.id,
          name: STR.setup.profileTempName,
          color: st.color,
          isMe: true,
          hasDevice: true,
          birthday: curMe.birthday || null,
        });
        st.step = 2;
        draw();
      };
      foot.appendChild(skipPick);
    }

    if (st.step === 4) {
      const skip = el('button', 'kit-btn ghost', STR.skipLater);
      skip.type = 'button';
      skip.onclick = () => { st.step = 5; draw(); };
      foot.appendChild(skip);
    }

    inner.appendChild(foot);
    shell.appendChild(inner);
    root.appendChild(shell);
  }

  if (syncStatus === undefined && typeof store.syncStatus === 'function') {
    store.syncStatus().then((ss) => {
      if (disposed) return;
      const j = (ss && ss.joining) || null;
      if (j !== null && st.step === 0) {
        st.step = 3;
        st.mode = 'join';
        st.joining = j;
        st.joinCode = (ss && ss.joinCode) || null;
        st.joinReason = (ss && ss.joinReason) || null;
        st.wasWaitingJoin = isJoiningInProgress(j);
      }
      draw();
    }).catch(() => {
      if (!disposed) draw();
    });
  } else {
    draw();
  }
}
