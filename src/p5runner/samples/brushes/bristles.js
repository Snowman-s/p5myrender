// 何本もの毛で描く筆。毛の並びは描き始めに決める
const count = 24;   // @param 3 80 1 毛の数
const dry = 0.3;    // @param 0 1 0.01 かすれ
let hairs = [];

function brushStart(p) {
  hairs = [];
  for (let i = 0; i < count; i++) {
    hairs.push({ dx: randomGaussian() * 0.25, dy: randomGaussian() * 0.25, w: random(0.5, 1.5) });
  }
  brushMove(p);
}

function brushMove(p) {
  const [r, g, b, a] = p.color;
  const s = p.size * p.pressure;
  stroke(r, g, b, a * 0.6);
  for (const h of hairs) {
    // 筆圧が弱いほど、ところどころ毛が紙に付かない
    if (random() < dry * (1 - p.pressure)) continue;
    strokeWeight(h.w * max(0.5, p.size / 20));
    line(p.px + h.dx * s, p.py + h.dy * s, p.x + h.dx * s, p.y + h.dy * s);
  }
}
