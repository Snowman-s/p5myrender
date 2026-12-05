function setup() {
  const scale = 0.003;  // @param 0.0005 0.01 0.0001 流れの細かさ
  const count = 1200;   // @param 100 4000 1 線の数
  const len = 40;       // @param 5 150 1 線の長さ
  noFill(); stroke(0, 70); strokeWeight(1.5);
  for (let i = 0; i < count; i++) {
    let x = random(width), y = random(height);
    beginShape();
    for (let s = 0; s < len; s++) {
      vertex(x, y);
      const a = noise(x * scale, y * scale) * TWO_PI * 2;
      x += cos(a) * 5;
      y += sin(a) * 5;
    }
    endShape();
  }
}
