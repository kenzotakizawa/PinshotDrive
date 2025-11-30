document.getElementById('open-options').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
});

document.getElementById('select-area').addEventListener('click', async () => {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab.url || tab.url.startsWith("chrome://")) {
            alert("このページでは実行できません。");
            return;
        }
        await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['selector.js'], 
        });
        window.close();
    } catch (err) {
        console.error("Error:", err);
    }
});

// ログ表示処理
document.addEventListener('DOMContentLoaded', async () => {
    const container = document.getElementById('log-container');
    const data = await chrome.storage.local.get(['appLogs']);
    const logs = data.appLogs || [];

    if (logs.length === 0) return;

    container.innerHTML = ''; // 初期メッセージを消去

    logs.forEach(log => {
        const item = document.createElement('div');
        item.className = 'log-item';
        
        const statusClass = log.status === '成功' ? 'log-status-success' : 'log-status-fail';
        
        // インラインスタイルをやめ、クラスを使用
        const errorDetail = log.error ? `<div class="log-error-detail">${log.error}</div>` : '';

        // リンクがある場合はリンク表示
        let fileDisplay;
        if (log.link) {
            fileDisplay = `<a href="${log.link}" target="_blank" class="log-link">📄 ${log.fileName} ↗</a>`;
        } else {
            fileDisplay = `<span class="log-filename-text">${log.fileName}</span>`;
        }

        item.innerHTML = `
            <div class="log-date">${log.time}</div>
            <div>
                <span class="${statusClass}">[${log.status}]</span> 
                No.${String(log.count).padStart(3, '0')}
            </div>
            <div class="file-info">${fileDisplay}</div>
            ${errorDetail}
        `;
        container.appendChild(item);
    });
});