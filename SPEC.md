# p5 ペイント — 仕様書 (SPEC.md)

クリスタ (CLIP STUDIO PAINT) に近い操作感のラスター描画ツールに、**生の p5.js コード（`setup()` のみ）を実行して結果をレイヤーにする機能**を組み込む。
これまでの「p5.js で画像を書き出す → クリスタにレイヤーとして読み込む」という手間をなくすのが目的。

- 対象読者: 実装担当 (Claude Code)
- 状態: 初版。末尾の「未決事項」は実装前にユーザーに確認すること
- 調査日: 2026-12-01（バージョン情報はこの時点のもの）

---

## 0. 目的と範囲

### 目的
1. クリスタに慣れた人が違和感なく描ける、ペン・ブラシ・レイヤー中心のラスター描画ツール
2. p5.js のスケッチ（グローバルモードの生コード）を**書き換えずに貼り付けて**実行し、結果をレイヤーにできる
3. 下のレイヤーの絵を p5 に渡して加工できる（p5 をフィルターとして使う）
4. クリスタとの行き来を簡単にする（PSD の読み書きとクリップボード）

### 範囲外（v1）
- ベクターレイヤー、テキスト、3D 素材、アニメーション（タイムライン）
- クリスタの全機能の再現（素材、定規、コマ割りなど）
- p5 の `draw()` ループによるアニメーション（静止画として 1 回だけ実行する）
- 複数人での同時編集

---

## 1. 用語

| 用語 | 意味 |
|---|---|
| ドキュメント | 1 枚の絵。幅・高さ・用紙・レイヤーの並びを持つ |
| 用紙 | 一番下にある単色の背景。色と表示/非表示だけを持つ（クリスタの「用紙」レイヤー） |
| ラスターレイヤー | 普通に描くレイヤー。ドキュメントと同じ大きさの canvas を 1 枚持つ |
| p5 レイヤー | p5 のコードとシード値を持つレイヤー。実行するとそのコードの描画結果がレイヤーの画像になる。ペンでは描けない |
| ラスタライズ | p5 レイヤーをラスターレイヤーに変換すること（コードは捨て、画像だけ残す） |
| ランナー | p5 のコードを、本体から切り離した iframe の中で実行する仕組み |
| `BELOW` | p5 に渡す「このレイヤーより下を全部重ねた画像」（p5.Image） |
| `SEED` | その p5 レイヤーのシード値。`randomSeed` と `noiseSeed` に自動で設定される |

---

## 2. 技術スタック

| 項目 | 採用 | 備考 |
|---|---|---|
| ビルド | Vite + TypeScript | |
| 描画エンジン | Canvas 2D | 1 レイヤー = 1 canvas。p5 は使わない（§3 参照） |
| UI | 素の DOM、または Preact 程度の軽いライブラリ | 状態は自前のストアで持つ |
| コードエディタ | CodeMirror 6 | JavaScript モード、Ctrl+Enter で実行 |
| p5.js | **2.4.0**（npm の最新、2026-11-11 公開）| `public/vendor/p5/<version>/p5.min.js` に同梱して自前で配信する（CDN に頼らない） |
| PSD | ag-psd（現時点の最新は 34.2.3、2026-11-22 公開） | バージョンは固定する |
| zip | fflate | プロジェクトファイルの読み書き用 |
| テスト | Vitest（単体テスト）+ Playwright（E2E） | |

ライセンス: p5.js は LGPL-2.1。改変しない min ファイルを同梱して配信する分には問題ないが、README にライセンスとソースの入手先を書いておく。ag-psd、CodeMirror、fflate は MIT。

### 推奨ディレクトリ構成
```
src/
  main.ts
  state/        document.ts, layer.ts, history.ts, store.ts
  engine/       compositor.ts, stroke.ts, brush-stamp.ts, fill.ts, lasso.ts, view.ts
  input/        pointer.ts, gestures.ts, shortcuts.ts
  p5runner/     runner.ts, protocol.ts, boot-html.ts, wrapper-source.ts, samples/
  io/           project.ts, psd.ts, png.ts, clipboard.ts, autosave.ts, import.ts
  ui/           menubar, toolbar, tool-props, color-picker, layer-panel, p5-dock, dialogs, toast
public/vendor/p5/2.4.0/p5.min.js
public/vendor/p5/1.11.13/p5.min.js
tests/
  unit/  e2e/  fixtures/sketches/
```

---

## 3. 設計上の重要な判断

### ADR-1: 描画エンジンは p5 ではなく Canvas 2D で直接書く
**判断**: レイヤー、ブラシ、合成、取り消しはすべて Canvas 2D の API を直接使う。p5 は描画エンジンに使わない。

**理由**: ペイントツールの肝心な部分は p5 では扱えず、p5 で書いても結局は避けて通ることになるため。
- 入力: p5 の `mouseX` / `mouseIsPressed` では、筆圧、細かい入力点（`getCoalescedEvents`）、ペンのテールスイッチが扱えない → Pointer Events を直接使う必要がある
- 合成: p5 の `blendMode` には色相・彩度・カラー・輝度が無い → `globalCompositeOperation` を直接使う必要がある
- 描き直し: p5 は `draw` が毎フレーム回る前提。ペイントツールは変化があったときだけ描き直したい
- 取り消し: 矩形単位の `getImageData` / `putImageData` やメモリ管理も、Canvas の API を直接使う

p5 で書いて得られるのは試作の速さくらいなので、採用しない。

### ADR-2: ユーザーの p5 コードは、実行ごとに使い捨ての sandbox iframe で動かす
**判断**: 実行のたびに `<iframe sandbox="allow-scripts" srcdoc="…">` を作り、その中で p5 を読み込んでユーザーのコードを実行する。結果の画素データだけを postMessage で受け取る。

**理由**:
- グローバルモードは 1 ページに 1 つしか動かせない。本体と同じページで動かすと、`function setup(){…}` 形式の生のコードがそのままでは動かない（instance モードへの書き換えか変換が必要になる）。「生のコードを貼って動かす」という要件と真っ向からぶつかる
- ユーザーのコードの `background()`・`createCanvas()`・`noLoop()` やグローバル変数、エラーが本体を壊さない
- p5 の版をレイヤーごとに選べる（1 つのページに 1.x と 2.x は共存できない）
- 再実行のたびに状態がまっさらになる

