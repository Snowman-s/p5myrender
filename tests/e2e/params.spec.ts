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

const state = (page: Page) =>
  page.evaluate(() => {
    const { store, commands } = (window as any).__app;
    const layer = store.activeLayer;
    return {
      code: layer?.p5?.code ?? store.draftCode,
      seed: layer?.p5?.seed,
      undo: store.history.undoCount,
      running: !!layer && commands.p5.isRunning(layer.id),
      layers: store.doc.layers.length,
    };
  });

const idle = (page: Page) => expect.poll(async () => (await state(page)).running).toBe(false);

const SKETCH = 'function setup() {\n  const r = 0; // @param 0 255 1 赤\n  background(r, 0, 0);\n}\n';

async function p5Layer(page: Page, code = SKETCH, first = [0, 0, 0, 255]) {
  await page.getByRole('button', { name: '新規 p5 レイヤー' }).click();
  await page.evaluate((c) => {
    const { store } = (window as any).__app;
    store.activeLayer.p5.code = c;
    store.emit('doc');
  }, code);
  await page.locator('.p5-bar .run').click();
  await expect.poll(() => composed(page, 10, 10)).toEqual(first);
  await idle(page);
}

test('@param のスライダーでコードの値を書き換えて描き直し、取り消し 1 回で戻る', async ({ page }) => {
  await p5Layer(page);
  const slider = page.getByRole('slider', { name: '赤' });
  await expect(slider).toHaveValue('0');
  const before = (await state(page)).undo;

  await slider.fill('200');
  await expect.poll(() => composed(page, 10, 10)).toEqual([200, 0, 0, 255]);
  await idle(page);
  const after = await state(page);
  expect(after.code).toContain('const r = 200; // @param 0 255 1 赤');
  expect(after.undo).toBe(before + 1);
  await expect(page.locator('.p5-params .value')).toHaveText('200');

  // 絵と一緒にコードの値も戻り、未実行の印も付かない
  await page.evaluate(() => (window as any).__app.actions.undo());
  expect(await composed(page, 10, 10)).toEqual([0, 0, 0, 255]);
  expect((await state(page)).code).toContain('const r = 0; // @param');
  await expect(slider).toHaveValue('0');
  expect(await page.evaluate(() => {
    const p5 = (window as any).__app.store.activeLayer.p5;
    return p5.renderedKey.endsWith(p5.code);
  })).toBe(true);

  await page.evaluate(() => (window as any).__app.actions.redo());
  expect(await composed(page, 10, 10)).toEqual([200, 0, 0, 255]);
  expect((await state(page)).code).toContain('const r = 200; // @param');
  await expect(slider).toHaveValue('200');
});

test('動かしている間の途中経過は記録せず、離したときに 1 件だけ記録する', async ({ page }) => {
  await p5Layer(page);
  const before = (await state(page)).undo;
  // ドラッグ中の input を続けて送り、最後に change を送る
  await page.getByRole('slider', { name: '赤' }).evaluate(async (el: HTMLInputElement) => {
    for (const v of [40, 80, 120, 160]) {
      el.value = String(v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect.poll(() => composed(page, 10, 10)).toEqual([160, 0, 0, 255]);
  await idle(page);
  expect((await state(page)).undo).toBe(before + 1);

  // 戻り先は動かし始める前の絵
  await page.evaluate(() => (window as any).__app.actions.undo());
  expect(await composed(page, 10, 10)).toEqual([0, 0, 0, 255]);
});

test('「実行ごとにランダム」でも、スライダーではシード値を変えない', async ({ page }) => {
  await p5Layer(page, 'function setup() {\n  const n = 1; // @param 0 5 1\n  background(n * 40, 0, 0);\n}\n', [40, 0, 0, 255]);
  await page.getByLabel('実行ごとにランダム').check();
  const seed = (await state(page)).seed;
  await page.getByRole('slider', { name: 'n' }).fill('3');
  await expect.poll(() => composed(page, 10, 10)).toEqual([120, 0, 0, 255]);
  await idle(page);
  expect((await state(page)).seed).toBe(seed);
});

test('色と真偽値の注記、ラスターレイヤーの選択中はコードだけを変える', async ({ page }) => {
  await page.evaluate(() => {
    const { store } = (window as any).__app;
    store.draftCode = "const c = '#ff0000'; // @param 塗る色\nconst on = false; // @param 塗る\nif (on) background(c);\n";
    store.emit('doc');
  });
  const layers = (await state(page)).layers;
  await expect(page.locator('.p5-params .note')).toBeVisible();
  await page.getByLabel('塗る色').fill('#00ff00');
  await page.getByRole('checkbox', { name: '塗る', exact: true }).check();
  const s = await state(page);
  expect(s.code).toContain("const c = '#00ff00'; // @param 塗る色");
  expect(s.code).toContain('const on = true; // @param 塗る');
  expect(s.layers).toBe(layers);

  // 注記を消すと欄も消える
  await page.evaluate(() => {
    const { store } = (window as any).__app;
    store.draftCode = 'background(0);';
    store.emit('doc');
  });
  await expect(page.getByRole('group', { name: 'パラメーター' })).toBeHidden();
});
