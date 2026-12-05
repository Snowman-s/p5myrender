/** Claude が MCP で呼ぶツール。デスクトップ版では Rust の MCP サーバーから依頼が届く */
import { renderDocument } from '../io/png';
import type { RunOutcome } from '../p5runner/controller';
import * as actions from '../state/actions';
import { createFolder, createLayer, nextName } from '../state/document';
import type { MergeGroup } from '../state/history';
import { isFolder, isStale, makeCanvas, context2d, type BlendMode, type Layer, type LayerNode } from '../state/layer';
import { store } from '../state/store';
import { canClip, locate } from '../state/tree';
import type { Commands } from '../ui/commands';

export interface ToolContent {
  type: 'text' | 'image';
  text?: string;
  data?: string;
  mimeType?: string;
}
export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
}

export interface ToolDeps {
  consoleLines(): string[];
  commands: Commands;
}

/** ツールに渡すもの。group は、書き込みの操作を 1 回の取り消しでまとめて戻すための単位 */
interface ToolCtx {
  deps: ToolDeps;
  note: (text: string) => void;
  group: MergeGroup;
}

interface Tool {
  name: string;
  description: string;
  inputSchema: object;
  /** アプリの状態を変えるか。操作を許可していないときは一覧に出さず、呼ばれても断る */
  write: boolean;
  run(args: Record<string, unknown>, ctx: ToolCtx): Promise<ToolResult> | ToolResult;
}

/** ツールの中で投げると、Claude にエラーとして返す */
export class ToolError extends Error {}

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const json = (v: unknown): ToolResult => text(JSON.stringify(v, null, 1));

const DEFAULT_MAX = 1024;
const LIMIT_MAX = 2048;

function maxSizeArg(args: Record<string, unknown>): number {
  const v = args.max_size;
  if (v === undefined) return DEFAULT_MAX;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ToolError('max_size は数で指定してください');
  return Math.max(16, Math.min(LIMIT_MAX, Math.round(v)));
}

function findNode(args: Record<string, unknown>, key = 'layer_id'): LayerNode {
  const id = args[key];
  if (typeof id !== 'string') throw new ToolError(`${key} を文字列で指定してください`);
  const found = locate(store.doc.layers, id);
  if (!found) throw new ToolError(`ID が ${id} の項目はありません。get_document で ID を確かめてください`);
  return found.node;
}

function findLayer(args: Record<string, unknown>, key = 'layer_id'): Layer {
  const node = findNode(args, key);
  if (isFolder(node)) throw new ToolError(`「${node.name}」はフォルダーです。中のレイヤーを指定してください`);
  return node;
}

/** 透明な所が分かるように、市松模様の上に置く */
function checker(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const size = Math.max(8, Math.round(Math.max(w, h) / 64));
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#d0d0d0';
  for (let y = 0; y < h; y += size) for (let x = (y / size) % 2 ? size : 0; x < w; x += size * 2) ctx.fillRect(x, y, size, size);
}

