// メッセージを受け取るリスナー
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // トリミング依頼('CROP_IMAGE')が来たら
  if (msg.type === 'CROP_IMAGE') {
    
    // 画像オブジェクトを作成
    const img = new Image();
    
    // 画像が読み込まれたら処理を実行
    img.onload = () => {
      // キャンバスを作成（指定されたサイズで）
      const canvas = document.createElement('canvas');
      canvas.width = msg.coords.w;
      canvas.height = msg.coords.h;
      
      const ctx = canvas.getContext('2d');
      
      // 画像を描画（トリミング）
      // drawImage(元画像, 元X, 元Y, 元幅, 元高, 先X, 先Y, 先幅, 先高)
      ctx.drawImage(
        img,
        msg.coords.x, msg.coords.y, msg.coords.w, msg.coords.h, // 切り抜く範囲
        0, 0, msg.coords.w, msg.coords.h                        // 描画する場所
      );
      
      // 結果をBase64形式で返却
      sendResponse({ dataUrl: canvas.toDataURL('image/png') });
    };
    
    // データのセット（読み込み開始）
    img.src = msg.dataUrl;
    
    return true; // 非同期でレスポンスを返すことをChromeに伝える
  }
});