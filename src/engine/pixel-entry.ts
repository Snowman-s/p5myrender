import type { HistoryEntry } from '../state/history';
import { context2d, type Layer } from '../state/layer';

export function pixelEntry(
  label: string,
  layer: Layer,
  x: number,
  y: number,
  before: ImageData,
  after: ImageData,
): HistoryEntry {
  return {
    label,
    bytes: before.data.byteLength + after.data.byteLength,
    undo: () => context2d(layer.canvas).putImageData(before, x, y),
    redo: () => context2d(layer.canvas).putImageData(after, x, y),
  };
}

export interface Rect { x: number; y: number; w: number; h: number }

/** 範囲をレイヤーの内側に収める。何も残らなければ null */
export function clampRect(x0: number, y0: number, x1: number, y1: number, width: number, height: number): Rect | null {
  const x = Math.max(0, Math.floor(x0));
  const y = Math.max(0, Math.floor(y0));
  const w = Math.min(width, Math.ceil(x1)) - x;
  const h = Math.min(height, Math.ceil(y1)) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** 範囲の変更前と変更後を取り、履歴の項目にする */
export function editRegion(
  label: string,
  layer: Layer,
  rect: Rect,
  draw: (ctx: CanvasRenderingContext2D) => void,
): HistoryEntry {
  const ctx = context2d(layer.canvas);
  const before = ctx.getImageData(rect.x, rect.y, rect.w, rect.h);
  draw(ctx);
  const after = ctx.getImageData(rect.x, rect.y, rect.w, rect.h);
  return pixelEntry(label, layer, rect.x, rect.y, before, after);
}

/**
 * ペン・塗りつぶしなどが描き込むときの合成方法。
 * 透明ピクセルのロック中は、すでに色のある部分にだけ重ねる。消すことはできない(null)
 */
export function paintOperation(erase: boolean, lockAlpha: boolean): GlobalCompositeOperation | null {
  if (erase) return lockAlpha ? null : 'destination-out';
  return lockAlpha ? 'source-atop' : 'source-over';
}
