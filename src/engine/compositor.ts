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
      draw(ctx, source(base), base.opacity, CANVAS_BLEND[base.blend]);
      continue;
    }
    const [group, tmp] = workCanvases(width, height);
    const g = context2d(group);
    const t = context2d(tmp);
    const baseImage = source(base);
    g.clearRect(0, 0, width, height);
    draw(g, baseImage, base.opacity, 'source-over');
    for (const c of shown) {
      t.clearRect(0, 0, width, height);
      draw(t, source(c), 1, 'source-over');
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
) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  if (paperColor) {
    ctx.fillStyle = paperColor;
    ctx.fillRect(0, 0, width, height);
  }
  drawLayers(ctx, layers, source);
}

/** クリッピングのまとまりの一番下の位置 */
export function groupStart(layers: Layer[], index: number): number {
  let i = index;
  while (i > 0 && layers[i].clip) i--;
  return i;
}
