import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Tauri の devUrl と一致させるためにポートを固定する
  server: { port: 5173, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  clearScreen: false,
  test: { include: ['tests/unit/**/*.test.ts'] },
});
