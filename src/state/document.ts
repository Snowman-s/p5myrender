import { makeCanvas, type Folder, type Layer, type LayerNode, type P5Info, type P5Version } from './layer';
import { allNodes } from './tree';

export const MAX_SIDE = 8192;

export interface Doc {
  width: number;
  height: number;
  paper: { color: string; visible: boolean };
  /** 一番外の並び。配列の先頭が一番下。フォルダーの中身は Folder.children に入る */
  layers: LayerNode[];
  /** 選択中の項目(フォルダーのこともある) */
  activeLayerId: string;
  p5DefaultVersion: P5Version;
}

let nextLayerId = 1;

export function createLayer(
  doc: { width: number; height: number },
  name: string,
  p5?: P5Info,
): Layer {
  return {
    id: `L${nextLayerId++}`,
    name,
    kind: p5 ? 'p5' : 'raster',
    canvas: makeCanvas(doc.width, doc.height),
    visible: true,
    opacity: 1,
    blend: 'normal',
    clip: false,
    lockAlpha: false,
    p5,
  };
}

export function createFolder(name: string): Folder {
  return { id: `L${nextLayerId++}`, name, kind: 'folder', children: [], visible: true, opacity: 1, blend: 'passThrough', open: true };
}

export function createDoc(width: number, height: number, paperColor = '#ffffff'): Doc {
  const layer = createLayer({ width, height }, 'レイヤー 1');
  return {
    width,
    height,
    paper: { color: paperColor, visible: true },
    layers: [layer],
    activeLayerId: layer.id,
    p5DefaultVersion: '2.4.0',
  };
}

/** 既存の名前と重ならない「接頭辞 番号」を作る */
export function nextName(doc: Doc, prefix: string): string {
  const used = new Set(allNodes(doc.layers).map((l) => l.name));
  for (let i = 1; ; i++) {
    const name = `${prefix} ${i}`;
    if (!used.has(name)) return name;
  }
}
