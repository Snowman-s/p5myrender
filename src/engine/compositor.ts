/** レイヤーの合成(SPEC §6.2) */
import { context2d, isFolder, makeCanvas, type BlendMode, type Folder, type Layer, type LayerNode } from '../state/layer';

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

// 作業用 canvas は毎回作らずに使い回す。フォルダーの入れ子で同時に使う数が変わるので、積み上げ式で貸し出す
const buffers: HTMLCanvasElement[] = [];
let used = 0;

/** 空の作業用 canvas を借りる。返すときは used を借りる前の値に戻す */
function take(width: number, height: number): HTMLCanvasElement {
  let c = buffers[used];
  if (!c || c.width !== width || c.height !== height) {
    c = buffers[used] = makeCanvas(width, height);
  } else {
    context2d(c).clearRect(0, 0, width, height);
  }
  used++;
  return c;
}

/** レイヤーの画像にマスクを掛けた画像。マスクがあれば作業用 canvas を 1 枚借りる */
function withMask(image: HTMLCanvasElement, mask: HTMLCanvasElement | undefined): HTMLCanvasElement {
  if (!mask) return image;
  const out = take(image.width, image.height);
  const ctx = context2d(out);
  ctx.drawImage(image, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  return out;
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

interface Sources { source: LayerSource; mask: MaskSource }

function drawNodes(ctx: CanvasRenderingContext2D, nodes: LayerNode[], src: Sources) {
  const { width, height } = ctx.canvas;
  let i = 0;
  while (i < nodes.length) {
    const base = nodes[i++];
    if (isFolder(base)) {
      // フォルダーはクリッピングの土台にしない。すぐ上のクリッピングは、次の周回で普通のレイヤーとして描く
      if (base.visible) drawFolder(ctx, base, src);
      continue;
    }
    const clipped: Layer[] = [];
    for (let n = nodes[i]; n && !isFolder(n) && n.clip; n = nodes[++i]) clipped.push(n);
    if (!base.visible) continue;
    const shown = clipped.filter((c) => c.visible);
    const mark = used;
    try {
      // 中のレイヤーを切り抜く形にも、ベースのマスクを反映する
      const baseImage = withMask(src.source(base), src.mask(base));
      if (shown.length === 0) {
        draw(ctx, baseImage, base.opacity, CANVAS_BLEND[base.blend]);
        continue;
      }
      const group = take(width, height);
      const tmp = take(width, height);
      const g = context2d(group);
      const t = context2d(tmp);
      draw(g, baseImage, base.opacity, 'source-over');
      for (const c of shown) {
        t.clearRect(0, 0, width, height);
        const inner = used;
        draw(t, withMask(src.source(c), src.mask(c)), 1, 'source-over');
        used = inner;
        draw(t, baseImage, 1, 'destination-in');
        draw(g, tmp, c.opacity, CANVAS_BLEND[c.blend]);
      }
      draw(ctx, group, 1, CANVAS_BLEND[base.blend]);
    } finally {
      used = mark;
    }
  }
}

function drawFolder(ctx: CanvasRenderingContext2D, folder: Folder, src: Sources) {
  if (folder.children.length === 0 || folder.opacity <= 0) return;
  const { width, height } = ctx.canvas;
  const mark = used;
  try {
    if (folder.blend !== 'passThrough') {
      // 中だけで合成してから、フォルダーの合成モードで重ねる(中の乗算などは、フォルダーの外の絵に効かない)
      const isolated = take(width, height);
      drawNodes(context2d(isolated), folder.children, src);
      draw(ctx, isolated, folder.opacity, CANVAS_BLEND[folder.blend]);
      return;
    }
    if (folder.opacity >= 1) {
      drawNodes(ctx, folder.children, src);
      return;
    }
    // 通過で不透明度があるときは、外の絵に直接重ねた結果と、重ねる前の絵を不透明度の割合で混ぜる
    const backdrop = take(width, height);
    context2d(backdrop).drawImage(ctx.canvas, 0, 0);
    drawNodes(ctx, folder.children, src);
    const result = take(width, height);
    context2d(result).drawImage(ctx.canvas, 0, 0);
    draw(ctx, result, folder.opacity, 'copy');
    draw(ctx, backdrop, 1 - folder.opacity, 'lighter');
  } finally {
    used = mark;
  }
}

/** 出力先の今の内容の上に、レイヤーを下から重ねる。フォルダーは中身を合成する */
export function drawLayers(
  ctx: CanvasRenderingContext2D,
  layers: LayerNode[],
  source: LayerSource = ownCanvas,
  maskSource: MaskSource = ownMask,
) {
  const mark = used;
  try {
    drawNodes(ctx, layers, { source, mask: maskSource });
  } finally {
    used = mark;
  }
}

/** 出力先を消して、用紙(指定時)とレイヤーを合成する */
export function composite(
  ctx: CanvasRenderingContext2D,
  layers: LayerNode[],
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
export function groupStart(layers: LayerNode[], index: number): number {
  let i = index;
  while (i > 0) {
    const l = layers[i];
    if (isFolder(l) || !l.clip) break;
    i--;
  }
  return i;
}
