import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { initializeCanvas, readPsd } from 'ag-psd';
import { strFromU8, unzipSync } from 'fflate';

// Node には canvas が無いので、画素だけを持つ ImageData もどきで読む
initializeCanvas(
  () => { throw new Error('canvas は使えません'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4), colorSpace: 'srgb' }) as ImageData,
);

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

/**
 * 画面を通さずに構成を作る。spec は下から順の並びで、文字列はレイヤー、配列はフォルダー
 * ([名前, 設定, 中身])。レイヤーの設定の fill は [色, x, y, w, h]
 */
type Spec = { name: string; fill?: [string, number, number, number, number]; patch?: object } | [string, object, Spec[]];
async function build(page: Page, specs: Spec[], size = [100, 100]) {
  await page.evaluate(([list, [w, h]]) => {
    const { store, commands, actions } = (window as any).__app;
    commands.newDocument(w, h, '#ffffff');
    const doc = store.doc;
    const make = (s: any): any => {
      // 選択中の項目の位置に入らないように、空の並びに作ってから取り出す
      doc.layers = [];
      doc.activeLayerId = '';
      if (Array.isArray(s)) {
        const [name, patch, children] = s;
        actions.addFolder();
        const f = store.activeNode;
        const kids = children.map(make);
        Object.assign(f, { name, ...patch, children: kids });
        return f;
      }
      actions.addRasterLayer();
      const l = store.activeNode;
      Object.assign(l, { name: s.name, ...s.patch });
      if (s.fill) {
        const [color, x, y, fw, fh] = s.fill;
        const ctx = l.canvas.getContext('2d');
        ctx.fillStyle = color;
        ctx.fillRect(x, y, fw, fh);
      }
      return l;
    };
    doc.layers = list.map(make);
    doc.activeLayerId = doc.layers[doc.layers.length - 1].id;
    store.history.clear();
    store.emit('doc', 'pixels');
  }, [specs, size] as const);
}

const composed = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => {
    const { store, renderDocument } = (window as any).__app;
    return Array.from(renderDocument(store.doc, true).getContext('2d').getImageData(px, py, 1, 1).data) as number[];
  }, [x, y]);

/** 構成の要約。フォルダーは [名前, 中身] */
const structure = (page: Page) =>
  page.evaluate(() => (window as any).__app.store.doc.layers.map(function walk(n: any): any {
    return n.kind === 'folder' ? [n.name, n.children.map(walk)] : n.name;
  }));

const select = (page: Page, name: string) =>
  page.evaluate((n) => {
    const { store, actions } = (window as any).__app;
    const find = (list: any[]): any => {
      for (const x of list) {
        if (x.name === n) return x;
        if (x.kind === 'folder') {
          const f = find(x.children);
          if (f) return f;
        }
      }
    };
    actions.selectLayer(find(store.doc.layers).id);
  }, name);

const near = (a: number[], b: number[], tol = 2) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

test('通過のフォルダーでは中の乗算が下の絵に効き、通常のフォルダーでは効かない', async ({ page }) => {
  const specs = (blend: string): Spec[] => [
    { name: '赤', fill: ['#ff0000', 0, 0, 100, 100] },
    ['F', { blend }, [{ name: '乗算', fill: ['#00ff00', 0, 0, 100, 100], patch: { blend: 'multiply' } }]],
  ];
  await build(page, specs('passThrough'));
  expect(await composed(page, 50, 50)).toEqual([0, 0, 0, 255]);
  await build(page, specs('normal'));
  expect(await composed(page, 50, 50)).toEqual([0, 255, 0, 255]);
});

for (const blend of ['passThrough', 'normal']) {
  test(`フォルダーの不透明度は、中を合成した結果にまとめて掛かる(${blend})`, async ({ page }) => {
    // 2 枚の赤が重なる所と重ならない所で、濃さが同じになる
    await build(page, [
      ['F', { blend, opacity: 0.5 }, [
        { name: 'a', fill: ['#ff0000', 0, 0, 60, 100] },
        { name: 'b', fill: ['#ff0000', 40, 0, 60, 100] },
      ]],
    ]);
    const single = await composed(page, 10, 50);
    const overlap = await composed(page, 50, 50);
    expect(near(single, [255, 128, 128, 255])).toBe(true);
    expect(near(overlap, single, 1)).toBe(true);
  });
}

