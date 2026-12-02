import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
  // 赤い 400×400 を (200,200) に置く
  await page.evaluate(() => {
    const { store } = (window as any).__app;
    const ctx = store.activeLayer.canvas.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(200, 200, 400, 400);
    store.emit('pixels');
  });
});

async function at(page: Page, x: number, y: number) {
  const box = (await page.getByTestId('view').boundingBox())!;
  const v = await page.evaluate(() => (window as any).__app.store.view);
  const cos = Math.cos(v.rotation);
  const sin = Math.sin(v.rotation);
  const sx = v.flip ? -v.zoom : v.zoom;
  return { x: box.x + v.panX + cos * sx * x - sin * v.zoom * y, y: box.y + v.panY + sin * sx * x + cos * v.zoom * y };
}
async function drag(page: Page, a: [number, number], b: [number, number], steps = 6) {
  const p = await at(page, ...a);
  const q = await at(page, ...b);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(q.x, q.y, { steps });
  await page.mouse.up();
}
/** 用紙込みの合成結果 */
const composed = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => {
    const { store, renderDocument } = (window as any).__app;
    return Array.from(renderDocument(store.doc, true).getContext('2d').getImageData(px, py, 1, 1).data);
  }, [x, y]);
const maskAlpha = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => {
    const m = (window as any).__app.store.activeLayer.mask as HTMLCanvasElement | undefined;
    return m ? m.getContext('2d')!.getImageData(px, py, 1, 1).data[3] : null;
  }, [x, y]);
const layerAlpha = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => (window as any).__app.store.activeLayer.canvas.getContext('2d').getImageData(px, py, 1, 1).data[3], [x, y]);
const WHITE = [255, 255, 255, 255];
const RED = [255, 0, 0, 255];

/** 左の 400px を隠したマスクにする */
const hideLeft = (page: Page) =>
  page.evaluate(() => {
    const m = (window as any).__app.store.activeLayer.mask as HTMLCanvasElement;
    m.getContext('2d')!.clearRect(0, 0, 400, 1080);
    (window as any).__app.store.emit('pixels');
  });

const bigEraser = (page: Page) =>
  page.evaluate(() => {
    const s = (window as any).__app.store;
    Object.assign(s.settings.eraser, { size: 100, pressureSize: false });
    s.emit('tool');
  });

test('マスクを追加すると全面が見え、消しゴムで隠し、ペンで戻せる。取り消せる', async ({ page }) => {
  await page.getByTestId('mask-add').click();
  expect(await maskAlpha(page, 10, 10)).toBe(255);
  await expect(page.getByTestId('mask-edit')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('status')).toContainText('マスク編集中');
  expect(await composed(page, 300, 300)).toEqual(RED);

  // 消しゴムで隠す: レイヤーの画素は残ったまま、見えなくなる
  await bigEraser(page);
  await page.keyboard.press('e');
  await drag(page, [250, 300], [550, 300]);
  expect(await composed(page, 400, 300)).toEqual(WHITE);
  expect(await layerAlpha(page, 400, 300)).toBe(255);
  expect(await maskAlpha(page, 400, 300)).toBe(0);
  expect(await composed(page, 400, 500)).toEqual(RED);

  // ペンで戻す
  await page.evaluate(() => {
    const s = (window as any).__app.store;
    Object.assign(s.settings.pen, { size: 100, pressureSize: false });
    s.emit('tool');
  });
  await page.keyboard.press('p');
  await drag(page, [250, 300], [550, 300]);
  expect(await composed(page, 400, 300)).toEqual(RED);

  await page.keyboard.press('Control+z');
  expect(await composed(page, 400, 300)).toEqual(WHITE);
  await page.keyboard.press('Control+z');
  expect(await composed(page, 400, 300)).toEqual(RED);
  // マスクの追加も取り消せる
  await page.keyboard.press('Control+z');
  expect(await page.evaluate(() => !!(window as any).__app.store.activeLayer.mask)).toBe(false);
  await expect(page.getByTestId('mask-add')).toBeVisible();
});

test('選択範囲があれば、その中だけが見えるマスクになる', async ({ page }) => {
  await page.keyboard.press('m');
  await drag(page, [300, 300], [500, 500], 4);
  await page.getByTestId('mask-add').click();
  expect(await composed(page, 400, 400)).toEqual(RED);
  expect(await composed(page, 250, 250)).toEqual(WHITE);
  expect(await maskAlpha(page, 250, 250)).toBe(0);
});

test('マスクを編集していないときは、レイヤーの画素に描く', async ({ page }) => {
  await page.getByTestId('mask-add').click();
  await page.getByTestId('mask-edit').click();
  await expect(page.getByTestId('mask-edit')).toHaveAttribute('aria-pressed', 'false');
  await bigEraser(page);
  await page.keyboard.press('e');
  await drag(page, [250, 300], [550, 300]);
  expect(await layerAlpha(page, 400, 300)).toBe(0);
  expect(await maskAlpha(page, 400, 300)).toBe(255);
});