/** 長いほうの辺が maxSize に収まるように縮めて、PNG にする(拡大はしない) */
export function imageContent(source: HTMLCanvasElement, maxSize: number, transparentAsChecker: boolean): ToolContent {
  const scale = Math.min(1, maxSize / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const out = makeCanvas(w, h);
  const ctx = context2d(out);
  if (transparentAsChecker) checker(ctx, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  return { type: 'image', data: out.toDataURL('image/png').slice('data:image/png;base64,'.length), mimeType: 'image/png' };
}

/** レイヤーパネルと同じく、上にあるものから並べる */
function describe(nodes: LayerNode[]): unknown[] {
  return [...nodes].reverse().map((n) => {
    const common = { id: n.id, name: n.name, visible: n.visible, opacity: Math.round(n.opacity * 100) / 100, blend: n.blend };
    if (isFolder(n)) return { ...common, kind: 'folder', open: n.open, children: describe(n.children) };
    return {
      ...common,
      kind: n.kind,
      ...(n.clip ? { clipping: true } : {}),
      ...(n.lockAlpha ? { lockAlpha: true } : {}),
      ...(n.mask ? { mask: true } : {}),
      ...(n.p5 ? { p5: { seed: n.p5.seed, randomizeSeed: n.p5.randomizeSeed, changedSinceRun: isStale(n), lastRunOk: n.p5.lastRun?.ok ?? null } } : {}),
    };
  });
}

const layerIdSchema = { type: 'string', description: 'get_document で得たレイヤーの ID' };
const maxSizeSchema = { type: 'number', description: `画像の長いほうの辺の上限(px)。既定 ${DEFAULT_MAX}、最大 ${LIMIT_MAX}` };

const nodeIdSchema = { type: 'string', description: 'get_document で得た項目(レイヤーかフォルダー)の ID' };
const placementSchema = {
  target_id: { type: 'string', description: '基準にする項目の ID。省略すると選択中の項目' },
  placement: { type: 'string', enum: ['above', 'below', 'inside'], description: '基準の上・下、または基準のフォルダーの中の一番上。既定 above' },
};
const runSchema = { type: 'boolean', description: '続けて実行するか。既定 true' };

const BLENDS: BlendMode[] = [
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'colorDodge', 'colorBurn', 'add',
  'hardLight', 'softLight', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity',
];

function str(args: Record<string, unknown>, key: string, required = true): string | undefined {
  const v = args[key];
  if (v === undefined && !required) return undefined;
  if (typeof v !== 'string') throw new ToolError(`${key} を文字列で指定してください`);
  return v;
}

function nameArg(args: Record<string, unknown>, fallback: string): string {
  const name = str(args, 'name', false)?.trim();
  return name || fallback;
}

/** 書き込みの前に、ユーザーの操作とぶつからないか確かめる */
function guardWrite(deps: ToolDeps) {
  if (deps.commands.transforming) throw new ToolError('ユーザーが自由変形の途中です。確定するまで操作できません');
}

/** target_id と placement から、入れる位置を決める */
function destination(args: Record<string, unknown>): actions.Destination {
  const targetId = str(args, 'target_id', false) ?? store.activeNode.id;
  const at = locate(store.doc.layers, targetId);
  if (!at) throw new ToolError(`ID が ${targetId} の項目はありません。get_document で ID を確かめてください`);
  const placement = args.placement ?? 'above';
  if (placement === 'above') return { parent: at.parent, index: at.index + 1 };
  if (placement === 'below') return { parent: at.parent, index: at.index };
  if (placement === 'inside') {
    if (!isFolder(at.node)) throw new ToolError(`「${at.node.name}」はフォルダーではないので、中に入れられません`);
    return { parent: at.node, index: at.node.children.length };
  }
  throw new ToolError('placement は above、below、inside のどれかです');
}

const where = (args: Record<string, unknown>) => {
  const id = (args.target_id as string | undefined) ?? store.activeNode.id;
  const name = locate(store.doc.layers, id)?.node.name ?? '';
  return { above: `「${name}」の上`, below: `「${name}」の下`, inside: `「${name}」の中` }[(args.placement as 'above') ?? 'above'];
};

/** 選択中の項目に働く操作を、対象を選んでから行い、終わったら元の選択に戻す */
function withSelected<T>(id: string, fn: () => T): T {
  const prev = store.doc.activeLayerId;
  actions.selectLayer(id);
  try {
    return fn();
  } finally {
    if (store.doc.activeLayerId !== prev && locate(store.doc.layers, prev)) actions.selectLayer(prev);
  }
}

function p5Layer(args: Record<string, unknown>): Layer {
  const layer = findLayer(args);
  if (!layer.p5) throw new ToolError(`「${layer.name}」は p5 レイヤーではありません`);
  return layer;
}

/** 実行して、結果とコンソールを返す */
async function runAndReport(layer: Layer, ctx: ToolCtx, prefix = ''): Promise<ToolResult> {
  ctx.note(`「${layer.name}」を実行しています`);
  const outcome: RunOutcome = await ctx.deps.commands.p5.run(layer, { group: ctx.group });
  const status = { done: '完了', error: 'エラー', discarded: '中止' }[outcome.status];
  ctx.note(`「${layer.name}」の実行: ${status}`);
  const report = {
    status: outcome.status,
    ...(outcome.status === 'done' ? { ms: Math.round(outcome.ms) } : {}),
    ...(outcome.status === 'error' ? { error: outcome.error.message, line: outcome.error.line ?? null } : {}),
    console: ctx.deps.consoleLines(),
    hint: outcome.status === 'done' ? '結果は get_canvas か get_layer_image で見られます' : undefined,
  };
  return { content: [{ type: 'text', text: prefix + JSON.stringify(report, null, 1) }], isError: outcome.status !== 'done' };
}

const WRITE_TOOLS: Tool[] = [
  {
    name: 'select_node',
    description: '項目を選択します(レイヤーパネルで選ぶのと同じ)。取り消しの対象ではありません。',
    inputSchema: { type: 'object', properties: { node_id: nodeIdSchema }, required: ['node_id'] },
    write: true,
    run(args, { note }) {
      const node = findNode(args, 'node_id');
      actions.selectLayer(node.id);
      note(`「${node.name}」を選択`);
      return text('選択しました');
    },
  },
  {
    name: 'rename_node',
    description: 'レイヤーかフォルダーの名前を変えます。',
    inputSchema: { type: 'object', properties: { node_id: nodeIdSchema, name: { type: 'string' } }, required: ['node_id', 'name'] },
    write: true,
    run(args, { deps, note, group }) {
      guardWrite(deps);
      const node = findNode(args, 'node_id');
      const name = str(args, 'name')!.trim();
      if (!name) throw new ToolError('名前が空です');
      const old = node.name;
      actions.recordingAs(group, () => actions.setLayerSetting(node, 'name', name));
      note(`「${old}」の名前を「${name}」に変更`);
      return text('変更しました');
    },
  },
  {
    name: 'set_node_props',
    description: '表示・不透明度・合成モード・クリッピング・透明ピクセルのロックを変えます。指定した項目だけ変えます。クリッピングとロックはレイヤーだけ、合成モードの passThrough(通過)はフォルダーだけです。',
    inputSchema: {
      type: 'object',
      properties: {
        node_id: nodeIdSchema,
        visible: { type: 'boolean' },
        opacity: { type: 'number', description: '0〜1' },
        blend: { type: 'string', enum: [...BLENDS, 'passThrough'] },
        clipping: { type: 'boolean', description: 'すぐ下のレイヤーでクリッピングする' },
        lock_alpha: { type: 'boolean' },
      },
      required: ['node_id'],
    },
    write: true,
    run(args, { deps, note, group }) {
      guardWrite(deps);
      const node = findNode(args, 'node_id');
      const done: string[] = [];
      // 一部だけ変えて失敗しないように、先に全部確かめる
      if (args.visible !== undefined && typeof args.visible !== 'boolean') throw new ToolError('visible は true か false です');
      if (args.opacity !== undefined && (typeof args.opacity !== 'number' || !(args.opacity >= 0 && args.opacity <= 1))) throw new ToolError('opacity は 0〜1 の数です');
      if (args.blend !== undefined) {
        const ok = isFolder(node) ? [...BLENDS, 'passThrough'] : BLENDS;
        if (!ok.includes(args.blend as BlendMode)) throw new ToolError(`blend は ${ok.join(', ')} のどれかです`);
      }
      if ((args.clipping !== undefined || args.lock_alpha !== undefined) && isFolder(node)) throw new ToolError('フォルダーにはクリッピングとロックはありません');
      if (args.clipping === true && !isFolder(node)) {
        const at = locate(store.doc.layers, node.id)!;
        if (!canClip(at.siblings, at.index)) throw new ToolError('すぐ下に同じフォルダーの中のレイヤーが無いので、クリッピングできません');
      }
      actions.recordingAs(group, () => {
        if (typeof args.visible === 'boolean') { actions.setLayerSetting(node, 'visible', args.visible); done.push(args.visible ? '表示' : '非表示'); }
        if (typeof args.opacity === 'number') { actions.setLayerSetting(node, 'opacity', args.opacity); done.push(`不透明度 ${Math.round(args.opacity * 100)}%`); }
        if (typeof args.blend === 'string') { actions.setLayerSetting(node as any, 'blend', args.blend); done.push(`合成モード ${args.blend}`); }
        if (!isFolder(node) && typeof args.clipping === 'boolean') { actions.setLayerSetting(node, 'clip', args.clipping); done.push(args.clipping ? 'クリッピング' : 'クリッピング解除'); }
        if (!isFolder(node) && typeof args.lock_alpha === 'boolean') { actions.setLayerSetting(node, 'lockAlpha', args.lock_alpha); done.push(args.lock_alpha ? 'ロック' : 'ロック解除'); }
      });
      if (!done.length) throw new ToolError('変える項目を指定してください');
      note(`「${node.name}」: ${done.join('、')}`);
      return text('変更しました');
    },
  },
  {
    name: 'move_node',
    description: '項目を、基準の項目の上・下、または基準のフォルダーの中の一番上へ動かします。フォルダーは中身ごと動きます。',
    inputSchema: {
      type: 'object',
      properties: { node_id: nodeIdSchema, ...placementSchema, target_id: { type: 'string', description: '基準にする項目の ID' } },
      required: ['node_id', 'target_id'],
    },
    write: true,
    run(args, { deps, note, group }) {
      guardWrite(deps);
      const node = findNode(args, 'node_id');
      if (str(args, 'target_id') === node.id) throw new ToolError('自分自身を基準にはできません');
      const dest = destination(args);
      const label = where(args);
      const moved = actions.recordingAs(group, () => actions.moveNode(node.id, dest));
      if (!moved) throw new ToolError('その位置には動かせません(すでにその位置にあるか、フォルダーを自分の中に入れようとしています)');
      note(`「${node.name}」を${label}へ移動`);
      return text('移動しました');
    },
  },
  {
    name: 'create_raster_layer',
    description: '空のラスターレイヤーを作ります。作った ID を返します。選択は変えません。',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, ...placementSchema } },
    write: true,
    run(args, { deps, note, group }) {
      guardWrite(deps);
      const dest = destination(args);
      const label = where(args);
      const layer = createLayer(store.doc, nameArg(args, nextName(store.doc, 'レイヤー')));
      actions.recordingAs(group, () => actions.insertNodeAt('レイヤー追加', layer, dest));
      note(`ラスターレイヤー「${layer.name}」を${label}に作成`);
      return json({ id: layer.id, name: layer.name });
    },
  },
  {
    name: 'create_folder',
    description: '空のフォルダーを作ります。作った ID を返します。項目を入れるには move_node の placement: inside を使います。',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, ...placementSchema } },
    write: true,
    run(args, { deps, note, group }) {
      guardWrite(deps);
      const dest = destination(args);
      const label = where(args);
      const folder = createFolder(nameArg(args, nextName(store.doc, 'フォルダー')));
      actions.recordingAs(group, () => actions.insertNodeAt('フォルダー追加', folder, dest));
      note(`フォルダー「${folder.name}」を${label}に作成`);
      return json({ id: folder.id, name: folder.name });
    },
  },
  {
    name: 'create_p5_layer',
    description: 'p5 レイヤーを作り、既定では続けて実行します。作った ID と実行の結果(エラー、コンソール)を返します。',
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'string' }, name: { type: 'string' }, seed: { type: 'integer' }, ...placementSchema, run: runSchema },
      required: ['code'],
    },
    write: true,
    async run(args, ctx) {
      guardWrite(ctx.deps);
      const code = str(args, 'code')!;
      if (args.seed !== undefined && !Number.isInteger(args.seed)) throw new ToolError('seed は整数です');
      const dest = destination(args);
      const label = where(args);
      const info = actions.newP5Info(code);
      if (typeof args.seed === 'number') info.seed = args.seed;
      const layer = createLayer(store.doc, nameArg(args, nextName(store.doc, 'p5')), info);
      actions.recordingAs(ctx.group, () => actions.insertNodeAt('p5 レイヤー追加', layer, dest));
      ctx.note(`p5 レイヤー「${layer.name}」を${label}に作成`);
      const created = `作成しました。id: ${layer.id}\n`;
      return args.run === false ? text(created) : runAndReport(layer, ctx, created);
    },
  },
  {
    name: 'duplicate_node',
    description: '項目を複製して、すぐ上に置きます(フォルダーは中身ごと)。複製の ID を返します。',
    inputSchema: { type: 'object', properties: { node_id: nodeIdSchema }, required: ['node_id'] },
    write: true,
    run(args, { deps, note, group }) {
      guardWrite(deps);
      const node = findNode(args, 'node_id');
      const copyId = actions.recordingAs(group, () => withSelected(node.id, () => {
        actions.duplicateLayer();
        return store.doc.activeLayerId;
      }));
      note(`「${node.name}」を複製`);
      return json({ id: copyId, name: locate(store.doc.layers, copyId)?.node.name });
    },
  },
  {
    name: 'delete_node',
    description: '項目を削除します(フォルダーは中身ごと)。画像のあるレイヤーが 1 つも残らない削除はできません。',
    inputSchema: { type: 'object', properties: { node_id: nodeIdSchema }, required: ['node_id'] },
    write: true,
    run(args, { deps, note, group }) {
      guardWrite(deps);
      const node = findNode(args, 'node_id');
      const removed = actions.recordingAs(group, () => withSelected(node.id, () => actions.deleteLayer()));
      if (!removed) throw new ToolError('画像のあるレイヤーが 1 つも残らなくなるので、削除できません');
      for (const l of removed) deps.commands.p5.abort(l.id);
      note(`「${node.name}」を削除`);
      return text('削除しました');
    },
  },
  {
    name: 'merge_down',
    description: 'レイヤーを、すぐ下のレイヤーに結合します(不透明度と合成モードを焼き込み、下のレイヤーの名前と設定を引き継ぎます)。',
    inputSchema: { type: 'object', properties: { layer_id: layerIdSchema }, required: ['layer_id'] },
    write: true,
    run(args, { deps, note, group }) {
      guardWrite(deps);
      const layer = findLayer(args);
      const reason = actions.recordingAs(group, () => withSelected(layer.id, () => actions.mergeDown()));
      if (reason) throw new ToolError(reason);
      note(`「${layer.name}」を下のレイヤーに結合`);
      return json({ mergedId: store.doc.activeLayerId === layer.id ? null : locate(store.doc.layers, store.doc.activeLayerId)?.node.id });
    },
  },
  {
    name: 'set_p5_code',
    description: 'p5 レイヤーのコードを置き換え、既定では続けて実行します。実行の結果(エラー、コンソール)を返します。',
    inputSchema: { type: 'object', properties: { layer_id: layerIdSchema, code: { type: 'string' }, run: runSchema }, required: ['layer_id', 'code'] },
    write: true,
    async run(args, ctx) {
      guardWrite(ctx.deps);
      const layer = p5Layer(args);
      const code = str(args, 'code')!;
      actions.recordingAs(ctx.group, () => actions.setP5Code(layer, code));
      ctx.note(`「${layer.name}」のコードを変更`);
      return args.run === false ? text('変更しました') : runAndReport(layer, ctx);
    },
  },
  {
    name: 'set_p5_seed',
    description: 'p5 レイヤーのシード値を変え、既定では続けて実行します。',
    inputSchema: { type: 'object', properties: { layer_id: layerIdSchema, seed: { type: 'integer' }, run: runSchema }, required: ['layer_id', 'seed'] },
    write: true,
    async run(args, ctx) {
      guardWrite(ctx.deps);
      const layer = p5Layer(args);
      if (!Number.isInteger(args.seed)) throw new ToolError('seed は整数です');
      actions.recordingAs(ctx.group, () => actions.setP5Seed(layer, args.seed as number));
      ctx.note(`「${layer.name}」のシード値を ${args.seed} に変更`);
      return args.run === false ? text('変更しました') : runAndReport(layer, ctx);
    },
  },
  {
    name: 'run_p5',
    description: 'p5 レイヤーを実行し、終わるまで待って結果(エラーの内容と行、コンソール)を返します。',
    inputSchema: { type: 'object', properties: { layer_id: layerIdSchema }, required: ['layer_id'] },
    write: true,
    run(args, ctx) {
      guardWrite(ctx.deps);
      return runAndReport(p5Layer(args), ctx);
    },
  },
  {
    name: 'rasterize_layer',
    description: 'p5 レイヤーをラスターレイヤーにします(コードは捨て、画像だけ残します)。',
    inputSchema: { type: 'object', properties: { layer_id: layerIdSchema }, required: ['layer_id'] },
    write: true,
    run(args, { deps, note, group }) {
      guardWrite(deps);
      const layer = p5Layer(args);
      deps.commands.p5.abort(layer.id);
      actions.recordingAs(group, () => actions.rasterizeLayer(layer));
      note(`「${layer.name}」をラスタライズ`);
      return text('ラスタライズしました');
    },
  },
];

