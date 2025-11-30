document.getElementById('open-options').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

document.getElementById('select-area').addEventListener('click', async () => {
  console.log("[Debug] 1. ボタンクリック検知");

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    console.log("[Debug] 2. タブID取得完了:", tab.id);

    // ガード処理: Chrome設定ページや空のタブでは実行しない
    if (!tab.url || tab.url.startsWith("chrome://")) {
        console.warn("[Debug] 実行不可ページです:", tab.url);
        alert("このページでは実行できません。\nYahoo!やGoogleなどの通常のWebページで試してください。");
        return;
    }

    // スクリプト注入
    await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['selector.js'], 
    });
    console.log("[Debug] 3. selector.js 注入成功");

    window.close();
  } catch (err) {
    console.error("[Debug] エラー発生:", err);
  }
});