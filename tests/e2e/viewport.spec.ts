/** ドラッグ移動・カーソル中心ズーム・座標変換・ウィンドウサイズ変更の検証。 */
import { dragViewport, expect, openApp, test } from './fixtures.js';

test('ドラッグで図が指に追従して移動する', async ({ page, app }) => {
  await openApp(page, app);

  const grabPoint = { x: 700, y: 400 };
  const svgUnderCursor = await page.evaluate(
    (point) => window.__mmdView.clientToSvg(point.x, point.y),
    grabPoint,
  );

  const dx = -180;
  const dy = -120;
  await dragViewport(page, grabPoint, { x: grabPoint.x + dx, y: grabPoint.y + dy });

  // 掴んだ SVG 座標が、ドラッグ先の画面位置に来ている
  const after = await page.evaluate(
    (point) => window.__mmdView.svgToClient(point.x, point.y),
    svgUnderCursor,
  );
  expect(after.x).toBeCloseTo(grabPoint.x + dx, 0);
  expect(after.y).toBeCloseTo(grabPoint.y + dy, 0);
});

test('ドラッグ中も倍率は変わらない', async ({ page, app }) => {
  await openApp(page, app);
  const before = await page.evaluate(() => window.__mmdView.getState().scale);
  await dragViewport(page, { x: 600, y: 400 }, { x: 800, y: 500 });
  const after = await page.evaluate(() => window.__mmdView.getState().scale);
  expect(after).toBeCloseTo(before, 10);
});

test('ホイールでカーソル位置を中心に拡大・縮小する', async ({ page, app }) => {
  await openApp(page, app);

  const cursor = { x: 820, y: 320 };
  await page.mouse.move(cursor.x, cursor.y);
  const anchorSvg = await page.evaluate(
    (point) => window.__mmdView.clientToSvg(point.x, point.y),
    cursor,
  );
  const before = await page.evaluate(() => window.__mmdView.getState().scale);

  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(80);

  const after = await page.evaluate(() => window.__mmdView.getState().scale);
  expect(after).toBeGreaterThan(before);

  // カーソル下の SVG 座標が動いていない
  const anchorAfter = await page.evaluate(
    (point) => window.__mmdView.clientToSvg(point.x, point.y),
    cursor,
  );
  expect(anchorAfter.x).toBeCloseTo(anchorSvg.x, 1);
  expect(anchorAfter.y).toBeCloseTo(anchorSvg.y, 1);
});

test('ホイールを戻すと縮小する', async ({ page, app }) => {
  await openApp(page, app);
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(60);
  const zoomed = await page.evaluate(() => window.__mmdView.getState().scale);

  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(60);
  const back = await page.evaluate(() => window.__mmdView.getState().scale);
  expect(back).toBeLessThan(zoomed);
});

test('getScreenCTM による厳密変換と解析解が一致する', async ({ page, app }) => {
  await openApp(page, app);
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -250);
  await page.waitForTimeout(80);
  await dragViewport(page, { x: 700, y: 400 }, { x: 640, y: 350 });

  const diff = await page.evaluate(() => {
    const svg = document.querySelector('#svgHost svg') as SVGSVGElement;
    const ctm = svg.getScreenCTM()!;
    const point = new DOMPoint(733, 412).matrixTransform(ctm.inverse());
    const analytic = window.__mmdView.clientToSvg(733, 412);
    return { dx: Math.abs(point.x - analytic.x), dy: Math.abs(point.y - analytic.y) };
  });

  // 解析解（viewport-math）と実際の描画行列が一致していることの確認
  expect(diff.dx).toBeLessThan(0.5);
  expect(diff.dy).toBeLessThan(0.5);
});

test('キーボードでパン・ズームできる', async ({ page, app }) => {
  await openApp(page, app);
  await page.locator('#viewport').focus();

  const before = await page.evaluate(() => window.__mmdView.getState());
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(50);
  const panned = await page.evaluate(() => window.__mmdView.getState());
  expect(panned.centerX).toBeGreaterThan(before.centerX);

  await page.keyboard.press('Equal');
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.__mmdView.getState().scale)).toBeGreaterThan(before.scale);

  await page.keyboard.press('Digit0');
  await page.waitForTimeout(800);
  const fitScale = await page.evaluate(() => window.__mmdView.getFitScale());
  expect(await page.evaluate(() => window.__mmdView.getState().scale)).toBeCloseTo(fitScale, 3);
});

test('ウィンドウサイズを変えても表示中心と倍率が維持される', async ({ page, app }) => {
  await openApp(page, app);

  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -300);
  await dragViewport(page, { x: 700, y: 400 }, { x: 560, y: 320 });
  await page.waitForTimeout(80);

  const before = await page.evaluate(() => window.__mmdView.getState());

  await page.setViewportSize({ width: 900, height: 1000 });
  await page.waitForTimeout(200);

  const after = await page.evaluate(() => window.__mmdView.getState());
  expect(after.centerX).toBeCloseTo(before.centerX, 3);
  expect(after.centerY).toBeCloseTo(before.centerY, 3);
  expect(after.scale).toBeCloseTo(before.scale, 6);

  // viewBox は新しいアスペクト比に作り直されている
  const viewBox = await page.evaluate(() => window.__mmdView.getViewBox());
  const ratio = viewBox.width / viewBox.height;
  const box = await page.locator('#viewport').boundingBox();
  expect(ratio).toBeCloseTo(box!.width / box!.height, 2);
});

test('倍率の上限・下限を超えない', async ({ page, app }) => {
  await openApp(page, app);
  await page.mouse.move(700, 400);

  for (let i = 0; i < 25; i += 1) await page.mouse.wheel(0, -500);
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => window.__mmdView.getState().scale)).toBeLessThanOrEqual(16.0001);

  for (let i = 0; i < 60; i += 1) await page.mouse.wheel(0, 500);
  await page.waitForTimeout(150);
  const { scale, fitScale } = await page.evaluate(() => ({
    scale: window.__mmdView.getState().scale,
    fitScale: window.__mmdView.getFitScale(),
  }));
  expect(scale).toBeGreaterThan(fitScale * 0.2);
});

test('ドラッグし続けても図を見失わない', async ({ page, app }) => {
  await openApp(page, app);

  // 一方向へ繰り返し大きくドラッグする
  for (let i = 0; i < 8; i += 1) {
    await dragViewport(page, { x: 500, y: 250 }, { x: 1200, y: 750 });
  }
  await page.waitForTimeout(100);

  const { viewBox, content } = await page.evaluate(() => ({
    viewBox: window.__mmdView.getViewBox(),
    content: window.__mmdView.getContent(),
  }));

  // 表示領域とコンテンツが重なったままであること
  const overlapX =
    Math.min(viewBox.x + viewBox.width, content.x + content.width) - Math.max(viewBox.x, content.x);
  const overlapY =
    Math.min(viewBox.y + viewBox.height, content.y + content.height) -
    Math.max(viewBox.y, content.y);
  expect(overlapX).toBeGreaterThan(0);
  expect(overlapY).toBeGreaterThan(0);

  // 図の要素が実際に画面内に見えている
  await expect(page.locator('#svgHost svg text').first()).toBeVisible();
});
