/** 取り消せる操作。画面の部品とショートカットはここを通して状態を変える */
import { drawLayers, CANVAS_BLEND } from '../engine/compositor';
import { clampRect, editRegion, pixelEntry } from '../engine/pixel-entry';
import { makeSelection, Selection } from './selection';
import { createDoc, createFolder, createLayer, MAX_SIDE, nextName, type Doc } from './document';
import type { HistoryEntry, MergeGroup } from './history';
import { context2d, isFolder, makeCanvas, maskTarget, type Folder, type Layer, type LayerNode, type P5Info } from './layer';
import { isInside, leaves, locate, restoreTree, snapshotTree } from './tree';
import { store } from './store';

let currentGroup: MergeGroup | null = null;

export function record(entry: HistoryEntry, group: MergeGroup | null = currentGroup) {
  store.dirty = true;
  store.history.push(entry, group ?? undefined);
}

/**
 * fn の中で記録した操作を、group のまとまりとして記録する(Claude の 1 回の返答の操作を、1 回の取り消しで戻すため)。
 * fn は同期で終わること。待つ間にユーザーがした操作まで、まとまりに入らないようにするため
 */
export function recordingAs<T>(group: MergeGroup, fn: () => T): T {
  const prev = currentGroup;
  currentGroup = group;
  try {
    return fn();
  } finally {
    currentGroup = prev;
  }
}

function changed() {
  store.emit('doc', 'pixels');
}

export function undo() {
  if (store.transforming) return;
  if (store.history.undo()) {
    store.dirty = true;
    changed();
  }
}

export function redo() {
  if (store.transforming) return;
  if (store.history.redo()) {
    store.dirty = true;
    changed();
  }
}

export function newDocument(width: number, height: number, paperColor: string) {
  store.doc = createDoc(width, height, paperColor);
  store.selection = null;
  store.maskEditing = false;
  store.file = null;
  store.history.clear();
  store.dirty = false;
  changed();
}

/** 読み込んだドキュメントに置き換える */
export function openDocument(doc: Doc) {
  store.doc = doc;
  store.selection = null;
  store.maskEditing = false;
  store.history.clear();
  store.dirty = false;
  changed();
}

/** キャンバスの内容を置く位置の基準。0 が左・上、0.5 が中央、1 が右・下 */
export interface Anchor { x: 0 | 0.5 | 1; y: 0 | 0.5 | 1 }

/**
 * ドキュメントの大きさを変える。'canvas' は絵の大きさを変えずに、足りない分は透明にし、はみ出す分は切る。
 * 'scale' は絵ごと拡大縮小する。すべてのレイヤーと、取り消しの対象になる。理由があれば断る
 */
export function resizeDocument(mode: 'canvas' | 'scale', width: number, height: number, anchor: Anchor = { x: 0, y: 0 }): string | null {
  const doc = store.doc;
  width = Math.round(width);
  height = Math.round(height);
  if (!(width >= 1 && height >= 1)) return '幅と高さは 1px 以上にしてください';
  if (width > MAX_SIDE || height > MAX_SIDE) return `1 辺の上限は ${MAX_SIDE}px です`;
  if (width === doc.width && height === doc.height) return '大きさが変わりません';

  const layers = leaves(doc.layers);
  type Images = { canvas: HTMLCanvasElement; mask?: HTMLCanvasElement }[];
  const before = {
    width: doc.width, height: doc.height, selection: store.selection,
    images: layers.map((l): Images[number] => ({ canvas: l.canvas, mask: l.mask })),
  };
  const dx = Math.round((width - doc.width) * anchor.x);
  const dy = Math.round((height - doc.height) * anchor.y);
  const convert = (src: HTMLCanvasElement) => {
    const next = makeCanvas(width, height);
    const ctx = context2d(next);
    if (mode === 'scale') {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, 0, 0, width, height);
    } else {
      ctx.drawImage(src, dx, dy);
    }
    return next;
  };
  // マスクもレイヤーと同じ大きさ・位置にそろえる。広げた分は、あとで描いた絵が隠れないように「見える」にする
  const convertMask = (src: HTMLCanvasElement) => {
    if (mode === 'scale') return convert(src);
    const next = makeCanvas(width, height);
    const ctx = context2d(next);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);
    ctx.clearRect(dx, dy, src.width, src.height);
    ctx.drawImage(src, dx, dy);
    return next;
  };
  const images: Images = before.images.map((b) => ({ canvas: convert(b.canvas), mask: b.mask && convertMask(b.mask) }));
  const apply = (w: number, h: number, list: Images, selection: typeof store.selection) => {
    doc.width = w;
    doc.height = h;
    layers.forEach((l, i) => { l.canvas = list[i].canvas; l.mask = list[i].mask; });
    store.selection = selection;
  };
  apply(width, height, images, null);
  const count = before.images.reduce((n, b) => n + (b.mask ? 2 : 1), 0);
  record({
    label: mode === 'scale' ? '画像の拡大縮小' : 'キャンバスサイズの変更',
    // 変更前と変更後の両方の画像を保持する
    bytes: count * (before.width * before.height + width * height) * 4,
    undo: () => apply(before.width, before.height, before.images, before.selection),
    redo: () => apply(width, height, images, null),
  });
  changed();
  return null;
}

