import { expect, test, type Page } from '@playwright/test';

const errorsOf = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  errorsOf.set(page, errors);
  page.on('pageerror', (e) => errors.push(String(e)));
  // p5 は傾きセンサーを登録するが、sandbox では許可していないので警告が出る
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Permissions policy violation')) errors.push(m.text()); });
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
});

test.afterEach(async ({ page }) => {
  expect(errorsOf.get(page)).toEqual([]);
});

/** ドキュメント座標を、画面上のクリック位置にする */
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

async function stroke(page: Page, points: [number, number][]) {
  const first = await at(page, ...points[0]);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const p of points.slice(1)) {
    const s = await at(page, ...p);
    await page.mouse.move(s.x, s.y, { steps: 8 });
  }
  await page.mouse.up();
}

/** 選択中のレイヤーの画素 */
const pixel = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => {
    const c = (window as any).__app.store.activeLayer.canvas as HTMLCanvasElement;
    return Array.from(c.getContext('2d')!.getImageData(px, py, 1, 1).data);
  }, [x, y]);

/** 用紙込みの合成結果の画素 */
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

const layerCount = (page: Page) => page.evaluate(() => (window as any).__app.store.doc.layers.length);

async function setSetting(page: Page, tool: 'pen' | 'eraser', patch: Record<string, unknown>) {
  await page.evaluate(([t, p]) => {
    const { store } = (window as any).__app;
    const { opacity, ...rest } = p as Record<string, unknown>;
    Object.assign(store.settings[t as string], rest);
    // ペンの不透明度は描画色のアルファが担う
    if (opacity !== undefined) {
      if (t === 'pen') store.alpha = opacity; else store.settings[t as string].opacity = opacity;
    }
    store.emit('tool');
  }, [tool, patch] as const);
}

async function setCode(page: Page, code: string) {
  const editor = page.getByLabel('p5 のコード');
  await editor.click();
  await page.keyboard.press('Control+a');
  // 括弧の自動補完を避けるため、まとめて挿入する
  await page.keyboard.insertText(code);
}

async function runAndWait(page: Page) {
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('log')).toContainText(/完了|エラー|Error|時間切れ|行目/);
}

test('T-DRAW-1 線を引く・取り消し・やり直し', async ({ page }) => {
  await setSetting(page, 'pen', { size: 40 });
  const empty = await layerHash(page);
  await stroke(page, [[300, 300], [900, 500]]);
  const drawn = await layerHash(page);
  expect(drawn).not.toBe(empty);
  expect(await pixel(page, 600, 400)).toEqual([0, 0, 0, 255]);
  await page.keyboard.press('Control+z');
  expect(await layerHash(page)).toBe(empty);
  await page.keyboard.press('Control+y');
  expect(await layerHash(page)).toBe(drawn);
});

test('重なる線を何本も取り消すと、元の画素に戻る', async ({ page }) => {
  await setSetting(page, 'pen', { size: 30, opacity: 0.37 });
  const hashes = [await layerHash(page)];
  for (let i = 0; i < 4; i++) {
    await stroke(page, [[300, 300 + i * 7], [900, 320 - i * 5]]);
    hashes.push(await layerHash(page));
  }
  for (let i = 3; i >= 0; i--) {
    await page.keyboard.press('Control+z');
    expect(await layerHash(page)).toBe(hashes[i]);
  }
});

test('T-DRAW-2 1 本の線の中では不透明度が重ならない', async ({ page }) => {
  await setSetting(page, 'pen', { size: 40, opacity: 0.5 });
  await stroke(page, [[300, 300], [900, 300], [300, 300], [900, 300], [300, 300]]);
  expect((await pixel(page, 600, 300))[3]).toBeGreaterThanOrEqual(126);
  expect((await pixel(page, 600, 300))[3]).toBeLessThanOrEqual(129);
});

test('描いている途中でもプレビューが合成に反映される', async ({ page }) => {
  await setSetting(page, 'pen', { size: 60 });
  const a = await at(page, 400, 400);
  const b = await at(page, 800, 400);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const shown = await page.evaluate(([x, y]) => {
    const c = document.querySelector<HTMLCanvasElement>('.view-canvas')!;
    const r = c.getBoundingClientRect();
    const dpr = c.width / r.width;
    return Array.from(c.getContext('2d')!.getImageData(Math.round((x - r.left) * dpr), Math.round((y - r.top) * dpr), 1, 1).data);
  }, [(a.x + b.x) / 2, (a.y + b.y) / 2]);
  expect(shown.slice(0, 3)).toEqual([0, 0, 0]);
  expect((await pixel(page, 600, 400))[3]).toBe(0);
  await page.mouse.up();
  expect((await pixel(page, 600, 400))[3]).toBe(255);
});

