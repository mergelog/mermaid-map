/**
 * 左ペインのブックマーク一覧 UI。
 *
 * 文字列はすべて textContent / value 経由で設定し、innerHTML は使わない（XSS 対策）。
 */
import type { Pin } from '../../shared/types.js';
import { icon } from './icons.js';

export interface BookmarkListCallbacks {
  onSelect(pinId: string): void;
  onSave(pinId: string, patch: { name: string; memo: string }): void;
  onDelete(pinId: string): void;
  onReanchor(pinId: string): void;
}

export class BookmarkList {
  private readonly root: HTMLElement;
  private readonly countLabel: HTMLElement;
  private readonly callbacks: BookmarkListCallbacks;

  private pins: readonly Pin[] = [];
  private activeId: string | undefined;
  private editingId: string | undefined;
  private currentHash: string | undefined;

  constructor(
    root: HTMLElement,
    countLabel: HTMLElement,
    callbacks: BookmarkListCallbacks,
  ) {
    this.root = root;
    this.countLabel = countLabel;
    this.callbacks = callbacks;
  }

  setPins(pins: readonly Pin[]): void {
    this.pins = pins;
    if (this.editingId && !pins.some((pin) => pin.id === this.editingId)) {
      this.editingId = undefined;
    }
    this.render();
  }

  setActive(pinId: string | undefined): void {
    if (this.activeId === pinId) return;
    this.activeId = pinId;
    this.render();
  }

  setCurrentSourceHash(hash: string | undefined): void {
    if (this.currentHash === hash) return;
    this.currentHash = hash;
    this.render();
  }

  /** 指定ピンを編集モードで開く（追加直後に名前を入力させるため）。 */
  beginEdit(pinId: string): void {
    this.editingId = pinId;
    this.render();
    const input = this.root.querySelector<HTMLInputElement>('.bookmark__name-input');
    input?.focus();
    input?.select();
  }

  private render(): void {
    this.countLabel.textContent = String(this.pins.length);
    this.root.replaceChildren();

    if (this.pins.length === 0) {
      this.root.append(this.renderEmpty());
      return;
    }

    const list = document.createElement('ul');
    list.className = 'bookmark-list';
    for (const pin of this.pins) {
      list.append(pin.id === this.editingId ? this.renderEditor(pin) : this.renderItem(pin));
    }
    this.root.append(list);
  }

  private renderEmpty(): HTMLElement {
    const empty = document.createElement('div');
    empty.className = 'sidebar__empty';

    const heading = document.createElement('p');
    heading.className = 'sidebar__empty-title';
    heading.textContent = 'ブックマークはまだありません';

    const help = document.createElement('p');
    help.textContent = '図の見たい位置へ移動し、［ピンを追加］を押してから図をクリックします。';

    empty.append(icon('mapPin', 28), heading, help);
    return empty;
  }

  private renderItem(pin: Pin): HTMLElement {
    const item = document.createElement('li');
    item.className = 'bookmark';
    item.classList.toggle('is-active', pin.id === this.activeId);
    item.dataset.pinId = pin.id;

    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'bookmark__select';
    select.addEventListener('click', () => this.callbacks.onSelect(pin.id));

    const name = document.createElement('span');
    name.className = 'bookmark__name';
    name.textContent = pin.name || '(名称未設定)';

    const meta = document.createElement('span');
    meta.className = 'bookmark__meta';
    meta.textContent = `${Math.round(pin.view.scale * 100)}%`;

    select.append(name, meta);

    if (this.isStale(pin)) {
      const badge = document.createElement('span');
      badge.className = 'bookmark__badge';
      badge.title = 'ソースが変更されています。位置がずれている可能性があります。';
      badge.append(icon('warning', 13));
      select.append(badge);
    }

    if (pin.memo) {
      const memo = document.createElement('p');
      memo.className = 'bookmark__memo';
      memo.textContent = pin.memo;
      select.append(memo);
    }

    const actions = document.createElement('div');
    actions.className = 'bookmark__actions';
    actions.append(
      this.iconButton('pencil', '編集', () => this.beginEdit(pin.id)),
      this.iconButton('trash', '削除', () => this.confirmDelete(pin)),
    );

    item.append(select, actions);
    return item;
  }

  private renderEditor(pin: Pin): HTMLElement {
    const item = document.createElement('li');
    item.className = 'bookmark is-editing';
    item.dataset.pinId = pin.id;

    const form = document.createElement('form');
    form.className = 'bookmark__form';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'bookmark__name-input';
    nameInput.value = pin.name;
    nameInput.placeholder = 'ピンの名前';
    nameInput.maxLength = 200;
    nameInput.setAttribute('aria-label', 'ピンの名前');

    const memoInput = document.createElement('textarea');
    memoInput.className = 'bookmark__memo-input';
    memoInput.value = pin.memo;
    memoInput.rows = 3;
    memoInput.maxLength = 4000;
    memoInput.placeholder = 'メモ（任意）';
    memoInput.setAttribute('aria-label', 'メモ');

    const actions = document.createElement('div');
    actions.className = 'bookmark__form-actions';

    const save = document.createElement('button');
    save.type = 'submit';
    save.className = 'btn btn--primary btn--sm';
    save.append(icon('check', 14), document.createTextNode('保存'));

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn btn--sm';
    cancel.append(icon('x', 14), document.createTextNode('取消'));
    cancel.addEventListener('click', () => {
      this.editingId = undefined;
      this.render();
    });

    actions.append(save, cancel);

    if (this.isStale(pin)) {
      const reanchor = document.createElement('button');
      reanchor.type = 'button';
      reanchor.className = 'btn btn--sm btn--warn';
      reanchor.title = '現在の表示位置と倍率でこのピンを登録し直します';
      reanchor.append(icon('crosshair', 14), document.createTextNode('現在位置で再登録'));
      reanchor.addEventListener('click', () => {
        this.callbacks.onReanchor(pin.id);
        this.editingId = undefined;
        this.render();
      });
      actions.append(reanchor);
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.callbacks.onSave(pin.id, {
        name: nameInput.value.trim(),
        memo: memoInput.value,
      });
      this.editingId = undefined;
      this.render();
    });
    form.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.editingId = undefined;
        this.render();
      }
    });

    form.append(nameInput, memoInput, actions);
    item.append(form);
    return item;
  }

  private confirmDelete(pin: Pin): void {
    const name = pin.name || '(名称未設定)';
    if (window.confirm(`ブックマーク「${name}」を削除しますか？`)) {
      this.callbacks.onDelete(pin.id);
    }
  }

  private iconButton(name: Parameters<typeof icon>[0], label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-btn';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(icon(name, 15));
    button.addEventListener('click', onClick);
    return button;
  }

  private isStale(pin: Pin): boolean {
    return Boolean(this.currentHash && pin.sourceHash && pin.sourceHash !== this.currentHash);
  }
}