export function selectLayer(id: string) {
  if (store.doc.activeLayerId === id) return;
  store.doc.activeLayerId = id;
  store.maskEditing = false;
  store.emit('doc');
}

/** レイヤーの追加・削除・並べ替えを、並び(フォルダーの中を含む)の入れ替えとして記録する */
function structural(label: string, mutate: (doc: Doc) => void) {
  const doc = store.doc;
  const before = { tree: snapshotTree(doc.layers), active: doc.activeLayerId };
  const beforeLeaves = leaves(doc.layers);
  mutate(doc);
  const after = { tree: snapshotTree(doc.layers), active: doc.activeLayerId };
  const afterLeaves = leaves(doc.layers);
  // 片方にしかないレイヤーの画像は、履歴だけが保持することになる
  const held = [
    ...beforeLeaves.filter((l) => !afterLeaves.includes(l)),
    ...afterLeaves.filter((l) => !beforeLeaves.includes(l)),
  ].reduce((n, l) => n + (l.mask ? 2 : 1), 0);
  const restore = (s: typeof before) => {
    doc.layers = restoreTree(s.tree);
    doc.activeLayerId = s.active;
  };
  record({
    label,
    bytes: held * doc.width * doc.height * 4,
    undo: () => restore(before),
    redo: () => restore(after),
  });
  changed();
}

/** 選択中のレイヤーのすぐ上に入れる。フォルダーを選んでいるときは、そのフォルダーの中の一番上に入れる */
function insertAboveActive(doc: Doc, node: LayerNode) {
  const at = locate(doc.layers, doc.activeLayerId);
  if (at && isFolder(at.node)) {
    at.node.children.push(node);
    at.node.open = true;
  } else if (at) {
    at.siblings.splice(at.index + 1, 0, node);
  } else {
    doc.layers.push(node);
  }
  doc.activeLayerId = node.id;
}

export function addFolder() {
  structural('フォルダー追加', (doc) => insertAboveActive(doc, createFolder(nextName(doc, 'フォルダー'))));
}

/** 選択中の項目を、新しいフォルダーに入れる(フォルダーは元の位置に置く) */
export function wrapInFolder() {
  const id = store.doc.activeLayerId;
  structural('フォルダーに入れる', (doc) => {
    const at = locate(doc.layers, id);
    if (!at) return;
    const folder = createFolder(nextName(doc, 'フォルダー'));
    folder.children = [at.node];
    at.siblings.splice(at.index, 1, folder);
  });
}

export function addRasterLayer() {
  structural('レイヤー追加', (doc) => insertAboveActive(doc, createLayer(doc, nextName(doc, 'レイヤー'))));
}

/** 画像を新規レイヤーとして、選択中のレイヤーの上に左上を合わせて置く(はみ出した分は切れる) */
export function addImageLayer(image: CanvasImageSource) {
  const layer = createLayer(store.doc, nextName(store.doc, '貼り付け'));
  context2d(layer.canvas).drawImage(image, 0, 0);
  structural('貼り付け', (doc) => insertAboveActive(doc, layer));
}

