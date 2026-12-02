import { expect, test, type Page } from '@playwright/test';

const errorsOf = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  errorsOf.set(page, errors);
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Permissions policy violation')) errors.push(m.text()); });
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

async function click(page: Page, x: number, y: number) {
  const p = await at(page, x, y);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.up();
}

const pixel = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => {
    const c = (window as any).__app.store.activeLayer.canvas as HTMLCanvasElement;
    return Array.from(c.getContext('2d')!.getImageData(px, py, 1, 1).data);
  }, [x, y]);

const composed = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => {
    const { store, renderDocument } = (window as any).__app;
    return Array.from(renderDocument(store.doc, true).getContext('2d').getImageData(px, py, 1, 1).data);
  }, [x, y]);

const layerHash = (page: Page) =>
  page.evaluate(() => {
    const c = (window as any).__app.store.activeLayer.canvas as HTMLCanvasElement;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let hash = 2166136261;
    for (let i = 0; i < d.length; i++) hash = Math.imul(hash ^ d[i], 16777619) >>> 0;
    return hash;
  });

async function setSetting(page: Page, tool: 'pen' | 'brush' | 'eraser', patch: Record<string, unknown>) {
  await page.evaluate(([t, p]) => {
    const { store } = (window as any).__app;
    Object.assign(store.settings[t as string], p);
    store.emit('tool');
  }, [tool, patch] as const);
}

async function setColor(page: Page, color: string, alpha = 1) {
  await page.evaluate(([c, a]) => {
    const { store } = (window as any).__app;
    store.color = c;
    store.alpha = a;
    store.emit('tool');
  }, [color, alpha] as const);
}

const addLayer = (page: Page) => page.getByRole('button', { name: /新規ラスターレイヤー/ }).click();
const state = <T>(page: Page, fn: (store: any) => T) =>
  page.evaluate(`(${fn.toString()})(window.__app.store)`) as Promise<T>;

test('T-CLIP-1 下に赤い円、上に全面青のクリップレイヤー(操作画面から)', async ({ page }) => {
  await setSetting(page, 'pen', { size: 200, pressureSize: false });
  await setColor(page, '#ff0000');
  await click(page, 500, 500);
  await addLayer(page);
  await setSetting(page, 'pen', { size: 600 });
  await setColor(page, '#0000ff');
  await drag(page, [[100, 500], [1800, 500]]);
  expect(await composed(page, 900, 500)).toEqual([0, 0, 255, 255]);

  await page.getByTestId('layer-clip').click();
  expect(await state(page, (s) => s.activeLayer.clip)).toBe(true);
  expect(await composed(page, 900, 500)).toEqual([255, 255, 255, 255]);
  expect(await composed(page, 500, 500)).toEqual([0, 0, 255, 255]);
  expect(await composed(page, 500, 650)).toEqual([255, 255, 255, 255]);

  // 取り消すと、クリッピングが外れる
  await page.keyboard.press('Control+z');
  expect(await state(page, (s) => s.activeLayer.clip)).toBe(false);
  expect(await composed(page, 900, 500)).toEqual([0, 0, 255, 255]);
});

test('一番下のレイヤーはクリッピングできない', async ({ page }) => {
  await expect(page.getByTestId('layer-clip')).toBeDisabled();
  await addLayer(page);
  await expect(page.getByTestId('layer-clip')).toBeEnabled();
});

test('合成モードを選ぶと合成に反映され、取り消せる', async ({ page }) => {
  await setSetting(page, 'pen', { size: 200, pressureSize: false });
  await setColor(page, '#ff0000');
  await click(page, 500, 500);
  await addLayer(page);
  await setSetting(page, 'pen', { size: 600 });
  await setColor(page, '#0000ff');
  await drag(page, [[100, 500], [1800, 500]]);

  await page.getByTestId('layer-blend').selectOption('multiply');
  expect(await state(page, (s) => s.activeLayer.blend)).toBe('multiply');
  // 赤 × 青 = 黒、白い用紙 × 青 = 青
  expect(await composed(page, 500, 500)).toEqual([0, 0, 0, 255]);
  expect(await composed(page, 900, 500)).toEqual([0, 0, 255, 255]);
  await expect(page.locator('.layers li.active .layer-meta')).toContainText('乗算');

  await page.keyboard.press('Control+z');
  expect(await state(page, (s) => s.activeLayer.blend)).toBe('normal');
  expect(await composed(page, 500, 500)).toEqual([0, 0, 255, 255]);
});

