/** 選択範囲。ドキュメント座標の多角形で持ち、描画では clip に使う */
import type { Point } from '../engine/view';

export class Selection {
  private cached: Path2D | null = null;

  constructor(readonly points: readonly Point[]) {}

  get path(): Path2D {
    if (!this.cached) {
      const p = new Path2D();
      this.points.forEach((q, i) => (i === 0 ? p.moveTo(q.x, q.y) : p.lineTo(q.x, q.y)));
      p.closePath();
      this.cached = p;
    }
    return this.cached;
  }

  get bounds() {
    return polygonBounds(this.points);
  }
}

export function polygonBounds(points: readonly Point[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return { x0, y0, x1, y1 };
}

export function rectPoints(a: Point, b: Point): Point[] {
  return [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y }];
}

/** 面積の無い選択(クリックだけ、直線だけ)は作らない */
export function makeSelection(points: readonly Point[]): Selection | null {
  if (points.length < 3) return null;
  let area = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    area += p.x * q.y - q.x * p.y;
  });
  return Math.abs(area) / 2 >= 1 ? new Selection(points) : null;
}
