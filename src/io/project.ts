/** プロジェクトファイル(.p5paint)の読み書き(SPEC §8) */
import { unzipSync, zipSync, strFromU8, strToU8, type Zippable } from 'fflate';
import { CANVAS_BLEND } from '../engine/compositor';
import { createFolder, createLayer, MAX_SIDE, type Doc } from '../state/document';
import { context2d, isFolder, makeCanvas, runKey, type BlendMode, type FolderBlend, type Layer, type LayerNode } from '../state/layer';
import { renderDocument } from './png';

const FORMAT = 'p5paint';
/** 1: フォルダー無し / 2: フォルダーあり。フォルダーが無いときは 1 で書き、古い版のアプリでも開けるようにする */
const VERSION = 2;
const THUMBNAIL_SIDE = 512;

interface ManifestFolder {
  id: string;
  name: string;
  kind: 'folder';
  visible: boolean;
  opacity: number;
  blend: FolderBlend;
  open: boolean;
  /** 下から順 */
  children: ManifestNode[];
}

type ManifestNode = ManifestLayer | ManifestFolder;

interface ManifestLayer {
  id: string;
  name: string;
  kind: 'raster' | 'p5';
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  clip: boolean;
  lockAlpha: boolean;
  image: string;
  /** レイヤーマスクの PNG(アルファだけを使う)。マスクが無ければ無い */
  mask?: string;
  p5?: { code: string; seed: number; randomizeSeed: boolean; autoRun?: boolean; version: '2.4.0'; stale?: boolean };
}

interface Manifest {
  format: typeof FORMAT;
  version: number;
  width: number;
  height: number;
  paper: { color: string; visible: boolean };
  p5DefaultVersion: '2.4.0';
  activeLayerId: string;
  layers: ManifestNode[];
}

const toPng = (canvas: HTMLCanvasElement) =>
  new Promise<Uint8Array>((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? b.arrayBuffer().then((x) => resolve(new Uint8Array(x)), reject) : reject(new Error('PNG を作れませんでした'))),
      'image/png',
    ),
  );

export async function serializeProject(doc: Doc): Promise<Uint8Array> {
  const files: Zippable = {};
  let hasFolder = false;
  const write = async (nodes: LayerNode[]): Promise<ManifestNode[]> => {
    const out: ManifestNode[] = [];
    for (const n of nodes) {
      if (isFolder(n)) {
        hasFolder = true;
        out.push({
          id: n.id, name: n.name, kind: 'folder', visible: n.visible, opacity: n.opacity, blend: n.blend, open: n.open,
          children: await write(n.children),
        });
      } else {
        out.push(await writeLayer(n));
      }
    }
    return out;
  };
  const writeLayer = async (l: Layer): Promise<ManifestLayer> => {
    const entry: ManifestLayer = {
      id: l.id, name: l.name, kind: l.kind, visible: l.visible, opacity: l.opacity,
      blend: l.blend, clip: l.clip, lockAlpha: l.lockAlpha, image: `layers/${l.id}.png`,
    };
    if (l.p5) {
      entry.p5 = {
        code: `sketches/${l.id}.js`, seed: l.p5.seed, randomizeSeed: l.p5.randomizeSeed,
        autoRun: !!l.p5.autoRun, version: l.p5.version,
        // 画像が今のコードで作られたものかを残し、読み込み後の「未実行」表示を正しくする
        stale: l.p5.renderedKey !== runKey(l.p5),
      } as ManifestLayer['p5'];
      files[`sketches/${l.id}.js`] = strToU8(l.p5.code);
    }
    // PNG は圧縮済みなので、zip では再圧縮しない
    files[entry.image] = [await toPng(l.canvas), { level: 0 }];
    if (l.mask) {
      entry.mask = `masks/${l.id}.png`;
      files[entry.mask] = [await toPng(l.mask), { level: 0 }];
    }
    return entry;
  };
  const layers = await write(doc.layers);
  const manifest: Manifest = {
    format: FORMAT, version: hasFolder ? VERSION : 1, width: doc.width, height: doc.height,
    paper: doc.paper, p5DefaultVersion: doc.p5DefaultVersion, activeLayerId: doc.activeLayerId, layers,
  };
  files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));

  const full = renderDocument(doc, true);
  const scale = Math.min(1, THUMBNAIL_SIDE / Math.max(doc.width, doc.height));
  const thumb = makeCanvas(Math.max(1, Math.round(doc.width * scale)), Math.max(1, Math.round(doc.height * scale)));
  const ctx = context2d(thumb);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(full, 0, 0, thumb.width, thumb.height);
  files['thumbnail.png'] = [await toPng(thumb), { level: 0 }];
  return zipSync(files);
}

