function setup() {
  const scale = 0.003;
  noFill(); stroke(0, 70); strokeWeight(1.5);
  for (let i = 0; i < 1200; i++) {
    let x = random(width), y = random(height);
    beginShape();
    for (let s = 0; s < 40; s++) {
      vertex(x, y);
      const a = noise(x * scale, y * scale) * TWO_PI * 2;
      x += cos(a) * 5;
      y += sin(a) * 5;
    }
    endShape();
  }
}