test('非表示のフォルダーは中のレイヤーも隠し、中のレイヤーには描けない', async ({ page }) => {
  await build(page, [['F', { visible: false }, [{ name: '赤', fill: ['#ff0000', 0, 0, 100, 100] }]]]);
  expect(await composed(page, 50, 50)).toEqual([255, 255, 255, 255]);
  await select(page, '赤');
  const box = (await page.getByTestId('view').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.toast')).toContainText('非表示のフォルダーの中のレイヤーには描けません');
});

test('フォルダーを選んで描こうとすると断る。新規レイヤーはフォルダーの中の一番上に入る', async ({ page }) => {
  await build(page, [{ name: '下' }, ['F', {}, [{ name: '中' }]]]);
  await select(page, 'F');
  const box = (await page.getByTestId('view').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.toast')).toContainText('フォルダーには描けません');
  await page.keyboard.press('Control+Shift+N');
  expect(await structure(page)).toEqual(['下', ['F', ['中', 'レイヤー 1']]]);
});

test('パネル: 字下げ、開閉、フォルダーの設定(通過・クリッピング不可)', async ({ page }) => {
  await build(page, [{ name: '下' }, ['F', {}, [{ name: '中1' }, { name: '中2' }]]]);
  const rows = page.locator('.layers li');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(1)).toHaveAttribute('data-depth', '1');
  await expect(rows.nth(0)).toContainText('2 項目');

  await select(page, 'F');
  await expect(page.getByTestId('layer-blend')).toHaveValue('passThrough');
  await expect(page.getByTestId('layer-clip')).toBeDisabled();
  await expect(page.getByTestId('layer-lock')).toBeDisabled();
  await page.getByTestId('layer-blend').selectOption('multiply');
  expect(await page.evaluate(() => (window as any).__app.store.activeNode.blend)).toBe('multiply');

  // フォルダーの中の一番下は、クリッピングできない
  await select(page, '中1');
  await expect(page.getByTestId('layer-clip')).toBeDisabled();
  await expect(page.getByTestId('layer-blend').locator('option[value="passThrough"]')).toBeHidden();
  await select(page, '中2');
  await expect(page.getByTestId('layer-clip')).toBeEnabled();

  await rows.nth(0).locator('.folder-toggle').click();
  await expect(rows).toHaveCount(2);
  await rows.nth(0).locator('.folder-toggle').click();
  await expect(rows).toHaveCount(4);
});

test('ドラッグでフォルダーに入れ、下へでフォルダーの外に出す。取り消し・やり直しで構成が戻る', async ({ page }) => {
  await build(page, [{ name: 'a' }, ['F', {}, [{ name: 'b' }]], { name: 'c' }]);
  const row = (name: string) => page.locator('.layers li', { has: page.locator('.layer-name', { hasText: new RegExp(`^${name}$`) }) });
  // フォルダーの行の真ん中に落とすと、中の一番上に入る
  await row('c').dragTo(row('F'));
  expect(await structure(page)).toEqual(['a', ['F', ['b', 'c']]]);

  await select(page, 'b');
  await page.getByRole('button', { name: '下へ' }).click();
  expect(await structure(page)).toEqual(['a', 'b', ['F', ['c']]]);
  await page.getByRole('button', { name: '下へ' }).click();
  expect(await structure(page)).toEqual(['b', 'a', ['F', ['c']]]);

  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  expect(await structure(page)).toEqual(['a', ['F', ['b', 'c']]]);
  await page.keyboard.press('Control+z');
  expect(await structure(page)).toEqual(['a', ['F', ['b']], 'c']);
  await page.keyboard.press('Control+y');
  await page.keyboard.press('Control+y');
  expect(await structure(page)).toEqual(['a', 'b', ['F', ['c']]]);

  // フォルダーを自分の中には入れられない
  await page.evaluate(() => {
    const { store, actions } = (window as any).__app;
    const f = store.doc.layers[2];
    return actions.moveNode(f.id, { parent: f, index: 0 });
  });
  expect(await structure(page)).toEqual(['a', 'b', ['F', ['c']]]);
});

test('フォルダーに入れる・複製・削除と取り消し。最後のレイヤーを含むフォルダーは消せない', async ({ page }) => {
  await build(page, [{ name: 'a', fill: ['#ff0000', 0, 0, 10, 10] }, { name: 'b' }]);
  await select(page, 'a');
  await page.getByText('レイヤー', { exact: true }).first().click();
  await page.getByRole('button', { name: 'フォルダーに入れる' }).click();
  expect(await structure(page)).toEqual([['フォルダー 1', ['a']], 'b']);

  await select(page, 'フォルダー 1');
  await page.getByRole('button', { name: '複製' }).click();
  expect(await structure(page)).toEqual([['フォルダー 1', ['a']], ['フォルダー 1 のコピー', ['a']], 'b']);
  // 複製は画像も別に持つ
  const separate = await page.evaluate(() => {
    const [f, g] = (window as any).__app.store.doc.layers;
    return f.children[0] !== g.children[0] && f.children[0].canvas !== g.children[0].canvas
      && g.children[0].canvas.getContext('2d').getImageData(5, 5, 1, 1).data[0] === 255;
  });
  expect(separate).toBe(true);

  await page.getByRole('button', { name: '削除' }).click();
  expect(await structure(page)).toEqual([['フォルダー 1', ['a']], 'b']);
  await page.keyboard.press('Control+z');
  expect(await structure(page)).toEqual([['フォルダー 1', ['a']], ['フォルダー 1 のコピー', ['a']], 'b']);

  await build(page, [['F', {}, [{ name: 'only' }]]]);
  await select(page, 'F');
  await page.getByRole('button', { name: '削除' }).click();
  await expect(page.locator('.toast')).toContainText('最後のレイヤーは削除できません');
  expect(await structure(page)).toEqual([['F', ['only']]]);
});

test('下のレイヤーに結合: フォルダーの中の一番下と、下がフォルダーのときは断る', async ({ page }) => {
  await build(page, [['F', {}, [{ name: 'in' }]], { name: 'top' }]);
  await select(page, 'top');
  await page.getByRole('button', { name: '下のレイヤーに結合' }).click();
  await expect(page.locator('.toast')).toContainText('フォルダーには結合できません');
  await select(page, 'in');
  await page.getByRole('button', { name: '下のレイヤーに結合' }).click();
  await expect(page.locator('.toast')).toContainText('フォルダーの中の一番下');
  expect(await structure(page)).toEqual([['F', ['in']], 'top']);
});

test('p5 の BELOW は、フォルダーの中では手前の中身と、フォルダーより下を含み、上は含まない', async ({ page }) => {
  await build(page, [
    { name: '赤', fill: ['#ff0000', 0, 0, 1920, 1080] },
    ['F', {}, [{ name: '緑', fill: ['#00ff00', 0, 0, 500, 1080] }]],
    { name: '青', fill: ['#0000ff', 0, 0, 1920, 1080] },
  ], [1920, 1080]);
  await select(page, 'F');
  await page.getByLabel('p5 のコード').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('function setup() { image(BELOW, 0, 0); filter(INVERT); }');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('log')).toContainText(/完了|エラー/);
  expect(await structure(page)).toEqual(['赤', ['F', ['緑', 'p5 1']], '青']);
  const px = (x: number) => page.evaluate((px) => Array.from((window as any).__app.store.activeLayer.canvas.getContext('2d').getImageData(px, 500, 1, 1).data), x);
  // 緑の反転は赤紫、赤の反転は水色
  expect(await px(100)).toEqual([255, 0, 255, 255]);
  expect(await px(1000)).toEqual([0, 255, 255, 255]);
});