**代償**（受け入れたうえで採用する）:
- 画像データの受け渡しにコストがかかる。1920×1080 なら 8MB 程度で問題ないが、A4・350dpi（2894×4093、1 レイヤー約 47MB）では実行のたびに待ちが出る
- 実行のたびに p5 を読み込み直すため、起動に少し時間がかかる（iframe をあらかじめ用意しておけば短くできる。§5.9）
- p5 から描画中の線に反応するような双方向の機能は、メッセージのやり取りになり遅延が出る
- 無限ループは完全には防げない。sandbox の iframe は本体と同じプロセスで動くことがあり、その場合は画面ごと固まる

### ADR-3: 「p5 で書くブラシ」は将来、別の仕組みとして足す
対話的な p5 ブラシ（ペンの動きに p5 のコードが反応する道具）が欲しくなった場合は、ADR-2 のランナーとは別に、本体側に **instance モード用の小さな API** を用意する。ランナー（生のコードを走らせる仕組み）とブラシの拡張は混ぜない。v1 では実装しない。

**改訂(2026-12-07、ユーザーの判断):** 本体側で動かすとブラシのコードがアプリの権限(Tauri の命令、claude の呼び出し)を持つため、ADR-2 と同じく **sandbox の iframe で動かす**。iframe は線をまたいで使い続け、ペンの動きを postMessage で送り、線の絵を ImageBitmap で受け取る。起動の手順(boot)は p5 レイヤーと共通にし、挿入するラッパーだけを替える。実装の詳細は STATUS.md。

---

## 4. 機能要件（v1）

ID は実装とテストの対応付けに使う。優先度 M = 必須（MVP）、S = v1 に入れたい、L = 後回し。

### 4.1 ドキュメント
| ID | 内容 | 優先 |
|---|---|---|
| F-DOC-1 | 新規作成ダイアログ: 幅・高さ（px）、プリセット（1920×1080, 1080×1080, 2048×2048, A4 300dpi = 2480×3508, B5 350dpi など）、用紙の色 | M |
| F-DOC-2 | 用紙: 色の変更、表示/非表示（非表示のときは透明を市松模様で表示） | M |
| F-DOC-3 | 1 辺の上限は 8192px。それを超える指定や、合計メモリが大きすぎる場合は警告する | S |
| F-DOC-4 | キャンバスサイズ変更・画像の解像度変更 | L |

### 4.2 表示
| ID | 内容 | 優先 |
|---|---|---|
| F-VIEW-1 | スクロール（Space+ドラッグ、手のひらツール、中ボタンドラッグ） | M |
| F-VIEW-2 | 拡大縮小（ホイールでカーソル位置を中心に、Ctrl+`+`/`-`、トラックパッドのピンチ）。範囲は 1%〜3200% | M |
| F-VIEW-3 | 回転（Shift+Space+ドラッグ、回転リセット）、左右反転表示 | M |
| F-VIEW-4 | 全体表示（Ctrl+0）、100% 表示（Ctrl+Alt+0） | M |
| F-VIEW-5 | 200% 以上では補間を切ってピクセルをくっきり見せる。縮小表示では高品質に補間する | M |
| F-VIEW-6 | 2 本指タッチでスクロール・拡大縮小・回転 | S |

### 4.3 レイヤー
| ID | 内容 | 優先 |
|---|---|---|
| F-LAY-1 | 新規ラスターレイヤー（Ctrl+Shift+N）、新規 p5 レイヤー、複製、削除、下のレイヤーに結合 | M |
| F-LAY-2 | 表示/非表示、不透明度（0〜100%）、合成モード（§7.1 の表） | M |
| F-LAY-3 | 下のレイヤーでクリッピング | M |
| F-LAY-4 | 透明ピクセルをロック | M |
| F-LAY-5 | 名前の変更（ダブルクリック）、ドラッグで並べ替え | M |
| F-LAY-6 | サムネイル（描画が確定したら、まとめて間引いて更新する） | M |
| F-LAY-7 | レイヤーの消去（Del） | M |
| F-LAY-8 | p5 レイヤーのラスタライズ | M |
| F-LAY-9 | レイヤーフォルダー | L |
| F-LAY-10 | レイヤーマスク | L |

### 4.4 ツール
| ID | ツール | 設定項目 | 優先 |
|---|---|---|---|
| F-TOOL-1 | ペン（硬い線） | サイズ、不透明度、筆圧でサイズ（入/切）、最小サイズ %、手ブレ補正 | M |
| F-TOOL-2 | ブラシ（柔らかいエアブラシ） | サイズ、不透明度、硬さ、密度（1 回のスタンプの濃さ）、筆圧でサイズ／筆圧で不透明度、最小サイズ %、手ブレ補正 | M |
| F-TOOL-3 | 消しゴム | サイズ、硬さ、不透明度、筆圧でサイズ、最小サイズ %、手ブレ補正 | M |
| F-TOOL-4 | 塗りつぶし | 色の誤差、参照するレイヤー（編集中のみ／全レイヤー）、領域の拡大縮小（px）、不透明度 | M |
| F-TOOL-5 | 投げなわ塗り | 塗る／消す | S |
| F-TOOL-6 | スポイト（Alt を押している間も一時的にスポイトになる） | 取得元（表示中の合成結果） | M |
| F-TOOL-7 | レイヤー移動 | — | M |
| F-TOOL-8 | 手のひら | — | M |
| F-TOOL-9 | Shift+クリックで、直前の線の終点から直線を引く。Shift+ドラッグでも直線 | — | M |
| F-TOOL-10 | ブラシサイズのプリセット（クリスタ風の丸いサイズ一覧） | — | S |
| F-TOOL-11 | 選択範囲（矩形・投げなわ）と自由変形 | — | L |

- 設定はツールごとに別々に保持する（クリスタの「サブツール」と同じ考え方）
- ペンのテールスイッチ（`buttons & 32`）を使っている間は、消しゴムの設定で消す

### 4.5 色
| ID | 内容 | 優先 |
|---|---|---|
| F-COL-1 | カラーサークル（色相のリング + 彩度・明度の四角） | M |
| F-COL-2 | 16 進数での入力 | M |
| F-COL-3 | メイン色とサブ色、入れ替え（X） | M |
| F-COL-4 | 使った色の履歴（直近 12 色） | S |
| F-COL-5 | 透明色（ペンで描くと消える、クリスタの透明色） | L |

