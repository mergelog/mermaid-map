/** ピンの追加・編集・削除と、保存呼び出しのまとめ方の検証。 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BookmarkManager } from '../../src/client/modules/BookmarkManager.js';
import type { Pin } from '../../src/shared/types.js';

const DRAFT = {
  name: 'ログイン開始',
  memo: 'メモ',
  x: 100,
  y: 2000,
  viewBox: { x: 0, y: 1700, width: 800, height: 600 },
  view: { centerX: 400, centerY: 2000, scale: 1.5 },
  sourceHash: 'hash1',
};

function setup(options: { saveDebounceMs?: number } = {}) {
  const saved: Pin[][] = [];
  const save = vi.fn(async (pins: readonly Pin[]) => {
    saved.push([...pins]);
    return [...pins];
  });
  let counter = 0;
  const manager = new BookmarkManager({
    store: { save },
    saveDebounceMs: options.saveDebounceMs ?? 0,
    idFactory: () => `p-${++counter}`,
    now: () => new Date('2026-12-25T00:00:00.000Z'),
  });
  return { manager, save, saved };
}

beforeEach(() => {
  vi.useRealTimers();
});

describe('追加', () => {
  it('ピンを追加して一覧に反映される', async () => {
    const { manager, saved } = setup();
    const pin = manager.add(DRAFT);

    expect(pin.id).toBe('p-1');
    expect(pin.createdAt).toBe('2026-12-25T00:00:00.000Z');
    expect(pin.updatedAt).toBe(pin.createdAt);
    expect(manager.list()).toHaveLength(1);
    expect(manager.get('p-1')).toEqual(pin);

    await manager.flush();
    expect(saved.at(-1)).toHaveLength(1);
  });

  it('登録時の viewBox と視点をコピーして保持する（参照を共有しない）', () => {
    const { manager } = setup();
    const draft = { ...DRAFT, viewBox: { ...DRAFT.viewBox }, view: { ...DRAFT.view } };
    const pin = manager.add(draft);
    draft.view.scale = 99;
    draft.viewBox.x = 99;
    expect(pin.view.scale).toBe(1.5);
    expect(pin.viewBox.x).toBe(0);
  });
});

describe('編集', () => {
  it('名前とメモを更新し updatedAt が進む', () => {
    let now = new Date('2026-12-25T00:00:00.000Z');
    const manager = new BookmarkManager({
      store: { save: async (pins) => [...pins] },
      saveDebounceMs: 0,
      idFactory: () => 'p-1',
      now: () => now,
    });
    manager.add(DRAFT);
    now = new Date('2026-12-26T00:00:00.000Z');

    const updated = manager.update('p-1', { name: '認証完了', memo: '差し替え' });
    expect(updated?.name).toBe('認証完了');
    expect(updated?.memo).toBe('差し替え');
    expect(updated?.updatedAt).toBe('2026-12-26T00:00:00.000Z');
    expect(updated?.createdAt).toBe('2026-12-25T00:00:00.000Z');
    // 位置と視点は変わらない
    expect(updated?.x).toBe(DRAFT.x);
    expect(updated?.view.scale).toBe(DRAFT.view.scale);
  });

  it('存在しない ID では何も起きない', () => {
    const { manager } = setup();
    expect(manager.update('p-404', { name: 'x' })).toBeUndefined();
  });

  it('reanchor で位置・視点・ハッシュを現在値に差し替える', () => {
    const { manager } = setup();
    manager.add(DRAFT);
    const updated = manager.reanchor('p-1', {
      x: 55,
      y: 66,
      viewBox: { x: 1, y: 2, width: 3, height: 4 },
      view: { centerX: 7, centerY: 8, scale: 0.5 },
      sourceHash: 'hash2',
    });
    expect(updated).toMatchObject({ x: 55, y: 66, sourceHash: 'hash2' });
    expect(updated?.view).toEqual({ centerX: 7, centerY: 8, scale: 0.5 });
    expect(updated?.name).toBe(DRAFT.name);
  });
});

describe('削除', () => {
  it('削除すると一覧から消える', async () => {
    const { manager, saved } = setup();
    manager.add(DRAFT);
    manager.add({ ...DRAFT, name: '2 つめ' });

    expect(manager.remove('p-1')).toBe(true);
    expect(manager.list().map((pin) => pin.id)).toEqual(['p-2']);
    expect(manager.remove('p-1')).toBe(false);

    await manager.flush();
    expect(saved.at(-1)?.map((pin) => pin.id)).toEqual(['p-2']);
  });
});

describe('永続化', () => {
  it('連続操作は 1 回の保存にまとめられる', async () => {
    const { manager, save } = setup({ saveDebounceMs: 20 });
    manager.add(DRAFT);
    manager.add(DRAFT);
    manager.update('p-1', { name: 'x' });
    manager.remove('p-2');

    await manager.flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0]).toHaveLength(1);
  });

  it('保存に失敗してもメモリ上の状態は保持し、エラーを通知する', async () => {
    const onError = vi.fn();
    const manager = new BookmarkManager({
      store: { save: async () => { throw new Error('disk full'); } },
      saveDebounceMs: 0,
      onError,
      idFactory: () => 'p-1',
    });
    manager.add(DRAFT);
    await manager.flush();

    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0]![0].message).toBe('disk full');
    expect(manager.list()).toHaveLength(1);
  });

  it('hydrate では保存しない（読み込み直後の書き戻しを避ける）', async () => {
    const { manager, save } = setup();
    manager.hydrate([
      {
        id: 'p-9',
        name: '既存',
        memo: '',
        x: 0,
        y: 0,
        viewBox: { x: 0, y: 0, width: 1, height: 1 },
        view: { centerX: 0, centerY: 0, scale: 1 },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        sourceHash: 'h',
      },
    ]);
    await manager.flush();
    expect(save).not.toHaveBeenCalled();
    expect(manager.size).toBe(1);
  });
});

describe('変更通知', () => {
  it('追加・更新・削除で onChange が呼ばれる', () => {
    const onChange = vi.fn();
    const manager = new BookmarkManager({
      store: { save: async (pins) => [...pins] },
      saveDebounceMs: 0,
      onChange,
      idFactory: () => 'p-1',
    });
    manager.add(DRAFT);
    manager.update('p-1', { name: 'y' });
    manager.remove('p-1');
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(onChange.mock.calls.at(-1)![0]).toEqual([]);
  });
});
