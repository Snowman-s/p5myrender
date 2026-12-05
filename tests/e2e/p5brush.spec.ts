import { expect, test, type Page } from '@playwright/test';

const errorsOf = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  errorsOf.set(page, errors);
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
});

test.afterEach(async ({ page }) => {
  expect(errorsOf.get(page)).toEqual([]);
});

async function at(page: Page, x: number, y: number) {
  const box = (await page.getByTestId('view').boundingBox())!;
  const v = await page.evaluate(() => (window as any).__app.store.view);
  const cos = Math.cos(v.rotation);
  const sin = Math.sin(v.rotation);
  const sx = v.flip ? -v.zoom : v.zoom;
  return {
    x: box.x + v.panX + cos * sx * x - sin * v.zoom * y,
    y: box.y + v.panY + sin * sx * x + cos * v.zoom * y,
  };
}

async function drag(page: Page, points: [number, number][], steps = 8) {
  const first = await at(page, ...points[0]);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const p of points.slice(1)) {
    const s = await at(page, ...p);
    await page.mouse.move(s.x, s.y, { steps });
  }
  await page.mouse.up();
}

const pixel = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => {
    const c = (window as any).__app.store.activeLayer.canvas as HTMLCanvasElement;
    return Array.from(c.getContext('2d')!.getImageData(px, py, 1, 1).data);
  }, [x, y]);

const undoCount = (page: Page) => page.evaluate(() => (window as any).__app.store.history.undoCount);

/** p5 ブラシを選び、ブラシのコードを code にする(エディタは文書の通知で追従する) */
async function useBrush(page: Page, code: string) {
  await page.keyboard.press('u');
  await expect(page.locator('.p5-target')).toHaveText('p5 ブラシ');
  await page.evaluate((c) => {
    const { store, prefs } = (window as any).__app;
    prefs.p5BrushCode = c;
    store.emit('doc');
  }, code);
}

test('p5 ブラシ: ペンの動きをコードに渡して描き、取り消し 1 回で戻る', async ({ page }) => {
  // 位置・サイズ・描画色が渡ることを確かめる
  await useBrush(page, 'function brushMove(p) {\n  noStroke();\n  fill(p.color);\n  circle(p.x, p.y, p.size);\n}\n');
  await page.evaluate(() => {
    const { store } = (window as any).__app;
    store.color = '#ff0000';
    store.p5Brush.size = 20;
    store.emit('tool');
  });
  const before = await undoCount(page);
  await drag(page, [[100, 100], [200, 100]]);
  await expect.poll(() => undoCount(page)).toBe(before + 1);
  expect(await pixel(page, 150, 100)).toEqual([255, 0, 0, 255]);
  expect(await pixel(page, 150, 130)).toEqual([0, 0, 0, 0]);
  expect(await page.evaluate(() => (window as any).__app.store.history.undoLabel)).toBe('p5 ブラシ');

  await page.evaluate(() => (window as any).__app.actions.undo());
  expect(await pixel(page, 150, 100)).toEqual([0, 0, 0, 0]);
});

test('p5 ブラシ: 線ごとに白紙から描き、brushStart と brushEnd も呼ばれる', async ({ page }) => {
  await useBrush(page, [
    'let n = 0;',
    'function brushStart(p) { n = 0; }',
    'function brushMove(p) { n++; }',
    'function brushEnd(p) { noStroke(); fill(0, 0, 255); rect(0, 0, n > 2 ? 10 : 5, 10); }',
  ].join('\n'));
  await drag(page, [[300, 300], [400, 300]]);
  await expect.poll(() => pixel(page, 7, 5)).toEqual([0, 0, 255, 255]);
});

test('p5 ブラシ: コードのエラーは描かずに知らせ、エディタに印を付ける', async ({ page }) => {
  await useBrush(page, 'function brushMove(p) {\n  undefinedFunction();\n}\n');
  const before = await undoCount(page);
  await drag(page, [[100, 100], [200, 100]]);
  await expect(page.locator('.toast')).toContainText('p5 ブラシ');
  await expect(page.locator('.console .error')).toContainText('undefinedFunction');
  await expect(page.locator('.cm-lintRange-error, .cm-lint-marker-error').first()).toBeVisible();
  expect(await undoCount(page)).toBe(before);

  // 直したコードは次の線で読み込み直される
  await useBrush(page, 'function brushMove(p) { stroke(0); strokeWeight(10); line(p.px, p.py, p.x, p.y); }');
  await drag(page, [[100, 200], [200, 200]]);
  await expect.poll(() => undoCount(page)).toBe(before + 1);
});

