/**
 * 取り違え・不正入力に対するガードの検証。
 *
 * ファイルの切り替えは複数の非同期処理をまたぐため、
 * 「別のファイルのピンを書き込む」「古い内容が流れ込む」といった事故が起きうる。
 * ここではその種の事故が起きないことを確認する。
 */
import { expect, openApp, pollNow, test } from './fixtures.js';
import { createSource } from '../../scripts/generate-samples.js';

const OTHER = `sequenceDiagram
    autonumber
    participant x as X
    participant y as Y
    x->>y: OTHER_FILE_MARKER
`;

/** 図の上をクリックしてピンを置き、名前を確定する。 */
async function addPin(page: import('@playwright/test').Page, name: string): Promise<void> {
  await page.locator('#addPin').click();
  await page.locator('#viewport').click({ position: { x: 500, y: 300 } });
  const input = page.locator('.bookmark__name-input');
  await input.fill(name);
  await input.press('Enter');
}

test('ピンはファイルごとに分かれて保存される', async ({ page, startApp }) => {
  const app = await startApp({ extraFiles: { 'other.mmd': OTHER } });
  await openApp(page, app);

  await addPin(page, 'diagram のピン');
  await expect.poll(async () => (await app.readPins())[0]?.name).toBe('diagram のピン');

  // 別のファイルへ切り替えると、ピンは空になる
  await page.locator('.file-item', { hasText: 'other.mmd' }).click();
  await expect(page.locator('#svgHost svg.diagram-svg')).toContainText('OTHER_FILE_MARKER');
  await expect(page.locator('.bookmark')).toHaveCount(0);

  await addPin(page, 'other のピン');
  await expect.poll(async () => (await app.readPins('other.mmd'))[0]?.name).toBe('other のピン');

  // 片方のピンがもう片方へ漏れていない
  const diagramPins = await app.readPins('diagram.mmd');
  const otherPins = await app.readPins('other.mmd');
  expect(diagramPins).toHaveLength(1);
  expect(otherPins).toHaveLength(1);
  expect(diagramPins[0]?.name).toBe('diagram のピン');
  expect(otherPins[0]?.name).toBe('other のピン');

  // 戻れば元のピンが復元される
  await page.locator('.file-item', { hasText: 'diagram.mmd' }).click();
  await expect(page.locator('.bookmark__name')).toHaveText('diagram のピン');
});

test('重いファイルから軽いファイルへ素早く切り替えても、監視対象を取り違えない', async ({
  page,
  startApp,
}) => {
  // 描画に時間がかかるファイルを先に、軽いファイルを後に選ぶと、完了順が逆転する。
  // トークンで打ち切らないと、後から終わった重い方が監視対象を上書きし、
  // 「表示は軽い方・監視は重い方」になる（重い方を編集すると表示が入れ替わってしまう）。
  const app = await startApp({
    fileName: 'heavy.mmd',
    source: createSource(400),
    extraFiles: { 'light.mmd': OTHER },
  });
  await openApp(page, app);

  await page.evaluate(() => {
    const items = [...document.querySelectorAll<HTMLElement>('.file-item')];
    const click = (name: string): void => {
      items.find((item) => item.textContent?.includes(name))?.click();
    };
    click('heavy.mmd'); // 遅い方を先に
    click('light.mmd'); // 速い方を後に（先に終わる）
  });

  const svg = page.locator('#svgHost svg.diagram-svg');
  await expect(svg).toContainText('OTHER_FILE_MARKER');
  expect(await page.evaluate(() => window.__mmdView.getFileName())).toBe('light.mmd');

  // 表示していない heavy.mmd を外部から書き換える
  await page.waitForTimeout(1_000);
  await app.write('sequenceDiagram\n    a->>b: HEAVY_WAS_EDITED\n', 'heavy.mmd');
  await pollNow(page);
  await page.waitForTimeout(500);

  // 監視対象は light.mmd のはずなので、表示は変わらない
  await expect(svg).toContainText('OTHER_FILE_MARKER');
  await expect(svg).not.toContainText('HEAVY_WAS_EDITED');
  expect(await page.evaluate(() => window.__mmdView.getFileName())).toBe('light.mmd');

  // 表示中のファイルの変更にはきちんと追従する
  await app.write('sequenceDiagram\n    a->>b: LIGHT_WAS_EDITED\n', 'light.mmd');
  await pollNow(page);
  await expect(svg).toContainText('LIGHT_WAS_EDITED');
});

test('フォルダに無いファイルをハッシュで指定しても開かない', async ({ page, app }) => {
  await openApp(page, app);
  const workspaceId = await page.evaluate(() => window.__mmdView.getWorkspaceId());

  await page.evaluate((id) => {
    location.hash = `#ws=${id}&file=../secrets.txt`;
  }, workspaceId);

  await expect(page.locator('#banner')).toContainText('このフォルダにありません');
  // 表示中のファイルは変わらない
  expect(await page.evaluate(() => window.__mmdView.getFileName())).toBe('diagram.mmd');
  await expect(page.locator('#svgHost svg.diagram-svg')).toContainText('Database');
});

test('ファイル名に HTML が入っていてもスクリプトにならない', async ({ page, startApp }) => {
  // ファイル名は利用者のローカルファイル由来なので、そのまま DOM に入れない
  const nasty = '<img src=x onerror=window.__pwned=1>.mmd';
  const app = await startApp({ fileName: nasty });
  await openApp(page, app);

  await expect(page.locator('.file-item__name')).toHaveText(nasty);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBe(
    undefined,
  );
  expect(await page.locator('#sidebar img').count()).toBe(0);

  // ショートカットの HTML にもそのまま埋め込まない
  await page.locator('#makeShortcut').click();
  await expect(page.locator('#banner')).toContainText('を作成しました');
  const html = (await app.readFile(`${nasty}.open.html`)) ?? '';
  expect(html).not.toContain('<img src=x');
  expect(html).toContain('&lt;img src=x');
});

test('ピン JSON が壊れていても開けて、退避コピーが残る', async ({ page, startApp }) => {
  const app = await startApp({ open: false });
  await app.write('{ これは JSON ではない', 'diagram.mmd.pins.json');
  await app.open();

  // 図は普通に表示され、ピンは空から始まる
  await expect(page.locator('#svgHost svg.diagram-svg')).toContainText('Database');
  await expect(page.locator('.bookmark')).toHaveCount(0);

  const files = await app.listFiles();
  expect(files.filter((name) => name.includes('.corrupt-'))).toHaveLength(1);
});

test('図のファイル自体はアプリから書き換えられない', async ({ page, app }) => {
  await openApp(page, app);
  const before = await app.readFile('diagram.mmd');

  await addPin(page, '保存してもソースは不変');
  await expect.poll(async () => (await app.readPins()).length).toBe(1);
  await page.locator('#makeShortcut').click();
  await expect(page.locator('#banner')).toContainText('を作成しました');

  expect(await app.readFile('diagram.mmd')).toBe(before);
});
