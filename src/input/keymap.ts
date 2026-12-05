/** キーの割り当て(SPEC §9.2)。変更できる操作の一覧と、キーの文字列表現 */

export interface ActionDef {
  id: string;
  label: string;
  /** 既定のキー。bindingOf が返す形式 */
  default: string;
  /** 描画中は効かせない(取り消しなど、画素を書き換える操作) */
  editing?: boolean;
}

export const ACTIONS: ActionDef[] = [
  { id: 'tool.pen', label: 'ペン', default: 'KeyP' },
  { id: 'tool.brush', label: 'ブラシ', default: 'KeyB' },
  { id: 'tool.eraser', label: '消しゴム', default: 'KeyE' },
  { id: 'tool.p5brush', label: 'p5 ブラシ', default: 'KeyU' },
  { id: 'tool.fill', label: '塗りつぶし', default: 'KeyG' },
  { id: 'tool.lasso', label: '投げなわ塗り', default: 'KeyJ' },
  { id: 'tool.eyedropper', label: 'スポイト', default: 'KeyI' },
  { id: 'tool.selectRect', label: '矩形選択', default: 'KeyM' },
  { id: 'tool.selectLasso', label: '投げなわ選択', default: 'KeyL' },
  { id: 'tool.move', label: 'レイヤー移動', default: 'KeyK' },
  { id: 'tool.hand', label: '手のひら', default: 'KeyH' },
  { id: 'color.swap', label: 'メイン色とサブ色の入れ替え', default: 'KeyX' },
  { id: 'size.down', label: 'ブラシサイズを小さく', default: '[' },
  { id: 'size.up', label: 'ブラシサイズを大きく', default: ']' },
  { id: 'edit.undo', label: '取り消し', default: 'Ctrl+KeyZ', editing: true },
  { id: 'edit.redo', label: 'やり直し', default: 'Ctrl+KeyY', editing: true },
  { id: 'edit.copy', label: '合成画像のコピー', default: 'Ctrl+KeyC', editing: true },
  { id: 'edit.cut', label: '選択範囲の切り取り', default: 'Ctrl+KeyX', editing: true },
  { id: 'edit.transform', label: '自由変形(選択範囲、なければレイヤー全体)', default: 'Ctrl+KeyT', editing: true },
  { id: 'layer.new', label: '新規ラスターレイヤー', default: 'Ctrl+Shift+KeyN', editing: true },
  { id: 'layer.clear', label: 'レイヤー(選択範囲)の消去', default: 'Delete', editing: true },
  { id: 'select.all', label: '全選択', default: 'Ctrl+KeyA', editing: true },
  { id: 'select.none', label: '選択解除', default: 'Ctrl+KeyD', editing: true },
];

/** 常に効かせる別名。ほかの割り当てと重ならないときだけ使う */
const ALIASES: [binding: string, id: string][] = [['Ctrl+Shift+KeyZ', 'edit.redo']];

/** 変更できない固定のキー(保存、開く、実行、スクロール、貼り付け、拡大縮小) */
const RESERVED = new Set([
  ' ', 'Escape', 'Ctrl+KeyS', 'Ctrl+Shift+KeyS', 'Ctrl+KeyO', 'Ctrl+Enter', 'Ctrl+KeyV',
  'Ctrl+Digit0', 'Ctrl+-', 'Ctrl++', 'Ctrl+=', 'Ctrl+;', 'Ctrl+Shift++', 'Ctrl+Shift+=', 'Ctrl+Shift+;',
]);

export const isReserved = (binding: string) => RESERVED.has(binding);

export interface KeyLike {
  code: string;
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/**
 * キー入力を割り当ての文字列にする(例: 'Ctrl+Shift+KeyN')。
 * 文字と数字は物理キー(IME が有効でも同じ)、それ以外は押したキーの名前で表す。
 * 修飾キーだけの入力と、Alt を含むもの(スポイトに使う)は null。
 */
export function bindingOf(e: KeyLike): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta', 'OS'].includes(e.key) || e.altKey) return null;
  const token = /^(Key[A-Z]|Digit\d|F\d{1,2})$/.test(e.code) ? e.code : e.key;
  return [e.ctrlKey || e.metaKey ? 'Ctrl' : '', e.shiftKey ? 'Shift' : '', token].filter(Boolean).join('+');
}

/** 画面に出す表記(例: 'Ctrl+Shift+N') */
export function formatBinding(binding: string): string {
  if (binding === ' ') return 'Space';
  return binding.replace(/Key([A-Z])/g, '$1').replace(/Digit(\d)/g, '$1');
}

/** 変更の指定(ID → キー)を反映した、キー → ID の表 */
export function resolveBindings(overrides: Record<string, string>): Map<string, string> {
  const map = new Map<string, string>();
  for (const a of ACTIONS) map.set(overrides[a.id] ?? a.default, a.id);
  for (const [binding, id] of ALIASES) if (!map.has(binding)) map.set(binding, id);
  return map;
}

export function bindingFor(id: string, overrides: Record<string, string>): string {
  return overrides[id] ?? ACTIONS.find((a) => a.id === id)!.default;
}

/** そのキーをすでに使っている別の操作(あれば) */
export function findConflict(overrides: Record<string, string>, id: string, binding: string): ActionDef | null {
  // 自分以外の割り当てだけで調べる(自分の今の割り当てとは重なっても構わない)
  const others: Record<string, string> = { ...overrides };
  delete others[id];
  const map = new Map<string, string>();
  for (const a of ACTIONS) if (a.id !== id) map.set(others[a.id] ?? a.default, a.id);
  const owner = map.get(binding);
  return owner ? ACTIONS.find((a) => a.id === owner) ?? null : null;
}

/** 既定と同じなら指定を消して、変更を最小に保つ */
export function withBinding(overrides: Record<string, string>, id: string, binding: string): Record<string, string> {
  const next = { ...overrides, [id]: binding };
  if (binding === ACTIONS.find((a) => a.id === id)!.default) delete next[id];
  return next;
}
