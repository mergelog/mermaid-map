/** フォルダに置くショートカット（HTML リダイレクタ）と、リンクからの復元の検証。 */
import { expect, openApp, test, waitForDiagram } from './fixtures.js';

test('ショートカットを作るとフォルダに HTML が置かれる', async ({ page, app }) => {
  await openApp(page, app);

  await page.locator('#makeShortcut').click();
  await expect(page.locator('#banner')).toContainText('diagram.mmd.open.html を作成しました');

  // フォルダに実ファイルができている（図とピン JSON の隣）
  await expect.poll(() => app.listFiles()).toContain('diagram.mmd.open.html');

  const html = await app.readFile('diagram.mmd.open.html');
  const workspaceId = await page.evaluate(() => window.__mmdView.getWorkspaceId());
  expect(workspaceId).not.toBe('');
  expect(html).toContain('<meta http-equiv="refresh"');
  expect(html).toContain(`#ws=${workspaceId}&amp;file=diagram.mmd`);
  // 転送先はこのアプリ自身
  expect(html).toContain(new URL(page.url()).origin);
});

test('ショートカットのリンクを開くと、そのフォルダとファイルが復元される', async ({
  page,
  startApp,
}) => {
  const app = await startApp({
    extraFiles: { 'other.mmd': 'sequenceDiagram\n    x->>y: OTHER_FILE_MARKER\n' },
  });
  await openApp(page, app);

  // 2 つ目のファイルを開いた状態でショートカットを作る
  await page.locator('.file-item', { hasText: 'other.mmd' }).click();
  await expect(page.locator('#svgHost svg.diagram-svg')).toContainText('OTHER_FILE_MARKER');
  const workspaceId = await page.evaluate(() => window.__mmdView.getWorkspaceId());

  // 別のファイルに切り替えてから、ショートカットの URL で開き直す
  await page.locator('.file-item', { hasText: 'diagram.mmd' }).click();
  await expect(page.locator('#svgHost svg.diagram-svg')).toContainText('Database');

  await page.goto(`/#ws=${workspaceId}&file=other.mmd`);
  await waitForDiagram(page);

  // 起動画面を出さずに、ショートカットが指すファイルが開く
  await expect(page.locator('#startScreen')).toBeHidden();
  expect(await page.evaluate(() => window.__mmdView.getFileName())).toBe('other.mmd');
  await expect(page.locator('#svgHost svg.diagram-svg')).toContainText('OTHER_FILE_MARKER');
});

test('開いているファイルが URL のハッシュに反映される', async ({ page, app }) => {
  await openApp(page, app);

  const workspaceId = await page.evaluate(() => window.__mmdView.getWorkspaceId());
  expect(page.url()).toContain(`#ws=${workspaceId}&file=diagram.mmd`);
  // クエリには出さない（ハッシュはサーバーに送られない）
  expect(new URL(page.url()).search).toBe('');
});

test('未知のフォルダを指すショートカットは起動画面に案内を出す', async ({ page, startApp }) => {
  await startApp({ open: false });

  await page.goto('/#ws=unknown-id-9999&file=diagram.mmd');
  await page.waitForFunction(() => Boolean(window.__mmdView));

  await expect(page.locator('#startScreen')).toBeVisible();
  await expect(page.locator('#startError')).toContainText('まだ登録されていません');
  // フォルダを選べば通常どおり使える
  await page.locator('#openFolder').click();
  await waitForDiagram(page);
  expect(await page.evaluate(() => window.__mmdView.getFileName())).toBe('diagram.mmd');
});
