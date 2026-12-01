// 大きいドキュメントでの所要時間を記録する(合否は緩く、値の確認が目的)
import { expect, test } from '@playwright/test';

for (const [label, w, h] of [['1920x1080', 1920, 1080], ['A4 350dpi', 2894, 4093]] as const) {
  test(`速度 ${label}`, async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => '__app' in window);
    const times = await page.evaluate(async ([dw, dh]) => {
      const { commands, store } = (window as any).__app;
      commands.newDocument(dw, dh, '#ffffff');
      const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await frame();

      // 10 レイヤーの状態で、描画中の 1 フレーム分の合成と表示にかかる時間を測る
      for (let i = 0; i < 9; i++) (document.querySelector('[aria-label="新規ラスターレイヤー (Ctrl+Shift+N)"]') as HTMLElement).click();
      await frame();
      const el = document.querySelector<HTMLCanvasElement>('.view-canvas')!;
      const box = el.getBoundingClientRect();
      el.setPointerCapture = () => {};
      const fire = (type: string, i: number, buttons: number) =>
        el.dispatchEvent(new PointerEvent(type, {
          pointerId: 7, pointerType: 'pen', button: type === 'pointermove' ? -1 : 0, buttons, pressure: 0.8,
          clientX: box.x + 100 + i * 8, clientY: box.y + box.height / 2, bubbles: true, cancelable: true,
        }));
      fire('pointerdown', 0, 1);
      const perFrame: number[] = [];
      for (let i = 1; i <= 30; i++) {
        let t = performance.now();
        fire('pointermove', i, 1);
        commands.view.render();
        // GPU の描画を待たせるために 1 画素読む
        el.getContext('2d')!.getImageData(0, 0, 1, 1);
        perFrame.push(performance.now() - t);
        await new Promise((r) => requestAnimationFrame(r));
      }
      let t = performance.now();
      fire('pointerup', 31, 0);
      const commit = performance.now() - t;

      const editorRun = async (code: string) => {
        store.draftCode = code;
        const start = performance.now();
        await commands.p5.runActive();
        return performance.now() - start;
      };
      const p5Plain = await editorRun('function setup() { circle(100, 100, 50); }');
      commands.p5.abortAll();
      store.activeLayer.p5.code = 'function setup() { image(BELOW, 0, 0); filter(INVERT); }';
      t = performance.now();
      await commands.p5.run(store.activeLayer);
      const p5Below = performance.now() - t;
      const slowest = perFrame.indexOf(Math.max(...perFrame));
      perFrame.sort((a, b) => a - b);
      return {
        frameMedianMs: Math.round(perFrame[15]), frameMaxMs: Math.round(perFrame[29]), slowestFrame: slowest,
        strokeCommitMs: Math.round(commit), p5RunMs: Math.round(p5Plain), p5BelowMs: Math.round(p5Below),
        ok: store.activeLayer.p5.lastRun?.ok,
      };
    }, [w, h] as const);
    console.log(label, JSON.stringify(times));
    expect(times.ok).toBe(true);
  });
}
