const APP_FOLDER_NAME = "PinshotDrive";
const MAX_LOGS = 50; // ログ保存件数

// 処理を順番待ちさせるためのキュー
let executionQueue = Promise.resolve();

// 初期化
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(['uploadCount'], (result) => {
    updateBadge(result.uploadCount || 0);
  });
});

function updateBadge(count) {
  chrome.action.setBadgeText({ text: count.toString() });
  chrome.action.setBadgeBackgroundColor({ color: '#4285F4' });
}

chrome.commands.onCommand.addListener((command) => {
  if (command === 'take_screenshot') {
    captureAndUpload();
  }
});

// メイン処理（キューイング付き）
async function captureAndUpload() {
  // 前の処理が終わるのを待ってから実行
  executionQueue = executionQueue.then(async () => {
    let currentCount = 0;
    
    try {
      const data = await chrome.storage.local.get(['coords', 'uploadCount']);
      if (!data.coords) {
        alert('【PinshotDrive】範囲未設定です。アイコンから範囲を選択してください。');
        return;
      }

      // 1. カウントアップ（楽観的更新）
      const lastCount = data.uploadCount || 0;
      currentCount = lastCount + 1;
      
      // バッジを即座に更新（青色）
      chrome.action.setBadgeBackgroundColor({ color: '#4285F4' });
      updateBadge(currentCount);
      await chrome.storage.local.set({ uploadCount: currentCount });

      console.log(`[Processing] No.${currentCount} 開始`);

      // 2. 撮影 & トリミング
      const dataUrl = await chrome.tabs.captureVisibleTab(null, { format: 'png' });
      const blob = await cropImage(dataUrl, data.coords);
      
      // 3. アップロード & リンク取得
      const folderId = await getOrCreateAppFolder();
      const fileName = generateFileName(currentCount);
      const uploadedFile = await uploadToDrive(blob, folderId, fileName);
      
      console.log(`[Success] No.${currentCount} 完了`);

      // 4. 成功ログ保存 (リンク付き)
      await saveLog(currentCount, fileName, '成功', null, uploadedFile.webViewLink);

    } catch (error) {
      console.error(`[Error] No.${currentCount} 失敗:`, error);
      
      // エラー時はバッジを赤くする
      chrome.action.setBadgeBackgroundColor({ color: '#FF0000' });
      
      // 失敗ログ保存 (リンクなし)
      const errorFileName = generateFileName(currentCount);
      await saveLog(currentCount, errorFileName, '失敗', error.message, null);
      
      // 認証エラー時のアラート（★ここだけ変更しました★）
      if (error.message && (error.message.includes('Authorization') || error.message.includes('token'))) {
        alert('【PinshotDrive】認証エラーです。\nアイコンをクリックし、ポップアップ内の「連携する」ボタンを押してください。');
      }
    }
  });
}

// --- ヘルパー関数群 ---

async function saveLog(count, fileName, status, errorMsg, link) {
  const data = await chrome.storage.local.get(['appLogs']);
  let logs = data.appLogs || [];
  
  const newLog = {
    time: new Date().toLocaleString(),
    count: count,
    fileName: fileName,
    status: status,
    error: errorMsg || '',
    link: link || null
  };
  
  logs.unshift(newLog); // 先頭に追加
  if (logs.length > MAX_LOGS) logs = logs.slice(0, MAX_LOGS);
  
  await chrome.storage.local.set({ appLogs: logs });
}

async function uploadToDrive(blob, folderId, fileName) {
  const token = await getAuthToken();
  const metadata = { name: fileName, parents: [folderId] };

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', blob);

  // fieldsパラメータで webViewLink を要求
  const response = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink', {
    method: 'POST',
    headers: new Headers({ 'Authorization': 'Bearer ' + token }),
    body: form
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error('Upload failed: ' + errorText);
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