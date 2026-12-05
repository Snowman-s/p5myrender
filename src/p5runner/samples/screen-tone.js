function setup() {
  const pitch = 8;      // @param 3 32 1 網点の間隔(px)
  const angle = 45;     // @param 0 90 1 角度
  const density = 0.5;  // @param 0 1 0.01 濃さ
  noStroke(); fill(0);
  translate(width / 2, height / 2);
  rotate(radians(angle));
  const R = dist(0, 0, width, height) / 2 + pitch;
  for (let y = -R; y < R; y += pitch)
    for (let x = -R; x < R; x += pitch)
      circle(x, y, pitch * 1.13 * sqrt(density));
}
