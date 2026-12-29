/** 初期 SVG 描画と基本的な表示操作の検証。 */
import { dragViewport, expect, openApp, test } from './fixtures.js';

test('初期描画で SVG が表示され、全体表示になる', async ({ page, app }) => {
  await openApp(page, app);

  const svg = page.locator('#svgHost svg.diagram-svg');
  await expect(svg).toBeAttached();

  // Mermaid がシーケンス図として描画している
  await expect(svg).toHaveAttribute('aria-roledescription', 'sequence');
  await expect(page.locator('#svgHost svg text').first()).toBeVisible();

  const { state, content, fitScale, viewBox } = await page.evaluate(() => ({
    state: window.__mmdView.getState(),
    content: window.__mmdView.getContent(),
    fitScale: window.__mmdView.getFitScale(),
    viewBox: window.__mmdView.getViewBox(),
  }));

  expect(content.width).toBeGreaterThan(0);
  expect(content.height).toBeGreaterThan(0);
  expect(state.scale).toBeCloseTo(fitScale, 6);

  // 図全体が viewBox に収まっている
  expect(viewBox.x).toBeLessThanOrEqual(content.x);
  expect(viewBox.y).toBeLessThanOrEqual(content.y);
  expect(viewBox.x + viewBox.width).toBeGreaterThanOrEqual(content.x + content.width);
  expect(viewBox.y + viewBox.height).toBeGreaterThanOrEqual(content.y + content.height);
});

test('フォルダ名とファイル名がタイトル・左ペインに出る', async ({ page, app }) => {
  await openApp(page, app);
  await expect(page).toHaveTitle(/diagram\.mmd/);
  await expect(page.locator('#fileName')).toHaveText(`${app.dirName}/diagram.mmd`);
  await expect(page.locator('#fileName')).toHaveAttribute('title', /diagram\.mmd\.pins\.json/);
  // ファイル一覧に出ていて、選択状態になっている
  await expect(page.locator('.file-item.is-active')).toHaveText('diagram.mmd');
});

test('拡大率が表示され、操作に追従する', async ({ page, app }) => {
  await openApp(page, app);
  const zoom = page.locator('#zoomLevel');

  const initial = await zoom.textContent();
  expect(initial).toMatch(/%$/);

  await page.locator('#zoomIn').click();
  await expect
    .poll(async () => page.evaluate(() => window.__mmdView.getState().scale))
    .toBeGreaterThan((await page.evaluate(() => window.__mmdView.getFitScale())) * 1.2);

  await expect(zoom).not.toHaveText(initial ?? '');
});

test('全体表示ボタンで元に戻る', async ({ page, app }) => {
  await openApp(page, app);
  const fitScale = await page.evaluate(() => window.__mmdView.getFitScale());

  await page.locator('#zoomIn').click();
  await page.locator('#zoomIn').click();
  await dragViewport(page, { x: 700, y: 400 }, { x: 500, y: 250 });
  expect(await page.evaluate(() => window.__mmdView.getState().scale)).toBeGreaterThan(fitScale);

  await page.locator('#fit').click();
  await expect
    .poll(async () => page.evaluate(() => window.__mmdView.getState().scale), { timeout: 5000 })
    .toBeCloseTo(fitScale, 4);
});

test('パン・ズームで SVG 要素を作り直さない', async ({ page, app }) => {
  await openApp(page, app);

  // 同一の SVG 要素であり続けることを確認するため印を付ける
  await page.evaluate(() => {
    document.querySelector('#svgHost svg')!.setAttribute('data-e2e-mark', 'original');
  });

  await dragViewport(page, { x: 700, y: 400 }, { x: 600, y: 300 });
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(100);

  await expect(page.locator('#svgHost svg')).toHaveAttribute('data-e2e-mark', 'original');
  await expect(page.locator('#svgHost svg')).toHaveCount(1);
});

test('左ペインを表示・非表示できる', async ({ page, app }) => {
  await openApp(page, app);
  const sidebar = page.locator('#sidebar');
  await expect(sidebar).toBeVisible();

  await page.locator('#toggleSidebar').click();
  await expect(sidebar).toBeHidden();

  await page.locator('#toggleSidebar').click();
  await expect(sidebar).toBeVisible();
});

test('CSP が効いていて、外部への通信が無い', async ({ page, app }) => {
  const errors: string[] = [];
  const external: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (!request.url().startsWith('http://127.0.0.1:')) external.push(request.url());
  });

  await openApp(page, app);

  // CSP は meta で宣言している（静的ホスティングではヘッダを付けられないため）
  const csp = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content');
  expect(csp).toContain("default-src 'none'");
  // 外部送信を禁止していること自体を CSP で保証する
  expect(csp).toContain("connect-src 'none'");
  expect(csp).toContain("object-src 'none'");

  // 図を操作しても外部へは一切出ていかない
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(200);

  expect(external).toEqual([]);
  expect(errors).toEqual([]);
});

test('配信物にソースマップが含まれない（DevTools が CSP に弾かれないこと）', async () => {
  // *.js.map への参照が残っていると、DevTools を開いたときだけ
  // connect-src 'none' 違反がチャンクの数だけコンソールに並ぶ。
  // 実行時には現れない問題なので、ビルド成果物そのものを検査する。
  const { readdir, readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const distDir = fileURLToPath(new URL('../../dist/assets/', import.meta.url));

  const files = await readdir(distDir);
  expect(files.length).toBeGreaterThan(0);
  expect(files.filter((name) => name.endsWith('.map'))).toEqual([]);

  for (const name of files.filter((f) => f.endsWith('.js'))) {
    const body = await readFile(`${distDir}${name}`, 'utf8');
    expect(body, `${name} に sourceMappingURL が残っている`).not.toContain('sourceMappingURL');
  }
});

test('縮小時はラベルを省略し、拡大すると復帰する（表示詳細度）', async ({ page, app }) => {
  await openApp(page, app);

  const badge = page.locator('#lodBadge');
  const readable = await page.evaluate(() => window.__mmdView.getReadableScale());

  // 大きく縮小してラベル省略状態にする
  await page.mouse.move(700, 400);
  for (let i = 0; i < 12; i += 1) await page.mouse.wheel(0, 500);
  await page.waitForTimeout(150);

  const smallScale = await page.evaluate(() => window.__mmdView.getState().scale);
  if (smallScale < readable) {
    expect(await page.evaluate(() => window.__mmdView.getLabelsHidden())).toBe(true);
    await expect(badge).toBeVisible();
    await expect(page.locator('#svgHost svg.is-labels-hidden')).toHaveCount(1);
    // メッセージ本文は非表示だが、参加者名は残る（全体構造の手がかり）
    await expect(page.locator('#svgHost svg .messageText').first()).toBeHidden();
    await expect(page.locator('#svgHost svg text.actor-box').first()).toBeVisible();
  }

  // 拡大するとラベルが戻る
  for (let i = 0; i < 25; i += 1) await page.mouse.wheel(0, -500);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.__mmdView.getState().scale)).toBeGreaterThan(readable);
  expect(await page.evaluate(() => window.__mmdView.getLabelsHidden())).toBe(false);
  await expect(badge).toBeHidden();
  await expect(page.locator('#svgHost svg .messageText').first()).toBeVisible();
});
