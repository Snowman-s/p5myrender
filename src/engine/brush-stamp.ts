/** ストローク用 canvas にスタンプを 1 つ置く */
import { context2d, makeCanvas } from '../state/layer';
import type { Stamp } from './stroke';

export type StampPainter = (ctx: CanvasRenderingContext2D, s: Stamp) => void;

export function makeStampPainter(color: string, hardness: number, maxSize: number): StampPainter {
  if (hardness >= 1) {
    return (ctx, s) => {
      ctx.globalAlpha = s.alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    };
  }
  // グラデーションは重いので、描き始めに 1 回だけ作って拡大縮小して使う
  const side = Math.max(2, Math.ceil(maxSize));
  const image = makeCanvas(side, side);
  const g = context2d(image);
  const r = side / 2;
  g.fillStyle = color;
  g.fillRect(0, 0, side, side);
  const fade = g.createRadialGradient(r, r, r * Math.max(0, hardness), r, r, r);
  fade.addColorStop(0, 'rgba(0,0,0,1)');
  fade.addColorStop(1, 'rgba(0,0,0,0)');
  g.globalCompositeOperation = 'destination-in';
  g.fillStyle = fade;
  g.fillRect(0, 0, side, side);
  return (ctx, s) => {
    ctx.globalAlpha = s.alpha;
    ctx.drawImage(image, s.x - s.size / 2, s.y - s.size / 2, s.size, s.size);
    ctx.globalAlpha = 1;
  };
}
