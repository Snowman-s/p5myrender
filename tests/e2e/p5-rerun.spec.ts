import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
});

const composed = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => {
    const { store, renderDocument } = (window as any).__app;
    return Array.from(renderDocument(store.doc, true).getContext('2d').getImageData(px, py, 1, 1).data);
  }, [x, y]);

const setCode = (page: Page, index: number, code: string) =>
  page.evaluate(([i, c]) => {
    const { store } = (window as any).__app;
    store.doc.layers[i as number].p5.code = c;
    store.emit('doc');
  }, [index, code] as const);

test('F-P5-9 すべての p5 レイヤーを下から順に再実行する', async ({ page }) => {
  await page.getByRole('button', { name: '新規 p5 レイヤー' }).click();
  await page.getByRole('button', { name: '新規 p5 レイヤー' }).click();
  expect(await page.evaluate(() => (window as any).__app.store.doc.layers.map((l: any) => l.kind))).toEqual(['raster', 'p5', 'p5']);
  // 下は赤、上は下の絵を反転する(BELOW)
  await setCode(page, 1, 'function setup() { background(255, 0, 0); }');
  await setCode(page, 2, 'function setup() { image(BELOW, 0, 0); filter(INVERT); }');

  await page.getByTestId('run-all').click();
  await expect.poll(() => composed(page, 100, 100)).toEqual([0, 255, 255, 255]);

  // 下のコードを変えて再実行すると、上の結果もそれに合わせて作り直される
  await setCode(page, 1, 'function setup() { background(0, 255, 0); }');
  await page.getByTestId('run-all').click();
  await expect.poll(() => composed(page, 100, 100)).toEqual([255, 0, 255, 255]);
  const stale = await page.evaluate(() => (window as any).__app.store.doc.layers.map((l: any) => !!l.p5 && l.p5.renderedKey === null));
  expect(stale).toEqual([false, false, false]);
});

test('p5 レイヤーが無いときは通知する', async ({ page }) => {
  await page.getByTestId('run-all').click();
  await expect(page.locator('.toast')).toContainText('p5 レイヤーがありません');
});
