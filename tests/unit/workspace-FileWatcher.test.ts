/**
 * @vitest-environment jsdom
 *
 * ファイル変更監視（ポーリング）の検証。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { asFile, FakeFileHandle } from './fake-fs.js';
import { FileWatcher } from '../../src/client/modules/workspace/FileWatcher.js';
import { readDiagramFile, type SourceSnapshot } from '../../src/client/modules/workspace/source.js';

const DIAGRAM = 'sequenceDiagram\n    A->>B: hello\n';
const CHANGED = 'sequenceDiagram\n    A->>B: bye\n';

let handle: FakeFileHandle;
let snapshot: SourceSnapshot;
let changes: SourceSnapshot[];
let missing: number;
let errors: Error[];
let watcher: FileWatcher;

beforeEach(async () => {
  handle = new FakeFileHandle('flow.mmd', DIAGRAM, 1_000);
  snapshot = await readDiagramFile(asFile(handle));
  changes = [];
  missing = 0;
  errors = [];
  watcher = new FileWatcher({
    intervalMs: 10,
    onChange: (next) => changes.push(next),
    onMissing: () => {
      missing += 1;
    },
    onError: (error) => errors.push(error),
  });
});

afterEach(() => {
  watcher.stop();
});

it('内容が変わると onChange が呼ばれる', async () => {
  watcher.watch(asFile(handle), snapshot);

  handle.setContent(CHANGED);
  await watcher.check();

  expect(changes).toHaveLength(1);
  expect(changes[0]?.source).toBe(CHANGED);
  expect(changes[0]?.hash).not.toBe(snapshot.hash);
});

it('内容が変わらない保存では onChange を呼ばない', async () => {
  watcher.watch(asFile(handle), snapshot);

  // タイムスタンプだけ進む（エディタの「保存」で内容は同じ）
  handle.setContent(DIAGRAM);
  await watcher.check();

  expect(changes).toEqual([]);
});

it('何も起きていなければ読みにいかない', async () => {
  watcher.watch(asFile(handle), snapshot);
  const getFile = vi.spyOn(handle, 'getFile');

  await watcher.check();

  // lastModified / size が同じなら中身は読まない
  expect(getFile).toHaveBeenCalledTimes(1);
  expect(changes).toEqual([]);
});

it('連続した変更では最後の内容だけが届く', async () => {
  watcher.watch(asFile(handle), snapshot);

  handle.setContent('sequenceDiagram\n    A->>B: 1\n');
  handle.setContent('sequenceDiagram\n    A->>B: 2\n');
  handle.setContent('sequenceDiagram\n    A->>B: 3\n');
  await watcher.check();

  expect(changes).toHaveLength(1);
  expect(changes[0]?.source).toContain('A->>B: 3');
});

it('ファイルが消えたら missing を 1 度だけ通知し、監視は続ける', async () => {
  watcher.watch(asFile(handle), snapshot);
  vi.spyOn(handle, 'getFile').mockRejectedValue(new DOMException('gone', 'NotFoundError'));

  await watcher.check();
  await watcher.check();
  expect(missing).toBe(1);
  expect(changes).toEqual([]);

  // 作り直されたら追従する
  vi.spyOn(handle, 'getFile').mockRestore();
  handle.setContent(CHANGED);
  await watcher.check();
  expect(changes).toHaveLength(1);
});

it('mermaid ブロックが消えた .md はエラーとして通知し、再描画はしない', async () => {
  const markdown = new FakeFileHandle('design.md', '```mermaid\n' + DIAGRAM + '```\n', 1_000);
  const first = await readDiagramFile(asFile(markdown));
  watcher.watch(asFile(markdown), first);

  markdown.setContent('# 図を消してしまった\n');
  await watcher.check();

  expect(changes).toEqual([]);
  expect(errors).toHaveLength(1);
  expect(errors[0]?.name).toBe('NoMermaidBlockError');
});

it('読み取り中に stop() されたら、古い結果は届けない', async () => {
  watcher.watch(asFile(handle), snapshot);
  handle.setContent(CHANGED);

  // getFile を止めて「読み取り中」を作る
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const real = handle.getFile.bind(handle);
  vi.spyOn(handle, 'getFile').mockImplementation(async () => {
    await gate;
    return real();
  });

  const pending = watcher.check();
  watcher.stop();
  release();
  await pending;

  expect(changes).toEqual([]);
});

it('読み取り中に別のファイルへ切り替わったら、古い結果は届けない', async () => {
  watcher.watch(asFile(handle), snapshot);
  handle.setContent(CHANGED);

  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const real = handle.getFile.bind(handle);
  vi.spyOn(handle, 'getFile').mockImplementation(async () => {
    await gate;
    return real();
  });

  const pending = watcher.check();

  // 読み取り中にユーザーが別のファイルを開いた
  const other = new FakeFileHandle('other.mmd', 'sequenceDiagram\n    C->>D: other\n', 5_000);
  const otherSnapshot = await readDiagramFile(asFile(other));
  watcher.watch(asFile(other), otherSnapshot);

  release();
  await pending;

  // 切り替え前のファイルの内容が流れ込まない
  expect(changes).toEqual([]);
});

it('stop() でポーリングもイベント購読も止まる', async () => {
  const removeListener = vi.spyOn(document, 'removeEventListener');
  watcher.watch(asFile(handle), snapshot);
  watcher.stop();

  handle.setContent(CHANGED);
  await watcher.check();

  expect(changes).toEqual([]);
  expect(removeListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
});

it('一定間隔で自動的に確認する', async () => {
  // 偽タイマーは使わない。check() の中では Web Crypto のハッシュ計算と
  // Blob の読み取りという、偽タイマーでは消化できない非同期処理が走るため、
  // タイマーを進めただけでは完了を待ち切れず不安定になる（CI で実際に落ちた）。
  // 実タイマーの短い間隔（beforeEach で 10ms）で動かし、結果が届くまで待つ。
  watcher.watch(asFile(handle), snapshot);
  handle.setContent(CHANGED);

  await expect.poll(() => changes.length, { timeout: 5_000, interval: 10 }).toBe(1);
  expect(changes[0]?.source).toBe(CHANGED);
});