test('プロジェクトの保存と読み込みで、入れ子の構成と設定が戻る。フォルダーが無ければ版は 1', async ({ page }) => {
  await build(page, [
    { name: 'a', fill: ['#ff0000', 0, 0, 10, 10] },
    ['F', { blend: 'multiply', opacity: 0.5, visible: false, open: false }, [
      { name: 'b', fill: ['#00ff00', 0, 0, 10, 10] },
      ['G', {}, [{ name: 'c', patch: { clip: false } }]],
      ['空', {}, []],
    ]],
  ]);
  const versionOf = async () => {
    const bytes = await page.evaluate(async () => {
      const { store, project } = (window as any).__app;
      return Array.from(await project.serializeProject(store.doc) as Uint8Array);
    });
    return JSON.parse(strFromU8(unzipSync(new Uint8Array(bytes))['manifest.json'])).version;
  };
  expect(await versionOf()).toBe(2);
  const layers = await page.evaluate(async () => {
    const { store, project } = (window as any).__app;
    const doc = await project.parseProject(await project.serializeProject(store.doc));
    const walk = (n: any): any => {
      if (n.kind === 'folder') {
        return { name: n.name, blend: n.blend, opacity: n.opacity, visible: n.visible, open: n.open, children: n.children.map(walk) };
      }
      const d = n.canvas.getContext('2d').getImageData(5, 5, 1, 1).data;
      return { name: n.name, red: d[0], green: d[1] };
    };
    return doc.layers.map(walk);
  });
  expect(layers).toEqual([
    { name: 'a', red: 255, green: 0 },
    {
      name: 'F', blend: 'multiply', opacity: 0.5, visible: false, open: false, children: [
        { name: 'b', red: 0, green: 255 },
        { name: 'G', blend: 'passThrough', opacity: 1, visible: true, open: true, children: [{ name: 'c', red: 0, green: 0 }] },
        { name: '空', blend: 'passThrough', opacity: 1, visible: true, open: true, children: [] },
      ],
    },
  ]);

  // フォルダーが無ければ、古い版のアプリでも開けるように版 1 で書く
  await build(page, [{ name: 'a' }]);
  expect(await versionOf()).toBe(1);
});