test('カラーサークルと RGBA 入力で描画色を決める', async ({ page }) => {
  const wheel = page.getByLabel('カラーサークル');
  const box = (await wheel.boundingBox())!;
  // 四角の右上は彩度・明度が最大。そのうえで輪の右端(色相 0 度)を押すと赤になる
  await page.mouse.click(box.x + box.width / 2 + 44, box.y + box.height / 2 - 44);
  await page.mouse.click(box.x + box.width - 9, box.y + box.height / 2);
  const state = () => page.evaluate(() => { const { store } = (window as any).__app; return [store.color, store.alpha]; });
  expect((await state())[0]).toBe('#ff0000');
  await page.getByLabel('色(16進数)').fill('#00ff0080');
  await page.getByLabel('色(16進数)').press('Enter');
  expect(await state()).toEqual(['#00ff00', 128 / 255]);
  await page.getByLabel('A', { exact: true }).fill('255');
  await page.getByLabel('A', { exact: true }).press('Enter');
  await page.getByLabel('B', { exact: true }).fill('51');
  await page.getByLabel('B', { exact: true }).press('Enter');
  expect(await state()).toEqual(['#00ff33', 1]);
  // 半透明の色で描くと、描いた画素のアルファが色のアルファになる
  await page.getByLabel('A', { exact: true }).fill('128');
  await page.getByLabel('A', { exact: true }).press('Enter');
  await setSetting(page, 'pen', { size: 40 });
  await stroke(page, [[300, 300], [900, 300]]);
  const [, , , a] = await pixel(page, 600, 300);
  expect(a).toBe(128);
});

test('プロジェクトの保存と読み込みで、レイヤーの画素と設定が元に戻る', async ({ page }) => {
  await stroke(page, [[300, 300], [900, 500]]);
  const result = await page.evaluate(async () => {
    const { store, commands, project } = (window as any).__app;
    const actions = await import('/src/state/actions.ts');
    // 実行済みの p5 レイヤーと、実行していないコードを持つ p5 レイヤーを作る
    const ran = actions.addP5Layer('function setup(){ background(10,20,30); }');
    const ctx = ran.canvas.getContext('2d');
    ctx.fillStyle = 'rgb(10,20,30)'; ctx.fillRect(0, 0, 50, 50);
    ran.p5.seed = 4242; ran.p5.randomizeSeed = true;
    ran.p5.renderedKey = `${ran.p5.version}
${ran.p5.seed}
${ran.p5.code}`;
    ran.opacity = 0.4; ran.blend = 'multiply'; ran.clip = true;
    const stale = actions.addP5Layer('function setup(){ circle(1,1,1); }');
    stale.name = '未実行';
    const sum = (d: any) => d.layers.map((l: any) => {
      const px = l.canvas.getContext('2d').getImageData(0, 0, l.canvas.width, l.canvas.height).data;
      let h = 0; for (let i = 0; i < px.length; i++) h = (h * 31 + px[i]) | 0;
      return [l.name, l.kind, l.opacity, l.blend, l.clip, l.p5?.seed ?? null, l.p5?.code ?? null, !!l.p5 && l.p5.renderedKey === null, h];
    });
    const before = sum(store.doc);
    const bytes = await project.serializeProject(store.doc);
    const doc = await project.parseProject(bytes);
    const after = sum(doc);
    // 残っている未実行の印は、ファイルを経由しても保たれる
    const stalePreserved = doc.layers[2].p5.renderedKey !== `${doc.layers[2].p5.version}
${doc.layers[2].p5.seed}
${doc.layers[2].p5.code}`;
    const ids = new Set(doc.layers.map((l: any) => l.id));
    return { before, after, stalePreserved, uniqueIds: ids.size === doc.layers.length, active: doc.layers.some((l: any) => l.id === doc.activeLayerId), size: bytes.length };
  });
  expect(result.after).toEqual(result.before);
  expect(result.stalePreserved).toBe(true);
  expect(result.uniqueIds && result.active).toBe(true);
});

