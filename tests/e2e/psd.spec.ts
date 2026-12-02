import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { getLayerImageData, initializeCanvas, readPsd, writePsd } from 'ag-psd';

// Node には canvas が無いので、画素だけを持つ ImageData もどきで読む
initializeCanvas(
  () => { throw new Error('canvas は使えません'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4), colorSpace: 'srgb' }) as ImageData,
);

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
});

/** 画面を通さずに、レイヤーの構成と画素を作る */
async function build(page: Page, paperVisible: boolean) {
  await page.evaluate((paper) => {
    const { store, commands } = (window as any).__app;
    commands.newDocument(64, 48, '#ffffff');
    const doc = store.doc;
    doc.paper.visible = paper;
    const add = (name: string, color: string, patch: object) => {
      const base = doc.layers[0];
      const layer = { ...base, canvas: Object.assign(document.createElement('canvas'), { width: 64, height: 48 }), name, id: name };
      const ctx = layer.canvas.getContext('2d')!;
      ctx.fillStyle = color;
      ctx.fillRect(8, 8, 20, 20);
      Object.assign(layer, patch);
      return layer;
    };
    doc.layers = [
      add('下', '#ff0000', {}),
      add('乗算の層', '#0000ff', { blend: 'multiply', opacity: 0.5, clip: true, lockAlpha: true }),
      add('加算の層', '#00ff00', { blend: 'add', visible: false }),
    ];
    doc.activeLayerId = 'ND';
    store.emit('doc', 'pixels');
  }, paperVisible);
}

async function exportedPsd(page: Page) {
  await page.getByText('ファイル', { exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PSD 書き出し' }).click()]);
  expect(download.suggestedFilename()).toBe('p5paint.psd');
  return readPsd(readFileSync(await download.path()), { skipThumbnail: true, skipCompositeImageData: true, useImageData: true });
}

test('PSD 書き出し: レイヤーの構成・合成モード・クリッピング・ロックが保たれる', async ({ page }) => {
  await build(page, true);
  const psd = await exportedPsd(page);
  expect([psd.width, psd.height]).toEqual([64, 48]);
  const layers = psd.children!;
  expect(layers.map((l) => l.name)).toEqual(['用紙', '下', '乗算の層', '加算の層']);
  const [, base, multiply, add] = layers;
  expect(base.blendMode).toBe('normal');
  expect(base.clipping).toBeFalsy();
  expect(multiply.blendMode).toBe('multiply');
  expect(multiply.opacity).toBeCloseTo(0.5, 2);
  expect(multiply.clipping).toBe(true);
  expect(multiply.transparencyProtected).toBe(true);
  expect(add.blendMode).toBe('linear dodge');
  expect(add.hidden).toBe(true);
  expect(base.hidden).toBeFalsy();

  // 画素: 下のレイヤーの赤い矩形が、位置を保って入っている
  const px = (l: typeof base, x: number, y: number) => {
    const d = (l.imageData ?? getLayerImageData(l))!;
    const i = ((y - (l.top ?? 0)) * d.width + (x - (l.left ?? 0))) * 4;
    return Array.from(d.data.slice(i, i + 4));
  };
  expect(px(base, 10, 10)).toEqual([255, 0, 0, 255]);
  expect(px(layers[0], 0, 0)).toEqual([255, 255, 255, 255]);
});

test('PSD 書き出し: 用紙を非表示にすると用紙のレイヤーが入らない', async ({ page }) => {
  await build(page, false);
  const psd = await exportedPsd(page);
  expect(psd.children!.map((l) => l.name)).toEqual(['下', '乗算の層', '加算の層']);
});

/** 画素を含む、ドキュメントの要約 */
const summary = (page: Page) =>
  page.evaluate(() => {
    const { store } = (window as any).__app;
    const hash = (c: HTMLCanvasElement) => {
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      let h = 2166136261;
      for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 16777619) >>> 0;
      return h;
    };
    const doc = store.doc;
    return {
      size: [doc.width, doc.height],
      paper: doc.paper,
      layers: doc.layers.map(function walk(l: any): any {
        if (l.kind === 'folder') {
          return { name: l.name, visible: l.visible, opacity: Math.round(l.opacity * 100) / 100, blend: l.blend, children: l.children.map(walk) };
        }
        return {
          name: l.name, visible: l.visible, opacity: Math.round(l.opacity * 100) / 100, blend: l.blend,
          clip: l.clip, lockAlpha: l.lockAlpha, hash: hash(l.canvas),
        };
      }),
    };
  });

async function openPsdFile(page: Page, file: string | { name: string; mimeType: string; buffer: Buffer }) {
  await page.getByText('ファイル', { exact: true }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'PSD を開く…' }).click()]);
  await chooser.setFiles(file);
}