test('透明ピクセルのロック: 色のある所にだけ描け、消せない', async ({ page }) => {
  await setSetting(page, 'pen', { size: 40, pressureSize: false });
  await setColor(page, '#ff0000');
  await drag(page, [[300, 300], [500, 300]]);
  await page.getByTestId('layer-lock').click();
  await setColor(page, '#0000ff');
  await drag(page, [[300, 300], [900, 300]]);
  expect(await pixel(page, 400, 300)).toEqual([0, 0, 255, 255]);
  expect((await pixel(page, 700, 300))[3]).toBe(0);

  const before = await layerHash(page);
  await setSetting(page, 'eraser', { size: 100 });
  await page.keyboard.press('e');
  await drag(page, [[300, 300], [500, 300]]);
  expect(await layerHash(page)).toBe(before);
  await page.keyboard.press('Delete');
  expect(await layerHash(page)).toBe(before);
  await expect(page.locator('.toast')).toContainText('ロック');
});

test('ブラシ: ふちがやわらかく、密度で濃さが変わる', async ({ page }) => {
  await page.keyboard.press('b');
  await setSetting(page, 'brush', { size: 100, hardness: 0, density: 1, pressureSize: false });
  await click(page, 600, 600);
  expect((await pixel(page, 600, 600))[3]).toBeGreaterThan(240);
  const edge = (await pixel(page, 640, 600))[3];
  expect(edge).toBeGreaterThan(10);
  expect(edge).toBeLessThan(120);
  expect((await pixel(page, 700, 600))[3]).toBe(0);

  await setSetting(page, 'brush', { density: 0.2 });
  await click(page, 1200, 600);
  const faint = (await pixel(page, 1200, 600))[3];
  expect(faint).toBeGreaterThan(20);
  expect(faint).toBeLessThan(80);
});

test('T-FILL-1 閉じた線の内側を塗り、線との境目に隙間が残らない', async ({ page }) => {
  await setSetting(page, 'pen', { size: 6, pressureSize: false });
  const empty = await layerHash(page);
  await drag(page, [[400, 300], [800, 300], [800, 600], [400, 600], [400, 300]]);
  const outlined = await layerHash(page);
  await setColor(page, '#ff0000');
  await page.keyboard.press('g');
  await click(page, 600, 450);
  expect(await pixel(page, 600, 450)).toEqual([255, 0, 0, 255]);
  expect((await pixel(page, 300, 450))[3]).toBe(0);
  // 縦の線の内側のふちまで、透明や白が挟まらない
  for (let x = 402; x < 798; x++) expect((await pixel(page, x, 450))[3], `x=${x}`).toBe(255);

  await page.keyboard.press('Control+z');
  expect(await layerHash(page)).toBe(outlined);
  await page.keyboard.press('Control+z');
  expect(await layerHash(page)).toBe(empty);
});

test('塗りつぶし: 参照するレイヤーを全レイヤーにできる', async ({ page }) => {
  await setSetting(page, 'pen', { size: 6, pressureSize: false });
  await drag(page, [[400, 300], [800, 300], [800, 600], [400, 600], [400, 300]]);
  await addLayer(page);
  await setColor(page, '#00ff00');
  await page.keyboard.press('g');
  // 空のレイヤーだけを参照すると、全面に広がる
  await page.evaluate(() => { (window as any).__app.store.fill.grow = 0; });
  await click(page, 600, 450);
  expect((await pixel(page, 100, 100))[3]).toBe(255);
  await page.keyboard.press('Control+z');
  await page.evaluate(() => { (window as any).__app.store.fill.reference = 'all'; });
  await click(page, 600, 450);
  expect(await pixel(page, 600, 450)).toEqual([0, 255, 0, 255]);
  expect((await pixel(page, 100, 100))[3]).toBe(0);
});

test('スポイト: I キーと Alt+クリックで色を取る', async ({ page }) => {
  await setSetting(page, 'pen', { size: 60, pressureSize: false });
  await setColor(page, '#ff0000');
  await click(page, 300, 300);
  await setColor(page, '#000000');
  await page.keyboard.press('i');
  await click(page, 300, 300);
  expect(await state(page, (s) => s.color)).toBe('#ff0000');

  await setColor(page, '#000000');
  await page.keyboard.press('p');
  const before = await layerHash(page);
  await page.keyboard.down('Alt');
  await click(page, 300, 300);
  await page.keyboard.up('Alt');
  expect(await state(page, (s) => s.color)).toBe('#ff0000');
  // Alt+クリックでは描かない
  expect(await layerHash(page)).toBe(before);
});

