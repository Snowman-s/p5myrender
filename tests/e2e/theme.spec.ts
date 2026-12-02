import { expect, test } from '@playwright/test';

test('配色を切り替えられ、再読み込みしても覚えている', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const editorBg = () => page.evaluate(() => getComputedStyle(document.querySelector('.cm-editor')!).backgroundColor);
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  const darkBg = await bg();
  const darkEditor = await editorBg();

  await page.getByText('表示', { exact: true }).click();
  await page.getByRole('button', { name: /配色を切り替え/ }).click();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
  expect(await bg()).not.toBe(darkBg);
  // エディタも明るくなる
  expect(await editorBg()).not.toBe(darkEditor);

  await page.reload();
  await page.waitForFunction(() => '__app' in window);
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');

  // 描画領域の外観と、他の操作に影響しない
  await page.getByText('表示', { exact: true }).click();
  await page.getByRole('button', { name: /配色を切り替え/ }).click();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  expect(await bg()).toBe(darkBg);
  expect(errors).toEqual([]);
});
