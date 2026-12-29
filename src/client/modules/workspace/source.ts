/**
 * 図ファイルの読み取りとハッシュ計算。
 *
 * - `.mmd` / `.mermaid` はファイル全体を Mermaid ソースとして扱う。
 * - `.md` / `.markdown` は先頭の ```mermaid コードブロックだけを取り出す。
 *   ハッシュも抽出後の内容に対して計算するため、図以外の文章を書き換えただけなら
 *   再描画もピンの警告も起きない。
 * - ハッシュは SHA-256 の先頭 16 バイト（32 桁）。
 *   サーバー版（Node の crypto）と同じ形式なので、既存の `*.pins.json` と互換がある。
 */
import { findMermaidBlocks, isMarkdownPath } from '../../../shared/mermaid-block.js';

/** 読み込みの上限（巨大ファイルでメモリを食い潰さないため）。 */
export const MAX_SOURCE_BYTES = 16 * 1024 * 1024;

/** 図として開ける拡張子。 */
const DIAGRAM_EXTENSIONS = /\.(mmd|mermaid|md|markdown)$/i;

/** Markdown から抽出した場合の付帯情報。 */
export interface MarkdownSourceInfo {
  blockCount: number;
  usedIndex: number;
}

export interface SourceSnapshot {
  source: string;
  hash: string;
  /** 読み取り時点のファイル更新時刻（変更検知に使う）。 */
  mtimeMs: number;
  size: number;
  markdown?: MarkdownSourceInfo;
}

export class SourceFileTooLargeError extends Error {
  constructor(readonly bytes: number) {
    super(`ファイルが大きすぎます (${bytes} bytes / 上限 ${MAX_SOURCE_BYTES} bytes)`);
    this.name = 'SourceFileTooLargeError';
  }
}

export class NoMermaidBlockError extends Error {
  constructor(readonly fileName: string) {
    super(`Markdown 内に mermaid のコードブロックが見つかりません: ${fileName}`);
    this.name = 'NoMermaidBlockError';
  }
}

/** 図として開けるファイル名か。 */
export function isDiagramFileName(name: string): boolean {
  return DIAGRAM_EXTENSIONS.test(name) && !name.endsWith('.pins.json');
}

/** `foo.mmd` に対するピン JSON のファイル名。 */
export function pinsNameFor(fileName: string): string {
  return `${fileName}.pins.json`;
}

/** Mermaid ソースのハッシュ（SHA-256 の先頭 16 バイト = 32 桁）。 */
export async function hashSource(source: string): Promise<string> {
  const bytes = new TextEncoder().encode(source);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest).slice(0, 16)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** ファイルを読み、Mermaid ソースとして使える形にして返す。 */
export async function readDiagramFile(handle: FileSystemFileHandle): Promise<SourceSnapshot> {
  const file = await handle.getFile();
  if (file.size > MAX_SOURCE_BYTES) {
    throw new SourceFileTooLargeError(file.size);
  }
  const raw = await file.text();
  const base = { mtimeMs: file.lastModified, size: file.size };

  if (!isMarkdownPath(handle.name)) {
    return { source: raw, hash: await hashSource(raw), ...base };
  }

  const blocks = findMermaidBlocks(raw);
  const first = blocks[0];
  if (!first) {
    throw new NoMermaidBlockError(handle.name);
  }
  return {
    source: first.source,
    hash: await hashSource(first.source),
    ...base,
    markdown: { blockCount: blocks.length, usedIndex: 0 },
  };
}
