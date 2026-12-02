/** 塗りつぶしと投げなわ塗りを、レイヤーに描き込んで履歴の項目にする */
import type { HistoryEntry } from '../state/history';
import { context2d, makeCanvas, type Layer, type LayerNode } from '../state/layer';
import { hexToRgb } from '../state/color';
import { polygonBounds, type Selection } from '../state/selection';
import { composite } from './compositor';
import { floodRegion, resizeRegion } from './fill';
import { clampRect, editRegion, paintOperation, type Rect } from './pixel-entry';
import type { Point } from './view';

export interface FillSettings {
  /** 色の誤差(0..255) */
  tolerance: number;
  /** 参照するレイヤー */
  reference: 'layer' | 'all';
  /** 領域の拡大縮小(px) */
  grow: number;
}

export interface Paint {
  color: string;
  alpha: number;
  /** 透明色: 塗る代わりに消す */
  transparent?: boolean;
  selection: Selection | null;
}

/** 参照する画像(編集中のレイヤーだけ、または表示中の全レイヤーの合成。用紙は除く) */
function referencePixels(layer: Layer, layers: LayerNode[], reference: FillSettings['reference']): ImageData {
  const { width, height } = layer.canvas;
  if (reference === 'layer') return context2d(layer.canvas).getImageData(0, 0, width, height);
  const tmp = makeCanvas(width, height);
  composite(context2d(tmp), layers, null);
  return context2d(tmp).getImageData(0, 0, width, height);
}

export function floodFill(
  layer: Layer,
  layers: LayerNode[],
  at: Point,
  settings: FillSettings,
  paint: Paint,
): HistoryEntry | null {
  const { width, height } = layer.canvas;
  const x = Math.floor(at.x), y = Math.floor(at.y);
  if (x < 0 || y < 0 || x >= width || y >= height) return null;
  const op = paintOperation(!!paint.transparent, layer.lockAlpha);
  if (!op) return null;
  const ref = referencePixels(layer, layers, settings.reference);
  const region = resizeRegion(floodRegion(ref.data, width, height, x, y, settings.tolerance), width, height, settings.grow);
  const { rect, mask } = region;
  if (rect.w <= 0 || rect.h <= 0) return null;

  const image = new ImageData(rect.w, rect.h);
  const [r, g, b] = hexToRgb(paint.color);
  let any = false;
  for (let yy = 0; yy < rect.h; yy++) {
    for (let xx = 0; xx < rect.w; xx++) {
      if (!mask[(rect.y + yy) * width + rect.x + xx]) continue;
      const k = (yy * rect.w + xx) * 4;
      image.data[k] = r; image.data[k + 1] = g; image.data[k + 2] = b; image.data[k + 3] = 255;
      any = true;
    }
  }
  if (!any) return null;
  const overlay = makeCanvas(rect.w, rect.h);
  context2d(overlay).putImageData(image, 0, 0);
  return editRegion('塗りつぶし', layer, rect, (ctx) => {
    ctx.save();
    if (paint.selection) ctx.clip(paint.selection.path);
    ctx.globalAlpha = paint.alpha;
    ctx.globalCompositeOperation = op;
    ctx.drawImage(overlay, rect.x, rect.y);
    ctx.restore();
  });
}

/** 投げなわで囲んだ範囲を、メイン色で塗る(erase なら消す) */
export function fillPolygon(
  layer: Layer,
  points: readonly Point[],
  erase: boolean,
  paint: Paint,
): HistoryEntry | null {
  if (points.length < 3) return null;
  // 「消す」操作は全部消し、透明色で塗るときは描画色の A が消す強さになる
  const strength = erase ? 1 : paint.alpha;
  erase = erase || !!paint.transparent;
  const op = paintOperation(erase, layer.lockAlpha);
  if (!op) return null;
  const b = polygonBounds(points);
  const rect: Rect | null = clampRect(b.x0 - 2, b.y0 - 2, b.x1 + 2, b.y1 + 2, layer.canvas.width, layer.canvas.height);
  if (!rect) return null;
  return editRegion(erase ? '投げなわで消去' : '投げなわ塗り', layer, rect, (ctx) => {
    ctx.save();
    if (paint.selection) ctx.clip(paint.selection.path);
    ctx.globalAlpha = strength;
    ctx.globalCompositeOperation = op;
    ctx.fillStyle = paint.color;
    ctx.beginPath();
    points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  });
}
