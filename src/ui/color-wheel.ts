/** 色相の輪と、その内側の彩度・明度の四角で色を選ぶ */
import { hexToRgb, hsvToRgb, rgbToHex, rgbToHsv, type Hsv } from '../state/color';

const SIZE = 168;
const RING = 18;
const OUTER = SIZE / 2 - 1;
const INNER = OUTER - RING;
/** 四角は輪の内側にぴったり収まる大きさにして、少し余白を取る */
const HALF = (INNER * Math.SQRT1_2) - 3;

export interface ColorWheel {
  el: HTMLCanvasElement;
  /** 外から色が変わったときに表示を合わせる */
  set(hex: string): void;
}

export function createColorWheel(onPick: (hex: string) => void): ColorWheel {
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const el = document.createElement('canvas');
  el.className = 'color-wheel';
  el.width = SIZE * dpr;
  el.height = SIZE * dpr;
  el.style.width = `${SIZE}px`;
  el.style.height = `${SIZE}px`;
  el.setAttribute('aria-label', 'カラーサークル');
  el.setAttribute('role', 'img');
  const ctx = el.getContext('2d')!;

  // 無彩色では色相が決まらないので、操作中の値を自分で持っておく
  let hsv: Hsv = { h: 0, s: 0, v: 0 };
  let ringImage: ImageData | null = null;

  const px = (x: number) => x * dpr;

  function buildRing() {
    const img = ctx.createImageData(el.width, el.height);
    const c = el.width / 2;
    for (let y = 0; y < el.height; y++) {
      for (let x = 0; x < el.width; x++) {
        const dx = x + 0.5 - c;
        const dy = y + 0.5 - c;
        const d = Math.hypot(dx, dy) / dpr;
        if (d > OUTER + 0.5 || d < INNER - 0.5) continue;
        const h = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
        const [r, g, b] = hsvToRgb({ h, s: 1, v: 1 });
        // 輪の縁をなめらかにする
        const edge = Math.min(1, OUTER + 0.5 - d, d - (INNER - 0.5));
        const i = (y * el.width + x) * 4;
        img.data.set([r, g, b, Math.round(255 * edge)], i);
      }
    }
    return img;
  }

  function draw() {
    ringImage ??= buildRing();
    ctx.clearRect(0, 0, el.width, el.height);
    ctx.putImageData(ringImage, 0, 0);

    const c = SIZE / 2;
    const x0 = px(c - HALF);
    const side = px(HALF * 2);
    const hue = ctx.createLinearGradient(x0, 0, x0 + side, 0);
    hue.addColorStop(0, '#fff');
    hue.addColorStop(1, `rgb(${hsvToRgb({ h: hsv.h, s: 1, v: 1 })})`);
    ctx.fillStyle = hue;
    ctx.fillRect(x0, x0, side, side);
    const dark = ctx.createLinearGradient(0, x0, 0, x0 + side);
    dark.addColorStop(0, 'rgba(0,0,0,0)');
    dark.addColorStop(1, '#000');
    ctx.fillStyle = dark;
    ctx.fillRect(x0, x0, side, side);

    // 現在の位置の印は、どの色の上でも見えるように白と黒の二重にする
    const mark = (x: number, y: number, r: number) => {
      for (const [w, color] of [[3, '#000'], [1.5, '#fff']] as const) {
        ctx.lineWidth = px(w);
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.arc(px(x), px(y), px(r), 0, Math.PI * 2);
        ctx.stroke();
      }
    };
    const a = (hsv.h * Math.PI) / 180;
    const mid = (INNER + OUTER) / 2;
    mark(c + Math.cos(a) * mid, c + Math.sin(a) * mid, RING / 2 - 2);
    mark(c - HALF + hsv.s * HALF * 2, c - HALF + (1 - hsv.v) * HALF * 2, 5);
  }

  type Mode = 'ring' | 'square';
  let mode: Mode | null = null;

  function localPoint(e: PointerEvent) {
    const r = el.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * SIZE, y: ((e.clientY - r.top) / r.height) * SIZE };
  }

  function apply(e: PointerEvent) {
    const { x, y } = localPoint(e);
    const c = SIZE / 2;
    if (mode === 'ring') {
      hsv.h = ((Math.atan2(y - c, x - c) * 180) / Math.PI + 360) % 360;
    } else {
      hsv.s = Math.min(1, Math.max(0, (x - (c - HALF)) / (HALF * 2)));
      hsv.v = 1 - Math.min(1, Math.max(0, (y - (c - HALF)) / (HALF * 2)));
    }
    draw();
    onPick(rgbToHex(...hsvToRgb(hsv)));
  }

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const { x, y } = localPoint(e);
    const c = SIZE / 2;
    const d = Math.hypot(x - c, y - c);
    // 押した場所で操作対象を決め、ドラッグ中は変えない
    if (d >= INNER - 2 && d <= OUTER + 2) mode = 'ring';
    else if (Math.abs(x - c) <= HALF + 2 && Math.abs(y - c) <= HALF + 2) mode = 'square';
    else return;
    el.setPointerCapture(e.pointerId);
    e.preventDefault();
    apply(e);
  });
  el.addEventListener('pointermove', (e) => { if (mode) apply(e); });
  const end = () => { mode = null; };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);

  return {
    el,
    set(hex) {
      const [r, g, b] = hexToRgb(hex);
      // 自分が出した色なら、色相を保ったままにする(無彩色で色相が 0 に戻るのを防ぐ)
      const mine = hsvToRgb(hsv);
      if (mine[0] !== r || mine[1] !== g || mine[2] !== b) {
        const next = rgbToHsv(r, g, b);
        hsv = { h: next.s === 0 || next.v === 0 ? hsv.h : next.h, s: next.s, v: next.v };
      }
      draw();
    },
  };
}
