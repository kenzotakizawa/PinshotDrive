// DOM読み込み完了時に実行
document.addEventListener('DOMContentLoaded', async () => {
    applyTranslations();
    checkAuthStatus();
    checkSlideModeStatus();
    loadLogs(); // 初回表示
    loadPdfState();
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
                container.innerHTML = '';
                const errEl = document.createElement('div');
                errEl.className = 'auth-disconnected';
                errEl.textContent = chrome.runtime.lastError.message;
                container.appendChild(errEl);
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
                        // 別のアカウントで連携し直したときに古いフォルダやファイルを使わないよう消しておく
                        chrome.storage.local.remove(['cachedFolderId', 'lastUpload'], () => resolve());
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

// スライド連動モードの状態確認とUI更新
let isSlideModeActive = false;

function updateSlideModeButtonUI(enabled) {
    isSlideModeActive = !!enabled;
    const btn = document.getElementById('toggle-slide-mode');
    if (!btn) return;
    if (isSlideModeActive) {
        btn.classList.add('active');
        btn.textContent = msg('btnSlideModeOn');
    } else {
        btn.classList.remove('active');
        btn.textContent = msg('btnSlideModeOff');
    }
}

async function checkSlideModeStatus() {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab || !tab.id || !tab.url || tab.url.startsWith('chrome://')) {
            updateSlideModeButtonUI(false);
            return;
        }
        chrome.tabs.sendMessage(tab.id, { type: 'PING_SLIDE_MODE' }, { frameId: 0 }, (res) => {
            if (chrome.runtime.lastError || !res) {
                updateSlideModeButtonUI(false);
            } else {
                updateSlideModeButtonUI(res.enabled);
            }
        });
    } catch (err) {
        updateSlideModeButtonUI(false);
    }
}

document.getElementById('toggle-slide-mode').addEventListener('click', async () => {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab || !tab.url || tab.url.startsWith("chrome://")) {
            alert(chrome.i18n.getMessage('notAvailablePage'));
            return;
        }

        if (!isSlideModeActive) {
            // ※スライド連動は撮り直しの予約を使わない（常に次の番号で撮る）
            // 範囲が設定されているか確認
            const data = await chrome.storage.local.get(['coords']);
            if (!data.coords) {
                alert(chrome.i18n.getMessage('alertRangeNotSet'));
                return;
            }

            // 全フレーム（埋め込みスライド用iframe含む）へスクリプトを注入してONにする
            await chrome.scripting.executeScript({
                target: { tabId: tab.id, allFrames: true },
                files: ['slide_mode.js']
            });
            chrome.tabs.sendMessage(tab.id, { type: 'SET_SLIDE_MODE', enabled: true });
            updateSlideModeButtonUI(true);
            window.close(); // そのまま矢印キーを押せるようにポップアップを閉じる
        } else {
            // OFFにする
            chrome.tabs.sendMessage(tab.id, { type: 'SET_SLIDE_MODE', enabled: false }, () => {
                updateSlideModeButtonUI(false);
            });
        }
    } catch (err) {
        console.error(err);
    }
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
    await chrome.storage.local.set({ uploadCount: 0, spotRecaptureTarget: null });
    chrome.runtime.sendMessage({ type: 'SET_SPOT_TARGET', target: null });
    chrome.action.setBadgeText({ text: '0' });
    chrome.action.setBadgeBackgroundColor({ color: '#4285F4' });
    alert(chrome.i18n.getMessage('resetComplete'));
});

document.getElementById('clear-logs').addEventListener('click', () => {
    if (!confirm(msg('clearLogsConfirm'))) return;
    chrome.runtime.sendMessage({ type: 'CLEAR_LOGS' }, () => {
        loadLogs();
    });
});