test('マスクの適用は画素に焼き込み、削除は画素に影響しない。どちらも取り消せる', async ({ page }) => {
  await page.getByTestId('mask-add').click();
  await bigEraser(page);
  await page.keyboard.press('e');
  await drag(page, [250, 300], [550, 300]);

  await page.getByTestId('mask-apply').click();
  expect(await page.evaluate(() => !!(window as any).__app.store.activeLayer.mask)).toBe(false);
  expect(await layerAlpha(page, 400, 300)).toBe(0);
  expect(await composed(page, 400, 500)).toEqual(RED);
  await page.keyboard.press('Control+z');
  expect(await layerAlpha(page, 400, 300)).toBe(255);
  expect(await maskAlpha(page, 400, 300)).toBe(0);

  await page.getByTestId('mask-delete').click();
  expect(await composed(page, 400, 300)).toEqual(RED);
  await page.keyboard.press('Control+z');
  expect(await composed(page, 400, 300)).toEqual(WHITE);
});

test('マスクのあるレイヤーがクリッピングのベースのとき、上のレイヤーはマスクの形に切り抜かれる', async ({ page }) => {
  await page.getByTestId('mask-add').click();
  await hideLeft(page);
  await page.getByRole('button', { name: /新規ラスターレイヤー/ }).click();
  await page.evaluate(() => {
    const { store } = (window as any).__app;
    const ctx = store.activeLayer.canvas.getContext('2d');
    ctx.fillStyle = '#0000ff';
    ctx.fillRect(0, 0, 1920, 1080);
    store.emit('pixels');
  });
  await page.getByTestId('layer-clip').click();
  // ベースは x < 400 が隠れている: 赤い矩形は 400〜600 だけ見え、青はその形でだけ見える
  expect(await composed(page, 300, 300)).toEqual(WHITE);
  expect(await composed(page, 500, 300)).toEqual([0, 0, 255, 255]);
  expect(await composed(page, 700, 300)).toEqual(WHITE);
});

test('複製はマスクも複製し、下のレイヤーに結合するとマスクを焼き込む', async ({ page }) => {
  await page.getByTestId('mask-add').click();
  await hideLeft(page);
  await page.getByRole('button', { name: '複製' }).click();
  const copied = await page.evaluate(() => {
    const { store } = (window as any).__app;
    const l = store.activeLayer;
    return [l.name, !!l.mask, l.mask !== store.doc.layers[0].mask, l.mask.getContext('2d').getImageData(100, 100, 1, 1).data[3]];
  });
  expect(copied).toEqual(['レイヤー 1 のコピー', true, true, 0]);

  await page.getByRole('button', { name: '下のレイヤーに結合' }).click();
  const merged = await page.evaluate(() => {
    const { store } = (window as any).__app;
    const l = store.activeLayer;
    const d = (x: number) => l.canvas.getContext('2d').getImageData(x, 300, 1, 1).data[3];
    return [store.doc.layers.length, !!l.mask, d(300), d(500)];
  });
  expect(merged).toEqual([1, false, 0, 255]);
});

test('p5 レイヤーのマスクも編集できる', async ({ page }) => {
  await page.getByRole('button', { name: '新規 p5 レイヤー' }).click();
  await page.evaluate(() => {
    const { store } = (window as any).__app;
    const ctx = store.activeLayer.canvas.getContext('2d');
    ctx.fillStyle = '#00ff00';
    ctx.fillRect(0, 0, 1920, 1080);
    store.emit('pixels');
  });
  await page.getByTestId('mask-add').click();
  await bigEraser(page);
  await page.keyboard.press('e');
  await drag(page, [900, 700], [1100, 700]);
  expect(await maskAlpha(page, 1000, 700)).toBe(0);
  expect(await layerAlpha(page, 1000, 700)).toBe(255);
});

test('プロジェクトの保存と読み込みで、マスクが保たれる', async ({ page }) => {
  await page.getByTestId('mask-add').click();
  await hideLeft(page);
  const result = await page.evaluate(async () => {
    const { store, project } = (window as any).__app;
    const bytes = await project.serializeProject(store.doc);
    const doc = await project.parseProject(bytes);
    const m = doc.layers[0].mask as HTMLCanvasElement;
    const a = (x: number) => m.getContext('2d')!.getImageData(x, 10, 1, 1).data[3];
    return [!!m, a(100), a(800)];
  });
  expect(result).toEqual([true, 0, 255]);
});

test('PSD の書き出しと読み込みで、マスクが保たれる', async ({ page }) => {
  await page.getByTestId('mask-add').click();
  await hideLeft(page);
  await page.getByText('ファイル', { exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PSD 書き出し' }).click()]);
  const path = await download.path();
  expect(readFileSync(path).length).toBeGreaterThan(0);

  await page.evaluate(() => (window as any).__app.commands.newDocument(10, 10, '#ffffff'));
  await page.getByText('ファイル', { exact: true }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'PSD を開く…' }).click()]);
  await chooser.setFiles(path);
  await expect(page.locator('.toast')).toContainText('を開きました');
  const loaded = await page.evaluate(() => {
    const { store } = (window as any).__app;
    const l = store.doc.layers[0];
    const m = l.mask as HTMLCanvasElement | undefined;
    const a = (x: number) => m?.getContext('2d')!.getImageData(x, 10, 1, 1).data[3];
    return [store.doc.layers.length, !!m, a(100), a(800)];
  });
  expect(loaded).toEqual([1, true, 0, 255]);
});
