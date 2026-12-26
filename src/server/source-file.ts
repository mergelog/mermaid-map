/**
 * 対象 Mermaid ファイルの読み取りとハッシュ計算。
 *
 * 本アプリケーションは Mermaid ファイル本体を書き換えない（読み取り専用）。
 */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

/** ファイル読み込みの上限（巨大ファイル読み込みによるメモリ枯渇を避ける）。 */
export const MAX_SOURCE_BYTES = 16 * 1024 * 1024;

export interface SourceSnapshot {
  source: string;
  hash: string;
  mtimeMs: number;
}

/** Mermaid ソースのハッシュ（SHA-256 の先頭 16 バイト = 32 桁）。 */
export function hashSource(source: string): string {
  return createHash('sha256').update(source, 'utf8').digest('hex').slice(0, 32);
}

export class SourceFileTooLargeError extends Error {
  constructor(readonly bytes: number) {
    super(`Mermaid ファイルが大きすぎます (${bytes} bytes / 上限 ${MAX_SOURCE_BYTES} bytes)`);
    this.name = 'SourceFileTooLargeError';
  }
}

/**
 * 対象ファイルを読み込む。
 * 起動時に確定した 1 本のパスしか読まないため、パストラバーサルの余地はない。
 */
export async function readSource(targetPath: string): Promise<SourceSnapshot> {
  const info = await stat(targetPath);
  if (!info.isFile()) {
    throw new Error(`ファイルではありません: ${targetPath}`);
  }
  if (info.size > MAX_SOURCE_BYTES) {
    throw new SourceFileTooLargeError(info.size);
  }
  const source = await readFile(targetPath, 'utf8');
  return { source, hash: hashSource(source), mtimeMs: info.mtimeMs };
}

/** `foo.mmd` に対する `foo.mmd.pins.json` のパス。 */
export function pinsPathFor(targetPath: string): string {
  return `${targetPath}.pins.json`;
}

export function describeTarget(targetPath: string): { name: string; pinsName: string } {
  return {
    name: path.basename(targetPath),
    pinsName: path.basename(pinsPathFor(targetPath)),
  };
}
