/** 入力点の列を、一定間隔のスタンプ位置に変換する */

export interface StrokePoint { x: number; y: number; pressure: number }

export interface StrokeSettings {
  size: number;
  pressureSize: boolean;
  /** 筆圧 0 のときのサイズ(0..1) */
  minSize: number;
}

export interface Stamp { x: number; y: number; size: number }

export function stampSize(s: StrokeSettings, pressure: number): number {
  if (!s.pressureSize) return s.size;
  return s.size * (s.minSize + (1 - s.minSize) * pressure);
}

export const spacingFor = (size: number) => Math.max(0.5, size * 0.1);

export class StrokeSampler {
  private last: StrokePoint | null = null;
  /** 次のスタンプまでに残っている距離。区間をまたいで持ち越す */
  private remain = 0;

  constructor(private settings: StrokeSettings) {}

  add(p: StrokePoint): Stamp[] {
    const prev = this.last;
    this.last = p;
    if (!prev) {
      const size = stampSize(this.settings, p.pressure);
      this.remain = spacingFor(size);
      return [{ x: p.x, y: p.y, size }];
    }
    const out: Stamp[] = [];
    const length = Math.hypot(p.x - prev.x, p.y - prev.y);
    let at = this.remain;
    while (at <= length && length > 0) {
      const t = at / length;
      const size = stampSize(this.settings, prev.pressure + (p.pressure - prev.pressure) * t);
      out.push({ x: prev.x + (p.x - prev.x) * t, y: prev.y + (p.y - prev.y) * t, size });
      at += spacingFor(size);
    }
    this.remain = at - length;
    return out;
  }
}
