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
