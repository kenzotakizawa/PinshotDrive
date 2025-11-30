// 「Googleアカウントと連携」ボタンが押されたら
document.getElementById('connect').addEventListener('click', () => {
  const status = document.getElementById('status');
  
  // ステータスを更新
  status.textContent = '認証中...';
  status.style.color = '#666';
  
  // ChromeのIdentity APIを使ってGoogle認証トークンを取得する
  // interactive: true にすると、未認証の場合にログイン画面がポップアップします
  chrome.identity.getAuthToken({ interactive: true }, (token) => {
    if (chrome.runtime.lastError) {
      // エラーが発生した場合（ポップアップを閉じた、認証拒否など）
      status.textContent = 'エラー: ' + chrome.runtime.lastError.message;
      status.style.color = '#d93025'; // 赤色
      // ※現時点ではCLIENT_IDを設定していないので、必ずここでエラーになりますがOKです
    } else {
      // 成功した場合
      status.textContent = '連携成功！準備完了です。';
      status.style.color = '#188038'; // 緑色
    }
  });
});