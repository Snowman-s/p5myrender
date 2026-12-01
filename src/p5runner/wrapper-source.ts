/**
 * ユーザーのコードの後、p5 本体の前に iframe へ挿入するスクリプト。
 * キャンバスの準備、1 回だけの実行、結果の画素の返送を受け持つ。
 */
export const WRAPPER_SOURCE = `
(() => {
  const D = window.__P5PAINT__;
  const userSetup = typeof window.setup === 'function' ? window.setup : null;
  const userDraw = typeof window.draw === 'function' ? window.draw : null;
  // 非表示の iframe では rAF が止まりうるので、p5 の描画ループには渡さない
  window.draw = undefined;
  window.SEED = D.seed;
  window.setup = async () => {
    const t0 = performance.now();
    try {
      pixelDensity(1);
      createCanvas(D.docW, D.docH);
      randomSeed(D.seed);
      noiseSeed(D.seed);
      if (D.below) {
        const img = createImage(D.docW, D.docH);
        img.loadPixels();
        img.pixels.set(new Uint8ClampedArray(D.below));
        img.updatePixels();
        window.BELOW = img;
      }
      if (userSetup) await userSetup();
      if (userDraw) await userDraw();
      noLoop();
      const src = drawingContext && drawingContext.canvas;
      if (!src || !src.isConnected) throw new Error('キャンバスがありません(noCanvas() を呼んでいませんか？)');
      const out = document.createElement('canvas');
      out.width = D.docW;
      out.height = D.docH;
      const octx = out.getContext('2d', { willReadFrequently: true });
      // ImageBitmap だと汚染が親に伝わるので、必ず画素を読み出して返す
      octx.drawImage(src, 0, 0, width, height);
      const px = octx.getImageData(0, 0, D.docW, D.docH);
      parent.postMessage({ type: 'done', runId: D.runId, buf: px.data.buffer, ms: performance.now() - t0 }, '*', [px.data.buffer]);
    } catch (e) {
      parent.postMessage({ type: 'error', runId: D.runId, message: String((e && e.message) || e), stack: e && e.stack }, '*');
    }
  };
})();
`;
