function setup() {
  const cx = width * 0.5, cy = height * 0.5;
  const inner = min(width, height) * 0.28;   // 中心の空白の半径
  const R = dist(0, 0, width, height);
  noStroke(); fill(0);
  for (let i = 0; i < 260; i++) {
    const a = random(TWO_PI);
    const r0 = inner * random(0.85, 1.4);
    const w = random(0.6, 3.2) * 3;
    const nx = -sin(a) * w, ny = cos(a) * w;
    triangle(cx + cos(a) * r0, cy + sin(a) * r0,
             cx + cos(a) * R + nx, cy + sin(a) * R + ny,
             cx + cos(a) * R - nx, cy + sin(a) * R - ny);
  }
}
