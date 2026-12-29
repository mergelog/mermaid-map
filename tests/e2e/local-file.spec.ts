/**
 * ローカル版（`file://`）だけの検証。
 *
 * `file://` で動かない原因は、ほぼ 1 つに集約される
 * ——**サブリソースを読み込めない**（不透明なオリジンのため CORS で拒否される）。
 * そこで「成果物が 1 ファイルで完結していること」をビルド成果物そのもので押さえ、
 * 実際に `file://` で開いて動くことをブラウザ側で確かめる。
 *
 * このスペックは playwright.local.config.ts でのみ実行する
 * （配信版の設定では testIgnore している）。
 */
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { appUrl, expect, openApp, test } from './fixtures.js';

const OUT_DIR = fileURLToPath(new URL('../../dist-local/', import.meta.url));

test('出力は HTML 1 ファイルだけ', async () => {
  // Finder で開くと .DS_Store が増えるので、ドットファイルは数えない
  const files = (await readdir(OUT_DIR)).filter((name) => !name.startsWith('.'));
  expect(files).toEqual(['mmd-view.html']);
});

test('外部ファイルを一切参照しない（file:// で読み込めるのはインラインだけ）', async () => {
  const html = await readFile(`${OUT_DIR}mmd-view.html`, 'utf8');

  // <script src> / <link href> が残っていると file:// では CORS で拒否される。
  // インラインスクリプトの中身（Mermaid のコード）に現れる href="..." のような
  // 文字列を拾わないよう、スクリプトとスタイルを除いた外枠だけを見る。
  const shell = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '<script></script>')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '<style></style>');

  expect(shell).not.toMatch(/<script[^>]+src=/);
  expect(shell).not.toMatch(/<link[^>]+rel="stylesheet"/);
  // favicon の data: URL 以外に src / href は無い
  expect(shell.match(/(?:src|href)="[^"]*"/g)).toEqual(['href="data:,"']);

  // 本体がインラインで入っている（空の殻ではない）
  expect(html).toContain('<script type="module">');
  expect(html.length).toBeGreaterThan(1_000_000);
});

test('CSP はインラインスクリプトをハッシュで許可する', async () => {
  const html = await readFile(`${OUT_DIR}mmd-view.html`, 'utf8');

  const csp = html.match(/content="(default-src 'none'[^"]*)"/)?.[1];
  expect(csp).toBeTruthy();
  expect(csp).toContain("connect-src 'none'");
  expect(csp).toContain("object-src 'none'");
  // 不透明なオリジンでは 'self' が機能しないので使わない
  expect(csp).not.toContain("'self'");
  // インラインを丸ごと許可する 'unsafe-inline' ではなく、中身のハッシュを許可する
  expect(csp).not.toContain("script-src 'unsafe-inline'");

  const code = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1] ?? '';
  const hash = `sha256-${createHash('sha256').update(code, 'utf8').digest('base64')}`;
  expect(csp).toContain(`script-src '${hash}'`);
});

test('file:// で開いて図が描画され、CSP 違反もエラーも出ない', async ({ page, startApp }) => {
  // CSP 違反は console にだけ出る（例外にはならない）ので両方を拾う
  const consoleErrors: string[] = [];
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const app = await startApp();
  await openApp(page, app);

  // 本当に file:// で動いている
  expect(appUrl()).toMatch(/^file:\/\/.*mmd-view\.html$/);
  expect(page.url()).toContain('file://');

  await expect(page.locator('#svgHost svg.diagram-svg')).toBeAttached();
  await expect(page.locator('#unsupported')).toBeHidden();

  expect(consoleErrors).toEqual([]);
  expect(errors).toEqual([]);
});

test('ショートカットの転送先がこの HTML の file:// パスになる', async ({ page, app }) => {
  await openApp(page, app);

  await page.locator('#makeShortcut').click();
  await expect(page.locator('#banner')).toContainText('diagram.mmd.open.html を作成しました');

  const html = (await app.readFile('diagram.mmd.open.html')) ?? '';
  // ダブルクリックでこの HTML（ローカル版）に転送される
  expect(html).toContain('<meta http-equiv="refresh"');
  expect(html).toMatch(/url=file:\/\/[^"]*mmd-view\.html#ws=/);
});
