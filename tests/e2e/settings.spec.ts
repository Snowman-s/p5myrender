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

async function openSettings(page: import('@playwright/test').Page) {
  await page.getByText('編集', { exact: true }).click();
  await page.getByRole('button', { name: '設定…' }).click();
}
const tool = (page: import('@playwright/test').Page) => page.evaluate(() => (window as any).__app.store.tool);

test('ショートカットを変更すると、新しいキーで効き、古いキーは効かなくなる', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
  await openSettings(page);
  await page.locator('[data-action="tool.pen"]').click();
  await page.keyboard.press('q');
  await expect(page.locator('[data-action="tool.pen"]')).toHaveText('Q');
  await page.getByRole('button', { name: 'キャンセル' }).click();

  await page.keyboard.press('e');
  expect(await tool(page)).toBe('eraser');
  await page.keyboard.press('q');
  expect(await tool(page)).toBe('pen');
  await page.keyboard.press('e');
  await page.keyboard.press('p');
  expect(await tool(page)).toBe('eraser');
  // ツールチップも追従する
  await expect(page.locator('[data-tool="pen"]')).toHaveAttribute('title', 'ペン (Q)');

  // 再読み込みしても覚えている。既定に戻せる
  await page.reload();
  await page.waitForFunction(() => '__app' in window);
  await page.keyboard.press('q');
  expect(await tool(page)).toBe('pen');
  await openSettings(page);
  await page.getByTestId('reset-shortcuts').click();
  await expect(page.locator('[data-action="tool.pen"]')).toHaveText('P');
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await page.keyboard.press('e');
  await page.keyboard.press('p');
  expect(await tool(page)).toBe('pen');
});

test('ほかの操作と重なるキーや、固定のキーは割り当てられない', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
  await openSettings(page);
  const pen = page.locator('[data-action="tool.pen"]');
  await pen.click();
  await page.keyboard.press('b');
  await expect(page.getByRole('status').filter({ hasText: 'ブラシ' })).toContainText('使われています');
  await expect(pen).toHaveText('キーを押してください…');
  await page.keyboard.press('Control+s');
  await expect(page.getByRole('status').filter({ hasText: '割り当てられません' })).toBeVisible();
  // Esc でやめると、元のキーのまま
  await page.keyboard.press('Escape');
  await expect(pen).toHaveText('P');
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('変更したキーで取り消しなどの編集操作もできる', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
  await openSettings(page);
  await page.locator('[data-action="edit.undo"]').click();
  await page.keyboard.press('Control+u');
  await expect(page.locator('[data-action="edit.undo"]')).toHaveText('Ctrl+U');
  await page.getByRole('button', { name: 'キャンセル' }).click();

  await page.getByRole('button', { name: /新規ラスターレイヤー/ }).click();
  expect(await page.evaluate(() => (window as any).__app.store.doc.layers.length)).toBe(2);
  await page.keyboard.press('Control+z');
  expect(await page.evaluate(() => (window as any).__app.store.doc.layers.length)).toBe(2);
  await page.keyboard.press('Control+u');
  expect(await page.evaluate(() => (window as any).__app.store.doc.layers.length)).toBe(1);
});