### 4.6 p5 レイヤー（詳細は §5）
| ID | 内容 | 優先 |
|---|---|---|
| F-P5-1 | 画面下部の p5 パネル: エディタ（CodeMirror 6）、実行ボタン（Ctrl+Enter）、コンソール。高さを変えられ、折りたためる | M |
| F-P5-2 | p5 レイヤーを選んでいるときは、そのレイヤーのコードを編集する。ラスターレイヤーを選んでいるときに実行すると、その上に新規 p5 レイヤーを作って実行する | M |
| F-P5-3 | シード値: 数値の入力、サイコロボタン、「実行ごとにランダム」の切り替え。使ったシード値は必ず残す（同じ結果を再現できるように） | M |
| F-P5-4 | `BELOW`（下のレイヤーの合成画像）を渡す。コード中に `BELOW` が出てくるときだけ用意する | M |
| F-P5-5 | エラーを、エディタの該当行に印を付けて表示する。console と `print` の出力をコンソール欄に出す | M |
| F-P5-6 | p5 の版の選択（レイヤーごと。既定値はプロジェクトの設定） | M |
| F-P5-7 | コードを変えたまま未実行のときは、レイヤー一覧に印を出す | S |
| F-P5-8 | サンプル: 水玉、フローフィールド、スクリーントーン、集中線、ハーフトーン（BELOW を使う）。§5.10 | S |
| F-P5-9 | 「すべての p5 レイヤーを下から順に再実行」 | S |

### 4.7 取り消し
| ID | 内容 | 優先 |
|---|---|---|
| F-HIS-1 | 取り消し（Ctrl+Z）、やり直し（Ctrl+Y / Ctrl+Shift+Z） | M |
| F-HIS-2 | 対象: 描画、塗りつぶし、移動、消去、p5 の実行、レイヤーの追加・削除・並べ替え・結合・ラスタライズ・各種設定の変更 | M |
| F-HIS-3 | 履歴の上限は、合計バイト数（既定 512MB）と回数（既定 200 回）の両方で決める。超えたら古いものから捨てる | M |

### 4.8 入出力（詳細は §7・§8）
| ID | 内容 | 優先 |
|---|---|---|
| F-IO-1 | プロジェクトの保存（Ctrl+S）と読み込み（`.p5paint`、中身は zip） | M |
| F-IO-2 | PNG 書き出し（用紙を含める／含めない） | M |
| F-IO-3 | PSD 書き出し | M |
| F-IO-4 | PSD 読み込み（新しいドキュメントとして開く） | S |
| F-IO-5 | 表示中の合成画像を PNG でクリップボードにコピー（クリスタで Ctrl+V して使う） | M |
| F-IO-6 | 画像の貼り付け（Ctrl+V）、ドラッグ&ドロップ → 新規レイヤーとして追加 | M |
| F-IO-7 | IndexedDB への自動保存（変更から 2 秒後にまとめて保存）と、起動時の復元 | S |

---

## 5. p5 ランナー仕様（最重要）

### 5.1 全体の流れ
```
親（本体）                                     iframe（sandbox="allow-scripts", srcdoc）
──────────────────────────────────────────────────────────────────────────
iframe を作る ───────────────────────────────▶ 起動用スクリプトが動く
                                               console / onerror を親に転送する設定
                 ◀───────────── {type:'ready'}
（必要なら）BELOW を作る
{type:'init', …} を送る ─────────────────────▶ ① ユーザーのコードを inline script として挿入
                                               ② ラッパーを inline script として挿入
                                               ③ p5 の <script src> を挿入
                                                  → 読み込まれると p5 がグローバルモードで自動起動
                                                  → ラッパーの setup が動く
                 ◀───────────── {type:'log'} …（何度でも）
                 ◀───────────── {type:'done'} または {type:'error'}
画素をレイヤーに書き込み、履歴に記録
iframe を破棄
```

### 5.2 メッセージの形式（`protocol.ts`）
```ts
// 親 → iframe
type InitMsg = {
  type: 'init';
  runId: number;
  docW: number; docH: number;
  seed: number;
  below: ArrayBuffer | null;   // RGBA、docW*docH*4 バイト。transfer で渡す
  code: string;                // ユーザーのコード（必要なら setup で包んだもの。§5.5）
  p5Url: string;               // 絶対 URL。例: https://<origin>/vendor/p5/2.4.0/p5.min.js
};

// iframe → 親
type ReadyMsg = { type: 'ready' };
type LogMsg   = { type: 'log'; runId: number; level: 'log'|'info'|'warn'|'error'; text: string };
type ErrorMsg = { type: 'error'; runId: number; message: string; line?: number; col?: number; stack?: string };
type DoneMsg  = { type: 'done'; runId: number; buf: ArrayBuffer; ms: number }; // buf は docW*docH*4 バイト
```
- 親は受け取ったメッセージの `event.source === iframe.contentWindow` と `runId` を必ず確かめる
- sandbox に `allow-same-origin` は付けない（iframe は親に触れない独立したオリジンになる）。そのため postMessage の宛先は `'*'` になる

### 5.3 起動用スクリプト（srcdoc の中身）
```html
<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;overflow:hidden;background:transparent}</style></head><body>
<script>
(() => {
  let RUN = null;
  const send = (m, t) => parent.postMessage(Object.assign({ runId: RUN }, m), '*', t || []);
  const fmt = a => a.map(v => {
    if (typeof v === 'string') return v;
    try { return JSON.stringify(v); } catch { return String(v); }
  }).join(' ');
  for (const lv of ['log', 'info', 'warn', 'error']) {
    const orig = console[lv].bind(console);
    console[lv] = (...a) => { send({ type: 'log', level: lv, text: fmt(a) }); orig(...a); };
  }
  addEventListener('error', e => send({ type: 'error', message: e.message, line: e.lineno, col: e.colno, file: e.filename }));
  addEventListener('unhandledrejection', e => send({ type: 'error', message: String(e.reason), stack: e.reason && e.reason.stack }));
  addEventListener('message', e => {
    if (e.source !== parent || !e.data || e.data.type !== 'init') return;
    const d = e.data; RUN = d.runId;
    window.__P5PAINT__ = d;
    const add = text => { const s = document.createElement('script'); s.textContent = text; document.body.appendChild(s); };
    add(d.code + '\n//# sourceURL=sketch.js');   // エラーの行番号がユーザーのコード基準になる
    add(WRAPPER_SOURCE);                           // §5.4。ビルド時に文字列として埋め込む
    const s = document.createElement('script');
    s.src = d.p5Url;
    s.onerror = () => send({ type: 'error', message: 'p5.js を読み込めませんでした: ' + d.p5Url });
    document.body.appendChild(s);
  });
  send({ type: 'ready' });
})();
</script></body></html>
```
- 構文エラーは①の挿入時に `error` イベントで捕まえる（`file` が `sketch.js` のもの）
- iframe は `display:none` にしない。`position:fixed; width:1px; height:1px; opacity:0; pointer-events:none` で置く

