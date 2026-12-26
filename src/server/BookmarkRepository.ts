/**
 * BookmarkRepository: ピン情報の JSON ファイルへの保存・読み込み。
 *
 * - 保存先は対象 Mermaid ファイルと同じディレクトリの `<target>.pins.json`
 * - 破損防止のため「一時ファイル + fsync + rename」でアトミックに置き換える
 * - 書き込みは直列化し、並行リクエストで rename が競合しないようにする
 */
import { constants } from 'node:fs';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { normalizePinFile, normalizePins } from '../shared/pin-schema.js';
import { PIN_FILE_VERSION, type PinFile } from '../shared/types.js';
import { pinsPathFor } from './source-file.js';

export interface BookmarkRepositoryOptions {
  /** 読み込み時に JSON が壊れていた場合、退避コピーを残すか（既定: true）。 */
  quarantineCorruptFiles?: boolean;
  /** 警告の出力先。 */
  logger?: Pick<Console, 'warn'>;
}

export class BookmarkRepository {
  readonly pinsPath: string;
  private readonly target: string;
  private readonly quarantine: boolean;
  private readonly logger: Pick<Console, 'warn'>;
  /** 書き込みの直列化キュー。 */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(targetPath: string, options: BookmarkRepositoryOptions = {}) {
    this.pinsPath = pinsPathFor(targetPath);
    this.target = path.basename(targetPath);
    this.quarantine = options.quarantineCorruptFiles !== false;
    this.logger = options.logger ?? console;
  }

  /**
   * ピンファイルを読み込む。
   * ファイルが無ければ空、壊れていれば退避したうえで空を返す（起動を妨げない）。
   */
  async load(): Promise<PinFile> {
    let raw: string;
    try {
      raw = await readFile(this.pinsPath, 'utf8');
    } catch (error) {
      if (isNotFound(error)) {
        return { version: PIN_FILE_VERSION, target: this.target, pins: [] };
      }
      throw error;
    }

    try {
      return normalizePinFile(JSON.parse(raw), this.target);
    } catch {
      await this.quarantineCorrupt(raw);
      return { version: PIN_FILE_VERSION, target: this.target, pins: [] };
    }
  }

  /** ピン一覧を保存する（全置換）。保存後の正規化済みデータを返す。 */
  async save(pins: unknown): Promise<PinFile> {
    const file: PinFile = {
      version: PIN_FILE_VERSION,
      target: this.target,
      pins: normalizePins(pins),
    };
    await this.enqueue(() => this.writeAtomic(file));
    return file;
  }

  /** ピンファイルを削除する（テスト用途）。 */
  async remove(): Promise<void> {
    await this.enqueue(async () => {
      try {
        await unlink(this.pinsPath);
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    // キューを止めないため、ここでは失敗を握りつぶして呼び出し元に伝播させる
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * 一時ファイルに書いて fsync し、rename で置き換える。
   * rename は同一ファイルシステム内で原子的なので、
   * 途中でプロセスが落ちても既存ファイルが半端な内容になることはない。
   */
  private async writeAtomic(file: PinFile): Promise<void> {
    const json = `${JSON.stringify(file, null, 2)}\n`;
    const dir = path.dirname(this.pinsPath);
    const tmpPath = path.join(
      dir,
      `.${path.basename(this.pinsPath)}.tmp-${process.pid}-${Date.now().toString(36)}`,
    );

    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(tmpPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      await handle.writeFile(json, 'utf8');
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(tmpPath, this.pinsPath);
      await syncDirectory(dir);
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await unlink(tmpPath).catch(() => undefined);
      throw error;
    }
  }

  private async quarantineCorrupt(raw: string): Promise<void> {
    if (!this.quarantine) {
      this.logger.warn(`[mmd-view] ピンファイルが壊れています: ${this.pinsPath}`);
      return;
    }
    const backupPath = `${this.pinsPath}.corrupt-${Date.now().toString(36)}`;
    try {
      await rename(this.pinsPath, backupPath);
      this.logger.warn(
        `[mmd-view] ピンファイルが壊れていたため退避しました: ${path.basename(backupPath)}`,
      );
    } catch {
      this.logger.warn(
        `[mmd-view] ピンファイルが壊れています（退避にも失敗）: ${this.pinsPath} (${raw.length} bytes)`,
      );
    }
  }
}

function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

/**
 * ディレクトリエントリを永続化する。
 * 対応していないプラットフォーム（Windows など）では失敗するため、失敗は無視する。
 */
async function syncDirectory(dir: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(dir, constants.O_RDONLY);
    await handle.sync();
  } catch {
    // ベストエフォート
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