export function newP5Info(code: string): P5Info {
  return {
    code,
    seed: randomSeedValue(),
    randomizeSeed: false,
    version: store.doc.p5DefaultVersion,
    renderedKey: null,
  };
}

export const randomSeedValue = () => Math.floor(Math.random() * 100000);

/** 項目を指定の位置に入れる。選択は変えない */
export function insertNodeAt(label: string, node: LayerNode, dest: Destination) {
  structural(label, (doc) => {
    const target = dest.parent ? dest.parent.children : doc.layers;
    target.splice(Math.max(0, Math.min(target.length, dest.index)), 0, node);
    if (dest.parent) dest.parent.open = true;
  });
}

/** p5 のコードを、取り消せる操作として変える(エディタで打つ変更は、エディタの取り消しで戻す) */
export function setP5Code(layer: Layer, code: string) {
  const p5 = layer.p5!;
  const from = p5.code;
  if (from === code) return;
  p5.code = code;
  record({ label: 'p5 のコードの変更', bytes: 0, undo: () => { p5.code = from; }, redo: () => { p5.code = code; } });
  changed();
}

export function setP5Seed(layer: Layer, seed: number) {
  const p5 = layer.p5!;
  const from = p5.seed;
  if (from === seed) return;
  p5.seed = seed;
  record({ label: 'シード値の変更', bytes: 0, undo: () => { p5.seed = from; }, redo: () => { p5.seed = seed; } });
  changed();
}

export function addP5Layer(code = store.draftCode): Layer {
  const layer = createLayer(store.doc, nextName(store.doc, 'p5'), newP5Info(code));
  structural('p5 レイヤー追加', (doc) => insertAboveActive(doc, layer));
  return layer;
}

function copyNode(doc: Doc, src: LayerNode, name = src.name): LayerNode {
  if (isFolder(src)) {
    const folder = createFolder(name);
    Object.assign(folder, { visible: src.visible, opacity: src.opacity, blend: src.blend, open: src.open });
    folder.children = src.children.map((c) => copyNode(doc, c));
    return folder;
  }
  const copy = createLayer(doc, name, src.p5 && { ...src.p5 });
  context2d(copy.canvas).drawImage(src.canvas, 0, 0);
  if (src.mask) {
    copy.mask = makeCanvas(doc.width, doc.height);
    context2d(copy.mask).drawImage(src.mask, 0, 0);
  }
  Object.assign(copy, {
    visible: src.visible, opacity: src.opacity, blend: src.blend,
    clip: src.clip, lockAlpha: src.lockAlpha,
  });
  return copy;
}

/** 選択中の項目を複製して、すぐ上に置く。フォルダーは中身ごと複製する */
export function duplicateLayer() {
  const id = store.doc.activeLayerId;
  structural('レイヤー複製', (doc) => {
    const at = locate(doc.layers, id);
    if (!at) return;
    const copy = copyNode(doc, at.node, `${at.node.name} のコピー`);
    at.siblings.splice(at.index + 1, 0, copy);
    doc.activeLayerId = copy.id;
  });
}

/** 選択中の項目を削除する(フォルダーは中身ごと)。消したレイヤーを返す。画像のあるレイヤーが 1 つも残らないなら断って null */
export function deleteLayer(): Layer[] | null {
  const at = locate(store.doc.layers, store.doc.activeLayerId);
  if (!at) return null;
  const removed = isFolder(at.node) ? leaves(at.node.children) : [at.node];
  if (leaves(store.doc.layers).length - removed.length < 1) return null;
  structural(isFolder(at.node) ? 'フォルダー削除' : 'レイヤー削除', (doc) => {
    at.siblings.splice(at.index, 1);
    const next = at.siblings[Math.max(0, at.index - 1)] ?? at.parent ?? doc.layers[doc.layers.length - 1];
    doc.activeLayerId = next.id;
  });
  return removed;
}

/** 移動先。parent のフォルダー(null は一番外)の index の位置に入れる。index は、動かす項目を抜く前の並びで数える */
export interface Destination { parent: Folder | null; index: number }

