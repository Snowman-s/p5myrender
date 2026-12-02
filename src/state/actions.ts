/** 取り消せる操作。画面の部品とショートカットはここを通して状態を変える */
import { drawLayers, CANVAS_BLEND } from '../engine/compositor';
import { clampRect, editRegion, pixelEntry } from '../engine/pixel-entry';
import { makeSelection, Selection } from './selection';
import { createDoc, createLayer, MAX_SIDE, nextName, type Doc } from './document';
import type { HistoryEntry } from './history';
import { context2d, makeCanvas, maskTarget, type Layer, type P5Info } from './layer';
import { store } from './store';

export function record(entry: HistoryEntry) {
  store.dirty = true;
  store.history.push(entry);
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

  const before = { width: doc.width, height: doc.height, canvases: doc.layers.map((l) => l.canvas), selection: store.selection };
  const dx = Math.round((width - doc.width) * anchor.x);
  const dy = Math.round((height - doc.height) * anchor.y);
  const canvases = doc.layers.map((l) => {
    const next = makeCanvas(width, height);
    const ctx = context2d(next);
    if (mode === 'scale') {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(l.canvas, 0, 0, width, height);
    } else {
      ctx.drawImage(l.canvas, dx, dy);
    }
    return next;
  });
  const apply = (w: number, h: number, list: HTMLCanvasElement[], selection: typeof store.selection) => {
    doc.width = w;
    doc.height = h;
    doc.layers.forEach((l, i) => { l.canvas = list[i]; });
    store.selection = selection;
  };
  apply(width, height, canvases, null);
  record({
    label: mode === 'scale' ? '画像の拡大縮小' : 'キャンバスサイズの変更',
    // 変更前と変更後の両方の画像を保持する
    bytes: doc.layers.length * (before.width * before.height + width * height) * 4,
    undo: () => apply(before.width, before.height, before.canvases, before.selection),
    redo: () => apply(width, height, canvases, null),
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

/** レイヤーの追加・削除・並べ替えを、並びの入れ替えとして記録する */
function structural(label: string, mutate: (doc: Doc) => void) {
  const doc = store.doc;
  const before = { layers: [...doc.layers], active: doc.activeLayerId };
  mutate(doc);
  const after = { layers: [...doc.layers], active: doc.activeLayerId };
  // 片方にしかないレイヤーの画像は、履歴だけが保持することになる
  const held = [
    ...before.layers.filter((l) => !after.layers.includes(l)),
    ...after.layers.filter((l) => !before.layers.includes(l)),
  ].length;
  const restore = (s: typeof before) => {
    doc.layers = [...s.layers];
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

function insertAboveActive(doc: Doc, layer: Layer) {
  const at = doc.layers.findIndex((l) => l.id === doc.activeLayerId);
  doc.layers.splice(at + 1, 0, layer);
  doc.activeLayerId = layer.id;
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

export function addP5Layer(code = store.draftCode): Layer {
  const layer = createLayer(store.doc, nextName(store.doc, 'p5'), newP5Info(code));
  structural('p5 レイヤー追加', (doc) => insertAboveActive(doc, layer));
  return layer;
}

export function duplicateLayer() {
  const src = store.activeLayer;
  structural('レイヤー複製', (doc) => {
    const copy = createLayer(doc, `${src.name} のコピー`, src.p5 && { ...src.p5 });
    context2d(copy.canvas).drawImage(src.canvas, 0, 0);
    if (src.mask) {
      copy.mask = makeCanvas(doc.width, doc.height);
      context2d(copy.mask).drawImage(src.mask, 0, 0);
    }
    Object.assign(copy, {
      visible: src.visible, opacity: src.opacity, blend: src.blend,
      clip: src.clip, lockAlpha: src.lockAlpha,
    });
    insertAboveActive(doc, copy);
  });
}

export function deleteLayer() {
  if (store.doc.layers.length <= 1) return false;
  const id = store.activeLayer.id;
  structural('レイヤー削除', (doc) => {
    const at = doc.layers.findIndex((l) => l.id === id);
    doc.layers.splice(at, 1);
    doc.activeLayerId = doc.layers[Math.max(0, at - 1)].id;
  });
  return true;
}

export function moveLayer(id: string, toIndex: number) {
  const from = store.doc.layers.findIndex((l) => l.id === id);
  const to = Math.max(0, Math.min(store.doc.layers.length - 1, toIndex));
  if (from < 0 || from === to) return;
  structural('レイヤー並べ替え', (doc) => {
    const [l] = doc.layers.splice(from, 1);
    doc.layers.splice(to, 0, l);
  });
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
  const at = store.doc.layers.indexOf(upper);
  const lower = store.doc.layers[at - 1];
  if (!lower) return '下にレイヤーがありません';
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
    doc.layers.splice(at - 1, 2, merged);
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
export function setLayerSetting<K extends LayerKey>(layer: Layer, key: K, value: Layer[K], from: Layer[K] = layer[key]) {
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

export function previewLayerSetting<K extends LayerKey>(layer: Layer, key: K, value: Layer[K]) {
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
  store.maskEditing = on && !!store.activeLayer.mask;
  store.emit('doc', 'tool');
}

/** 選択中のレイヤーにマスクを足す。選択範囲があれば、その中だけが見えるマスクにする */
export function addMask(): string | null {
  const layer = store.activeLayer;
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
  const mask = layer.mask;
  if (!mask) return 'マスクがありません';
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
  const mask = layer.mask;
  if (!mask) return 'マスクがありません';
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

/** p5 の実行結果をレイヤーに書き込む。画素と、再現に必要なシード値をまとめて取り消せるようにする */
export function applyP5Result(layer: Layer, pixels: ImageData, ran: { seed: number; renderedKey: string; ms: number }) {
  const p5 = layer.p5!;
  const ctx = context2d(layer.canvas);
  const before = ctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
  ctx.putImageData(pixels, 0, 0);
  const after = ctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
  const meta = (m: P5Info) => ({ seed: m.seed, renderedKey: m.renderedKey, lastRun: m.lastRun });
  const old = meta(p5);
  // 毎回ランダムでも同じ絵を再現できるように、使ったシード値をレイヤーに残す
  p5.seed = ran.seed;
  p5.renderedKey = ran.renderedKey;
  p5.lastRun = { ok: true, ms: ran.ms, at: Date.now() };
  const next = { ...meta(p5), seed: ran.seed };
  const pixel = pixelEntry('p5 実行', layer, 0, 0, before, after);
  record({
    label: pixel.label,
    bytes: pixel.bytes,
    undo: () => { pixel.undo(); Object.assign(p5, old); },
    redo: () => { pixel.redo(); Object.assign(p5, next); },
  });
  changed();
}
