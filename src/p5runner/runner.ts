/** 使い捨ての sandbox iframe でユーザーの p5 コードを 1 回実行する */
import { buildBootHtml } from './boot-html';
import { findSketchPosition, prepareSketch, toUserLine } from './prepare';
import type { InitMsg, LogLevel, RunnerMsg } from './protocol';

export const P5_VERSION = '2.4.0';

export type RunRequest = {
  code: string;
  seed: number;
  docW: number;
  docH: number;
  /** コードが BELOW を参照するときだけ呼ばれる */
  getBelow: () => ArrayBuffer;
  onLog: (level: LogLevel, text: string) => void;
  readyTimeoutMs?: number;
  doneTimeoutMs?: number;
};

export type RunError = { message: string; line?: number; col?: number; stack?: string };

export type RunResult =
  | { status: 'done'; pixels: ImageData; ms: number }
  | { status: 'error'; error: RunError }
  | { status: 'aborted' };

export type RunHandle = { result: Promise<RunResult>; abort: () => void };

let nextRunId = 1;

export function p5Url(): string {
  // dev サーバーと Tauri(tauri.localhost)の両方で解決できるように、現在地を基準にする
  return new URL(`/vendor/p5/${P5_VERSION}/p5.min.js`, location.href).href;
}

export function runSketch(req: RunRequest): RunHandle {
  const prepared = prepareSketch(req.code);
  if (!prepared.ok) {
    return {
      result: Promise.resolve({ status: 'error', error: { message: prepared.message, line: prepared.line } }),
      abort: () => {},
    };
  }

  const runId = nextRunId++;
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.dataset.p5runner = String(runId);
  iframe.style.cssText =
    'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;border:0';
  iframe.srcdoc = buildBootHtml();

  let finish!: (r: RunResult) => void;
  const result = new Promise<RunResult>((resolve) => {
    let settled = false;
    let timer = 0;
    const arm = (ms: number, message: string) => {
      clearTimeout(timer);
      timer = window.setTimeout(() => finish({ status: 'error', error: { message } }), ms);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source !== iframe.contentWindow) return;
      const msg = e.data as RunnerMsg;
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'ready') {
        const doneMs = req.doneTimeoutMs ?? 15000;
        let below: ArrayBuffer | null = null;
        try {
          below = prepared.needsBelow ? req.getBelow() : null;
        } catch (err) {
          finish({ status: 'error', error: { message: `BELOW を用意できませんでした: ${err}` } });
          return;
        }
        const init: InitMsg = {
          type: 'init', runId, docW: req.docW, docH: req.docH, seed: req.seed,
          below, code: prepared.code, p5Url: p5Url(),
        };
        arm(doneMs, `時間切れ(${doneMs / 1000} 秒以内に終わりませんでした)`);
        iframe.contentWindow!.postMessage(init, '*', below ? [below] : []);
        return;
      }
      if (msg.runId !== runId) return;
      if (msg.type === 'log') {
        req.onLog(msg.level, msg.text);
      } else if (msg.type === 'done') {
        // ユーザーのコードが偽の done を送っても本体が壊れないように大きさを確かめる
        if (!(msg.buf instanceof ArrayBuffer) || msg.buf.byteLength !== req.docW * req.docH * 4) {
          finish({ status: 'error', error: { message: '実行結果の大きさが不正です' } });
          return;
        }
        const data = new Uint8ClampedArray(msg.buf);
        finish({ status: 'done', pixels: new ImageData(data, req.docW, req.docH), ms: msg.ms });
      } else if (msg.type === 'error') {
        const fromStack = findSketchPosition(msg.stack);
        const fromEvent = msg.file?.endsWith('sketch.js') && msg.line ? { line: msg.line, col: msg.col } : null;
        const pos = fromStack ?? fromEvent;
        finish({
          status: 'error',
          error: {
            message: String(msg.message),
            line: toUserLine(pos?.line, prepared.lineOffset, req.code),
            col: pos?.col,
            stack: msg.stack,
          },
        });
      }
    };
    finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      iframe.remove();
      resolve(r);
    };
    window.addEventListener('message', onMessage);
    arm(req.readyTimeoutMs ?? 5000, '時間切れ(ランナーが起動しませんでした)');
    document.body.appendChild(iframe);
  });

  return { result, abort: () => finish({ status: 'aborted' }) };
}
