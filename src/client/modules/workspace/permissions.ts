/**
 * ファイルハンドルの権限確認。
 *
 * ユーザーが選んだディレクトリ以外には一切アクセスしない、という本アプリの前提は
 * ブラウザ側の権限モデルがそのまま担保する。ここではその確認と再取得だけを行う。
 *
 * 注意: `queryPermission` / `requestPermission` は Chromium の
 * File System Access API の拡張で、OPFS のハンドル（テストで使う）には存在しない。
 * メソッドが無い環境では「許可済み」として扱う。
 */

export type PermissionMode = 'read' | 'readwrite';

/** 追加の確認なしで使える状態か。 */
export async function hasPermission(
  handle: FileSystemHandle,
  mode: PermissionMode = 'readwrite',
): Promise<boolean> {
  if (!handle.queryPermission) return true;
  return (await handle.queryPermission({ mode })) === 'granted';
}

/**
 * 権限を確保する。必要ならユーザーへ確認ダイアログを出す。
 * ブラウザの制約により、ユーザー操作（クリックなど）の処理中にのみ要求できる。
 */
export async function ensurePermission(
  handle: FileSystemHandle,
  mode: PermissionMode = 'readwrite',
): Promise<boolean> {
  if (await hasPermission(handle, mode)) return true;
  if (!handle.requestPermission) return true;
  return (await handle.requestPermission({ mode })) === 'granted';
}

/** このブラウザがディレクトリ選択に対応しているか（Chromium 系のみ）。 */
export function isFileSystemAccessSupported(): boolean {
  return typeof window.showDirectoryPicker === 'function';
}