test('壊れたプロジェクトファイルは理由つきで断る', async ({ page }) => {
  const messages = await page.evaluate(async () => {
    const { project } = (window as any).__app;
    const { zipSync, strToU8 } = await import('/node_modules/.vite/deps/fflate.js').catch(() => import('fflate' as string));
    const tries: Uint8Array[] = [
      new Uint8Array([1, 2, 3]),
      zipSync({ 'x.txt': strToU8('hi') }),
      zipSync({ 'manifest.json': strToU8('{"format":"other"}') }),
      zipSync({ 'manifest.json': strToU8(JSON.stringify({ format: 'p5paint', version: 99, width: 10, height: 10, layers: [{}] })) }),
      zipSync({ 'manifest.json': strToU8(JSON.stringify({ format: 'p5paint', version: 1, width: 99999, height: 10, layers: [{}] })) }),
      zipSync({ 'manifest.json': strToU8(JSON.stringify({ format: 'p5paint', version: 1, width: 10, height: 10, layers: [{ id: 'a', name: 'a', image: 'layers/a.png' }] })) }),
    ];
    const out: string[] = [];
    for (const t of tries) { try { await project.parseProject(t); out.push('OK'); } catch (e) { out.push((e as Error).message); } }
    return out;
  });
  expect(messages.every((m) => m.startsWith('プロジェクトファイルを読み込めません'))).toBe(true);
});

test('Ctrl+S で保存すると、未保存の印が消える', async ({ page }) => {
  // 保存先を選べない環境の動作(ダウンロード)を確かめる
  await page.evaluate(() => { (window as any).showSaveFilePicker = undefined; });
  await stroke(page, [[300, 300], [900, 500]]);
  expect(await page.evaluate(() => (window as any).__app.store.dirty)).toBe(true);
  const download = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  expect((await download).suggestedFilename()).toBe('untitled.p5paint');
  await page.waitForFunction(() => !(window as any).__app.store.dirty);
});

test('自動保存した内容が、再読み込みの後に復元される', async ({ page }) => {
  await stroke(page, [[300, 300], [900, 300]]);
  await page.evaluate(() => (window as any).__app.autosave.flush());
  await page.reload();
  await page.waitForFunction(() => '__app' in window);
  await page.evaluate(() => (window as any).__app.restored);
  await expect(page.getByText('前回の続きを復元しました')).toBeVisible();
  expect(await pixel(page, 600, 300)).toEqual([0, 0, 0, 255]);

  // 新規作成した直後の状態も保存され、古い絵が戻ってこない
  await page.evaluate(() => (window as any).__app.commands.newDocument(640, 480, '#ffffff'));
  await page.evaluate(() => (window as any).__app.autosave.flush());
  await page.reload();
  await page.waitForFunction(() => '__app' in window);
  await page.evaluate(() => (window as any).__app.restored);
  expect(await page.evaluate(() => { const d = (window as any).__app.store.doc; return [d.width, d.height]; })).toEqual([640, 480]);
});

test('消しゴム', async ({ page }) => {
  await setSetting(page, 'pen', { size: 60 });
  await stroke(page, [[300, 300], [900, 300]]);
  await page.keyboard.press('e');
  await stroke(page, [[600, 200], [600, 400]]);
  expect((await pixel(page, 600, 300))[3]).toBe(0);
  expect((await pixel(page, 400, 300))[3]).toBe(255);
});

test('回転・反転・拡大した表示でも、カーソルの位置に描ける', async ({ page }) => {
  await setSetting(page, 'pen', { size: 20 });
  await page.evaluate(() => {
    const { commands } = (window as any).__app;
    commands.view.rotateTo(0.6);
    commands.view.flip();
    commands.view.zoomBy(1.7);
  });
  await stroke(page, [[900, 500], [1000, 560]]);
  expect(await pixel(page, 950, 530)).toEqual([0, 0, 0, 255]);
});

test('Shift+クリックは直前の線の終点から直線を引く', async ({ page }) => {
  await setSetting(page, 'pen', { size: 20 });
  const a = await at(page, 400, 400);
  await page.mouse.click(a.x, a.y);
  await page.keyboard.down('Shift');
  const b = await at(page, 900, 600);
  await page.mouse.click(b.x, b.y);
  await page.keyboard.up('Shift');
  expect((await pixel(page, 650, 500))[3]).toBe(255);
});