/** 項目を動かす。フォルダーを自分の中に入れるような移動は断る */
export function moveNode(id: string, dest: Destination): boolean {
  const doc = store.doc;
  const at = locate(doc.layers, id);
  if (!at) return false;
  const node = at.node;
  if (dest.parent && (dest.parent === node || (isFolder(node) && isInside(node, dest.parent)))) return false;
  const target = dest.parent ? dest.parent.children : doc.layers;
  let index = Math.max(0, Math.min(target.length, dest.index));
  if (target === at.siblings && index > at.index) index--;
  if (target === at.siblings && index === at.index) return false;
  structural('レイヤー並べ替え', () => {
    at.siblings.splice(at.index, 1);
    target.splice(index, 0, node);
    if (dest.parent) dest.parent.open = true;
  });
  return true;
}

/**
 * 1 つ上(dir = 1)か下(-1)へ動かす。同じフォルダーの中で隣と入れ替え、端ではフォルダーの外に出る。
 * 隣のフォルダーには入らず、フォルダーごと飛び越える
 */
export function stepNode(id: string, dir: 1 | -1): boolean {
  const doc = store.doc;
  const at = locate(doc.layers, id);
  if (!at) return false;
  const next = at.index + dir;
  if (next >= 0 && next < at.siblings.length) {
    return moveNode(id, { parent: at.parent, index: dir > 0 ? next + 1 : next });
  }
  if (!at.parent) return false;
  const outer = locate(doc.layers, at.parent.id)!;
  return moveNode(id, { parent: outer.parent, index: dir > 0 ? outer.index + 1 : outer.index });
}

/** フォルダーの開閉。表示だけの変更なので、取り消しの対象にしない */
export function setFolderOpen(folder: Folder, open: boolean) {
  folder.open = open;
  store.emit('doc');
}

