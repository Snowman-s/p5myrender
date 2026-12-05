/** ペン・マウス・ホイールの入力(SPEC §6.5) */
import { floodFill, fillPolygon, type Paint } from '../engine/fill-tool';
import { MoveSession } from '../engine/move-session';
import type { TransformSession } from '../engine/transform';
import { PaintSession } from '../engine/paint-session';
import { brushHost } from '../p5runner/brush-host';
import { P5BrushStroke } from '../p5runner/brush-stroke';
import type { BrushEvent } from '../p5runner/protocol';
import { Stabilizer } from '../engine/stabilizer';
import { rotateAt, screenToDoc, zoomAt, type Point } from '../engine/view';
import type { StrokePoint } from '../engine/stroke';
import { record, setSelection } from '../state/actions';
import { hexToRgb, rgbToHex } from '../state/color';
import { maskTarget, type Layer } from '../state/layer';
import { prefs } from '../state/prefs';
import { isShown } from '../state/tree';
import { makeSelection, rectPoints } from '../state/selection';
import { isStrokeTool, store, type StrokeToolId } from '../state/store';
import type { CanvasView } from '../ui/canvas-view';
import { toast } from '../ui/toast';
import { keys } from './modifiers';

type Drag =
  | { mode: 'stroke'; label: string }
  | { mode: 'p5brush'; stroke: P5BrushStroke; t0: number }
  | { mode: 'line'; label: string; press: StrokePoint; pressScreen: Point; from: Point | null; end: Point; pressure: number }
  | { mode: 'pick' }
  | { mode: 'transform' }
  | { mode: 'move'; start: Point; session: MoveSession }
  | { mode: 'shape'; shape: 'rect' | 'lasso'; purpose: 'select' | 'fill'; start: Point; points: Point[] }
  | { mode: 'pan'; last: Point }
  | { mode: 'rotate'; startAngle: number; startRotation: number };

/** ペンの消しゴム側(テールスイッチ) */
const TAIL_BUTTONS = 32;
const TAIL_BUTTON = 5;
const LINE_DRAG_THRESHOLD = 4;

export class PointerInput {
  private drag: Drag | null = null;
  private pointerId = -1;
  /** 自由変形の操作中のセッション。あるあいだ、ドラッグは変形の操作になる */
  transform: TransformSession | null = null;
  private stabilizer: Stabilizer | null = null;
  private lastEnd: Point | null = null;
  private lastEndDoc = store.doc;
  /** 触れている指の画面上の位置 */
  private touches = new Map<number, Point>();
  /** p5 ブラシの線を離した後、最後の絵が届いて確定するまで */
  private brushFinishing = false;
  /** 2 本指のスクロール・拡大縮小・回転の、直前の中点・間隔・角度 */
  private gesture: { mid: Point; dist: number; angle: number } | null = null;