test('ペンの筆圧で太さが変わる', async ({ page }) => {
  await setSetting(page, 'pen', { size: 100, pressureSize: true, minSize: 0 });
  const cdp = await page.context().newCDPSession(page);
  const draw = async (y: number, force: number) => {
    const send = async (type: string, x: number, buttons: number) => {
      const s = await at(page, x, y);
      await cdp.send('Input.dispatchMouseEvent', {
        type: type as 'mousePressed', x: s.x, y: s.y, button: 'left', buttons, force, pointerType: 'pen',
      });
    };
    await send('mousePressed', 400, 1);
    for (let x = 440; x <= 800; x += 40) await send('mouseMoved', x, 1);
    await send('mouseReleased', 800, 0);
  };
  await draw(300, 0.2);
  await draw(700, 1);
  const width = (y: number) => page.evaluate((cy) => {
    const c = (window as any).__app.store.activeLayer.canvas as HTMLCanvasElement;
    const d = c.getContext('2d')!.getImageData(600, cy - 80, 1, 160).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 127) n++;
    return n;
  }, y);
  expect(await width(300)).toBeGreaterThan(14);
  expect(await width(300)).toBeLessThan(26);
  expect(await width(700)).toBeGreaterThan(94);
});

test('テールスイッチは消しゴムになる', async ({ page }) => {
  await setSetting(page, 'pen', { size: 60 });
  await stroke(page, [[300, 300], [900, 300]]);
  const from = await at(page, 600, 200);
  const to = await at(page, 600, 400);
  await page.evaluate(([a, b]) => {
    const el = document.querySelector<HTMLCanvasElement>('.view-canvas')!;
    // 合成したイベントは捕捉できないので、この確認の間だけ捕捉を無効にする
    el.setPointerCapture = () => {};
    const fire = (type: string, p: { x: number; y: number }, buttons: number, button: number) =>
      el.dispatchEvent(new PointerEvent(type, {
        pointerId: 99, pointerType: 'pen', clientX: p.x, clientY: p.y, buttons, button, pressure: 1, bubbles: true, cancelable: true,
      }));
    fire('pointerdown', a, 32, 5);
    fire('pointermove', b, 32, -1);
    fire('pointerup', b, 0, 5);
  }, [from, to] as const);
  expect((await pixel(page, 600, 300))[3]).toBe(0);
  expect(await page.evaluate(() => (window as any).__app.store.tool)).toBe('pen');
});

test('p5 を実行するとレイヤーができ、取り消せる', async ({ page }) => {
  await setCode(page, 'function setup() { background(0, 128, 255); }');
  await runAndWait(page);
  expect(await layerCount(page)).toBe(2);
  expect(await pixel(page, 5, 5)).toEqual([0, 128, 255, 255]);

  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  expect((await pixel(page, 5, 5))[3]).toBe(0);
  await expect(page.locator('.layers li.active .layer-meta')).toContainText('未実行');
  await page.keyboard.press('Control+z');
  expect(await layerCount(page)).toBe(1);
  await page.keyboard.press('Control+y');
  await page.keyboard.press('Control+y');
  expect(await pixel(page, 5, 5)).toEqual([0, 128, 255, 255]);
  await expect(page.locator('.layers li.active .layer-meta')).not.toContainText('未実行');
});

test('p5 レイヤーのコードを変えると未実行の印が出て、再実行で消える', async ({ page }) => {
  await setCode(page, 'function setup() { background(255, 0, 0); }');
  await runAndWait(page);
  await setCode(page, 'function setup() { background(0, 255, 0); }');
  await expect(page.locator('.layers li.active .layer-meta')).toContainText('未実行');
  await runAndWait(page);
  await expect(page.locator('.layers li.active .layer-meta')).not.toContainText('未実行');
  expect(await layerCount(page)).toBe(2);
  expect(await pixel(page, 5, 5)).toEqual([0, 255, 0, 255]);
});

test('エディタはレイヤーごとのコードを表示する', async ({ page }) => {
  const editor = page.getByLabel('p5 のコード');
  const rasterRow = page.locator('.layers li').last();
  await setCode(page, 'function setup() { background(11); }');
  await runAndWait(page);
  await rasterRow.click();
  await setCode(page, 'function setup() { background(22); }');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.layers li')).toHaveCount(3);
  // 後から作ったレイヤーはラスターレイヤーの直上に入る
  await page.locator('.layers li', { hasText: 'p5 1' }).click();
  await expect(editor).toContainText('background(11)');
  await page.locator('.layers li', { hasText: 'p5 2' }).click();
  await expect(editor).toContainText('background(22)');
  await setCode(page, 'function setup() { background(33); }');
  await rasterRow.click();
  await expect(editor).toContainText('background(22)');
  await page.locator('.layers li', { hasText: 'p5 2' }).click();
  await expect(editor).toContainText('background(33)');
});