function renderSpotBanner(spotTarget) {
    const banner = document.getElementById('spot-target-banner');
    if (!banner) return;
    banner.textContent = '';
    if (!spotTarget || !spotTarget.count) {
        banner.style.display = 'none';
        return;
    }
    banner.style.display = 'flex';
    const text = document.createElement('span');
    text.textContent = msg('spotBanner', [pad3(spotTarget.count)]);
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn-spot-cancel';
    cancelBtn.textContent = msg('btnSpotCancel');
    cancelBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'SET_SPOT_TARGET', target: null }, () => {
            loadLogs();
        });
    });
    banner.appendChild(text);
    banner.appendChild(cancelBtn);
}

function msg(key, subs) {
    return chrome.i18n.getMessage(key, subs) || key;
}

function pad3(n) {
    return String(n).padStart(3, '0');
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
}

// リンクは Google ドライブの URL だけを許可する
function isSafeDriveLink(url) {
    try {
        const u = new URL(url);
        return u.protocol === 'https:' && (u.hostname === 'drive.google.com' || u.hostname === 'docs.google.com');
    } catch (_) {
        return false;
    }
}

// ログ読み込み処理
async function loadLogs() {
    const container = document.getElementById('log-container');
    const data = await chrome.storage.local.get(['appLogs', 'spotRecaptureTarget']);
    const logs = data.appLogs || [];
    renderSpotBanner(data.spotRecaptureTarget || null);

    container.textContent = '';
    if (logs.length === 0) {
        container.appendChild(el('div', 'log-empty', msg('logEmpty')));
        return;
    }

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
        const isFail = (log.status === '失敗' || log.status === 'Fail' || log.status === chrome.i18n.getMessage('statusFail'));
        const isUndo = (log.status === chrome.i18n.getMessage('statusUndo') || log.status === 'Undo' || log.status === '取り消し済');

        if (isSuccess) {
            statusText = chrome.i18n.getMessage('statusSuccess');
            statusClass = 'log-status-success';
        } else if (isFail) {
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

        const paddedNo = pad3(log.count);

        // ページのタイトルやエラー文がそのまま入るため、innerHTML は使わず textContent で組み立てる
        leftContent.appendChild(el('div', 'log-date', log.time));

        const statusLine = el('div');
        statusLine.appendChild(el('span', statusClass, `[${statusText}]`));
        statusLine.appendChild(document.createTextNode(` No.${paddedNo}`));
        leftContent.appendChild(statusLine);

        const fileInfo = el('div', 'file-info');
        if (log.link && isSafeDriveLink(log.link)) {
            const a = el('a', 'log-link', `📄 ${log.fileName} ↗`);
            a.href = log.link;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            fileInfo.appendChild(a);
        } else {
            fileInfo.appendChild(el('span', 'log-filename-text', log.fileName));
        }
        leftContent.appendChild(fileInfo);

        if (log.error) {
            leftContent.appendChild(el('div', 'log-error-detail', log.error));
        }

        item.appendChild(leftContent);

        const actionsWrap = document.createElement('div');
        actionsWrap.className = 'log-actions';
        const actionsRow = document.createElement('div');
        actionsRow.className = 'log-actions-row';

        // 失敗・取り消し済・成功いずれでも、その番号＆元のファイル名（ソート順維持）でスポット再撮影可能にする
        if (isFail || isUndo || isSuccess) {
            // 1. 今開いている画面を即座にこの番号でスポット再撮影するボタン
            const retakeNowBtn = document.createElement('button');
            retakeNowBtn.className = 'btn-retake';
            retakeNowBtn.textContent = (isFail || isUndo) ? msg('btnRetake') : '🔄';
            retakeNowBtn.title = msg('titleRetake', [paddedNo, log.fileName]);
            retakeNowBtn.onclick = async () => {
                if (isSuccess && !confirm(msg('confirmRetake', [paddedNo]))) {
                    return;
                }
                chrome.runtime.sendMessage({
                    type: 'SPOT_RECAPTURE_NOW',
                    count: log.count,
                    fileName: log.fileName,
                    oldFileId: isSuccess ? log.fileId : null
                }, (response) => {
                    if (response && !response.success && response.error) {
                        alert(response.error);
                    }
                });
            };
            actionsRow.appendChild(retakeNowBtn);

            // 2. 失敗または取り消し済みの項目には、ページを戻ってからショートカットで撮れる「予約」ボタンも表示
            if (isFail || isUndo) {
                const reserveBtn = document.createElement('button');
                reserveBtn.className = 'btn-reserve';
                reserveBtn.textContent = msg('btnReserve');
                reserveBtn.title = msg('titleReserve', [paddedNo]);
                reserveBtn.onclick = () => {
                    chrome.runtime.sendMessage({
                        type: 'SET_SPOT_TARGET',
                        target: {
                            count: log.count,
                            fileName: log.fileName,
                            oldFileId: null
                        }
                    }, () => {
                        window.close(); // 目的のページに戻ってすぐ撮影できるようポップアップを閉じる
                    });
                };
                actionsRow.appendChild(reserveBtn);
            }
        }

        // ゴミ箱ボタン (fileId があり、未削除の場合のみ表示)
        if (log.fileId && isSuccess) {
            const trashBtn = document.createElement('button');
            trashBtn.className = 'btn-trash';
            trashBtn.textContent = '🗑️';
            trashBtn.title = msg('titleTrash');
            trashBtn.onclick = async () => {
                if (confirm(msg('confirmTrash', [paddedNo]))) {
                    chrome.runtime.sendMessage({
                        type: 'DELETE_FILE',
                        fileId: log.fileId,
                        count: log.count
                    }, (response) => {
                        if (response && !response.success) {
                            alert(msg('alertTrashFailed') + response.error);
                        }
                    });
                }
            };
            actionsRow.appendChild(trashBtn);
        }

        if (actionsRow.children.length > 0) {
            actionsWrap.appendChild(actionsRow);
            item.appendChild(actionsWrap);
        }

        container.appendChild(item);
    });
}

