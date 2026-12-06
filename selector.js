(() => {
  // すでに選択オーバーレイが表示されている場合は何もしない（二重起動防止）
  if (document.getElementById('pd-overlay')) return;

  // 1. オーバーレイ（画面全体を覆う半透明の膜）を作成
  const overlay = document.createElement('div');
  overlay.id = 'pd-overlay';
  // スタイルを適用（画面全体、半透明黒、カーソルを十字に）
  Object.assign(overlay.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    width: '100vw',
    height: '100vh',
    backgroundColor: 'rgba(0, 0, 0, 0.3)',
    zIndex: '9999999', // 最前面に表示
    cursor: 'crosshair'
  });

  // 2. 選択ボックス（実際に点線で囲まれる四角形）を作成
  const box = document.createElement('div');
  Object.assign(box.style, {
    border: '2px dashed #FFF', // 白い点線
    backgroundColor: 'rgba(255, 255, 255, 0.2)', // 中身はうっすら白く
    position: 'absolute',
    display: 'none' // 最初は非表示
  });
  overlay.appendChild(box);
  document.body.appendChild(overlay);

  // マウスドラッグの状態管理用変数
  let startX, startY, isDragging = false;

  // --- マウス操作イベントの定義 ---

  // マウスボタンが押されたとき（選択開始）
  const onMouseDown = (e) => {
    isDragging = true;
    startX = e.clientX;
    startY = e.clientY;

    // ボックスを表示開始
    box.style.display = 'block';
    updateBox(e.clientX, e.clientY);
  };

  // マウスが動いたとき（範囲の更新）
  const onMouseMove = (e) => {
    if (!isDragging) return;
    updateBox(e.clientX, e.clientY);
  };

  // ボックスのサイズと位置を計算して更新する関数
  const updateBox = (currentX, currentY) => {
    const width = Math.abs(currentX - startX);
    const height = Math.abs(currentY - startY);
    const left = Math.min(currentX, startX);
    const top = Math.min(currentY, startY);

    Object.assign(box.style, {
      width: width + 'px',
      height: height + 'px',
      left: left + 'px',
      top: top + 'px'
    });
  };

  // マウスボタンが離されたとき（選択完了・確定）
  const onMouseUp = () => {
    isDragging = false;

    // 最終的なボックスの位置情報を取得
    const rect = box.getBoundingClientRect();

    // 保存する座標データ（CSSピクセル単位で保存し、撮影時に動的にスケールする）
    const coords = {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      w: Math.round(rect.width),
      h: Math.round(rect.height)
    };

    // 極端に小さい範囲（クリックミスなど）でなければ保存
    if (coords.w > 5 && coords.h > 5) {
      // Chromeのストレージに保存
      chrome.storage.local.set({ coords: coords }, () => {
        cleanup(); // 後片付け（案内を出す前にオーバーレイを消す）
        // 実際に設定されている撮影ショートカットを案内する（ユーザーが変更している場合があるため）
        chrome.runtime.sendMessage({ type: 'GET_CAPTURE_SHORTCUT' }, (res) => {
          void chrome.runtime.lastError;
          const shortcut = res && res.shortcut;
          alert(shortcut
            ? chrome.i18n.getMessage('alertRangeSet', [shortcut])
            : chrome.i18n.getMessage('alertRangeSetNoShortcut'));
        });
      });
    } else {
      cleanup(); // キャンセル扱い
    }
  };

  // 後片付け関数（オーバーレイを削除）
  const cleanup = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
  };

  // Escキーが押されたらキャンセル
  const onKeyDown = (e) => {
    if (e.key === 'Escape') cleanup();
  };

  // イベントリスナーを登録
  overlay.addEventListener('mousedown', onMouseDown);
  overlay.addEventListener('mousemove', onMouseMove);
  overlay.addEventListener('mouseup', onMouseUp);
  document.addEventListener('keydown', onKeyDown, true);
})();