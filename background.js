const APP_FOLDER_NAME = "PinshotDrive";
const MAX_LOGS = 50;

// 処理を順番待ちさせるためのキュー
let executionQueue = Promise.resolve();

// メモリ上でカウントを管理する変数
let memoryCount = 0;
let isInitialized = false;

// 現在処理中のタスク数
let processingCounter = 0;
let activeWindowId = null;

// 待ち時間を作るための関数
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

// インストール時だけウェルカムページを開く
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

// タブ切り替え監視（警告通知）
chrome.tabs.onActivated.addListener((activeInfo) => {
  if (processingCounter > 0 && activeInfo.windowId === activeWindowId) {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: '⚠️ 撮影処理中です！',
      message: 'タブを切り替えると、間違った画面が保存される可能性があります。元のタブに戻してください。',
      priority: 2
    });
  }
});

// ショートカット検知
chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'take_screenshot') {
    if (!isInitialized) await initCount();

    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab) return;

    memoryCount++;
    processingCounter++;
    activeWindowId = tab.windowId;

    const currentTaskCount = memoryCount;
    updateBadge(currentTaskCount);
    
    processQueue(currentTaskCount, tab.windowId);
  }
});

// キュー処理
function processQueue(targetCount, targetWindowId) {
  executionQueue = executionQueue.then(async () => {
    // ファイル名を先に決めておく
    const fileName = generateFileName(targetCount);

    try {
      const data = await chrome.storage.local.get(['coords']);
      if (!data.coords) {
        alert('【PinshotDrive】範囲未設定です。');
        processingCounter--;
        return;
      }

      console.log(`[Processing] No.${targetCount} 開始`);

      // 待機中
      await saveLog(targetCount, fileName, '待機中');
      await wait(500);

      // 撮影中
      await saveLog(targetCount, fileName, '撮影中');
      await chrome.storage.local.set({ uploadCount: targetCount });
      const dataUrl = await chrome.tabs.captureVisibleTab(targetWindowId, { format: 'png' });
      
      // 加工中
      await saveLog(targetCount, fileName, '加工中');
      const blob = await cropImage(dataUrl, data.coords);
      
      // 送信中
      await saveLog(targetCount, fileName, '送信中');
      const folderId = await getOrCreateAppFolder();
      const uploadedFile = await uploadToDrive(blob, folderId, fileName);
      
      console.log(`[Success] No.${targetCount} 完了`);

      // 成功（リンク付き）
      await saveLog(targetCount, fileName, '成功', null, uploadedFile.webViewLink);

    } catch (error) {
      console.error(`[Error] No.${targetCount} 失敗:`, error);
      
      chrome.action.setBadgeBackgroundColor({ color: '#FF0000' });
      await saveLog(targetCount, fileName, '失敗', error.message, null);
      
      if (error.message && (error.message.includes('Authorization') || error.message.includes('token'))) {
        alert('【PinshotDrive】認証エラーです。ポップアップから再連携してください。');
      }
    } finally {
      processingCounter--;
    }
  });
}

// ★★★ ここが復活させた同期処理です ★★★
// ストレージの変更を監視して、メモリ変数を同期する
chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace === 'local' && changes.uploadCount) {
    const newValue = changes.uploadCount.newValue;
    // メモリ上のカウントを新しい値（リセット時は0）に同期
    memoryCount = newValue;
    // 念のためバッジも更新
    updateBadge(memoryCount);
    console.log(`[System] カウントがリセットされました: ${newValue}`);
  }
});
// ★★★★★★★★★★★★★★★★★★★★★★★

// --- ヘルパー関数群 ---

async function saveLog(count, fileName, status, errorMsg, link) {
  const data = await chrome.storage.local.get(['appLogs']);
  let logs = data.appLogs || [];
  
  // 既存のログを探して更新、なければ追加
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
    logs[index] = newLog;
  } else {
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