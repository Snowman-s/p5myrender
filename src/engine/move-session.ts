/** レイヤー移動(SPEC §6.8): ドラッグ中はずらしたプレビュー、離したら確定する */
import type { HistoryEntry } from '../state/history';
import { context2d, makeCanvas, type Layer } from '../state/layer';
import { pixelEntry } from './pixel-entry';

/** 合成に差し込む、ドラッグ中のレイヤーの見た目 */
export interface LayerPreview {
  readonly layer: Layer;
  preview(): HTMLCanvasElement;
}

export class MoveSession implements LayerPreview {
  private dx = 0;
  private dy = 0;
  private readonly canvas: HTMLCanvasElement;

  constructor(readonly layer: Layer) {
    this.canvas = makeCanvas(layer.canvas.width, layer.canvas.height);
  }

  /** 整数 px に丸めてずらす */
  setOffset(dx: number, dy: number) {
    this.dx = Math.round(dx);
    this.dy = Math.round(dy);
  }

  get moved() {
    return this.dx !== 0 || this.dy !== 0;
  }

  preview(): HTMLCanvasElement {
    const ctx = context2d(this.canvas);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.layer.canvas, this.dx, this.dy);
    return this.canvas;
  }

  /** はみ出した部分は失われる。履歴にはレイヤー全体の変更前と変更後を記録する */
  commit(): HistoryEntry | null {
    if (!this.moved) return null;
    const { width, height } = this.layer.canvas;
    const ctx = context2d(this.layer.canvas);
    const before = ctx.getImageData(0, 0, width, height);
    this.preview();
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(this.canvas, 0, 0);
    const after = ctx.getImageData(0, 0, width, height);
    return pixelEntry('レイヤー移動', this.layer, 0, 0, before, after);
  }
}
