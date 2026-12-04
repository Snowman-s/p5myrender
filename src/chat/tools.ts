/** Claude が MCP で呼ぶツール。デスクトップ版では Rust の MCP サーバーから依頼が届く */
import { renderDocument } from '../io/png';
import { isFolder, isStale, makeCanvas, context2d, type Layer, type LayerNode } from '../state/layer';
import { store } from '../state/store';
import { locate } from '../state/tree';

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
}

interface Tool {
  name: string;
  description: string;
  inputSchema: object;
  /** アプリの状態を変えるか。操作を許可していないときは一覧に出さず、呼ばれても断る */
  write: boolean;
  run(args: Record<string, unknown>, deps: ToolDeps, note: (text: string) => void): Promise<ToolResult> | ToolResult;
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

function findLayer(args: Record<string, unknown>): Layer {
  const node = findNode(args);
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

const TOOLS: Tool[] = [
  {
    name: 'get_document',
    description: 'ドキュメントの大きさ・用紙・選択中の項目と、レイヤーの構成を返します。layers は上にあるものから順に並び、フォルダーは children に中身を持ちます。',
    inputSchema: { type: 'object', properties: {} },
    write: false,
    run(_args, _deps, note) {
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
    run(args, _deps, note) {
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
    run(args, _deps, note) {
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
    run(args, _deps, note) {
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
    run(_args, deps, note) {
      note('コンソールを見ています');
      const lines = deps.consoleLines();
      return text(lines.length ? lines.join('\n') : '(コンソールは空です)');
    },
  },
];

export type ActivityListener = (text: string) => void;

/** MCP の tools/list と tools/call を処理する。依頼は 1 つずつ順に処理する */
export function createToolHandler(deps: ToolDeps) {
  const listeners = new Set<ActivityListener>();
  let queue: Promise<unknown> = Promise.resolve();
  const note = (t: string) => listeners.forEach((f) => f(t));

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
      return await tool.run(params.arguments ?? {}, deps, note);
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
    onActivity(f: ActivityListener) {
      listeners.add(f);
      return () => listeners.delete(f);
    },
  };
}

export type ToolHandler = ReturnType<typeof createToolHandler>;
