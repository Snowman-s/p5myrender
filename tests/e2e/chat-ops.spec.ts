import { expect, test, type Page } from '@playwright/test';

/** Rust の MCP サーバーの代わりに、ツールの処理を直接呼ぶ(操作を許可した状態) */
const call = (page: Page, name: string, args: object = {}) =>
  page.evaluate(([name, args]) =>
    (window as any).__app.tools.handle('tools/call', { name, arguments: args }, true), [name, args] as const) as Promise<any>;
const ok = async (page: Page, name: string, args: object = {}) => {
  const r = await call(page, name, args);
  expect(r.isError, `${name}: ${r.content?.[0]?.text}`).toBeFalsy();
  return r;
};
const idOf = (r: any) => JSON.parse(r.content[0].text).id as string;

/** 上から順の、名前の木(フォルダーは [名前, [中身]]) */
const tree = (page: Page) => page.evaluate(() => {
  const walk = (nodes: any[]): any[] => [...nodes].reverse().map((n) => (n.kind === 'folder' ? [n.name, walk(n.children)] : n.name));
  return walk((window as any).__app.store.doc.layers);
});
const undoCount = (page: Page) => page.evaluate(() => (window as any).__app.store.history.undoCount);

async function open(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
  await page.evaluate(() => (window as any).__app.restored);
}

test('レイヤーの整理: 作成・移動・名前・設定・複製・削除を行い、1 回の取り消しで全部戻る', async ({ page }) => {
  await open(page);
  const base = await page.evaluate(() => (window as any).__app.store.activeNode.id);
  await page.evaluate(() => (window as any).__app.tools.startReply());
  const before = await tree(page);
  const historyBefore = await undoCount(page);

  const folder = idOf(await ok(page, 'create_folder', { name: '背景' }));
  const sky = idOf(await ok(page, 'create_raster_layer', { name: '空', target_id: base, placement: 'above' }));
  const ground = idOf(await ok(page, 'create_raster_layer', { name: '地面', target_id: folder, placement: 'inside' }));
  await ok(page, 'move_node', { node_id: sky, target_id: folder, placement: 'inside' });
  await ok(page, 'rename_node', { node_id: base, name: '線画' });
  await ok(page, 'set_node_props', { node_id: ground, opacity: 0.5, blend: 'multiply', visible: false });
  await ok(page, 'set_node_props', { node_id: folder, blend: 'passThrough' });
  const copy = idOf(await ok(page, 'duplicate_node', { node_id: folder }));
  await ok(page, 'delete_node', { node_id: copy });
  expect(await tree(page)).toEqual([['背景', ['空', '地面']], '線画']);
  const props = await page.evaluate((id) => {
    const find = (nodes: any[]): any => nodes.map((n) => (n.id === id ? n : n.children && find(n.children))).find(Boolean);
    const n = find((window as any).__app.store.doc.layers);
    return { opacity: n.opacity, blend: n.blend, visible: n.visible };
  }, ground);
  expect(props).toEqual({ opacity: 0.5, blend: 'multiply', visible: false });
  // 選択は変えない
  expect(await page.evaluate(() => (window as any).__app.store.activeNode.id)).toBe(base);
  expect(await page.evaluate(() => (window as any).__app.tools.wrote)).toBe(true);

  // 1 回の返答の操作は、履歴の 1 項目にまとまる
  expect(await undoCount(page)).toBe(historyBefore + 1);
  expect(await page.evaluate(() => (window as any).__app.store.history.undoLabel)).toBe('Claude の操作');
  await page.evaluate(() => (window as any).__app.actions.undo());
  expect(await tree(page)).toEqual(before);
  await page.evaluate(() => (window as any).__app.actions.redo());
  expect(await tree(page)).toEqual([['背景', ['空', '地面']], '線画']);
});