test('実行ごとにランダムでも、使ったシード値が残る', async ({ page }) => {
  await setCode(page, 'function setup() { noStroke(); fill(0); for (let i = 0; i < 50; i++) circle(random(width), random(height), 30); }');
  await runAndWait(page);
  const seedBox = page.getByRole('spinbutton', { name: 'シード値' });
  const firstSeed = await seedBox.inputValue();
  const check = page.getByLabel('実行ごとにランダム');
  await check.check();
  await page.getByRole('button', { name: '実行', exact: true }).click();
  await expect(page.getByRole('log')).toContainText('完了');
  const used = /seed ([0-9]+)/.exec(await page.getByRole('log').innerText())![1];
  await expect(seedBox).toHaveValue(used);
  await expect(page.locator('.layers li.active .layer-meta')).not.toContainText('未実行');
  const hash = await layerHash(page);

  await check.uncheck();
  await page.getByRole('button', { name: '実行', exact: true }).click();
  await expect(page.getByRole('log')).toContainText('完了');
  expect(await layerHash(page)).toBe(hash);

  // 取り消すと、画像と一緒にシード値も戻る
  await page.evaluate(() => { const { store } = (window as any).__app; store.history.undo(); store.history.undo(); store.emit('doc', 'pixels'); });
  await expect(seedBox).toHaveValue(firstSeed);
});

test('エラーは該当の行に印が付き、コンソールに出る', async ({ page }) => {
  await setCode(page, 'function setup() {\nbackground(0);\nnothingHere();\n}');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('log')).toContainText('nothingHere');
  await expect(page.getByRole('log')).toContainText('3 行目');
  await expect(page.locator('.cm-lintRange-error')).toContainText('nothingHere');
});

test('BELOW は下のレイヤーだけを渡し、用紙は含めない', async ({ page }) => {
  await setSetting(page, 'pen', { size: 100 });
  await page.evaluate(() => { const { store } = (window as any).__app; store.color = '#ff0000'; store.emit('tool'); });
  await stroke(page, [[400, 500], [900, 500]]);
  await setCode(page, 'function setup() { image(BELOW, 0, 0); filter(INVERT); }');
  await runAndWait(page);
  expect(await pixel(page, 600, 500)).toEqual([0, 255, 255, 255]);
  expect((await pixel(page, 600, 900))[3]).toBe(0);
});

test('p5 レイヤーには描けず、ラスタライズすると描ける', async ({ page }) => {
  await setCode(page, 'function setup() { createCanvas(100, 100); background(255, 0, 0); }');
  await runAndWait(page);
  await page.keyboard.press('Escape');
  await setSetting(page, 'pen', { size: 60 });
  await stroke(page, [[400, 500], [900, 500]]);
  await expect(page.locator('.toast')).toContainText('p5 レイヤーには描けません');
  expect((await pixel(page, 600, 500))[3]).toBe(0);
  await page.getByRole('button', { name: 'ラスタライズ', exact: true }).click();
  await stroke(page, [[400, 500], [900, 500]]);
  expect(await pixel(page, 600, 500)).toEqual([0, 0, 0, 255]);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  expect(await page.evaluate(() => (window as any).__app.store.activeLayer.kind)).toBe('p5');
});

test('実行中に削除したレイヤーの結果は捨てる', async ({ page }) => {
  await setCode(page, 'async function setup() { await new Promise(r => setTimeout(r, 800)); background(0); }');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.layers li.active .layer-meta')).toContainText('実行中');
  await page.getByRole('button', { name: '削除', exact: true }).click();
  await page.waitForTimeout(1500);
  expect(await layerCount(page)).toBe(1);
  expect((await pixel(page, 5, 5))[3]).toBe(0);
  await expect(page.locator('iframe')).toHaveCount(0);
});

