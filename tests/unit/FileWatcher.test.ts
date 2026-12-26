/** ファイル変更監視（デバウンス・内容変化判定・削除再作成）の検証。 */
import { rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDir } from './helpers.js';
import { FileWatcher } from '../../src/server/FileWatcher.js';
import { hashSource } from '../../src/server/source-file.js';
import type { SourceSnapshot } from '../../src/server/source-file.js';

let dir: string;
let cleanup: () => Promise<void>;
let targetPath: string;
let watcher: FileWatcher | undefined;

const SOURCE_A = 'sequenceDiagram\n  A->>B: one\n';
const SOURCE_B = 'sequenceDiagram\n  A->>B: two\n';

/** 条件が満たされるまで待つ（ファイル監視はタイミングに幅があるため）。 */
async function waitFor<T>(probe: () => T | undefined, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('タイムアウト: 条件が満たされませんでした');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

beforeEach(async () => {
  ({ dir, cleanup } = await createTempDir('mmd-view-watch-'));
  targetPath = path.join(dir, 'diagram.mmd');
  await writeFile(targetPath, SOURCE_A, 'utf8');
});

afterEach(async () => {
  await watcher?.stop();
  watcher = undefined;
  await cleanup();
});

function start(options: { debounceMs?: number } = {}): SourceSnapshot[] {
  const events: SourceSnapshot[] = [];
  watcher = new FileWatcher({
    targetPath,
    debounceMs: options.debounceMs ?? 40,
    stabilityThresholdMs: 40,
  });
  watcher.setKnownHash(hashSource(SOURCE_A));
  watcher.on('change', (snapshot) => events.push(snapshot));
  watcher.start();
  return events;
}

describe('変更検知', () => {
  it('内容が変わると change が発火する', async () => {
    const events = start();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await writeFile(targetPath, SOURCE_B, 'utf8');

    const snapshot = await waitFor(() => events[0]);
    expect(snapshot.source).toBe(SOURCE_B);
    expect(snapshot.hash).toBe(hashSource(SOURCE_B));
    expect(snapshot.mtimeMs).toBeGreaterThan(0);
  });

  it('内容が同じ保存では発火しない（ハッシュ比較）', async () => {
    const events = start();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await writeFile(targetPath, SOURCE_A, 'utf8');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(events).toHaveLength(0);
  });

  it('連続した変更は 1 回にまとめられる', async () => {
    const events = start({ debounceMs: 120 });
    await new Promise((resolve) => setTimeout(resolve, 200));

    for (let i = 0; i < 5; i += 1) {
      await writeFile(targetPath, `${SOURCE_B}  A->>B: ${i}\n`, 'utf8');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    await waitFor(() => (events.length > 0 ? events.length : undefined));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(events).toHaveLength(1);
    expect(events[0]!.source).toContain('A->>B: 4');
  });
});

describe('削除と再作成', () => {
  it('一時ファイル + rename による置き換えを検知する', async () => {
    const events = start();
    await new Promise((resolve) => setTimeout(resolve, 200));

    const tmp = path.join(dir, 'diagram.mmd.tmp');
    await writeFile(tmp, SOURCE_B, 'utf8');
    await rename(tmp, targetPath);

    const snapshot = await waitFor(() => events[0]);
    expect(snapshot.source).toBe(SOURCE_B);
  });

  it('削除後に再作成されても追従する', async () => {
    const events = start();
    await new Promise((resolve) => setTimeout(resolve, 200));

    await rm(targetPath);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await writeFile(targetPath, SOURCE_B, 'utf8');

    const snapshot = await waitFor(() => events.find((event) => event.source === SOURCE_B));
    expect(snapshot.hash).toBe(hashSource(SOURCE_B));
  });

  it('削除されたままなら missing を通知する', async () => {
    const missing: boolean[] = [];
    watcher = new FileWatcher({ targetPath, debounceMs: 40, stabilityThresholdMs: 40 });
    watcher.setKnownHash(hashSource(SOURCE_A));
    watcher.on('missing', () => missing.push(true));
    watcher.start();

    await new Promise((resolve) => setTimeout(resolve, 200));
    await rm(targetPath);

    await waitFor(() => (missing.length > 0 ? missing.length : undefined));
    expect(missing.length).toBeGreaterThan(0);
  });
});

describe('停止', () => {
  it('stop 後は通知されない', async () => {
    const events = start();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await watcher!.stop();
    watcher = undefined;

    await writeFile(targetPath, SOURCE_B, 'utf8');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(events).toHaveLength(0);
  });
});