test('メイン色とサブ色を X で入れ替える', async ({ page }) => {
  await setColor(page, '#123456', 0.5);
  await page.evaluate(() => { const s = (window as any).__app.store; s.subColor = '#abcdef'; s.subAlpha = 1; });
  await page.keyboard.press('x');
  expect(await state(page, (s) => [s.color, s.alpha, s.subColor, s.subAlpha])).toEqual(['#abcdef', 1, '#123456', 0.5]);
  await page.getByTestId('swap-colors').click();
  expect(await state(page, (s) => s.color)).toBe('#123456');
});

test('投げなわ塗り: 囲んだ範囲を塗り、消すモードでは消す', async ({ page }) => {
  await setColor(page, '#00aa00');
  await page.keyboard.press('j');
  await drag(page, [[400, 300], [800, 300], [800, 600], [400, 600], [400, 300]], 3);
  expect(await pixel(page, 600, 450)).toEqual([0, 170, 0, 255]);
  expect((await pixel(page, 300, 450))[3]).toBe(0);

  await page.evaluate(() => { (window as any).__app.store.lassoErase = true; });
  await drag(page, [[500, 350], [700, 350], [700, 500], [500, 500], [500, 350]], 3);
  expect((await pixel(page, 600, 420))[3]).toBe(0);
  expect((await pixel(page, 450, 450))[3]).toBe(255);
  await page.keyboard.press('Control+z');
  expect((await pixel(page, 600, 420))[3]).toBe(255);
});

test('選択範囲: 描画と消去が範囲の中だけに効き、解除・取り消しができる', async ({ page }) => {
  await page.keyboard.press('m');
  await drag(page, [[400, 300], [800, 600]], 4);
  // 画面座標との往復で、浮動小数点の誤差が出る
  const b = (await state(page, (s) => s.selection?.bounds))!;
  expect([b.x0, b.y0, b.x1, b.y1].map(Math.round)).toEqual([400, 300, 800, 600]);

  await page.keyboard.press('p');
  await setSetting(page, 'pen', { size: 100, pressureSize: false });
  await setColor(page, '#000000');
  await drag(page, [[200, 450], [1000, 450]]);
  expect(await pixel(page, 600, 450)).toEqual([0, 0, 0, 255]);
  expect((await pixel(page, 300, 450))[3]).toBe(0);
  expect((await pixel(page, 900, 450))[3]).toBe(0);

  // 選択範囲を解除して描くと、全体に描ける
  await page.keyboard.press('Control+d');
  expect(await state(page, (s) => s.selection)).toBeNull();
  await drag(page, [[200, 800], [1000, 800]]);
  expect((await pixel(page, 300, 800))[3]).toBe(255);

  // 選択範囲の消去
  await page.keyboard.press('m');
  await drag(page, [[500, 400], [700, 500]], 4);
  await page.keyboard.press('Delete');
  expect((await pixel(page, 600, 450))[3]).toBe(0);
  expect((await pixel(page, 450, 450))[3]).toBe(255);
  await page.keyboard.press('Control+z');
  expect((await pixel(page, 600, 450))[3]).toBe(255);
  // 選択範囲の変更も取り消せる
  await page.keyboard.press('Control+z');
  expect(await state(page, (s) => s.selection)).toBeNull();
});

test('選択範囲: 全選択、クリックで解除、投げなわ、塗りつぶし', async ({ page }) => {
  await page.keyboard.press('Control+a');
  expect(await state(page, (s) => s.selection?.bounds)).toEqual({ x0: 0, y0: 0, x1: 1920, y1: 1080 });
  await page.keyboard.press('m');
  await click(page, 100, 100);
  expect(await state(page, (s) => s.selection)).toBeNull();

  await page.keyboard.press('l');
  await drag(page, [[400, 300], [800, 300], [800, 600], [400, 600], [400, 300]], 3);
  expect(await state(page, (s) => s.selection?.points.length ?? 0)).toBeGreaterThan(4);
  await setColor(page, '#ff0000');
  await page.keyboard.press('g');
  await page.evaluate(() => { (window as any).__app.store.fill.grow = 0; });
  await click(page, 600, 450);
  expect(await pixel(page, 600, 450)).toEqual([255, 0, 0, 255]);
  expect(await pixel(page, 420, 320)).toEqual([255, 0, 0, 255]);
  expect((await pixel(page, 300, 450))[3]).toBe(0);
  expect((await pixel(page, 900, 450))[3]).toBe(0);
});