### 5.4 ラッパー（`WRAPPER_SOURCE`）
```js
(() => {
  const D = window.__P5PAINT__;
  const userSetup = typeof window.setup === 'function' ? window.setup : null;
  const userDraw  = typeof window.draw  === 'function' ? window.draw  : null;
  window.draw = undefined;      // p5 の描画ループには渡さない（§5.6）
  window.SEED = D.seed;
  window.setup = async () => {
    const t0 = performance.now();
    try {
      pixelDensity(1);                          // Retina で縦横 2 倍のキャンバスになるのを防ぐ
      createCanvas(D.docW, D.docH);             // 既定のキャンバス = ドキュメントサイズ
      randomSeed(D.seed); noiseSeed(D.seed);
      if (D.below) {
        const img = createImage(D.docW, D.docH);
        img.loadPixels(); img.pixels.set(new Uint8ClampedArray(D.below)); img.updatePixels();
        window.BELOW = img;
      }
      if (userSetup) await userSetup();
      if (userDraw) await userDraw();           // draw は 1 回だけ呼ぶ
      noLoop();
      const src = drawingContext && drawingContext.canvas;
      if (!src) throw new Error('キャンバスがありません（noCanvas() を呼んでいませんか？）');
      const out = document.createElement('canvas');
      out.width = D.docW; out.height = D.docH;
      const octx = out.getContext('2d');
      octx.drawImage(src, 0, 0, width, height); // 論理サイズで描き写す（左上に配置。はみ出した分は切れる）
      const px = octx.getImageData(0, 0, D.docW, D.docH);
      parent.postMessage({ type: 'done', runId: D.runId, buf: px.data.buffer, ms: performance.now() - t0 }, '*', [px.data.buffer]);
    } catch (e) {
      parent.postMessage({ type: 'error', runId: D.runId, message: String((e && e.message) || e), stack: e && e.stack }, '*');
    }
  };
})();
```

### 5.5 コードの前処理
- `function setup` / `setup = …` が見当たらないコードは、全体を `async function setup() {\n` … `\n}` で包む。このとき、表示する行番号を 1 行ずらす
  - 判定の正規表現の例: `/\bfunction\s+setup\s*\(|\bsetup\s*=\s*(async\s*)?(function\b|\()/`
- `let setup = …` / `const setup = …` は `window.setup` にならないので動かない。検出したら「`function setup` で書いてください」と案内する
- `BELOW` の判定: `/\bBELOW\b/` に一致したときだけ下のレイヤーの合成画像を作って渡す

### 5.6 p5 の版ごとの違いと注意点
- **起動**: 2.4.0 は、読み込み時点で `document.readyState === 'complete'` なら即座にグローバルモードで起動する（`waitForDocumentReady` → `_globalInit`。ソースで確認済み）。1.11.13 にも同じ `readyState` の判定がある → E2E テストで両方とも確認する
- **setup の完了待ち**: 2.x は `setup` の完了を待つ（`await context.setup()`）。1.x は待たない。ラッパーは自分の中で `await` してから画像を取り込むので、どちらでも動く
- **createCanvas の二重呼び出し**: 2.x の `createCanvas` は既存のレンダラーを捨てて作り直す（ソースで確認済み）。ラッパーで先に作っておいても、ユーザーの `createCanvas(w, h)` とぶつからない。1.x は既存のキャンバスをリサイズする → E2E で確認する
- **draw をループに任せない理由**: 画面外や非表示の iframe では requestAnimationFrame が止まったり間引かれたりするため。`window.draw` を p5 の起動前に消しておき、ラッパーから 1 回だけ呼ぶ
  - 制約: p5 本来の draw と違い、呼ぶ前に座標変換がリセットされず、`frameCount` は 0 のまま。仕様として受け入れる
- **API の違い**: 2.x では `preload` が廃止（代わりに `async setup` の中で `await loadImage(...)`）、`curveVertex` が `splineVertex` に変わった、など。サンプルはどちらの版でも動く書き方にする
- **WEBGL**: 描いた直後と同じ処理の流れで取り込めば読める。E2E で空でない画像になることを確認する

### 5.7 画像の受け渡し
- iframe からは `getImageData` で取った `ArrayBuffer` を transfer で送る
- **ImageBitmap で送らないこと**。外部画像で汚染されたキャンバスから作った ImageBitmap を親で描くと、親のレイヤーまで汚染され、PNG や PSD の書き出しが失敗するようになる。`getImageData` なら iframe 側でエラーになるので、原因がわかる形で報告できる
- 親は `new ImageData(new Uint8ClampedArray(buf), docW, docH)` → 書き込む前のレイヤーを履歴用に保存 → `putImageData` → 書き込んだ後を保存 → 履歴に記録

### 5.8 エラー・タイムアウト・中断
- 実行時エラー: スタックから `/sketch\.js:(\d+):(\d+)/` で行と列を拾う（Chrome でも Firefox でも取れる）
- タイムアウト: `ready` を 5 秒、`done` を 15 秒待つ（設定で変更可）。時間切れなら iframe を破棄して「時間切れ」と表示する
- 同じレイヤーで実行中にもう一度実行したら、前の実行を破棄する（古い `runId` の結果は捨てる）
- 無限ループは完全には防げない（ADR-2）。README とヘルプに書いておく

### 5.9 速度
- p5 を読み込んだ直後の状態で止めた iframe を 1 つ用意しておく案は、グローバルモードの起動タイミングの都合で難しい。代わりに、`ready` 済みの iframe（p5 はまだ読み込んでいないもの）を 1 つ用意しておき、ブラウザのキャッシュで p5 の読み込みを速くする
- `BELOW` は、対象レイヤーより下の合成結果を流用して作る（§6.3 のキャッシュと共通化）

