export type BlendMode =
  | 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten'
  | 'colorDodge' | 'colorBurn' | 'add' | 'hardLight' | 'softLight' | 'difference'
  | 'exclusion' | 'hue' | 'saturation' | 'color' | 'luminosity';

export type P5Version = '2.4.0';

export interface P5Info {
  code: string;
  seed: number;
  randomizeSeed: boolean;
  version: P5Version;
  /** 今の画像を作ったときのコードとシード。未実行の変更があるかの判定に使う */
  renderedKey: string | null;
  lastRun?: { ok: boolean; ms: number; at: number };
}

export interface Layer {
  id: string;
  name: string;
  kind: 'raster' | 'p5';
  canvas: HTMLCanvasElement;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  clip: boolean;
  lockAlpha: boolean;
  p5?: P5Info;
}

export function runKey(p5: Pick<P5Info, 'code' | 'seed' | 'version'>): string {
  return `${p5.version}\n${p5.seed}\n${p5.code}`;
}

export function isStale(layer: Layer): boolean {
  return !!layer.p5 && layer.p5.renderedKey !== runKey(layer.p5);
}

export function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

export function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D コンテキストを作れません(メモリ不足の可能性があります)');
  return ctx;
}
