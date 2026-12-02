import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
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

const pixel = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => {
    const c = (window as any).__app.store.activeLayer.canvas as HTMLCanvasElement;
    return Array.from(c.getContext('2d')!.getImageData(px, py, 1, 1).data);
  }, [x, y]);

const selection = (page: Page) =>
  page.evaluate(() => {
    const b = (window as any).__app.store.selection?.bounds;
    return b ? [b.x0, b.y0, b.x1, b.y1].map(Math.round) : null;
  });

/** 赤い矩形を描いて、それを少し大きめに囲む選択範囲を作る */
async function setup(page: Page, rect: [number, number, number, number], select = true) {
  await page.evaluate((r) => {
    const { store } = (window as any).__app;
    const ctx = store.activeLayer.canvas.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(r[0], r[1], r[2], r[3]);
    store.emit('pixels');
  }, rect);
  if (select) {
    await page.keyboard.press('m');
    await drag(page, [380, 280], [620, 520], 4);
    await page.keyboard.press('p');
  }
}

test('自由変形(移動): 選択範囲の画素と選択範囲が動き、確定後に取り消せる', async ({ page }) => {
  await setup(page, [400, 300, 200, 200]);
  await page.keyboard.press('Control+t');
  await drag(page, [500, 400], [700, 500]);
  // 確定前は、レイヤーの画素はそのまま
  expect(await pixel(page, 500, 400)).toEqual([255, 0, 0, 255]);
  await page.keyboard.press('Enter');
  expect(await pixel(page, 700, 500)).toEqual([255, 0, 0, 255]);
  expect((await pixel(page, 500, 400))[3]).toBe(0);
  expect(await selection(page)).toEqual([580, 380, 820, 620]);

  await page.keyboard.press('Control+z');
  expect(await pixel(page, 500, 400)).toEqual([255, 0, 0, 255]);
  expect((await pixel(page, 700, 500))[3]).toBe(0);
  expect(await selection(page)).toEqual([380, 280, 620, 520]);
  await page.keyboard.press('Control+y');
  expect(await pixel(page, 700, 500)).toEqual([255, 0, 0, 255]);
});

test('自由変形(拡大縮小): 四隅を引くと、反対側の隅を動かさずに拡大する', async ({ page }) => {
  await setup(page, [400, 300, 200, 200]);
  await page.keyboard.press('Control+t');
  await drag(page, [620, 520], [860, 760]);
  await page.keyboard.press('Enter');
  // 左上 (380, 280) を基準に 2 倍: 赤い矩形は (420, 320)〜(820, 720)
  expect(await pixel(page, 430, 330)).toEqual([255, 0, 0, 255]);
  expect(await pixel(page, 800, 700)).toEqual([255, 0, 0, 255]);
  expect((await pixel(page, 830, 730))[3]).toBe(0);
  expect((await pixel(page, 410, 310))[3]).toBe(0);
  // 選択範囲の端は小数なので、拡大すると 1px ほどずれる
  ((await selection(page))!).forEach((v, i) => expect(Math.abs(v - [380, 280, 860, 760][i])).toBeLessThanOrEqual(1));
});

test('自由変形(回転): 枠の外をドラッグすると、中心まわりに回る', async ({ page }) => {
  // 上端に細い帯。選択範囲の中心は (500, 400)
  await setup(page, [400, 300, 200, 40]);
  await page.keyboard.press('Control+t');
  await drag(page, [800, 400], [500, 700], 10);
  await page.keyboard.press('Enter');
  // 時計まわりに 90 度: 帯の中心 (500, 320) が (580, 400) に移る
  expect(await pixel(page, 580, 400)).toEqual([255, 0, 0, 255]);
  expect((await pixel(page, 500, 320))[3]).toBe(0);
});

test('自由変形: Esc で取り消すと何も変わらない。選択範囲が無ければレイヤー全体を動かす', async ({ page }) => {
  await setup(page, [400, 300, 200, 200], false);
  const hashBefore = await page.evaluate(() => (window as any).__app.store.history.undoCount);
  await page.keyboard.press('Control+t');
  await drag(page, [500, 400], [600, 400]);
  await page.keyboard.press('Escape');
  expect(await pixel(page, 500, 400)).toEqual([255, 0, 0, 255]);
  expect(await page.evaluate(() => (window as any).__app.store.history.undoCount)).toBe(hashBefore);

  await page.keyboard.press('Control+t');
  await drag(page, [500, 400], [600, 400]);
  await page.keyboard.press('Enter');
  expect(await pixel(page, 600, 400)).toEqual([255, 0, 0, 255]);
  expect((await pixel(page, 420, 400))[3]).toBe(0);
});

test('自由変形中は取り消しを受け付けず、ツールを替えると確定する', async ({ page }) => {
  await setup(page, [400, 300, 200, 200], false);
  await page.keyboard.press('Control+t');
  await drag(page, [500, 400], [600, 400]);
  await page.keyboard.press('Control+z');
  // まだ変形中で、取り消しは効いていない
  expect(await page.evaluate(() => (window as any).__app.store.transforming)).toBe(true);
  await page.keyboard.press('e');
  expect(await page.evaluate(() => (window as any).__app.store.transforming)).toBe(false);
  expect(await pixel(page, 600, 400)).toEqual([255, 0, 0, 255]);
});

test('p5 レイヤーは変形できない', async ({ page }) => {
  await page.getByRole('button', { name: '新規 p5 レイヤー' }).click();
  await page.keyboard.press('Control+t');
  await expect(page.locator('.toast')).toContainText('p5 レイヤーは変形できません');
  expect(await page.evaluate(() => (window as any).__app.store.transforming)).toBe(false);
});
