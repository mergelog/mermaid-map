/**
 * 開いたフォルダの記憶（IndexedDB）。
 *
 * File System Access API のハンドルは構造化複製できるため、IndexedDB にそのまま保存できる。
 * ただし権限は保存されないので、次回は `requestPermission()` で取り直す
 * （ユーザー操作が必要 = 起動直後に勝手に読みにはいかない）。
 *
 * フォルダごとに ID を振って複数件を保持する。ショートカット（`#ws=<id>`）から
 * 「このフォルダを開く」を特定するため。同じフォルダを開き直したときは
 * `isSameEntry()` で既存の ID を使い回す。
 *
 * プライベートウィンドウなど IndexedDB が使えない環境でも落ちないよう、
 * 失敗はすべて「記憶なし」として扱う。
 */

const DB_NAME = 'mmd-view';
const DB_VERSION = 1;
const STORE = 'handles';
const LAST_KEY = 'last-workspace';
const WORKSPACE_PREFIX = 'ws:';

export interface StoredWorkspace {
  id: string;
  dir: FileSystemDirectoryHandle;
  fileName?: string;
  savedAt: number;
}

/** 旧形式（単一フォルダ・ID 無し）。移行のためだけに参照する。 */
interface LegacyWorkspace {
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
    const database = db;
    return await new Promise<T>((resolve, reject) => {
      const tx = database.transaction(STORE, mode);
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

function isStoredWorkspace(value: unknown): value is StoredWorkspace {
  const entry = value as StoredWorkspace | undefined;
  return Boolean(entry && typeof entry.id === 'string' && entry.dir);
}

/** 記憶しているフォルダをすべて返す（新しい順）。 */
export async function listWorkspaces(): Promise<StoredWorkspace[]> {
  const keys = (await withStore<IDBValidKey[]>('readonly', (store) => store.getAllKeys())) ?? [];
  const wsKeys = keys.filter(
    (key): key is string => typeof key === 'string' && key.startsWith(WORKSPACE_PREFIX),
  );

  const entries: StoredWorkspace[] = [];
  for (const key of wsKeys) {
    const value = await withStore<unknown>('readonly', (store) => store.get(key));
    if (isStoredWorkspace(value)) entries.push(value);
  }
  return entries.sort((a, b) => b.savedAt - a.savedAt);
}

/** ID を指定して取り出す。 */
export async function loadWorkspace(id: string): Promise<StoredWorkspace | undefined> {
  const value = await withStore<unknown>('readonly', (store) =>
    store.get(`${WORKSPACE_PREFIX}${id}`),
  );
  return isStoredWorkspace(value) ? value : undefined;
}

/**
 * 直近に開いたフォルダ。
 * 旧形式（ID 無し）で保存されていた場合はここで新形式へ移行する。
 */
export async function loadLastWorkspace(): Promise<StoredWorkspace | undefined> {
  const value = await withStore<unknown>('readonly', (store) => store.get(LAST_KEY));
  if (!value || typeof value !== 'object') return undefined;

  // 新形式: 直近の ID を指すポインタだけが入っている
  const pointer = value as { id?: unknown };
  if (typeof pointer.id === 'string') return loadWorkspace(pointer.id);

  // 旧形式: { dir, fileName } がそのまま入っている
  const legacy = value as LegacyWorkspace;
  if (!legacy.dir) return undefined;
  const id = await rememberWorkspace(legacy.dir, legacy.fileName);
  return loadWorkspace(id);
}

/**
 * フォルダを記憶して ID を返す。
 * 同じフォルダが既にあれば、その ID を使い回す（ショートカットを作り直しても同じ URL になる）。
 */
export async function rememberWorkspace(
  dir: FileSystemDirectoryHandle,
  fileName?: string,
): Promise<string> {
  const existing = await findWorkspaceId(dir);
  const id = existing ?? createId();
  const entry: StoredWorkspace = {
    id,
    dir,
    savedAt: Date.now(),
    ...(fileName ? { fileName } : {}),
  };
  await withStore('readwrite', (store) => store.put(entry, `${WORKSPACE_PREFIX}${id}`));
  await withStore('readwrite', (store) => store.put({ id }, LAST_KEY));
  return id;
}

/** 同じ実体のフォルダが既に記憶されていれば、その ID。 */
async function findWorkspaceId(dir: FileSystemDirectoryHandle): Promise<string | undefined> {
  for (const entry of await listWorkspaces()) {
    try {
      if (await entry.dir.isSameEntry(dir)) return entry.id;
    } catch {
      // 比較できないものは別物として扱う
    }
  }
  return undefined;
}

export async function clearLastWorkspace(): Promise<void> {
  await withStore('readwrite', (store) => store.delete(LAST_KEY));
}

function createId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID().slice(0, 8);
  return Math.random().toString(36).slice(2, 10);
}
