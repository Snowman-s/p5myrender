/** ペン・マウス・ホイールの入力(SPEC §6.5) */
import { PaintSession } from '../engine/paint-session';
import { screenToDoc, type Point } from '../engine/view';
import type { StrokePoint } from '../engine/stroke';
import { record } from '../state/actions';
import { store } from '../state/store';
import type { CanvasView } from '../ui/canvas-view';
import { toast } from '../ui/toast';
import { keys } from './modifiers';

type Drag =
  | { mode: 'stroke'; label: string }
  | { mode: 'line'; label: string; press: StrokePoint; pressScreen: Point; from: Point | null; end: Point; pressure: number }
  | { mode: 'pan'; last: Point }
  | { mode: 'rotate'; startAngle: number; startRotation: number };

/** ペンの消しゴム側(テールスイッチ) */
const TAIL_BUTTONS = 32;
const TAIL_BUTTON = 5;
const LINE_DRAG_THRESHOLD = 4;

export class PointerInput {
  private drag: Drag | null = null;
  private pointerId = -1;
  private lastEnd: Point | null = null;
  private lastEndDoc = store.doc;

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
    return this.drag !== null;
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

  private down(e: PointerEvent) {
    if (this.drag) return;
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
    } else if (!this.beginStroke(e)) {
      return;
    }
    this.pointerId = e.pointerId;
    this.view.canvas.setPointerCapture(e.pointerId);
  }

  private beginStroke(e: PointerEvent): boolean {
    const tail = e.pointerType === 'pen' && ((e.buttons & TAIL_BUTTONS) !== 0 || e.button === TAIL_BUTTON);
    const tool = tail || store.tool === 'eraser' ? 'eraser' : 'pen';
    const layer = store.activeLayer;
    if (layer.kind === 'p5') {
      toast('p5 レイヤーには描けません。ラスタライズするか新しいレイヤーに描いてください');
      return false;
    }
    if (!layer.visible) {
      toast('非表示のレイヤーには描けません');
      return false;
    }
    const erase = tool === 'eraser';
    const label = erase ? '消しゴム' : 'ペン';
    const settings = { ...store.settings[tool] };
    if (!erase) settings.opacity = store.alpha;
    this.view.session = new PaintSession(layer, settings, erase, store.color);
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
      this.view.session.add([point]);
      this.lastEnd = point;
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
    this.view.session!.setLine(
      { x: from.x, y: from.y, pressure: drag.pressure },
      { x: drag.end.x, y: drag.end.y, pressure: drag.pressure },
    );
    this.view.invalidate();
  }

  private move(e: PointerEvent) {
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
    } else {
      const events = e.getCoalescedEvents?.() ?? [];
      const points = (events.length ? events : [e]).map((ev) => this.strokePoint(ev));
      this.view.session!.add(points);
      this.lastEnd = points[points.length - 1];
      this.view.invalidate();
    }
  }

  private up(e: PointerEvent) {
    const drag = this.drag;
    if (!drag || e.pointerId !== this.pointerId) return;
    this.drag = null;
    if (drag.mode !== 'stroke' && drag.mode !== 'line') return;
    const session = this.view.session!;
    if (drag.mode === 'line') {
      this.lastEnd = drag.end;
      this.lastEndDoc = store.doc;
    }
    const entry = session.commit(drag.label);
    this.view.endSession();
    if (entry) {
      record(entry);
      store.emit('pixels');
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
