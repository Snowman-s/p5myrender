/** 描画領域。合成と画面表示の描き直しを requestAnimationFrame でまとめる(SPEC §6.3) */
import { composite, drawLayers, groupStart } from '../engine/compositor';
import type { PaintSession } from '../engine/paint-session';
import { centerView, fitView, flipAt, rotateAt, viewMatrix, zoomAt, type Point } from '../engine/view';
import { context2d, makeCanvas, type Layer } from '../state/layer';
import { store } from '../state/store';
import { h } from './dom';

export class CanvasView {
  readonly el = h('div', { class: 'canvas-area' });
  readonly canvas = h('canvas', { class: 'view-canvas', 'data-testid': 'view' });
  /** 描画中の線 */
  session: PaintSession | null = null;
  /** カーソルの画面上の位置 */
  cursor: Point | null = null;

  private composed = makeCanvas(1, 1);
  /** 描画中に毎回合成し直さなくて済むように、対象より下の結果を取っておく */
  private below: { start: number } | null = null;
  /** 大きい canvas を線ごとに確保し直さないように使い回す */
  private belowCanvas = makeCanvas(1, 1);
  private needComposite = true;
  private scheduled = false;
  private fitted = false;
  private checker: CanvasPattern | null = null;

  constructor() {
    this.el.append(this.canvas);
    new ResizeObserver(() => this.resize()).observe(this.el);
    const invalidate = () => { this.below = null; this.invalidate(); };
    store.on('doc', invalidate);
    store.on('pixels', invalidate);
    store.on('view', () => this.redraw());
    store.on('tool', () => this.redraw());
  }

  get size() {
    return { width: this.el.clientWidth, height: this.el.clientHeight };
  }

  get center(): Point {
    return { x: this.size.width / 2, y: this.size.height / 2 };
  }

  private resize() {
    const dpr = window.devicePixelRatio || 1;
    const { width, height } = this.size;
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));
    if (!this.fitted && width > 0 && height > 0) {
      this.fitted = true;
      this.fit();
    }
    this.render();
  }

  /** 合成し直す */
  invalidate() {
    this.needComposite = true;
    this.redraw();
  }

  /** 表示だけを描き直す */
  redraw() {
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      this.render();
    });
  }

  endSession() {
    this.session = null;
    this.below = null;
    this.invalidate();
  }

  private composeNow() {
    const doc = store.doc;
    if (this.composed.width !== doc.width || this.composed.height !== doc.height) {
      this.composed = makeCanvas(doc.width, doc.height);
      this.below = null;
    }
    const ctx = context2d(this.composed);
    const paper = doc.paper.visible ? doc.paper.color : null;
    const session = this.session;
    const index = session ? doc.layers.indexOf(session.layer) : -1;
    if (!session || index < 0) {
      composite(ctx, doc.layers, paper);
      return;
    }
    if (!this.below) {
      if (this.belowCanvas.width !== doc.width || this.belowCanvas.height !== doc.height) {
        this.belowCanvas = makeCanvas(doc.width, doc.height);
      }
      const start = groupStart(doc.layers, index);
      composite(context2d(this.belowCanvas), doc.layers.slice(0, start), paper);
      this.below = { start };
    }
    ctx.clearRect(0, 0, doc.width, doc.height);
    ctx.drawImage(this.belowCanvas, 0, 0);
    const preview = session.preview();
    drawLayers(ctx, doc.layers.slice(this.below.start), (l: Layer) => (l === session.layer ? preview : l.canvas));
  }

  /** 合成結果。取り出す前に未反映の変更を反映する */
  render() {
    if (this.needComposite) {
      this.needComposite = false;
      this.composeNow();
    }
    const ctx = context2d(this.canvas);
    const dpr = window.devicePixelRatio || 1;
    const { width, height } = this.size;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const view = store.view;
    const doc = store.doc;
    ctx.save();
    ctx.transform(...viewMatrix(view));
    if (!doc.paper.visible) {
      this.checker ??= makeChecker(ctx);
      // 市松模様は拡大縮小しても同じ大きさに見えるようにする
      this.checker.setTransform(new DOMMatrix().scale(1 / view.zoom));
      ctx.fillStyle = this.checker;
      ctx.fillRect(0, 0, doc.width, doc.height);
    }
    ctx.imageSmoothingEnabled = view.zoom < 2;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.composed, 0, 0);
    ctx.restore();

    this.drawCursor(ctx);
  }

  private drawCursor(ctx: CanvasRenderingContext2D) {
    if (!this.cursor || store.tool === 'hand') return;
    const radius = (store.settings[store.tool].size * store.view.zoom) / 2;
    if (radius < 2) return;
    ctx.lineWidth = 1;
    for (const [offset, color] of [[0, 'rgba(0,0,0,0.7)'], [1, 'rgba(255,255,255,0.7)']] as const) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.arc(this.cursor.x, this.cursor.y, radius + offset, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  private update(view: typeof store.view) {
    store.view = view;
    store.emit('view');
  }

  fit() {
    const { width, height } = this.size;
    this.update(fitView(store.view, store.doc.width, store.doc.height, width, height));
  }

  actualSize() {
    const { width, height } = this.size;
    this.update(centerView({ ...store.view, zoom: 1 }, store.doc.width, store.doc.height, width, height));
  }

  zoomBy(factor: number, center = this.center) {
    this.update(zoomAt(store.view, center, store.view.zoom * factor));
  }

  rotateTo(rotation: number) {
    this.update(rotateAt(store.view, this.center, rotation));
  }

  flip() {
    this.update(flipAt(store.view, this.center));
  }

  pan(dx: number, dy: number) {
    this.update({ ...store.view, panX: store.view.panX + dx, panY: store.view.panY + dy });
  }
}

function makeChecker(ctx: CanvasRenderingContext2D): CanvasPattern {
  const tile = makeCanvas(16, 16);
  const t = context2d(tile);
  t.fillStyle = '#ffffff';
  t.fillRect(0, 0, 16, 16);
  t.fillStyle = '#cccccc';
  t.fillRect(0, 0, 8, 8);
  t.fillRect(8, 8, 8, 8);
  return ctx.createPattern(tile, 'repeat')!;
}
