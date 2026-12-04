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

// sandbox の iframe で動くユーザーのコードから、Tauri の呼び出し口が見えるかを記録する(見えても claude は会話しかできない)
await page.getByLabel('p5 のコード').click();
await page.keyboard.press('Control+a');
await page.keyboard.insertText('print("ipc:" + typeof window.__TAURI_INTERNALS__);');
await page.keyboard.press('Control+Enter');
await page.getByRole('log').getByText(/ipc:/).waitFor({ timeout: 20000 });
console.log('    iframe から', (await page.getByRole('log').getByText(/ipc:/).last().innerText()).trim());

// Claude チャット: 実際に claude -p を呼ぶ(SKIP_CLAUDE=1 で飛ばす)
if (!process.env.SKIP_CLAUDE) {
  await page.getByText('表示', { exact: true }).click();
  await page.getByRole('button', { name: /Claude チャットを開く/ }).click();
  const panel = page.getByRole('complementary', { name: 'Claude チャット' });
  const input = panel.getByLabel('Claude へのメッセージ');
  check('チャットを使える', await input.isEnabled());
  const ask = async (text) => {
    const count = await panel.locator('.msg.assistant, .msg.error').count();
    await input.fill(text);
    await input.press('Enter');
    await panel.locator('.msg.assistant, .msg.error').nth(count).waitFor({ timeout: 120000 });
    await panel.getByRole('button', { name: '送信' }).and(page.locator(':enabled')).waitFor({ timeout: 120000 });
    const errorsShown = await panel.locator('.msg.error').allInnerTexts();
    return { reply: (await panel.locator('.msg.assistant').last().innerText()).trim(), errorsShown };
  };
  await panel.getByText('コードを添える').click();
  const r1 = await ask('合言葉は「みかん42」です。「了解」とだけ返してください');
  check('claude から返答が来る', r1.reply.length > 0 && r1.errorsShown.length === 0, JSON.stringify(r1));
  const r2 = await ask('合言葉を、それだけ返してください');
  check('会話が続く(--resume)', r2.reply.includes('みかん42'), JSON.stringify(r2));
  await panel.getByText('コードを添える').click();
  // 操作を許可しているとツールで直接書き換えるので、コードブロックで返させるためにオフにする
  await panel.getByText('操作を許可').click();
  await ask('背景を (0, 0, 255) で塗るだけのコードにしてください');
  await panel.getByText('操作を許可').click();
  await panel.getByRole('button', { name: '入れて実行' }).last().click();
  await page.getByRole('log').getByText(/完了|時間切れ|rror/).first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(300);
  check('返答のコードを入れて実行できる', (await centerColor()).join() === '0,0,255,255', String(await centerColor()));
  // MCP: コードを添えずに聞き、Claude が自分でキャンバスを見て答えられるか
  await panel.getByRole('button', { name: '新しい会話' }).click();
  await panel.getByText('コードを添える').click();
  const r3 = await ask('今のキャンバスは何色で塗られていますか。ツールで実際に見て、色の名前を一言で答えてください');
  const notes = await panel.locator('.tool-note').allInnerTexts();
  check('MCP でキャンバスを見て答える', /青|blue/i.test(r3.reply) && notes.includes('キャンバスを見ています'), JSON.stringify({ ...r3, notes }));

  // MCP の操作: p5 レイヤーを作って実行させ、取り消し 1 回で戻るか
  await panel.getByRole('button', { name: '新しい会話' }).click();
  const r4 = await ask('一番上に新しい p5 レイヤーを作り、背景を (255, 128, 0) で塗るだけのコードで実行してください');
  await page.waitForTimeout(300);
  const notes4 = await panel.locator('.tool-note').allInnerTexts();
  check('Claude が p5 レイヤーを作って実行する', (await centerColor()).join() === '255,128,0,255' && notes4.some((n) => n.includes('実行: 完了')),
    JSON.stringify({ color: await centerColor(), notes4, reply: r4.reply }));
  await page.getByText('編集', { exact: true }).click();
  await page.getByRole('button', { name: /^取り消し/ }).click();
  await page.waitForTimeout(300);
  check('Claude の操作を取り消し 1 回で戻せる', (await centerColor()).join() === '0,0,255,255', String(await centerColor()));

  // MCP の操作: レイヤーの整理
  const r5 = await ask('「整理」という名前のフォルダーを作り、今あるレイヤーを全部その中に入れてください');
  const folders = await page.locator('.layers li.folder .layer-name').allInnerTexts();
  const rows = await page.locator('.layers li').count();
  const notes5 = await panel.locator('.tool-note').allInnerTexts();
  check('Claude がレイヤーを整理する', folders.includes('整理') && notes5.some((n) => n.includes('移動')),
    JSON.stringify({ folders, rows, notes5: notes5.slice(-6), reply: r5.reply }));
  await panel.getByText('コードを添える').click();
}

const external = requests.filter((u) => !/^(about:|blob:|data:|https?:\/\/(tauri\.localhost|ipc\.localhost|localhost:5173))/.test(u));
check('外部への通信がない', external.length === 0, external.join(' '));
check('例外がない', problems.length === 0, problems.join(' / '));

await page.screenshot({ path: process.env.SHOT ?? 'test-results/tauri.png' });
await browser.close();
