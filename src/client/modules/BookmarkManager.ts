/**
 * BookmarkManager: ピン情報の管理。
 *
 * ピンの一覧を保持し、追加・更新・削除を受け付け、
 * 変更のたびに永続化（BookmarkRepository への保存）を依頼する。
 *
 * 保存は「全置換 PUT」とし、連続操作はまとめて 1 回に落とす。
 * 失敗した場合はメモリ上の状態を巻き戻さず、呼び出し側にエラーを通知する
 * （編集内容を黙って失わないため）。
 */
import { createPinId } from '../../shared/pin-schema.js';
import type { Pin, ViewBox, ViewState } from '../../shared/types.js';

export interface PinDraft {
  name: string;
  memo?: string;
  x: number;
  y: number;
  viewBox: ViewBox;
  view: ViewState;
  sourceHash: string;
}

export interface BookmarkStore {
  save(pins: readonly Pin[]): Promise<Pin[]>;
}

export interface BookmarkManagerOptions {
  store: BookmarkStore;
  onChange?: (pins: readonly Pin[]) => void;
  onError?: (error: Error) => void;
  /** 保存をまとめる時間（ms）。 */
  saveDebounceMs?: number;
  now?: () => Date;
  idFactory?: () => string;
}

export class BookmarkManager {
  private pins: Pin[] = [];
  private readonly store: BookmarkStore;
  private readonly onChange: ((pins: readonly Pin[]) => void) | undefined;
  private readonly onError: ((error: Error) => void) | undefined;
  private readonly saveDebounceMs: number;
  private readonly now: () => Date;
  private readonly idFactory: () => string;

  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingSave: Promise<void> | undefined;

  constructor(options: BookmarkManagerOptions) {
    this.store = options.store;
    this.onChange = options.onChange;
    this.onError = options.onError;
    this.saveDebounceMs = options.saveDebounceMs ?? 120;
    this.now = options.now ?? (() => new Date());
    this.idFactory = options.idFactory ?? (() => createPinId());
  }

  /** 読み込み済みのピンで初期化する（保存は行わない）。 */
  hydrate(pins: readonly Pin[]): void {
    this.pins = [...pins];
    this.onChange?.(this.list());
  }

  list(): readonly Pin[] {
    return this.pins;
  }

  get(pinId: string): Pin | undefined {
    return this.pins.find((pin) => pin.id === pinId);
  }

  get size(): number {
    return this.pins.length;
  }

  add(draft: PinDraft): Pin {
    const timestamp = this.now().toISOString();
    const pin: Pin = {
      id: this.idFactory(),
      name: draft.name,
      memo: draft.memo ?? '',
      x: draft.x,
      y: draft.y,
      viewBox: { ...draft.viewBox },
      view: { ...draft.view },
      createdAt: timestamp,
      updatedAt: timestamp,
      sourceHash: draft.sourceHash,
    };
    this.pins = [...this.pins, pin];
    this.commit();
    return pin;
  }

  /** 名前・メモの更新。 */
  update(pinId: string, patch: Partial<Pick<Pin, 'name' | 'memo'>>): Pin | undefined {
    return this.replace(pinId, (pin) => ({
      ...pin,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.memo !== undefined ? { memo: patch.memo } : {}),
    }));
  }

  /**
   * ピンの位置と視点を現在の表示で上書きする（ソース変更後の再登録）。
   */
  reanchor(
    pinId: string,
    anchor: { x: number; y: number; viewBox: ViewBox; view: ViewState; sourceHash: string },
  ): Pin | undefined {
    return this.replace(pinId, (pin) => ({
      ...pin,
      x: anchor.x,
      y: anchor.y,
      viewBox: { ...anchor.viewBox },
      view: { ...anchor.view },
      sourceHash: anchor.sourceHash,
    }));
  }

  remove(pinId: string): boolean {
    const next = this.pins.filter((pin) => pin.id !== pinId);
    if (next.length === this.pins.length) return false;
    this.pins = next;
    this.commit();
    return true;
  }

  /** 保存中の処理が終わるまで待つ（テストや終了時に使う）。 */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
      this.pendingSave = this.persist();
    }
    await this.pendingSave;
  }

  private replace(pinId: string, mutate: (pin: Pin) => Pin): Pin | undefined {
    const index = this.pins.findIndex((pin) => pin.id === pinId);
    if (index < 0) return undefined;
    const current = this.pins[index] as Pin;
    const updated: Pin = { ...mutate(current), updatedAt: this.now().toISOString() };
    const next = [...this.pins];
    next[index] = updated;
    this.pins = next;
    this.commit();
    return updated;
  }

  private commit(): void {
    this.onChange?.(this.list());
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.pendingSave = this.persist();
    }, this.saveDebounceMs);
  }

  private async persist(): Promise<void> {
    const snapshot = [...this.pins];
    try {
      await this.store.save(snapshot);
    } catch (error) {
      this.onError?.(error instanceof Error ? error : new Error(String(error)));
    }
  }
}
