/**
 * 直近に開いたフォルダとファイルの記憶（IndexedDB）。
 *
 * File System Access API のハンドルは構造化複製できるため、IndexedDB にそのまま保存できる。
 * ただし権限は保存されないので、次回は `requestPermission()` で再取得する
 * （ユーザー操作が必要 = 起動直後に勝手に読みにはいかない）。
 *
 * プライベートウィンドウなど IndexedDB が使えない環境でも落ちないよう、
 * 失敗はすべて「記憶なし」として扱う。
 */

const DB_NAME = 'mmd-view';
const DB_VERSION = 1;
const STORE = 'handles';
const KEY = 'last-workspace';

export interface StoredWorkspace {
  dir: FileSystemDirectoryHandle;
  fileName?: string;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB を開けませんでした'));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> {
  let db: IDBDatabase | undefined;
  try {
    db = await openDb();
    return await new Promise<T>((resolve, reject) => {
      const tx = db!.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB の操作に失敗しました'));
    });
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

export async function saveLastWorkspace(
  dir: FileSystemDirectoryHandle,
  fileName?: string,
): Promise<void> {
  const value: StoredWorkspace = fileName ? { dir, fileName } : { dir };
  await withStore('readwrite', (store) => store.put(value, KEY));
}

export async function loadLastWorkspace(): Promise<StoredWorkspace | undefined> {
  const value = await withStore<StoredWorkspace | undefined>('readonly', (store) =>
    store.get(KEY) as IDBRequest<StoredWorkspace | undefined>,
  );
  if (!value || typeof value !== 'object' || !value.dir) return undefined;
  return value;
}

export async function clearLastWorkspace(): Promise<void> {
  await withStore('readwrite', (store) => store.delete(KEY));
}
