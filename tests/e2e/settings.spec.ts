import { expect, test } from '@playwright/test';

test('p5 の時間切れ秒数を設定で変えられ、再読み込みしても覚えている', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
  await page.getByText('編集', { exact: true }).click();
  await page.getByRole('button', { name: '設定…' }).click();
  const input = page.getByLabel('p5 の時間切れ(秒)');
  await expect(input).toHaveValue('15');
  await input.fill('2');
  await page.getByRole('button', { name: 'OK' }).click();

  await page.getByRole('button', { name: '新規 p5 レイヤー' }).click();
  await page.evaluate(() => {
    const { store, commands } = (window as any).__app;
    store.activeLayer.p5.code = 'async function setup() { await new Promise(() => {}); }';
    void commands.p5.run(store.activeLayer);
  });
  await expect(page.getByRole('log')).toContainText('時間切れ(2 秒以内', { timeout: 10000 });

  await page.reload();
  await page.waitForFunction(() => '__app' in window);
  await page.getByText('編集', { exact: true }).click();
  await page.getByRole('button', { name: '設定…' }).click();
  await expect(page.getByLabel('p5 の時間切れ(秒)')).toHaveValue('2');
});

test('範囲外の秒数は確定できない', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
  await page.getByText('編集', { exact: true }).click();
  await page.getByRole('button', { name: '設定…' }).click();
  await page.getByLabel('p5 の時間切れ(秒)').fill('0');
  await page.getByRole('button', { name: 'OK' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});
