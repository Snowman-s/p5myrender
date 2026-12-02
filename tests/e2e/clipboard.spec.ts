import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
});

const layerCount = (page: Page) => page.evaluate(() => (window as any).__app.store.doc.layers.length);

/** 指定の色で塗った PNG を作る */
const makePng = (page: Page, w: number, h: number, color: string) =>
  page.evaluate(async ([w, h, color]) => {
    const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = color as string;
    ctx.fillRect(0, 0, w as number, h as number);
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/png'));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, [w, h, color] as const);

/** クリップボードに入れた画像を、貼り付けのイベントとして届ける */
async function paste(page: Page, png: number[]) {
  // 実際の貼り付けは、フォーカスのある要素に届く
  await page.evaluate((bytes) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' }));
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, png);
}

const pixel = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => {
    const c = (window as any).__app.store.activeLayer.canvas as HTMLCanvasElement;
    return Array.from(c.getContext('2d')!.getImageData(px, py, 1, 1).data);
  }, [x, y]);

test('合成画像をコピーすると、用紙を含む PNG がクリップボードに入る', async ({ page }) => {
  await page.evaluate(() => {
    const { store } = (window as any).__app;
    const ctx = store.activeLayer.canvas.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(10, 10, 20, 20);
    store.emit('pixels');
  });
  await page.keyboard.press('Control+c');
  await expect(page.locator('.toast')).toContainText('コピーしました');
  const info = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType('image/png'));
    const c = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    return [bitmap.width, bitmap.height, Array.from(ctx.getImageData(15, 15, 1, 1).data), Array.from(ctx.getImageData(100, 100, 1, 1).data)];
  });
  expect(info).toEqual([1920, 1080, [255, 0, 0, 255], [255, 255, 255, 255]]);
});

test('画像を貼り付けると新規レイヤーになり、取り消せる', async ({ page }) => {
  const before = await layerCount(page);
  await paste(page, await makePng(page, 50, 40, '#00ff00'));
  await expect(page.locator('.toast')).toContainText('貼り付けました');
  expect(await layerCount(page)).toBe(before + 1);
  expect(await pixel(page, 0, 0)).toEqual([0, 255, 0, 255]);
  expect(await pixel(page, 49, 39)).toEqual([0, 255, 0, 255]);
  expect((await pixel(page, 50, 40))[3]).toBe(0);
  await page.keyboard.press('Control+z');
  expect(await layerCount(page)).toBe(before);
  await page.keyboard.press('Control+y');
  expect(await layerCount(page)).toBe(before + 1);
});

test('ドキュメントより大きい画像ははみ出した分が切れる', async ({ page }) => {
  await page.evaluate(() => (window as any).__app.commands.newDocument(30, 20, '#ffffff'));
  await paste(page, await makePng(page, 100, 100, '#0000ff'));
  await expect(page.locator('.toast')).toContainText('切れました');
  const size = await page.evaluate(() => {
    const c = (window as any).__app.store.activeLayer.canvas;
    return [c.width, c.height];
  });
  expect(size).toEqual([30, 20]);
  expect(await pixel(page, 29, 19)).toEqual([0, 0, 255, 255]);
});

test('文字を打ち込む場所では貼り付けを奪わない', async ({ page }) => {
  const before = await layerCount(page);
  await page.getByLabel('p5 のコード').click();
  await paste(page, await makePng(page, 10, 10, '#ff0000'));
  expect(await layerCount(page)).toBe(before);
});

test('メニューの貼り付け: クリップボードの画像を新規レイヤーにする', async ({ page }) => {
  const png = await makePng(page, 20, 20, '#ff00ff');
  await page.evaluate(async (bytes) => {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(bytes)], { type: 'image/png' }) })]);
  }, png);
  const before = await layerCount(page);
  await page.getByText('編集', { exact: true }).click();
  await page.getByRole('button', { name: '画像を貼り付け' }).click();
  await expect.poll(() => layerCount(page)).toBe(before + 1);
  expect(await pixel(page, 5, 5)).toEqual([255, 0, 255, 255]);
});

test('画像でないクリップボードは無視する', async ({ page }) => {
  const before = await layerCount(page);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', 'hello');
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  expect(await layerCount(page)).toBe(before);
});

/** ファイルをドロップしたときのイベントを届ける。ドロップが受け付けられたか(ブラウザの既定の動作を止めたか)を返す */
async function drop(page: Page, files: { name: string; type: string; bytes: number[] }[]) {
  return page.evaluate((list) => {
    const data = new DataTransfer();
    for (const f of list) data.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
    const target = document.querySelector('.view-canvas')!;
    const over = new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true });
    target.dispatchEvent(over);
    const dropped = new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true });
    target.dispatchEvent(dropped);
    return [over.defaultPrevented, dropped.defaultPrevented];
  }, files);
}