test('別の返答や、間に入ったユーザーの操作で、取り消しのまとまりが分かれる', async ({ page }) => {
  await open(page);
  const h0 = await undoCount(page);
  await page.evaluate(() => (window as any).__app.tools.startReply());
  await ok(page, 'create_raster_layer', { name: 'A' });
  await page.evaluate(() => (window as any).__app.actions.addRasterLayer());
  await ok(page, 'create_raster_layer', { name: 'B' });
  await page.evaluate(() => (window as any).__app.tools.startReply());
  await ok(page, 'create_raster_layer', { name: 'C' });
  expect(await undoCount(page)).toBe(h0 + 4);
});

test('p5: 作って実行し、コードを直して再実行する。エラーは行と内容を返し、まとめて取り消せる', async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).__app.tools.startReply());
  const h0 = await undoCount(page);
  const created = await ok(page, 'create_p5_layer', { name: '空の色', code: 'background(0, 0, 255);\nprint("blue");', seed: 7 });
  const id = created.content[0].text.match(/id: (\S+)/)[1];
  const report = JSON.parse(created.content[0].text.split('\n').slice(1).join('\n'));
  expect(report.status).toBe('done');
  expect(report.console.join('\n')).toContain('blue');
  const pixel = () => page.evaluate((id) => {
    const l = (window as any).__app.store.doc.layers.find((n: any) => n.id === id);
    return l ? Array.from(l.canvas.getContext('2d').getImageData(3, 3, 1, 1).data) : null;
  }, id);
  expect(await pixel()).toEqual([0, 0, 255, 255]);

  const broken = await call(page, 'set_p5_code', { layer_id: id, code: 'background(0);\nnoSuchFunction();' });
  expect(broken.isError).toBe(true);
  expect(JSON.parse(broken.content[0].text)).toMatchObject({ status: 'error', line: 2 });
  await ok(page, 'set_p5_code', { layer_id: id, code: 'background(255, 0, 0);' });
  expect(await pixel()).toEqual([255, 0, 0, 255]);
  await ok(page, 'set_p5_seed', { layer_id: id, seed: 99 });
  expect(await page.evaluate((id) => (window as any).__app.store.doc.layers.find((n: any) => n.id === id).p5.seed, id)).toBe(99);
  const code = await ok(page, 'get_layer_code', { layer_id: id });
  expect(code.content[0].text).toBe('background(255, 0, 0);');

  expect(await undoCount(page)).toBe(h0 + 1);
  await page.evaluate(() => (window as any).__app.actions.undo());
  expect(await pixel()).toBeNull();

  await page.evaluate(() => (window as any).__app.actions.redo());
  expect(await pixel()).toEqual([255, 0, 0, 255]);
  await ok(page, 'rasterize_layer', { layer_id: id });
  expect(await page.evaluate((id) => (window as any).__app.store.doc.layers.find((n: any) => n.id === id).kind, id)).toBe('raster');
});

test('p5 の実行を待つ間のユーザーの操作は、Claude のまとまりに入らない', async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).__app.tools.startReply());
  const created = await ok(page, 'create_p5_layer', { code: 'background(0, 255, 0);', run: false });
  const id = created.content[0].text.match(/id: (\S+)/)[1];
  const h1 = await undoCount(page);
  const labels = await page.evaluate(async (id) => {
    const { tools, actions, store } = (window as any).__app;
    const running = tools.handle('tools/call', { name: 'run_p5', arguments: { layer_id: id } }, true);
    // 実行中にユーザーがレイヤーを足す
    await new Promise((r) => setTimeout(r, 0));
    actions.addRasterLayer();
    await running;
    return store.history.undoLabel;
  }, id);
  // 作成(まとまり)→ ユーザーの追加 → 実行の結果(新しいまとまり)
  expect(await undoCount(page)).toBe(h1 + 2);
  expect(labels).toBe('Claude の操作');
});

