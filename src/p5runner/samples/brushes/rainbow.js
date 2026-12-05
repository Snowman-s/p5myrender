// 描いた長さで色相が変わる線(描画色は不透明度だけを使う)
const cycle = 600;  // @param 50 3000 10 色相が一周する長さ(px)

function setup() {
  colorMode(HSB, 360, 100, 100, 1);
}

function brushMove(p) {
  stroke(((p.distance / cycle) * 360) % 360, 80, 100, p.color[3] / 255);
  strokeWeight(max(1, p.size * p.pressure));
  line(p.px, p.py, p.x, p.y);
}
