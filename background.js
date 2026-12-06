importScripts('pdf_builder.js');

const APP_FOLDER_NAME = "PinshotDrive";
const MAX_LOGS = 300; // 長いスライドでも古い番号を撮り直せるよう多めに保持

let executionQueue = Promise.resolve();
let logQueue = Promise.resolve(); // ログ保存の競合防止用キュー
let memoryCount = 0;
let isInitialized = false;
let processingCounter = 0;
let activeWindowId = null;
let fileNameFormat = '{count}_{year}{month}{day}_{hour}{minute}{second}'; // デフォルト
let lastCaptureTime = 0; // captureVisibleTabのレート制限対策
let spotRecaptureTarget = null; // 特定番号のスポット再撮影予約 { count, fileName, oldFileId }
const lastSlideShotByTab = new Map(); // スライド連動: タブごとの直前の撮影画像（変化なし判定用）

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Service Worker では alert() が使えないため、通知で知らせる
function notify(message, title = 'PinshotDrive') {
  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: title,
    message: message || ''
  });
}

async function hasCaptureRange() {
  const data = await chrome.storage.local.get(['coords']);
  return !!data.coords;
}

// ChromeのcaptureVisibleTabレート制限（秒間2回上限）を回避して安全に撮影するヘルパー
async function safeCaptureVisibleTab(windowId) {
  const now = Date.now();
  const elapsed = now - lastCaptureTime;
  if (elapsed < 550) {
    await wait(550 - elapsed);
  }
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
    lastCaptureTime = Date.now();
    return dataUrl;
  } catch (err) {
    if (err && err.message && err.message.includes('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND')) {
      await wait(600);
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
      lastCaptureTime = Date.now();
      return dataUrl;
    }
    throw err;
  }
}

function sendTabMessageSafe(tabId, message, options = {}) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, options, (res) => {
      if (chrome.runtime.lastError) {
        resolve(null);
      } else {
        resolve(res);
      }
    });
  });
}

const initCount = () => {
  return new Promise((resolve) => {
    chrome.storage.local.get(['uploadCount', 'fileNameFormat', 'spotRecaptureTarget'], (result) => {
      memoryCount = result.uploadCount || 0;
      if (result.fileNameFormat) fileNameFormat = result.fileNameFormat;
      if (result.spotRecaptureTarget) spotRecaptureTarget = result.spotRecaptureTarget;
      updateBadge(memoryCount);
      isInitialized = true;
      resolve();
    });
  });
};

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.tabs.create({ url: 'welcome.html' });
  }
  initCount();
});

chrome.runtime.onStartup.addListener(initCount);

// Service Worker が PDF 作成の途中で止まった場合、「作成中」のまま残らないようにする
chrome.storage.local.get(['pdfBuild'], ({ pdfBuild }) => {
  if (pdfBuild && (pdfBuild.state === 'running' || pdfBuild.state === 'uploading')) {
    chrome.storage.local.set({ pdfBuild: { state: 'error', error: chrome.i18n.getMessage('pdfInterrupted') } });
  }
});

function updateBadge(count) {
  chrome.action.setBadgeText({ text: count.toString() });
  chrome.action.setBadgeBackgroundColor({ color: '#4285F4' });
}



