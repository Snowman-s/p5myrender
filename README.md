# p5 ペイント

ペイントツールに、生の p5.js コードを実行してレイヤーにする機能を組み込んだアプリです。仕様は [SPEC.md](SPEC.md)、今の実装範囲は [STATUS.md](STATUS.md) にあります。

**試作段階です。** 絵は Ctrl+S で `.p5paint`(中身は zip)に保存でき、変更の 2 秒後に IndexedDB へ自動保存します。PNG と PSD の書き出し、PSD の読み込み、クリップボードへのコピーと貼り付け、画像のドラッグ&ドロップに対応しています。キー操作の一覧は「ヘルプ」、変更は「編集 > 設定…」です。

p5 のコードで `const pitch = 8; // @param 3 32 1 網点の間隔` のように値に注記を付けると、p5 パネルにスライダーが出て、動かすたびに描き直します(色は `'#rrggbb'`、オン/オフは `true`/`false`)。コードで `BELOW`(下のレイヤーの絵)を使う p5 レイヤーは、「下が変わったら再実行」をオンにすると、下の絵を描き変えるたびに自動で描き直します。ツールの「p5 ブラシ」(U)では、p5 パネルに書いた `brushMove(p)` などがペンの動きに合わせて描きます(サンプルに、毛筆・万華鏡・虹色など)。

## 起動

```
npm install
npm run tauri dev    # デスクトップ版
npm run dev          # ブラウザ版(http://localhost:5173)
```

ブラウザ版は、開発サーバーを使っている間は 5173 番ポートが必要です。すでに使われている場合は起動に失敗します。

「表示 > Claude チャットを開く/閉じる」(または p5 パネルの「Claude」)で、Claude に p5 のコードを相談できます。デスクトップ版だけの機能で、裏で `claude -p` を呼びます。[Claude Code](https://claude.com/claude-code) を入れてログインしておいてください。Claude はファイルやコマンドを使えない設定で動き、アプリの状態(レイヤーの構成、キャンバスの画像、コード、コンソール)を、アプリが立てる MCP サーバーから読みます。「操作を許可」がオンのときは、レイヤーの整理や p5 レイヤーの作成・実行も行い、1 回の返答での変更は取り消し 1 回でまとめて戻せます。返答のコードは「エディタに入れる」「入れて実行」で p5 のエディタに反映します。

## テスト

```
npx vitest run --pool=vmThreads   # 単体テスト(`npm test` は、Node 25 の環境では既定のプールで失敗します。STATUS.md を参照)
npm run test:e2e     # 画面を操作するテスト(手元の Microsoft Edge を使う)
```

Windows でテストを実行するときは、カレントディレクトリのドライブ名を大文字(`C:\...`)にしてください。小文字だと単体テストが読み込みに失敗します。

Tauri のウィンドウ内の確認は、次の手順で行います(PowerShell)。

```
npx tauri build --debug --no-bundle
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9333"
.\src-tauri\target\debug\p5paint.exe
# 別の端末で
node tests/tauri-smoke.mjs      # Claude チャットの確認で claude -p を 6 回呼びます。飛ばすときは $env:SKIP_CLAUDE = "1"
```

## 止まらないコードについて

`while(true)` のようなコードは、既定では 15 秒(「編集 > 設定…」で変更できます)で時間切れになります。デスクトップ版では、sandbox の iframe を別プロセスにする設定(`src-tauri/tauri.conf.json` の `additionalBrowserArgs`)で本体が固まらないようにしています。この挙動は WebView2 の実装に依存するので、環境や版によっては固まる可能性があります。

## ライセンス

- [p5.js](https://github.com/processing/p5.js) 2.4.0 は LGPL-2.1 です。改変していない `p5.min.js` とライセンス文を `public/vendor/p5/2.4.0/` に同梱しています。ソースは上記のリポジトリ、または npm の `p5@2.4.0` から入手できます。
- CodeMirror、ag-psd、fflate は MIT です(ag-psd は PSD の読み書き、fflate は `.p5paint` の zip に使っています)。

## p5.js への手当て

p5.js は起動のたびに表示言語の翻訳ファイルを取得し、失敗すると cdn.jsdelivr.net に接続します。ランナーではこの取得だけに空の応答を返して、外部通信をなくしています。p5 のエラー説明は英語で出ます。p5 の版を上げるときは、E2E の「通信先の確認」で確かめてください。
