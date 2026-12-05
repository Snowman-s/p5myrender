function setup() {
  const gap = 64;           // @param 16 160 1 間隔
  const size = 0.45;        // @param 0.05 1 0.01 大きさ
  const ink = '#ed225d';    // @param 色
  noStroke(); fill(ink);
  for (let row = 0, y = 0; y < height + gap; row++, y += gap * 0.866) {
    for (let x = row % 2 ? gap / 2 : 0; x < width + gap; x += gap) {
      circle(x, y, gap * size);
    }
  }
}
