# 使い方ガイドのスクリーンショット

`welcome.html`（使い方ガイド）に載せている画像（`images/guide/*.png`）を撮り直すためのスクリプトです。
ポップアップや設定画面の見た目を変えたら、これを実行して画像を更新してください。

## 必要なもの

- Google Chrome
  - 標準の場所（macOS の `/Applications/Google Chrome.app`）以外にある場合は、環境変数 `CHROME` で実行ファイルを指定します。
- Python 3 と Pillow

```bash
pip3 install Pillow
```

## 使い方

リポジトリのどこからでも実行できます。

```bash
python3 docs/screenshots/capture.py
```

一部の画像だけ撮り直す場合は、画像名を並べます。

```bash
python3 docs/screenshots/capture.py popup pdf
```

撮影に使ったページを確認したい場合は `--keep` を付けます。一時フォルダが残り、その場所が表示されます。

```bash
python3 docs/screenshots/capture.py --keep
```

## 撮影している画像

| 画像名 | 内容 | ガイドの章 |
|---|---|---|
| `popup` | ポップアップ全体 | はじめに |
| `select_area` | 範囲を選択している画面 | はじめに |
| `slide_mode` | スライド連動中の画面（右上にバッジ） | スライド連動モード |
| `badge_captured` / `badge_missed` / `badge_paused` | バッジの3つの状態 | スライド連動モード |
| `retake` | 撮り直し予約の案内と、履歴の操作ボタン | 撮り直し |
| `pdf` | 「PDFにまとめる」ボタンと完了表示 | PDFにまとめる |
| `options` | 設定画面（「保存」ボタンまで） | 設定 |

## 仕組み

1. 拡張機能の `popup.html` などを一時フォルダにコピーします。
2. chrome API の代わり（`mock.js`）を一緒に読み込ませます。
   - 例の履歴データと、`_locales/ja` の文言を返します。
   - これで、拡張機能として読み込まなくても普通のページとして画面が動きます。
3. ヘッドレスの Chrome で、2倍の解像度で撮影します。
4. 余白やバッジ部分を切り抜いて、`images/guide/` に上書き保存します。

画面のコードはそのまま使うので、写っているのは実際の画面です。日時・ファイル名・スライドの中身だけが例のデータです。

例のデータや撮影する画面は、`capture.py` の `LOGS`、`PDF_DONE`、`SHOTS` で変えられます。

## 注意

- **文言の言語:** 撮影は日本語の文言（`_locales/ja`）で行います。
- **画面の読み込み方の変更:** `popup.html` / `options.html` が `<script src="popup.js">` / `<script src="options.js">` で読み込む形でなくなると、エラーで止まります。
- **配布用の zip:** `docs/` は拡張機能の動作には不要です。Chrome ウェブストア用に zip を作るときは含めなくてかまいません。`images/guide/` はガイドが使うので含めてください。