// ストレージの変化を監視してログ・PDFの状態を自動更新
chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace !== 'local') return;
    if (changes.appLogs || changes.spotRecaptureTarget) loadLogs();
    if (changes.pdfBuild) renderPdfState(changes.pdfBuild.newValue);
});

// ---------- PDFにまとめる ----------

document.getElementById('build-pdf').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'BUILD_PDF' }, (res) => {
        if (chrome.runtime.lastError || !res) return;
        if (!res.started && res.reason === 'busy') {
            alert(msg('pdfBusy'));
        }
    });
});

async function loadPdfState() {
    const { pdfBuild } = await chrome.storage.local.get(['pdfBuild']);
    renderPdfState(pdfBuild);
}

function renderPdfState(state) {
    const btn = document.getElementById('build-pdf');
    const box = document.getElementById('pdf-status');
    box.textContent = '';
    box.className = 'pdf-status';

    const running = state && (state.state === 'running' || state.state === 'uploading');
    btn.disabled = !!running;

    if (!state) {
        box.style.display = 'none';
        return;
    }
    box.style.display = 'block';

    if (state.state === 'running') {
        box.textContent = msg('pdfRunning', [String(state.done + 1), String(state.total)]);
    } else if (state.state === 'uploading') {
        box.textContent = msg('pdfUploading');
    } else if (state.state === 'error') {
        box.classList.add('pdf-status-error');
        box.textContent = msg('pdfFailed') + (state.error || '');
    } else if (state.state === 'done') {
        box.classList.add('pdf-status-done');
        const head = el('div', null, msg('pdfDone', [String(state.pages)]));
        box.appendChild(head);
        if (state.link && isSafeDriveLink(state.link)) {
            const a = el('a', 'log-link', `📄 ${state.fileName} ↗`);
            a.href = state.link;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            box.appendChild(a);
        } else {
            box.appendChild(el('span', 'log-filename-text', state.fileName));
        }
        if (state.skipped && state.skipped.length) {
            box.appendChild(el('div', 'log-error-detail', msg('pdfSkipped', [state.skipped.join(', ')])));
        }
    }
}

// Backgroundからの完了通知を受け取る
chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'UNDO_COMPLETE') {
        loadLogs();
    }
});