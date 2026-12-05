/**
 * p5 ブラシの 1 本の線: ペンの動きを iframe に送り、返ってきた絵をプレビューに重ね、離したら確定する。
 * 送るのは前の絵が返ってきてから(それまでの動きはまとめて送る)。処理が遅いブラシでも、動きが溜まり続けないようにするため
 */
import type { LayerPreview } from '../engine/move-session';
import { editRegion, paintOperation, type Rect } from '../engine/pixel-entry';
import type { HistoryEntry } from '../state/history';
import { context2d, makeCanvas, type Layer } from '../state/layer';
import type { Selection } from '../state/selection';
import type { BrushHost, LoadResult } from './brush-host';
import type { BrushEvent } from './protocol';
import type { RunError } from './runner';

export type BrushOutcome = { entry: HistoryEntry | null; error: RunError | null };

export class P5BrushStroke implements LayerPreview {
  private readonly stroke: HTMLCanvasElement;
  private readonly previewCanvas: HTMLCanvasElement;
  private queue: BrushEvent[] = [];
  private running: Promise<void> | null = null;
  private error: RunError | null = null;
  private drawn = false;

  constructor(
    readonly layer: Layer,
    private host: BrushHost,
    private loaded: Promise<LoadResult>,
    private erase: boolean,
    private selection: Selection | null,
    /** 新しい絵が届いたとき(表示を描き直す) */
    private onFrame: () => void,
  ) {
    const { width, height } = layer.canvas;
    this.stroke = makeCanvas(width, height);
    this.previewCanvas = makeCanvas(width, height);
  }

  add(events: BrushEvent[]) {
    if (this.error) return;
    this.queue.push(...events);
    void this.kick();
  }

  private kick(): Promise<void> {
    this.running ??= this.loop().finally(() => { this.running = null; });
    return this.running;
  }

  private async loop() {
    const load = await this.loaded;
    if (!load.ok) {
      this.error = load.error;
      return;
    }
    while (this.queue.length && !this.error) {
      const events = this.queue;
      this.queue = [];
      const r = await this.host.send(events);
      if (!r.ok) {
        this.error = r.error;
        return;
      }
      this.draw(r.bitmap);
      this.onFrame();
    }
  }

  private draw(bitmap: ImageBitmap) {
    const ctx = context2d(this.stroke);
    ctx.clearRect(0, 0, this.stroke.width, this.stroke.height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    try {
      // 汚れた絵がレイヤーに混ざると保存や取り消しで画素を読めなくなるので、ここで止める
      ctx.getImageData(0, 0, 1, 1);
      this.drawn = true;
    } catch {
      // この線のキャンバスはもう使わない(汚れは消せないので、線ごとに作り直している)
      this.error = { message: 'ブラシの絵を読み出せません(外部の画像を使っていませんか？)' };
    }
  }

  /** プレビューと確定で同じ重ね方を使い、見た目がずれないようにする */
  private apply(ctx: CanvasRenderingContext2D) {
    const op = paintOperation(this.erase, this.layer.lockAlpha);
    if (!op || this.error || !this.drawn) return;
    ctx.save();
    if (this.selection) ctx.clip(this.selection.path);
    ctx.globalCompositeOperation = op;
    ctx.drawImage(this.stroke, 0, 0);
    ctx.restore();
  }

  preview(): HTMLCanvasElement {
    const ctx = context2d(this.previewCanvas);
    ctx.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
    ctx.drawImage(this.layer.canvas, 0, 0);
    this.apply(ctx);
    return this.previewCanvas;
  }

  /** 最後の動きを送り、返ってきた絵をレイヤーに描き込む。失敗したら何も描かない */
  async finish(end: BrushEvent): Promise<BrushOutcome> {
    this.add([end]);
    // 待っている間に次の動きが足されることはない(ペンを離した後なので)
    while (this.running) await this.running;
    if (this.error) return { entry: null, error: this.error };
    const rect = this.drawn ? opaqueBounds(this.stroke) : null;
    if (!rect || !paintOperation(this.erase, this.layer.lockAlpha)) return { entry: null, error: null };
    return { entry: editRegion('p5 ブラシ', this.layer, rect, (ctx) => this.apply(ctx)), error: null };
  }
}

/** 色のある画素を囲む矩形。履歴に残す範囲を、線の絵がある所だけにする */
export function opaqueBounds(canvas: HTMLCanvasElement): Rect | null {
  const { width: w, height: h } = canvas;
  const px = new Uint32Array(context2d(canvas).getImageData(0, 0, w, h).data.buffer);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let first = -1, last = -1;
    for (let x = 0; x < w; x++) {
      // リトルエンディアンでは上位 8 ビットがアルファ
      if (px[row + x] >>> 24) {
        if (first < 0) first = x;
        last = x;
      }
    }
    if (first < 0) continue;
    if (first < x0) x0 = first;
    if (last > x1) x1 = last;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
