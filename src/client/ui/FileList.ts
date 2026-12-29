/**
 * FileList: 開いているフォルダ内の図ファイル一覧（左ペイン上段）。
 *
 * ファイル名はユーザーのローカルファイル由来の文字列なので、
 * 必ず textContent で挿入する（innerHTML は使わない）。
 */
import { icon } from './icons.js';

export interface FileListOptions {
  onSelect(name: string): void;
}

export class FileList {
  private readonly root: HTMLElement;
  private readonly options: FileListOptions;
  private files: readonly string[] = [];
  private selected: string | undefined;

  constructor(root: HTMLElement, options: FileListOptions) {
    this.root = root;
    this.options = options;
  }

  setFiles(files: readonly string[], selected?: string): void {
    this.files = files;
    if (selected !== undefined) this.selected = selected;
    this.render();
  }

  setSelected(name: string): void {
    if (this.selected === name) return;
    this.selected = name;
    this.render();
  }

  private render(): void {
    if (this.files.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'sidebar__files-empty';
      empty.textContent = 'このフォルダに .mmd / .md はありません';
      this.root.replaceChildren(empty);
      return;
    }

    const items = this.files.map((name) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'file-item';
      button.setAttribute('role', 'option');
      button.title = name;
      const active = name === this.selected;
      button.setAttribute('aria-selected', String(active));
      button.classList.toggle('is-active', active);

      const label = document.createElement('span');
      label.className = 'file-item__name';
      label.textContent = name;

      button.append(icon('file', 14), label);
      button.addEventListener('click', () => {
        if (name === this.selected) return;
        this.options.onSelect(name);
      });
      return button;
    });

    this.root.replaceChildren(...items);
  }
}