const TOOLS: Tool[] = [
  {
    name: 'get_document',
    description: 'ドキュメントの大きさ・用紙・選択中の項目と、レイヤーの構成を返します。layers は上にあるものから順に並び、フォルダーは children に中身を持ちます。',
    inputSchema: { type: 'object', properties: {} },
    write: false,
    run(_args, { note }) {
      note('レイヤーの構成を見ています');
      const d = store.doc;
      return json({ width: d.width, height: d.height, paper: d.paper, activeId: store.activeNode.id, layers: describe(d.layers) });
    },
  },
  {
    name: 'get_canvas',
    description: '今の見た目(全レイヤーの合成画像)を PNG で返します。',
    inputSchema: {
      type: 'object',
      properties: {
        include_paper: { type: 'boolean', description: '用紙の色を含めるか。既定 true。false のとき透明な所は市松模様' },
        max_size: maxSizeSchema,
      },
    },
    write: false,
    run(args, { note }) {
      note('キャンバスを見ています');
      const paper = args.include_paper !== false;
      const canvas = renderDocument(store.doc, paper);
      return { content: [imageContent(canvas, maxSizeArg(args), !paper || !store.doc.paper.visible)] };
    },
  },
  {
    name: 'get_layer_image',
    description: '1 枚のレイヤーの画像を、表示・不透明度・合成モードを無視して PNG で返します。透明な所は市松模様です。',
    inputSchema: { type: 'object', properties: { layer_id: layerIdSchema, max_size: maxSizeSchema }, required: ['layer_id'] },
    write: false,
    run(args, { note }) {
      const layer = findLayer(args);
      note(`「${layer.name}」の画像を見ています`);
      return { content: [imageContent(layer.canvas, maxSizeArg(args), true)] };
    },
  },
  {
    name: 'get_layer_code',
    description: 'p5 レイヤーのコードを返します。',
    inputSchema: { type: 'object', properties: { layer_id: layerIdSchema }, required: ['layer_id'] },
    write: false,
    run(args, { note }) {
      const layer = findLayer(args);
      if (!layer.p5) throw new ToolError(`「${layer.name}」は p5 レイヤーではありません`);
      note(`「${layer.name}」のコードを見ています`);
      return text(layer.p5.code);
    },
  },
  {
    name: 'get_console',
    description: '直近の p5 の実行で、コンソールに出た内容(print、console.log、エラー、完了の通知)を返します。',
    inputSchema: { type: 'object', properties: {} },
    write: false,
    run(_args, { deps, note }) {
      note('コンソールを見ています');
      const lines = deps.consoleLines();
      return text(lines.length ? lines.join('\n') : '(コンソールは空です)');
    },
  },
  ...WRITE_TOOLS,
];

