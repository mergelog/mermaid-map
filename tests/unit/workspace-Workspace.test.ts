/**
 * @vitest-environment jsdom
 *
 * フォルダ単位の操作（一覧・ハンドル取得・権限・ドロップ）の検証。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asDirectory, asFile, FakeDirectoryHandle, FakeFileHandle } from './fake-fs.js';
import { Workspace } from '../../src/client/modules/workspace/Workspace.js';
import {
  ensurePermission,
  hasPermission,
  isFileSystemAccessSupported,
} from '../../src/client/modules/workspace/permissions.js';

let dir: FakeDirectoryHandle;
let workspace: Workspace;

beforeEach(() => {
  dir = new FakeDirectoryHandle('diagrams');
  dir.put('b.mmd', 'sequenceDiagram\n');
  dir.put('a.md', '```mermaid\nsequenceDiagram\n```\n');
  dir.put('notes.txt', 'ただのメモ');
  dir.put('b.mmd.pins.json', '{"version":1,"target":"b.mmd","pins":[]}');
  workspace = new Workspace(asDirectory(dir));
});

describe('listDiagrams', () => {
  it('図として開けるファイルだけを名前順に返す', async () => {
    expect(await workspace.listDiagrams()).toEqual(['a.md', 'b.mmd']);
  });

  it('ピン JSON やテキストファイルは含めない', async () => {
    const files = await workspace.listDiagrams();
    expect(files).not.toContain('notes.txt');
    expect(files).not.toContain('b.mmd.pins.json');
  });
});

it('ファイル名からハンドルを取得できる', async () => {
  const handle = await workspace.getFileHandle('b.mmd');
  expect(handle.name).toBe('b.mmd');
});

it('ピンのリポジトリは <ファイル名>.pins.json を指す', () => {
  expect(workspace.repositoryFor('b.mmd').pinsName).toBe('b.mmd.pins.json');
});

it('同じ実体のファイルをフォルダ内から名前で特定できる', async () => {
  const handle = await workspace.getFileHandle('a.md');
  expect(await workspace.findEntryName(handle)).toBe('a.md');

  const stranger = new FakeFileHandle('よそのファイル.mmd', '');
  expect(await workspace.findEntryName(asFile(stranger))).toBeUndefined();
});

describe('権限', () => {
  it('queryPermission が無い実装（OPFS など）は許可済みとして扱う', async () => {
    expect(await hasPermission(asDirectory(dir))).toBe(true);
    expect(await ensurePermission(asDirectory(dir))).toBe(true);
  });

  it('granted ならダイアログを出さない', async () => {
    const query = vi.fn().mockResolvedValue('granted');
    const request = vi.fn();
    const handle = { queryPermission: query, requestPermission: request } as unknown as FileSystemHandle;

    expect(await ensurePermission(handle, 'readwrite')).toBe(true);
    expect(query).toHaveBeenCalledWith({ mode: 'readwrite' });
    expect(request).not.toHaveBeenCalled();
  });

  it('prompt なら要求し、その結果を返す', async () => {
    const handle = {
      queryPermission: vi.fn().mockResolvedValue('prompt'),
      requestPermission: vi.fn().mockResolvedValue('denied'),
    } as unknown as FileSystemHandle;

    expect(await ensurePermission(handle)).toBe(false);
    expect(handle.requestPermission).toHaveBeenCalled();
  });
});

describe('pick', () => {
  it('キャンセル（AbortError）は undefined を返す', async () => {
    vi.stubGlobal(
      'showDirectoryPicker',
      vi.fn().mockRejectedValue(new DOMException('aborted', 'AbortError')),
    );
    await expect(Workspace.pick()).resolves.toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('未対応ブラウザでは分かるエラーになる', async () => {
    const original = window.showDirectoryPicker;
    Reflect.deleteProperty(window, 'showDirectoryPicker');
    expect(isFileSystemAccessSupported()).toBe(false);
    await expect(Workspace.pick()).rejects.toThrow('対応していません');
    if (original) window.showDirectoryPicker = original;
  });
});

describe('fromDataTransfer', () => {
  function transferOf(handles: unknown[]): DataTransfer {
    return {
      items: handles.map((handle) => ({
        kind: 'file',
        getAsFileSystemHandle: async () => handle,
      })),
    } as unknown as DataTransfer;
  }

  it('フォルダのドロップを受け取る', async () => {
    const dropped = await Workspace.fromDataTransfer(transferOf([dir]));
    expect(dropped).toEqual({ kind: 'directory', dir });
  });

  it('図ファイルのドロップを受け取る', async () => {
    const file = new FakeFileHandle('flow.mmd', '');
    const dropped = await Workspace.fromDataTransfer(transferOf([file]));
    expect(dropped).toEqual({ kind: 'file', file });
  });

  it('図ではないファイルは無視する', async () => {
    const file = new FakeFileHandle('photo.png', '');
    expect(await Workspace.fromDataTransfer(transferOf([file]))).toBeUndefined();
  });

  it('複数ドロップされたら最初に使えるものを採用する', async () => {
    const png = new FakeFileHandle('photo.png', '');
    const mmd = new FakeFileHandle('flow.mmd', '');
    const dropped = await Workspace.fromDataTransfer(transferOf([png, mmd]));
    expect(dropped).toEqual({ kind: 'file', file: mmd });
  });
});
