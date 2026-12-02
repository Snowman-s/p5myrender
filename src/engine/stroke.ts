/** 入力点の列を、一定間隔のスタンプ位置に変換する */

export interface StrokePoint { x: number; y: number; pressure: number }

export interface StrokeSettings {
  size: number;
  pressureSize: boolean;
  /** 筆圧 0 のときのサイズ(0..1) */
  minSize: number;
  /** 1 回のスタンプの濃さ(0..1)。省略時は 1 */
  density?: number;
  /** 筆圧を、スタンプの濃さにも反映する */
  pressureOpacity?: boolean;
  /** スタンプの間隔をサイズの何倍にするか。省略時は 0.1 */
  spacing?: number;
}

export interface Stamp { x: number; y: number; size: number; alpha: number }

export function stampSize(s: StrokeSettings, pressure: number): number {
  if (!s.pressureSize) return s.size;
  return s.size * (s.minSize + (1 - s.minSize) * pressure);
}

export const spacingFor = (size: number, ratio = 0.1) => Math.max(0.5, size * ratio);

export function stampAlpha(s: StrokeSettings, pressure: number): number {
  return (s.density ?? 1) * (s.pressureOpacity ? pressure : 1);
}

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
      this.remain = spacingFor(size, this.settings.spacing);
      return [{ x: p.x, y: p.y, size, alpha: stampAlpha(this.settings, p.pressure) }];
    }
    const out: Stamp[] = [];
    const length = Math.hypot(p.x - prev.x, p.y - prev.y);
    let at = this.remain;
    while (at <= length && length > 0) {
      const t = at / length;
      const pressure = prev.pressure + (p.pressure - prev.pressure) * t;
      const size = stampSize(this.settings, pressure);
      out.push({ x: prev.x + (p.x - prev.x) * t, y: prev.y + (p.y - prev.y) * t, size, alpha: stampAlpha(this.settings, pressure) });
      at += spacingFor(size, this.settings.spacing);
    }
    this.remain = at - length;
    return out;
  }
}
