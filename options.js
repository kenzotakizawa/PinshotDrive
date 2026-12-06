// 表示名は言語に依存しない記号・キー名にする
const PRESET_KEYS = {
    ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, label: '→', shortLabel: '→' },
    ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, label: '←', shortLabel: '←' },
    ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, label: '↓', shortLabel: '↓' },
    ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, label: '↑', shortLabel: '↑' },
    Space: { key: ' ', code: 'Space', keyCode: 32, label: 'Space', shortLabel: 'Space' },
    PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34, label: 'PageDown', shortLabel: 'PageDown' },
    PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33, label: 'PageUp', shortLabel: 'PageUp' },
    Enter: { key: 'Enter', code: 'Enter', keyCode: 13, label: 'Enter', shortLabel: 'Enter' }
};

let currentSlideKeyConfig = PRESET_KEYS.ArrowRight;

document.addEventListener('DOMContentLoaded', () => {
    applyTranslations();
    restoreOptions();

    document.getElementById('save').addEventListener('click', saveOptions);
    document.getElementById('filename-format').addEventListener('input', updatePreview);
    document.getElementById('open-shortcuts').addEventListener('click', () => {
        chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    });

    // Variable tag click handlers
    document.querySelectorAll('.variable-tag').forEach(tag => {
        tag.addEventListener('click', () => {
            const value = tag.getAttribute('data-value');
            if (value) insertVariable(value);
        });
    });

    // スライド連動モードのプリセットキー選択ボタン
    document.querySelectorAll('.key-preset-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const code = btn.getAttribute('data-code');
            if (PRESET_KEYS[code]) {
                currentSlideKeyConfig = PRESET_KEYS[code];
                updateSlideKeyUI();
                saveSlideKey();
            }
        });
    });

    // カスタムキー入力欄（クリックして任意のキーを押下）
    const customKeyInput = document.getElementById('slide-custom-key-input');
    if (customKeyInput) {
        customKeyInput.addEventListener('keydown', (e) => {
            e.preventDefault();
            e.stopPropagation();

            // 修飾キー単体やEscapeは無視
            if (['Shift', 'Control', 'Alt', 'Meta', 'Escape'].includes(e.key)) {
                return;
            }

            if (PRESET_KEYS[e.code]) {
                currentSlideKeyConfig = PRESET_KEYS[e.code];
            } else {
                const displayKey = e.key === ' ' ? 'Space' : e.key;
                currentSlideKeyConfig = {
                    key: e.key,
                    code: e.code,
                    keyCode: e.keyCode || e.which || 0,
                    label: `${displayKey} (${e.code})`,
                    shortLabel: displayKey
                };
            }
            updateSlideKeyUI();
            saveSlideKey();
            customKeyInput.blur();
        });
    }
});

function updateSlideKeyUI() {
    const displayEl = document.getElementById('current-slide-key-display');
    if (displayEl && currentSlideKeyConfig) {
        displayEl.textContent = currentSlideKeyConfig.shortLabel || currentSlideKeyConfig.label || currentSlideKeyConfig.key;
    }

    document.querySelectorAll('.key-preset-btn').forEach(btn => {
        const code = btn.getAttribute('data-code');
        if (currentSlideKeyConfig && currentSlideKeyConfig.code === code) {
            btn.classList.add('selected');
        } else {
            btn.classList.remove('selected');
        }
    });

    const customKeyInput = document.getElementById('slide-custom-key-input');
    if (customKeyInput && currentSlideKeyConfig) {
        customKeyInput.placeholder = chrome.i18n.getMessage('phCustomKey') || '';
        customKeyInput.value = '';
    }
}

function insertVariable(text) {
    const input = document.getElementById('filename-format');
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const value = input.value;

    input.value = value.substring(0, start) + text + value.substring(end);

    // Move cursor to end of inserted text
    input.selectionStart = input.selectionEnd = start + text.length;

    // Update preview and focus
    updatePreview();
    input.focus();
}

const DEFAULT_FORMAT = '{count}_{year}{month}{day}_{hour}{minute}{second}';

function showSavedStatus() {
    const status = document.getElementById('status');
    status.style.display = 'inline';
    setTimeout(() => {
        status.style.display = 'none';
    }, 1500);
}

// 「保存」ボタン: ファイル名の形式を保存する
function saveOptions() {
    const format = document.getElementById('filename-format').value || DEFAULT_FORMAT;
    chrome.storage.local.set({ fileNameFormat: format }, showSavedStatus);
}

// ページ送りキーは選んだ時点で保存する（入力途中のファイル名形式は保存しない）
function saveSlideKey() {
    chrome.storage.local.set({ slideTriggerKey: currentSlideKeyConfig }, showSavedStatus);
}

function restoreOptions() {
    chrome.storage.local.get(['fileNameFormat', 'slideTriggerKey'], (items) => {
        document.getElementById('filename-format').value = items.fileNameFormat || DEFAULT_FORMAT;
        if (items.slideTriggerKey && items.slideTriggerKey.key) {
            currentSlideKeyConfig = items.slideTriggerKey;
        } else {
            currentSlideKeyConfig = PRESET_KEYS.ArrowRight;
        }
        updatePreview();
        updateSlideKeyUI();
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
