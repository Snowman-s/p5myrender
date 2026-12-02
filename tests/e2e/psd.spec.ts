import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { getLayerImageData, initializeCanvas, readPsd } from 'ag-psd';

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
