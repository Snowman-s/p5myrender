import { expect, test, type CDPSession, type Page } from '@playwright/test';

test.use({ hasTouch: true });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
});

const view = (page: Page) => page.evaluate(() => ({ ...(window as any).__app.store.view }));
const layerAlpha = (page: Page) =>
  page.evaluate(() => {
    const c = (window as any).__app.store.activeLayer.canvas as HTMLCanvasElement;
    return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0);
  });

/** 画面の位置に、実際のタッチ入力(複数の指)を送る */
async function touch(cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number; id: number }[]) {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : points });
}

async function canvasCenter(page: Page) {
  const box = (await page.getByTestId('view').boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('指 1 本は描画になる', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  const c = await canvasCenter(page);
  await touch(cdp, 'touchStart', [{ x: c.x, y: c.y, id: 1 }]);
  for (let i = 1; i <= 5; i++) await touch(cdp, 'touchMove', [{ x: c.x + i * 10, y: c.y, id: 1 }]);
  await touch(cdp, 'touchEnd', []);
  expect(await layerAlpha(page)).toBe(true);
});

test('2 本指で、描きかけの線を捨てて、拡大縮小する', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  const c = await canvasCenter(page);
  const before = await view(page);
  await touch(cdp, 'touchStart', [{ x: c.x - 50, y: c.y, id: 1 }]);
  await touch(cdp, 'touchMove', [{ x: c.x - 40, y: c.y, id: 1 }]);
  // 2 本目が触れた時点で、描きかけの線は確定せずに捨てる
  await touch(cdp, 'touchStart', [{ x: c.x - 40, y: c.y, id: 1 }, { x: c.x + 50, y: c.y, id: 2 }]);
  // 指の間隔を 90 から 180 に広げ、中点を右に 30 動かす
  for (let i = 1; i <= 6; i++) {
    const f = i / 6;
    await touch(cdp, 'touchMove', [
      { x: c.x - 40 - 45 * f + 30 * f, y: c.y, id: 1 },
      { x: c.x + 50 + 45 * f + 30 * f, y: c.y, id: 2 },
    ]);
  }
  await touch(cdp, 'touchEnd', []);
  const after = await view(page);
  expect(after.zoom / before.zoom).toBeGreaterThan(1.9);
  expect(after.zoom / before.zoom).toBeLessThan(2.1);
  expect(Math.abs(after.rotation - before.rotation)).toBeLessThan(0.01);
  expect(await layerAlpha(page)).toBe(false);
  // 描画もできなくなっていない
  await touch(cdp, 'touchStart', [{ x: c.x, y: c.y, id: 3 }]);
  for (let i = 1; i <= 4; i++) await touch(cdp, 'touchMove', [{ x: c.x + i * 10, y: c.y, id: 3 }]);
  await touch(cdp, 'touchEnd', []);
  expect(await layerAlpha(page)).toBe(true);
});

test('2 本指で回転する', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  const c = await canvasCenter(page);
  const before = await view(page);
  await touch(cdp, 'touchStart', [{ x: c.x - 80, y: c.y, id: 1 }, { x: c.x + 80, y: c.y, id: 2 }]);
  // 中心まわりに 30 度回す
  const r = 80;
  for (let i = 1; i <= 6; i++) {
    const a = ((30 * Math.PI) / 180) * (i / 6);
    await touch(cdp, 'touchMove', [
      { x: c.x - r * Math.cos(a), y: c.y - r * Math.sin(a), id: 1 },
      { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a), id: 2 },
    ]);
  }
  await touch(cdp, 'touchEnd', []);
  const after = await view(page);
  expect(after.rotation - before.rotation).toBeCloseTo((30 * Math.PI) / 180, 1);
  expect(after.zoom).toBeCloseTo(before.zoom, 2);
});