// 通常撮影かスポット再撮影（番号・ファイル名維持）かを判定して採番するヘルパー
// allowSpot=false のとき（スライド連動）は撮り直し予約を使わず、常に次の番号で撮る
function acquireCaptureTarget(pageInfo, allowSpot = true) {
  if (allowSpot && spotRecaptureTarget) {
    const target = spotRecaptureTarget;
    spotRecaptureTarget = null;
    chrome.storage.local.set({ spotRecaptureTarget: null });
    // バッジの数字は全体の撮影操作カウント(memoryCount)と一致させたまにする
    updateBadge(memoryCount);
    return {
      count: target.count,
      fileName: target.fileName || generateFileName(target.count, pageInfo),
      oldFileId: target.oldFileId || null,
      isSpot: true
    };
  }

  memoryCount++;
  const currentTaskCount = memoryCount;
  updateBadge(currentTaskCount);
  chrome.storage.local.set({ uploadCount: currentTaskCount });

  return {
    count: currentTaskCount,
    fileName: generateFileName(currentTaskCount, pageInfo),
    oldFileId: null,
    isSpot: false
  };
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'take_screenshot') {
    if (!isInitialized) await initCount();

    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab) return;

    if (!(await hasCaptureRange())) {
      notify(chrome.i18n.getMessage('alertRangeNotSet'));
      return;
    }

    activeWindowId = tab.windowId;
    const pageInfo = { title: tab.title, url: tab.url };

    // 撮影操作のカウント（またはスポット再撮影の番号・元ファイル名）を確定
    const target = acquireCaptureTarget(pageInfo);
    const currentTaskCount = target.count;
    const initialFileName = target.fileName;

    // 撮影失敗時でも何枚目で失敗したか振り返れるよう、先に履歴枠を作成する
    await saveLog(currentTaskCount, initialFileName, chrome.i18n.getMessage('statusWaiting'));

    // ★改善: この瞬間の画面を即座に撮る（権限があるうちに）
    try {
      let currentScale = 1;
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => window.devicePixelRatio || 1
        });
        if (results && results[0] && results[0].result) {
          currentScale = results[0].result;
        }
      } catch (_) {
        currentScale = 1;
      }

      await sendTabMessageSafe(tab.id, { type: 'HIDE_SLIDE_BADGE' }, { frameId: 0 });
      const dataUrl = await safeCaptureVisibleTab(tab.windowId);
      await sendTabMessageSafe(tab.id, { type: 'SHOW_SLIDE_BADGE', count: currentTaskCount }, { frameId: 0 });

      // スポット再撮影で古いDriveファイルがある場合は裏でゴミ箱へ移動
      if (target.oldFileId) {
        trashFile(target.oldFileId).catch((e) => console.warn('Old file trash skipped:', e));
      }

      // カウンター管理と生存対策（アラーム開始）
      processingCounter++;
      startHeartbeat();

      // 確定したファイル名・画像データ・スケールを持ってキューに並ぶ
      processQueue(currentTaskCount, initialFileName, dataUrl, currentScale, pageInfo, target.isSpot);
    } catch (error) {
      console.error('Capture failed:', error);
      await sendTabMessageSafe(tab.id, { type: 'SHOW_SLIDE_BADGE' }, { frameId: 0 });
      await saveLog(currentTaskCount, initialFileName, chrome.i18n.getMessage('statusFail'), error.message || 'Capture failed', null);
      chrome.action.setBadgeBackgroundColor({ color: '#FF0000' });
      chrome.notifications.create({
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: chrome.i18n.getMessage('notifyCaptureFailedTitle'),
        message: chrome.i18n.getMessage('notifyCaptureFailedMessage')
      });
    }
  }

  // Undoコマンド
  if (command === 'undo_upload') {
    await performUndo().catch(() => { });
  }
});

