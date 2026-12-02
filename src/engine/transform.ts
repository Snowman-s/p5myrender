/** 自由変形(SPEC F-TOOL-11): 選択範囲(なければレイヤー全体)の画素を持ち上げて、移動・拡大縮小・回転する */
import type { HistoryEntry } from '../state/history';
import { context2d, makeCanvas, type Layer } from '../state/layer';
import { Selection } from '../state/selection';
import { pixelEntry } from './pixel-entry';
import type { LayerPreview } from './move-session';
import type { Point } from './view';

/** 持ち上げた画像の変形。center は変形後の中心(ドキュメント座標)、rotation はラジアン */
export interface TransformState {
  cx: number;
  cy: number;
  sx: number;
  sy: number;
  rotation: number;
}

export type HandleIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** ハンドルの位置(画像の中の割合 u, v)。0〜3 が四隅(左上・右上・右下・左下)、4〜7 が辺の中点(上・右・下・左) */
const HANDLES: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]];

/** 画像の中の点(0〜w, 0〜h)を、変形後のドキュメント座標にする */
export function mapPoint(t: TransformState, w: number, h: number, p: Point): Point {
  const x = (p.x - w / 2) * t.sx;
  const y = (p.y - h / 2) * t.sy;
  const cos = Math.cos(t.rotation);
  const sin = Math.sin(t.rotation);
  return { x: t.cx + x * cos - y * sin, y: t.cy + x * sin + y * cos };
}

export function corners(t: TransformState, w: number, h: number): Point[] {
  return [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => mapPoint(t, w, h, { x, y }));
}

export function handlePoint(t: TransformState, w: number, h: number, i: HandleIndex): Point {
  const [u, v] = HANDLES[i];
  return mapPoint(t, w, h, { x: u * w, y: v * h });
}

function insideQuad(q: Point[], p: Point): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (cross !== 0) {
      const s = Math.sign(cross);
      if (sign && s !== sign) return false;
      sign = s;
    }
  }
  return true;
}

export type Grab = { type: 'move' } | { type: 'rotate' } | { type: 'scale'; handle: HandleIndex };

/** 点がどの操作になるか。ハンドル、枠の内側(移動)、それ以外(回転)の順に判定する。tol はドキュメント座標での許容範囲 */
export function hitTest(t: TransformState, w: number, h: number, p: Point, tol: number): Grab {
  for (let i = 0; i < 8; i++) {
    const hp = handlePoint(t, w, h, i as HandleIndex);
    if (Math.hypot(hp.x - p.x, hp.y - p.y) <= tol) return { type: 'scale', handle: i as HandleIndex };
  }
  return insideQuad(corners(t, w, h), p) ? { type: 'move' } : { type: 'rotate' };
}

/**
 * ハンドルを now まで引いたときの変形。反対側の点は動かさない。
 * keepAspect は四隅のときだけ効く。回転していても、画像の向きに沿って伸縮する
 */
export function scaleByHandle(
  start: TransformState, w: number, h: number, handle: HandleIndex, now: Point, keepAspect: boolean,
): TransformState {
  const [u, v] = HANDLES[handle];
  const anchor = mapPoint(start, w, h, { x: (1 - u) * w, y: (1 - v) * h });
  const cos = Math.cos(start.rotation);
  const sin = Math.sin(start.rotation);
  const dx = now.x - anchor.x;
  const dy = now.y - anchor.y;
  // 画像の向きに合わせた座標
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  const spanX = (2 * u - 1) * w;
  const spanY = (2 * v - 1) * h;
  const tiny = 0.01;
  const clamp = (s: number) => (Math.abs(s) < tiny ? (s < 0 ? -tiny : tiny) : s);
  let sx = spanX === 0 ? start.sx : clamp(lx / spanX);
  let sy = spanY === 0 ? start.sy : clamp(ly / spanY);
  if (keepAspect && spanX !== 0 && spanY !== 0) {
    const k = Math.max(Math.abs(sx / start.sx), Math.abs(sy / start.sy));
    sx = Math.sign(sx) * Math.abs(start.sx) * k;
    sy = Math.sign(sy) * Math.abs(start.sy) * k;
  }
  // 反対側の点から、新しい大きさの半分だけ進んだ所が中心
  const hx = (sx * spanX) / 2;
  const hy = (sy * spanY) / 2;
  return { sx, sy, rotation: start.rotation, cx: anchor.x + hx * cos - hy * sin, cy: anchor.y + hx * sin + hy * cos };
}

export function rotateBy(start: TransformState, from: Point, now: Point, snap: boolean): TransformState {
  const a0 = Math.atan2(from.y - start.cy, from.x - start.cx);
  const a1 = Math.atan2(now.y - start.cy, now.x - start.cx);
  let rotation = start.rotation + (a1 - a0);
  if (snap) {
    const step = Math.PI / 12;
    rotation = Math.round(rotation / step) * step;
  }
  return { ...start, rotation };
}

export interface TransformResult {
  entry: HistoryEntry;
  /** 変形後の選択範囲(変形前に選択範囲が無ければ null) */
  selection: Selection | null;
}

