/** PSD の読み込み(SPEC §7.3): フォルダーの構成を保って、新しいドキュメントにする */
import { readPsd, type Layer as PsdLayer } from 'ag-psd';
import { createFolder, createLayer, MAX_SIDE, type Doc } from '../state/document';
import { context2d, isFolder, makeCanvas, type BlendMode, type FolderBlend, type LayerNode } from '../state/layer';
import { canClip } from '../state/tree';
import { rgbToHex } from '../state/color';
import { PSD_BLEND } from './psd';

const FROM_PSD = new Map<string, BlendMode>(Object.entries(PSD_BLEND).map(([ours, psd]) => [psd, ours as BlendMode]));

export interface PsdImport {
  doc: Doc;
  /** 読み込めなかった部分や、変えた部分の説明 */
  warnings: string[];
}

export function parsePsd(bytes: Uint8Array): PsdImport {
  let psd;
  try {
    psd = readPsd(bytes, { skipThumbnail: true, skipCompositeImageData: true });
  } catch (e) {
    throw new Error(`PSD として読めません(${e instanceof Error ? e.message : e})`);
  }
  if (psd.width > MAX_SIDE || psd.height > MAX_SIDE) {
    throw new Error(`大きすぎます(1 辺の上限は ${MAX_SIDE}px です)`);
  }
  const size = { width: psd.width, height: psd.height };
  const warnings: string[] = [];
  const unsupportedBlends = new Set<string>();
  let leafCount = 0;

  const walk = (children: PsdLayer[]): LayerNode[] => {
    const out: LayerNode[] = [];
    for (const l of children) {
      if (l.children) {
        const folder = createFolder(l.name ?? 'フォルダー');
        const mode = l.blendMode ?? 'pass through';
        let blend: FolderBlend = 'passThrough';
        if (mode !== 'pass through') {
          if (FROM_PSD.has(mode)) blend = FROM_PSD.get(mode)!;
          else {
            unsupportedBlends.add(mode);
            blend = 'normal';
          }
        }
        if (l.mask?.canvas || l.vectorMask) warnings.push(`フォルダー「${l.name}」のマスクは捨てました`);
        Object.assign(folder, {
          visible: !l.hidden,
          opacity: Math.min(1, Math.max(0, l.opacity ?? 1)),
          blend,
          open: l.opened !== false,
          children: walk(l.children),
        });
        out.push(folder);
        continue;
      }
      // 画素の無い普通のレイヤー(何も描いていないレイヤー)は、空のレイヤーとして残す
      if (!l.canvas && (l.adjustment || l.text || l.vectorFill || l.placedLayer)) {
        warnings.push(`「${l.name}」は画像が無いので飛ばしました(調整レイヤーなど)`);
        continue;
      }
      const layer = createLayer(size, l.name ?? 'レイヤー');
      if (l.canvas) context2d(layer.canvas).drawImage(l.canvas, l.left ?? 0, l.top ?? 0);
      const mode = l.blendMode ?? 'normal';
      if (!FROM_PSD.has(mode)) unsupportedBlends.add(mode);
      Object.assign(layer, {
        visible: !l.hidden,
        opacity: Math.min(1, Math.max(0, l.opacity ?? 1)),
        blend: FROM_PSD.get(mode) ?? 'normal',
        // フォルダーの中の一番下や、フォルダーのすぐ上には、クリッピングの相手がいない
        clip: !!l.clipping && canClip(out, out.length),
        lockAlpha: !!l.transparencyProtected,
      });
      if (l.mask?.canvas && !l.mask.disabled) layer.mask = grayToMask(l.mask, size);
      out.push(layer);
      leafCount++;
    }
    return out;
  };
  const layers = walk(psd.children ?? []);
  for (const mode of unsupportedBlends) warnings.push(`合成モード「${mode}」には未対応なので、通常にしました`);

  // 書き出し時に入れる「用紙」は、レイヤーではなく用紙として戻す
  const paper = { color: '#ffffff', visible: false };
  const bottom = layers[0];
  const color = bottom && !isFolder(bottom) && bottom.name === '用紙' ? solidColor(bottom.canvas) : null;
  if (color) {
    layers.shift();
    leafCount--;
    paper.color = color;
    paper.visible = true;
  }
  if (leafCount === 0) {
    layers.push(createLayer(size, 'レイヤー 1'));
    warnings.push('読み込めるレイヤーがありませんでした');
  } else if (layers[0] && !isFolder(layers[0])) {
    layers[0].clip = false;
  }
  return {
    doc: { ...size, paper, layers, activeLayerId: layers[layers.length - 1].id, p5DefaultVersion: '2.4.0' },
    warnings,
  };
}

/** PSD のマスク(白が「見える」の灰色画像。範囲の外は defaultColor)を、アルファのマスクにする */
function grayToMask(
  m: NonNullable<PsdLayer['mask']>,
  size: { width: number; height: number },
): HTMLCanvasElement {
  const out = makeCanvas(size.width, size.height);
  const ctx = context2d(out);
  ctx.fillStyle = '#000000';
  ctx.globalAlpha = (m.defaultColor ?? 0) / 255;
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.globalAlpha = 1;
  const src = m.canvas!;
  const left = m.left ?? 0;
  const top = m.top ?? 0;
  const gray = context2d(src).getImageData(0, 0, src.width, src.height);
  const alpha = ctx.createImageData(src.width, src.height);
  for (let i = 0; i < gray.data.length; i += 4) alpha.data[i + 3] = gray.data[i];
  const piece = makeCanvas(src.width, src.height);
  context2d(piece).putImageData(alpha, 0, 0);
  // 範囲の中は、灰色の濃さで置き換える
  ctx.clearRect(left, top, src.width, src.height);
  ctx.drawImage(piece, left, top);
  return out;
}

/** 全面が 1 色の不透明な画像なら、その色。そうでなければ null */
function solidColor(canvas: HTMLCanvasElement): string | null {
  const { width, height } = canvas;
  const probe = makeCanvas(1, 1);
  const read = (x: number, y: number) => {
    const ctx = context2d(probe);
    ctx.clearRect(0, 0, 1, 1);
    ctx.drawImage(canvas, x, y, 1, 1, 0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  };
  const points: [number, number][] = [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1], [width >> 1, height >> 1]];
  const first = read(...points[0]);
  if (first[3] !== 255) return null;
  return points.every((p) => read(...p).every((v, i) => v === first[i])) ? rgbToHex(first[0], first[1], first[2]) : null;
}
