// 固定フォルダ名（この名前のフォルダに保存します）
const APP_FOLDER_NAME = "PinshotDrive";

// 初期化処理：拡張機能が読み込まれたときに実行
chrome.runtime.onInstalled.addListener(() => {
  // 保存されているバッジカウントを読み込む
  chrome.storage.local.get(['uploadCount'], (result) => {
    // なければ0、あればその値をセットしてバッジを更新
    updateBadge(result.uploadCount || 0);
  });
});

// バッジの表示を更新する関数
function updateBadge(count) {
  chrome.action.setBadgeText({ text: count.toString() }); // 数値を文字列にして表示
  chrome.action.setBadgeBackgroundColor({ color: '#4285F4' }); // 背景色を青に
}

// ショートカットキーが押されたことを検知するリスナー
chrome.commands.onCommand.addListener((command) => {
  // manifest.jsonで定義したコマンド名と一致するか確認
  if (command === 'take_screenshot') {
    console.log('ショートカット検知: 撮影プロセスを開始します');
    captureAndUpload(); // 撮影＆アップロード処理を実行
  }
});

// メイン処理：撮影からアップロードまでの一連の流れ
async function captureAndUpload() {
  try {
    // 1. 必要な情報（撮影範囲の座標、現在のカウント）をストレージから取得
    const data = await chrome.storage.local.get(['coords', 'uploadCount']);

    // 座標が保存されていない場合はエラー通知
    if (!data.coords) {
      alert('【PinshotDrive】\nまだ撮影範囲が決まっていません。\nアイコンをクリックして「📷 範囲を選択する」を実行してください。');
      return; // 処理を中断
    }

    let currentCount = data.uploadCount || 0;

    console.log('Step 1: 画面全体を撮影中...');
    // 2. 現在表示されているタブの画面全体を撮影 (Base64形式の画像データとして取得)
    // ※ captureVisibleTab は Manifest V3 ではアクティブなタブに対して実行されます
    const dataUrl = await chrome.tabs.captureVisibleTab(null, { format: 'png' });

    console.log('Step 2: 指定座標でトリミング中...');
    // 3. 撮影した全体画像から、指定された座標(data.coords)の部分だけを切り抜く
    // ※ cropImage関数は後で定義します（Offscreen APIを使用）
    const blob = await cropImage(dataUrl, data.coords);

    console.log('Step 3: 保存先フォルダを確認中...');
    // 4. 保存先となる「PinshotDrive」フォルダのIDを取得（なければ作成する）
    // ※ getOrCreateAppFolder関数は後で定義します
    const folderId = await getOrCreateAppFolder();

    // 5. ファイル名を生成（例: 001_20231130_100000.png）
    currentCount++; // カウントを1つ進める
    const fileName = generateFileName(currentCount);

    console.log(`Step 4: Googleドライブへアップロード中 (${fileName})...`);
    // 6. Googleドライブへファイルをアップロード
    // ※ uploadToDrive関数は後で定義します
    await uploadToDrive(blob, folderId, fileName);

    // 7. 完了処理：新しいカウントを保存し、バッジを更新
    chrome.storage.local.set({ uploadCount: currentCount });
    updateBadge(currentCount);
    console.log('完了: アップロード成功！');

  } catch (error) {
    // エラーハンドリング
    console.error('PinshotDrive Error:', error);
    // 認証エラーっぽいメッセージが含まれていたら、ユーザーに再認証を促す
    if (error.message.includes('Authorization') || error.message.includes('token')) {
      alert('【PinshotDrive】\nGoogle認証が必要です（または期限切れです）。\nアイコンを右クリック → オプションから「連携」を行ってください。');
    }
  }
}

// --- ヘルパー関数群（本実装） ---

// 認証トークンを取得する関数
function getAuthToken() {
  return new Promise((resolve, reject) => {
    // まずは非対話モード（裏）でトークン取得を試みる
    chrome.identity.getAuthToken({ interactive: false }, (token) => {
      if (chrome.runtime.lastError || !token) {
        // 失敗したら（初回や期限切れ）、対話モード（ポップアップ）で再試行
        console.log('トークン取得（非対話）失敗、対話モードで再試行します...');
        chrome.identity.getAuthToken({ interactive: true }, (token) => {
          if (chrome.runtime.lastError) {
            // それでもダメならエラー
            reject(chrome.runtime.lastError);
          } else {
            // 成功
            resolve(token);
          }
        });
      } else {
        // 非対話モードで成功
        resolve(token);
      }
    });
  });
}

