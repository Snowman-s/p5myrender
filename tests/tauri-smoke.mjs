// Tauri のウィンドウ内で主な操作が動くかを確かめる。手順は README を参照
import { chromium } from '@playwright/test';

const port = process.env.CDP_PORT ?? '9333';
let browser;
// アプリの起動直後は接続できないので、少し待ちながら試す
for (let i = 0; ; i++) {
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    break;
  } catch (e) {
    if (i >= 30) throw e;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
const page = browser.contexts()[0].pages()[0];
const problems = [];
const requests = [];
page.on('pageerror', (e) => problems.push(String(e)));
page.on('request', (r) => requests.push(r.url()));
await page.waitForSelector('.view-canvas');

const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'OK ' : 'NG '} ${name} ${detail}`);
  if (!ok) process.exitCode = 1;
};
console.log('url:', page.url(), 'dpr:', await page.evaluate(() => devicePixelRatio));

/** 表示中の描画領域の中央の色 */
const centerColor = () =>
  page.evaluate(() => {
    const c = document.querySelector('.view-canvas');
    return Array.from(c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data);
  });

const box = await page.locator('.view-canvas').boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
await page.mouse.move(cx - 100, cy);
await page.mouse.down();
await page.mouse.move(cx + 100, cy, { steps: 10 });
await page.mouse.up();
await page.mouse.move(0, 0);
await page.waitForTimeout(200);
check('ペンで描ける', (await centerColor())[0] === 0, String(await centerColor()));

await page.keyboard.press('Control+z');
await page.waitForTimeout(200);
check('取り消せる', (await centerColor())[0] === 255, String(await centerColor()));

await page.getByLabel('p5 のコード').click();
await page.keyboard.press('Control+a');
await page.keyboard.insertText('function setup() { background(0, 128, 255); print("from tauri"); }');
await page.keyboard.press('Control+Enter');
await page.getByRole('log').getByText(/完了|時間切れ|rror/).first().waitFor({ timeout: 20000 });
await page.waitForTimeout(200);
const log = await page.getByRole('log').innerText();
check('p5 を実行できる', (await centerColor()).join() === '0,128,255,255', String(await centerColor()));
check('print がコンソールに出る', log.includes('from tauri'), JSON.stringify(log));

await page.keyboard.press('Control+a');
await page.keyboard.insertText('function setup() {\n  nothingHere();\n}');
await page.keyboard.press('Control+Enter');
await page.getByRole('log').getByText(/行目/).waitFor({ timeout: 20000 });
check('エラーの行が取れる', (await page.getByRole('log').innerText()).includes('2 行目'));

// 止まらないコードでも本体が固まらず、時間切れの後に次を実行できるか(最大 15 秒かかる)
await page.keyboard.press('Control+a');
await page.keyboard.insertText('function setup() { while (true) {} }');
await page.keyboard.press('Control+Enter');
const alive = await Promise.race([
  page.getByRole('log').getByText(/時間切れ/).waitFor({ timeout: 25000 }).then(() => true, () => false),
  new Promise((r) => setTimeout(() => r(false), 30000)),
]);
check('while(true) でも固まらず時間切れになる', alive);
await page.getByLabel('p5 のコード').click();
await page.keyboard.press('Control+a');
await page.keyboard.insertText('function setup() { background(0, 200, 0); }');
await page.keyboard.press('Control+Enter');
await page.getByRole('log').getByText(/完了|時間切れ/).first().waitFor({ timeout: 25000 });
await page.waitForTimeout(200);
check('その後も p5 を実行できる', (await centerColor()).join() === '0,200,0,255', String(await centerColor()));

await page.getByText('ファイル', { exact: true }).click();
const download = page.waitForEvent('download', { timeout: 5000 }).then((d) => d.suggestedFilename(), (e) => `失敗: ${e.message.split('\n')[0]}`);
await page.getByRole('button', { name: 'PNG 書き出し(用紙を含める)' }).click();
const name = await download;
check('PNG 書き出しでダウンロードが始まる', name === 'p5paint.png', name);

const external = requests.filter((u) => !/^(about:|blob:|data:|https?:\/\/(tauri\.localhost|ipc\.localhost|localhost:5173))/.test(u));
check('外部への通信がない', external.length === 0, external.join(' '));
check('例外がない', problems.length === 0, problems.join(' / '));

await page.screenshot({ path: process.env.SHOT ?? 'test-results/tauri.png' });
await browser.close();
