/** フォルダに置くショートカット（HTML リダイレクタ）と、リンクからの復元の検証。 */
import { appUrl, expect, openApp, test, waitForDiagram } from './fixtures.js';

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
  // 転送先はこのアプリ自身（file:// ではオリジンが null になるため、URL そのもので見る）
  const appLocation = await page.evaluate(() => location.origin + location.pathname);
  expect(html).toContain(appLocation);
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

  await page.goto(appUrl(`#ws=${workspaceId}&file=other.mmd`));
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

  await page.goto(appUrl('#ws=unknown-id-9999&file=diagram.mmd'));
  await page.waitForFunction(() => Boolean(window.__mmdView));

  await expect(page.locator('#startScreen')).toBeVisible();
  await expect(page.locator('#startError')).toContainText('まだ登録されていません');
  // フォルダを選べば通常どおり使える
  await page.locator('#openFolder').click();
  await waitForDiagram(page);
  expect(await page.evaluate(() => window.__mmdView.getFileName())).toBe('diagram.mmd');
});

test('同じフォルダを開き直しても ID は変わらない（作ったショートカットが無効にならない）', async ({
  page,
  app,
}) => {
  await openApp(page, app);
  const first = await page.evaluate(() => window.__mmdView.getWorkspaceId());
  expect(first).not.toBe('');

  // 再読み込みで自動復元したとき
  await page.reload();
  await waitForDiagram(page);
  expect(await page.evaluate(() => window.__mmdView.getWorkspaceId())).toBe(first);

  // 明示的に開き直したとき
  await page.locator('#changeFolder').click();
  await waitForDiagram(page);
  expect(await page.evaluate(() => window.__mmdView.getWorkspaceId())).toBe(first);

  // 記憶しているフォルダが重複して増えていない
  const stored = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('mmd-view', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const tx = db.transaction('handles', 'readonly').objectStore('handles').getAllKeys();
      tx.onsuccess = () => resolve(tx.result);
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return keys.filter((key) => String(key).startsWith('ws:')).length;
  });
  expect(stored).toBe(1);
});

test('旧形式（ID 無し）で記憶されていたフォルダも開ける', async ({ page, startApp }) => {
  // ブラウザオンリー化の初期版は { dir, fileName } をそのまま保存していた。
  // 更新したユーザーがフォルダを選び直さずに済むよう、読み込み時に移行する。
  const app = await startApp({ open: false });

  await page.evaluate(async (dirName) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(dirName, { create: true });
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('mmd-view', 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('handles')) {
          request.result.createObjectStore('handles');
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db
        .transaction('handles', 'readwrite')
        .objectStore('handles')
        .put({ dir, fileName: 'diagram.mmd' }, 'last-workspace');
      tx.onsuccess = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, app.dirName);

  await page.reload();
  await waitForDiagram(page);

  // 選び直さずに復元され、ID が振られている（= ショートカットを作れる状態になる）
  expect(await page.evaluate(() => window.__mmdView.getFileName())).toBe('diagram.mmd');
  expect(await page.evaluate(() => window.__mmdView.getWorkspaceId())).not.toBe('');
});
