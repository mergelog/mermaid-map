/**
 * E2E 用の共通フィクスチャ。
 *
 * 各テストはテンポラリディレクトリに Mermaid ファイルを用意し、
 * そこに対して CLI（dist/cli/index.js）を実際に起動する。
 * 本番と同じ経路（CLI → LocalServer → ブラウザ）を通して検証するため。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, type Page } from '@playwright/test';
import type { Pin, ViewState } from '../../src/shared/types.js';

const CLI_PATH = fileURLToPath(new URL('../../dist/cli/index.js', import.meta.url));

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

export interface AppFixture {
  url: string;
  dir: string;
  mmdPath: string;
  pinsPath: string;
  /** 対象ファイルを書き換える（ファイル監視の検証用）。 */
  write(source: string): Promise<void>;
  /** 対象ファイルを削除する。 */
  remove(): Promise<void>;
  /** 保存されたピン JSON を読む。 */
  readPins(): Promise<Pin[]>;
  /** ピン JSON を直接書く（再起動時の復元の検証用）。 */
  writePins(pins: readonly Pin[]): Promise<void>;
  /** CLI の標準出力・標準エラーの蓄積。 */
  output(): string;
}

/** ブラウザ側に公開された読み取り専用フック。 */
export interface TestHooks {
  getState(): ViewState;
  getViewBox(): { x: number; y: number; width: number; height: number };
  getContent(): { x: number; y: number; width: number; height: number };
  getFitScale(): number;
  getPins(): Pin[];
  getSourceHash(): string;
  getLabelsHidden(): boolean;
  getReadableScale(): number;
  clientToSvg(x: number, y: number): { x: number; y: number };
  svgToClient(x: number, y: number): { x: number; y: number };
}

declare global {
  interface Window {
    __mmdView: TestHooks;
  }
}

export interface AppOptions {
  /** 起動時に書き込む Mermaid ソース。 */
  source?: string;
  /** ファイル名。 */
  fileName?: string;
}

/** CLI を起動してアクセス可能になるまで待つ。 */
async function startApp(options: AppOptions = {}): Promise<{
  app: AppFixture;
  stop: () => Promise<void>;
}> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mmd-view-e2e-'));
  const fileName = options.fileName ?? 'diagram.mmd';
  const mmdPath = path.join(dir, fileName);
  await writeFile(mmdPath, options.source ?? SIMPLE_DIAGRAM, 'utf8');

  const child = spawn(process.execPath, [CLI_PATH, mmdPath, '--port', '0', '--no-open'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  const collect = (chunk: Buffer): void => {
    output += chunk.toString('utf8');
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);

  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`CLI の起動がタイムアウトしました:\n${output}`)),
      30_000,
    );
    const check = (): void => {
      const match = /URL\s+:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve(match[1] as string);
      }
    };
    child.stdout.on('data', check);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`CLI が終了しました (code=${code}):\n${output}`));
    });
  });

  const pinsPath = `${mmdPath}.pins.json`;
  const app: AppFixture = {
    url,
    dir,
    mmdPath,
    pinsPath,
    write: (source) => writeFile(mmdPath, source, 'utf8'),
    remove: () => rm(mmdPath, { force: true }),
    readPins: async () => {
      try {
        return JSON.parse(await readFile(pinsPath, 'utf8')).pins as Pin[];
      } catch {
        return [];
      }
    },
    writePins: (pins) =>
      writeFile(
        pinsPath,
        `${JSON.stringify({ version: 1, target: fileName, pins }, null, 2)}\n`,
        'utf8',
      ),
    output: () => output,
  };

  const stop = async (): Promise<void> => {
    if (!child.killed) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        child.once('exit', resolve);
        setTimeout(resolve, 3000);
      });
    }
    await rm(dir, { recursive: true, force: true });
  };

  return { app, stop };
}

export const test = base.extend<{
  app: AppFixture;
  startApp: (options?: AppOptions) => Promise<AppFixture>;
}>({
  // 既定のサンプルで起動したアプリ
  app: async ({}, use) => {
    const { app, stop } = await startApp();
    await use(app);
    await stop();
  },
  // 任意のソースで起動したいテスト向け
  startApp: async ({}, use) => {
    const stoppers: Array<() => Promise<void>> = [];
    await use(async (options) => {
      const { app, stop } = await startApp(options);
      stoppers.push(stop);
      return app;
    });
    for (const stop of stoppers) await stop();
  },
});

export { expect } from '@playwright/test';

/** 図が描画されるまで待つ。 */
export async function waitForDiagram(page: Page): Promise<void> {
  await page.waitForSelector('#svgHost svg.diagram-svg', { state: 'attached' });
  await page.waitForFunction(() => {
    const svg = document.querySelector('#svgHost svg');
    return Boolean(svg?.getAttribute('viewBox')) && Boolean(window.__mmdView);
  });
}

/** アプリを開いて初期描画まで待つ。 */
export async function openApp(page: Page, app: AppFixture): Promise<void> {
  await page.goto(app.url);
  await waitForDiagram(page);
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