/** マスクを掛けたレイヤーの画像(マスクが無ければ、画像そのもの) */
function maskedImage(layer: Layer): HTMLCanvasElement {
  if (!layer.mask) return layer.canvas;
  const out = makeCanvas(layer.canvas.width, layer.canvas.height);
  const ctx = context2d(out);
  ctx.drawImage(layer.canvas, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(layer.mask, 0, 0);
  return out;
}

/** 下のレイヤーに結合する。できないときは理由を返す */
export function mergeDown(): string | null {
  const upper = store.activeLayer;
  if (!upper) return 'フォルダーは結合できません';
  const pos = locate(store.doc.layers, upper.id)!;
  const at = pos.index;
  const lower = pos.siblings[at - 1];
  if (!lower) return pos.parent ? 'フォルダーの中の一番下のレイヤーです' : '下にレイヤーがありません';
  if (isFolder(lower)) return 'フォルダーには結合できません';
  if (!upper.visible || !lower.visible) return '非表示のレイヤーは結合できません';
  if (lower.clip && !upper.clip) return 'クリッピングされたレイヤーに、クリッピングしていないレイヤーは結合できません';
  structural('下のレイヤーに結合', (doc) => {
    const merged = createLayer(doc, lower.name);
    const ctx = context2d(merged.canvas);
    if (upper.clip && !lower.clip) {
      drawLayers(ctx, [{ ...lower, blend: 'normal' }, upper]);
    } else {
      ctx.globalAlpha = lower.opacity;
      ctx.drawImage(maskedImage(lower), 0, 0);
      ctx.globalAlpha = upper.opacity;
      ctx.globalCompositeOperation = CANVAS_BLEND[upper.blend];
      ctx.drawImage(maskedImage(upper), 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
    Object.assign(merged, { blend: lower.blend, clip: lower.clip, lockAlpha: lower.lockAlpha });
    pos.siblings.splice(at - 1, 2, merged);
    doc.activeLayerId = merged.id;
  });
  return null;
}

type LayerKey = 'name' | 'visible' | 'opacity' | 'clip' | 'blend' | 'lockAlpha';

const SETTING_LABEL: Record<LayerKey, string> = {
  name: '名前の変更', visible: '表示の切り替え', opacity: '不透明度の変更', clip: 'クリッピング',
  blend: '合成モードの変更', lockAlpha: '透明ピクセルのロック',
};

/**
 * レイヤーの設定を変える。スライダーのように途中経過がある場合は、
 * 先に previewLayerSetting で反映し、操作開始時の値を from に渡して確定する。
 */
export function setLayerSetting<T extends LayerNode, K extends LayerKey & keyof T>(layer: T, key: K, value: T[K], from: T[K] = layer[key]) {
  layer[key] = value;
  if (from !== value) {
    record({
      label: SETTING_LABEL[key],
      bytes: 0,
      undo: () => { layer[key] = from; },
      redo: () => { layer[key] = value; },
    });
  }
  changed();
}

export function previewLayerSetting<T extends LayerNode, K extends LayerKey & keyof T>(layer: T, key: K, value: T[K]) {
  layer[key] = value;
  store.emit('pixels');
}

export function setPaper(patch: Partial<Doc['paper']>, from: Doc['paper'] = { ...store.doc.paper }) {
  const doc = store.doc;
  const to = { ...doc.paper, ...patch };
  doc.paper = to;
  if (from.color !== to.color || from.visible !== to.visible) {
    record({
      label: '用紙の変更',
      bytes: 0,
      undo: () => { doc.paper = from; },
      redo: () => { doc.paper = to; },
    });
  }
  changed();
}

export function clearLayer(): boolean {
  const real = store.activeLayer;
  if (!real) return false;
  const layer = store.maskEditing && real.mask ? maskTarget(real) : real;
  if (layer.kind !== 'raster') return false;
  if (layer.lockAlpha) return true;
  const { width, height } = layer.canvas;
  const sel = store.selection;
  const b = sel?.bounds;
  const rect = b ? clampRect(b.x0 - 1, b.y0 - 1, b.x1 + 1, b.y1 + 1, width, height) : { x: 0, y: 0, w: width, h: height };
  if (!rect) return true;
  const ctx = context2d(layer.canvas);
  if (!ctx.getImageData(rect.x, rect.y, rect.w, rect.h).data.some((v) => v !== 0)) return true;
  record(editRegion(layer === real ? (sel ? '選択範囲の消去' : 'レイヤーの消去') : 'マスクの消去', layer, rect, (c) => {
    c.save();
    if (sel) c.clip(sel.path);
    c.clearRect(0, 0, width, height);
    c.restore();
  }));
  changed();
  return true;
}

/** マスクの編集に入る・出る */
export function setMaskEditing(on: boolean) {
  store.maskEditing = on && !!store.activeLayer?.mask;
  store.emit('doc', 'tool');
}

/** 選択中のレイヤーにマスクを足す。選択範囲があれば、その中だけが見えるマスクにする */
export function addMask(): string | null {
  const layer = store.activeLayer;
  if (!layer) return 'フォルダーにはマスクを付けられません';
  if (layer.mask) return 'すでにマスクがあります';
  const { width, height } = store.doc;
  const mask = makeCanvas(width, height);
  const ctx = context2d(mask);
  ctx.fillStyle = '#000000';
  if (store.selection) {
    ctx.fill(store.selection.path);
  } else {
    ctx.fillRect(0, 0, width, height);
  }
  layer.mask = mask;
  store.maskEditing = true;
  record({
    label: 'マスクの追加',
    bytes: width * height * 4,
    undo: () => { layer.mask = undefined; store.maskEditing = false; },
    redo: () => { layer.mask = mask; store.maskEditing = true; },
  });
  changed();
  return null;
}

export function deleteMask(): string | null {
  const layer = store.activeLayer;
  const mask = layer?.mask;
  if (!layer || !mask) return 'マスクがありません';
  layer.mask = undefined;
  store.maskEditing = false;
  record({
    label: 'マスクの削除',
    bytes: mask.width * mask.height * 4,
    undo: () => { layer.mask = mask; },
    redo: () => { layer.mask = undefined; store.maskEditing = false; },
  });
  changed();
  return null;
}

/** マスクをレイヤーの画像に焼き込んで、マスクを無くす */
export function applyMask(): string | null {
  const layer = store.activeLayer;
  const mask = layer?.mask;
  if (!layer || !mask) return 'マスクがありません';
  const { width, height } = layer.canvas;
  const ctx = context2d(layer.canvas);
  const before = ctx.getImageData(0, 0, width, height);
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  ctx.restore();
  const after = ctx.getImageData(0, 0, width, height);
  layer.mask = undefined;
  store.maskEditing = false;
  record({
    label: 'マスクの適用',
    bytes: before.data.byteLength + after.data.byteLength + width * height * 4,
    undo: () => { ctx.putImageData(before, 0, 0); layer.mask = mask; },
    redo: () => { ctx.putImageData(after, 0, 0); layer.mask = undefined; store.maskEditing = false; },
  });
  changed();
  return null;
}

/** 選択範囲を変える。取り消せる */
export function setSelection(next: Selection | null, label = '選択範囲') {
  const prev = store.selection;
  if (prev === next) return;
  store.selection = next;
  // 選択範囲だけの変更は、保存が必要な変更には数えない
  store.history.push({
    label, bytes: 0,
    undo: () => { store.selection = prev; },
    redo: () => { store.selection = next; },
  });
  store.emit('view');
}

export function selectAll() {
  const { width, height } = store.doc;
  setSelection(makeSelection([{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }]), '全選択');
}

export function rasterizeLayer(layer: Layer) {
  const p5 = layer.p5;
  if (!p5) return;
  const toRaster = () => { layer.kind = 'raster'; layer.p5 = undefined; };
  toRaster();
  record({
    label: 'ラスタライズ',
    bytes: 0,
    undo: () => { layer.kind = 'p5'; layer.p5 = p5; },
    redo: toRaster,
  });
  changed();
}

/** 取り消しで戻す p5 の情報。コードも含める(スライダーで書き換えた値を、絵と一緒に戻すため) */
type P5Meta = Pick<P5Info, 'code' | 'seed' | 'renderedKey' | 'lastRun'>;
const p5Meta = (m: P5Info): P5Meta => ({ code: m.code, seed: m.seed, renderedKey: m.renderedKey, lastRun: m.lastRun });

/** 記録しない実行を続けた後で、まとめて 1 回の取り消しで戻す先 */
export interface P5Baseline {
  pixels: ImageData;
  meta: P5Meta;
}

export function captureP5Baseline(layer: Layer): P5Baseline {
  const { width, height } = layer.canvas;
  return { pixels: context2d(layer.canvas).getImageData(0, 0, width, height), meta: p5Meta(layer.p5!) };
}

export interface ApplyP5Options {
  group?: MergeGroup;
  /** false なら履歴に記録しない(スライダーを動かしている間の途中経過と、自動の再実行) */
  record?: boolean;
  /** 記録するとき、取り消しで戻す先。省くと書き込む直前の状態 */
  baseline?: P5Baseline;
}

/** p5 の実行結果をレイヤーに書き込む。画素と、再現に必要なシード値をまとめて取り消せるようにする */
export function applyP5Result(layer: Layer, pixels: ImageData, ran: { seed: number; renderedKey: string; ms: number }, opts: ApplyP5Options = {}) {
  const p5 = layer.p5!;
  const ctx = context2d(layer.canvas);
  const recording = opts.record !== false;
  const base = recording ? (opts.baseline ?? captureP5Baseline(layer)) : null;
  ctx.putImageData(pixels, 0, 0);
  // 毎回ランダムでも同じ絵を再現できるように、使ったシード値をレイヤーに残す
  p5.seed = ran.seed;
  p5.renderedKey = ran.renderedKey;
  p5.lastRun = { ok: true, ms: ran.ms, at: Date.now() };
  if (!base) {
    store.dirty = true;
  } else {
    const { pixels: before, meta: old } = base;
    const after = ctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
    const next = p5Meta(p5);
    const pixel = pixelEntry('p5 実行', layer, 0, 0, before, after);
    record({
      label: pixel.label,
      bytes: pixel.bytes,
      undo: () => { pixel.undo(); Object.assign(p5, old); },
      redo: () => { pixel.redo(); Object.assign(p5, next); },
    }, opts.group);
  }
  changed();
}
