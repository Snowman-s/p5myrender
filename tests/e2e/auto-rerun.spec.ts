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

const history = (page: Page) =>
  page.evaluate(() => {
    const { store } = (window as any).__app;
    return { undo: store.history.undoCount, redo: store.history.redoCount };
  });

/** 一番下のラスターレイヤーを塗りつぶし、取り消せる操作として記録する */
const paintBottom = (page: Page, color: string) =>
  page.evaluate((c) => {
    const { store, actions } = (window as any).__app;
    const layer = store.doc.layers[0];
    const ctx = layer.canvas.getContext('2d');
    const { width: w, height: h } = layer.canvas;
    const before = ctx.getImageData(0, 0, w, h);
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, w, h);
    const after = ctx.getImageData(0, 0, w, h);
    actions.record({ label: 'テストの塗り', bytes: 0, undo: () => ctx.putImageData(before, 0, 0), redo: () => ctx.putImageData(after, 0, 0) });
    store.emit('pixels');
  }, color);

// 下の絵の (10, 10) の色を反転して、全面に塗る
const INVERT = 'function setup() {\n  const c = BELOW.get(10, 10);\n  background(255 - c[0], 255 - c[1], 255 - c[2]);\n}\n';

async function autoLayer(page: Page) {
  await page.getByRole('button', { name: '新規 p5 レイヤー' }).click();
  await page.evaluate((c) => {
    const { store } = (window as any).__app;
    store.activeLayer.p5.code = c;
    store.emit('doc');
  }, INVERT);
  await page.locator('.p5-bar .run').click();
  // 用紙が白いので、見た目ではなく実行が終わったことを待つ
  await expect.poll(() => page.evaluate(() => (window as any).__app.store.activeLayer.p5.lastRun?.ok)).toBe(true);
  await page.getByLabel('下が変わったら再実行').check();
}

test('下の絵を描き変えると自動で描き直し、取り消し・やり直しにも追従する。履歴は増えない', async ({ page }) => {
  await autoLayer(page);
  await paintBottom(page, '#ff0000');
  const h = await history(page);
  await expect.poll(() => composed(page, 10, 10)).toEqual([0, 255, 255, 255]);
  expect(await history(page)).toEqual(h);

  await page.evaluate(() => (window as any).__app.actions.undo());
  await expect.poll(() => composed(page, 10, 10)).toEqual([255, 255, 255, 255]);
  expect((await history(page)).redo).toBe(1);

  await page.evaluate(() => (window as any).__app.actions.redo());
  await expect.poll(() => composed(page, 10, 10)).toEqual([0, 255, 255, 255]);
  expect((await history(page)).redo).toBe(0);
});

test('BELOW を使う下の p5 レイヤーの描き直しが、上の p5 レイヤーにも伝わる', async ({ page }) => {
  await autoLayer(page);
  await autoLayer(page);
  // 2 回反転するので、一番上は下の絵と同じ色になる
  await paintBottom(page, '#0000ff');
  await expect.poll(() => composed(page, 10, 10)).toEqual([0, 0, 255, 255]);
});

test('オフのとき、未実行の変更があるとき、BELOW を使わないときは描き直さない', async ({ page }) => {
  await autoLayer(page);
  await page.getByLabel('下が変わったら再実行').uncheck();
  await paintBottom(page, '#ff0000');
  await page.waitForTimeout(800);
  expect(await composed(page, 10, 10)).toEqual([255, 255, 255, 255]);

  // コードを書き換えて未実行のまま
  await page.getByLabel('下が変わったら再実行').check();
  await page.evaluate(() => (window as any).__app.commands.p5.run((window as any).__app.store.activeLayer));
  await expect.poll(() => composed(page, 10, 10)).toEqual([0, 255, 255, 255]);
  await page.evaluate(() => {
    const { store } = (window as any).__app;
    store.activeLayer.p5.code += '\n// 書きかけ';
    store.emit('doc');
  });
  await paintBottom(page, '#00ff00');
  await page.waitForTimeout(800);
  expect(await composed(page, 10, 10)).toEqual([0, 255, 255, 255]);

  // BELOW を消すと、切り替え自体が押せなくなる
  await page.evaluate(() => {
    const { store } = (window as any).__app;
    store.activeLayer.p5.code = 'background(0);';
    store.emit('doc');
  });
  await expect(page.getByLabel('下が変わったら再実行')).toBeDisabled();
});

test('設定はプロジェクトファイルに保存され、開いた直後は描き直さない', async ({ page }) => {
  await autoLayer(page);
  const result = await page.evaluate(async () => {
    const { store, project, actions } = (window as any).__app;
    const doc = await project.parseProject(await project.serializeProject(store.doc));
    actions.openDocument(doc);
    return { autoRun: doc.layers[1].p5.autoRun };
  });
  expect(result.autoRun).toBe(true);
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => (window as any).__app.store.dirty)).toBe(false);

  // 開いた後の変更には追従する
  await paintBottom(page, '#ff0000');
  await expect.poll(() => composed(page, 10, 10)).toEqual([0, 255, 255, 255]);
});