  constructor(private view: CanvasView) {
    const el = view.canvas;
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', (e) => this.up(e));
    el.addEventListener('pointercancel', (e) => this.up(e));
    el.addEventListener('lostpointercapture', (e) => this.up(e));
    el.addEventListener('pointerleave', () => {
      view.cursor = null;
      view.redraw();
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
  }

  /** ドラッグ中は、取り消しなどの編集の操作を受け付けない */
  get busy() {
    return this.drag !== null || this.transform !== null || this.brushFinishing;
  }

  /** 線を描いている間だけ使う */
  private get paintSession() {
    return this.view.session as PaintSession;
  }

  private screen(e: MouseEvent): Point {
    const r = this.view.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private strokePoint(e: PointerEvent): StrokePoint {
    // マウスは押している間 0.5 を返すので 1 とみなす。ペンは最初の点が 0 になる機種があるので下限を設ける
    const pressure = e.pointerType === 'mouse' ? 1 : Math.max(0.05, e.pressure);
    return { ...screenToDoc(store.view, this.screen(e)), pressure };
  }

  /** 先頭の 2 本の指の中点・間隔・角度 */
  private measure() {
    const [a, b] = [...this.touches.values()];
    return {
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      dist: Math.hypot(b.x - a.x, b.y - a.y),
      angle: Math.atan2(b.y - a.y, b.x - a.x),
    };
  }

  /** 2 本目の指が触れたら、描きかけの線を確定せずに捨てて、表示の操作に切り替える(SPEC §6.5) */
  private beginGesture() {
    if (this.drag) {
      this.drag = null;
      this.stabilizer = null;
      this.view.outline = null;
      if (this.view.session) this.view.endSession();
    }
    this.gesture = this.measure();
  }

  private moveGesture() {
    const now = this.measure();
    const last = this.gesture!;
    let v = store.view;
    v = { ...v, panX: v.panX + now.mid.x - last.mid.x, panY: v.panY + now.mid.y - last.mid.y };
    if (last.dist > 0 && now.dist > 0) v = zoomAt(v, now.mid, v.zoom * (now.dist / last.dist));
    v = rotateAt(v, now.mid, v.rotation + (now.angle - last.angle));
    this.gesture = now;
    store.view = v;
    store.emit('view');
  }

  private down(e: PointerEvent) {
    if (e.pointerType === 'touch') {
      this.touches.set(e.pointerId, this.screen(e));
      if (this.touches.size >= 2) {
        e.preventDefault();
        if (this.touches.size === 2) this.beginGesture();
        try { this.view.canvas.setPointerCapture(e.pointerId); } catch { /* 捕まえられなくても、座標は届く */ }
        return;
      }
    }
    if (this.drag || this.brushFinishing) return;
    const isMiddle = e.button === 1;
    if (e.button !== 0 && !isMiddle && e.button !== TAIL_BUTTON) return;
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();

    const screen = this.screen(e);
    if (isMiddle || keys.space || store.tool === 'hand') {
      if (keys.space && keys.shift && !isMiddle) {
        const c = this.view.center;
        this.drag = {
          mode: 'rotate',
          startAngle: Math.atan2(screen.y - c.y, screen.x - c.x),
          startRotation: store.view.rotation,
        };
      } else {
        this.drag = { mode: 'pan', last: screen };
      }
    } else if (this.transform) {
      // 枠の中は移動、ハンドルは拡大縮小、外側は回転
      this.transform.grab(this.docPoint(e), 10 / store.view.zoom);
      this.drag = { mode: 'transform' };
    } else if (e.altKey || store.tool === 'eyedropper') {
      // Alt を押している間は、どのツールでも一時的にスポイトになる
      this.drag = { mode: 'pick' };
      this.pick(e);
    } else if (store.tool === 'move') {
      const layer = this.paintableLayer();
      if (!layer) return;
      const session = new MoveSession(layer);
      this.view.session = session;
      this.drag = { mode: 'move', start: this.docPoint(e), session };
    } else if (store.tool === 'fill') {
      this.fill(e);
      return;
    } else if (store.tool === 'selectRect' || store.tool === 'selectLasso' || store.tool === 'lasso') {
      if (!this.beginShape(e)) return;
    } else if (store.tool === 'p5brush' && !this.isTail(e)) {
      if (!this.beginBrush(e)) return;
    } else if (!this.beginStroke(e)) {
      return;
    }
    this.pointerId = e.pointerId;
    this.view.canvas.setPointerCapture(e.pointerId);
  }

  /** 描き込める状態のレイヤーを返す。だめなら理由を通知して null */
  private paintableLayer(): Layer | null {
    const layer = store.activeLayer;
    if (!layer) {
      toast('フォルダーには描けません。中のレイヤーを選んでください');
      return null;
    }
    const shown = isShown(store.doc.layers, layer);
    // マスクの編集中は、p5 レイヤーにも(マスクには)描ける
    if (store.maskEditing && layer.mask) {
      if (!shown) {
        toast('非表示のレイヤーのマスクは編集できません');
        return null;
      }
      return maskTarget(layer);
    }
    if (layer.kind === 'p5') {
      toast('p5 レイヤーには描けません。ラスタライズするか新しいレイヤーに描いてください');
      return null;
    }
    if (!shown) {
      toast(layer.visible ? '非表示のフォルダーの中のレイヤーには描けません' : '非表示のレイヤーには描けません');
      return null;
    }
    return layer;
  }

  private docPoint(e: MouseEvent): Point {
    return screenToDoc(store.view, this.screen(e));
  }

  /** スポイト: 表示中の合成結果の色を取る。完全に透明なら何もしない */
  private pick(e: PointerEvent) {
    const p = this.docPoint(e);
    const c = this.view.sample(p.x, p.y);
    if (!c || c[3] === 0) return;
    store.color = rgbToHex(c[0], c[1], c[2]);
    store.transparent = false;
    store.emit('tool');
  }

  private paint(): Paint {
    return { color: store.color, alpha: store.alpha, transparent: store.transparent, selection: store.selection };
  }

  private fill(e: PointerEvent) {
    const layer = this.paintableLayer();
    if (!layer) return;
    const entry = floodFill(layer, store.doc.layers, this.docPoint(e), store.fill, this.paint());
    if (entry) {
      record(entry);
      store.emit('pixels');
      store.useColor();
    }
  }

  private beginShape(e: PointerEvent): boolean {
    const purpose = store.tool === 'lasso' ? 'fill' : 'select';
    if (purpose === 'fill') {
      const layer = this.paintableLayer();
      if (!layer) return false;
      if (store.lassoErase && layer.lockAlpha) {
        toast('透明ピクセルをロックしているレイヤーは消せません');
        return false;
      }
    }
    const start = this.docPoint(e);
    this.drag = { mode: 'shape', shape: store.tool === 'selectRect' ? 'rect' : 'lasso', purpose, start, points: [start] };
    return true;
  }

  private moveShape(drag: Extract<Drag, { mode: 'shape' }>, e: PointerEvent) {
    if (drag.shape === 'rect') {
      drag.points = rectPoints(drag.start, this.docPoint(e));
    } else {
      const events = e.getCoalescedEvents?.() ?? [];
      for (const ev of events.length ? events : [e]) {
        const p = this.docPoint(ev);
        const last = drag.points[drag.points.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) >= 0.5 / store.view.zoom) drag.points.push(p);
      }
    }
    this.view.outline = { points: drag.points, closed: drag.shape === 'rect' };
    this.view.redraw();
  }

  private finishShape(drag: Extract<Drag, { mode: 'shape' }>) {
    this.view.outline = null;
    this.view.redraw();
    if (drag.purpose === 'select') {
      const label = drag.shape === 'rect' ? '矩形選択' : '投げなわ選択';
      const selection = makeSelection(drag.points);
      // クリックだけなら選択を解除する
      if (selection) setSelection(selection, label);
      else if (store.selection) setSelection(null, '選択解除');
      return;
    }
    const target = this.paintableLayer();
    if (!target) return;
    const entry = fillPolygon(target, drag.points, store.lassoErase, this.paint());
    if (entry) {
      record(entry);
      store.emit('pixels');
      if (!store.lassoErase) store.useColor();
    }
  }

  private isTail(e: PointerEvent) {
    return e.pointerType === 'pen' && ((e.buttons & TAIL_BUTTONS) !== 0 || e.button === TAIL_BUTTON);
  }

  private brushEvent(e: PointerEvent, kind: BrushEvent['kind'], t0: number): BrushEvent {
    const p = this.strokePoint(e);
    return { kind, x: p.x, y: p.y, pressure: p.pressure, tiltX: e.tiltX ?? 0, tiltY: e.tiltY ?? 0, t: e.timeStamp - t0 };
  }

  /** p5 ブラシ: 描き始めにコードを読み込み(変わっていなければ前のものを使う)、ペンの動きを送る */
  private beginBrush(e: PointerEvent): boolean {
    const layer = this.paintableLayer();
    if (!layer) return false;
    if (store.transparent && layer.lockAlpha) {
      toast('透明ピクセルをロックしているレイヤーは消せません');
      return false;
    }
    const { width, height } = store.doc;
    const loaded = brushHost.load(prefs.p5BrushCode, width, height, prefs.p5TimeoutSec * 1000);
    const stroke = new P5BrushStroke(layer, brushHost, loaded, store.transparent, store.selection, () => this.view.invalidate());
    this.view.session = stroke;
    const [r, g, b] = hexToRgb(store.color);
    const t0 = e.timeStamp;
    stroke.add([{ ...this.brushEvent(e, 'start', t0), size: store.p5Brush.size, color: [r, g, b, Math.round(store.alpha * 255)] }]);
    this.drag = { mode: 'p5brush', stroke, t0 };
    return true;
  }

  private async finishBrush(drag: Extract<Drag, { mode: 'p5brush' }>, e: PointerEvent) {
    this.brushFinishing = true;
    const doc = store.doc;
    try {
      const { entry, error } = await drag.stroke.finish(this.brushEvent(e, 'end', drag.t0));
      if (error) toast(`p5 ブラシ: ${error.message}`, 6000);
      // 待っている間に別のドキュメントを開いていたら、記録しない
      if (entry && store.doc === doc) {
        record(entry);
        store.emit('pixels');
        if (!store.transparent) store.useColor();
      }
    } finally {
      if (this.view.session === drag.stroke) this.view.endSession();
      this.brushFinishing = false;
    }
  }

  private beginStroke(e: PointerEvent): boolean {
    const tail = this.isTail(e);
    const tool: StrokeToolId = tail ? 'eraser' : isStrokeTool(store.tool) ? store.tool : 'pen';
    const layer = this.paintableLayer();
    if (!layer) return false;
    // 透明色のときは、ペンやブラシでも消す(濃さは描画色の A)
    const erase = tool === 'eraser' || store.transparent;
    if (erase && layer.lockAlpha) {
      toast('透明ピクセルをロックしているレイヤーは消せません');
      return false;
    }
    const label = tool === 'eraser' ? '消しゴム' : tool === 'brush' ? 'ブラシ' : 'ペン';
    const settings = { ...store.settings[tool] };
    if (tool !== 'eraser') settings.opacity = store.alpha;
    this.view.session = new PaintSession(layer, settings, erase, store.color, store.selection);
    const point = this.strokePoint(e);
    if (this.lastEndDoc !== store.doc) this.lastEnd = null;

    if (e.shiftKey) {
      const drag: Drag = {
        mode: 'line', label, press: point, pressScreen: this.screen(e),
        from: this.lastEnd, end: point, pressure: point.pressure,
      };
      this.drag = drag;
      this.updateLine(drag, e);
    } else {
      this.drag = { mode: 'stroke', label };
      this.stabilizer = new Stabilizer(settings.stabilizer);
      const first = this.stabilizer.add(point);
      this.paintSession.add([first]);
      this.lastEnd = first;
      this.lastEndDoc = store.doc;
      this.view.invalidate();
    }
    return true;
  }

  /** ドラッグしていれば押した点からの直線、していなければ直前の線の終点からの直線 */
  private updateLine(drag: Extract<Drag, { mode: 'line' }>, e: PointerEvent) {
    const point = this.strokePoint(e);
    const screen = this.screen(e);
    const dragged = Math.hypot(screen.x - drag.pressScreen.x, screen.y - drag.pressScreen.y) > LINE_DRAG_THRESHOLD;
    drag.pressure = Math.max(drag.pressure, e.type === 'pointerup' ? 0 : point.pressure);
    const from = dragged ? drag.press : drag.from ?? drag.press;
    drag.end = dragged ? point : drag.press;
    this.paintSession.setLine(
      { x: from.x, y: from.y, pressure: drag.pressure },
      { x: drag.end.x, y: drag.end.y, pressure: drag.pressure },
    );
    this.view.invalidate();
  }

  private move(e: PointerEvent) {
    if (this.touches.has(e.pointerId)) {
      this.touches.set(e.pointerId, this.screen(e));
      if (this.gesture && this.touches.size >= 2) {
        this.moveGesture();
        return;
      }
    }
    this.view.cursor = this.screen(e);
    const drag = this.drag;
    if (!drag || e.pointerId !== this.pointerId) {
      this.view.redraw();
      return;
    }
    if (drag.mode === 'pan') {
      const now = this.screen(e);
      this.view.pan(now.x - drag.last.x, now.y - drag.last.y);
      drag.last = now;
    } else if (drag.mode === 'rotate') {
      const c = this.view.center;
      const now = this.screen(e);
      this.view.rotateTo(drag.startRotation + Math.atan2(now.y - c.y, now.x - c.x) - drag.startAngle);
    } else if (drag.mode === 'line') {
      this.updateLine(drag, e);
    } else if (drag.mode === 'pick') {
      this.pick(e);
    } else if (drag.mode === 'transform') {
      this.transform?.drag(this.docPoint(e), e.shiftKey);
      this.view.invalidate();
    } else if (drag.mode === 'move') {
      const p = this.docPoint(e);
      drag.session.setOffset(p.x - drag.start.x, p.y - drag.start.y);
      this.view.invalidate();
    } else if (drag.mode === 'shape') {
      this.moveShape(drag, e);
    } else if (drag.mode === 'p5brush') {
      const events = e.getCoalescedEvents?.() ?? [];
      drag.stroke.add((events.length ? events : [e]).map((ev) => this.brushEvent(ev, 'move', drag.t0)));
    } else {
      const events = e.getCoalescedEvents?.() ?? [];
      const points = (events.length ? events : [e]).map((ev) => this.stabilizer!.add(this.strokePoint(ev)));
      this.paintSession.add(points);
      this.lastEnd = points[points.length - 1];
      this.view.invalidate();
    }
  }

  private up(e: PointerEvent) {
    if (this.touches.delete(e.pointerId) && this.touches.size < 2) this.gesture = null;
    const drag = this.drag;
    if (!drag || e.pointerId !== this.pointerId) return;
    this.drag = null;
    if (drag.mode === 'transform') {
      this.transform?.release();
      return;
    }
    if (drag.mode === 'p5brush') {
      void this.finishBrush(drag, e);
      return;
    }
    if (drag.mode === 'shape') this.finishShape(drag);
    if (drag.mode === 'move') {
      const entry = drag.session.commit();
      this.view.endSession();
      if (entry) {
        record(entry);
        store.emit('pixels');
      }
      return;
    }
    if (drag.mode !== 'stroke' && drag.mode !== 'line') return;
    const session = this.paintSession;
    if (drag.mode === 'stroke') {
      // 補正で遅れている分を、ペンの位置まで追いつかせる
      const tail = this.stabilizer!.finish();
      session.add(tail);
      if (tail.length) this.lastEnd = tail[tail.length - 1];
    }
    if (drag.mode === 'line') {
      this.lastEnd = drag.end;
      this.lastEndDoc = store.doc;
    }
    const entry = session.commit(drag.label);
    this.view.endSession();
    if (entry) {
      record(entry);
      store.emit('pixels');
      if (drag.label !== '消しゴム') store.useColor();
    }
  }

  private wheel(e: WheelEvent) {
    e.preventDefault();
    const at = this.screen(e);
    if (e.ctrlKey) {
      // トラックパッドのピンチは細かい値が続けて届き、マウスは大きい値が届く
      const delta = Math.max(-40, Math.min(40, e.deltaY));
      this.view.zoomBy(Math.exp(-delta * 0.008), at);
    } else if (e.deltaMode !== 0 || (Math.abs(e.deltaY) >= 50 && e.deltaX === 0)) {
      this.view.zoomBy(e.deltaY < 0 ? 1.2 : 1 / 1.2, at);
    } else {
      this.view.pan(-e.deltaX, -e.deltaY);
    }
  }
}
