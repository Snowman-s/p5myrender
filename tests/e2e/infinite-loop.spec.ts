// T-P5-11 の前半: 止まらないコードで本体が固まるかを記録する
import { expect, test } from '@playwright/test';

test('T-P5-11 while(true) の実行中の本体の状態を記録する', async ({ page }) => {
  await page.goto('/tests/e2e/harness.html');
  await page.waitForFunction(() => 'run' in window);
  await page.evaluate(() => {
    const w = window as any;
    w.ticks = 0;
    setInterval(() => w.ticks++, 100);
    w.run('function setup() { while (true) {} }', { doneTimeoutMs: 2000 }).then((r: unknown) => { w.result = r; });
  });
  await new Promise((r) => setTimeout(r, 4000));
  const state = await Promise.race([
    page.evaluate(() => ({ ticks: (window as any).ticks as number, result: (window as any).result })),
    new Promise<null>((r) => setTimeout(() => r(null), 3000)),
  ]);
  console.log('while(true):', state ? `本体は応答する ticks=${state.ticks} ${state.result?.error?.message}` : '本体が固まる');
  // どちらになるかはブラウザのプロセス分離に左右されるので、固まらない場合の後始末だけを確かめる
  if (state) {
    expect(state.result?.status).toBe('error');
    const next = await page.evaluate(() => (window as any).run('function setup() { background(0); }'));
    console.log('続けて実行:', next.status);
  }
});
