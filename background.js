const APP_FOLDER_NAME = "PinshotDrive";
const MAX_LOGS = 50;

let executionQueue = Promise.resolve();
let memoryCount = 0;
let isInitialized = false;
let processingCounter = 0;
let activeWindowId = null;
let fileNameFormat = '{count}_{year}{month}{day}_{hour}{minute}{second}'; // デフォルト
let lastUploadedFileId = null; // Undo用

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const initCount = () => {
  return new Promise((resolve) => {
    chrome.storage.local.get(['uploadCount', 'fileNameFormat'], (result) => {
      memoryCount = result.uploadCount || 0;
      if (result.fileNameFormat) fileNameFormat = result.fileNameFormat;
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

function updateBadge(count) {
  chrome.action.setBadgeText({ text: count.toString() });
  chrome.action.setBadgeBackgroundColor({ color: '#4285F4' });
}

chrome.tabs.onActivated.addListener((activeInfo) => {
  if (processingCounter > 0 && activeInfo.windowId === activeWindowId) {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: chrome.i18n.getMessage('notifyTabSwitchTitle'),
      message: chrome.i18n.getMessage('notifyTabSwitchMessage'),
      priority: 2
    });
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'take_screenshot') {
    if (!isInitialized) await initCount();

    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab) return;

    memoryCount++;
    activeWindowId = tab.windowId;

    const currentTaskCount = memoryCount;
    updateBadge(currentTaskCount);

    // ★改善: この瞬間の画面を即座に撮る（権限があるうちに）
    try {
      // ズレ防止: 現在のタブの解像度/ズーム倍率を取得
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => window.devicePixelRatio || 1
      });
      const currentScale = results[0].result;

      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });

      const pageInfo = { title: tab.title, url: tab.url };

      // 最初は「待機中」ログを作成
      const initialFileName = generateFileName(currentTaskCount, pageInfo);
      await saveLog(currentTaskCount, initialFileName, chrome.i18n.getMessage('statusWaiting'));

      // カウンター管理と生存対策（アラーム開始）
      processingCounter++;
      startHeartbeat();

      // 画像データとスケールを持ってキューに並ぶ
      processQueue(currentTaskCount, dataUrl, currentScale, pageInfo);
    } catch (error) {
      console.error('Capture failed:', error);
      chrome.notifications.create({
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: chrome.i18n.getMessage('notifyCaptureFailedTitle'),
        message: chrome.i18n.getMessage('notifyCaptureFailedMessage')
      });
      processingCounter--;
    }
  }

  // Undoコマンド
  if (command === 'undo_upload') {
    await performUndo();
  }
});

// ポップアップからのメッセージ受信
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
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

async function deleteFile(fileId, count) {
  if (!fileId) throw new Error("File ID is missing");
  await trashFile(fileId);
  await updateLogStatusToUndo(count);
}

async function performUndo() {
  console.log('[Undo] Start performing undo. Last File ID:', lastUploadedFileId);
  if (!lastUploadedFileId) {
    alert(chrome.i18n.getMessage('alertUndoNoFile'));
    return;
  }

  try {
    console.log('[Undo] Trashing file...');
    await trashFile(lastUploadedFileId);
    console.log('[Undo] File trashed.');

    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: chrome.i18n.getMessage('notifyUndoTitle'),
      message: chrome.i18n.getMessage('notifyUndoMessage')
    });

    // ログの状態を「取り消し済み」に更新
    console.log('[Undo] Updating log status for count:', memoryCount);
    await updateLogStatusToUndo(memoryCount);

    // カウントを -1 する
    if (memoryCount > 0) {
      console.log('[Undo] Decrementing count. Current:', memoryCount);
      memoryCount--;
      updateBadge(memoryCount);
      await chrome.storage.local.set({ uploadCount: memoryCount });
      console.log('[Undo] New count:', memoryCount);
    }

    lastUploadedFileId = null;

    // ポップアップなどが開いていれば通知してリロードさせる
    chrome.runtime.sendMessage({ type: 'UNDO_COMPLETE' }).catch(() => {
      // ポップアップが開いていない場合はエラーになるが無視して良い
    });

  } catch (e) {
    console.error('Undo failed:', e);
    alert(chrome.i18n.getMessage('alertUndoFailed') + e.message);
  }
}