// ポップアップやコンテンツスクリプトからのメッセージ受信
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // スライド連動モード：ページ送り後（表示が落ち着いてから）に今の画面を撮影 → 裏でアップロード
  // 撮り直し予約はここでは使わない（ショートカット撮影専用）
  if (message.type === 'SLIDE_MODE_CAPTURE') {
    (async () => {
      if (!isInitialized) await initCount();
      const tab = sender.tab;
      if (!tab) {
        sendResponse({ success: false, reason: 'error' });
        return;
      }

      if (!(await hasCaptureRange())) {
        sendResponse({ success: false, reason: 'noRange' });
        return;
      }

      activeWindowId = tab.windowId;
      const pageInfo = { title: tab.title, url: tab.url };
      const currentScale = message.dpr || 1;

      let dataUrl;
      try {
        // バッジが写り込まないようにトップフレームのバッジを一時非表示にする
        await sendTabMessageSafe(tab.id, { type: 'HIDE_SLIDE_BADGE' }, { frameId: 0 });
        dataUrl = await safeCaptureVisibleTab(tab.windowId);
      } catch (error) {
        console.error('Slide mode capture failed:', error);
        chrome.action.setBadgeBackgroundColor({ color: '#FF0000' });
        sendResponse({ success: false, reason: 'error', error: error.message || 'Capture failed' });
        return;
      } finally {
        sendTabMessageSafe(tab.id, { type: 'UNHIDE_SLIDE_BADGE' }, { frameId: 0 });
      }

      // 最終ページで押した場合など、画面が変わっていなければ保存しない
      if (!message.initial && lastSlideShotByTab.get(tab.id) === dataUrl) {
        sendResponse({ success: true, unchanged: true });
        return;
      }
      lastSlideShotByTab.set(tab.id, dataUrl);

      const target = acquireCaptureTarget(pageInfo, false);
      await saveLog(target.count, target.fileName, chrome.i18n.getMessage('statusWaiting'));
      sendResponse({ success: true, count: target.count });

      processingCounter++;
      startHeartbeat();
      processQueue(target.count, target.fileName, dataUrl, currentScale, pageInfo, false);
    })();
    return true;
  }

  // スライド連動: 一時停止の切り替えを全フレームへ配る
  if (message.type === 'SET_SLIDE_PAUSED') {
    if (sender.tab) {
      chrome.tabs.sendMessage(sender.tab.id, { type: 'SLIDE_PAUSE_STATE', paused: !!message.paused }, () => void chrome.runtime.lastError);
    }
    sendResponse({ ok: true });
    return false;
  }

  // スライド連動: iframe 内で起きた出来事をトップフレームのバッジに表示する
  if (message.type === 'SLIDE_MODE_FEEDBACK') {
    if (sender.tab) {
      sendTabMessageSafe(sender.tab.id, { type: 'SLIDE_BADGE_FEEDBACK', text: message.text, tone: message.tone }, { frameId: 0 });
    }
    sendResponse({ ok: true });
    return false;
  }

  // 範囲選択直後の案内に、実際に設定されている撮影ショートカットを出す
  if (message.type === 'GET_CAPTURE_SHORTCUT') {
    chrome.commands.getAll((commands) => {
      const cmd = (commands || []).find(c => c.name === 'take_screenshot');
      sendResponse({ shortcut: (cmd && cmd.shortcut) || '' });
    });
    return true;
  }

  // ポップアップの履歴から「今すぐこの番号でスポット再撮影」を実行
  if (message.type === 'SPOT_RECAPTURE_NOW') {
    (async () => {
      if (!isInitialized) await initCount();
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab || !tab.url || tab.url.startsWith('chrome://')) {
        sendResponse({ success: false, error: chrome.i18n.getMessage('notAvailablePage') });
        return;
      }

      if (!(await hasCaptureRange())) {
        sendResponse({ success: false, error: chrome.i18n.getMessage('alertRangeNotSet') });
        return;
      }

      const targetCount = message.count;
      const pageInfo = { title: tab.title, url: tab.url };
      // 当時のファイル名（番号＋撮影時刻）をそのまま引き継いでソート順が崩れないようにする
      const targetFileName = message.fileName || generateFileName(targetCount, pageInfo);

      // もし同じ番号が予約されていたら解除
      if (spotRecaptureTarget && spotRecaptureTarget.count === targetCount) {
        spotRecaptureTarget = null;
        chrome.storage.local.set({ spotRecaptureTarget: null });
      }

      // バッジの数字は全体の撮影カウント(memoryCount)を維持
      updateBadge(memoryCount);
      await saveLog(targetCount, targetFileName, chrome.i18n.getMessage('statusWaiting'), '', null, null, true);

      try {
        let currentScale = 1;
        try {
          const results = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => window.devicePixelRatio || 1
          });
          if (results && results[0] && results[0].result) {
            currentScale = results[0].result;
          }
        } catch (_) {
          currentScale = 1;
        }

        await sendTabMessageSafe(tab.id, { type: 'HIDE_SLIDE_BADGE' }, { frameId: 0 });
        const dataUrl = await safeCaptureVisibleTab(tab.windowId);
        await sendTabMessageSafe(tab.id, { type: 'SHOW_SLIDE_BADGE', count: targetCount }, { frameId: 0 });

        if (message.oldFileId) {
          trashFile(message.oldFileId).catch((e) => console.warn('Old file trash skipped:', e));
        }

        processingCounter++;
        startHeartbeat();
        processQueue(targetCount, targetFileName, dataUrl, currentScale, pageInfo, true);
        sendResponse({ success: true });
      } catch (error) {
        console.error('Spot recapture failed:', error);
        await sendTabMessageSafe(tab.id, { type: 'SHOW_SLIDE_BADGE' }, { frameId: 0 });
        await saveLog(targetCount, targetFileName, chrome.i18n.getMessage('statusFail'), error.message || 'Capture failed', null);
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true;
  }

  // 次回のショートカット（または方向キー）撮影を特定番号のスポット再撮影として予約・解除
  if (message.type === 'SET_SPOT_TARGET') {
    spotRecaptureTarget = message.target || null;
    chrome.storage.local.set({ spotRecaptureTarget: spotRecaptureTarget });
    sendResponse({ success: true, spotRecaptureTarget });
    return false;
  }

  // 最新の履歴をすべてクリアする
  if (message.type === 'CLEAR_LOGS') {
    spotRecaptureTarget = null;
    logQueue = logQueue.then(async () => {
      await chrome.storage.local.set({ appLogs: [], spotRecaptureTarget: null });
      updateBadge(memoryCount);
    }).catch((e) => console.error('clearLogs error:', e));
    logQueue.then(() => sendResponse({ success: true }));
    return true;
  }

  if (message.type === 'STOP_SLIDE_MODE_FROM_BADGE') {
    if (sender.tab) {
      lastSlideShotByTab.delete(sender.tab.id);
      chrome.tabs.sendMessage(sender.tab.id, { type: 'SET_SLIDE_MODE', enabled: false }, () => void chrome.runtime.lastError);
    }
    sendResponse({ ok: true });
    return false;
  }

  // 履歴の「成功」した画像を番号順に1つのPDFにまとめ、ドライブに保存する
  if (message.type === 'BUILD_PDF') {
    if (isBuildingPdf) {
      sendResponse({ started: false, reason: 'busy' });
      return false;
    }
    buildPdfFromLogs().catch((e) => console.error('PDF build failed:', e));
    sendResponse({ started: true });
    return false;
  }

  if (message.type === 'UNDO_UPLOAD') {
    performUndo().then(() => {
      sendResponse({ success: true });
    }).catch((e) => {
      sendResponse({ success: false, error: e.message });
    });
    return true;
  }
  if (message.type === 'DELETE_FILE') {
    deleteFile(message.fileId, message.count).then(() => {
      sendResponse({ success: true });
    }).catch((e) => {
      sendResponse({ success: false, error: e.message });
    });
    return true;
  }
});