test('手ブレ補正: 線の端がペンの位置まで届く', async ({ page }) => {
  await setSetting(page, 'pen', { size: 10, pressureSize: false, stabilizer: 100 });
  await drag(page, [[300, 300], [900, 300]]);
  expect((await pixel(page, 898, 300))[3]).toBeGreaterThan(0);
  expect((await pixel(page, 600, 300))[3]).toBe(255);
  expect((await pixel(page, 950, 300))[3]).toBe(0);
});

test('サイズのプリセットとツール切り替えのショートカット', async ({ page }) => {
  await page.locator('.size-presets [data-size="30"]').click();
  expect(await state(page, (s) => s.settings.pen.size)).toBe(30);
  await expect(page.locator('.size-presets [data-size="30"]')).toHaveAttribute('aria-pressed', 'true');
  for (const [key, tool] of [['b', 'brush'], ['g', 'fill'], ['j', 'lasso'], ['i', 'eyedropper'], ['m', 'selectRect'], ['l', 'selectLasso'], ['e', 'eraser'], ['p', 'pen']]) {
    await page.keyboard.press(key);
    expect(await state(page, (s) => s.tool)).toBe(tool);
  }
});

test('レイヤー移動: ドラッグ中はずらして表示し、離すと確定し、取り消せる', async ({ page }) => {
  await setSetting(page, 'pen', { size: 40, pressureSize: false });
  await click(page, 300, 300);
  const drawn = await layerHash(page);
  await page.keyboard.press('k');

  const a = await at(page, 100, 100);
  const b = await at(page, 400, 250);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  // ドラッグ中は、レイヤーの画素はそのままで、合成だけがずれる
  expect(await layerHash(page)).toBe(drawn);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const shown = await page.evaluate(([x, y]) => {
    const c = document.querySelector<HTMLCanvasElement>('.view-canvas')!;
    const r = c.getBoundingClientRect();
    const dpr = c.width / r.width;
    return Array.from(c.getContext('2d')!.getImageData(Math.round((x - r.left) * dpr), Math.round((y - r.top) * dpr), 1, 1).data);
  }, [(await at(page, 600, 450)).x, (await at(page, 600, 450)).y]);
  expect(shown.slice(0, 3)).toEqual([0, 0, 0]);
  await page.mouse.up();

  expect(await pixel(page, 600, 450)).toEqual([0, 0, 0, 255]);
  expect((await pixel(page, 300, 300))[3]).toBe(0);
  await page.keyboard.press('Control+z');
  expect(await layerHash(page)).toBe(drawn);
  await page.keyboard.press('Control+y');
  expect(await pixel(page, 600, 450)).toEqual([0, 0, 0, 255]);
});

test('レイヤー移動: はみ出した部分は失われ、p5 レイヤーは動かせない', async ({ page }) => {
  await setSetting(page, 'pen', { size: 40, pressureSize: false });
  await click(page, 100, 100);
  await page.keyboard.press('k');
  await drag(page, [[500, 500], [-100 + 500, 500]], 4);
  expect((await pixel(page, 100, 100))[3]).toBe(0);
  expect((await pixel(page, 0, 100))[3]).toBe(255);
  await drag(page, [[500, 500], [300, 500]], 4);
  // 2 回目の移動で全部はみ出す。取り消すと 1 回目の移動後に戻る
  expect((await pixel(page, 0, 100))[3]).toBe(0);
  await page.keyboard.press('Control+z');
  expect((await pixel(page, 0, 100))[3]).toBe(255);

  await page.getByRole('button', { name: '新規 p5 レイヤー' }).click();
  const before = await layerHash(page);
  await drag(page, [[500, 500], [700, 500]], 4);
  expect(await layerHash(page)).toBe(before);
  await expect(page.locator('.toast')).toContainText('p5 レイヤー');
});

