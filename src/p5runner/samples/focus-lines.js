function setup() {
  const hole = 0.28;    // @param 0 0.6 0.01 中心の空白
  const count = 260;    // @param 40 800 1 線の数
  const weight = 3;     // @param 0.5 10 0.1 太さ
  const cx = width * 0.5, cy = height * 0.5;
  const inner = min(width, height) * hole;
  const R = dist(0, 0, width, height);
  noStroke(); fill(0);
  for (let i = 0; i < count; i++) {
    const a = random(TWO_PI);
    const r0 = inner * random(0.85, 1.4);
    const w = random(0.6, 3.2) * weight;
    const nx = -sin(a) * w, ny = cos(a) * w;
    triangle(cx + cos(a) * r0, cy + sin(a) * r0,
             cx + cos(a) * R + nx, cy + sin(a) * R + ny,
             cx + cos(a) * R - nx, cy + sin(a) * R - ny);
  }
}
