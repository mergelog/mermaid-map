/**
 * FileWatcher: 対象ファイルの変更監視（ブラウザ版）。
 *
 * ブラウザにはファイル変更の通知 API が無いため、ファイルハンドルを定期的に見に行く。
 * 毎回全文を読むのは無駄なので、まず `lastModified` と `size` で変化を判定し、
 * 変わっているときだけ内容を読んでハッシュを比較する
 * （タイムスタンプだけ更新された保存では再描画しない）。
 *
 * - タブが非表示の間はポーリングを止め、表示に戻った時点で即座に 1 回確認する。
 * - ポーリングの重複実行を避ける（読み取りが遅いファイルでも多重に走らせない）。
 */
import { readDiagramFile, type SourceSnapshot } from './source.js';

export interface FileWatcherOptions {
  /** ポーリング間隔（ms）。 */
  intervalMs?: number;
  onChange: (snapshot: SourceSnapshot) => void;
  /** ファイルが消えていたとき（エディタの原子的保存の途中でも起こりうる）。 */
  onMissing?: () => void;
  /** 読み取りには成功したが内容を図として扱えないとき。 */
  onError?: (error: Error) => void;
}

export class FileWatcher {
  private readonly intervalMs: number;
  private readonly options: FileWatcherOptions;

  private handle: FileSystemFileHandle | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private knownHash: string | undefined;
  private knownStamp: string | undefined;
  private missing = false;
  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState === 'visible') void this.check();
  };

  constructor(options: FileWatcherOptions) {
    this.options = options;
    this.intervalMs = options.intervalMs ?? 1_000;
  }

  /** 監視対象を差し替える（別のファイルを開いたとき）。 */
  watch(handle: FileSystemFileHandle, snapshot: SourceSnapshot): void {
    this.stop();
    this.handle = handle;
    this.knownHash = snapshot.hash;
    this.knownStamp = stampOf(snapshot.mtimeMs, snapshot.size);
    this.missing = false;

    this.timer = setInterval(() => void this.check(), this.intervalMs);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  /** 外部から既知のハッシュを更新する（自分で保存した直後など）。 */
  setKnownHash(hash: string): void {
    this.knownHash = hash;
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.handle = undefined;
  }

  /** 1 回だけ確認する（テストや即時反映用）。 */
  async check(): Promise<void> {
    const handle = this.handle;
    if (!handle || this.running || document.visibilityState === 'hidden') return;
    this.running = true;
    try {
      const file = await handle.getFile();
      if (this.isStale(handle)) return;
      if (this.missing) this.missing = false;

      const stamp = stampOf(file.lastModified, file.size);
      if (stamp === this.knownStamp) return;
      this.knownStamp = stamp;

      const snapshot = await readDiagramFile(handle);
      // 読んでいる間に stop() / watch() で対象が変わっていたら、結果は捨てる。
      // 捨てないと、切り替え前のファイルの内容が新しい表示に流れ込む。
      if (this.isStale(handle)) return;
      if (snapshot.hash === this.knownHash) return; // 内容は変わっていない
      this.knownHash = snapshot.hash;
      this.options.onChange(snapshot);
    } catch (error) {
      if (this.isStale(handle)) return;
      if (isNotFound(error)) {
        // 置き換え途中の可能性があるため、消えたことだけ 1 度通知して監視は続ける
        if (!this.missing) {
          this.missing = true;
          this.options.onMissing?.();
        }
        return;
      }
      this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.running = false;
    }
  }

  /** 読み取りを始めたときの対象から差し替わっているか。 */
  private isStale(handle: FileSystemFileHandle): boolean {
    return this.handle !== handle;
  }
}

function stampOf(mtimeMs: number, size: number): string {
  return `${mtimeMs}:${size}`;
}

function isNotFound(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'NotFoundError';
}
