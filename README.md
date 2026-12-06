# PinshotDrive 📸

PinshotDriveは、Webブラウザ上の**固定された領域**をショートカットキーひとつで連続撮影し、**Googleドライブへ自動保存**するChrome拡張機能です。

システム監視の定点観測、テストのエビデンス取得、動画のキャプチャなど、「同じ場所を何度も記録したい」シーンで圧倒的な効率化を実現します。

## ✨ 主な機能

* **固定領域の連続撮影**: 一度範囲を指定すれば、あとはショートカットキー (`Ctrl+Shift+S`) を押すだけ。
* **Googleドライブ直行**: ローカルを経由せず、Googleドライブ内の `PinshotDrive` フォルダに自動アップロード。
* **高速なレスポンス (Optimistic UI)**: 撮影ボタンを押した瞬間にバッジを更新。裏側でアップロードを行うため、処理待ち時間はゼロです。
* **非同期キューイング処理**: 連打しても処理落ちしないよう、バックグラウンドでリクエストをキューイング（順番待ち）して安全に処理します。
* **履歴ログ機能**: ポップアップから直近300件の撮影履歴を確認可能。成功したログからはGoogleドライブのプレビューへ直接アクセスできます。
* **スライド連動モード**: ページ送りキー（→ など）を押すだけで、ページを進めて新しいページを自動撮影。撮り逃しや画面が変わらないときはバッジで知らせます。
* **撮り直し**: 履歴から、番号とファイル名を保ったまま撮り直し・予約・削除ができます。直前の1枚は `Alt+Z` で取り消せます。
* **PDFにまとめる**: 履歴の「成功」した画像を番号順に、画質を落とさず1つのPDFにしてドライブへ保存します。
* **ファイル名のカスタマイズ**: `{count}` `{title}` `{url}` や日時の変数でファイル名を決められます。
* **Manifest V3準拠**: Googleの最新仕様であるManifest V3、Service Worker、Offscreen APIを採用したモダンな設計。

## 🛠 技術スタック

* **Platform**: Chrome Extension (Manifest V3)
* **Languages**: JavaScript (ES2022), HTML5, CSS3
* **APIs**:
    * Google Drive API v3
    * Chrome Identity API (OAuth2)
    * Chrome Scripting API
    * Chrome Offscreen API (Canvasによる画像トリミング)
    * Chrome Storage API (unlimitedStorage)

## 📦 インストール方法 (開発者向け)

このリポジトリをクローンして、Chromeに読み込ませる手順です。

1.  **リポジトリのクローン**
    ```bash
    git clone [https://github.com/ユーザー名/PinshotDrive.git](https://github.com/ユーザー名/PinshotDrive.git)
    ```

2.  **Chromeへの読み込み**
    1.  Chromeブラウザで `chrome://extensions/` を開く。
    2.  右上の「デベロッパーモード」をONにする。
    3.  「パッケージ化されていない拡張機能を読み込む」をクリック。
    4.  クローンしたフォルダを選択。

3.  **Google Cloud設定 (自身のIDを使う場合)**
    * `manifest.json` 内の `client_id` は開発者個人のGoogle Cloudプロジェクトに紐付いています。
    * フォークして自身で使用する場合は、Google Cloud Consoleでプロジェクトを作成し、OAuth2クライアントIDを取得して `manifest.json` を書き換える必要があります。
    * 必要なスコープ: `https://www.googleapis.com/auth/drive.file`

## 📖 使い方

詳しい使い方は、拡張機能のポップアップの「使い方 (?)」から開くガイド（`welcome.html`）にまとめています。

### 基本
1.  **連携**: 拡張機能アイコンをクリックし、ポップアップ内の「Googleと連携する」ボタンを押して認証します。
2.  **範囲指定**: 「📷 範囲を選択する」ボタンを押し、Webページ上で撮影したいエリアをドラッグして保存します。
3.  **撮影**: ショートカットキー (`Ctrl+Shift+S` / Mac: `Command+Shift+S`) を押します。
4.  **確認**: アイコンのバッジ数が増えます。ポップアップを開くと履歴ログが表示され、リンクから画像を閲覧できます。

### スライド連動モード
1.  範囲を選び、スライドの1枚目を表示しておきます。
2.  ポップアップの「🎥 スライド連動」を押すと、今のページが撮影されます。
3.  ページ送りキー（初期設定は `→`）を押すたびに、ページが進み、表示が落ち着いてから撮影されます。`Shift` + キーで撮らずに進みます。
4.  画面右上のバッジで一時停止・停止できます。

ページ送りのキーは拡張機能が作り直さず、そのままページに届けます。そのため、多くのスライドサービスでそのまま使えます（Chrome の PDF ビューアは対象外）。

### 撮り直し・PDF
* 履歴の 🔄 / 📷 再撮影 / 🎯 予約 / 🗑️ で、番号を保ったまま撮り直しや削除ができます。
* 「📄 履歴の画像を1つのPDFにまとめる」で、成功した画像を番号順に1つのPDFにしてドライブへ保存します。

## 📂 ディレクトリ構成

```text
PinshotDrive/
├── manifest.json      # 設定ファイル (V3)
├── background.js      # バックグラウンド処理 (Service Worker)
├── popup.html         # ポップアップ画面 (UI)
├── popup.js           # ポップアップのロジック
├── popup.css          # ポップアップのスタイル
├── selector.js        # 範囲選択用スクリプト (Content Script)
├── slide_mode.js      # スライド連動モード (Content Script)
├── pdf_builder.js     # 画像を1つのPDFにまとめる処理 (ライブラリなし)
├── options.html/js/css # 設定画面 (ファイル名形式・ページ送りキー)
├── welcome.html/css   # 使い方ガイド
├── images/guide/      # 使い方ガイドのスクリーンショット
├── docs/screenshots/  # スクリーンショットを撮り直すスクリプト (配布には不要)
├── _locales/          # 日本語・英語の文言
├── offscreen.html     # 画像処理用HTML
├── offscreen.js       # 画像トリミング処理 (Canvas)
└── icons/             # アイコン画像
```
