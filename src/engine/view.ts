/** 表示の座標変換: 画面 = 平行移動 · 回転 · 拡大(左右反転込み) · ドキュメント */

export const MIN_ZOOM = 0.01;
export const MAX_ZOOM = 32;

export interface View {
  /** ドキュメントの原点が来る画面上の位置(CSS px) */
  panX: number;
  panY: number;
  zoom: number;
  /** ラジアン */
  rotation: number;
  flip: boolean;
}

export interface Point { x: number; y: number }

/** [a, b, c, d, e, f] は CanvasRenderingContext2D.setTransform の並び */
export type Matrix = [number, number, number, number, number, number];

export const initialView = (): View => ({ panX: 0, panY: 0, zoom: 1, rotation: 0, flip: false });

export function viewMatrix(v: View): Matrix {
  const cos = Math.cos(v.rotation);
  const sin = Math.sin(v.rotation);
  const sx = v.flip ? -v.zoom : v.zoom;
  const sy = v.zoom;
  return [cos * sx, sin * sx, -sin * sy, cos * sy, v.panX, v.panY];
}

export function docToScreen(v: View, p: Point): Point {
  const [a, b, c, d, e, f] = viewMatrix(v);
  return { x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f };
}

export function screenToDoc(v: View, p: Point): Point {
  const [a, b, c, d, e, f] = viewMatrix(v);
  const det = a * d - b * c;
  const x = p.x - e;
  const y = p.y - f;
  return { x: (d * x - c * y) / det, y: (a * y - b * x) / det };
}

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** 指定したドキュメント上の点が画面上の指定位置に来るように平行移動する */
function pin(v: View, docPoint: Point, screenPoint: Point): View {
  const now = docToScreen(v, docPoint);
  return { ...v, panX: v.panX + screenPoint.x - now.x, panY: v.panY + screenPoint.y - now.y };
}

export function zoomAt(v: View, center: Point, zoom: number): View {
  return pin({ ...v, zoom: clampZoom(zoom) }, screenToDoc(v, center), center);
}

export function rotateAt(v: View, center: Point, rotation: number): View {
  return pin({ ...v, rotation }, screenToDoc(v, center), center);
}

/** 画面の縦の軸で鏡写しにする。回転も反対向きになる */
export function flipAt(v: View, center: Point): View {
  return pin({ ...v, flip: !v.flip, rotation: -v.rotation }, screenToDoc(v, center), center);
}

export function centerView(v: View, docW: number, docH: number, viewW: number, viewH: number): View {
  return pin(v, { x: docW / 2, y: docH / 2 }, { x: viewW / 2, y: viewH / 2 });
}

/** 回転と反転を保ったまま、全体が収まる大きさにする */
export function fitView(v: View, docW: number, docH: number, viewW: number, viewH: number, margin = 24): View {
  const cos = Math.abs(Math.cos(v.rotation));
  const sin = Math.abs(Math.sin(v.rotation));
  const w = docW * cos + docH * sin;
  const h = docW * sin + docH * cos;
  const zoom = clampZoom(Math.min((viewW - margin * 2) / w, (viewH - margin * 2) / h));
  return centerView({ ...v, zoom }, docW, docH, viewW, viewH);
}
