// DOM読み込み完了時に実行
document.addEventListener('DOMContentLoaded', async () => {
    applyTranslations();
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
        <div class="auth-disconnected">${chrome.i18n.getMessage('authDisconnected')}</div>
        <button id="btn-login" class="btn-auth">${chrome.i18n.getMessage('btnLinkGoogle')}</button>
    `;
    document.getElementById('btn-login').addEventListener('click', () => {
        container.innerHTML = `<div class="auth-loading">${chrome.i18n.getMessage('authLoading')}</div>`;
        chrome.identity.getAuthToken({ interactive: true }, (token) => {
            if (chrome.runtime.lastError) {
                container.innerHTML = `<div class="auth-disconnected">${chrome.runtime.lastError.message}</div>`;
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
             <span>✅</span> ${chrome.i18n.getMessage('authConnected')}
        </div>
        <button id="btn-logout" class="btn-logout">${chrome.i18n.getMessage('btnLogout')}</button>
    `;

    document.getElementById('btn-logout').addEventListener('click', async () => {
        if (!confirm(chrome.i18n.getMessage('logoutConfirm'))) return;

        container.innerHTML = `<div class="auth-loading">${chrome.i18n.getMessage('logoutLoading')}</div>`;

        try {
            await disconnectGoogle();
            showLoginUI(container);
        } catch (err) {
            console.error('Logout failed:', err);
            showConnectedUI(container); // 失敗したら戻す
            alert('Logout failed: ' + err.message);
        }
    });
}

/**
 * Google連携を解除する（トークンの無効化とキャッシュクリア）
 */
function disconnectGoogle() {
    return new Promise((resolve, reject) => {
        chrome.identity.getAuthToken({ interactive: false }, (token) => {
            if (chrome.runtime.lastError || !token) {
                // すでにトークンがない場合は成功扱い
                resolve();
                return;
            }

            // 1. Googleサーバー側のトークンを無効化（Revoke）
            fetch(`https://accounts.google.com/o/oauth2/revoke?token=${token}`)
                .then(() => {
                    // 2. ブラウザ側のキャッシュを削除
                    chrome.identity.removeCachedAuthToken({ token: token }, () => {
                        resolve();
                    });
                })
                .catch(reject);
        });
    });
}

/**
 * data-i18n 属性を持つ要素を翻訳する
 */
function applyTranslations() {
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        const message = chrome.i18n.getMessage(key);
        if (message) {
            el.textContent = message;
        }
    });
}

document.getElementById('select-area').addEventListener('click', async () => {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab.url || tab.url.startsWith("chrome://")) {
            alert(chrome.i18n.getMessage('notAvailablePage'));
            return;
        }
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['selector.js'] });
        window.close();
    } catch (err) { console.error(err); }
});

document.getElementById('open-settings').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
});

document.getElementById('open-help').addEventListener('click', () => {
    chrome.tabs.create({ url: 'welcome.html' });
});

document.getElementById('reset-count').addEventListener('click', async () => {
    if (!confirm(chrome.i18n.getMessage('resetConfirm'))) {
        return;
    }
    await chrome.storage.local.set({ uploadCount: 0 });
    chrome.action.setBadgeText({ text: '0' });
    chrome.action.setBadgeBackgroundColor({ color: '#4285F4' });
    alert(chrome.i18n.getMessage('resetComplete'));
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
        item.style.display = 'flex';
        item.style.alignItems = 'center';
        item.style.justifyContent = 'space-between';

        const leftContent = document.createElement('div');
        leftContent.style.flex = '1';

        // ステータスの翻訳と色分け
        let statusText = log.status;
        let statusClass;

        const isSuccess = (log.status === '成功' || log.status === 'Success' || log.status === chrome.i18n.getMessage('statusSuccess'));
        const isUndo = (log.status === chrome.i18n.getMessage('statusUndo') || log.status === 'Undo' || log.status === '取り消し済');

        if (isSuccess) {
            statusText = chrome.i18n.getMessage('statusSuccess');
            statusClass = 'log-status-success';
        } else if (log.status === '失敗' || log.status === 'Fail') {
            statusText = chrome.i18n.getMessage('statusFail');
            statusClass = 'log-status-fail';
        } else if (isUndo) {
            statusText = chrome.i18n.getMessage('statusUndo');
            statusClass = 'log-status-undo';
        } else {
            // 処理中など
            statusText = chrome.i18n.getMessage('uploadProcessing');
            statusClass = 'log-status-processing';
        }

        const errorDetail = log.error ? `<div class="log-error-detail">${log.error}</div>` : '';
        let fileDisplay;
        if (log.link) {
            fileDisplay = `<a href="${log.link}" target="_blank" class="log-link">📄 ${log.fileName} ↗</a>`;
        } else {
            fileDisplay = `<span class="log-filename-text">${log.fileName}</span>`;
        }

        leftContent.innerHTML = `
            <div class="log-date">${log.time}</div>
            <div><span class="${statusClass}">[${statusText}]</span> No.${String(log.count).padStart(3, '0')}</div>
            <div class="file-info">${fileDisplay}</div>
            ${errorDetail}
        `;

        item.appendChild(leftContent);

        // ゴミ箱ボタン (fileId があり、未削除の場合のみ表示)
        if (log.fileId && isSuccess) {
            const trashBtn = document.createElement('button');
            trashBtn.className = 'btn-trash';
            trashBtn.innerHTML = '🗑️'; // ゴミ箱アイコン
            trashBtn.title = 'Delete from Drive';
            trashBtn.onclick = async () => {
                if (confirm(`No.${log.count} をGoogleドライブのゴミ箱に移動しますか？`)) {
                    chrome.runtime.sendMessage({
                        type: 'DELETE_FILE',
                        fileId: log.fileId,
                        count: log.count
                    }, (response) => {
                        if (response && !response.success) {
                            alert('削除に失敗しました: ' + response.error);
                        } else {
                            // 削除成功時はリスナーで自動リロードされる
                        }
                    });
                }
            };
            item.appendChild(trashBtn);
        }

        container.appendChild(item);
    });
}

// ストレージの変化を監視してログを自動更新
chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'local' && changes.appLogs) {
        loadLogs();
    }
});

// Backgroundからの完了通知を受け取る
chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'UNDO_COMPLETE') {
        loadLogs();
    }
});