const bad = (why: string) => new Error(`プロジェクトファイルを読み込めません: ${why}`);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** 壊れた値で後の処理が落ちないよう、使う項目だけ確かめて取り出す */
function readManifest(raw: unknown): Manifest {
  if (!isRecord(raw) || raw.format !== FORMAT) throw bad('p5paint のファイルではありません');
  if (typeof raw.version !== 'number' || raw.version > VERSION) {
    throw bad('新しい版のアプリで保存されたファイルです');
  }
  const { width, height } = raw;
  const side = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_SIDE;
  if (!side(width) || !side(height)) throw bad('キャンバスの大きさが正しくありません');
  if (!Array.isArray(raw.layers) || raw.layers.length === 0) throw bad('レイヤーがありません');
  return raw as unknown as Manifest;
}

async function decodeInto(layer: Layer, png: Uint8Array) {
  const bitmap = await createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' }));
  try {
    context2d(layer.canvas).drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
}

export async function parseProject(bytes: Uint8Array): Promise<Doc> {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw bad('zip として開けません');
  }
  if (!files['manifest.json']) throw bad('manifest.json がありません');
  let raw: unknown;
  try {
    raw = JSON.parse(strFromU8(files['manifest.json']));
  } catch {
    throw bad('manifest.json が壊れています');
  }
  const m = readManifest(raw);
  const size = { width: m.width, height: m.height };

  const idMap = new Map<string, string>();
  let leafCount = 0;
  const opacityOf = (v: unknown) => (typeof v === 'number' ? Math.min(1, Math.max(0, v)) : 1);
  const read = async (list: unknown, depth: number): Promise<LayerNode[]> => {
    if (!Array.isArray(list)) throw bad('レイヤーの情報が壊れています');
    // 入れ子が深すぎるファイルで、読み込みが止まらないようにする
    if (depth > 100) throw bad('フォルダーの入れ子が深すぎます');
    const out: LayerNode[] = [];
    for (const ml of list as ManifestNode[]) {
      if (!isRecord(ml)) throw bad('レイヤーの情報が壊れています');
      if (ml.kind === 'folder') {
        const folder = createFolder(String(ml.name ?? 'フォルダー'));
        idMap.set(ml.id, folder.id);
        Object.assign(folder, {
          visible: ml.visible !== false,
          opacity: opacityOf(ml.opacity),
          blend: ml.blend === 'passThrough' || ml.blend in CANVAS_BLEND ? ml.blend : 'passThrough',
          open: ml.open !== false,
          children: await read(ml.children, depth + 1),
        });
        out.push(folder);
      } else {
        out.push(await readLayer(ml));
        leafCount++;
      }
    }
    return out;
  };
  const readLayer = async (ml: ManifestLayer): Promise<Layer> => {
    const png = files[ml.image];
    if (!png) throw bad(`画像 ${String(ml.image)} がありません`);
    const p5Meta = ml.kind === 'p5' ? ml.p5 : undefined;
    let p5;
    if (p5Meta) {
      const code = files[p5Meta.code];
      if (!code) throw bad(`スケッチ ${String(p5Meta.code)} がありません`);
      const info = { code: strFromU8(code), seed: Number(p5Meta.seed) || 0, version: p5Meta.version ?? '2.4.0' };
      p5 = {
        ...info,
        randomizeSeed: !!p5Meta.randomizeSeed,
        autoRun: !!p5Meta.autoRun,
        version: '2.4.0' as const,
        renderedKey: p5Meta.stale ? null : runKey({ ...info, version: '2.4.0' }),
      };
    }
    const layer = createLayer(size, String(ml.name ?? 'レイヤー'), p5);
    // 読み込み後の ID は付け直す。ファイル内の ID と新しく作るレイヤーの ID が衝突しないようにする
    idMap.set(ml.id, layer.id);
    Object.assign(layer, {
      visible: ml.visible !== false,
      opacity: opacityOf(ml.opacity),
      blend: ml.blend in CANVAS_BLEND ? ml.blend : 'normal',
      clip: !!ml.clip,
      lockAlpha: !!ml.lockAlpha,
    });
    try {
      await decodeInto(layer, png);
    } catch {
      throw bad(`画像 ${ml.image} を読めません`);
    }
    if (typeof ml.mask === 'string') {
      const maskPng = files[ml.mask];
      if (!maskPng) throw bad(`マスク ${ml.mask} がありません`);
      layer.mask = makeCanvas(size.width, size.height);
      try {
        await decodeInto({ ...layer, canvas: layer.mask }, maskPng);
      } catch {
        throw bad(`マスク ${ml.mask} を読めません`);
      }
    }
    return layer;
  };
  const layers = await read(m.layers, 0);
  if (leafCount === 0) throw bad('レイヤーがありません');
  const paper = isRecord(m.paper) && typeof m.paper.color === 'string' && /^#[0-9a-f]{6}$/i.test(m.paper.color)
    ? { color: m.paper.color, visible: m.paper.visible !== false }
    : { color: '#ffffff', visible: true };
  return {
    ...size,
    paper,
    layers,
    activeLayerId: idMap.get(m.activeLayerId) ?? layers[layers.length - 1].id,
    p5DefaultVersion: '2.4.0',
  };
}
