// 下のレイヤーを網点にする(BELOW を使う)
function setup() {
  const step = 12;      // @param 4 40 1 網点の間隔(px)
  const ink = '#141414'; // @param 網点の色
  BELOW.loadPixels();
  const p = BELOW.pixels, W = BELOW.width;
  noStroke(); fill(ink);
  for (let y = 0; y < height; y += step) {
    for (let x = (y / step) % 2 ? step / 2 : 0; x < width; x += step) {
      const i = (floor(y) * W + floor(x)) * 4;
      const lum = (0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]) / 255;
      const dark = (1 - lum) * (p[i + 3] / 255);
      circle(x, y, step * 1.2 * sqrt(dark));
    }
  }
}