test('画像ファイルをドロップすると新規レイヤーになる', async ({ page }) => {
  const before = await layerCount(page);
  const png = await makePng(page, 30, 20, '#ff8800');
  expect(await drop(page, [{ name: 'a.png', type: 'image/png', bytes: png }])).toEqual([true, true]);
  await expect.poll(() => layerCount(page)).toBe(before + 1);
  expect(await pixel(page, 0, 0)).toEqual([255, 136, 0, 255]);
  await page.keyboard.press('Control+z');
  expect(await layerCount(page)).toBe(before);
});

test('複数の画像は 1 枚ずつレイヤーになり、画像でないものは無視する', async ({ page }) => {
  const before = await layerCount(page);
  const red = await makePng(page, 10, 10, '#ff0000');
  const blue = await makePng(page, 10, 10, '#0000ff');
  await drop(page, [
    { name: 'a.png', type: 'image/png', bytes: red },
    { name: 'memo.txt', type: 'text/plain', bytes: [104, 105] },
    { name: 'b.png', type: 'image/png', bytes: blue },
  ]);
  await expect.poll(() => layerCount(page)).toBe(before + 2);
  // 最後のファイルが一番上で、選択される
  expect(await pixel(page, 5, 5)).toEqual([0, 0, 255, 255]);
  await expect(page.locator('.toast')).toContainText('無視しました');
});

test('画像でないファイルだけのドロップは、受け付けたうえで通知する(ブラウザに開かせない)', async ({ page }) => {
  const before = await layerCount(page);
  expect(await drop(page, [{ name: 'memo.txt', type: 'text/plain', bytes: [104, 105] }])).toEqual([true, true]);
  await expect(page.locator('.toast')).toContainText('画像ファイルです');
  expect(await layerCount(page)).toBe(before);
});

test('ファイル以外のドラッグ(レイヤーの並べ替えなど)には干渉しない', async ({ page }) => {
  const prevented = await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', 'L1');
    const e = new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true });
    document.querySelector('.view-canvas')!.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(prevented).toBe(false);
});

const clipboardInfo = (page: Page, probes: [number, number][]) =>
  page.evaluate(async (points) => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType('image/png'));
    const c = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    return { size: [bitmap.width, bitmap.height], probes: points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data)) };
  }, probes);

/** 赤い矩形を描いたレイヤーに、それより小さい範囲を選ぶ */
async function redBlockWithSelection(page: Page) {
  await page.evaluate(() => {
    const { store } = (window as any).__app;
    const ctx = store.activeLayer.canvas.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(100, 100, 200, 200);
    store.emit('pixels');
    const pts = [[150, 150], [250, 150], [250, 250], [150, 250]].map(([x, y]) => ({ x, y }));
    store.selection = { points: pts, bounds: { x0: 150, y0: 150, x1: 250, y1: 250 }, get path() { const p = new Path2D(); pts.forEach((q, i) => (i ? p.lineTo(q.x, q.y) : p.moveTo(q.x, q.y))); p.closePath(); return p; } };
  });
}

test('選択範囲があるときのコピーは、範囲だけをコピーする', async ({ page }) => {
  await redBlockWithSelection(page);
  await page.keyboard.press('Control+c');
  await expect(page.locator('.toast')).toContainText('選択範囲');
  const info = await clipboardInfo(page, [[50, 50], [0, 0]]);
  expect(info.size).toEqual([100, 100]);
  expect(info.probes).toEqual([[255, 0, 0, 255], [255, 0, 0, 255]]);
  // 元のレイヤーは変わらない
  expect(await pixel(page, 120, 120)).toEqual([255, 0, 0, 255]);
});

test('切り取り: 選択範囲の画素をクリップボードに入れてレイヤーから消し、取り消せる', async ({ page }) => {
  await redBlockWithSelection(page);
  await page.keyboard.press('Control+x');
  await expect(page.locator('.toast')).toContainText('切り取りました');
  expect(await pixel(page, 200, 200)).toEqual([0, 0, 0, 0]);
  expect(await pixel(page, 120, 120)).toEqual([255, 0, 0, 255]);
  const info = await clipboardInfo(page, [[10, 10]]);
  expect(info.size).toEqual([100, 100]);
  expect(info.probes).toEqual([[255, 0, 0, 255]]);
  await page.keyboard.press('Control+z');
  expect(await pixel(page, 200, 200)).toEqual([255, 0, 0, 255]);
});

test('選択範囲が無いときは切り取らず通知する', async ({ page }) => {
  await page.keyboard.press('Control+x');
  await expect(page.locator('.toast')).toContainText('選択範囲がありません');
});