// 保存先フォルダ「PinshotDrive」のIDを取得（なければ作成）する関数
async function getOrCreateAppFolder() {
  // 1. まずキャッシュ（ローカルストレージ）を確認
  const storage = await chrome.storage.local.get(['cachedFolderId']);
  if (storage.cachedFolderId) {
    console.log('フォルダIDをキャッシュから取得しました:', storage.cachedFolderId);
    return storage.cachedFolderId;
  }

  console.log('フォルダIDのキャッシュがありません。Driveを検索します...');
  const token = await getAuthToken();

  // 2. Googleドライブ内を検索
  // 条件: フォルダである AND 名前が'PinshotDrive' AND ゴミ箱に入っていない
  const q = `mimeType='application/vnd.google-apps.folder' and name='${APP_FOLDER_NAME}' and trashed=false`;
  const searchUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}`;

  const searchRes = await fetch(searchUrl, {
    headers: { 'Authorization': `Bearer ${token}` } // 認証ヘッダー
  });
  if (!searchRes.ok) throw new Error('フォルダ検索に失敗しました');
  const searchData = await searchRes.json();

  let folderId;
  if (searchData.files && searchData.files.length > 0) {
    // 3a. 見つかった場合：そのIDを使う
    folderId = searchData.files[0].id;
    console.log('既存のフォルダが見つかりました:', folderId);
  } else {
    // 3b. 見つからなかった場合：新規作成する
    console.log('フォルダが見つかりません。新規作成します...');
    const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name: APP_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder'
      })
    });
    if (!createRes.ok) throw new Error('フォルダ作成に失敗しました');
    const createData = await createRes.json();
    folderId = createData.id;
    console.log('フォルダを新規作成しました:', folderId);
  }

  // 4. 取得したIDをキャッシュに保存（次回以降の高速化のため）
  chrome.storage.local.set({ cachedFolderId: folderId });
  return folderId;
}

// Google Driveへファイルをアップロードする関数
async function uploadToDrive(blob, folderId, fileName) {
  const token = await getAuthToken();

  // アップロードするファイルのメタデータ（ファイル名と保存先フォルダ）
  const metadata = {
    name: fileName,
    parents: [folderId]
  };

  // マルチパートアップロード用のフォームデータを作成
  const form = new FormData();
  // 1つ目のパート: メタデータ（JSON）
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  // 2つ目のパート: 実際の画像データ（Blob）
  form.append('file', blob);

  console.log('アップロードを開始します...');
  // Drive API に POST リクエストを送信
  const response = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
    method: 'POST',
    headers: new Headers({ 'Authorization': 'Bearer ' + token }),
    body: form
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error('アップロードに失敗しました: ' + errorText);
  }
  // 成功したら何もしない（エラーを投げない）
}

// Offscreen APIを使った画像のトリミング処理（本実装）
async function cropImage(dataUrl, coords) {
  console.log('Offscreenドキュメントを確認中...');
  
  // すでにOffscreenドキュメントが存在するか確認
  const existingContexts = await chrome.runtime.getContexts({});
  const offscreen = existingContexts.find(c => c.contextType === 'OFFSCREEN_DOCUMENT');

  // なければ作成する
  if (!offscreen) {
    console.log('Offscreenドキュメントを作成します...');
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['BLOBS'], // 画像処理(BLOBS)のために使うと宣言
      justification: 'To crop image' // 理由
    });
  }

  // Offscreenドキュメントにメッセージを送ってトリミングを依頼
  const response = await chrome.runtime.sendMessage({
    type: 'CROP_IMAGE',
    dataUrl: dataUrl,
    coords: coords
  });

  // 結果（Base64）を受け取り、Blob形式に変換して返す
  const res = await fetch(response.dataUrl);
  return await res.blob();
}

// ファイル名生成 (連番 + 日時)
// ... (これはそのまま) ...

// ファイル名生成 (連番 + 日時)
function generateFileName(count) {
  const now = new Date();
  // ゼロ埋め関数（1桁の数字を2桁にする）
  const pad = (n) => String(n).padStart(2, '0');

  const dateStr = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const timeStr = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  // カウントを3桁のゼロ埋めにする（例: 001）
  const countStr = String(count).padStart(3, '0');

  return `${countStr}_${dateStr}_${timeStr}.png`;
}