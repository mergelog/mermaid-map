/**
 * BookmarkRepository: ピン情報の JSON ファイルへの保存・読み込み（ブラウザ版）。
 *
 * - 保存先はユーザーが選んだディレクトリ内の `<target>.pins.json`
 * - 書き込みは `createWritable()` を使う。Chromium の実装は一時ファイルに書き出し、
 *   `close()` で対象ファイルへ置き換えるため、途中で中断しても
 *   既存ファイルが半端な内容になることはない（サーバー版の「一時ファイル + rename」と同等）。
 * - 書き込みは直列化し、連続保存で順序が入れ替わらないようにする。
 * - 壊れた JSON は退避コピーを残してから空として扱い、起動を妨げない。
 */
import { normalizePinFile, normalizePins } from '../../../shared/pin-schema.js';
import { PIN_FILE_VERSION, type Pin, type PinFile } from '../../../shared/types.js';
import { pinsNameFor } from './source.js';

export interface BookmarkRepositoryOptions {
  /** 壊れた JSON の退避コピーを作るか（既定: true）。 */
  quarantineCorruptFiles?: boolean;
  logger?: Pick<Console, 'warn'>;
}

export class BookmarkRepository {
  readonly pinsName: string;
  private readonly dir: FileSystemDirectoryHandle;
  private readonly target: string;
  private readonly quarantine: boolean;
  private readonly logger: Pick<Console, 'warn'>;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    dir: FileSystemDirectoryHandle,
    targetName: string,
    options: BookmarkRepositoryOptions = {},
  ) {
    this.dir = dir;
    this.target = targetName;
    this.pinsName = pinsNameFor(targetName);
    this.quarantine = options.quarantineCorruptFiles !== false;
    this.logger = options.logger ?? console;
  }

  /** ピンファイルを読み込む。無ければ空、壊れていれば退避して空を返す。 */
  async load(): Promise<PinFile> {
    let raw: string;
    try {
      const handle = await this.dir.getFileHandle(this.pinsName);
      raw = await (await handle.getFile()).text();
    } catch (error) {
      if (isNotFound(error)) return this.empty();
      throw error;
    }

    try {
      return normalizePinFile(JSON.parse(raw), this.target);
    } catch {
      await this.quarantineCorrupt(raw);
      return this.empty();
    }
  }

  /** ピン一覧を保存する（全置換）。保存後の正規化済みデータを返す。 */
  async save(pins: unknown): Promise<PinFile> {
    const file: PinFile = {
      version: PIN_FILE_VERSION,
      target: this.target,
      pins: normalizePins(pins),
    };
    await this.enqueue(() => this.writeJson(this.pinsName, file));
    return file;
  }

  private empty(): PinFile {
    return { version: PIN_FILE_VERSION, target: this.target, pins: [] };
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    // キューを止めないため、ここでは失敗を握りつぶして呼び出し元に伝播させる
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async writeJson(name: string, file: PinFile | { raw: string }): Promise<void> {
    const text = 'raw' in file ? file.raw : `${JSON.stringify(file, null, 2)}\n`;
    const handle = await this.dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(text);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
  }

  private async quarantineCorrupt(raw: string): Promise<void> {
    if (!this.quarantine) {
      this.logger.warn(`[mmd-view] ピンファイルが壊れています: ${this.pinsName}`);
      return;
    }
    const backupName = `${this.pinsName}.corrupt-${Date.now().toString(36)}`;
    try {
      await this.enqueue(() => this.writeJson(backupName, { raw }));
      this.logger.warn(`[mmd-view] ピンファイルが壊れていたため退避しました: ${backupName}`);
    } catch {
      this.logger.warn(
        `[mmd-view] ピンファイルが壊れています（退避にも失敗）: ${this.pinsName} (${raw.length} bytes)`,
      );
    }
  }
}

/** BookmarkManager に渡す保存処理。 */
export function pinStoreFor(repository: BookmarkRepository): {
  save(pins: readonly Pin[]): Promise<Pin[]>;
} {
  return { save: async (pins) => (await repository.save(pins)).pins };
}

function isNotFound(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'NotFoundError';
}
