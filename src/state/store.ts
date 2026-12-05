/** アプリ全体の状態と、変更の通知 */
import type { FillSettings } from '../engine/fill-tool';
import type { PaintSettings } from '../engine/paint-session';
import { initialView, type View } from '../engine/view';
import { createDoc, type Doc } from './document';
import { History } from './history';
import { isFolder, type Layer, type LayerNode } from './layer';
import type { Selection } from './selection';
import { locate } from './tree';

export type ToolId =
  | 'pen' | 'brush' | 'eraser' | 'p5brush' | 'fill' | 'lasso' | 'eyedropper' | 'selectRect' | 'selectLasso' | 'move' | 'hand';

/** サイズや筆圧の設定を持つ、線を描くツール */
export type StrokeToolId = 'pen' | 'brush' | 'eraser';
export const isStrokeTool = (t: ToolId): t is StrokeToolId => t === 'pen' || t === 'brush' || t === 'eraser';

/**
 * doc: レイヤー構成や設定 / pixels: 画素 / tool: ツールと色 / view: 表示 / history: 取り消し /
 * dirty: 保存の対象になる変更があった(値が変わらなくても、書き込みのたびに通知する)
 */
export type Topic = 'doc' | 'pixels' | 'tool' | 'view' | 'history' | 'dirty';

export const DEFAULT_SKETCH = `function setup() {
  // createCanvas を呼ばなければ、ドキュメントと同じ大きさになります
  noStroke();
  fill(237, 34, 93);
  circle(width / 2, height / 2, min(width, height) * 0.4);
}
`;

class Store {
  doc: Doc = createDoc(1920, 1080);
  readonly history = new History();
  view: View = initialView();
  tool: ToolId = 'pen';
  color = '#000000';
  /** 描画色のアルファ(0〜1)。ペンの不透明度は別に持たず、これを使う */
  alpha = 1;
  /** 透明色。ペン・ブラシ・塗りつぶし・投げなわ塗りが、色を塗る代わりに消す(A が消す強さ) */
  transparent = false;
  /** 使った色の履歴(新しい順。直近 12 色) */
  recentColors: string[] = [];
  /** サブ色(X でメイン色と入れ替える) */
  subColor = '#ffffff';
  subAlpha = 1;
  /** 設定はツールごとに別々に持つ */
  settings: Record<StrokeToolId, PaintSettings> = {
    pen: { size: 8, opacity: 1, hardness: 1, pressureSize: true, minSize: 0.2, stabilizer: 0 },
    brush: {
      size: 40, opacity: 1, hardness: 0.3, pressureSize: true, minSize: 0.3, stabilizer: 0,
      density: 0.4, pressureOpacity: false, spacing: 0.15,
    },
    eraser: { size: 40, opacity: 1, hardness: 1, pressureSize: true, minSize: 0.5, stabilizer: 0 },
  };
  /** p5 ブラシに渡すサイズ(使い方はブラシのコードが決める)。コードはアプリの設定(prefs)に持つ */
  p5Brush = { size: 20 };
  fill: FillSettings = { tolerance: 16, reference: 'layer', grow: 1 };
  /** 投げなわ塗りで、塗る代わりに消す */
  lassoErase = false;
  /** 選択中のレイヤーの、画像ではなくマスクを編集している(描画・塗りつぶし・消去がマスクに効く) */
  maskEditing = false;
  /** 自由変形の操作中(取り消しなど、画素を書き換える操作を受け付けない) */
  transforming = false;
  /** 選択範囲。あれば描画・塗りつぶし・消去はその中だけに効く */
  selection: Selection | null = null;
  /** ラスターレイヤーを選んでいるときにエディタに出すコード */
  draftCode = DEFAULT_SKETCH;
  /** 保存していない変更があるか。閉じる前や破棄前の警告に使う */
  private unsaved = false;
  get dirty() { return this.unsaved; }
  set dirty(v: boolean) {
    this.unsaved = v;
    this.emit('dirty');
  }
  /** 保存先。ブラウザが保存先を覚えられない場合は handle が無く、名前だけ持つ */
  file: { name: string; handle?: FileSystemFileHandle } | null = null;

  private listeners = new Map<Topic, Set<() => void>>();

  constructor() {
    this.history.onChange = () => this.emit('history');
  }

  on(topic: Topic, fn: () => void) {
    let set = this.listeners.get(topic);
    if (!set) this.listeners.set(topic, (set = new Set()));
    set.add(fn);
  }

  emit(...topics: Topic[]) {
    for (const t of topics) this.listeners.get(t)?.forEach((fn) => fn());
  }

  /** 今のメイン色を、使った色の履歴の先頭に入れる */
  useColor() {
    if (this.transparent) return;
    this.recentColors = [this.color, ...this.recentColors.filter((c) => c !== this.color)].slice(0, 12);
    this.emit('tool');
  }

  /** 選択中の項目。フォルダーのこともある */
  get activeNode(): LayerNode {
    return locate(this.doc.layers, this.doc.activeLayerId)?.node ?? this.doc.layers[this.doc.layers.length - 1];
  }

  /** 選択中のレイヤー。フォルダーを選んでいるときは null(描画などの対象にならない) */
  get activeLayer(): Layer | null {
    const n = this.activeNode;
    return isFolder(n) ? null : n;
  }
}

export const store = new Store();
export type { Store };