### 5.10 サンプルスケッチ（テストの素材も兼ねる）
**集中線**
```js
function setup() {
  const cx = width * 0.5, cy = height * 0.5;
  const inner = min(width, height) * 0.28;   // 中心の空白の半径
  const R = dist(0, 0, width, height);
  noStroke(); fill(0);
  for (let i = 0; i < 260; i++) {
    const a = random(TWO_PI);
    const r0 = inner * random(0.85, 1.4);
    const w = random(0.6, 3.2) * 3;
    const nx = -sin(a) * w, ny = cos(a) * w;
    triangle(cx + cos(a) * r0, cy + sin(a) * r0,
             cx + cos(a) * R + nx, cy + sin(a) * R + ny,
             cx + cos(a) * R - nx, cy + sin(a) * R - ny);
  }
}
```
**スクリーントーン**（下のレイヤーでクリッピングして使う想定）
```js
function setup() {
  const pitch = 8;      // 網点の間隔(px)
  const angle = 45;     // 角度
  const density = 0.5;  // 濃さ 0〜1
  noStroke(); fill(0);
  translate(width / 2, height / 2);
  rotate(radians(angle));
  const R = dist(0, 0, width, height) / 2 + pitch;
  for (let y = -R; y < R; y += pitch)
    for (let x = -R; x < R; x += pitch)
      circle(x, y, pitch * 1.13 * sqrt(density));
}
```
**ハーフトーン**（BELOW を使う）
```js
function setup() {
  const step = 12;
  BELOW.loadPixels();
  const p = BELOW.pixels, W = BELOW.width;
  noStroke(); fill(20);
  for (let y = 0; y < height; y += step) {
    for (let x = (y / step) % 2 ? step / 2 : 0; x < width; x += step) {
      const i = (floor(y) * W + floor(x)) * 4;
      const lum = (0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]) / 255;
      const dark = (1 - lum) * (p[i + 3] / 255);
      circle(x, y, step * 1.2 * sqrt(dark));
    }
  }
}
```
**setup だけを書かない形式**（§5.5 で自動的に包む）
```js
noStroke();
for (let i = 0; i < 400; i++) {
  fill(random(200, 255), random(40, 120), random(80, 160), 180);
  circle(random(width), random(height), random(4, 40));
}
```

---

## 6. 描画エンジン仕様

### 6.1 データモデル
```ts
type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten'
  | 'colorDodge' | 'colorBurn' | 'add' | 'hardLight' | 'softLight' | 'difference'
  | 'exclusion' | 'hue' | 'saturation' | 'color' | 'luminosity';

interface Layer {
  id: string;
  name: string;
  kind: 'raster' | 'p5';
  canvas: HTMLCanvasElement;      // ドキュメントと同じ大きさ
  visible: boolean;
  opacity: number;                // 0..1
  blend: BlendMode;
  clip: boolean;                  // 下のレイヤーでクリッピング
  lockAlpha: boolean;             // 透明ピクセルをロック
  p5?: {
    code: string;
    seed: number;
    randomizeSeed: boolean;
    version: '2.4.0' | '1.11.13';
    stale: boolean;               // コードを変えたまま未実行
    lastRun?: { ok: boolean; ms: number; at: number };
  };
}

// レイヤーフォルダー(F-LAY-9)。画像は持たず、中身の合成のしかたをまとめる
interface Folder {
  id: string;
  name: string;
  kind: 'folder';
  children: (Layer | Folder)[];   // 配列の先頭が一番下。入れ子にできる
  visible: boolean;
  opacity: number;
  blend: BlendMode | 'passThrough';  // 既定は通過
  open: boolean;                  // パネルで中身を表示しているか(取り消しの対象外)
}

interface Doc {
  width: number; height: number;
  paper: { color: string; visible: boolean };
  layers: (Layer | Folder)[];     // 一番外の並び。配列の先頭が一番下
  activeLayerId: string;          // フォルダーのこともある
  p5DefaultVersion: '2.4.0' | '1.11.13';
}
```

### 6.2 合成
```
合成(出力先):
  出力先を消去
  用紙が表示中なら用紙の色で塗る
  i = 0
  while i < レイヤー数:
    base = layers[i]
    clipped = base の直上から続く clip == true のレイヤー群
    i を clipped の分まで進める
    if !base.visible: continue                 // ベースが非表示ならクリップされたレイヤーも出さない
    if 表示中の clipped が無い:
      出力先に base を描く（globalAlpha = base.opacity、合成モード = base.blend）
    else:
      group = 作業用 canvas を消去
      group に base を描く（globalAlpha = base.opacity、通常の合成）
      for c of 表示中の clipped:
        tmp = 作業用 canvas を消去し c を描く（不透明度 1）
        tmp に base を destination-in で描く（ベースの不透明部分の形で切り抜く）
        group に tmp を描く（globalAlpha = c.opacity、合成モード = c.blend）
      出力先に group を描く（合成モード = base.blend）
```
- 作業用 canvas は毎回作らず使い回す
- フォルダーは、上の手順を中身(`children`)に対して入れ子で行う。合成モードが通過なら、中身を出力先に直接重ねる（不透明度が 1 未満なら、重ねる前と後の絵を不透明度の割合で混ぜる）。通過以外なら、中身を作業用 canvas で合成してから、フォルダーの不透明度と合成モードで重ねる
- クリッピングは同じフォルダーの中だけで効く。フォルダーはクリッピングの土台にならず、すぐ上の clip == true のレイヤーは普通のレイヤーとして描く
- 描画中のプレビュー（§6.4）や移動中のずれは、レイヤーの代わりに「プレビュー用 canvas」を返す関数を通して合成に組み込む

### 6.3 再描画の流れと速度
- 合成画像用の canvas（ドキュメントの大きさ）と、画面表示用の canvas（表示領域の大きさ × devicePixelRatio）を分ける
- 汚れフラグを 2 段で持つ: 「合成し直しが必要」と「表示し直しが必要（カーソル移動だけなど）」。どちらも requestAnimationFrame でまとめて処理する
- 描画中は、対象レイヤーが属するクリッピングのまとまりより下の合成結果をキャッシュし、毎フレームは「キャッシュ + そのまとまり以降」だけを合成する。フォルダーの中のレイヤーでは、一番外のフォルダーの位置でキャッシュする
- 表示用 canvas: `表示 = 平行移動(pan) · 回転(rot) · 拡大(zoom × 左右反転, zoom)` の行列を DOMMatrix で持ち、逆行列で画面座標をドキュメント座標に変換する

