/** レイヤーの合成(SPEC §6.2) */
import { context2d, makeCanvas, type BlendMode, type Layer } from '../state/layer';

export const CANVAS_BLEND: Record<BlendMode, GlobalCompositeOperation> = {
  normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay',
  darken: 'darken', lighten: 'lighten', colorDodge: 'color-dodge', colorBurn: 'color-burn',
  add: 'lighter', hardLight: 'hard-light', softLight: 'soft-light', difference: 'difference',
  exclusion: 'exclusion', hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity',
};

/** 描画中のプレビューを差し込めるように、レイヤーの画像は関数を通して取得する */
export type LayerSource = (layer: Layer) => HTMLCanvasElement;
const ownCanvas: LayerSource = (l) => l.canvas;
/** マスクも、描画中のプレビューに差し替えられるようにする */
export type MaskSource = (layer: Layer) => HTMLCanvasElement | undefined;
const ownMask: MaskSource = (l) => l.mask;

// マスクを掛けた画像の置き場。ベースとクリップされたレイヤーの両方を同時に持てるように 2 枚用意する
let masked: [HTMLCanvasElement, HTMLCanvasElement] | null = null;

/** レイヤーの画像にマスクを掛けた画像。slot ごとの作業用 canvas を使い回すので、次に同じ slot を使うまでの間だけ有効 */
function withMask(image: HTMLCanvasElement, mask: HTMLCanvasElement | undefined, slot: 0 | 1): HTMLCanvasElement {
  if (!mask) return image;
  const { width, height } = image;
  if (!masked || masked[0].width !== width || masked[0].height !== height) masked = [makeCanvas(width, height), makeCanvas(width, height)];
  const out = masked[slot];
  const ctx = context2d(out);
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  return out;
}

// 作業用 canvas は毎回作らずに使い回す
let work: [HTMLCanvasElement, HTMLCanvasElement] | null = null;

function workCanvases(w: number, h: number) {
  if (!work || work[0].width !== w || work[0].height !== h) work = [makeCanvas(w, h), makeCanvas(w, h)];
  return work;
}

function draw(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  alpha: number,
  op: GlobalCompositeOperation,
) {
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = op;
  ctx.drawImage(img, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

/** 出力先の今の内容の上に、レイヤーを下から重ねる */
export function drawLayers(
  ctx: CanvasRenderingContext2D,
  layers: Layer[],
  source: LayerSource = ownCanvas,
  maskSource: MaskSource = ownMask,
) {
  const { width, height } = ctx.canvas;
  let i = 0;
  while (i < layers.length) {
    const base = layers[i++];
    const clipped: Layer[] = [];
    while (i < layers.length && layers[i].clip) clipped.push(layers[i++]);
    if (!base.visible) continue;
    const shown = clipped.filter((c) => c.visible);
    if (shown.length === 0) {
      draw(ctx, withMask(source(base), maskSource(base), 0), base.opacity, CANVAS_BLEND[base.blend]);
      continue;
    }
    const [group, tmp] = workCanvases(width, height);
    const g = context2d(group);
    const t = context2d(tmp);
    // 中のレイヤーを切り抜く形にも、ベースのマスクを反映する
    const baseImage = withMask(source(base), maskSource(base), 0);
    g.clearRect(0, 0, width, height);
    draw(g, baseImage, base.opacity, 'source-over');
    for (const c of shown) {
      t.clearRect(0, 0, width, height);
      draw(t, withMask(source(c), maskSource(c), 1), 1, 'source-over');
      draw(t, baseImage, 1, 'destination-in');
      draw(g, tmp, c.opacity, CANVAS_BLEND[c.blend]);
    }
    draw(ctx, group, 1, CANVAS_BLEND[base.blend]);
  }
}

/** 出力先を消して、用紙(指定時)とレイヤーを合成する */
export function composite(
  ctx: CanvasRenderingContext2D,
  layers: Layer[],
  paperColor: string | null,
  source: LayerSource = ownCanvas,
  maskSource: MaskSource = ownMask,
) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  if (paperColor) {
    ctx.fillStyle = paperColor;
    ctx.fillRect(0, 0, width, height);
  }
  drawLayers(ctx, layers, source, maskSource);
}

/** クリッピングのまとまりの一番下の位置 */
export function groupStart(layers: Layer[], index: number): number {
  let i = index;
  while (i > 0 && layers[i].clip) i--;
  return i;
}
