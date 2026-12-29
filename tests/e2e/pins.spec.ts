/** ピンの追加・編集・削除、視点復元、JSON 永続化と再起動時の復元の検証。 */
import { dragViewport, expect, openApp, test } from './fixtures.js';

/** ピンを 1 つ追加して名前を付ける。 */
async function addPin(page: import('@playwright/test').Page, name: string, at = { x: 700, y: 400 }) {
  await page.locator('#addPin').click();
  await expect(page.locator('#placementHint')).toBeVisible();
  await page.mouse.click(at.x, at.y);

  const nameInput = page.locator('.bookmark__name-input');
  await expect(nameInput).toBeVisible();
  await nameInput.fill(name);
  await page.locator('.bookmark__form button[type="submit"]').click();
  await expect(page.locator('.bookmark__name', { hasText: name })).toBeVisible();
}

test('ピンを追加すると図上とブックマーク一覧に出る', async ({ page, app }) => {
  await openApp(page, app);
  await expect(page.locator('.sidebar__empty')).toBeVisible();

  await addPin(page, 'ログイン開始');

  await expect(page.locator('#pinCount')).toHaveText('1');
  await expect(page.locator('.pin')).toHaveCount(1);
  await expect(page.locator('.pin__label')).toHaveText('ログイン開始');
  await expect(page.locator('.sidebar__empty')).toBeHidden();
});

test('クリックした位置に正しく配置される', async ({ page, app }) => {
  await openApp(page, app);

  const clickAt = { x: 760, y: 430 };
  const expected = await page.evaluate(
    (point) => window.__mmdView.clientToSvg(point.x, point.y),
    clickAt,
  );

  await addPin(page, '位置検証', clickAt);

  const pins = await page.evaluate(() => window.__mmdView.getPins());
  expect(pins).toHaveLength(1);
  expect(pins[0]!.x).toBeCloseTo(expected.x, 1);
  expect(pins[0]!.y).toBeCloseTo(expected.y, 1);
});

test('ピンは拡大率によらず画面上のサイズが一定', async ({ page, app }) => {
  await openApp(page, app);
  const at = { x: 700, y: 400 };
  await addPin(page, 'サイズ検証', at);

  const marker = page.locator('.pin__marker');
  const before = await marker.boundingBox();

  // ピンの位置をアンカーにズームする（ピンが画面内に残るようにするため）
  await page.mouse.move(at.x, at.y);
  for (const delta of [-600, -600, -600]) {
    await page.mouse.wheel(0, delta);
    await page.waitForTimeout(60);
    const scale = await page.evaluate(() => window.__mmdView.getState().scale);
    const after = await marker.boundingBox();
    expect(after, `scale=${scale} でピンが消えた`).not.toBeNull();
    expect(after!.width).toBeCloseTo(before!.width, 1);
    expect(after!.height).toBeCloseTo(before!.height, 1);
  }

  // 倍率は実際に大きく変わっている
  expect(await page.evaluate(() => window.__mmdView.getState().scale)).toBeGreaterThan(
    (await page.evaluate(() => window.__mmdView.getFitScale())) * 2,
  );
});

test('ピンはパン・ズームに追従する', async ({ page, app }) => {
  await openApp(page, app);
  await addPin(page, '追従検証', { x: 700, y: 400 });

  const marker = page.locator('.pin__marker');
  const before = await marker.boundingBox();

  await dragViewport(page, { x: 600, y: 300 }, { x: 500, y: 240 });
  await page.waitForTimeout(80);

  const after = await marker.boundingBox();
  expect(after!.x).toBeCloseTo(before!.x - 100, 0);
  expect(after!.y).toBeCloseTo(before!.y - 60, 0);
});

test('名前とメモを編集できる', async ({ page, app }) => {
  await openApp(page, app);
  await addPin(page, '編集前');

  await page.locator('.bookmark__actions button[aria-label="編集"]').click();
  await page.locator('.bookmark__name-input').fill('編集後');
  await page.locator('.bookmark__memo-input').fill('ここで認証トークンを検証する');
  await page.locator('.bookmark__form button[type="submit"]').click();

  await expect(page.locator('.bookmark__name')).toHaveText('編集後');
  await expect(page.locator('.bookmark__memo')).toHaveText('ここで認証トークンを検証する');
  await expect(page.locator('.pin__label')).toHaveText('編集後');

  await expect.poll(async () => (await app.readPins())[0]?.memo).toBe('ここで認証トークンを検証する');
});

test('ピンを削除できる', async ({ page, app }) => {
  await openApp(page, app);
  await addPin(page, '削除対象');

  page.once('dialog', (dialog) => void dialog.accept());
  await page.locator('.bookmark__actions button[aria-label="削除"]').click();

  await expect(page.locator('.pin')).toHaveCount(0);
  await expect(page.locator('#pinCount')).toHaveText('0');
  await expect(page.locator('.sidebar__empty')).toBeVisible();
  await expect.poll(async () => (await app.readPins()).length).toBe(0);
});

test('ブックマーク選択で登録時の表示位置と倍率に戻る', async ({ page, app }) => {
  await openApp(page, app);

  // 拡大して特定の位置に移動してからピンを打つ
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -500);
  await dragViewport(page, { x: 700, y: 400 }, { x: 560, y: 300 });
  await page.waitForTimeout(100);
  await addPin(page, '戻り先');

  const registered = (await page.evaluate(() => window.__mmdView.getPins()))[0]!;

  // まったく別の場所へ移動する
  await page.locator('#fit').click();
  await page.waitForTimeout(700);
  await dragViewport(page, { x: 400, y: 300 }, { x: 900, y: 600 });
  await page.waitForTimeout(100);

  const away = await page.evaluate(() => window.__mmdView.getState());
  expect(Math.abs(away.scale - registered.view.scale)).toBeGreaterThan(1e-6);

  // ブックマークをクリックして復元
  await page.locator('.bookmark__select').click();
  await expect
    .poll(async () => page.evaluate(() => window.__mmdView.getState().scale), { timeout: 5000 })
    .toBeCloseTo(registered.view.scale, 4);

  const restored = await page.evaluate(() => window.__mmdView.getState());
  expect(restored.centerX).toBeCloseTo(registered.view.centerX, 2);
  expect(restored.centerY).toBeCloseTo(registered.view.centerY, 2);
});

