const APP_FOLDER_NAME = "PinshotDrive";
const MAX_LOGS = 50;

let executionQueue = Promise.resolve();
let memoryCount = 0;
let isInitialized = false;
let processingCounter = 0;
let activeWindowId = null;

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const initCount = () => {
  return new Promise((resolve) => {
    chrome.storage.local.get(['uploadCount'], (result) => {
      memoryCount = result.uploadCount || 0;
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

      // 最初は「待機中」ログを作成
      const initialFileName = generateFileName(currentTaskCount);
      await saveLog(currentTaskCount, initialFileName, chrome.i18n.getMessage('statusWaiting'));

      // カウンター管理と生存対策（アラーム開始）
      processingCounter++;
      startHeartbeat();

      // 画像データとスケールを持ってキューに並ぶ
      processQueue(currentTaskCount, dataUrl, currentScale);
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
});

function processQueue(targetCount, dataUrl, currentScale) {
  executionQueue = executionQueue.then(async () => {
    const fileName = generateFileName(targetCount);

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

      // ★ステップ5: 成功 (リンク付き)
      await saveLog(targetCount, fileName, chrome.i18n.getMessage('statusSuccess'), null, uploadedFile.webViewLink);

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
});

// --- ヘルパー関数群 ---

// ★修正: 既存ログがあれば更新するロジック
async function saveLog(count, fileName, status, errorMsg, link) {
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
    link: link || null
  };

  if (index !== -1) {
    // あれば更新（上書き）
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
  return await response.json();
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

function generateFileName(count) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const timeStr = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const countStr = String(count).padStart(3, '0');
  return `${countStr}_${dateStr}_${timeStr}.png`;
}