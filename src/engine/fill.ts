/** 塗りつぶし(SPEC §6.7): 塗る範囲を求める部分。画素の読み書きは呼び出し側で行う */
import type { Rect } from './pixel-entry';

export interface Region {
  /** 範囲の囲み矩形の外は常に 0。幅 × 高さ分の 1 byte/画素 */
  mask: Uint8Array;
  rect: Rect;
}

/**
 * クリックした点と「RGBA 各成分の差の最大値 ≤ tolerance」でつながる範囲を、
 * スキャンライン方式で求める。
 */
export function floodRegion(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  sx: number,
  sy: number,
  tolerance: number,
): Region {
  const mask = new Uint8Array(width * height);
  const o = (sy * width + sx) * 4;
  const r = data[o], g = data[o + 1], b = data[o + 2], a = data[o + 3];
  const same = (i: number) => {
    const k = i * 4;
    return Math.abs(data[k] - r) <= tolerance && Math.abs(data[k + 1] - g) <= tolerance
      && Math.abs(data[k + 2] - b) <= tolerance && Math.abs(data[k + 3] - a) <= tolerance;
  };
  let x0 = sx, y0 = sy, x1 = sx, y1 = sy;
  const stack: number[] = [sx, sy];
  while (stack.length) {
    const y = stack.pop()!;
    const x = stack.pop()!;
    const row = y * width;
    if (mask[row + x] || !same(row + x)) continue;
    let left = x;
    while (left > 0 && !mask[row + left - 1] && same(row + left - 1)) left--;
    let right = x;
    while (right < width - 1 && !mask[row + right + 1] && same(row + right + 1)) right++;
    mask.fill(1, row + left, row + right + 1);
    x0 = Math.min(x0, left); x1 = Math.max(x1, right);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    for (const ny of [y - 1, y + 1]) {
      if (ny < 0 || ny >= height) continue;
      // 隣の行は、つながっている区間ごとに 1 点だけ積む
      let inRun = false;
      for (let nx = left; nx <= right; nx++) {
        const ok = !mask[ny * width + nx] && same(ny * width + nx);
        if (ok && !inRun) stack.push(nx, ny);
        inRun = ok;
      }
    }
  }
  return { mask, rect: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } };
}

/**
 * 範囲を 8 方向に 1px ずつ、n 回広げる(n < 0 なら縮める)。
 * 計算は囲み矩形(広げる分だけ大きくして、ドキュメント内に収めたもの)の中だけで行う。
 */
export function resizeRegion(region: Region, width: number, height: number, n: number): Region {
  if (n === 0) return region;
  const grow = n > 0;
  let { x, y, w, h } = region.rect;
  const steps = Math.abs(n);
  if (grow) {
    const x0 = Math.max(0, x - steps), y0 = Math.max(0, y - steps);
    const x1 = Math.min(width, x + w + steps), y1 = Math.min(height, y + h + steps);
    ({ x, y, w, h } = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  }
  let cur: Uint8Array = region.mask;
  let next: Uint8Array = new Uint8Array(cur.length);
  for (let i = 0; i < steps; i++) {
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        // 広げるときは近傍に塗られた点があれば塗り、縮めるときは近傍に塗られていない点があれば外す
        const target = grow ? 1 : 0;
        let value = 1 - target;
        search: for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = xx + dx, ny = yy + dy;
            // 縮めるときは、ドキュメントの外を「塗られていない」とみなす
            const on = nx >= 0 && ny >= 0 && nx < width && ny < height ? cur[ny * width + nx] : 0;
            if (on === target) { value = target; break search; }
          }
        }
        next[yy * width + xx] = value;
      }
    }
    [cur, next] = [next, cur];
  }
  return { mask: cur, rect: { x, y, w, h } };
}
