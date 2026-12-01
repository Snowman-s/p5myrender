function setup() {
  const pitch = 8;      // 網点の間隔(px)
  const angle = 45;     // 角度
  const density = 0.5;  // 濃さ 0〜1
  noStroke(); fill(0);
  translate(width / 2, height / 2);
  rotate(radians(angle));
  const R = dist(0, 0, width, height) / 2 + pitch;
  for (let y = -R; y < R; y += pitch)
    for (let x = -R; x < R; x += pitch)
      circle(x, y, pitch * 1.13 * sqrt(density));
}