### 6.4 ストローク
- 描き始めに、ストローク用の canvas（ドキュメントの大きさ、使い回す）を消去する
- 入力点ごとに、前の点から間隔 `max(0.5, サイズ × 0.1)` px でスタンプを並べる（ブラシは `サイズ × 0.15`）。サイズと不透明度は 2 点の間で補間する。前の区間で余った距離は次の区間に持ち越す
- スタンプ: 硬さ 1 なら円を塗る。硬さが 1 未満なら、放射状グラデーションのスタンプ画像を描き始めに 1 回だけ作り、拡大縮小して使う。1 回のスタンプの濃さは「密度 ×（筆圧で不透明度なら筆圧）」
- 描いている間は、レイヤーの上にストローク用 canvas を重ねたプレビューで表示する（`globalAlpha` = ツールの不透明度。消しゴムは `destination-out`、透明ピクセルロック時は `source-atop`）。1 本の線の中で不透明度が重なって濃くならない
- ペンを離したら確定:
  1. 変更があった矩形（スタンプの範囲 + 2px）をドキュメント内に収める
  2. レイヤーのその矩形の画素を「変更前」として取得
  3. ストローク用 canvas をプレビューと同じ方法でレイヤーに描き込む
  4. 同じ矩形を「変更後」として取得し、履歴に記録
  5. サムネイルの更新を予約し、使った色を履歴に足す
- p5 レイヤーでペンを使おうとしたら描かずに、「p5 レイヤーには描けません。ラスタライズするか新しいレイヤーに描いてください」と短く通知する

### 6.5 入力
- Pointer Events を使い、`getCoalescedEvents()` で細かい入力点をすべて拾う。描画中は setPointerCapture する
- 筆圧: `pointerType === 'mouse'` のときは 1 とみなす（マウスは押している間 0.5 が返るため）。ペンで最初の点の筆圧が 0 になる機種があるので、下限を 0.05 にする
- 筆圧からサイズへ: `サイズ × lerp(最小サイズ%, 1, 筆圧)`
- テールスイッチ: `pointerType === 'pen' && (buttons & 32)` の間は消しゴムの設定で消す
- 描画領域には `touch-action: none` を指定し、右クリックメニューを出さない
- タッチ: 指 1 本は描画。2 本目が触れたら、描きかけの線を確定せずに捨てて、スクロール・拡大縮小・回転に切り替える
- ホイール: Ctrl+ホイール（トラックパッドのピンチ）は拡大縮小。Ctrl なしの場合、マウスのホイール（`deltaMode !== 0`、または `|deltaY| ≥ 50` かつ `deltaX == 0`）は拡大縮小、それ以外（トラックパッドの 2 本指スクロール）はスクロールとして扱う

### 6.6 手ブレ補正
- 直近 N 点（N = 1 + 補正の強さ / 4、強さは 0〜100）の座標と筆圧の平均を、実際に描く位置にする
- ペンを離したら、最後の入力点を N 回追加して、線の端をペンの位置まで追いつかせる
- Shift で直線を引くときは補正をかけない

### 6.7 塗りつぶし
1. 参照する画像を用意する: 編集中のレイヤーだけ、または表示中の全レイヤーの合成（用紙は除く）
2. クリックした点の色（RGBA）を基準に、スキャンライン方式で塗る範囲を求める。条件は「RGBA 各成分の差の最大値 ≤ 色の誤差」
3. 領域の拡大縮小が N px なら、塗る範囲を N 回、8 方向に 1px ずつ広げる（計算は範囲を囲む矩形の中だけで行う）
4. 塗る範囲をメイン色で塗った画像を作り、レイヤーに描く（不透明度・透明ピクセルロックを反映）
5. 変更があった矩形の変更前と変更後を履歴に記録する

### 6.8 投げなわ塗り・スポイト・移動
- 投げなわ塗り: ドラッグ中は画面座標で軌跡だけを表示し、離したらドキュメント座標の多角形を塗る（消すモードなら `destination-out`）
- スポイト: 合成画像の 1 画素を読む。完全に透明なら何もしない
- 移動: ドラッグ中はずらしたプレビューで表示し、離したら確定する。整数 px に丸める。履歴にはレイヤー全体の変更前と変更後を記録する

### 6.9 取り消し
```ts
interface HistoryEntry {
  label: string;      // 「ペン」「塗りつぶし」「p5 実行」「レイヤー削除」など
  bytes: number;      // 画素データの合計バイト数（上限管理に使う）
  undo(): void;
  redo(): void;
}
```
- 画素の変更: `{ layerId, rect, before: ImageData, after: ImageData }`
- レイヤーの構造の変更: レイヤーのオブジェクト（canvas を含む）と位置を保持し、取り消し・やり直しで配列に出し入れする
- 設定の変更: `{ layerId, key, oldValue, newValue }`。スライダーは操作の開始時の値と終了時の値で 1 件にまとめる
- p5 のコードの編集そのものは履歴に入れない（エディタ側の取り消しに任せる）。実行結果の画素は履歴に入れる

---

## 7. クリスタとの互換

### 7.1 合成モードの対応表
| クリスタの名前 | 内部名 | Canvas 2D (`globalCompositeOperation`) | PSD（ag-psd の `blendMode`） |
|---|---|---|---|
| 通常 | normal | source-over | normal |
| 乗算 | multiply | multiply | multiply |
| スクリーン | screen | screen | screen |
| オーバーレイ | overlay | overlay | overlay |
| 比較(暗) | darken | darken | darken |
| 比較(明) | lighten | lighten | lighten |
| 覆い焼きカラー | colorDodge | color-dodge | color dodge |
| 焼き込みカラー | colorBurn | color-burn | color burn |
| 加算 | add | lighter | linear dodge |
| ハードライト | hardLight | hard-light | hard light |
| ソフトライト | softLight | soft-light | soft light |
| 差の絶対値 | difference | difference | difference |
| 除外 | exclusion | exclusion | exclusion |
| 色相 | hue | hue | hue |
| 彩度 | saturation | saturation | saturation |
| カラー | color | color | color |
| 輝度 | luminosity | luminosity | luminosity |

- 減算・リニアライト・ビビッドライト・ピンライト・ハードミックス・除算などは Canvas 2D に無い。PSD の読み込み時にこれらが来たら、通常にして警告する。必要になったら合成処理を WebGL で書き直す（§12）
- ソフトライトなどは計算式の違いで、クリスタと少し結果がずれる可能性がある

