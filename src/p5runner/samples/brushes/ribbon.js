// p5 ブラシ: ペンの動きに合わせて呼ばれる関数を書きます
//   brushStart(p) 描き始め / brushMove(p) 動くたび / brushEnd(p) 離したとき(どれも省略可)
//   p.x, p.y 今の位置   p.px, p.py 前の位置   p.pressure 筆圧(0〜1)
//   p.size ブラシのサイズ   p.color 描画色 [r, g, b, a]   p.distance 描き始めからの長さ
// 線ごとに透明な紙に描き、ペンを離すとレイヤーに描き込みます
const thin = 0.2;   // @param 0 1 0.01 筆圧 0 のときの太さ(割合)

function brushMove(p) {
  stroke(p.color);
  strokeWeight(max(1, p.size * lerp(thin, 1, p.pressure)));
  line(p.px, p.py, p.x, p.y);
}
