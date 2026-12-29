/**
 * Workspace: ユーザーが選んだディレクトリ 1 つ分のファイル操作。
 *
 * 本アプリがアクセスできるのは、ユーザーが明示的に選んだ（またはドロップした）
 * このディレクトリの中だけ。パスを組み立てて他の場所を読むことはできない
 * （ブラウザの権限モデルがそれを保証する）。
 *
 * ピン JSON を図と同じディレクトリに置くという要件のため、
 * 単体のファイルではなくディレクトリのハンドルを基点にする。
 */
import { BookmarkRepository } from './BookmarkRepository.js';
import { ensurePermission, type PermissionMode } from './permissions.js';
import { shortcutHtml, shortcutNameFor, type ShortcutTarget } from './shortcut.js';
import { isDiagramFileName } from './source.js';

/** ドロップされた項目から取り出せたハンドル。 */
export type DroppedHandle =
  | { kind: 'directory'; dir: FileSystemDirectoryHandle }
  | { kind: 'file'; file: FileSystemFileHandle };

export class Workspace {
  constructor(readonly dir: FileSystemDirectoryHandle) {}

  get name(): string {
    return this.dir.name;
  }

  /** ディレクトリ選択ダイアログを出す。キャンセル時は undefined。 */
  static async pick(options: { startIn?: FileSystemHandle } = {}): Promise<Workspace | undefined> {
    const picker = window.showDirectoryPicker;
    if (!picker) throw new Error('このブラウザはフォルダの選択に対応していません。');
    try {
      const dir = await picker({
        id: 'mmd-view-workspace',
        mode: 'readwrite',
        ...(options.startIn ? { startIn: options.startIn } : {}),
      });
      return new Workspace(dir);
    } catch (error) {
      if (isAbort(error)) return undefined;
      throw error;
    }
  }

  /** ドロップされた項目からハンドルを取り出す（最初の 1 件だけを見る）。 */
  static async fromDataTransfer(transfer: DataTransfer): Promise<DroppedHandle | undefined> {
    for (const item of Array.from(transfer.items)) {
      if (item.kind !== 'file' || !item.getAsFileSystemHandle) continue;
      const handle = await item.getAsFileSystemHandle();
      if (!handle) continue;
      if (handle.kind === 'directory') {
        return { kind: 'directory', dir: handle as FileSystemDirectoryHandle };
      }
      if (isDiagramFileName(handle.name)) {
        return { kind: 'file', file: handle as FileSystemFileHandle };
      }
    }
    return undefined;
  }

  /** 権限を確保する（必要ならダイアログ）。ユーザー操作中にのみ呼べる。 */
  ensurePermission(mode: PermissionMode = 'readwrite'): Promise<boolean> {
    return ensurePermission(this.dir, mode);
  }

  /** 開ける図ファイルの一覧（名前順）。 */
  async listDiagrams(): Promise<string[]> {
    const names: string[] = [];
    for await (const [name, handle] of this.dir.entries()) {
      if (handle.kind === 'file' && isDiagramFileName(name)) names.push(name);
    }
    return names.sort((a, b) => a.localeCompare(b, 'ja'));
  }

  getFileHandle(name: string): Promise<FileSystemFileHandle> {
    return this.dir.getFileHandle(name);
  }

  /** ドロップされたファイルがこのディレクトリ内にあるなら、その名前を返す。 */
  async findEntryName(file: FileSystemFileHandle): Promise<string | undefined> {
    for await (const [name, handle] of this.dir.entries()) {
      if (handle.kind === 'file' && (await handle.isSameEntry(file))) return name;
    }
    return undefined;
  }

  repositoryFor(fileName: string): BookmarkRepository {
    return new BookmarkRepository(this.dir, fileName);
  }

  /**
   * ダブルクリックで目的の図を開くためのショートカットを、このフォルダに書き出す。
   * 作成したファイル名を返す。
   *
   * `.url`（Windows のインターネットショートカット）は Chromium が書き込みを拒否するため、
   * どの OS でも開ける HTML リダイレクタを置く。
   */
  async writeShortcut(target: ShortcutTarget, fileName: string): Promise<string> {
    const name = shortcutNameFor(fileName);
    const handle = await this.dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(shortcutHtml(target, fileName));
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
    return name;
  }
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
