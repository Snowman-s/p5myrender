// 描画色のまわりの色の粒をばらまく
const spread = 2;   // @param 0 6 0.1 散らばり(サイズの倍数)
const amount = 3;   // @param 1 20 1 1 回に置く数
const jitter = 40;  // @param 0 120 1 色のゆらぎ

function brushMove(p) {
  noStroke();
  const [r, g, b, a] = p.color;
  for (let i = 0; i < amount; i++) {
    fill(r + random(-jitter, jitter), g + random(-jitter, jitter), b + random(-jitter, jitter), a);
    const d = random(p.size * spread);
    const angle = random(TWO_PI);
    circle(p.x + cos(angle) * d, p.y + sin(angle) * d, random(0.2, 0.6) * p.size * p.pressure);
  }
}
