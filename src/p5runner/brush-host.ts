/**
 * p5 ブラシのコードを動かす sandbox iframe(線をまたいで使い続ける)。
 * p5 レイヤーと同じく本体の権限を持たせない。他人が書いたブラシのコードでも、本体の命令や claude を呼べないようにするため
 */
import { buildBootHtml } from './boot-html';
import { BRUSH_WRAPPER_SOURCE } from './brush-wrapper';
import { findSketchPosition, toUserLine } from './prepare';
import type { BrushEvent, BrushMsg, BrushStrokeMsg, ErrorMsg, InitMsg, LogLevel } from './protocol';
import { p5Url, type RunError } from './runner';

export type LoadResult = { ok: true } | { ok: false; error: RunError };
export type FrameResult = { ok: true; bitmap: ImageBitmap } | { ok: false; error: RunError };

/** 1 回のペンの動きの処理を待つ時間。過ぎたら止まらないコードとみなして iframe ごと捨てる */
export const FRAME_TIMEOUT_MS = 3000;
/** 線を描くたびに大量に出力されても画面が固まらないように、読み込みごとの行数を打ち切る */
const MAX_LOG_LINES = 500;

export interface BrushHostEvents {
  log(level: LogLevel | 'system', text: string): void;
  /** 読み込み・線の処理で起きたエラー。code は、そのときのブラシのコード */
  error(error: RunError, code: string): void;
}

let nextRunId = 1;

export class BrushHost {
  private iframe: HTMLIFrameElement | null = null;
  private onMessage: ((e: MessageEvent) => void) | null = null;
  private key = '';
  private code = '';
  private runId = 0;
  private seq = 0;
  private loading: Promise<LoadResult> | null = null;
  private pending = new Map<number, (r: FrameResult) => void>();
  private lines = 0;
  events: BrushHostEvents = { log() {}, error() {} };

  /** 同じコード・大きさで読み込み済みなら、それを使う。force なら読み込み直す */
  load(code: string, docW: number, docH: number, timeoutMs: number, force = false): Promise<LoadResult> {
    const key = `${docW}x${docH}\n${code}`;
    if (!force && this.iframe && this.key === key && this.loading) return this.loading;
    this.kill('ブラシを読み込み直しました');
    this.key = key;
    this.code = code;
    const promise = this.start(code, docW, docH, timeoutMs);
    this.loading = promise;
    void promise.then((r) => {
      if (r.ok || this.loading !== promise) return;
      this.events.error(r.error, code);
      // 失敗したものは使わず、次の線で読み込み直す
      this.kill(r.error.message);
    });
    return promise;
  }

  get loaded() {
    return this.iframe !== null;
  }

  private start(code: string, docW: number, docH: number, timeoutMs: number): Promise<LoadResult> {
    const runId = nextRunId++;
    this.runId = runId;
    this.lines = 0;
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.dataset.p5brush = String(runId);
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;border:0';
    iframe.srcdoc = buildBootHtml(BRUSH_WRAPPER_SOURCE);
    this.iframe = iframe;

    return new Promise<LoadResult>((resolve) => {
      let loaded = false;
      const finishLoad = (r: LoadResult) => {
        if (loaded) return;
        loaded = true;
        clearTimeout(timer);
        resolve(r);
      };
      const timer = window.setTimeout(
        () => finishLoad({ ok: false, error: { message: `時間切れ(ブラシの準備が ${timeoutMs / 1000} 秒以内に終わりませんでした)` } }),
        timeoutMs,
      );
      this.onMessage = (e: MessageEvent) => {
        if (e.source !== iframe.contentWindow) return;
        const msg = e.data as BrushMsg;
        if (!msg || typeof msg.type !== 'string') return;
        if (msg.type === 'ready') {
          const init: InitMsg = { type: 'init', runId, docW, docH, seed: 0, below: null, code, p5Url: p5Url() };
          iframe.contentWindow!.postMessage(init, '*');
          return;
        }
        if (msg.runId !== runId) return;
        if (msg.type === 'log') {
          this.lines++;
          if (this.lines <= MAX_LOG_LINES) this.events.log(msg.level, msg.text);
          else if (this.lines === MAX_LOG_LINES + 1) this.events.log('system', `出力が ${MAX_LOG_LINES} 行を超えたので省略します`);
        } else if (msg.type === 'brushReady') {
          finishLoad({ ok: true });
        } else if (msg.type === 'frame') {
          // ユーザーのコードが偽の frame を送っても本体が壊れないように確かめる
          const ok = msg.bitmap instanceof ImageBitmap;
          this.settle(msg.seq, ok ? { ok: true, bitmap: msg.bitmap } : { ok: false, error: { message: 'ブラシの結果が不正です' } });
        } else if (msg.type === 'error') {
          const error = this.toError(msg);
          if (!loaded) {
            finishLoad({ ok: false, error });
            return;
          }
          this.events.error(error, code);
          // 線の処理の外で起きたエラー(待ち受けていない非同期の処理など)は、待っている線をすべて失敗にする
          const seqs = msg.seq !== undefined && this.pending.has(msg.seq) ? [msg.seq] : [...this.pending.keys()];
          for (const seq of seqs) this.settle(seq, { ok: false, error });
        }
      };
      window.addEventListener('message', this.onMessage);
      document.body.appendChild(iframe);
    });
  }

  private toError(msg: ErrorMsg): RunError {
    const fromStack = findSketchPosition(msg.stack);
    const fromEvent = msg.file?.endsWith('sketch.js') && msg.line ? { line: msg.line, col: msg.col } : null;
    const pos = fromStack ?? fromEvent;
    return { message: String(msg.message), line: toUserLine(pos?.line, 0, this.code), col: pos?.col, stack: msg.stack };
  }

  private settle(seq: number, r: FrameResult) {
    const done = this.pending.get(seq);
    this.pending.delete(seq);
    if (done) done(r);
    else if (r.ok) r.bitmap.close();
  }

  /** ペンの動きを送り、それまでの線の絵を受け取る */
  send(events: BrushEvent[]): Promise<FrameResult> {
    const win = this.iframe?.contentWindow;
    if (!win) return Promise.resolve({ ok: false, error: { message: 'ブラシが読み込まれていません' } });
    const seq = ++this.seq;
    return new Promise<FrameResult>((resolve) => {
      const timer = window.setTimeout(() => {
        const message = `時間切れ(ブラシの処理が ${FRAME_TIMEOUT_MS / 1000} 秒以内に終わりませんでした)`;
        this.events.error({ message }, this.code);
        this.kill(message);
      }, FRAME_TIMEOUT_MS);
      this.pending.set(seq, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      const msg: BrushStrokeMsg = { type: 'stroke', runId: this.runId, seq, events };
      win.postMessage(msg, '*');
    });
  }

  /** iframe を捨てる。待っている線は失敗にする */
  kill(reason = 'ブラシを止めました') {
    for (const seq of [...this.pending.keys()]) this.settle(seq, { ok: false, error: { message: reason } });
    if (this.onMessage) window.removeEventListener('message', this.onMessage);
    this.onMessage = null;
    this.iframe?.remove();
    this.iframe = null;
    this.loading = null;
    this.key = '';
  }
}

export const brushHost = new BrushHost();
