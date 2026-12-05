// キャンバスの中心のまわりに回して描く(万華鏡・対称定規の代わり)
const copies = 6;     // @param 1 24 1 回転の数
const mirror = true;  // @param 鏡写しも描く

function brushMove(p) {
  stroke(p.color);
  strokeWeight(max(1, p.size * p.pressure));
  const cx = width / 2, cy = height / 2;
  for (let i = 0; i < copies; i++) {
    push();
    translate(cx, cy);
    rotate((TWO_PI * i) / copies);
    line(p.px - cx, p.py - cy, p.x - cx, p.y - cy);
    if (mirror) {
      scale(-1, 1);
      line(p.px - cx, p.py - cy, p.x - cx, p.y - cy);
    }
    pop();
  }
}