test('PSD の書き出しと読み込みで、フォルダーの構成・合成モード・開閉が保たれる', async ({ page }) => {
  await build(page, [
    { name: 'a', fill: ['#ff0000', 0, 0, 10, 10] },
    ['F', { blend: 'normal', opacity: 0.5, open: false }, [
      { name: 'b', fill: ['#00ff00', 0, 0, 10, 10] },
      ['G', { visible: false }, [{ name: 'c', fill: ['#0000ff', 0, 0, 10, 10] }]],
      ['空', {}, []],
    ]],
    { name: 'top', patch: { clip: true } },
  ]);
  await page.getByText('ファイル', { exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PSD 書き出し' }).click()]);
  const path = await download.path();
  const psd = readPsd(readFileSync(path), { skipThumbnail: true, skipCompositeImageData: true, useImageData: true });
  const names = (list: any[]): any[] => list.map((l) => (l.children ? [l.name, names(l.children)] : l.name));
  expect(names(psd.children!)).toEqual(['用紙', 'a', ['F', ['b', ['G', ['c']], ['空', []]]], 'top']);
  const F = psd.children![2];
  expect(F.blendMode).toBe('normal');
  expect(F.opacity).toBeCloseTo(0.5, 2);
  expect(F.opened).toBe(false);
  expect(F.children![1].blendMode).toBe('pass through');
  expect(F.children![1].hidden).toBe(true);
  // フォルダーのすぐ上のクリッピングは、このアプリでは効かないので書き出さない
  expect(psd.children![3].clipping).toBeFalsy();

  await page.evaluate(() => (window as any).__app.commands.newDocument(10, 10, '#00ff00'));
  await page.getByText('ファイル', { exact: true }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'PSD を開く…' }).click()]);
  await chooser.setFiles(path);
  await expect(page.locator('.toast')).toContainText('を開きました');
  // 空のフォルダーも、レイヤーではなくフォルダーとして戻る
  expect(await structure(page)).toEqual(['a', ['F', ['b', ['G', ['c']], ['空', []]]], 'top']);
  const folders = await page.evaluate(() => {
    const F = (window as any).__app.store.doc.layers[1];
    return [F.blend, Math.round(F.opacity * 100), F.open, F.children[1].blend, F.children[1].visible];
  });
  expect(folders).toEqual(['normal', 50, false, 'passThrough', false]);
});
