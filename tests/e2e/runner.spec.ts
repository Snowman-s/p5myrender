import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

async function run(page: Page, code: string, opts: Record<string, unknown> = {}) {
  await page.goto('/tests/e2e/harness.html');
  await page.waitForFunction(() => 'run' in window);
  return page.evaluate(([c, o]) => (window as any).run(c, o), [code, opts] as const);
}
const sample = (name: string) => readFileSync(`src/p5runner/samples/${name}.js`, 'utf8');

test('T-P5-1 createCanvas の範囲だけが描かれる', async ({ page }) => {
  const r = await run(page, 'function setup() {\n createCanvas(400,400); background(255,0,0);\n}', {
    w: 1920, h: 1080, probes: [[0, 0], [399, 399], [400, 399], [399, 400], [1919, 1079]],
  });
  expect(r.error).toBeNull();
  expect(r.probes).toEqual([[255, 0, 0, 255], [255, 0, 0, 255], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  expect(r.opaque).toBe(400 * 400);
});

test('T-P5-2 createCanvas なしはドキュメント全体', async ({ page }) => {
  const r = await run(page, 'function setup() { background(0,0,255); }', { probes: [[0, 0], [799, 599]] });
  expect(r.probes).toEqual([[0, 0, 255, 255], [0, 0, 255, 255]]);
});

test('T-P5-3 構文エラーの行', async ({ page }) => {
  const r = await run(page, 'function setup() {\n  background(0);\n  let = ;\n}');
  expect(r.status).toBe('error');
  expect(r.error.line).toBe(3);
});

test('T-P5-4 実行時エラーの行', async ({ page }) => {
  const r = await run(page, 'function setup() {\n  background(0);\n\n\n  nothingHere();\n}');
  expect(r.status).toBe('error');
  expect(r.error.message).toContain('nothingHere');
  expect(r.error.line).toBe(5);
});

test('トップレベルの実行時エラーの行', async ({ page }) => {
  const r = await run(page, 'const a = 1;\nboom();\nfunction setup() {}');
  expect(r.status).toBe('error');
  expect(r.error.line).toBe(2);
});

test('T-P5-5 noLoop していても draw が取り込まれる', async ({ page }) => {
  const r = await run(page, 'function setup() { noLoop(); }\nfunction draw() { background(0,255,0); }', { probes: [[10, 10]] });
  expect(r.probes).toEqual([[0, 255, 0, 255]]);
});

test('draw だけのスケッチ', async ({ page }) => {
  const r = await run(page, 'function draw() { background(0,255,0); }', { probes: [[10, 10]] });
  expect(r.probes).toEqual([[0, 255, 0, 255]]);
});

test('T-P5-6 async setup の await', async ({ page }) => {
  const r = await run(page, 'async function setup() {\n await new Promise(r => setTimeout(r, 100));\n background(255,0,0);\n}', { probes: [[10, 10]] });
  expect(r.probes).toEqual([[255, 0, 0, 255]]);
});

test('T-P5-7 WEBGL', async ({ page }) => {
  const r = await run(page, 'function setup() { createCanvas(300,300,WEBGL); noStroke(); fill(255,0,0); box(150); }', { probes: [[150, 150]] });
  expect(r.error).toBeNull();
  expect(r.opaque).toBeGreaterThan(1000);
  expect(r.probes[0][3]).toBe(255);
});

test('WEBGL で描いた後に await しても取り込める', async ({ page }) => {
  const r = await run(page, 'async function setup() { createCanvas(300,300,WEBGL); background(255,0,0); await new Promise(r => setTimeout(r, 200)); }', { probes: [[150, 150]] });
  expect(r.probes).toEqual([[255, 0, 0, 255]]);
});

test('T-P5-8 setup を書かない形式', async ({ page }) => {
  const ok = await run(page, sample('dots-bare'));
  expect(ok.error).toBeNull();
  expect(ok.opaque).toBeGreaterThan(1000);
  const runtime = await run(page, 'noStroke();\nfill(0);\nmissingFn();');
  expect(runtime.error.line).toBe(3);
  const syntax = await run(page, 'noStroke();\nlet = ;\nfill(0);');
  expect(syntax.error.line).toBe(2);
});

test('T-P5-9 同じシードは画素が一致する', async ({ page }) => {
  const code = 'function setup() { for (let i=0;i<300;i++) { fill(random(255), noise(i*0.1)*255, 0); circle(random(width), random(height), 20); } }';
  const a = await run(page, code, { seed: 42 });
  const b = await run(page, code, { seed: 42 });
  const c = await run(page, code, { seed: 43 });
  expect(a.hash).toBe(b.hash);
  expect(a.hash).not.toBe(c.hash);
});

test('T-P5-10 BELOW を反転する', async ({ page }) => {
  const r = await run(page, 'function setup() { image(BELOW, 0, 0); filter(INVERT); }', { belowColor: [255, 0, 0, 255], probes: [[10, 10], [700, 500]] });
  expect(r.error).toBeNull();
  expect(r.probes).toEqual([[0, 255, 255, 255], [0, 255, 255, 255]]);
});

test('BELOW を使わないコードでは作らない', async ({ page }) => {
  const r = await run(page, 'function setup() {}');
  expect(r.belowRequested).toBe(false);
});

test('T-P5-11 終わらないコードは時間切れになる', async ({ page }) => {
  const r = await run(page, 'async function setup() { await new Promise(()=>{}); }', { doneTimeoutMs: 1500 });
  expect(r.status).toBe('error');
  expect(r.error.message).toContain('時間切れ');
  expect(r.leftover).toBe(0);
});

test('T-P5-12 print と console.warn', async ({ page }) => {
  const r = await run(page, "function setup() { print('hello'); console.warn('x'); }");
  expect(r.logs).toContainEqual({ level: 'log', text: 'hello' });
  expect(r.logs).toContainEqual({ level: 'warn', text: 'x' });
});

test('let setup は案内を出す', async ({ page }) => {
  const r = await run(page, 'const setup = () => {};');
  expect(r.error.message).toContain('function setup');
});

for (const name of ['focus-lines', 'screen-tone', 'halftone', 'polka-dots', 'flow-field']) {
  test(`サンプル ${name} が空でない画像になる`, async ({ page }) => {
    const r = await run(page, sample(name), { belowColor: [100, 100, 100, 255] });
    expect(r.error).toBeNull();
    expect(r.opaque).toBeGreaterThan(500);
  });
}

test.describe('画面の拡大率 150%', () => {
  test.use({ deviceScaleFactor: 1.5 });
  test('createCanvas し直しても等倍で取り込む', async ({ page }) => {
    const r = await run(page, 'function setup() { createCanvas(400,400); noStroke(); background(255); fill(0); rect(10,10,1,1); }', { probes: [[10, 10], [9, 10], [11, 10]] });
    expect(r.probes.map((p: number[]) => p[0])).toEqual([0, 255, 255]);
  });
});

for (const locale of ['ja-JP', 'en-US']) {
  test.describe(`通信先の確認 ${locale}`, () => {
    test.use({ locale });
    test('ランナーは p5 本体の他に何も取りに行かない', async ({ page }) => {
      await page.goto('/tests/e2e/harness.html');
      await page.waitForFunction(() => 'run' in window);
      const urls: string[] = [];
      page.on('request', (r) => urls.push(r.url()));
      await page.evaluate(() => (window as any).run('function setup() { circle(10, 10, 5); }'));
      await page.waitForTimeout(500);
      expect(urls.filter((u) => !u.startsWith('about:'))).toEqual(['http://localhost:5173/vendor/p5/2.4.0/p5.min.js']);
    });
  });
}
