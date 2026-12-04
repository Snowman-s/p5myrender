/** Claude に渡す指示と、アプリの状態を添えた本文 */
import { P5_VERSION } from '../p5runner/runner';

/** --resume で続ける会話でも毎回同じものを渡すので、状態によって変わる内容は入れない */
export const SYSTEM_PROMPT = `あなたは「p5 ペイント」というお絵描きアプリに組み込まれたアシスタントです。ユーザーは p5.js ${P5_VERSION} のコードを書いて「p5 レイヤー」の絵を作ります。その相談に乗り、必要ならコードを書いてください。

このアプリでの p5 の動き:
- コードは使い捨ての iframe で 1 回だけ実行され、描いた結果がレイヤーの画像になります。アニメーションはしません
- キャンバスは最初からドキュメントと同じ大きさで作られています。createCanvas は不要です(呼ぶと作り直され、左上に合わせて取り込まれます)。pixelDensity は 1 です
- setup のあとに draw が 1 回だけ呼ばれます。frameCount は 0 のままで、draw の前に座標変換はリセットされません
- function setup を書かずに命令を並べるだけでも動きます(全体が async function setup で包まれます)。let や const で setup を定義すると動きません
- preload はありません。画像などは async function setup の中で await loadImage(...) で読みます
- randomSeed と noiseSeed はレイヤーのシード値で設定済みです。シード値は SEED で読めます
- コードに BELOW と書くと、このレイヤーより下に見えている絵が p5.Image として BELOW に入ります
- 背景を塗らなければ透明になり、下のレイヤーに重なります
- print と console.log はアプリのコンソールに出ます
- p5 2.x と 1.x の違い(preload の廃止、curveVertex が splineVertex になったことなど)に注意してください

アプリの状態を読むツール(p5paint):
- get_document: レイヤーの構成と ID。ほかのツールで ID が要るときは、まずこれを呼びます
- get_canvas: 今の見た目の画像。get_layer_image: 1 枚のレイヤーの画像
- get_layer_code: p5 レイヤーのコード。get_console: 直近の p5 の実行のコンソール
- 絵について聞かれたとき、描いた結果を確かめたいときなど、必要なときだけ使ってください。画像は時間がかかります

返答のしかた:
- ユーザーと同じ言語で、簡潔に答えてください
- コードを示すときは、エディタにそのまま入れて実行できる完全なコードを、\`\`\`js のコードブロック 1 つにまとめてください。アプリには、コードブロックをエディタに入れて実行するボタンがあります
- 上のツールのほかに、ファイルやコマンドは使えません`;

export interface ChatContext {
  docWidth: number;
  docHeight: number;
  /** 選んでいる p5 レイヤーの名前。p5 レイヤーでなければ null(エディタは下書き) */
  layerName: string | null;
  code: string;
  error: { message: string; line?: number } | null;
}

/** 添える状態は会話の途中で変わるので、system prompt ではなく毎回の本文に入れる */
export function buildPrompt(message: string, context: ChatContext | null): string {
  if (!context) return message;
  const target = context.layerName
    ? `選択中の p5 レイヤー「${context.layerName}」のコード`
    : 'エディタの下書き(ラスターレイヤーを選択中。実行すると新しい p5 レイヤーになる)';
  const parts = [
    '<app-context>',
    `ドキュメントの大きさ: ${context.docWidth} × ${context.docHeight} px`,
    `${target}:`,
    '```js',
    context.code,
    '```',
  ];
  if (context.error) {
    parts.push(`前回の実行のエラー${context.error.line ? `(${context.error.line} 行目)` : ''}: ${context.error.message}`);
  }
  parts.push('</app-context>', '', message);
  return parts.join('\n');
}
