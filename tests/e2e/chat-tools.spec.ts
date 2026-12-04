import { expect, test, type Page } from '@playwright/test';

/** Rust の MCP サーバーの代わりに、ツールの処理を直接呼ぶ */
const call = (page: Page, name: string, args: object = {}, allowWrite = false) =>
  page.evaluate(([name, args, allowWrite]) =>
    (window as any).__app.tools.handle('tools/call', { name, arguments: args }, allowWrite), [name, args, allowWrite] as const) as Promise<any>;

/** ツールが返した PNG の大きさと、指定した位置の色 */
const inspect = (page: Page, data: string, x: number, y: number) =>
  page.evaluate(async ([data, x, y]) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    return { width: img.width, height: img.height, px: Array.from(ctx.getImageData(x, y, 1, 1).data) };
  }, [data, x, y] as const);

async function open(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
  await page.evaluate(() => (window as any).__app.restored);
}

test('操作を許可していないときは読むツールだけが出て、書き込みは断る。知らないツールはエラー', async ({ page }) => {
  await open(page);
  const list = await page.evaluate(() => (window as any).__app.tools.handle('tools/list', {}, false));
  expect(list.tools.map((t: any) => t.name)).toEqual(['get_document', 'get_canvas', 'get_layer_image', 'get_layer_code', 'get_console']);
  const all = await page.evaluate(() => (window as any).__app.tools.handle('tools/list', {}, true));
  expect(all.tools.length).toBe(19);
  for (const t of all.tools) expect(t.inputSchema.type).toBe('object');
  // 操作を許可していないときは、一覧に無いツールを呼ばれても断る
  const refused = await call(page, 'create_folder', {}, false);
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain('許可していません');
  expect(await page.evaluate(() => (window as any).__app.store.doc.layers.length)).toBe(1);
  const r = await call(page, 'no_such_tool');
  expect(r.isError).toBe(true);
  await expect(page.evaluate(() => (window as any).__app.tools.handle('resources/list', {}, false))).rejects.toThrow(/未対応/);
});

test('get_document: 上にあるものから並べ、フォルダーの中身と p5 の状態を返す', async ({ page }) => {
  await open(page);
  const ids = await page.evaluate(() => {
    const { actions, store } = (window as any).__app;
    const base = store.activeNode.id;
    const p5 = actions.addP5Layer('circle(10, 10, 5);');
    actions.addFolder();
    const folder = store.activeNode.id;
    actions.addRasterLayer();
    const inner = store.activeNode.id;
    return { base, p5: p5.id, folder, inner };
  });
  const r = await call(page, 'get_document');
  expect(r.isError).toBeUndefined();
  const doc = JSON.parse(r.content[0].text);
  expect([doc.width, doc.height]).toEqual([1920, 1080]);
  expect(doc.activeId).toBe(ids.inner);
  expect(doc.layers.map((l: any) => l.id)).toEqual([ids.folder, ids.p5, ids.base]);
  expect(doc.layers[0].kind).toBe('folder');
  expect(doc.layers[0].children.map((l: any) => l.id)).toEqual([ids.inner]);
  expect(doc.layers[1].p5).toEqual({ seed: expect.any(Number), randomizeSeed: false, changedSinceRun: true, lastRunOk: null });
});

test('get_canvas と get_layer_image: 縮めた PNG を返し、透明な所は市松模様にする', async ({ page }) => {
  await open(page);
  const layerId = await page.evaluate(() => {
    const { store } = (window as any).__app;
    const layer = store.activeLayer;
    const ctx = layer.canvas.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 960, 1080);
    return layer.id;
  });
  const canvas = await call(page, 'get_canvas');
  expect(canvas.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
  // 1920×1080 を、長いほうの辺 1024 に縮める。右半分は用紙の白
  expect(await inspect(page, canvas.content[0].data, 100, 100)).toEqual({ width: 1024, height: 576, px: [255, 0, 0, 255] });
  expect((await inspect(page, canvas.content[0].data, 900, 100)).px).toEqual([255, 255, 255, 255]);

  const small = await call(page, 'get_canvas', { include_paper: false, max_size: 200 });
  const info = await inspect(page, small.content[0].data, 199, 1);
  expect([info.width, info.height]).toEqual([200, 113]);
  // 用紙を含めないときは、透明な所が市松模様(白か灰色)になり、透明にはならない
  expect(info.px[3]).toBe(255);
  expect([255, 208]).toContain(info.px[0]);

  const layer = await call(page, 'get_layer_image', { layer_id: layerId, max_size: 5000 });
  // 上限は 2048。元より大きくはしない
  expect(await inspect(page, layer.content[0].data, 10, 10)).toMatchObject({ width: 1920, height: 1080, px: [255, 0, 0, 255] });

  const missing = await call(page, 'get_layer_image', { layer_id: 'nope' });
  expect(missing.isError).toBe(true);
  expect(missing.content[0].text).toContain('get_document');
  const bad = await call(page, 'get_canvas', { max_size: 'big' });
  expect(bad.isError).toBe(true);
});

test('get_layer_code と get_console', async ({ page }) => {
  await open(page);
  const ids = await page.evaluate(async () => {
    const { actions, store, commands } = (window as any).__app;
    const raster = store.activeNode.id;
    const layer = actions.addP5Layer('print("hello from p5"); background(0);');
    await commands.p5.run(layer);
    return { raster, p5: layer.id };
  });
  const code = await call(page, 'get_layer_code', { layer_id: ids.p5 });
  expect(code.content[0].text).toBe('print("hello from p5"); background(0);');
  const notP5 = await call(page, 'get_layer_code', { layer_id: ids.raster });
  expect(notP5.isError).toBe(true);
  const log = await call(page, 'get_console');
  expect(log.content[0].text).toContain('hello from p5');
  expect(log.content[0].text).toContain('完了');
});

test('返答の途中にツールを使うと、返答の欄に記録が並ぶ', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const w = window as any;
    w.__chat = {};
    w.__app.chatTransport.setTransport({
      send: (req: any, onLine: (l: string) => void) => { w.__chat.req = req; return new Promise((resolve) => (w.__chat.pending = { onLine, resolve })); },
      abort: () => Promise.resolve(),
    });
  });
  await page.getByText('表示', { exact: true }).click();
  await page.getByRole('button', { name: /Claude チャットを開く/ }).click();
  const input = page.getByLabel('Claude へのメッセージ');
  await input.fill('絵を見て');
  await input.press('Enter');
  // 操作の許可は既定でオン
  expect(await page.evaluate(() => (window as any).__chat.req.allowWrite)).toBe(true);
  const line = (text: string) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
  await page.evaluate((l) => (window as any).__chat.pending.onLine(l), line('見てみます。'));
  await call(page, 'get_canvas', { max_size: 64 });
  await page.evaluate((l) => (window as any).__chat.pending.onLine(l), line('白い紙です。'));
  await page.evaluate(() => {
    const c = (window as any).__chat.pending;
    c.onLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '白い紙です。' }));
    c.resolve({ code: 0, stderr: '', aborted: false });
  });
  const reply = page.locator('.msg.assistant');
  await expect(reply.locator('> *')).toHaveText(['見てみます。', 'キャンバスを見ています', '白い紙です。']);
  // 返答が終わった後のツールの呼び出しは、どの返答にも記録しない
  await call(page, 'get_document');
  await expect(page.locator('.tool-note')).toHaveCount(1);
});
