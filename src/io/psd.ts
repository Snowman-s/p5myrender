/** PSD の書き出し(SPEC §7.2)。p5 のコードは PSD には残らない(プロジェクトファイルに保存する) */
import { writePsd, type BlendMode as PsdBlend, type Psd } from 'ag-psd';
import type { Doc } from '../state/document';
import { context2d, makeCanvas, type BlendMode } from '../state/layer';
import { downloadBlob, renderDocument } from './png';

/** SPEC §7.1 の表の対応 */
export const PSD_BLEND: Record<BlendMode, PsdBlend> = {
  normal: 'normal', multiply: 'multiply', screen: 'screen', overlay: 'overlay',
  darken: 'darken', lighten: 'lighten', colorDodge: 'color dodge', colorBurn: 'color burn',
  add: 'linear dodge', hardLight: 'hard light', softLight: 'soft light', difference: 'difference',
  exclusion: 'exclusion', hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity',
};

export function buildPsd(doc: Doc): Psd {
  const children: NonNullable<Psd['children']> = [];
  if (doc.paper.visible) {
    const paper = makeCanvas(doc.width, doc.height);
    const ctx = context2d(paper);
    ctx.fillStyle = doc.paper.color;
    ctx.fillRect(0, 0, doc.width, doc.height);
    children.push({ name: '用紙', canvas: paper, left: 0, top: 0 });
  }
  for (const l of doc.layers) {
    children.push({
      name: l.name, canvas: l.canvas, left: 0, top: 0,
      opacity: l.opacity, hidden: !l.visible, blendMode: PSD_BLEND[l.blend],
      clipping: l.clip, transparencyProtected: l.lockAlpha,
    });
  }
  return { width: doc.width, height: doc.height, canvas: renderDocument(doc, true), children };
}

export function serializePsd(doc: Doc): Uint8Array {
  // noBackground: 不透明な一番下のレイヤーを、Photoshop が「背景」に変えないようにする
  return new Uint8Array(writePsd(buildPsd(doc), { trimImageData: true, generateThumbnail: true, noBackground: true }));
}

export function exportPsd(doc: Doc, fileName: string) {
  downloadBlob(new Blob([serializePsd(doc) as BlobPart], { type: 'image/vnd.adobe.photoshop' }), fileName);
}
