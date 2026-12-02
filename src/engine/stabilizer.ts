/** 手ブレ補正(SPEC §6.6): 直近 N 点の平均を、実際に描く位置にする */
import type { StrokePoint } from './stroke';

export const stabilizerWindow = (strength: number) => 1 + Math.floor(Math.max(0, strength) / 4);

export class Stabilizer {
  private readonly size: number;
  private recent: StrokePoint[] = [];

  constructor(strength: number) {
    this.size = stabilizerWindow(strength);
  }

  add(p: StrokePoint): StrokePoint {
    this.recent.push(p);
    if (this.recent.length > this.size) this.recent.shift();
    const n = this.recent.length;
    let x = 0, y = 0, pressure = 0;
    for (const q of this.recent) { x += q.x; y += q.y; pressure += q.pressure; }
    return { x: x / n, y: y / n, pressure: pressure / n };
  }

  /** ペンを離したあとも最後の点を足し続けて、線の端をペンの位置まで追いつかせる */
  finish(): StrokePoint[] {
    const last = this.recent[this.recent.length - 1];
    if (!last || this.size <= 1) return [];
    return Array.from({ length: this.size }, () => this.add(last));
  }
}
