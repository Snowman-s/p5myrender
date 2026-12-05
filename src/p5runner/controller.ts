/** レイヤーと p5 ランナーをつなぐ。実行の開始・中断と、結果の反映 */
import { composite } from '../engine/compositor';
import { addP5Layer, applyP5Result, randomSeedValue, type ApplyP5Options } from '../state/actions';
import type { Doc } from '../state/document';
import { context2d, makeCanvas, runKey, type Layer } from '../state/layer';
import { prefs } from '../state/prefs';
import { brushHost } from './brush-host';
import { contains, leaves, treeBelow } from '../state/tree';
import { store } from '../state/store';
import type { LogLevel } from './protocol';
import { runSketch, type RunError, type RunHandle } from './runner';

export type ConsoleLevel = LogLevel | 'system';

export interface RunnerEvents {
  clear(): void;
  log(level: ConsoleLevel, text: string): void;
  /** code はエラーが起きたときのコード。編集後に古い印を出さないために渡す */
  error(layer: Layer, error: RunError, code: string): void;
  clearError(layer: Layer): void;
  /** p5 ブラシのコードのエラー。code はそのときのコード */
  brushError(error: RunError, code: string): void;
  clearBrushError(): void;
  running(): void;
}

const MAX_LOG_LINES = 500;

export type RunOutcome =
  | { status: 'done'; ms: number }
  | { status: 'error'; error: RunError }
  /** 中止された、または実行中にレイヤーやドキュメントが変わって結果を捨てた */
  | { status: 'discarded' };

export interface RunOptions extends ApplyP5Options {
  /** 「実行ごとにランダム」でも今のシード値で実行する(スライダーで値だけを変えて見比べるため) */
  keepSeed?: boolean;
}

/** 下の絵が変わったかの判定に使う、画素の指紋 */
export function fingerprint(buf: ArrayBuffer): number {
  const words = new Uint32Array(buf, 0, buf.byteLength >> 2);
  let hash = 2166136261 ^ words.length;
  for (let i = 0; i < words.length; i++) hash = Math.imul(hash ^ words[i], 16777619);
  return hash >>> 0;
}

/** layer より下に見えている絵の合成(用紙は含めない) */
export function belowPixels(doc: Doc, layer: Layer): ArrayBuffer {
  const canvas = makeCanvas(doc.width, doc.height);
  const ctx = context2d(canvas);
  composite(ctx, treeBelow(doc.layers, layer), null);
  return ctx.getImageData(0, 0, doc.width, doc.height).data.buffer;
}

export class P5Controller {
  private runs = new Map<string, RunHandle>();
  /** 最後に BELOW として渡した絵の指紋。自動の描き直しで、下の絵が変わったかを判定する */
  readonly belowSeen = new WeakMap<Layer, number>();
  events: RunnerEvents = { clear() {}, log() {}, error() {}, clearError() {}, brushError() {}, clearBrushError() {}, running() {} };

  constructor() {
    brushHost.events = {
      log: (level, text) => this.events.log(level, text),
      error: (error, code) => {
        const at = error.line ? ` (${error.line} 行目)` : '';
        this.events.log('error', `p5 ブラシ: ${error.message}${at}`);
        this.events.brushError(error, code);
      },
    };
  }

  isRunning(layerId: string) {
    return this.runs.has(layerId);
  }

  abort(layerId: string) {
    this.runs.get(layerId)?.abort();
    this.runs.delete(layerId);
    this.events.running();
  }

  abortAll() {
    for (const id of [...this.runs.keys()]) this.abort(id);
  }

  async runActive(): Promise<void> {
    // p5 ブラシを選んでいる間、エディタはブラシのコードなので、ブラシを読み込み直す
    if (store.tool === 'p5brush') {
      await this.loadBrush();
      return;
    }
    const active = store.activeLayer;
    await this.run(active?.kind === 'p5' ? active : addP5Layer(store.draftCode));
  }

  /** p5 ブラシのコードを読み込み直し(setup を実行し)、エラーがあれば知らせる */
  async loadBrush(): Promise<boolean> {
    this.events.clear();
    this.events.clearBrushError();
    this.events.log('system', 'p5 ブラシを読み込み');
    const r = await brushHost.load(prefs.p5BrushCode, store.doc.width, store.doc.height, prefs.p5TimeoutSec * 1000, true);
    if (r.ok) this.events.log('system', '準備ができました。キャンバスに描いてください');
    return r.ok;
  }

  /** すべての p5 レイヤーを下から順に再実行する。下のレイヤーの結果が、上のレイヤーの BELOW に反映される */
  async runAll(): Promise<number> {
    const doc = store.doc;
    const targets = leaves(doc.layers).filter((l) => l.kind === 'p5');
    for (const layer of targets) {
      // 実行の途中でドキュメントが差し替わったら、そこで止める
      if (store.doc !== doc) break;
      await this.run(layer);
    }
    return targets.length;
  }

  /** opts.group を渡すと、結果の反映をそのまとまりとして記録する(Claude の操作) */
  async run(layer: Layer, opts: RunOptions = {}): Promise<RunOutcome> {
    const p5 = layer.p5;
    if (!p5) return { status: 'discarded' };
    this.runs.get(layer.id)?.abort();

    const doc = store.doc;
    const code = p5.code;
    // 取り消しで実行前のシード値に戻せるように、反映は成功してから行う
    const seed = p5.randomizeSeed && !opts.keepSeed ? randomSeedValue() : p5.seed;
    const renderedKey = runKey({ code, seed, version: p5.version });

    this.events.clear();
    this.events.clearError(layer);
    this.events.log('system', `${layer.name} を実行 (seed ${seed})`);
    let lines = 0;

    const handle = runSketch({
      code,
      seed,
      doneTimeoutMs: prefs.p5TimeoutSec * 1000,
      docW: doc.width,
      docH: doc.height,
      getBelow: () => {
        const buf = belowPixels(doc, layer);
        this.belowSeen.set(layer, fingerprint(buf));
        return buf;
      },
      onLog: (level, text) => {
        // 大量の出力で画面が固まらないように打ち切る
        lines++;
        if (lines <= MAX_LOG_LINES) this.events.log(level, text);
        else if (lines === MAX_LOG_LINES + 1) this.events.log('system', `出力が ${MAX_LOG_LINES} 行を超えたので省略します`);
      },
    });
    this.runs.set(layer.id, handle);
    this.events.running();

    const result = await handle.result;
    if (this.runs.get(layer.id) !== handle) return { status: 'discarded' };
    this.runs.delete(layer.id);
    this.events.running();
    if (result.status === 'aborted') return { status: 'discarded' };
    // 実行中にレイヤーが消えたり、ラスタライズされたりした場合は結果を捨てる
    if (store.doc !== doc || !contains(doc.layers, layer) || layer.p5 !== p5) return { status: 'discarded' };

    if (result.status === 'done') {
      applyP5Result(layer, result.pixels, { seed, renderedKey, ms: result.ms }, opts);
      this.events.log('system', `完了 (${Math.round(result.ms)} ms)`);
      return { status: 'done', ms: result.ms };
    } else {
      p5.lastRun = { ok: false, ms: 0, at: Date.now() };
      const at = result.error.line ? ` (${result.error.line} 行目)` : '';
      this.events.log('error', `${result.error.message}${at}`);
      this.events.error(layer, result.error, code);
      store.emit('doc');
      return { status: 'error', error: result.error };
    }
  }
}