test('p5 ブラシ: 止まらないコードは時間切れにし、iframe を捨てて次の線で読み込み直す', async ({ page }) => {
  await useBrush(page, 'function brushMove(p) {\n  if (p.index > 2) while (true) {}\n}\n');
  await drag(page, [[100, 100], [200, 100]]);
  await expect(page.locator('.toast')).toContainText('時間切れ', { timeout: 10000 });
  expect(await page.locator('iframe[data-p5brush]').count()).toBe(0);

  await useBrush(page, 'function brushMove(p) { stroke(0); strokeWeight(10); line(p.px, p.py, p.x, p.y); }');
  const before = await undoCount(page);
  await drag(page, [[100, 200], [200, 200]]);
  await expect.poll(() => undoCount(page)).toBe(before + 1);
});

test('p5 ブラシ: p5 レイヤーとはエディタを分け、ツールを戻すとレイヤーのコードに戻る', async ({ page }) => {
  const draft = await page.evaluate(() => (window as any).__app.store.draftCode);
  await useBrush(page, 'function brushMove(p) {}\n');
  // エディタで打った分は、アプリの設定に保存される
  await page.locator('.editor .cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('// ブラシ');
  await page.locator('.editor .cm-content').blur();
  await expect(page.locator('.editor .cm-content')).toContainText('// ブラシ');
  await page.keyboard.press('p');
  await expect(page.locator('.p5-target')).toHaveText('新しい p5 レイヤー');
  await expect(page.locator('.editor .cm-content')).not.toContainText('// ブラシ');
  expect(await page.evaluate(() => (window as any).__app.store.draftCode)).toBe(draft);

  // ブラシのコードはアプリの設定として残る
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('p5paint.prefs')!).p5BrushCode);
  expect(saved).toContain('// ブラシ');
});

test('p5 ブラシ: サンプルはブラシ用の一覧になり、@param のスライダーも使える', async ({ page }) => {
  await page.keyboard.press('u');
  await page.getByLabel('サンプル').selectOption({ label: '万華鏡(回転・鏡写し)' });
  await expect(page.getByRole('slider', { name: '回転の数' })).toBeVisible();
  await page.getByRole('slider', { name: '回転の数' }).fill('4');
  await expect(page.locator('.editor .cm-content')).toContainText('const copies = 4;');
  // 中心のまわりに 4 つ描かれる(右に描いた線が、下・左・上にも出る)
  await page.evaluate(() => {
    const { store } = (window as any).__app;
    store.p5Brush.size = 10;
    store.emit('tool');
  });
  const { width, height } = await page.evaluate(() => (window as any).__app.store.doc);
  const cx = width / 2, cy = height / 2;
  await drag(page, [[cx + 200, cy], [cx + 260, cy]]);
  await expect.poll(() => pixel(page, cx + 230, cy)).toEqual([0, 0, 0, 255]);
  expect(await pixel(page, cx - 230, cy)).toEqual([0, 0, 0, 255]);
  expect(await pixel(page, cx, cy + 230)).toEqual([0, 0, 0, 255]);
});

test('p5 ブラシ: 選択範囲の中だけに描く', async ({ page }) => {
  await page.keyboard.press('m');
  await drag(page, [[0, 0], [150, 400]]);
  await useBrush(page, 'function brushMove(p) { stroke(0); strokeWeight(20); line(p.px, p.py, p.x, p.y); }');
  const before = await undoCount(page);
  await drag(page, [[100, 100], [200, 100]]);
  await expect.poll(() => undoCount(page)).toBe(before + 1);
  expect(await pixel(page, 120, 100)).toEqual([0, 0, 0, 255]);
  expect(await pixel(page, 180, 100)).toEqual([0, 0, 0, 0]);
});
