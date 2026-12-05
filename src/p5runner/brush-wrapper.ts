/**
 * p5 ブラシ用に、ユーザーのコードの後、p5 本体の前に iframe へ挿入するスクリプト。
 * iframe は線をまたいで使い続け、ペンの動きを受け取るたびに、その線の絵を ImageBitmap で返す
 */
export const BRUSH_WRAPPER_SOURCE = `
(() => {
  const D = window.__P5PAINT__;
  const pick = (name) => (typeof window[name] === 'function' ? window[name] : null);
  // let / const で定義した関数は window に載らないので、名前で探す
  const user = {
    setup: pick('setup'),
    start: pick('brushStart') || (typeof brushStart === 'function' ? brushStart : null),
    move: pick('brushMove') || (typeof brushMove === 'function' ? brushMove : null),
    end: pick('brushEnd') || (typeof brushEnd === 'function' ? brushEnd : null),
  };
  // 非表示の iframe では rAF が止まりうるので、p5 の描画ループには渡さない
  window.draw = undefined;
  window.SEED = D.seed;
  const post = (m, transfer) => parent.postMessage(Object.assign({ runId: D.runId }, m), '*', transfer || []);
  const fail = (e, seq) => post({ type: 'error', seq, message: String((e && e.message) || e), stack: e && e.stack });

  window.setup = async () => {
    try {
      if (!user.start && !user.move && !user.end) {
        throw new Error('brushMove(p) などのブラシの関数がありません');
      }
      pixelDensity(1);
      createCanvas(D.docW, D.docH);
      randomSeed(D.seed);
      noiseSeed(D.seed);
      if (user.setup) await user.setup();
      noLoop();
      post({ type: 'brushReady' });
    } catch (e) {
      fail(e);
    }
  };

  let stroke = null;
  const point = (ev) => {
    const s = stroke;
    const prev = s.last || ev;
    s.distance += Math.hypot(ev.x - prev.x, ev.y - prev.y);
    const p = {
      x: ev.x, y: ev.y, px: prev.x, py: prev.y,
      pressure: ev.pressure, tiltX: ev.tiltX, tiltY: ev.tiltY,
      size: s.size, color: s.color.slice(), index: s.index++, time: ev.t, distance: s.distance,
    };
    s.last = ev;
    return p;
  };

  addEventListener('message', async (e) => {
    const m = e.data;
    if (e.source !== parent || !m || m.runId !== D.runId || m.type !== 'stroke') return;
    try {
      for (const ev of m.events) {
        if (ev.kind === 'start') {
          // 前の線が途中で失敗していたら、その分の描き方を戻す
          if (stroke) pop();
          stroke = { size: ev.size, color: ev.color, index: 0, distance: 0, last: null };
          // 線ごとに白紙から描く。setup で決めた描き方は、線の中で変えても次の線では元に戻す
          clear();
          push();
          const p = point(ev);
          if (user.start) await user.start(p);
          else if (user.move) await user.move(p);
        } else if (ev.kind === 'move' && stroke) {
          const p = point(ev);
          if (user.move) await user.move(p);
        } else if (ev.kind === 'end' && stroke) {
          const p = point(ev);
          if (user.end) await user.end(p);
          pop();
          stroke = null;
        }
      }
      const canvas = drawingContext.canvas;
      // 外部の画像で汚れたキャンバスは、ここで読み出しに失敗させて本体に渡さない
      drawingContext.getImageData(0, 0, 1, 1);
      const bitmap = await createImageBitmap(canvas);
      post({ type: 'frame', seq: m.seq, bitmap }, [bitmap]);
    } catch (err) {
      fail(err, m.seq);
    }
  });
})();
`;
