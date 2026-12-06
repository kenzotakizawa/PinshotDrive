#!/usr/bin/env python3
"""使い方ガイド (welcome.html) のスクリーンショットを撮り直すスクリプト。

拡張機能の実際の画面（popup / options / slide_mode / selector）を、例のデータを入れた
chrome API の代わり (mock) と一緒に普通のページとして表示し、ヘッドレスの Chrome で撮影する。
撮影した画像は images/guide/ に上書き保存する。

必要なもの:
  - Google Chrome（場所が違う場合は環境変数 CHROME で指定）
  - Python 3 と Pillow（pip install Pillow）

使い方:
  python3 docs/screenshots/capture.py            # すべて撮り直す
  python3 docs/screenshots/capture.py popup pdf  # 指定した画像だけ撮り直す
  python3 docs/screenshots/capture.py --keep     # 撮影用ページの一時フォルダを残す（見た目の確認用）
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "images" / "guide"
SCALE = 2  # 高解像度の画面でもくっきり見えるよう2倍で撮る

# アニメーション途中の状態が写らないよう、撮影するページではすべて止める
NO_MOTION_CSS = "*,*::before,*::after{transition:none!important;animation:none!important}"

CHROME_CANDIDATES = [
    os.environ.get("CHROME", ""),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
]

# 撮影に使う拡張機能のファイル（そのまま一時フォルダへコピーする）
SOURCE_FILES = [
    "popup.html", "popup.css", "popup.js",
    "options.html", "options.css", "options.js",
    "slide_mode.js", "selector.js",
]

# ---------------------------------------------------------------------------
# 例のデータ
# ---------------------------------------------------------------------------

T = "2026/12/6 15:3"
LOGS = [
    {"time": T + "2:10", "count": 6, "fileName": "006_20261206_153210.png", "status": "送信中", "error": "", "link": None, "fileId": None},
    {"time": T + "1:58", "count": 5, "fileName": "005_20261206_153158.png", "status": "成功", "error": "", "link": "https://drive.google.com/file/d/x/view", "fileId": "f5"},
    {"time": T + "1:40", "count": 4, "fileName": "004_20261206_153140.png", "status": "失敗", "error": "503 Service Unavailable", "link": None, "fileId": None},
    {"time": T + "1:22", "count": 3, "fileName": "003_20261206_153122.png", "status": "成功", "error": "", "link": "https://drive.google.com/file/d/x/view", "fileId": "f3"},
    {"time": T + "1:05", "count": 2, "fileName": "002_20261206_153105.png", "status": "取り消し済", "error": "(Undo)", "link": None, "fileId": None},
    {"time": T + "0:47", "count": 1, "fileName": "001_20261206_153047.png", "status": "成功", "error": "", "link": "https://drive.google.com/file/d/x/view", "fileId": "f1"},
]
PDF_DONE = {
    "state": "done",
    "fileName": "PinshotDrive_20261206_153500_No001-005.pdf",
    "link": "https://drive.google.com/file/d/p/view",
    "pages": 3,
    "skipped": [],
    "time": "",
}

# ---------------------------------------------------------------------------
# chrome API の代わり（拡張機能の外でも画面が動くようにする）
# ---------------------------------------------------------------------------

MOCK_JS = """
window.__listeners = [];
const MSGS = %(msgs)s;
const SC = window.SCENARIO || {};
window.chrome = {
  i18n: { getMessage: (k, s) => { let m = MSGS[k] || ''; [].concat(s || []).forEach((v, i) => m = m.split('$' + (i + 1)).join(v)); return m; } },
  storage: {
    local: {
      get: (keys, cb) => { const r = {}; [].concat(keys).forEach(k => { if (SC.storage && k in SC.storage) r[k] = SC.storage[k]; }); if (cb) { cb(r); return; } return Promise.resolve(r); },
      set: (o, cb) => { cb && cb(); return Promise.resolve(); },
      remove: (k, cb) => { cb && cb(); }
    },
    onChanged: { addListener() {} }
  },
  identity: { getAuthToken: (o, cb) => cb('token') },
  tabs: {
    query: async () => [{ id: 1, url: 'https://example.com/slides', title: 'Slides' }],
    sendMessage: (id, msg, opts, cb) => { cb && cb({ enabled: !!SC.slideOn }); },
    create() {}
  },
  runtime: {
    lastError: undefined,
    onMessage: { addListener: f => window.__listeners.push(f) },
    sendMessage: (msg, cb) => {
      if (msg.type === 'GET_CAPTURE_SHORTCUT') { cb && cb({ shortcut: 'Ctrl+Shift+S' }); return; }
      // スライド連動の撮影要求には答えない（バッジを初期表示のままにする）
      if (msg.type !== 'SLIDE_MODE_CAPTURE') { cb && cb({}); }
      return Promise.resolve();
    },
    openOptionsPage() {}
  }
};
window.__send = (m) => window.__listeners.forEach(f => f(m, {}, () => {}));
"""

# ---------------------------------------------------------------------------
# 例のスライド（スライド連動・範囲選択の画面用）
# ---------------------------------------------------------------------------

SLIDE_HTML = """<!DOCTYPE html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%%;background:#3c4043;font-family:-apple-system,"Hiragino Sans",sans-serif}
.stage{position:absolute;left:50%%;top:50%%;width:960px;height:540px;margin:-270px 0 0 -480px;background:#fff;box-shadow:0 2px 16px rgba(0,0,0,.4)}
.bar{height:14px;background:#1a73e8}
h1{margin:60px 70px 10px;font-size:44px;color:#202124}
.sub{margin:0 70px 30px;color:#5f6368;font-size:20px}
ul{margin:0 70px;font-size:24px;color:#3c4043;line-height:1.9}
.pg{position:absolute;right:30px;bottom:20px;color:#9aa0a6;font-size:16px}
</style></head><body>
<div class="stage"><div class="bar"></div><h1>第3回 定例会議</h1><div class="sub">2026年12月 · 進捗報告</div>
<ul><li>今月の進捗：主要機能の実装が完了</li><li>課題：テスト環境の準備</li><li>来月の予定：ベータ版の公開</li></ul><div class="pg">5 / 12</div></div>
<style>%(no_motion)s</style>
<script>window.SCENARIO={};</script><script src="mock.js"></script>
%(after)s
</body></html>"""

# バッジの1行目を指定の文言・色に差し替える（実際のフィードバック表示と同じ見た目）
BADGE_FEEDBACK = """<script src="slide_mode.js"></script><script>
setTimeout(() => { const t = document.querySelector('#pd-slide-mode-badge div div'); t.textContent = %(text)s; t.style.color = '%(color)s'; }, 300);
</script>"""

# 範囲選択の枠をスライドに合わせて描く（ヘッドレス Chrome は撮影直前に画面サイズが変わるので、そのたびに描き直す）
SELECT_DRAG = """<script src="selector.js"></script><script>
const draw = () => {
  const r = document.querySelector('.stage').getBoundingClientRect();
  const ov = document.getElementById('pd-overlay');
  ov.dispatchEvent(new MouseEvent('mousedown', { clientX: r.left, clientY: r.top, bubbles: true }));
  ov.dispatchEvent(new MouseEvent('mousemove', { clientX: r.right, clientY: r.bottom, bubbles: true }));
};
setTimeout(draw, 200);
addEventListener('resize', draw);
</script>"""

# ---------------------------------------------------------------------------
# 撮影する画面の一覧
#   page:   一時フォルダに作るページ
#   size:   ブラウザの大きさ（CSS ピクセル）
#   crop:   撮影後の切り抜き方（trim = 背景色の余白を除く / badge = 右上のバッジだけ / None = そのまま）
#   pad:    trim で残す余白（CSS ピクセル、既定 4）
#   maxw:   保存時の最大幅（ピクセル）
# ---------------------------------------------------------------------------


def popup_page(scenario, hide_css=""):
    return {"base": "popup.html", "scenario": scenario, "style": hide_css}


SHOTS = {
    # ポップアップ全体（はじめに）
    "popup": {
        "page": popup_page({"storage": {"appLogs": LOGS, "pdfBuild": PDF_DONE}},
                           ".reset-section{display:none}"),
        "size": (240, 900), "crop": "trim",
    },
    # 撮り直し：予約中の案内と履歴のボタン（上部のボタン類は隠す）
    "retake": {
        "page": popup_page({"slideOn": True, "storage": {"appLogs": LOGS[1:], "spotRecaptureTarget": {"count": 4}}},
                           "h3,#auth-section,#select-area,#toggle-slide-mode,.help-container,.log-separator,.pdf-section,.reset-section{display:none!important}"),
        "size": (240, 700), "crop": "trim",
    },
    # PDF：ボタンと完了表示だけ
    "pdf": {
        "page": popup_page({"storage": {"appLogs": LOGS, "pdfBuild": PDF_DONE}},
                           "body>*:not(.pdf-section){display:none!important}"),
        "size": (240, 400), "crop": "trim",
    },
    # 設定画面（「保存」ボタンより下の変数ガイド・ショートカットの説明は除く）
    "options": {
        "page": {"base": "options.html",
                 "scenario": {"storage": {"fileNameFormat": "{count}_{year}{month}{day}_{hour}{minute}{second}"}},
                 "style": "#status ~ *{display:none!important}"},
        "size": (860, 1400), "crop": "trim", "pad": 16, "maxw": 1200,
    },
    # スライド連動中の画面
    "slide_mode": {"slide": '<script src="slide_mode.js"></script>', "size": (1280, 720), "crop": None, "maxw": 1600},
    # バッジの状態（右上のバッジだけ切り抜く）
    "badge_captured": {"slide": ("feedback", "slideFeedbackCaptured", ["005"], "#81c995"), "size": (1280, 720), "crop": "badge"},
    "badge_missed": {"slide": ("feedback", "slideFeedbackMissed", ["007", "1"], "#fdd663"), "size": (1280, 720), "crop": "badge"},
    "badge_paused": {"slide": '<script src="slide_mode.js"></script><script>setTimeout(()=>__send({type:"SLIDE_PAUSE_STATE",paused:true}),300);</script>',
                     "size": (1280, 720), "crop": "badge"},
    # 範囲を選択している画面
    "select_area": {"slide": SELECT_DRAG, "size": (1280, 720), "crop": None, "maxw": 1600},
}


# ---------------------------------------------------------------------------


def find_chrome():
    for c in CHROME_CANDIDATES:
        if not c:
            continue
        if os.path.isfile(c) or shutil.which(c):
            return c
    sys.exit("Chrome が見つかりません。環境変数 CHROME に実行ファイルの場所を指定してください。")


def load_messages():
    data = json.loads((ROOT / "_locales" / "ja" / "messages.json").read_text(encoding="utf-8"))
    return {k: v["message"] for k, v in data.items()}


def fill(msg, subs):
    for i, s in enumerate(subs):
        msg = msg.replace(f"${i + 1}", s)
    return msg


def build_page(work, name, shot, msgs):
    """撮影用のページを作り、そのファイルのパスを返す。"""
    path = work / f"shot_{name}.html"

    if "slide" in shot:
        after = shot["slide"]
        if isinstance(after, tuple):  # ("feedback", キー, 置き換え, 色)
            _, key, subs, color = after
            after = BADGE_FEEDBACK % {"text": json.dumps(fill(msgs[key], subs), ensure_ascii=False), "color": color}
        path.write_text(SLIDE_HTML % {"after": after, "no_motion": NO_MOTION_CSS}, encoding="utf-8")
        return path

    page = shot["page"]
    html = (work / page["base"]).read_text(encoding="utf-8")
    script_name = page["base"].replace(".html", ".js")
    tag = f'<script src="{script_name}"></script>'
    if tag not in html:
        sys.exit(f"{page['base']} に {tag} が見つかりません。スクリプトの読み込み方が変わった可能性があります。")
    inject = (f'<style>{NO_MOTION_CSS}{page.get("style", "")}</style>'
              f'<script>window.SCENARIO={json.dumps(page["scenario"], ensure_ascii=False)};</script>'
              f'<script src="mock.js"></script>')
    path.write_text(html.replace(tag, inject + tag, 1), encoding="utf-8")
    return path


def take(chrome, work, page_path, size, out_png):
    profile = work / "profile"
    cmd = [
        chrome, "--headless=new", "--disable-gpu", "--hide-scrollbars",
        f"--force-device-scale-factor={SCALE}",
        f"--user-data-dir={profile}",
        "--virtual-time-budget=1500",
        f"--window-size={size[0]},{size[1]}",
        f"--screenshot={out_png}",
        page_path.as_uri(),
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60)


def trim(im, pad=0):
    """左上の色を背景とみなし、その余白を取り除く。"""
    im = im.convert("RGB")
    bg = Image.new("RGB", im.size, im.getpixel((0, 0)))
    diff = ImageChops.difference(im, bg).convert("L").point(lambda v: 255 if v > 8 else 0)
    box = diff.getbbox()
    if not box:
        return im
    l, t, r, b = box
    return im.crop((max(0, l - pad), max(0, t - pad), min(im.width, r + pad), min(im.height, b + pad)))


def crop_badge(im):
    """右上の暗いバッジだけを切り抜く。"""
    im = im.convert("RGB")
    top = im.crop((0, 0, im.width, 80 * SCALE)).convert("L").point(lambda v: 255 if v < 45 else 0)
    box = top.getbbox()
    if not box:
        sys.exit("バッジが見つかりませんでした。")
    l, t, r, b = box
    pad = 6 * SCALE
    return im.crop((max(0, l - pad), max(0, t - pad), min(im.width, r + pad), b + pad))


def finish(raw_png, shot, out_png):
    im = Image.open(raw_png)
    if shot["crop"] == "trim":
        im = trim(im, pad=shot.get("pad", 4) * SCALE)
    elif shot["crop"] == "badge":
        im = crop_badge(im)
    im = im.convert("RGB")
    maxw = shot.get("maxw")
    if maxw and im.width > maxw:
        im = im.resize((maxw, round(im.height * maxw / im.width)), Image.LANCZOS)
    im.save(out_png, optimize=True)
    return im.size


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    keep = "--keep" in sys.argv
    names = args or list(SHOTS)
    unknown = [n for n in names if n not in SHOTS]
    if unknown:
        sys.exit(f"知らない画像名です: {', '.join(unknown)}\n使える名前: {', '.join(SHOTS)}")

    chrome = find_chrome()
    msgs = load_messages()
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    work = Path(tempfile.mkdtemp(prefix="pinshot-shots-"))
    try:
        for f in SOURCE_FILES:
            shutil.copy(ROOT / f, work / f)
        (work / "mock.js").write_text(MOCK_JS % {"msgs": json.dumps(msgs, ensure_ascii=False)}, encoding="utf-8")

        for name in names:
            shot = SHOTS[name]
            page = build_page(work, name, shot, msgs)
            raw = work / f"raw_{name}.png"
            take(chrome, work, page, shot["size"], raw)
            size = finish(raw, shot, OUT_DIR / f"{name}.png")
            print(f"  {name}.png  {size[0]}x{size[1]}")
    finally:
        if keep:
            print(f"撮影用ページ: {work}")
        else:
            shutil.rmtree(work, ignore_errors=True)

    print(f"保存先: {OUT_DIR.relative_to(ROOT)}/")


if __name__ == "__main__":
    main()
