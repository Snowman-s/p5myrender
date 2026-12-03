import { expect, test, type Page } from '@playwright/test';

/** claude -p の代わりに、テストから出力の行と終わりを送る */
async function installFake(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    w.__chat = { calls: [], pending: null, aborted: [] };
    w.__app.chatTransport.setTransport({
      send(req: any, onLine: (l: string) => void) {
        w.__chat.calls.push(req);
        if (w.__chat.failNext) {
          w.__chat.failNext = false;
          return Promise.reject(new Error('claude コマンドが見つかりません'));
        }
        return new Promise((resolve) => (w.__chat.pending = { onLine, resolve }));
      },
      abort(id: number) {
        w.__chat.aborted.push(id);
        w.__chat.pending?.resolve({ code: null, stderr: '', aborted: true });
        return Promise.resolve();
      },
    });
  });
}

const lines = (page: Page, ls: object[]) =>
  page.evaluate((ls) => ls.forEach((l) => (window as any).__chat.pending.onLine(JSON.stringify(l))), ls);
const finish = (page: Page, exit = { code: 0, stderr: '', aborted: false }) =>
  page.evaluate((exit) => (window as any).__chat.pending.resolve(exit), exit);
const calls = (page: Page) => page.evaluate(() => (window as any).__chat.calls);

const SESSION = '11111111-2222-3333-4444-555555555555';
const init = { type: 'system', subtype: 'init', session_id: SESSION };
const delta = (text: string) => ({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
const result = (text: string) => ({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: SESSION });

async function open(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => '__app' in window);
  await page.evaluate(() => (window as any).__app.restored);
}

async function openChat(page: Page) {
  await page.getByText('表示', { exact: true }).click();
  await page.getByRole('button', { name: /Claude チャットを開く/ }).click();
}

test('ブラウザではデスクトップ版のみと案内し、開閉は再読み込みしても覚えている', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await open(page);
  const panel = page.getByRole('complementary', { name: 'Claude チャット' });
  await expect(panel).toBeHidden();
  await openChat(page);
  await expect(panel).toBeVisible();
  await expect(panel.getByText('デスクトップ版でのみ使えます')).toBeVisible();
  await expect(page.getByLabel('Claude へのメッセージ')).toBeDisabled();
  await expect(panel.getByRole('button', { name: '送信' })).toBeDisabled();

  await page.reload();
  await page.waitForFunction(() => '__app' in window);
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'チャットを閉じる' }).click();
  await expect(panel).toBeHidden();
  // p5 パネルのボタンからも開ける
  await page.locator('.p5-bar').getByRole('button', { name: 'Claude' }).click();
  await expect(panel).toBeVisible();
  expect(errors).toEqual([]);
});

test('送ると状態を添えて呼び、流れてくる返答のコードをエディタに入れて実行できる', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await open(page);
  await installFake(page);
  await openChat(page);
  const panel = page.getByRole('complementary', { name: 'Claude チャット' });
  const input = page.getByLabel('Claude へのメッセージ');
  await input.fill('赤い丸を描いて');
  await input.press('Enter');

  const [first] = await calls(page);
  expect(first.sessionId).toBeNull();
  expect(first.systemPrompt).toContain('p5.js 2.4.0');
  expect(first.prompt).toContain('<app-context>');
  expect(first.prompt).toContain(await page.evaluate(() => (window as any).__app.store.draftCode));
  expect(first.prompt.endsWith('赤い丸を描いて')).toBe(true);
  await expect(input).toHaveValue('');
  await expect(panel.locator('.msg.user')).toHaveText('赤い丸を描いて');
  await expect(panel.getByRole('button', { name: '送信' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: '中止' })).toBeVisible();

  const code = 'function setup() {\n  background(255, 0, 0);\n}';
  await lines(page, [init, delta('こうします。\n```js\n'), delta('function setup() {\n  background(255, 0, 0);\n')]);
  // 書きかけのコードは、まだエディタに入れられない
  await expect(panel.locator('.code-block pre')).toContainText('background(255, 0, 0);');
  await expect(panel.getByRole('button', { name: 'エディタに入れる' })).toBeDisabled();
  await lines(page, [delta('}\n```\n'), result(`こうします。\n\`\`\`js\n${code}\n\`\`\``)]);
  await finish(page);
  await expect(panel.getByRole('button', { name: '送信' })).toBeEnabled();
  await expect(panel.getByRole('button', { name: '中止' })).toBeHidden();
  await expect(panel.locator('.msg.assistant .text')).toHaveText('こうします。');

  await panel.getByRole('button', { name: 'エディタに入れる' }).click();
  expect(await page.evaluate(() => (window as any).__app.store.draftCode)).toBe(code);
  await panel.getByRole('button', { name: '入れて実行' }).click();
  await page.waitForFunction(() => {
    const l = (window as any).__app.store.activeLayer;
    return l?.kind === 'p5' && l.p5.code.includes('background(255, 0, 0)') && !(window as any).__app.commands.p5.isRunning(l.id);
  });
  const px = await page.evaluate(() => Array.from((window as any).__app.store.activeLayer.canvas.getContext('2d').getImageData(5, 5, 1, 1).data));
  expect(px).toEqual([255, 0, 0, 255]);

  // 2 回目は会話を続ける。p5 レイヤーを選んでいるので、そのレイヤーの名前を添える
  await input.fill('青にして');
  await input.press('Enter');
  const second = (await calls(page))[1];
  expect(second.sessionId).toBe(SESSION);
  expect(second.prompt).toContain('選択中の p5 レイヤー');
  await lines(page, [init, result('はい')]);
  await finish(page);
  await expect(panel.locator('.msg.assistant').nth(1)).toHaveText('はい');

  // 新しい会話では、続きにしない
  await panel.getByRole('button', { name: '新しい会話' }).click();
  await expect(panel.locator('.msg')).toHaveCount(0);
  await panel.getByText('コードを添える').click();
  await input.fill('こんにちは');
  await input.press('Enter');
  const third = (await calls(page))[2];
  expect(third.sessionId).toBeNull();
  expect(third.prompt).toBe('こんにちは');
  await finish(page);
  expect(errors).toEqual([]);
});

