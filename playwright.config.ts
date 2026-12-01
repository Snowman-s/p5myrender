import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60000,
  fullyParallel: true,
  workers: 3,
  reporter: [['list']],
  // WebView2 と同じ Chromium 系なので、手元の Edge で確認する
  use: { baseURL: 'http://localhost:5173', channel: 'msedge', viewport: { width: 1440, height: 900 } },
  webServer: { command: 'npm run dev', url: 'http://localhost:5173/tests/e2e/harness.html', reuseExistingServer: true },
});
