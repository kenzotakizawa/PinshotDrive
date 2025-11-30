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

// --- ヘルパー関数群（現時点では中身は空または仮実装でOKです） ---

// 【次回実装予定】Offscreen APIを使った画像のトリミング処理
async function cropImage(dataUrl, coords) {
    console.log('（仮実装）トリミング処理は次回実装します。今は元の画像をそのまま返します。');
    // とりあえず動くように、元の画像をそのままBlobにして返す仮実装
    const res = await fetch(dataUrl);
    return await res.blob();
}

// 【次回実装予定】フォルダIDの取得・作成
async function getOrCreateAppFolder() {
    console.log('（仮実装）フォルダ取得処理は次回実装します。仮のIDを返します。');
    return 'DUMMY_FOLDER_ID';
}

// 【次回実装予定】Google Driveへのアップロード
async function uploadToDrive(blob, folderId, fileName) {
    console.log('（仮実装）アップロード処理は次回実装します。成功したことにします。');
    // 実際にはアップロードしないが、エラーを投げずに終了する
    return;
}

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