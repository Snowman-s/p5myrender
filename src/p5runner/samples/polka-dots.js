function setup() {
  const gap = 64;
  noStroke(); fill(237, 34, 93);
  for (let row = 0, y = 0; y < height + gap; row++, y += gap * 0.866) {
    for (let x = row % 2 ? gap / 2 : 0; x < width + gap; x += gap) {
      circle(x, y, gap * 0.45);
    }
  }
}