test('できない操作は理由を返し、何も変えない', async ({ page }) => {
  await open(page);
  const base = await page.evaluate(() => (window as any).__app.store.activeNode.id);
  const expectError = async (name: string, args: object, pattern: RegExp) => {
    const r = await call(page, name, args);
    expect(r.isError, name).toBe(true);
    expect(r.content[0].text).toMatch(pattern);
  };
  const before = await tree(page);
  const h0 = await undoCount(page);
  await expectError('delete_node', { node_id: base }, /残らなく/);
  await expectError('set_node_props', { node_id: base, clipping: true }, /クリッピングできません/);
  await expectError('create_raster_layer', { target_id: base, placement: 'inside' }, /フォルダーではない/);
  await expectError('move_node', { node_id: base, target_id: base, placement: 'above' }, /自分自身/);
  await expectError('rename_node', { node_id: 'nope', name: 'x' }, /get_document/);
  await expectError('set_node_props', { node_id: base, opacity: 2 }, /0〜1/);
  await expectError('set_node_props', { node_id: base, blend: 'passThrough' }, /blend は/);
  await expectError('run_p5', { layer_id: base }, /p5 レイヤーではありません/);
  await expectError('merge_down', { layer_id: base }, /下にレイヤーがありません/);
  const folder = idOf(await ok(page, 'create_folder', {}));
  await expectError('move_node', { node_id: folder, target_id: folder, placement: 'inside' }, /自分自身/);

  // 自由変形の途中は、操作を断る
  await page.evaluate(() => (window as any).__app.commands.startTransform());
  await expectError('rename_node', { node_id: base, name: 'x' }, /自由変形/);
  await page.evaluate(() => (window as any).__app.commands.finishTransform(false));
  expect(await tree(page)).toEqual([['フォルダー 1', []], ...before]);
  expect(await undoCount(page)).toBe(h0 + 1);
});

test('チャット: 「操作を許可」を送る内容に反映し、操作した返答には取り消しの案内を出す', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const w = window as any;
    w.__chat = { reqs: [] };
    w.__app.chatTransport.setTransport({
      send: (req: any, onLine: (l: string) => void) => { w.__chat.reqs.push(req); return new Promise((resolve) => (w.__chat.pending = { onLine, resolve })); },
      abort: () => Promise.resolve(),
    });
  });
  await page.getByText('表示', { exact: true }).click();
  await page.getByRole('button', { name: /Claude チャットを開く/ }).click();
  const panel = page.getByRole('complementary', { name: 'Claude チャット' });
  const input = page.getByLabel('Claude へのメッセージ');
  const finish = () => page.evaluate(() => {
    const c = (window as any).__chat.pending;
    c.onLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'しました' }));
    c.resolve({ code: 0, stderr: '', aborted: false });
  });

  await expect(panel.getByLabel('操作を許可')).toBeChecked();
  await input.fill('フォルダーを作って');
  await input.press('Enter');
  expect(await page.evaluate(() => (window as any).__chat.reqs[0].allowWrite)).toBe(true);
  await ok(page, 'create_folder', { name: '整理' });
  await finish();
  await expect(panel.locator('.tool-note')).toHaveText(['フォルダー「整理」を「レイヤー 1」の上に作成']);
  await expect(panel.locator('.msg.note')).toHaveText('この返答での変更は、取り消し(Ctrl+Z)でまとめて戻せます');

  // 読むだけの返答には案内を出さない。オフは覚えておく
  await panel.getByLabel('操作を許可').uncheck();
  await input.fill('見るだけ');
  await input.press('Enter');
  expect(await page.evaluate(() => (window as any).__chat.reqs[1].allowWrite)).toBe(false);
  await finish();
  await expect(panel.locator('.msg.note')).toHaveCount(1);
  await page.reload();
  await page.waitForFunction(() => '__app' in window);
  await expect(page.getByRole('complementary', { name: 'Claude チャット' }).getByLabel('操作を許可')).not.toBeChecked();
});