/** 変形の枠とハンドルを描く。ドキュメント座標の変換が掛かった状態で呼ぶ。unit は画面の 1px にあたる長さ */
export function drawTransformUi(ctx: CanvasRenderingContext2D, s: TransformSession, unit: number) {
  const quad = s.outline();
  const trace = () => {
    ctx.beginPath();
    quad.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
  };
  ctx.save();
  ctx.lineWidth = unit;
  ctx.strokeStyle = '#ffffff';
  trace();
  ctx.stroke();
  ctx.strokeStyle = '#ed225d';
  ctx.setLineDash([5 * unit, 5 * unit]);
  trace();
  ctx.stroke();
  ctx.setLineDash([]);
  const half = 4 * unit;
  for (const p of s.handles()) {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ed225d';
    ctx.fillRect(p.x - half, p.y - half, half * 2, half * 2);
    ctx.strokeRect(p.x - half, p.y - half, half * 2, half * 2);
  }
  ctx.restore();
}

export class TransformSession implements LayerPreview {
  /** 持ち上げた画像(選択範囲の囲み矩形の大きさ。範囲の外は透明) */
  private readonly source: HTMLCanvasElement;
  private readonly origin: Point;
  private readonly previewCanvas: HTMLCanvasElement;
  state: TransformState;
  private dragging: { grab: Grab; from: Point; start: TransformState } | null = null;

  constructor(readonly layer: Layer, readonly selection: Selection | null) {
    const { width, height } = layer.canvas;
    let x = 0, y = 0, w = width, h = height;
    if (selection) {
      const b = selection.bounds;
      x = Math.max(0, Math.floor(b.x0));
      y = Math.max(0, Math.floor(b.y0));
      w = Math.max(1, Math.min(width, Math.ceil(b.x1)) - x);
      h = Math.max(1, Math.min(height, Math.ceil(b.y1)) - y);
    }
    this.origin = { x, y };
    this.source = makeCanvas(w, h);
    const ctx = context2d(this.source);
    ctx.translate(-x, -y);
    if (selection) ctx.clip(selection.path);
    ctx.drawImage(layer.canvas, 0, 0);
    this.previewCanvas = makeCanvas(width, height);
    this.state = { cx: x + w / 2, cy: y + h / 2, sx: 1, sy: 1, rotation: 0 };
  }

  get width() { return this.source.width; }
  get height() { return this.source.height; }

  get changed() {
    const s = this.state;
    return Math.abs(s.cx - (this.origin.x + this.width / 2)) > 1e-9 || Math.abs(s.cy - (this.origin.y + this.height / 2)) > 1e-9
      || s.sx !== 1 || s.sy !== 1 || s.rotation !== 0;
  }

  /** 枠の四隅(ドキュメント座標) */
  outline(): Point[] {
    return corners(this.state, this.width, this.height);
  }

  handles(): Point[] {
    return Array.from({ length: 8 }, (_, i) => handlePoint(this.state, this.width, this.height, i as HandleIndex));
  }

  grab(p: Point, tol: number): Grab {
    const g = hitTest(this.state, this.width, this.height, p, tol);
    this.dragging = { grab: g, from: p, start: { ...this.state } };
    return g;
  }

  drag(p: Point, shift: boolean) {
    const d = this.dragging;
    if (!d) return;
    const { grab, from, start } = d;
    if (grab.type === 'move') this.state = { ...start, cx: start.cx + p.x - from.x, cy: start.cy + p.y - from.y };
    else if (grab.type === 'rotate') this.state = rotateBy(start, from, p, shift);
    else this.state = scaleByHandle(start, this.width, this.height, grab.handle, p, shift);
  }

  release() {
    this.dragging = null;
  }

  /** 持ち上げた部分を消して、変形した画像を重ねる */
  private render(ctx: CanvasRenderingContext2D) {
    const { width, height } = this.layer.canvas;
    ctx.save();
    if (this.selection) ctx.clip(this.selection.path);
    ctx.clearRect(0, 0, width, height);
    ctx.restore();
    ctx.save();
    const s = this.state;
    ctx.translate(s.cx, s.cy);
    ctx.rotate(s.rotation);
    ctx.scale(s.sx, s.sy);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.source, -this.width / 2, -this.height / 2);
    ctx.restore();
  }

  preview(): HTMLCanvasElement {
    const ctx = context2d(this.previewCanvas);
    ctx.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
    ctx.drawImage(this.layer.canvas, 0, 0);
    this.render(ctx);
    return this.previewCanvas;
  }

  /** レイヤーに書き込む。履歴にはレイヤー全体の変更前と変更後を記録する。動いていなければ null */
  commit(): TransformResult | null {
    if (!this.changed) return null;
    const { width, height } = this.layer.canvas;
    const ctx = context2d(this.layer.canvas);
    const before = ctx.getImageData(0, 0, width, height);
    // 描き込み先と元が同じにならないように、プレビューを作ってから書き戻す
    this.preview();
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(this.previewCanvas, 0, 0);
    const after = ctx.getImageData(0, 0, width, height);
    const selection = this.selection
      ? new Selection(this.selection.points.map((p) => mapPoint(this.state, this.width, this.height, { x: p.x - this.origin.x, y: p.y - this.origin.y })))
      : null;
    return { entry: pixelEntry('自由変形', this.layer, 0, 0, before, after), selection };
  }
}
