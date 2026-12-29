/**
 * File System Access API のうち、TypeScript の lib.dom に含まれていない部分の宣言。
 *
 * lib.dom には FileSystemDirectoryHandle / FileSystemFileHandle /
 * FileSystemWritableFileStream / showOpenFilePicker はあるが、
 * 以下は未収録のため最小限だけ自分で宣言する（実装は Chromium が提供）。
 */

type FileSystemPermissionMode = 'read' | 'readwrite';

interface FileSystemHandlePermissionDescriptor {
  mode?: FileSystemPermissionMode;
}

interface FileSystemHandle {
  /** 現在の権限状態。OPFS のハンドルなど、未実装の環境では undefined。 */
  queryPermission?(
    descriptor?: FileSystemHandlePermissionDescriptor,
  ): Promise<PermissionState>;
  /** 権限を要求する（ユーザー操作中にのみ呼べる）。 */
  requestPermission?(
    descriptor?: FileSystemHandlePermissionDescriptor,
  ): Promise<PermissionState>;
}

interface DirectoryPickerOptions {
  id?: string;
  mode?: FileSystemPermissionMode;
  startIn?: FileSystemHandle | string;
}

interface Window {
  showDirectoryPicker?(options?: DirectoryPickerOptions): Promise<FileSystemDirectoryHandle>;
}

interface DataTransferItem {
  /** ドロップされた項目をハンドルとして取得する（Chromium のみ）。 */
  getAsFileSystemHandle?(): Promise<FileSystemHandle | null>;
}
