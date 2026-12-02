/** アプリ全体の状態と、変更の通知 */
import type { PaintSettings } from '../engine/paint-session';
import { initialView, type View } from '../engine/view';
import { createDoc, type Doc } from './document';
import { History } from './history';

export type ToolId = 'pen' | 'eraser' | 'hand';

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
  /** 設定はツールごとに別々に持つ */
  settings: Record<'pen' | 'eraser', PaintSettings> = {
    pen: { size: 8, opacity: 1, hardness: 1, pressureSize: true, minSize: 0.2 },
    eraser: { size: 40, opacity: 1, hardness: 1, pressureSize: true, minSize: 0.5 },
  };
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

  get activeLayer() {
    return this.doc.layers.find((l) => l.id === this.doc.activeLayerId) ?? this.doc.layers[this.doc.layers.length - 1];
  }
}

export const store = new Store();
export type { Store };
