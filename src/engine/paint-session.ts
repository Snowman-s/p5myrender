/** 1 本の線を描き始めてから確定するまで(SPEC §6.4) */
import type { HistoryEntry } from '../state/history';
import { context2d, makeCanvas, type Layer } from '../state/layer';
import type { Selection } from '../state/selection';
import { makeStampPainter, type StampPainter } from './brush-stamp';
import { clampRect, editRegion, paintOperation } from './pixel-entry';
import { StrokeSampler, type Stamp, type StrokePoint, type StrokeSettings } from './stroke';

export interface PaintSettings extends StrokeSettings {
  opacity: number;
  hardness: number;
  /** 手ブレ補正の強さ(0..100) */
  stabilizer: number;
}

export class PaintSession {
  private readonly stroke: HTMLCanvasElement;
  private readonly previewCanvas: HTMLCanvasElement;
  private painter: StampPainter;
  private sampler: StrokeSampler;
  private bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };

  private static reused: { stroke: HTMLCanvasElement; preview: HTMLCanvasElement } | null = null;

  constructor(
    readonly layer: Layer,
    private settings: PaintSettings,
    private erase: boolean,
    color: string,
    private selection: Selection | null = null,
  ) {
    const { width, height } = layer.canvas;
    let r = PaintSession.reused;
    if (!r || r.stroke.width !== width || r.stroke.height !== height) {
      r = PaintSession.reused = { stroke: makeCanvas(width, height), preview: makeCanvas(width, height) };
    }
    this.stroke = r.stroke;
    this.previewCanvas = r.preview;
    context2d(this.stroke).clearRect(0, 0, width, height);
    this.painter = makeStampPainter(erase ? '#000000' : color, settings.hardness, settings.size);
    this.sampler = new StrokeSampler(settings);
  }

  add(points: StrokePoint[]) {
    const ctx = context2d(this.stroke);
    for (const p of points) for (const s of this.sampler.add(p)) this.place(ctx, s);
  }

  /** 直線の引き直し。それまでのスタンプを捨てて 2 点を結ぶ */
  setLine(a: StrokePoint, b: StrokePoint) {
    context2d(this.stroke).clearRect(0, 0, this.stroke.width, this.stroke.height);
    this.bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    this.sampler = new StrokeSampler(this.settings);
    this.add([a, b]);
  }

  private place(ctx: CanvasRenderingContext2D, s: Stamp) {
    this.painter(ctx, s);
    const r = s.size / 2;
    const b = this.bounds;
    b.x0 = Math.min(b.x0, s.x - r);
    b.y0 = Math.min(b.y0, s.y - r);
    b.x1 = Math.max(b.x1, s.x + r);
    b.y1 = Math.max(b.y1, s.y + r);
  }

  /** プレビューと確定で同じ重ね方を使い、見た目がずれないようにする */
  private apply(ctx: CanvasRenderingContext2D) {
    const op = paintOperation(this.erase, this.layer.lockAlpha);
    if (!op) return;
    ctx.save();
    if (this.selection) ctx.clip(this.selection.path);
    ctx.globalAlpha = this.settings.opacity;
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

  /** レイヤーに描き込んで履歴の項目を返す。ドキュメントの外だけなら null */
  commit(label: string): HistoryEntry | null {
    const { width, height } = this.layer.canvas;
    const b = this.bounds;
    const rect = clampRect(b.x0 - 2, b.y0 - 2, b.x1 + 2, b.y1 + 2, width, height);
    if (!rect || !paintOperation(this.erase, this.layer.lockAlpha)) return null;
    return editRegion(label, this.layer, rect, (ctx) => this.apply(ctx));
  }
}
