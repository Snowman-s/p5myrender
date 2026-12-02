import { expect, test } from '@playwright/test';

test.describe('幅 1000px 未満', () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test('ツールの設定とレイヤーのパネルは、引き出し式になる', async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => '__app' in window);
    const x = async (sel: string) => (await page.locator(sel).boundingBox())!.x;
    const w = async (sel: string) => (await page.locator(sel).boundingBox())!.width;

    // 閉じている間は画面の外にあり、描画領域が広い
    expect(await x('.right')).toBeGreaterThanOrEqual(800);
    expect(await x('.tool-props')).toBeLessThan(0);
    expect(await w('.canvas-area')).toBeGreaterThan(700);

    await page.locator('[data-drawer="drawer-right-open"]').click();
    await expect.poll(() => x('.right')).toBeLessThan(800 - 200);
    expect(await page.locator('[data-drawer="drawer-right-open"]').getAttribute('aria-pressed')).toBe('true');
    // もう一方を開くと、こちらは閉じる
    await page.locator('[data-drawer="drawer-props-open"]').click();
    await expect.poll(() => x('.right')).toBeGreaterThanOrEqual(800);
    await expect.poll(() => x('.tool-props')).toBeGreaterThanOrEqual(40);
    // 中のボタンが押せる
    await page.locator('.size-presets [data-size="30"]').click();
    expect(await page.evaluate(() => (window as any).__app.store.settings.pen.size)).toBe(30);

    // 描画領域を触ると閉じる
    const box = (await page.getByTestId('view').boundingBox())!;
    await page.mouse.move(box.x + 400, box.y + 200);
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(() => x('.tool-props')).toBeLessThan(0);
  });
});

test('幅 1000px 以上では、従来どおり常に表示する', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
  await expect(page.locator('.right')).toBeVisible();
  const box = (await page.locator('.right').boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(1440);
  expect(box.x).toBeGreaterThan(1000);
  await expect(page.locator('.drawer-toggles')).toBeHidden();
});