### 7.2 PSD の書き出し
```ts
import { writePsd } from 'ag-psd';
const psd = {
  width: doc.width, height: doc.height,
  canvas: 合成画像,     // 用紙を含めた全体の合成
  children: [
    用紙が表示中なら { name: '用紙', canvas: 用紙の色で塗った canvas, left: 0, top: 0 },
    ...doc.layers.map(l => ({
      name: l.name, canvas: l.canvas, left: 0, top: 0,
      opacity: l.opacity, hidden: !l.visible, blendMode: PSD_BLEND[l.blend],
      clipping: l.clip, transparencyProtected: l.lockAlpha,
    })),
  ],
};
const buf = writePsd(psd, { trimImageData: true, generateThumbnail: true });
```
- p5 のコードは PSD には残らない（プロジェクトファイルに保存する）
- フォルダーは `children` を持つグループとして書き出す（`blendMode` は通過なら `'pass through'`、`opacity`、`hidden`、`opened`）
- このアプリで効いていないクリッピング（フォルダーの中の一番下、すぐ下がフォルダーのレイヤー）は書き出さない
- 要検証: 不透明な一番下のレイヤーを Photoshop が「背景」として扱う件。`noBackground: true` を付けた場合と付けない場合で、クリスタでの見え方を確認する
- 要検証: クリスタで開いたときに、クリッピング・透明ピクセルロック・合成モードがそのまま再現されること

### 7.3 PSD の読み込み
- `readPsd(buffer, { skipThumbnail: true })`
- フォルダーは構成を保って読み込む（表示/非表示・不透明度・合成モード（通過を含む）・開閉）。フォルダーのマスクは捨てる（警告する）
- 各レイヤーの `canvas` を `left` / `top` の位置に合わせて、ドキュメントサイズの canvas に描き直す。調整レイヤーなど画素の無いレイヤーは飛ばして警告する。何も描いていない普通のレイヤーは空のレイヤーにする

### 7.4 クリップボード
- コピー: 合成画像を PNG にして `navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])`。クリスタで Ctrl+V すれば新規レイヤーとして貼れる
- 貼り付け: `paste` イベントで画像を受け取り、新規レイヤーとして左上に置く（ドキュメントより大きい分は切れる）。テキスト入力中は奪わない

---

## 8. プロジェクトファイル（`.p5paint`）

zip（fflate）で、次の構成にする。
```
manifest.json
layers/<layerId>.png
sketches/<layerId>.js        // p5 レイヤーのみ。ただの .js なので差分を見やすい
thumbnail.png                // 合成画像の縮小版（長辺 512px）
```
`manifest.json`:
```json
{
  "format": "p5paint",
  "version": 1,
  "width": 1920,
  "height": 1080,
  "paper": { "color": "#ffffff", "visible": true },
  "p5DefaultVersion": "2.4.0",
  "activeLayerId": "L3",
  "layers": [
    { "id": "L1", "name": "線画", "kind": "raster", "visible": true, "opacity": 1,
      "blend": "normal", "clip": false, "lockAlpha": false, "image": "layers/L1.png" },
    { "id": "L2", "name": "集中線", "kind": "p5", "visible": true, "opacity": 0.8,
      "blend": "multiply", "clip": false, "lockAlpha": false, "image": "layers/L2.png",
      "p5": { "code": "sketches/L2.js", "seed": 12345, "randomizeSeed": false, "version": "2.4.0" } }
  ]
}
```
- `layers` は下から上の順
- フォルダーがあるときは `version` を 2 にし、フォルダーを `{ "id", "name", "kind": "folder", "visible", "opacity", "blend", "open", "children": [...] }` の入れ子で書く（`children` は下から上の順、`blend` は `"passThrough"` も取る）。フォルダーが無ければ `version` は 1 のまま（古い版のアプリでも開ける）
- 読み込み時は `format` と `version` を確かめ、知らない項目は無視する。自分より新しい `version` は断る（古い版のアプリは版 2 のファイルを開かない）
- 自動保存（IndexedDB）も同じ構造で保存する（PNG は Blob のまま）

---

## 9. 画面構成とショートカット

### 9.1 画面構成
```
┌ メニュー（ファイル / 編集 / レイヤー / 表示 / ヘルプ） ─────────────────────┐
│ツール│ツールの設定 │                                  │ カラーサークル    │
│一覧  │（サイズ、    │           描画領域               │ メイン色/サブ色   │
│      │ 不透明度、   │                                  ├──────────────────┤
│      │ 手ブレ補正…）│                                  │ レイヤー一覧      │
│      │             ├──────────────────────────────────┤ （合成モード、    │
│      │             │ p5 パネル: エディタ │ コンソール  │  不透明度、       │
│      │             │ [▶ 実行] シード 版  │             │  クリッピング…）  │
└──────┴─────────────┴──────────────────────────────────┴──────────────────┘
```
- 配色は暗め（クリスタのダークテーマに近い）を既定にし、明るい配色にも切り替えられるようにする。強調色は p5 のピンク（#ED225D）
- 幅 1000px 未満では、ツールの設定と右側のパネルを引き出し式にする
- アイコンは SVG で用意する（絵文字は使わない）。ボタンのツールチップにショートカットを書く

### 9.2 ショートカット（初期値）
クリスタの初期設定に寄せた案。**実機のクリスタの設定と照らし合わせて調整すること**。「編集 > 設定…」で変更できる。

| 操作 | キー |
|---|---|
| ペン / ブラシ / 消しゴム | P / B / E |
| 塗りつぶし / スポイト | G / I（Alt を押している間も一時的にスポイト） |
| レイヤー移動 / 手のひら | K / H（Space を押している間も一時的に手のひら） |
| 回転 | Shift+Space+ドラッグ |
| ブラシサイズ | `[` / `]` |
| メイン色とサブ色の入れ替え | X |
| 取り消し / やり直し | Ctrl+Z / Ctrl+Y・Ctrl+Shift+Z |
| 新規ラスターレイヤー | Ctrl+Shift+N |
| レイヤーの消去 | Del |
| 全体表示 / 100% 表示 | Ctrl+0 / Ctrl+Alt+0 |
| 拡大 / 縮小 | Ctrl+`+` / Ctrl+`-` |
| 保存 | Ctrl+S |
| p5 を実行 | Ctrl+Enter（エディタ内） |
| 直線 | Shift+クリック / Shift+ドラッグ |

- 入力欄やエディタに文字を打っている間は、ショートカットを無効にする（Ctrl+Enter と Esc は除く）
- ブラウザの既定の動作（Ctrl+S、Ctrl+`+` など）は `preventDefault` で止める