test('ウィンドウサイズが変わっても登録時の中心と倍率で復元する', async ({ page, app }) => {
  await openApp(page, app);
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(80);
  await addPin(page, 'リサイズ後復元');

  const registered = (await page.evaluate(() => window.__mmdView.getPins()))[0]!;

  await page.setViewportSize({ width: 700, height: 1100 });
  await page.locator('#fit').click();
  await page.waitForTimeout(700);

  await page.locator('.bookmark__select').click();
  await page.waitForTimeout(900);

  const restored = await page.evaluate(() => window.__mmdView.getState());
  expect(restored.scale).toBeCloseTo(registered.view.scale, 4);
  expect(restored.centerX).toBeCloseTo(registered.view.centerX, 2);
  expect(restored.centerY).toBeCloseTo(registered.view.centerY, 2);
});

test('JSON に保存され、再読み込みで復元される', async ({ page, app }) => {
  await openApp(page, app);
  await addPin(page, '永続化検証', { x: 760, y: 420 });

  // ピンは「既定名で追加」「名前を確定」の 2 段階で保存される。
  // 件数だけを待つと 1 回目（改名前）の内容を読んでしまうため、名前が入るまで待つ。
  await expect.poll(async () => (await app.readPins())[0]?.name).toBe('永続化検証');
  const saved = await app.readPins();

  const pin = saved[0]!;
  expect(pin).toMatchObject({ name: '永続化検証', memo: '' });
  expect(pin.id).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(pin.sourceHash).toHaveLength(32);
  expect(pin.view.scale).toBeGreaterThan(0);
  expect(Number.isFinite(pin.x)).toBe(true);
  expect(new Date(pin.createdAt).toString()).not.toBe('Invalid Date');

  // ページを開き直しても復元される（サーバーは同じ = ファイルからの読み込み）
  await page.reload();
  await openApp(page, app);
  await expect(page.locator('.bookmark__name')).toHaveText('永続化検証');

  const restored = (await page.evaluate(() => window.__mmdView.getPins()))[0]!;
  expect(restored.x).toBeCloseTo(pin.x, 6);
  expect(restored.view.scale).toBeCloseTo(pin.view.scale, 6);
});

test('事前に置かれたピン JSON を起動時に読み込む', async ({ page, startApp }) => {
  // フォルダを開く前に、外部ツールが書いた想定のピン JSON を置いておく
  const app = await startApp({ open: false });
  await app.writePins([
    {
      id: 'p-preset',
      name: '事前登録ピン',
      memo: '外部ツールが書いた想定',
      x: 120,
      y: 240,
      viewBox: { x: 0, y: 0, width: 800, height: 600 },
      view: { centerX: 120, centerY: 240, scale: 1.5 },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      sourceHash: 'preset',
    },
  ]);

  await app.open();
  await expect(page.locator('.bookmark__name')).toHaveText('事前登録ピン');
  await expect(page.locator('.bookmark__memo')).toHaveText('外部ツールが書いた想定');
});

test('ピンの表示・非表示を切り替えられる', async ({ page, app }) => {
  await openApp(page, app);
  await addPin(page, '表示切替');

  await expect(page.locator('.pin')).toBeVisible();
  await page.locator('#togglePins').click();
  await expect(page.locator('#pinLayer')).toBeHidden();

  // 一覧には残る
  await expect(page.locator('.bookmark__name')).toHaveText('表示切替');

  await page.locator('#togglePins').click();
  await expect(page.locator('#pinLayer')).toBeVisible();
});

test('ピン名に HTML を入れてもスクリプトにならない', async ({ page, app }) => {
  await openApp(page, app);
  await addPin(page, '<img src=x onerror="window.__xss=1">');

  await page.waitForTimeout(200);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  expect(await page.locator('#pinLayer img').count()).toBe(0);
  expect(await page.locator('#pinList img').count()).toBe(0);
  await expect(page.locator('.pin__label')).toHaveText('<img src=x onerror="window.__xss=1">');
});

test('Esc でピン配置モードを中止できる', async ({ page, app }) => {
  await openApp(page, app);
  await page.locator('#addPin').click();
  await expect(page.locator('#placementHint')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('#placementHint')).toBeHidden();

  await page.mouse.click(700, 400);
  await expect(page.locator('.pin')).toHaveCount(0);
});

test('画面外に出たピンは描画されない（カリングが視覚的にも効く）', async ({ page, app }) => {
  await openApp(page, app);
  await addPin(page, '画面外検証', { x: 700, y: 400 });
  await expect(page.locator('.pin')).toBeVisible();

  // 大きく拡大してピンを表示範囲の外へ追い出す
  await page.mouse.move(1100, 700);
  for (let i = 0; i < 14; i += 1) await page.mouse.wheel(0, -500);
  await page.waitForTimeout(250);

  const pin = page.locator('.pin');
  await expect(pin).toHaveAttribute('hidden', '');
  // hidden 属性だけでなく、実際に描画されていないこと
  await expect(pin).toBeHidden();
  expect(await pin.boundingBox()).toBeNull();
});
