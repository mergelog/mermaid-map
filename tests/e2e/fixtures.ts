/**
 * E2E 用の共通フィクスチャ。
 *
 * 本アプリはサーバーを持たず、ユーザーが選んだフォルダを
 * File System Access API 経由で読み書きする。
 * ネイティブのフォルダ選択ダイアログは自動操作できないため、
 * `showDirectoryPicker` を **OPFS（Origin Private File System）のディレクトリ**を返す
 * スタブに差し替える。
 *
 * OPFS のハンドルは本物の FileSystemDirectoryHandle / FileSystemFileHandle で、
 * 読み取り・書き込み・列挙・`lastModified` まで実物と同じ API が動く。
 * 違うのは「ユーザーの権限ダイアログが無い」ことだけで、
 * アプリ側はそこを `queryPermission` の有無で吸収している（permissions.ts 参照）。
 */
import { test as base, expect, type Page } from '@playwright/test';
import type { Pin } from '../../src/shared/types.js';

/** OPFS 内に作るテスト用フォルダ名。 */
const WORKSPACE_DIR = 'mmd-view-e2e';

/**
 * アプリの URL。
 *
 * 配信版は `vite preview`（`http://127.0.0.1:4173`）、
 * ローカル版は `file:///…/dist-local/mmd-view.html` を指す。
 * どちらで動かしてもスペックを共有できるよう、設定の baseURL をそのまま使う。
 */
export function appUrl(hash = ''): string {
  const url = base.info().project.use.baseURL;
  if (!url) throw new Error('baseURL が設定されていません');
  return `${url}${hash}`;
}

export const SIMPLE_DIAGRAM = `sequenceDiagram
    autonumber
    participant browser as Browser
    participant api as API Server
    participant db as Database
    browser->>api: POST /sessions
    api->>db: lookup user
    db-->>api: user record
    api-->>browser: 201 Created
    Note over browser,api: セッション確立
`;

export interface AppOptions {
  /** 最初に書き込む図のソース。 */
  source?: string;
  /** ファイル名。 */
  fileName?: string;
  /** フォルダに追加で置くファイル（ファイル名 → 内容）。 */
  extraFiles?: Record<string, string>;
  /** フォルダを開くところまで自動で進めるか（既定: true）。 */
  open?: boolean;
}

export interface AppFixture {
  /** 選択されるフォルダ名。 */
  dirName: string;
  /** 最初に開かれるファイル名。 */
  fileName: string;
  /** 対象ファイルを書き換える（外部エディタによる変更の再現）。 */
  write(source: string, name?: string): Promise<void>;
  /** ファイルを削除する。 */
  remove(name?: string): Promise<void>;
  /** 保存されたピン JSON を読む。 */
  readPins(name?: string): Promise<Pin[]>;
  /** ピン JSON を直接書く（復元の検証用）。 */
  writePins(pins: readonly Pin[], name?: string): Promise<void>;
  /** フォルダ内のファイル名一覧。 */
  listFiles(): Promise<string[]>;
  /** フォルダ内のファイルを読む（無ければ null）。 */
  readFile(name: string): Promise<string | null>;
  /** 「フォルダを開く」を押して初期描画まで待つ。 */
  open(): Promise<void>;
}

/** ブラウザ側に公開された読み取り専用フック。 */
export interface TestHooks {
  getState(): { centerX: number; centerY: number; scale: number };
  getViewBox(): { x: number; y: number; width: number; height: number };
  getContent(): { x: number; y: number; width: number; height: number };
  getFitScale(): number;
  getPins(): Pin[];
  getSourceHash(): string;
  getLabelsHidden(): boolean;
  getReadableScale(): number;
  getFileName(): string;
  /** 現在のフォルダに割り当てられた ID（ショートカットの #ws=）。 */
  getWorkspaceId(): string;
  clientToSvg(x: number, y: number): { x: number; y: number };
  svgToClient(x: number, y: number): { x: number; y: number };
  /** ファイル変更の確認を即時に 1 回走らせる（ポーリング待ちを省くため）。 */
  checkForChanges(): Promise<void>;
  /** 保存待ちのピンを書き切る。 */
  flushPins(): Promise<void>;
}

declare global {
  interface Window {
    __mmdView: TestHooks;
  }
}

/** フォルダに初期ファイルを書き込む（既存の中身は消す）。 */
async function seedWorkspace(page: Page, files: Record<string, string>): Promise<void> {
  await page.evaluate(
    async ([dirName, entries]) => {
      const root = await navigator.storage.getDirectory();
      const names: string[] = [];
      for await (const name of root.keys()) names.push(name);
      for (const name of names) await root.removeEntry(name, { recursive: true });

      const dir = await root.getDirectoryHandle(dirName as string, { create: true });
      for (const [name, content] of entries as [string, string][]) {
        const handle = await dir.getFileHandle(name, { create: true });
        const writable = await handle.createWritable();
        await writable.write(content);
        await writable.close();
      }
    },
    [WORKSPACE_DIR, Object.entries(files)] as const,
  );
}

