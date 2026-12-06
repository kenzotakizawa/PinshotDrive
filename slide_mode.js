(() => {
  // 二重登録防止（すでにロード済みの場合は状態だけONにする）
  if (window.__pdSlideModeController) {
    window.__pdSlideModeController.enable();
    return;
  }

  // ページ送りのキーはページにそのまま渡し（拡張機能が作ったキー入力はサイトによって無視されるため）、
  // 表示が切り替わって落ち着いたところで新しいページを撮影する。
  const SETTLE_MS = 700;        // キーを押してから撮影するまでの待ち時間（切り替えアニメーション用）
  const INITIAL_DELAY_MS = 400; // 開始時に今のページを撮るまでの待ち時間（ポップアップが閉じるのを待つ）
  const FEEDBACK_MS = 1800;

  const t = (key, subs) => chrome.i18n.getMessage(key, subs) || key;
  const isTopFrame = (window === window.top);

  let isEnabled = false;
  let isPaused = false;
  let isCapturing = false;
  let captureQueued = false;
  let pendingTimer = null;
  let missedCount = 0;

  let badgeEl = null;
  let statusTextEl = null;
  let subTextEl = null;
  let pauseBtn = null;
  let feedbackTimer = null;

  let triggerKeyConfig = { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, shortLabel: '→' };

  chrome.storage.local.get(['slideTriggerKey'], (res) => {
    if (res && res.slideTriggerKey && res.slideTriggerKey.key) {
      triggerKeyConfig = res.slideTriggerKey;
      renderDefaultText();
    }
  });

  chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'local' && changes.slideTriggerKey && changes.slideTriggerKey.newValue) {
      triggerKeyConfig = changes.slideTriggerKey.newValue;
      renderDefaultText();
    }
  });

  function keyLabel() {
    return triggerKeyConfig.shortLabel || triggerKeyConfig.key || '→';
  }

  // ---------- バッジ（トップフレームのみ） ----------

  function badgeParent() {
    // 全画面表示中は全画面の要素の中に置かないと見えない
    return document.fullscreenElement || document.body || document.documentElement;
  }

  function attachBadge() {
    if (!badgeEl) return;
    const parent = badgeParent();
    if (parent && badgeEl.parentNode !== parent) parent.appendChild(badgeEl);
  }

  function makeButton(text, bg) {
    const btn = document.createElement('button');
    btn.textContent = text;
    Object.assign(btn.style, {
      backgroundColor: bg,
      color: '#ffffff',
      border: 'none',
      borderRadius: '4px',
      padding: '4px 8px',
      fontSize: '11px',
      fontWeight: 'bold',
      cursor: 'pointer',
      fontFamily: 'inherit'
    });
    return btn;
  }

  function createBadge() {
    if (!isTopFrame || badgeEl) return;

    badgeEl = document.createElement('div');
    badgeEl.id = 'pd-slide-mode-badge';
    Object.assign(badgeEl.style, {
      position: 'fixed',
      top: '12px',
      right: '12px',
      zIndex: '2147483647',
      backgroundColor: 'rgba(32, 33, 36, 0.92)',
      color: '#ffffff',
      padding: '8px 12px',
      borderRadius: '8px',
      boxShadow: '0 4px 12px rgba(0, 0, 0, 0.25)',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      fontSize: '12px',
      lineHeight: '1.4',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      userSelect: 'none',
      border: '1px solid rgba(255, 255, 255, 0.15)'
    });

    const textWrap = document.createElement('div');
    textWrap.style.display = 'flex';
    textWrap.style.flexDirection = 'column';

    statusTextEl = document.createElement('div');
    statusTextEl.style.fontWeight = 'bold';

    subTextEl = document.createElement('div');
    subTextEl.style.fontSize = '10px';
    subTextEl.style.color = '#dadce0';

    textWrap.appendChild(statusTextEl);
    textWrap.appendChild(subTextEl);

    pauseBtn = makeButton(t('slideBadgePause'), '#5f6368');
    pauseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      chrome.runtime.sendMessage({ type: 'SET_SLIDE_PAUSED', paused: !isPaused }).catch(() => { });
    });

    const stopBtn = makeButton(t('slideBadgeStop'), '#d93025');
    stopBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      chrome.runtime.sendMessage({ type: 'STOP_SLIDE_MODE_FROM_BADGE' }).catch(() => { });
    });

    badgeEl.appendChild(textWrap);
    badgeEl.appendChild(pauseBtn);
    badgeEl.appendChild(stopBtn);

    if (document.body) {
      attachBadge();
    } else {
      document.addEventListener('DOMContentLoaded', attachBadge, { once: true });
    }
    document.addEventListener('fullscreenchange', attachBadge);

    renderDefaultText();
  }

  function removeBadge() {
    document.removeEventListener('fullscreenchange', attachBadge);
    if (badgeEl && badgeEl.parentNode) badgeEl.parentNode.removeChild(badgeEl);
    badgeEl = statusTextEl = subTextEl = pauseBtn = null;
  }

  function renderDefaultText() {
    if (!statusTextEl || !subTextEl) return;
    const k = keyLabel();
    if (isPaused) {
      statusTextEl.textContent = t('slideBadgePaused');
      statusTextEl.style.color = '#fdd663';
      subTextEl.textContent = t('slideBadgePausedHint');
    } else {
      statusTextEl.textContent = t('slideBadgeOn');
      statusTextEl.style.color = '#ffffff';
      subTextEl.textContent = t('slideBadgeHint', [k]);
    }
    if (pauseBtn) pauseBtn.textContent = isPaused ? t('slideBadgeResume') : t('slideBadgePause');
  }

  const TONE_COLORS = { ok: '#81c995', warn: '#fdd663', error: '#f28b82', info: '#ffffff' };

  // tone: ok / warn / error / info
  function showFeedback(text, tone = 'ok') {
    if (!isTopFrame) {
      // iframe 内ではバッジを持たないので、トップフレームに表示を頼む
      chrome.runtime.sendMessage({ type: 'SLIDE_MODE_FEEDBACK', text, tone }).catch(() => { });
      return;
    }
    if (!statusTextEl) return;
    if (feedbackTimer) clearTimeout(feedbackTimer);
    statusTextEl.textContent = text;
    statusTextEl.style.color = TONE_COLORS[tone] || TONE_COLORS.ok;
    // エラーは読めるよう長めに出す
    feedbackTimer = setTimeout(() => {
      feedbackTimer = null;
      if (isEnabled) renderDefaultText();
    }, tone === 'error' ? FEEDBACK_MS * 2 : FEEDBACK_MS);
  }

  // ---------- 撮影 ----------

  function requestCapture(initial = false) {
    if (!isEnabled) return;
    if (isCapturing) {
      // 前の撮影がまだ終わっていなければ、終わった直後にもう一度撮る
      captureQueued = true;
      return;
    }
    isCapturing = true;

    const missed = missedCount;
    missedCount = 0;

    chrome.runtime.sendMessage(
      { type: 'SLIDE_MODE_CAPTURE', dpr: window.devicePixelRatio || 1, initial },
      (res) => {
        isCapturing = false;
        if (chrome.runtime.lastError || !res) {
          showFeedback(t('slideFeedbackError', ['']), 'error');
        } else if (!res.success) {
          if (res.reason === 'noRange') {
            showFeedback(t('slideFeedbackNoRange'), 'error');
          } else {
            showFeedback(t('slideFeedbackError', [res.error || '']), 'error');
          }
        } else if (res.unchanged) {
          showFeedback(t('slideFeedbackUnchanged'), 'info');
        } else if (missed > 0) {
          showFeedback(t('slideFeedbackMissed', [pad(res.count), String(missed)]), 'warn');
        } else {
          showFeedback(t('slideFeedbackCaptured', [pad(res.count)]), 'ok');
        }

        if (captureQueued) {
          captureQueued = false;
          requestCapture();
        }
      }
    );
  }

  function pad(n) {
    return String(n || 0).padStart(3, '0');
  }

  function scheduleCapture() {
    if (pendingTimer) {
      // 撮影前にもう一度送られた → 間のページは撮れない
      clearTimeout(pendingTimer);
      missedCount++;
    }
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      requestCapture();
    }, SETTLE_MS);
  }

  function cancelPendingCapture() {
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  }

  // ---------- キー入力 ----------

  function isEditableElement(el) {
    if (!el) return false;
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    return !!el.isContentEditable;
  }

  function isTriggerKeyMatch(e) {
    if (triggerKeyConfig.code && e.code === triggerKeyConfig.code) return true;
    if (triggerKeyConfig.key && e.key === triggerKeyConfig.key) return true;
    return false;
  }

  // キー入力は止めずにページへそのまま渡す。撮影の予約だけを行う。
  function onKeyDown(e) {
    if (!isEnabled || isPaused) return;
    if (!e.isTrusted) return;
    if (!isTriggerKeyMatch(e)) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (isEditableElement(e.target)) return;
    // 長押しの連続入力でもページは進むので、通常の押下と同じく扱う（撮り逃した枚数として数える）

    if (e.shiftKey) {
      // Shift + キー: このページは撮らずに進む
      cancelPendingCapture();
      missedCount = 0;
      showFeedback(t('slideFeedbackSkipped'), 'warn');
      return;
    }

    scheduleCapture();
  }

  function setPaused(paused) {
    isPaused = !!paused;
    if (isPaused) {
      cancelPendingCapture();
      missedCount = 0;
    }
    renderDefaultText();
  }

  function enable() {
    if (isEnabled) return;
    isEnabled = true;
    isPaused = false;
    window.addEventListener('keydown', onKeyDown, true);
    createBadge();

    // 開始時に今表示しているページ（1枚目）を撮る。iframe ごとに撮らないようトップフレームだけで行う。
    if (isTopFrame) {
      setTimeout(() => requestCapture(true), INITIAL_DELAY_MS);
    }
  }

  function disable() {
    isEnabled = false;
    isPaused = false;
    isCapturing = false;
    captureQueued = false;
    missedCount = 0;
    cancelPendingCapture();
    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedbackTimer = null;
    window.removeEventListener('keydown', onKeyDown, true);
    removeBadge();
  }

  // ---------- メッセージ ----------

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    switch (message.type) {
      case 'PING_SLIDE_MODE':
        if (isTopFrame) sendResponse({ enabled: isEnabled });
        return false;

      case 'SET_SLIDE_MODE':
        if (message.enabled) enable(); else disable();
        if (isTopFrame) sendResponse({ enabled: isEnabled });
        return false;

      case 'SLIDE_PAUSE_STATE':
        if (isEnabled) setPaused(message.paused);
        return false;

      case 'SLIDE_BADGE_FEEDBACK':
        if (isTopFrame && isEnabled) showFeedback(message.text, message.tone);
        return false;

      // 撮影の瞬間にバッジが写り込まないよう一時非表示にする
      case 'HIDE_SLIDE_BADGE':
        if (!isTopFrame) return false;
        if (badgeEl) badgeEl.style.visibility = 'hidden';
        requestAnimationFrame(() => setTimeout(() => sendResponse({ hidden: true }), 25));
        return true;

      case 'UNHIDE_SLIDE_BADGE':
        if (isTopFrame && badgeEl) badgeEl.style.visibility = 'visible';
        return false;

      // ショートカット撮影の後（スライド連動中のみバッジがある）
      case 'SHOW_SLIDE_BADGE':
        if (!isTopFrame) return false;
        if (badgeEl) badgeEl.style.visibility = 'visible';
        if (isEnabled && message.count) showFeedback(t('slideFeedbackCaptured', [pad(message.count)]), 'ok');
        sendResponse({ shown: true });
        return false;

      default:
        return false;
    }
  });

  window.__pdSlideModeController = { enable, disable, isEnabled: () => isEnabled };
  enable();
})();
