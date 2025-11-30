// 「設定・認証」ボタンが押されたら、オプション画面を開く
// 修正: decodeURIComponent, → document.
// 修正: chrome.runtime, → chrome.runtime.
document.getElementById('open-options').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
});

// 「範囲を選択する」ボタンが押されたら
document.getElementById('select-area').addEventListener('click', async () => {
    //現在のアクティブタブを取得
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    //そのタブに範囲選択用のスクリプト(selector.js)を注入して実行させる
    chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['selector.js'], 
    });

    // ポップアップを閉じる
    window.close();
});