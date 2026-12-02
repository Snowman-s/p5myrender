import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
  // 小さいドキュメントに、赤い 20×20 を (10,10) に置く
  await page.evaluate(() => {
    const { store, commands } = (window as any).__app;
    commands.newDocument(100, 60, '#ffffff');
    const ctx = store.activeLayer.canvas.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(10, 10, 20, 20);
    store.emit('pixels');
  });
});

const info = (page: Page) =>
  page.evaluate(() => {
    const { store } = (window as any).__app;
    return { size: [store.doc.width, store.doc.height], layers: store.doc.layers.map((l: any) => [l.canvas.width, l.canvas.height]) };
  });
const px = (page: Page, x: number, y: number) =>
  page.evaluate(([a, b]) => Array.from((window as any).__app.store.activeLayer.canvas.getContext('2d').getImageData(a, b, 1, 1).data), [x, y]);

async function open(page: Page, item: string) {
  await page.getByText('画像', { exact: true }).click();
  await page.getByRole('button', { name: item }).click();
}

test('キャンバスサイズ変更: 基準の位置に絵を置き、広げた分は透明、取り消せる', async ({ page }) => {
  await open(page, 'キャンバスサイズ変更…');
  await page.getByLabel('幅(px)').fill('200');
  await page.getByLabel('高さ(px)').fill('120');
  await page.locator('[data-anchor="1,1"]').click();
  await page.getByRole('button', { name: '変更' }).click();
  expect(await info(page)).toEqual({ size: [200, 120], layers: [[200, 120]] });
  // 右下に置くので、絵は (100, 60) だけずれる
  expect(await px(page, 115, 75)).toEqual([255, 0, 0, 255]);
  expect((await px(page, 15, 15))[3]).toBe(0);
  await expect(page.getByTestId('status')).toContainText('200 × 120');

  await page.keyboard.press('Control+z');
  expect(await info(page)).toEqual({ size: [100, 60], layers: [[100, 60]] });
  expect(await px(page, 15, 15)).toEqual([255, 0, 0, 255]);
  await page.keyboard.press('Control+y');
  expect(await px(page, 115, 75)).toEqual([255, 0, 0, 255]);
});

test('キャンバスサイズ変更: 狭めると、はみ出した分が切れる(中央基準)', async ({ page }) => {
  await open(page, 'キャンバスサイズ変更…');
  await page.getByLabel('幅(px)').fill('40');
  await page.getByLabel('高さ(px)').fill('40');
  await page.locator('[data-anchor="0.5,0.5"]').click();
  await page.getByRole('button', { name: '変更' }).click();
  // 中央基準: x は -30、y は -10 ずれる。赤い矩形は x が (10-30)〜(30-30)=-20〜0 に出て、見えなくなる
  expect(await info(page)).toEqual({ size: [40, 40], layers: [[40, 40]] });
  expect((await px(page, 5, 5))[3]).toBe(0);
  await page.keyboard.press('Control+z');
  expect(await px(page, 15, 15)).toEqual([255, 0, 0, 255]);
});

test('画像の拡大縮小: 絵ごと拡大され、比率を保つ。取り消せる', async ({ page }) => {
  await open(page, '画像の拡大縮小…');
  await page.getByLabel('幅(px)').fill('200');
  await expect(page.getByLabel('高さ(px)')).toHaveValue('120');
  await page.getByRole('button', { name: '変更' }).click();
  expect(await info(page)).toEqual({ size: [200, 120], layers: [[200, 120]] });
  // 20×20 の赤が 2 倍の (20,20)〜(60,60) になる
  expect(await px(page, 40, 40)).toEqual([255, 0, 0, 255]);
  expect((await px(page, 70, 70))[3]).toBe(0);
  await page.keyboard.press('Control+z');
  expect(await info(page)).toEqual({ size: [100, 60], layers: [[100, 60]] });
});

test('すべてのレイヤーが同じ大きさに変わり、上限を超える指定は断る', async ({ page }) => {
  await page.getByRole('button', { name: /新規ラスターレイヤー/ }).click();
  await open(page, 'キャンバスサイズ変更…');
  await page.getByLabel('幅(px)').fill('9000');
  await page.getByRole('button', { name: '変更' }).click();
  // 入力欄の上限で止まる(ダイアログが開いたまま)
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByLabel('幅(px)').fill('300');
  await page.getByRole('button', { name: '変更' }).click();
  expect(await info(page)).toEqual({ size: [300, 60], layers: [[300, 60], [300, 60]] });
});

test('大きさが変わらないときは理由を出す', async ({ page }) => {
  await open(page, 'キャンバスサイズ変更…');
  await page.getByRole('button', { name: '変更' }).click();
  await expect(page.getByRole('alert')).toContainText('変わりません');
});

test('マスクとフォルダーの中のレイヤーも、同じ大きさ・位置にそろう', async ({ page }) => {
  await page.evaluate(() => {
    const { store, actions } = (window as any).__app;
    actions.addMask();
    store.activeLayer.mask.getContext('2d').clearRect(0, 0, 20, 60);
    actions.wrapInFolder();
  });
  await open(page, 'キャンバスサイズ変更…');
  await page.getByLabel('幅(px)').fill('200');
  await page.getByLabel('高さ(px)').fill('120');
  await page.locator('[data-anchor="1,1"]').click();
  await page.getByRole('button', { name: '変更' }).click();
  const result = await page.evaluate(() => {
    const { store, renderDocument } = (window as any).__app;
    const layer = store.doc.layers[0].children[0];
    const a = (c: HTMLCanvasElement, x: number, y: number) => c.getContext('2d')!.getImageData(x, y, 1, 1).data[3];
    const composed = renderDocument(store.doc, true).getContext('2d').getImageData(0, 0, 200, 120).data;
    const at = (x: number, y: number) => Array.from(composed.slice((y * 200 + x) * 4, (y * 200 + x) * 4 + 4));
    return {
      sizes: [layer.canvas.width, layer.canvas.height, layer.mask.width, layer.mask.height],
      // 隠した左端(元の x < 20)は右下にずれ、広げた分のマスクは見える側になる
      mask: [a(layer.mask, 105, 70), a(layer.mask, 125, 70), a(layer.mask, 10, 10)],
      shown: [at(115, 75), at(125, 75)],
    };
  });
  expect(result.sizes).toEqual([200, 120, 200, 120]);
  expect(result.mask).toEqual([0, 255, 255]);
  expect(result.shown).toEqual([[255, 255, 255, 255], [255, 0, 0, 255]]);
});
