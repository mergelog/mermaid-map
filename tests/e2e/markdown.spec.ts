/** Markdown ファイル（```mermaid ブロック）の表示と追従の検証。 */
import { expect, openApp, test } from './fixtures.js';

/** 地の文に囲まれた mermaid ブロックを持つ Markdown。 */
function markdownWith(diagramBody: string, note = '本文'): string {
  return [
    '# 設計メモ',
    '',
    note,
    '',
    '```mermaid',
    diagramBody,
    '```',
    '',
    '以上。',
    '',
  ].join('\n');
}

const DIAGRAM = `sequenceDiagram
    autonumber
    participant browser as Browser
    participant api as API Server
    participant db as Database
    browser->>api: POST /sessions
    api->>db: lookup user
    db-->>api: user record
    api-->>browser: 201 Created`;

const CHANGED_DIAGRAM = `sequenceDiagram
    autonumber
    participant browser as Browser
    participant api as API Server
    participant cache as Cache
    browser->>api: POST /sessions
    api->>cache: MARKER_AFTER_CHANGE
    cache-->>api: hit`;

test('.md の先頭 mermaid ブロックがシーケンス図として描画される', async ({ page, startApp }) => {
  const app = await startApp({ fileName: 'design.md', source: markdownWith(DIAGRAM) });
  await openApp(page, app);

  const svg = page.locator('#svgHost svg.diagram-svg');
  await expect(svg).toHaveAttribute('aria-roledescription', 'sequence');
  await expect(svg).toContainText('Database');
  // 地の文は図に混ざらない
  await expect(svg).not.toContainText('設計メモ');
  await expect(svg).not.toContainText('以上。');

  await expect(page.locator('#fileName')).toHaveText(`${app.dirName}/design.md`);
  await expect(page).toHaveTitle(/design\.md/);
});

test('複数ブロックがあるときは先頭を使い、その旨を表示する', async ({ page, startApp }) => {
  const source = [
    markdownWith(DIAGRAM),
    '',
    '## もう 1 つ',
    '',
    '```mermaid',
    'sequenceDiagram',
    '    x->>y: SECOND_BLOCK',
    '```',
    '',
  ].join('\n');

  const app = await startApp({ fileName: 'multi.md', source });
  await openApp(page, app);

  const svg = page.locator('#svgHost svg.diagram-svg');
  await expect(svg).toContainText('Database');
  await expect(svg).not.toContainText('SECOND_BLOCK');
  await expect(page.locator('#banner')).toContainText('2 個のうち、先頭を表示');
});

test('ブロック内の図を書き換えると自動で再描画される', async ({ page, startApp }) => {
  const app = await startApp({ fileName: 'design.md', source: markdownWith(DIAGRAM) });
  await openApp(page, app);

  const svg = page.locator('#svgHost svg.diagram-svg');
  await expect(svg).toContainText('Database');

  await page.waitForTimeout(300);
  await app.write(markdownWith(CHANGED_DIAGRAM));

  await expect(svg).toContainText('MARKER_AFTER_CHANGE', { timeout: 15_000 });
  await expect(svg).not.toContainText('Database');
});

test('図以外の文章だけを書き換えても再描画しない（ピンのハッシュも変わらない）', async ({
  page,
  startApp,
}) => {
  const app = await startApp({ fileName: 'design.md', source: markdownWith(DIAGRAM) });
  await openApp(page, app);

  const before = await page.evaluate(() => window.__mmdView.getSourceHash());

  await page.waitForTimeout(300);
  await app.write(markdownWith(DIAGRAM, '本文をあとから書き足した。'));
  await page.waitForTimeout(1_500);

  const after = await page.evaluate(() => window.__mmdView.getSourceHash());
  expect(after).toBe(before);
  await expect(page.locator('#banner')).toBeHidden();
  await expect(page.locator('#svgHost svg.diagram-svg')).toContainText('Database');
});

test('mermaid ブロックの無い .md はエラーを表示する', async ({ page, startApp }) => {
  const app = await startApp({
    fileName: 'plain.md',
    source: '# タイトル\n\n図のない文書。\n',
    open: false,
  });
  await page.locator('#openFolder').click();

  await expect(page.locator('#banner')).toContainText(
    'plain.md に mermaid のコードブロックがありません',
  );
  await expect(page.locator('#svgHost svg')).toHaveCount(0);
  // フォルダ自体は開けているので、他のファイルへは切り替えられる
  await expect(page.locator('.file-item')).toHaveText([app.fileName]);
});

test('フォルダ内のファイルを切り替えられる', async ({ page, startApp }) => {
  const app = await startApp({
    fileName: 'design.md',
    source: markdownWith(DIAGRAM),
    extraFiles: { 'other.mmd': CHANGED_DIAGRAM },
  });
  await openApp(page, app);

  const svg = page.locator('#svgHost svg.diagram-svg');
  await expect(svg).toContainText('Database');

  await page.locator('.file-item', { hasText: 'other.mmd' }).click();
  await expect(svg).toContainText('MARKER_AFTER_CHANGE');
  await expect(page.locator('.file-item.is-active')).toHaveText('other.mmd');
  await expect(page).toHaveTitle(/other\.mmd/);

  // 切り替え先のピンは、そのファイル自身の JSON に保存される
  await expect(page.locator('#fileName')).toHaveAttribute('title', /other\.mmd\.pins\.json/);
});
