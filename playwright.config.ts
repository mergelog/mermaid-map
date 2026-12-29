import { defineConfig, devices } from '@playwright/test';

/**
 * E2E テスト設定。
 *
 * アプリはサーバーを持たない静的サイトなので、ビルド結果を
 * `vite preview` で配信し、そこへアクセスする（本番と同じ配信形態）。
 * ローカル版（1 枚の HTML を file:// で開く形態）は playwright.local.config.ts で、
 * ここと同じスペックを使って検証する。
 * ファイル操作は File System Access API 経由で、
 * テストでは OPFS のフォルダに差し替える（tests/e2e/fixtures.ts 参照）。
 */
const PORT = 4173;
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  // ローカル版（file://）だけの検証は playwright.local.config.ts で実行する
  testIgnore: ['**/local-file.spec.ts'],
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 800 },
  },
  webServer: {
    // --bypass-lock: 開発中の `npm run preview` が動いていても起動できるようにする
    command: `npx vite preview --port ${PORT} --strictPort --bypass-lock`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Playwright 同梱の chromium は macOS 12 向けビルドが提供されないため、
        // インストール済みの Google Chrome を使う。
        channel: 'chrome',
      },
    },
  ],
});