test('レイヤーの表示、不透明度、並べ替え、結合、削除', async ({ page }) => {
  await setSetting(page, 'pen', { size: 100 });
  await stroke(page, [[400, 500], [900, 500]]);
  await page.getByRole('button', { name: '新規ラスターレイヤー (Ctrl+Shift+N)' }).click();
  await page.evaluate(() => { (window as any).__app.store.color = '#ff0000'; });
  await stroke(page, [[600, 300], [600, 700]]);
  expect(await composed(page, 600, 500)).toEqual([255, 0, 0, 255]);

  await page.getByRole('button', { name: '下へ' }).click();
  expect(await composed(page, 600, 500)).toEqual([0, 0, 0, 255]);
  await page.getByRole('button', { name: '上へ' }).click();

  await page.locator('.layers li.active').getByRole('button', { name: '表示切り替え' }).click();
  expect(await composed(page, 600, 500)).toEqual([0, 0, 0, 255]);
  await page.locator('.layers li.active').getByRole('button', { name: '表示切り替え' }).click();

  await page.getByTestId('layer-opacity').fill('50');
  expect((await composed(page, 600, 500))[0]).toBeGreaterThan(120);
  const before = await composed(page, 600, 500);

  await page.getByRole('button', { name: '下のレイヤーに結合' }).click();
  expect(await layerCount(page)).toBe(1);
  expect(await composed(page, 600, 500)).toEqual(before);
  await page.keyboard.press('Control+z');
  expect(await layerCount(page)).toBe(2);

  await page.getByRole('button', { name: '削除', exact: true }).click();
  expect(await layerCount(page)).toBe(1);
  await page.keyboard.press('Control+z');
  expect(await layerCount(page)).toBe(2);
});

test('名前の変更とドラッグでの並べ替え', async ({ page }) => {
  await page.keyboard.press('Control+Shift+N');
  await page.locator('.layers li.active .layer-name').dblclick();
  await page.locator('.rename').fill('線画');
  await page.keyboard.press('Enter');
  await expect(page.locator('.layers li').first()).toContainText('線画');
  await page.locator('.layers li').first().dragTo(page.locator('.layers li').last());
  await expect(page.locator('.layers li').last()).toContainText('線画');
});

test('Delete でレイヤーを消去して取り消せる', async ({ page }) => {
  await stroke(page, [[400, 500], [900, 500]]);
  const drawn = await layerHash(page);
  await page.keyboard.press('Delete');
  expect((await pixel(page, 600, 500))[3]).toBe(0);
  await page.keyboard.press('Control+z');
  expect(await layerHash(page)).toBe(drawn);
});

test('PNG 書き出し(用紙の有無)', async ({ page }) => {
  for (const [label, alpha] of [['PNG 書き出し(用紙を含める)', 255], ['PNG 書き出し(用紙を含めない)', 0]] as const) {
    await page.getByText('ファイル', { exact: true }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: label }).click()]);
    expect(download.suggestedFilename()).toBe('p5paint.png');
    const { readFileSync } = await import('node:fs');
    const url = `data:image/png;base64,${readFileSync(await download.path()).toString('base64')}`;
    const info = await page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      c.getContext('2d')!.drawImage(img, 0, 0);
      return [img.width, img.height, c.getContext('2d')!.getImageData(0, 0, 1, 1).data[3]];
    }, url);
    expect(info).toEqual([1920, 1080, alpha]);
  }
});

test('新規作成', async ({ page }) => {
  await page.getByText('ファイル', { exact: true }).click();
  await page.getByRole('button', { name: '新規作成…' }).click();
  await page.getByLabel('幅 (px)').fill('640');
  await page.getByLabel('高さ (px)').fill('480');
  await page.getByRole('button', { name: '作成', exact: true }).click();
  await expect(page.getByTestId('status')).toContainText('640 × 480');
});

test('画面全体の見た目を撮る', async ({ page }) => {
  await setSetting(page, 'pen', { size: 24 });
  await stroke(page, [[300, 800], [700, 300], [1100, 750], [1600, 280]]);
  await page.keyboard.press('Control+Shift+N');
  await page.getByLabel('サンプル').selectOption({ label: '集中線' });
  await page.getByRole('button', { name: '実行', exact: true }).click();
  await expect(page.getByRole('log')).toContainText('完了');
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'test-results/screen.png' });
});

test('シード値を入力した直後の Ctrl+Enter は、その値で実行する', async ({ page }) => {
  await setCode(page, 'function setup() { print(SEED); }');
  await runAndWait(page);
  await page.getByRole('spinbutton', { name: 'シード値' }).fill('777');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('log')).toContainText('seed 777');
  await expect(page.getByRole('log').locator('.line.log')).toHaveText('777');
});
