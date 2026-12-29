/** Markdown からの mermaid コードブロック抽出の検証。 */
import { describe, expect, it } from 'vitest';
import {
  findFirstMermaidBlock,
  findMermaidBlocks,
  isMarkdownPath,
} from '../../src/shared/mermaid-block.js';

const DIAGRAM = 'sequenceDiagram\n    A->>B: hello';

describe('isMarkdownPath', () => {
  it('.md / .markdown を Markdown として扱う', () => {
    expect(isMarkdownPath('/tmp/design.md')).toBe(true);
    expect(isMarkdownPath('/tmp/design.MD')).toBe(true);
    expect(isMarkdownPath('/tmp/design.markdown')).toBe(true);
  });

  it('.mmd / .mermaid は Markdown として扱わない', () => {
    expect(isMarkdownPath('/tmp/flow.mmd')).toBe(false);
    expect(isMarkdownPath('/tmp/flow.mermaid')).toBe(false);
    // 拡張子の一部として含むだけのものに反応しない
    expect(isMarkdownPath('/tmp/flow.mdx')).toBe(false);
    expect(isMarkdownPath('/tmp/md')).toBe(false);
  });
});

describe('findMermaidBlocks', () => {
  it('地の文に囲まれたブロックの中身だけを取り出す', () => {
    const markdown = ['# 設計メモ', '', '以下のとおり。', '', '```mermaid', DIAGRAM, '```', '', '以上。'].join(
      '\n',
    );
    const blocks = findMermaidBlocks(markdown);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.source).toBe(DIAGRAM);
    expect(blocks[0]?.info).toBe('mermaid');
  });

  it('mermaid 以外の言語のブロックは拾わない', () => {
    const markdown = ['```ts', 'const a = 1;', '```', '', '```mermaid', DIAGRAM, '```'].join('\n');
    const blocks = findMermaidBlocks(markdown);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.source).toBe(DIAGRAM);
  });

  it('コードブロックの中に書かれたフェンスを開始フェンスと誤認しない', () => {
    const markdown = ['````markdown', '```mermaid', 'これは例示なので図ではない', '```', '````', '', '```mermaid', DIAGRAM, '```'].join(
      '\n',
    );
    const blocks = findMermaidBlocks(markdown);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.source).toBe(DIAGRAM);
  });

  it('複数のブロックを出現順に返す', () => {
    const markdown = ['```mermaid', 'sequenceDiagram', '    A->>B: 1', '```', '', '```mermaid', 'sequenceDiagram', '    C->>D: 2', '```'].join(
      '\n',
    );
    const blocks = findMermaidBlocks(markdown);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.source).toContain('A->>B: 1');
    expect(blocks[1]?.source).toContain('C->>D: 2');
  });

  it('リスト内などのインデントされたブロックは分だけ字下げを戻す', () => {
    const markdown = ['- 手順:', '', '  ```mermaid', '  sequenceDiagram', '      A->>B: hello', '  ```'].join(
      '\n',
    );
    const blocks = findMermaidBlocks(markdown);
    expect(blocks[0]?.source).toBe('sequenceDiagram\n    A->>B: hello');
  });

  it('チルダのフェンスにも対応する', () => {
    const markdown = ['~~~mermaid', DIAGRAM, '~~~'].join('\n');
    expect(findMermaidBlocks(markdown)[0]?.source).toBe(DIAGRAM);
  });

  it('情報文字列に属性が付いていても mermaid として扱う', () => {
    const markdown = ['```mermaid title="ログイン"', DIAGRAM, '```'].join('\n');
    expect(findMermaidBlocks(markdown)[0]?.source).toBe(DIAGRAM);
  });

  it('閉じフェンスが無い場合は文末までを中身とする（編集途中のファイル）', () => {
    const markdown = ['# メモ', '', '```mermaid', DIAGRAM].join('\n');
    expect(findMermaidBlocks(markdown)[0]?.source).toBe(DIAGRAM);
  });

  it('CRLF のファイルでも行を正しく分割する', () => {
    const markdown = ['```mermaid', 'sequenceDiagram', '    A->>B: hello', '```'].join('\r\n');
    expect(findMermaidBlocks(markdown)[0]?.source).toBe('sequenceDiagram\n    A->>B: hello');
  });

  it('mermaid ブロックが無ければ空配列', () => {
    expect(findMermaidBlocks('# タイトル\n\n本文だけ。\n')).toEqual([]);
    expect(findFirstMermaidBlock('# タイトル\n')).toBeUndefined();
  });
});
