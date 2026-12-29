/**
 * @vitest-environment jsdom
 *
 * ピン JSON の保存・読み込み（フォルダ内の <ファイル名>.pins.json）の検証。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asDirectory, FakeDirectoryHandle } from './fake-fs.js';
import { BookmarkRepository } from '../../src/client/modules/workspace/BookmarkRepository.js';
import type { Pin } from '../../src/shared/types.js';

const TARGET = 'flow.mmd';
const PINS = 'flow.mmd.pins.json';

function makePin(overrides: Partial<Pin> = {}): Pin {
  return {
    id: 'p-1',
    name: 'ピン',
    memo: '',
    x: 10,
    y: 20,
    viewBox: { x: 0, y: 0, width: 800, height: 600 },
    view: { centerX: 400, centerY: 300, scale: 1 },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    sourceHash: 'h'.repeat(32),
    ...overrides,
  };
}

let dir: FakeDirectoryHandle;
let repository: BookmarkRepository;

beforeEach(() => {
  dir = new FakeDirectoryHandle();
  dir.put(TARGET, 'sequenceDiagram\n');
  repository = new BookmarkRepository(asDirectory(dir), TARGET, {
    logger: { warn: () => undefined },
  });
});

describe('load', () => {
  it('ファイルが無ければ空で返す', async () => {
    const file = await repository.load();
    expect(file).toEqual({ version: 1, target: TARGET, pins: [] });
  });

  it('保存済みのピンを読み込む', async () => {
    dir.put(PINS, JSON.stringify({ version: 1, target: TARGET, pins: [makePin()] }));
    const file = await repository.load();
    expect(file.pins).toHaveLength(1);
    expect(file.pins[0]?.name).toBe('ピン');
  });

  it('壊れた JSON は退避して空を返す（起動を妨げない）', async () => {
    dir.put(PINS, '{ これは JSON ではない');
    const file = await repository.load();
    expect(file.pins).toEqual([]);

    const quarantined = [...dir.files.keys()].filter((name) => name.includes('.corrupt-'));
    expect(quarantined).toHaveLength(1);
    expect(dir.files.get(quarantined[0] as string)?.content).toContain('これは JSON ではない');
  });

  it('ID を復元できない要素は取り除いて読み込む', async () => {
    dir.put(
      PINS,
      JSON.stringify({
        version: 1,
        target: TARGET,
        pins: [makePin(), { id: '' }, null, 42, 'pin', makePin({ id: 'p-1' })],
      }),
    );
    const file = await repository.load();
    // 有効なのは 1 件目だけ（ID 重複の 6 件目は先勝ちで除去される）
    expect(file.pins.map((pin) => pin.id)).toEqual(['p-1']);
  });
});

describe('save', () => {
  it('ピンを JSON として書き出し、読み戻せる', async () => {
    await repository.save([makePin({ name: '認証チェック' })]);

    const raw = dir.files.get(PINS)?.content ?? '';
    expect(JSON.parse(raw)).toMatchObject({ version: 1, target: TARGET });
    expect((await repository.load()).pins[0]?.name).toBe('認証チェック');
  });

  it('全置換である（前回のピンは残らない）', async () => {
    await repository.save([makePin({ id: 'p-1' }), makePin({ id: 'p-2' })]);
    await repository.save([makePin({ id: 'p-3' })]);

    const pins = (await repository.load()).pins;
    expect(pins.map((pin) => pin.id)).toEqual(['p-3']);
  });

  it('連続した保存でも順序が入れ替わらない', async () => {
    await Promise.all([
      repository.save([makePin({ id: 'a' })]),
      repository.save([makePin({ id: 'b' })]),
      repository.save([makePin({ id: 'c' })]),
    ]);
    expect((await repository.load()).pins.map((pin) => pin.id)).toEqual(['c']);
  });

  it('書き込みに失敗したら呼び出し元にエラーを伝える', async () => {
    vi.spyOn(dir, 'getFileHandle').mockRejectedValueOnce(new Error('書き込み禁止'));
    await expect(repository.save([makePin()])).rejects.toThrow('書き込み禁止');
  });

  it('図のファイル自体は書き換えない', async () => {
    await repository.save([makePin()]);
    expect(dir.files.get(TARGET)?.content).toBe('sequenceDiagram\n');
  });
});
