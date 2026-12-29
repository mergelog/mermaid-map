/**
 * @vitest-environment jsdom
 *
 * ファイル読み取り（Markdown からの抽出を含む）とハッシュの検証。
 */
import { describe, expect, it } from 'vitest';
import { asFile, FakeFileHandle } from './fake-fs.js';
import {
  hashSource,
  isDiagramFileName,
  NoMermaidBlockError,
  pinsNameFor,
  readDiagramFile,
  SourceFileTooLargeError,
  MAX_SOURCE_BYTES,
} from '../../src/client/modules/workspace/source.js';

const DIAGRAM = 'sequenceDiagram\n    A->>B: hello';

function fenced(diagram: string, note = '本文'): string {
  return ['# 設計', '', note, '', '```mermaid', diagram, '```', '', '以上。', ''].join('\n');
}

describe('isDiagramFileName', () => {
  it('図として開ける拡張子だけを受け付ける', () => {
    expect(isDiagramFileName('a.mmd')).toBe(true);
    expect(isDiagramFileName('a.mermaid')).toBe(true);
    expect(isDiagramFileName('a.md')).toBe(true);
    expect(isDiagramFileName('a.markdown')).toBe(true);
    expect(isDiagramFileName('a.txt')).toBe(false);
    expect(isDiagramFileName('a.mdx')).toBe(false);
  });

  it('ピン JSON 自体は一覧に出さない', () => {
    expect(isDiagramFileName('a.mmd.pins.json')).toBe(false);
  });
});

it('ピン JSON の名前は <ファイル名>.pins.json', () => {
  expect(pinsNameFor('authentication.mmd')).toBe('authentication.mmd.pins.json');
});

describe('hashSource', () => {
  it('SHA-256 の先頭 16 バイト（32 桁の 16 進）を返す', async () => {
    const hash = await hashSource('sequenceDiagram\n');
    expect(hash).toMatch(/^[0-9a-f]{32}$/);
  });

  it('同じ内容なら同じ、違えば違う', async () => {
    expect(await hashSource('a')).toBe(await hashSource('a'));
    expect(await hashSource('a')).not.toBe(await hashSource('b'));
  });

  it('サーバー版（Node の crypto）と同じ値になる', async () => {
    // Node: createHash('sha256').update(s).digest('hex').slice(0, 32)
    const { createHash } = await import('node:crypto');
    const expected = createHash('sha256').update(DIAGRAM, 'utf8').digest('hex').slice(0, 32);
    expect(await hashSource(DIAGRAM)).toBe(expected);
  });
});

describe('readDiagramFile', () => {
  it('.mmd はファイル全体をソースとして読む', async () => {
    const handle = new FakeFileHandle('flow.mmd', `${DIAGRAM}\n`);
    const snapshot = await readDiagramFile(asFile(handle));
    expect(snapshot.source).toBe(`${DIAGRAM}\n`);
    expect(snapshot.hash).toBe(await hashSource(`${DIAGRAM}\n`));
    expect(snapshot.markdown).toBeUndefined();
  });

  it('.md は先頭の mermaid ブロックだけを読む', async () => {
    const handle = new FakeFileHandle('design.md', fenced(DIAGRAM));
    const snapshot = await readDiagramFile(asFile(handle));
    expect(snapshot.source).toBe(DIAGRAM);
    expect(snapshot.markdown).toEqual({ blockCount: 1, usedIndex: 0 });
  });

  it('.md のハッシュは抽出後の内容で計算する（地の文の変更では変わらない）', async () => {
    const handle = new FakeFileHandle('design.md', fenced(DIAGRAM));
    const before = await readDiagramFile(asFile(handle));

    handle.setContent(fenced(DIAGRAM, 'あとから書き足した文章。'));
    const after = await readDiagramFile(asFile(handle));

    expect(after.hash).toBe(before.hash);
    expect(after.mtimeMs).toBeGreaterThan(before.mtimeMs);
  });

  it('.md 内の図を変えればハッシュは変わる', async () => {
    const handle = new FakeFileHandle('design.md', fenced(DIAGRAM));
    const before = await readDiagramFile(asFile(handle));

    handle.setContent(fenced('sequenceDiagram\n    A->>B: bye'));
    expect((await readDiagramFile(asFile(handle))).hash).not.toBe(before.hash);
  });

  it('複数ブロックがあれば先頭を使い、個数を返す', async () => {
    const handle = new FakeFileHandle(
      'multi.md',
      [
        '```mermaid',
        'sequenceDiagram',
        '    A->>B: 1',
        '```',
        '',
        '```mermaid',
        'sequenceDiagram',
        '    C->>D: 2',
        '```',
      ].join('\n'),
    );
    const snapshot = await readDiagramFile(asFile(handle));
    expect(snapshot.source).toContain('A->>B: 1');
    expect(snapshot.markdown).toEqual({ blockCount: 2, usedIndex: 0 });
  });

  it('mermaid ブロックの無い .md はエラー', async () => {
    const handle = new FakeFileHandle('plain.md', '# タイトル\n\n本文だけ。\n');
    await expect(readDiagramFile(asFile(handle))).rejects.toBeInstanceOf(NoMermaidBlockError);
  });

  it('上限を超えるファイルは読まない', async () => {
    const handle = new FakeFileHandle('big.mmd', 'x'.repeat(MAX_SOURCE_BYTES + 1));
    await expect(readDiagramFile(asFile(handle))).rejects.toBeInstanceOf(SourceFileTooLargeError);
  });
});