let isBuildingPdf = false;

function isSuccessLog(log) {
  return log.status === '成功' || log.status === 'Success' || log.status === chrome.i18n.getMessage('statusSuccess');
}

// 進み具合はポップアップが storage を見て表示する
function setPdfState(state) {
  return chrome.storage.local.set({ pdfBuild: { ...state, time: new Date().toLocaleString() } });
}

async function downloadDriveFile(fileId) {
  const token = await getAuthToken();
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&supportsAllDrives=true`, {
    headers: { 'Authorization': `Bearer ${token}` }
  });
  if (!res.ok) {
    const err = new Error(`${res.status} ${await res.text()}`);
    err.status = res.status;
    throw err;
  }
  return await res.blob();
}

async function buildPdfFromLogs() {
  isBuildingPdf = true;
  processingCounter++;
  startHeartbeat();
  try {
    const { appLogs } = await chrome.storage.local.get(['appLogs']);
    const targets = (appLogs || [])
      .filter(log => isSuccessLog(log) && log.fileId)
      .sort((a, b) => a.count - b.count);

    if (targets.length === 0) {
      await setPdfState({ state: 'error', error: chrome.i18n.getMessage('pdfNoImages') });
      return;
    }

    const images = [];
    const skipped = [];
    for (let i = 0; i < targets.length; i++) {
      await setPdfState({ state: 'running', done: i, total: targets.length });
      try {
        const blob = await downloadDriveFile(targets[i].fileId);
        images.push(await PdfBuilder.encodeImage(blob));
      } catch (e) {
        // ドライブで削除済みなどの画像は飛ばして続ける
        console.warn(`PDF: No.${targets[i].count} skipped`, e);
        skipped.push(String(targets[i].count).padStart(3, '0'));
      }
    }

    if (images.length === 0) {
      await setPdfState({ state: 'error', error: chrome.i18n.getMessage('pdfNoImages') });
      return;
    }

    await setPdfState({ state: 'uploading', done: targets.length, total: targets.length });

    const pad = (n) => String(n).padStart(2, '0');
    const now = new Date();
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const first = String(targets[0].count).padStart(3, '0');
    const last = String(targets[targets.length - 1].count).padStart(3, '0');
    const fileName = `PinshotDrive_${stamp}_No${first}-${last}.pdf`;

    const pdfBlob = PdfBuilder.build(images);
    const uploaded = await uploadToAppFolder(pdfBlob, fileName);

    await setPdfState({
      state: 'done',
      fileName,
      link: uploaded.webViewLink || null,
      pages: images.length,
      skipped
    });
  } catch (e) {
    const authError = e.message && (e.message.includes('401') || e.message.includes('token') || e.message.includes('Authorization'));
    await setPdfState({ state: 'error', error: authError ? chrome.i18n.getMessage('alertAuthError') : (e.message || 'PDF failed').slice(0, 200) });
  } finally {
    isBuildingPdf = false;
    processingCounter--;
    if (processingCounter <= 0) stopHeartbeat();
  }
}

async function deleteFile(fileId, count) {
  if (!fileId) throw new Error("File ID is missing");
  await trashFile(fileId);
  await updateLogStatusToUndo(count);
}

// 直前にアップロードしたファイルをゴミ箱へ移動する。
// 対象は「最後にアップロードが完了したファイル」で、その番号の履歴だけを取り消し済みにする。
async function performUndo() {
  const { lastUpload } = await chrome.storage.local.get(['lastUpload']);
  if (!lastUpload || !lastUpload.fileId) {
    notify(chrome.i18n.getMessage('alertUndoNoFile'));
    return;
  }

  try {
    await trashFile(lastUpload.fileId);
    await updateLogStatusToUndo(lastUpload.count);

    // 最新の番号を通常撮影で取り消したときだけ番号を戻し、次の撮影でその番号を使い直す
    // （撮り直しや、後ろの番号がすでに撮影済みの場合は番号を戻さない）
    if (!lastUpload.isSpot && lastUpload.count === memoryCount && memoryCount > 0) {
      memoryCount--;
      updateBadge(memoryCount);
      await chrome.storage.local.set({ uploadCount: memoryCount });
    }

    await chrome.storage.local.set({ lastUpload: null });

    notify(chrome.i18n.getMessage('notifyUndoMessage'), chrome.i18n.getMessage('notifyUndoTitle'));
    chrome.runtime.sendMessage({ type: 'UNDO_COMPLETE' }).catch(() => { });
  } catch (e) {
    console.error('Undo failed:', e);
    notify(chrome.i18n.getMessage('alertUndoFailed') + e.message);
    throw e;
  }
}

function processQueue(targetCount, fileName, dataUrl, currentScale, pageInfo, isSpot = false) {
  executionQueue = executionQueue.then(async () => {
    try {
      const data = await chrome.storage.local.get(['coords']);
      if (!data.coords) {
        throw new Error(chrome.i18n.getMessage('alertRangeNotSet'));
      }

      console.log(`[Processing] No.${targetCount} 開始`);

      // ★ステップ1: 加工（最新のスケールを使用して座標を計算）
      await saveLog(targetCount, fileName, chrome.i18n.getMessage('statusProcessing'));

      // 座標を現在のスケールに合わせて調整
      const scaledCoords = {
        x: data.coords.x * currentScale,
        y: data.coords.y * currentScale,
        w: data.coords.w * currentScale,
        h: data.coords.h * currentScale
      };

      const blob = await cropImage(dataUrl, scaledCoords);

      // ★ステップ4: 送信中
      await saveLog(targetCount, fileName, chrome.i18n.getMessage('statusUploading'));
      const uploadedFile = await uploadToAppFolder(blob, fileName);

      console.log(`[Success] No.${targetCount} 完了`);

      // ★ステップ5: 成功 (リンク付き+FileID保存)
      await saveLog(targetCount, fileName, chrome.i18n.getMessage('statusSuccess'), null, uploadedFile.webViewLink, uploadedFile.id);
      updateBadge(memoryCount);

      // Undo用に保持（Service Worker が止まっても消えないよう storage に保存）
      if (uploadedFile && uploadedFile.id) {
        await chrome.storage.local.set({ lastUpload: { fileId: uploadedFile.id, count: targetCount, isSpot: !!isSpot } });
      }

    } catch (error) {
      console.error(`[Error] No.${targetCount} 失敗:`, error);

      chrome.action.setBadgeBackgroundColor({ color: '#FF0000' });
      await saveLog(targetCount, fileName, chrome.i18n.getMessage('statusFail'), error.message, null);

      if (error.message && (error.message.includes('Authorization') || error.message.includes('token') || error.message.includes('401'))) {
        notify(chrome.i18n.getMessage('alertAuthError'));
      } else {
        notify(`No.${String(targetCount).padStart(3, '0')}: ${error.message || ''}`.slice(0, 200), chrome.i18n.getMessage('notifyUploadFailedTitle'));
      }
    } finally {
      processingCounter--;
      if (processingCounter <= 0) {
        stopHeartbeat();
      }
    }
  });
}

// --- Service Worker 生存対策用のアラーム ---
function startHeartbeat() {
  chrome.alarms.create('heartbeat', { periodInMinutes: 0.5 });
  console.log('[System] Service Worker Heartbeat 開始');
}

function stopHeartbeat() {
  chrome.alarms.clear('heartbeat');
  console.log('[System] Service Worker Heartbeat 終了');
}

// アラーム発生時に何もしない（存在自体が生存に繋がる）
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'heartbeat') {
    console.log('[System] Heartbeat pulse...');
  }
});

// ストレージの変更を監視して、メモリ変数を同期する (前回の修正を維持)
chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace === 'local' && changes.uploadCount) {
    const newValue = changes.uploadCount.newValue;
    memoryCount = newValue;
    updateBadge(memoryCount);
  }
  if (namespace === 'local' && changes.fileNameFormat) {
    fileNameFormat = changes.fileNameFormat.newValue;
  }
});

// --- ヘルパー関数群 ---

// ★修正: 既存ログがあれば更新し、常に連番順を維持＆同時書き込み競合を防ぐロジック
function saveLog(count, fileName, status, errorMsg, link, fileId, resetFileId = false) {
  logQueue = logQueue.then(async () => {
    const data = await chrome.storage.local.get(['appLogs']);
    let logs = data.appLogs || [];

    // 同じカウント番号のログを探す
    const index = logs.findIndex(log => log.count === count);

    const newLog = {
      time: new Date().toLocaleString(),
      count: count,
      fileName: fileName,
      status: status,
      error: errorMsg || '',
      link: link || null,
      fileId: fileId || null
    };

    if (index !== -1) {
      // スポット再撮影の開始時以外は、既存のfileNameやfileIdを必要に応じて維持する
      if (!fileName && logs[index].fileName) {
        newLog.fileName = logs[index].fileName;
      }
      if (!resetFileId && logs[index].fileId && !fileId) {
        newLog.fileId = logs[index].fileId;
      }
      logs[index] = newLog;
    } else {
      logs.unshift(newLog);
    }

    // 常に番号の降順（新しい番号が上、スポット再撮影しても元の順番位置）に整列
    logs.sort((a, b) => (b.count || 0) - (a.count || 0));

    if (logs.length > MAX_LOGS) logs = logs.slice(0, MAX_LOGS);

    await chrome.storage.local.set({ appLogs: logs });
  }).catch((e) => console.error('saveLog error:', e));
  return logQueue;
}

async function uploadToDrive(blob, folderId, fileName) {
  const token = await getAuthToken();
  const metadata = { name: fileName, parents: [folderId] };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', blob);
  const response = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink', {
    method: 'POST',
    headers: new Headers({ 'Authorization': 'Bearer ' + token }),
    body: form
  });
  if (!response.ok) {
    const errorText = await response.text();
    const err = new Error(`${response.status} ${errorText}`);
    err.status = response.status;
    throw err;
  }
  return await response.json();
}

// 保存先フォルダが消された・別アカウントに切り替わった場合は、フォルダを探し直して1回だけ再送する
async function uploadToAppFolder(blob, fileName) {
  const folderId = await getOrCreateAppFolder();
  try {
    return await uploadToDrive(blob, folderId, fileName);
  } catch (err) {
    if (err.status === 404 || err.status === 403) {
      await chrome.storage.local.remove('cachedFolderId');
      const freshFolderId = await getOrCreateAppFolder();
      return await uploadToDrive(blob, freshFolderId, fileName);
    }
    throw err;
  }
}

async function trashFile(fileId) {
  const token = await getAuthToken();
  const response = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?supportsAllDrives=true`, {
    method: 'PATCH',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ trashed: true })
  });

  if (!response.ok) {
    throw new Error(await response.text());
  }
}

