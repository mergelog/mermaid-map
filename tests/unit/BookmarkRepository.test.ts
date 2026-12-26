/** JSON ファイルへの永続化と復元、破損ファイルの扱いの検証。 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookmarkRepository } from '../../src/server/BookmarkRepository.js';
import { createTempDir } from './helpers.js';
import type { Pin } from '../../src/shared/types.js';

let dir: string;
let cleanup: () => Promise<void>;
let targetPath: string;

function makePin(id: string, overrides: Partial<Pin> = {}): Pin {
  return {
    id,
    name: `ピン ${id}`,
    memo: '',
    x: 10,
    y: 20,
    viewBox: { x: 0, y: 0, width: 800, height: 600 },
    view: { centerX: 400, centerY: 300, scale: 1 },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    sourceHash: 'hash1',
    ...overrides,
  };
}

beforeEach(async () => {
  ({ dir, cleanup } = await createTempDir('mmd-view-repo-'));
  targetPath = path.join(dir, 'authentication.mmd');
  await writeFile(targetPath, 'sequenceDiagram\n', 'utf8');
});

afterEach(async () => {
  await cleanup();
});

describe('保存先', () => {
  it('<target>.pins.json になる', () => {
    const repo = new BookmarkRepository(targetPath);
    expect(repo.pinsPath).toBe(path.join(dir, 'authentication.mmd.pins.json'));
  });
});

describe('load / save', () => {
  it('ファイルが無ければ空で返る', async () => {
    const repo = new BookmarkRepository(targetPath);
    await expect(repo.load()).resolves.toEqual({
      version: 1,
      target: 'authentication.mmd',
      pins: [],
    });
  });

  it('保存して読み直すと内容が一致する（再起動時の復元）', async () => {
    const repo = new BookmarkRepository(targetPath);
    const pins = [makePin('p-1'), makePin('p-2', { name: '認証完了', memo: 'ここ重要' })];
    await repo.save(pins);

    const reopened = new BookmarkRepository(targetPath);
    const loaded = await reopened.load();
    expect(loaded.pins).toEqual(pins);
    expect(loaded.target).toBe('authentication.mmd');
  });

  it('Mermaid ファイル本体は変更しない', async () => {
    const before = await readFile(targetPath, 'utf8');
    const repo = new BookmarkRepository(targetPath);
    await repo.save([makePin('p-1')]);
    await expect(readFile(targetPath, 'utf8')).resolves.toBe(before);
  });

  it('不正なピンは保存前に除去される', async () => {
    const repo = new BookmarkRepository(targetPath);
    const saved = await repo.save([makePin('p-1'), { id: '???' }, null, 'x']);
    expect(saved.pins.map((pin) => pin.id)).toEqual(['p-1']);
  });

  it('読みやすい整形済み JSON で書き出す', async () => {
    const repo = new BookmarkRepository(targetPath);
    await repo.save([makePin('p-1')]);
    const raw = await readFile(repo.pinsPath, 'utf8');
    expect(raw.endsWith('\n')).toBe(true);
    expect(raw).toContain('\n  "version": 1');
    expect(() => JSON.parse(raw)).not.toThrow();
  });
});

describe('アトミック書き込み', () => {
  it('一時ファイルを残さない', async () => {
    const repo = new BookmarkRepository(targetPath);
    await repo.save([makePin('p-1')]);
    const entries = await readdir(dir);
    expect(entries.filter((name) => name.includes('.tmp-'))).toEqual([]);
    expect(entries.sort()).toEqual(['authentication.mmd', 'authentication.mmd.pins.json']);
  });

  it('並行保存しても JSON が壊れない（直列化）', async () => {
    const repo = new BookmarkRepository(targetPath);
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        repo.save(Array.from({ length: index + 1 }, (_, i) => makePin(`p-${i}`))),
      ),
    );
    const raw = await readFile(repo.pinsPath, 'utf8');
    expect(() => JSON.parse(raw)).not.toThrow();
    expect(JSON.parse(raw).pins).toHaveLength(20);
  });
});

describe('破損ファイル', () => {
  it('壊れた JSON は退避して空で起動できる', async () => {
    const repo = new BookmarkRepository(targetPath, { logger: { warn: vi.fn() } });
    await writeFile(repo.pinsPath, '{ "pins": [ broken', 'utf8');

    const loaded = await repo.load();
    expect(loaded.pins).toEqual([]);

    const entries = await readdir(dir);
    expect(entries.some((name) => name.includes('.corrupt-'))).toBe(true);
    // 退避により元ファイルは消えているので、次の保存で作り直される
    await repo.save([makePin('p-1')]);
    await expect(repo.load()).resolves.toMatchObject({ pins: [expect.objectContaining({ id: 'p-1' })] });
  });

  it('スキーマが違っても落ちない', async () => {
    const repo = new BookmarkRepository(targetPath);
    await writeFile(repo.pinsPath, JSON.stringify({ version: 'x', pins: { a: 1 } }), 'utf8');
    await expect(repo.load()).resolves.toEqual({
      version: 1,
      target: 'authentication.mmd',
      pins: [],
    });
  });
});