function processQueue(targetCount, dataUrl, currentScale, pageInfo) {
  executionQueue = executionQueue.then(async () => {
    const fileName = generateFileName(targetCount, pageInfo);

    try {
      const data = await chrome.storage.local.get(['coords']);
      if (!data.coords) {
        alert(chrome.i18n.getMessage('alertRangeNotSet'));
        processingCounter--;
        return;
      }

      console.log(`[Processing] No.${targetCount} 開始`);

      // ★ステップ1: 待機
      await saveLog(targetCount, fileName, chrome.i18n.getMessage('statusWaiting'));
      await wait(500);

      // ★ステップ2: 撮影（済みデータを使用）
      await saveLog(targetCount, fileName, chrome.i18n.getMessage('statusCapturing'));
      await chrome.storage.local.set({ uploadCount: targetCount });
      // すでに onCommand で撮っておいた dataUrl を使うので、ここでは撮影しない

      // ★ステップ3: 加工（最新のスケールを使用して座標を計算）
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
      const folderId = await getOrCreateAppFolder();
      const uploadedFile = await uploadToDrive(blob, folderId, fileName);

      console.log(`[Success] No.${targetCount} 完了`);

      // ★ステップ5: 成功 (リンク付き+FileID保存)
      await saveLog(targetCount, fileName, chrome.i18n.getMessage('statusSuccess'), null, uploadedFile.webViewLink, uploadedFile.id);

      // Undo用にIDを保持
      if (uploadedFile && uploadedFile.id) {
        lastUploadedFileId = uploadedFile.id;
      }

    } catch (error) {
      console.error(`[Error] No.${targetCount} 失敗:`, error);

      chrome.action.setBadgeBackgroundColor({ color: '#FF0000' });
      await saveLog(targetCount, fileName, chrome.i18n.getMessage('statusFail'), error.message, null);

      if (error.message && (error.message.includes('Authorization') || error.message.includes('token'))) {
        alert(chrome.i18n.getMessage('alertAuthError'));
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

// ★修正: 既存ログがあれば更新するロジック
// fileId を引数に追加
async function saveLog(count, fileName, status, errorMsg, link, fileId) {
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
    fileId: fileId || null // 追加
  };

  if (index !== -1) {
    // 既存ログの fileId を維持したい場合があるが、
    // ここでは statusSuccess のときに確実に渡ってくるので、上書きでOK。
    // ただし、statusWaitingなどのときは fileId が null で来るので、
    // 既存の fileId を消さないように注意が必要。
    if (logs[index].fileId && !fileId) {
      newLog.fileId = logs[index].fileId;
    }
    logs[index] = newLog;
  } else {
    // なければ新規追加
    logs.unshift(newLog);
  }

  if (logs.length > MAX_LOGS) logs = logs.slice(0, MAX_LOGS);

  await chrome.storage.local.set({ appLogs: logs });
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
    throw new Error(errorText);
  }
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(errorText);
  }
  return await response.json();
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

async function updateLogStatusToUndo(targetCount) {
  const data = await chrome.storage.local.get(['appLogs']);
  let logs = data.appLogs || [];

  console.log(`[Undo] Searching log for count: ${targetCount}`);

  // カウントが一致するログを探す
  const targetLogIndex = logs.findIndex(log => log.count === targetCount);

  if (targetLogIndex !== -1) {
    console.log(`[Undo] Log found at index ${targetLogIndex}. Updating status.`);
    logs[targetLogIndex].status = chrome.i18n.getMessage('statusUndo');
    logs[targetLogIndex].error = '(Undo)';
    await chrome.storage.local.set({ appLogs: logs });
  } else {
    // 見つからない場合は最新の成功ログをフォールバック検索（古い仕様との互換性のため念のため）
    console.warn(`[Undo] Log not found for count: ${targetCount}. Trying fallback.`);
    const fallbackIndex = logs.findIndex(log => log.status === chrome.i18n.getMessage('statusSuccess') || log.status === '成功' || log.status === 'Success');
    if (fallbackIndex !== -1) {
      logs[fallbackIndex].status = chrome.i18n.getMessage('statusUndo');
      logs[fallbackIndex].error = '(Undo)';
      await chrome.storage.local.set({ appLogs: logs });
    }
  }
}