export type ActivityListener = (text: string) => void;

/** MCP の tools/list と tools/call を処理する。依頼は 1 つずつ順に処理する */
export function createToolHandler(deps: ToolDeps) {
  const listeners = new Set<ActivityListener>();
  let queue: Promise<unknown> = Promise.resolve();
  const note = (t: string) => listeners.forEach((f) => f(t));
  /** 今の返答の操作のまとまり。返答ごとに作り直す */
  let group: MergeGroup = { key: {}, label: 'Claude の操作' };
  let wrote = false;

  async function run(method: string, params: Record<string, any>, allowWrite: boolean): Promise<unknown> {
    if (method === 'tools/list') {
      return {
        tools: TOOLS.filter((t) => allowWrite || !t.write).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      };
    }
    if (method !== 'tools/call') throw new Error(`未対応のメソッドです: ${method}`);
    const tool = TOOLS.find((t) => t.name === params.name);
    if (!tool) return { content: [{ type: 'text', text: `ツール ${params.name} はありません` }], isError: true };
    if (tool.write && !allowWrite) {
      return { content: [{ type: 'text', text: 'ユーザーがアプリの操作を許可していません。必要なら、許可するよう頼んでください' }], isError: true };
    }
    try {
      if (tool.write && tool.name !== 'select_node') wrote = true;
      return await tool.run(params.arguments ?? {}, { deps, note, group });
    } catch (e) {
      // 想定したエラーは Claude が読んで対応を変えられるように返す。想定外のものは内容を添えて返す
      const message = e instanceof Error ? e.message : String(e);
      return { content: [{ type: 'text', text: e instanceof ToolError ? message : `アプリ内でエラーが起きました: ${message}` }], isError: true };
    }
  }

  return {
    handle(method: string, params: Record<string, any>, allowWrite: boolean): Promise<unknown> {
      const next = queue.then(() => run(method, params, allowWrite));
      queue = next.catch(() => {});
      return next;
    },
    /** 返答を始めるときに呼ぶ。これ以降の操作は、前の返答の操作とは別のまとまりになる */
    startReply() {
      group = { key: {}, label: 'Claude の操作' };
      wrote = false;
    },
    /** 今の返答で、取り消しの対象になる操作をしたか */
    get wrote() {
      return wrote;
    },
    onActivity(f: ActivityListener) {
      listeners.add(f);
      return () => listeners.delete(f);
    },
  };
}

export type ToolHandler = ReturnType<typeof createToolHandler>;
