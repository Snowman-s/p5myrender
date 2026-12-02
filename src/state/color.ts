/** 色の変換。描画色は #rrggbb と、別持ちのアルファ(0〜1)で表す */

export type Hsv = { h: number; s: number; v: number };

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const byte = (v: number) => Math.round(clamp(v, 0, 255));
const hex2 = (v: number) => byte(v).toString(16).padStart(2, '0');

export function rgbToHex(r: number, g: number, b: number): string {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** h は 0〜360、s と v は 0〜1 */
export function hsvToRgb({ h, s, v }: Hsv): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5) * 255, f(3) * 255, f(1) * 255].map(Math.round) as [number, number, number];
}

export function rgbToHsv(r: number, g: number, b: number): Hsv {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const d = max - Math.min(R, G, B);
  let h = 0;
  if (d > 0) {
    if (max === R) h = ((G - B) / d + 6) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

/** #rgb / #rrggbb / #rrggbbaa(# は省略可)。アルファが無ければ null */
export function parseColor(text: string): { hex: string; alpha: number | null } | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text.trim());
  if (!m) return null;
  let v = m[1].toLowerCase();
  if (v.length === 3) v = [...v].map((c) => c + c).join('');
  return {
    hex: `#${v.slice(0, 6)}`,
    alpha: v.length === 8 ? parseInt(v.slice(6), 16) / 255 : null,
  };
}

/** 6 桁。アルファが 1 でなければ 8 桁 */
export function formatColor(hex: string, alpha: number): string {
  return alpha >= 1 ? hex : `${hex}${hex2(alpha * 255)}`;
}
