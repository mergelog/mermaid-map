import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

/**
 * ローカル版（`file://`）の E2E 設定。
 *
 * `playwright.config.ts` が「配信された dist/」を検証するのに対し、
 * こちらは **ビルドした 1 枚の HTML を `file://` で直接開いて** 同じ検証を行う。
 * アプリのコードは共通なので、スペックもそのまま使い回す（tests/e2e/）。
 *
 * `--allow-file-access-from-files` について
 * - `file://` のページでは OPFS が SecurityError になるため、このフラグを付けて
 *   テスト用スタブ（showDirectoryPicker → OPFS のフォルダ）を成立させている。
 * - アプリ自身は OPFS を使わないので、このフラグが実装の不備を隠すことはない。
 *   `file://` で本当に効いてくる「サブリソースを読めない」制約は、
 *   成果物を直接検査する tests/e2e/local-file.spec.ts 側で押さえる。
 */
const APP_FILE = fileURLToPath(new URL('./dist-local/mmd-view.html', import.meta.url));

export default defineConfig({
  testDir: './tests/e2e',
  // build-output: dist/（GitHub Pages 版）の検査なのでここでは見ない
  // performance: 計測は配信版で行う（アプリのコードは共通のため）
  testIgnore: ['**/build-output.spec.ts', '**/performance.spec.ts'],
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],
  use: {
    // 配信サーバーは使わない。ビルドした 1 ファイルをそのまま開く
    baseURL: `file://${APP_FILE}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 800 },
  },
  projects: [
    {
      name: 'file-url',
      use: {
        ...devices['Desktop Chrome'],
        // Playwright 同梱の chromium は macOS 12 向けビルドが提供されないため、
        // インストール済みの Google Chrome を使う。
        channel: 'chrome',
        launchOptions: {
          // テスト用スタブが使う OPFS を file:// でも有効にする（上のコメント参照）
          args: ['--allow-file-access-from-files'],
        },
      },
    },
  ],
});
