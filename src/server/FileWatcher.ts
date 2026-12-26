/**
 * FileWatcher: 対象 Mermaid ファイルの変更監視。
 *
 * chokidar の `atomic` / `awaitWriteFinish` でエディタの「一時ファイル + rename」保存や
 * 分割書き込みを吸収したうえで、さらに自前でデバウンスし、
 * 連続した変更イベントを 1 回の通知にまとめる。
 *
 * 内容が変わっていない保存（タイムスタンプだけの更新など）はハッシュ比較で捨てる。
 */
import { EventEmitter } from 'node:events';
import { watch, type FSWatcher } from 'chokidar';
import { readSource, type SourceSnapshot } from './source-file.js';

export interface FileWatcherOptions {
  targetPath: string;
  /** 変更イベントをまとめる時間（ms）。 */
  debounceMs?: number;
  /** 書き込み完了を待つ時間（ms）。 */
  stabilityThresholdMs?: number;
  logger?: Pick<Console, 'warn'>;
}

export interface FileWatcherEvents {
  change: [SourceSnapshot];
  missing: [];
  error: [Error];
}

export class FileWatcher extends EventEmitter<FileWatcherEvents> {
  private watcher: FSWatcher | undefined;
  private timer: NodeJS.Timeout | undefined;
  private lastHash: string | undefined;
  private readonly options: Required<Omit<FileWatcherOptions, 'logger'>> & {
    logger: Pick<Console, 'warn'>;
  };

  constructor(options: FileWatcherOptions) {
    super();
    this.options = {
      targetPath: options.targetPath,
      debounceMs: options.debounceMs ?? 120,
      stabilityThresholdMs: options.stabilityThresholdMs ?? 120,
      logger: options.logger ?? console,
    };
  }

  /** 現在把握しているソースのハッシュ（重複通知の抑制に使う）。 */
  get currentHash(): string | undefined {
    return this.lastHash;
  }

  /** 既知のハッシュを外部から設定する（初回読み込み直後に同期するため）。 */
  setKnownHash(hash: string | undefined): void {
    this.lastHash = hash;
  }

  start(): void {
    if (this.watcher) return;
    const { targetPath, stabilityThresholdMs } = this.options;

    // 対象ファイルだけを watch する。chokidar は与えられたパスの親ディレクトリを
    // 監視し続けるため、ファイルが一時的に削除・再作成されても追従できる。
    this.watcher = watch(targetPath, {
      ignoreInitial: true,
      // unlink + add を 1 回の change にまとめる（エディタの原子的保存対策）
      atomic: Math.max(100, stabilityThresholdMs),
      awaitWriteFinish: {
        stabilityThreshold: stabilityThresholdMs,
        pollInterval: Math.max(20, Math.floor(stabilityThresholdMs / 4)),
      },
    });

    this.watcher.on('add', () => this.schedule());
    this.watcher.on('change', () => this.schedule());
    this.watcher.on('unlink', () => this.scheduleMissing());
    this.watcher.on('error', (error) => {
      this.emit('error', error instanceof Error ? error : new Error(String(error)));
    });
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const watcher = this.watcher;
    this.watcher = undefined;
    this.removeAllListeners();
    await watcher?.close();
  }

  /** デバウンスして再読み込みする。 */
  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.reload();
    }, this.options.debounceMs);
    this.timer.unref?.();
  }

  /**
   * 削除は「rename による置き換えの途中」であることが多いため、
   * すぐには missing を出さず、デバウンス後に実在を確認してから判断する。
   */
  private scheduleMissing(): void {
    this.schedule();
  }

  private async reload(): Promise<void> {
    try {
      const snapshot = await readSource(this.options.targetPath);
      if (snapshot.hash === this.lastHash) return;
      this.lastHash = snapshot.hash;
      this.emit('change', snapshot);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.lastHash = undefined;
        this.emit('missing');
        return;
      }
      this.options.logger.warn('[mmd-view] ファイル再読み込みに失敗しました:', error);
      this.emit('error', error instanceof Error ? error : new Error(String(error)));
    }
  }
}
