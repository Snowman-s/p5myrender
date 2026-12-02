/** 選択範囲の形に切り抜いた画像を作る(範囲の外は透明) */
import { context2d, makeCanvas } from '../state/layer';
import type { Selection } from '../state/selection';

export function cropToSelection(source: HTMLCanvasElement, selection: Selection): HTMLCanvasElement | null {
  const b = selection.bounds;
  const x = Math.max(0, Math.floor(b.x0));
  const y = Math.max(0, Math.floor(b.y0));
  const w = Math.min(source.width, Math.ceil(b.x1)) - x;
  const h = Math.min(source.height, Math.ceil(b.y1)) - y;
  if (w <= 0 || h <= 0) return null;
  const out = makeCanvas(w, h);
  const ctx = context2d(out);
  ctx.translate(-x, -y);
  ctx.clip(selection.path);
  ctx.drawImage(source, 0, 0);
  return out;
}
