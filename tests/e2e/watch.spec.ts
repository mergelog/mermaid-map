/** ファイル変更監視・自動再描画・構文エラーからの復旧の検証。 */
import { dragViewport, expect, openApp, SIMPLE_DIAGRAM, test } from './fixtures.js';

const CHANGED_DIAGRAM = `sequenceDiagram
    autonumber
    participant browser as Browser
    participant api as API Server
    participant cache as Cache
    browser->>api: POST /sessions
    api->>cache: MARKER_AFTER_CHANGE
    cache-->>api: hit
    api-->>browser: 201 Created
`;

/** SVG 内に特定のテキストが現れるまで待つ。 */
function diagramText(page: import('@playwright/test').Page) {
  return page.locator('#svgHost svg');
}

test('ファイルを書き換えると自動で再描画される', async ({ page, app }) => {
  await openApp(page, app);
  await expect(diagramText(page)).toContainText('Database');

  await page.waitForTimeout(300);
  await app.write(CHANGED_DIAGRAM);

  await expect(diagramText(page)).toContainText('MARKER_AFTER_CHANGE', { timeout: 15_000 });
  await expect(diagramText(page)).not.toContainText('Database');
  await expect(page.locator('#banner')).toContainText('再描画');
});

test('再描画後も表示位置と倍率が維持される', async ({ page, app }) => {
  await openApp(page, app);

  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -350);
  await dragViewport(page, { x: 700, y: 400 }, { x: 580, y: 330 });
  await page.waitForTimeout(150);

  const before = await page.evaluate(() => window.__mmdView.getState());

  await app.write(CHANGED_DIAGRAM);
  await expect(diagramText(page)).toContainText('MARKER_AFTER_CHANGE', { timeout: 15_000 });

  const after = await page.evaluate(() => window.__mmdView.getState());
  expect(after.centerX).toBeCloseTo(before.centerX, 3);
  expect(after.centerY).toBeCloseTo(before.centerY, 3);
  expect(after.scale).toBeCloseTo(before.scale, 6);
});

test('構文エラーでは直前の描画結果を維持する', async ({ page, app }) => {
  await openApp(page, app);
  await expect(diagramText(page)).toContainText('Database');

  await page.waitForTimeout(300);
  await app.write('sequenceDiagram\n    browser->>\n');

  await expect(page.locator('#banner')).toContainText('構文エラー', { timeout: 15_000 });
  // 図は消えず、直前の内容のまま
  await expect(diagramText(page)).toContainText('Database');
  await expect(page.locator('#svgHost svg')).toHaveCount(1);
});

test('構文エラーを直すと復旧する', async ({ page, app }) => {
  await openApp(page, app);
  await page.waitForTimeout(300);

  await app.write('sequenceDiagram\n    browser->>\n');
  await expect(page.locator('#banner')).toContainText('構文エラー', { timeout: 15_000 });

  await app.write(CHANGED_DIAGRAM);
  await expect(diagramText(page)).toContainText('MARKER_AFTER_CHANGE', { timeout: 15_000 });
  await expect(page.locator('#banner')).not.toContainText('構文エラー');
});

test('ファイルが一時的に消えても表示を維持し、再作成に追従する', async ({ page, app }) => {
  await openApp(page, app);
  await page.waitForTimeout(300);

  await app.remove();
  await expect(page.locator('#banner')).toContainText('見つかりません', { timeout: 15_000 });
  await expect(diagramText(page)).toContainText('Database');

  await app.write(CHANGED_DIAGRAM);
  await expect(diagramText(page)).toContainText('MARKER_AFTER_CHANGE', { timeout: 15_000 });
});

test('連続した変更でも最新の内容だけが描画される', async ({ page, app }) => {
  await openApp(page, app);
  await page.waitForTimeout(300);

  for (let i = 1; i <= 5; i += 1) {
    await app.write(SIMPLE_DIAGRAM.replace('Database', `STEP_${i}`));
    await page.waitForTimeout(30);
  }

  await expect(diagramText(page)).toContainText('STEP_5', { timeout: 15_000 });
  await page.waitForTimeout(800);
  // 古い描画結果が後から上書きしていないこと
  await expect(diagramText(page)).toContainText('STEP_5');
  for (const i of [1, 2, 3, 4]) {
    await expect(diagramText(page)).not.toContainText(`STEP_${i}`);
  }
});

test('ソース変更後のピンに注意表示が出て、再登録できる', async ({ page, app }) => {
  await openApp(page, app);

  await page.locator('#addPin').click();
  await page.mouse.click(700, 400);
  await page.locator('.bookmark__name-input').fill('変更前ピン');
  await page.locator('.bookmark__form button[type="submit"]').click();
  await expect(page.locator('.bookmark__name')).toHaveText('変更前ピン');

  await page.waitForTimeout(300);
  await app.write(CHANGED_DIAGRAM);
  await expect(diagramText(page)).toContainText('MARKER_AFTER_CHANGE', { timeout: 15_000 });

  // ずれの可能性を示すバッジが出る
  await expect(page.locator('.bookmark__badge')).toBeVisible();
  await expect(page.locator('.pin.is-stale')).toHaveCount(1);

  // 現在の表示位置で再登録すると注意表示が消える
  await dragViewport(page, { x: 700, y: 400 }, { x: 620, y: 350 });
  const current = await page.evaluate(() => window.__mmdView.getState());

  await page.locator('.bookmark__actions button[aria-label="編集"]').click();
  await page.locator('.bookmark__form button', { hasText: '現在位置で再登録' }).click();

  await expect(page.locator('.bookmark__badge')).toHaveCount(0);
  await expect(page.locator('.pin.is-stale')).toHaveCount(0);

  const updated = (await page.evaluate(() => window.__mmdView.getPins()))[0]!;
  expect(updated.view.centerX).toBeCloseTo(current.centerX, 3);
  expect(updated.view.scale).toBeCloseTo(current.scale, 6);
  expect(updated.sourceHash).toBe(await page.evaluate(() => window.__mmdView.getSourceHash()));
});

test('内容が変わらない保存では再描画しない', async ({ page, app }) => {
  await openApp(page, app);
  await page.evaluate(() => {
    document.querySelector('#svgHost svg')!.setAttribute('data-e2e-mark', 'kept');
  });

  await page.waitForTimeout(300);
  await app.write(SIMPLE_DIAGRAM);
  await page.waitForTimeout(1200);

  await expect(page.locator('#svgHost svg')).toHaveAttribute('data-e2e-mark', 'kept');
});