test('F-COL-4 使った色の履歴: 描いた色が新しい順に並び、クリックで選べる', async ({ page }) => {
  await setSetting(page, 'pen', { size: 20, pressureSize: false });
  await expect(page.locator('.recent-colors button')).toHaveCount(0);
  for (const color of ['#ff0000', '#00ff00', '#0000ff', '#ff0000']) {
    await setColor(page, color);
    await drag(page, [[300, 300], [400, 300]]);
  }
  // 同じ色は先頭に移るだけで、重複しない
  await expect(page.locator('.recent-colors button')).toHaveCount(3);
  expect(await state(page, (s) => s.recentColors)).toEqual(['#ff0000', '#0000ff', '#00ff00']);

  await page.locator('.recent-colors [data-color="#00ff00"]').click();
  expect(await state(page, (s) => s.color)).toBe('#00ff00');

  // 消しゴムの色(描画色)は履歴に入らない
  await page.keyboard.press('e');
  await drag(page, [[300, 300], [400, 300]]);
  expect(await state(page, (s) => s.recentColors)).toEqual(['#ff0000', '#0000ff', '#00ff00']);

  // 12 色まで
  await page.keyboard.press('p');
  for (let i = 0; i < 14; i++) {
    await setColor(page, `#${(i * 16 + 16).toString(16).padStart(2, '0')}0000`);
    await click(page, 600 + i * 30, 500);
  }
  expect(await state(page, (s) => s.recentColors.length)).toBe(12);
});

test('F-COL-5 透明色: ペン・塗りつぶし・投げなわ塗りが、塗る代わりに消す', async ({ page }) => {
  // 全面を赤で塗った下地
  await page.evaluate(() => {
    const { store } = (window as any).__app;
    const ctx = store.activeLayer.canvas.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 1920, 1080);
    store.emit('pixels');
  });
  const filled = await layerHash(page);
  await page.getByTestId('transparent-color').check();
  expect(await state(page, (s) => s.transparent)).toBe(true);

  await setSetting(page, 'pen', { size: 40, pressureSize: false });
  await drag(page, [[300, 300], [600, 300]]);
  expect((await pixel(page, 450, 300))[3]).toBe(0);
  expect((await pixel(page, 450, 400))[3]).toBe(255);
  expect(await state(page, (s) => s.recentColors.length)).toBe(0);
  await page.keyboard.press('Control+z');
  expect(await layerHash(page)).toBe(filled);

  // 塗りつぶし: 同じ色の範囲を消す
  await page.keyboard.press('g');
  await page.evaluate(() => { (window as any).__app.store.fill.grow = 0; });
  await click(page, 100, 100);
  expect((await pixel(page, 100, 100))[3]).toBe(0);
  expect((await pixel(page, 1800, 1000))[3]).toBe(0);
  await page.keyboard.press('Control+z');

  // 投げなわ塗り
  await page.keyboard.press('j');
  await drag(page, [[400, 300], [800, 300], [800, 600], [400, 600], [400, 300]], 3);
  expect((await pixel(page, 600, 450))[3]).toBe(0);
  expect((await pixel(page, 100, 100))[3]).toBe(255);
  await page.keyboard.press('Control+z');

  // A が消す強さになる
  await page.keyboard.press('p');
  await setColor(page, '#000000', 0.5);
  await drag(page, [[300, 300], [600, 300]]);
  const a = (await pixel(page, 450, 300))[3];
  expect(a).toBeGreaterThan(120);
  expect(a).toBeLessThan(135);

  // 透明色を切ると、普通に塗る。スポイトで色を取ると透明色は切れる
  await page.getByTestId('transparent-color').uncheck();
  await setColor(page, '#0000ff');
  await drag(page, [[300, 700], [600, 700]]);
  expect(await pixel(page, 450, 700)).toEqual([0, 0, 255, 255]);
  await page.getByTestId('transparent-color').check();
  await page.keyboard.press('i');
  await click(page, 100, 100);
  expect(await state(page, (s) => s.transparent)).toBe(false);
});

test('T-HIS-1 1920×1080 で 300 本の線を描いても、履歴は上限を超えず古いものから捨てられる', async ({ page }) => {
  test.setTimeout(120000);
  await setSetting(page, 'pen', { size: 30, pressureSize: false });
  for (let i = 0; i < 300; i++) {
    await drag(page, [[100 + (i % 30) * 50, 100 + Math.floor(i / 30) * 80], [180 + (i % 30) * 50, 160 + Math.floor(i / 30) * 80]], 2);
  }
  const h = await state(page, (s) => ({ count: s.history.undoCount, bytes: s.history.totalBytes }));
  expect(h.count).toBe(200);
  expect(h.bytes).toBeLessThanOrEqual(512 * 1024 * 1024);
  // 取り消せるだけ取り消すと、古い 100 本は残る(履歴から捨てられている)
  for (let i = 0; i < 200; i++) await page.keyboard.press('Control+z');
  expect((await pixel(page, 140, 130))[3]).toBe(255);
  expect((await pixel(page, 140 + 29 * 50 - 0, 130 + 9 * 80))[3]).toBe(0);
});
