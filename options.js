document.addEventListener('DOMContentLoaded', () => {
    applyTranslations();
    restoreOptions();

    document.getElementById('save').addEventListener('click', saveOptions);
    document.getElementById('filename-format').addEventListener('input', updatePreview);
    document.getElementById('open-shortcuts').addEventListener('click', () => {
        chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    });
});

const DEFAULT_FORMAT = '{count}_{year}{month}{day}_{hour}{minute}{second}';

function saveOptions() {
    const format = document.getElementById('filename-format').value || DEFAULT_FORMAT;
    chrome.storage.local.set({ fileNameFormat: format }, () => {
        const status = document.getElementById('status');
        status.style.display = 'inline';
        setTimeout(() => {
            status.style.display = 'none';
        }, 1500);
    });
}

function restoreOptions() {
    chrome.storage.local.get(['fileNameFormat'], (items) => {
        document.getElementById('filename-format').value = items.fileNameFormat || DEFAULT_FORMAT;
        updatePreview();
    });
}

function updatePreview() {
    let format = document.getElementById('filename-format').value || DEFAULT_FORMAT;
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');

    const replacements = {
        '{year}': now.getFullYear(),
        '{month}': pad(now.getMonth() + 1),
        '{day}': pad(now.getDate()),
        '{hour}': pad(now.getHours()),
        '{minute}': pad(now.getMinutes()),
        '{second}': pad(now.getSeconds()),
        '{url}': 'example.com',
        '{title}': 'PageTitle',
        '{count}': '001'
    };

    let preview = format;
    for (const [key, value] of Object.entries(replacements)) {
        preview = preview.split(key).join(value);
    }

    // 拡張子がなければつける（表示上だけ）
    if (!preview.toLowerCase().endsWith('.png')) {
        preview += '.png';
    }

    document.getElementById('preview-text').textContent = preview;
}

function applyTranslations() {
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        const message = chrome.i18n.getMessage(key);
        if (message) {
            el.textContent = message;
        }
    });
}