for (const paper of [true, false]) {
  test(`T-IO-2 PSD を書き出して読み込み直す(用紙${paper ? 'あり' : 'なし'})`, async ({ page }) => {
    await build(page, paper);
    const before = await summary(page);
    await page.getByText('ファイル', { exact: true }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PSD 書き出し' }).click()]);
    const path = await download.path();
    // 別のドキュメントに切り替えてから読み込む
    await page.evaluate(() => (window as any).__app.commands.newDocument(10, 10, '#00ff00'));
    await openPsdFile(page, path);
    await expect(page.locator('.toast')).toContainText('を開きました');
    const after = await summary(page);
    expect(after.size).toEqual(before.size);
    expect(after.paper).toEqual(paper ? before.paper : { color: '#ffffff', visible: false });
    expect(after.layers.length).toBe(before.layers.length);
    after.layers.forEach((l: any, i: number) => {
      const b = before.layers[i];
      expect({ ...l, opacity: 0, hash: 0 }).toEqual({ ...b, opacity: 0, hash: 0 });
      // 不透明度は 8 ビットで保存される
      expect(Math.abs(l.opacity - b.opacity)).toBeLessThan(0.01);
      expect(l.hash).toBe(b.hash);
    });
  });
}

test('PSD 読み込み: フォルダーを保ち、未対応の合成モードと調整レイヤーは警告する', async ({ page }) => {
  const px = (r: number, g: number, b: number) => {
    const data = new Uint8ClampedArray(10 * 10 * 4);
    for (let i = 0; i < 100; i++) data.set([r, g, b, 255], i * 4);
    return { width: 10, height: 10, data, colorSpace: 'srgb' } as ImageData;
  };
  const bytes = writePsd({
    width: 40, height: 30,
    children: [
      { name: '背景', imageData: px(255, 255, 255), left: 0, top: 0 },
      {
        name: 'フォルダー', opened: true, opacity: 0.5, blendMode: 'multiply', hidden: false,
        children: [
          { name: '中の層', imageData: px(255, 0, 0), left: 5, top: 6, opacity: 0.5, blendMode: 'subtract' },
          { name: '隠れた層', imageData: px(0, 0, 255), left: 0, top: 0, hidden: true },
        ],
      },
      { name: '空の層' },
      { name: '調整', adjustment: { type: 'brightness/contrast', brightness: 10, contrast: 0 } },
    ],
  });
  await openPsdFile(page, { name: 'foreign.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: Buffer.from(bytes) });
  await expect(page.locator('.toast')).toContainText('注意');
  const s = await summary(page);
  expect(s.size).toEqual([40, 30]);
  expect(s.paper.visible).toBe(false);
  expect(s.layers.map((l: any) => [l.name, l.visible, l.opacity, l.blend])).toEqual([
    ['背景', true, 1, 'normal'],
    ['フォルダー', true, 0.5, 'multiply'],
    // 何も描いていないレイヤーは空のレイヤーとして残し、調整レイヤーは飛ばす
    ['空の層', true, 1, 'normal'],
  ]);
  await expect(page.locator('.toast')).toContainText('「調整」は画像が無いので飛ばしました');
  // フォルダーの不透明度や表示は、中のレイヤーに掛け合わせない
  expect(s.layers[1].children.map((l: any) => [l.name, l.visible, l.opacity, l.blend])).toEqual([
    ['中の層', true, 0.5, 'normal'],
    ['隠れた層', false, 1, 'normal'],
  ]);
  // 画素は left/top の位置に置かれる
  const color = await page.evaluate(() => {
    const l = (window as any).__app.store.doc.layers[1].children[0];
    const c = l.canvas.getContext('2d');
    return [Array.from(c.getImageData(5, 6, 1, 1).data), Array.from(c.getImageData(4, 6, 1, 1).data)];
  });
  expect(color).toEqual([[255, 0, 0, 255], [0, 0, 0, 0]]);
});

test('PSD 読み込み: PSD でないファイルは断る', async ({ page }) => {
  await openPsdFile(page, { name: 'bad.psd', mimeType: 'application/octet-stream', buffer: Buffer.from('not a psd') });
  await expect(page.locator('.toast')).toContainText('読み込みに失敗しました');
});
