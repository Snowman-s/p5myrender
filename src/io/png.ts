import { composite } from '../engine/compositor';
import type { Doc } from '../state/document';
import { context2d, makeCanvas } from '../state/layer';

export function renderDocument(doc: Doc, includePaper: boolean): HTMLCanvasElement {
  const canvas = makeCanvas(doc.width, doc.height);
  composite(context2d(canvas), doc.layers, includePaper && doc.paper.visible ? doc.paper.color : null);
  return canvas;
}

export function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG を作れませんでした'))), 'image/png'),
  );
}

export async function exportPng(doc: Doc, includePaper: boolean, fileName: string) {
  const canvas = renderDocument(doc, includePaper);
  const blob = await canvasToPng(canvas);
  downloadBlob(blob, fileName);
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  // ダウンロードの開始前に無効にならないように、少し待ってから解放する
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
