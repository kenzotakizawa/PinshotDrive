// DOM読み込み完了時に実行
document.addEventListener('DOMContentLoaded', async () => {
    checkAuthStatus();
    loadLogs(); // 初回表示
});

// ★追加: ストレージが変化したら、ログ表示をリアルタイム更新する
chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'local' && changes.appLogs) {
        // ログデータが変わったので再描画
        loadLogs();
    }
});

// 認証チェック関数
function checkAuthStatus() {
    const authSection = document.getElementById('auth-section');
    chrome.identity.getAuthToken({ interactive: false }, (token) => {
        if (chrome.runtime.lastError || !token) {
            showLoginUI(authSection);
        } else {
            showConnectedUI(authSection);
        }
    });
}

function showLoginUI(container) {
    container.innerHTML = `
        <div class="auth-disconnected">⚠️ Google未連携</div>
        <button id="btn-login" class="btn-auth">Googleと連携する</button>
    `;
    document.getElementById('btn-login').addEventListener('click', () => {
        container.innerHTML = '<div class="auth-loading">認証ウィンドウを開いています...</div>';
        chrome.identity.getAuthToken({ interactive: true }, (token) => {
            if (chrome.runtime.lastError) {
                container.innerHTML = `<div class="auth-disconnected">エラー: ${chrome.runtime.lastError.message}</div>`;
                setTimeout(() => showLoginUI(container), 2000);
            } else {
                showConnectedUI(container);
            }
        });
    });
}

function showConnectedUI(container) {
    container.innerHTML = `
        <div class="auth-connected">
            <span>✅</span> Googleドライブ連携済み
        </div>
    `;
}

document.getElementById('select-area').addEventListener('click', async () => {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab.url || tab.url.startsWith("chrome://")) {
            alert("このページでは実行できません。");
            return;
        }
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['selector.js'] });
        window.close();
    } catch (err) { console.error(err); }
});

document.getElementById('open-help').addEventListener('click', () => {
    chrome.tabs.create({ url: 'welcome.html' });
});

document.getElementById('reset-count').addEventListener('click', async () => {
    if (!confirm('撮影枚数のカウントを 0 にリセットしますか？\n（Googleドライブのファイルは削除されません）')) {
        return;
    }
    await chrome.storage.local.set({ uploadCount: 0 });
    chrome.action.setBadgeText({ text: '0' });
    chrome.action.setBadgeBackgroundColor({ color: '#4285F4' });
    alert('カウントをリセットしました。次回は No.001 から始まります。');
});

// ログ読み込み処理
async function loadLogs() {
    const container = document.getElementById('log-container');
    const data = await chrome.storage.local.get(['appLogs']);
    const logs = data.appLogs || [];

    if (logs.length === 0) return;
    container.innerHTML = '';

    logs.forEach(log => {
        const item = document.createElement('div');
        item.className = 'log-item';
        
        // ★変更: ステータスに応じたクラス分け
        let statusClass;
        if (log.status === '成功') {
            statusClass = 'log-status-success';
        } else if (log.status === '失敗') {
            statusClass = 'log-status-fail';
        } else {
            // それ以外（待機中、撮影中、送信中など）は進行中カラー(オレンジ)
            statusClass = 'log-status-processing';
        }

        const errorDetail = log.error ? `<div class="log-error-detail">${log.error}</div>` : '';
        let fileDisplay;
        if (log.link) {
            fileDisplay = `<a href="${log.link}" target="_blank" class="log-link">📄 ${log.fileName} ↗</a>`;
        } else {
            fileDisplay = `<span class="log-filename-text">${log.fileName}</span>`;
        }
        item.innerHTML = `
            <div class="log-date">${log.time}</div>
            <div><span class="${statusClass}">[${log.status}]</span> No.${String(log.count).padStart(3, '0')}</div>
            <div class="file-info">${fileDisplay}</div>
            ${errorDetail}
        `;
        container.appendChild(item);
    });
}