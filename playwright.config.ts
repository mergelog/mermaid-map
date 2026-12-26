import { defineConfig, devices } from '@playwright/test';

/**
 * E2E テスト設定。
 * 各テストが自前で CLI サーバーを起動する（fixtures/server.ts）ため、
 * ここでは webServer を定義しない。
 */
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 800 },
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