async function getOrCreateAppFolder() {
  const storage = await chrome.storage.local.get(['cachedFolderId']);
  if (storage.cachedFolderId) return storage.cachedFolderId;
  const token = await getAuthToken();
  const q = `mimeType='application/vnd.google-apps.folder' and name='${APP_FOLDER_NAME}' and trashed=false`;
  const searchRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}`, {
    headers: { 'Authorization': `Bearer ${token}` }
  });
  if (!searchRes.ok) {
    throw new Error(`${searchRes.status} ${await searchRes.text()}`);
  }
  const searchData = await searchRes.json();
  let folderId;
  if (searchData.files && searchData.files.length > 0) {
    folderId = searchData.files[0].id;
  } else {
    const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: APP_FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' })
    });
    if (!createRes.ok) {
      throw new Error(`${createRes.status} ${await createRes.text()}`);
    }
    const createData = await createRes.json();
    folderId = createData.id;
  }
  chrome.storage.local.set({ cachedFolderId: folderId });
  return folderId;
}

async function cropImage(dataUrl, coords) {
  const existingContexts = await chrome.runtime.getContexts({});
  const offscreen = existingContexts.find(c => c.contextType === 'OFFSCREEN_DOCUMENT');
  if (!offscreen) {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html', reasons: ['BLOBS'], justification: 'To crop image'
    });
  }
  const response = await chrome.runtime.sendMessage({ type: 'CROP_IMAGE', dataUrl: dataUrl, coords: coords });
  const res = await fetch(response.dataUrl);
  return await res.blob();
}

function getAuthToken() {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive: false }, (token) => {
      if (chrome.runtime.lastError || !token) {
        chrome.identity.getAuthToken({ interactive: true }, (token) => {
          if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
          else resolve(token);
        });
      } else { resolve(token); }
    });
  });
}

function generateFileName(count, pageInfo) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');

  // ファイル名に使えない文字を置換
  const safeStr = (str) => (str || '').replace(/[\\/:*?"<>|]/g, '_');

  const replacements = {
    '{year}': now.getFullYear(),
    '{month}': pad(now.getMonth() + 1),
    '{day}': pad(now.getDate()),
    '{hour}': pad(now.getHours()),
    '{minute}': pad(now.getMinutes()),
    '{second}': pad(now.getSeconds()),
    '{count}': String(count).padStart(3, '0'),
    '{url}': safeStr(pageInfo?.url ? new URL(pageInfo.url).hostname : 'unknown'),
    '{title}': safeStr(pageInfo?.title || 'untitled')
  };

  let name = fileNameFormat;
  for (const [key, value] of Object.entries(replacements)) {
    name = name.split(key).join(value);
  }

  // 拡張子補完
  if (!name.toLowerCase().endsWith('.png')) {
    name += '.png';
  }

  return name;
}

// 指定番号の履歴を「取り消し済」にする（saveLog と同じキューで書き込み競合を防ぐ）
function updateLogStatusToUndo(targetCount) {
  logQueue = logQueue.then(async () => {
    const data = await chrome.storage.local.get(['appLogs']);
    const logs = data.appLogs || [];
    const index = logs.findIndex(log => log.count === targetCount);
    if (index === -1) return;
    logs[index].status = chrome.i18n.getMessage('statusUndo');
    logs[index].error = '(Undo)';
    await chrome.storage.local.set({ appLogs: logs });
  }).catch((e) => console.error('updateLogStatusToUndo error:', e));
  return logQueue;
}