test('中止・失敗・起動できないときに知らせる', async ({ page }) => {
  await open(page);
  await installFake(page);
  await openChat(page);
  const panel = page.getByRole('complementary', { name: 'Claude チャット' });
  const input = page.getByLabel('Claude へのメッセージ');

  await input.fill('a');
  await input.press('Enter');
  await lines(page, [init, delta('途中まで')]);
  await panel.getByRole('button', { name: '中止' }).click();
  await expect(panel.locator('.msg.note')).toHaveText('中止しました');
  await expect(panel.locator('.msg.assistant')).toHaveText('途中まで');
  expect(await page.evaluate(() => (window as any).__chat.aborted)).toEqual([1]);
  await expect(panel.getByRole('button', { name: '送信' })).toBeEnabled();

  await input.fill('b');
  await input.press('Enter');
  await finish(page, { code: 1, stderr: 'Invalid API key\n', aborted: false });
  await expect(panel.locator('.msg.error').last()).toHaveText('Invalid API key');
  // 返答が無ければ、空の返答の欄は残さない
  await expect(panel.locator('.msg.assistant')).toHaveCount(1);

  await input.fill('c');
  await input.press('Enter');
  await lines(page, [{ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in' }]);
  await finish(page, { code: 1, stderr: '', aborted: false });
  await expect(panel.locator('.msg.error').last()).toHaveText('Not logged in');

  await page.evaluate(() => ((window as any).__chat.failNext = true));
  await input.fill('d');
  await input.press('Enter');
  await expect(panel.locator('.msg.error').last()).toHaveText('claude コマンドが見つかりません');
  await expect(panel.getByRole('button', { name: '送信' })).toBeEnabled();
});

test('入力中はショートカットが効かず、変換中の Enter では送らない', async ({ page }) => {
  await open(page);
  await installFake(page);
  await openChat(page);
  const input = page.getByLabel('Claude へのメッセージ');
  const state = () => page.evaluate(() => {
    const s = (window as any).__app.store;
    return { tool: s.tool, main: JSON.stringify(s.mainColor ?? s.color), layers: s.doc.layers.length };
  });
  const before = await state();
  await input.click();
  await page.keyboard.type('bexgi[]');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+Shift+N');
  expect(await state()).toEqual(before);

  await input.fill('へんかん');
  await input.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })));
  expect(await calls(page)).toEqual([]);
  await input.press('Shift+Enter');
  expect(await calls(page)).toEqual([]);
  await expect(input).toHaveValue('へんかん\n');
});

test('狭い画面では、右から重ねて出す', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await open(page);
  await openChat(page);
  const panel = page.getByRole('complementary', { name: 'Claude チャット' });
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.x + box.width).toBeCloseTo(900, 0);
  expect(box.width).toBeLessThanOrEqual(360);
  // 描画領域は狭くならない
  const canvas = (await page.locator('.canvas-area').boundingBox())!;
  expect(canvas.x + canvas.width).toBeCloseTo(900, 0);
});
