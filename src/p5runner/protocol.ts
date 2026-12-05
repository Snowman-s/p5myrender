/** 親(本体)とランナー iframe の間でやり取りするメッセージの型 */

export type InitMsg = {
  type: 'init';
  runId: number;
  docW: number;
  docH: number;
  seed: number;
  below: ArrayBuffer | null;
  code: string;
  p5Url: string;
};

export type ReadyMsg = { type: 'ready' };

export type LogLevel = 'log' | 'info' | 'warn' | 'error';

export type LogMsg = { type: 'log'; runId: number; level: LogLevel; text: string };

export type ErrorMsg = {
  type: 'error';
  runId: number;
  message: string;
  line?: number;
  col?: number;
  file?: string;
  stack?: string;
};

export type DoneMsg = { type: 'done'; runId: number; buf: ArrayBuffer; ms: number };

export type RunnerMsg = ReadyMsg | LogMsg | ErrorMsg | DoneMsg;

/** p5 ブラシ: ペンの 1 点。座標はドキュメント上、time は線の描き始めからの ms */
export type BrushEvent = {
  kind: 'start' | 'move' | 'end';
  x: number;
  y: number;
  pressure: number;
  tiltX: number;
  tiltY: number;
  t: number;
  /** start のときだけ: ブラシのサイズと描画色(0〜255 の RGBA) */
  size?: number;
  color?: [number, number, number, number];
};

export type BrushStrokeMsg = { type: 'stroke'; runId: number; seq: number; events: BrushEvent[] };

export type BrushReadyMsg = { type: 'brushReady'; runId: number };
export type BrushFrameMsg = { type: 'frame'; runId: number; seq: number; bitmap: ImageBitmap };

/** p5 ブラシの iframe から届くメッセージ。エラーには、処理中だった stroke の seq が付くことがある */
export type BrushMsg = ReadyMsg | LogMsg | (ErrorMsg & { seq?: number }) | BrushReadyMsg | BrushFrameMsg;