async function writeFile(page: Page, name: string, content: string): Promise<void> {
  await page.evaluate(
    async ([dirName, fileName, text]) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(dirName, { create: true });
      const handle = await dir.getFileHandle(fileName, { create: true });
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
    },
    [WORKSPACE_DIR, name, content] as const,
  );
}

async function removeFile(page: Page, name: string): Promise<void> {
  await page.evaluate(
    async ([dirName, fileName]) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(dirName, { create: true });
      await dir.removeEntry(fileName).catch(() => undefined);
    },
    [WORKSPACE_DIR, name] as const,
  );
}

async function readFile(page: Page, name: string): Promise<string | null> {
  return page.evaluate(
    async ([dirName, fileName]) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(dirName, { create: true });
      try {
        const handle = await dir.getFileHandle(fileName);
        return await (await handle.getFile()).text();
      } catch {
        return null;
      }
    },
    [WORKSPACE_DIR, name] as const,
  );
}

async function listFiles(page: Page): Promise<string[]> {
  return page.evaluate(async (dirName) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(dirName, { create: true });
    const names: string[] = [];
    for await (const name of dir.keys()) names.push(name);
    return names.sort();
  }, WORKSPACE_DIR);
}

/** showDirectoryPicker を OPFS のフォルダを返すスタブに差し替える。 */
async function installPickerStub(page: Page): Promise<void> {
  await page.addInitScript((dirName) => {
    Object.defineProperty(window, 'showDirectoryPicker', {
      configurable: true,
      writable: true,
      value: async () => {
        const root = await navigator.storage.getDirectory();
        return root.getDirectoryHandle(dirName, { create: true });
      },
    });
  }, WORKSPACE_DIR);
}

async function startApp(page: Page, options: AppOptions = {}): Promise<AppFixture> {
  const fileName = options.fileName ?? 'diagram.mmd';
  const files: Record<string, string> = {
    [fileName]: options.source ?? SIMPLE_DIAGRAM,
    ...options.extraFiles,
  };

  await installPickerStub(page);
  await page.goto(appUrl());
  await page.waitForFunction(() => Boolean(window.__mmdView));
  await seedWorkspace(page, files);

  const app: AppFixture = {
    dirName: WORKSPACE_DIR,
    fileName,
    write: (source, name) => writeFile(page, name ?? fileName, source),
    remove: (name) => removeFile(page, name ?? fileName),
    listFiles: () => listFiles(page),
    readFile: (name) => readFile(page, name),
    readPins: async (name) => {
      const raw = await readFile(page, `${name ?? fileName}.pins.json`);
      if (!raw) return [];
      try {
        return (JSON.parse(raw) as { pins: Pin[] }).pins;
      } catch {
        return [];
      }
    },
    writePins: (pins, name) =>
      writeFile(
        page,
        `${name ?? fileName}.pins.json`,
        `${JSON.stringify({ version: 1, target: name ?? fileName, pins }, null, 2)}\n`,
      ),
    open: async () => {
      await page.locator('#openFolder').click();
      await waitForDiagram(page);
    },
  };

  if (options.open !== false) await app.open();
  return app;
}

export const test = base.extend<{
  app: AppFixture;
  startApp: (options?: AppOptions) => Promise<AppFixture>;
}>({
  // 既定のサンプルで開いた状態のアプリ
  app: async ({ page }, use) => {
    await use(await startApp(page));
  },
  // 任意の内容で開きたいテスト向け
  startApp: async ({ page }, use) => {
    await use((options) => startApp(page, options));
  },
});

export { expect };

/**
 * アプリを開いて初期描画まで待つ。
 * フィクスチャが既にフォルダを開いているため、ここでは描画の完了だけを待つ。
 */
export async function openApp(page: Page, _app: AppFixture): Promise<void> {
  await waitForDiagram(page);
}

/** 図が描画されるまで待つ。 */
export async function waitForDiagram(page: Page): Promise<void> {
  await page.waitForSelector('#svgHost svg.diagram-svg', { state: 'attached' });
  await page.waitForFunction(() => {
    const svg = document.querySelector('#svgHost svg');
    return Boolean(svg?.getAttribute('viewBox')) && Boolean(window.__mmdView);
  });
}

/** 変更検知を即座に走らせる（1 秒のポーリング待ちを省く）。 */
export async function pollNow(page: Page): Promise<void> {
  await page.evaluate(() => window.__mmdView.checkForChanges());
}

/** ビューポート上でドラッグする。 */
export async function dragViewport(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // 1 回で動かすとしきい値判定に引っかかるため、数回に分けて動かす
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 });
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(50);
}
