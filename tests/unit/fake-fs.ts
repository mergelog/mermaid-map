/**
 * File System Access API のインメモリ実装（ユニットテスト用）。
 *
 * 実ブラウザでの動作は E2E（OPFS を使った本物のハンドル）で確認する。
 * ここでは「書き込みは close() で初めて反映される」「getFile() は
 * lastModified / size を返す」という、アプリが依存している性質だけを再現する。
 */

export class FakeWritable {
  private buffer = '';

  constructor(private readonly commit: (text: string) => void) {}

  async write(data: unknown): Promise<void> {
    this.buffer += typeof data === 'string' ? data : String(data);
  }

  async close(): Promise<void> {
    this.commit(this.buffer);
  }

  async abort(): Promise<void> {
    this.buffer = '';
  }
}

export class FakeFileHandle {
  readonly kind = 'file' as const;
  content: string;
  lastModified: number;

  constructor(
    readonly name: string,
    content = '',
    lastModified = Date.now(),
  ) {
    this.content = content;
    this.lastModified = lastModified;
  }

  async getFile(): Promise<File> {
    return new File([this.content], this.name, { lastModified: this.lastModified });
  }

  async createWritable(): Promise<FakeWritable> {
    return new FakeWritable((text) => {
      this.content = text;
      this.lastModified += 1; // 書き込みのたびに必ず進める
    });
  }

  async isSameEntry(other: unknown): Promise<boolean> {
    return other === this;
  }

  /** テスト用: 外部から書き換える（エディタによる保存の再現）。 */
  setContent(content: string): void {
    this.content = content;
    this.lastModified += 1;
  }
}

export class FakeDirectoryHandle {
  readonly kind = 'directory' as const;
  readonly files = new Map<string, FakeFileHandle>();

  constructor(readonly name = 'workspace') {}

  /** テスト用: 初期ファイルを置く。 */
  put(name: string, content: string, lastModified?: number): FakeFileHandle {
    const handle = new FakeFileHandle(name, content, lastModified);
    this.files.set(name, handle);
    return handle;
  }

  async getFileHandle(
    name: string,
    options: { create?: boolean } = {},
  ): Promise<FakeFileHandle> {
    const existing = this.files.get(name);
    if (existing) return existing;
    if (!options.create) {
      throw new DOMException(`${name} is not found`, 'NotFoundError');
    }
    const created = new FakeFileHandle(name);
    this.files.set(name, created);
    return created;
  }

  async removeEntry(name: string): Promise<void> {
    if (!this.files.delete(name)) {
      throw new DOMException(`${name} is not found`, 'NotFoundError');
    }
  }

  async *entries(): AsyncGenerator<[string, FakeFileHandle]> {
    for (const entry of [...this.files]) yield entry;
  }

  async *keys(): AsyncGenerator<string> {
    for (const name of [...this.files.keys()]) yield name;
  }

  async isSameEntry(other: unknown): Promise<boolean> {
    return other === this;
  }
}

/** 型だけ本物に合わせるためのキャスト（構造は上のクラスで足りている）。 */
export function asDirectory(dir: FakeDirectoryHandle): FileSystemDirectoryHandle {
  return dir as unknown as FileSystemDirectoryHandle;
}

export function asFile(file: FakeFileHandle): FileSystemFileHandle {
  return file as unknown as FileSystemFileHandle;
}