---

## 10. 作る順番

段階 1〜4(土台、p5 レイヤー、クリスタ風の機能、入出力)と、段階 5 の選択範囲(矩形・投げなわ)・自由変形・レイヤーフォルダー・ショートカットの変更機能は実装済み(STATUS.md)。§4 の優先度 L のうち、F-DOC-4、F-LAY-9、F-LAY-10、F-COL-5 も実装済み。

完了条件のうち、手作業の確認が残っているもの(STATUS.md の「手で確認してほしいこと」):
- 段階 1: ペンタブレットで筆圧のある線が遅れなく描けること
- 段階 4: 書き出した PSD をクリスタで開くと、レイヤー構成が保たれていること

p5 ブラシ(ADR-3 の改訂のとおり sandbox で動かす)も実装済み。

残り:
1. 選択範囲の追加・減算・反転

---

## 11. 受け入れテスト

### 自動テスト（Playwright）
p5 関連のテストは、**1.11.13 と 2.4.0 の両方**で実行する。

| # | 内容 | 期待する結果 |
|---|---|---|
| T-P5-1 | 1920×1080 のドキュメントで `createCanvas(400,400); background(255,0,0)` | (0,0)〜(399,399) が赤、その外は透明 |
| T-P5-2 | `createCanvas` を呼ばずに `background(0,0,255)` | ドキュメント全体が青 |
| T-P5-3 | 3 行目に構文エラーがあるコード | エラーが 3 行目として表示される |
| T-P5-4 | setup の中の 5 行目で未定義の関数を呼ぶ | 実行時エラーが 5 行目として表示される |
| T-P5-5 | `setup` で `noLoop()` し、`draw` で描くスケッチ | `draw` で描いた内容が取り込まれる |
| T-P5-6 | `async setup` の中で `await` を使うスケッチ（2.x のみ） | 正しく取り込まれる |
| T-P5-7 | `createCanvas(w, h, WEBGL)` で描くスケッチ | 空でない画像になる |
| T-P5-8 | `setup` を書かない形式（§5.10 の最後の例） | 実行でき、エラーの行番号もずれない |
| T-P5-9 | 同じシード値で 2 回実行 | 画素が完全に一致する |
| T-P5-10 | 赤い下のレイヤーの上で、`image(BELOW, 0, 0); filter(INVERT)` | 水色（シアン）になる |
| T-P5-11 | `while(true){}` のような止まらないコード | 本体が固まる場合があることを確認・記録する（防げなくてよい）。`await new Promise(()=>{})` のように終わらないだけの場合は 15 秒で時間切れになる |
| T-P5-12 | `print('hello')` と `console.warn('x')` | どちらもコンソール欄に出る |
| T-DRAW-1 | マウスでのドラッグを再現して線を引く → 取り消し → やり直し | 画素が元に戻り、また同じになる |
| T-DRAW-2 | 不透明度 50% のペンで、同じ場所を 1 本の線の中で何度も往復する | 50% より濃くならない |
| T-CLIP-1 | 下に赤い円、上に全面青のクリップレイヤー | 円の中だけ青になる |
| T-FILL-1 | 閉じた線画の内側を塗る（領域の拡大 1px） | 線との境目に白い隙間が残らない |
| T-IO-1 | プロジェクトを保存して読み込み直す | 全レイヤーの画素・設定・p5 のコードが一致する |
| T-IO-2 | PSD を書き出して読み込み直す | レイヤー数・合成モード・クリッピング・不透明度・表示/非表示が一致する |
| T-HIS-1 | 1920×1080 で 300 本の線を描く | 履歴のバイト数が上限を超えず、古いものから捨てられる |

### 手作業での確認
- ペンタブレット（Windows Ink / Wacom ドライバ）で、筆圧・テールスイッチ・遅れがないか
- 書き出した PSD をクリスタで開いて、クリッピング・合成モード・透明ピクセルロックがそのまま再現されているか
- クリップボードにコピーした画像をクリスタで貼り付けられるか
- iPad の Safari（canvas が使えるメモリの上限が厳しいので、A4 サイズで 10 レイヤー程度が動くか）

---

## 12. 未決事項（実装前にユーザーに確認）

1. **ブラウザ版だけか、デスクトップアプリ（Tauri など）にもするか**
   - デスクトップ版なら、PSD を直接保存する、手元の `.js` ファイルを監視して保存のたびに再実行する（VS Code で書いて自動で反映）、p5 を別プロセスで実行して無限ループで固まるのを防ぐ、といったことができる
   - 入出力は最初から interface を挟んでおき、後からデスクトップ版を足せるようにしておく
   - → Tauri にします。
2. **p5 の初期設定の版**: 2.x（現在の最新）か 1.x（手持ちのスケッチとの互換性）か
   - → 2だけです。
3. **主に使う環境**: Windows とペンタブレット、Mac、iPad など
   - → windows と板タブです。この環境だけを想定してかまいません。
4. **v1 に選択範囲と変形を入れるか**
   - → p5.js レイヤー以外はありで
5. **Canvas 2D に無い合成モード**（減算、リニアライトなど）が必要か。必要なら合成処理を WebGL で作ることになり、作業量が大きく増える
   - → おいおい

---

## 付録: 調査で確認した事実

- npm の時点の最新: p5 **2.4.0**（2026-11-11）、1.x の最新は **1.11.13**（2026-04-08）、ag-psd **34.2.3**（2026-11-22）
- p5 2.4.0 の `lib/p5.js` のソースで確認したこと
  - 読み込み時点で `document.readyState === 'complete'` ならすぐに `_globalInit` が動き、`window.setup` か `window.draw` が関数なら `new p5()` する
  - `setup` の完了を待つ（`await context.setup()`）
  - `createCanvas` は既存のレンダラーを `remove()` してから作り直す
  - `draw` は毎フレーム `typeof context.draw === 'function'` で判定している（起動前に `window.draw` を消せば呼ばれない）
- p5 1.11.13 にも `document.readyState === 'complete'` の判定がある（どの経路で使われているかは E2E で確認する）
- ag-psd の `dist/bundle.js` は `window.agPsd` を定義する UMD 形式。Vite からは `import { readPsd, writePsd } from 'ag-psd'` で使える。レイヤーの型には `canvas`・`left`・`top`・`opacity`・`hidden`・`blendMode`・`clipping`・`transparencyProtected` がある
