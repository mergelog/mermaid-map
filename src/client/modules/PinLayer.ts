/**
 * PinLayer: ピンの描画・位置制御。
 *
 * Mermaid が生成した SVG とは独立した HTML レイヤーとして管理し、
 * ViewportController の表示状態に追従させる。
 *
 * - ピン自体は `transform: translate()` だけで動かす（レイアウトを発生させない）
 * - 拡大率が変わってもピンの画面上のサイズは一定（SVG 内に入れていないため自動的にそうなる）
 * - 画面外のピンは `hidden` にして DOM 更新と描画コストを抑える
 * - 位置更新は requestAnimationFrame で 1 フレーム 1 回に束ねる
 */
import type { Pin } from '../../shared/types.js';
import type { ViewportController } from './ViewportController.js';

export interface PinLayerOptions {
  /** ピンを配置するレイヤー要素（viewport と同じ大きさで重ねる）。 */
  layer: HTMLElement;
  viewport: ViewportController;
  onSelect?: (pinId: string) => void;
  /** 画面外判定の余白（px）。 */
  cullMargin?: number;
}

interface PinEntry {
  pin: Pin;
  element: HTMLButtonElement;
  label: HTMLElement;
  /** 直近に適用した位置（無駄な style 書き換えを避けるため）。 */
  lastX: number;
  lastY: number;
  lastHidden: boolean;
}

export class PinLayer {
  private readonly layer: HTMLElement;
  private readonly viewport: ViewportController;
  private readonly onSelect: ((pinId: string) => void) | undefined;
  private readonly cullMargin: number;
  private readonly entries = new Map<string, PinEntry>();

  private frameHandle = 0;
  private visible = true;
  private activeId: string | undefined;
  private staleHash: string | undefined;

  constructor(options: PinLayerOptions) {
    this.layer = options.layer;
    this.viewport = options.viewport;
    this.onSelect = options.onSelect;
    this.cullMargin = options.cullMargin ?? 64;
  }

  /** ピン一覧を反映する（差分更新）。 */
  setPins(pins: readonly Pin[]): void {
    const seen = new Set<string>();

    for (const pin of pins) {
      seen.add(pin.id);
      const existing = this.entries.get(pin.id);
      if (existing) {
        this.updateEntry(existing, pin);
      } else {
        this.entries.set(pin.id, this.createEntry(pin));
      }
    }

    for (const [id, entry] of this.entries) {
      if (seen.has(id)) continue;
      entry.element.remove();
      this.entries.delete(id);
    }

    this.scheduleUpdate();
  }

  /** 現在のソースハッシュを渡し、ずれている可能性のあるピンに印を付ける。 */
  setCurrentSourceHash(hash: string | undefined): void {
    this.staleHash = hash;
    for (const entry of this.entries.values()) {
      this.applyStaleFlag(entry);
    }
  }

  /** 選択中のピンを設定する。 */
  setActive(pinId: string | undefined): void {
    if (this.activeId === pinId) return;
    if (this.activeId) {
      this.entries.get(this.activeId)?.element.classList.remove('is-active');
    }
    this.activeId = pinId;
    if (pinId) {
      this.entries.get(pinId)?.element.classList.add('is-active');
    }
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.layer.hidden = !visible;
    if (visible) this.scheduleUpdate();
  }

  isVisible(): boolean {
    return this.visible;
  }

  /** 表示位置の更新を次フレームに予約する。 */
  scheduleUpdate(): void {
    if (this.frameHandle || !this.visible) return;
    this.frameHandle = requestAnimationFrame(() => {
      this.frameHandle = 0;
      this.update();
    });
  }

  /** 表示位置を即時更新する。 */
  update(): void {
    if (!this.visible || this.entries.size === 0) return;
    const { width, height } = this.layerSize();
    const margin = this.cullMargin;

    for (const entry of this.entries.values()) {
      const local = this.viewport.svgToLocalPoint({ x: entry.pin.x, y: entry.pin.y });
      const offscreen =
        local.x < -margin ||
        local.y < -margin ||
        local.x > width + margin ||
        local.y > height + margin;

      if (offscreen !== entry.lastHidden) {
        entry.element.hidden = offscreen;
        entry.lastHidden = offscreen;
      }
      if (offscreen) continue;

      const x = Math.round(local.x * 10) / 10;
      const y = Math.round(local.y * 10) / 10;
      if (x !== entry.lastX || y !== entry.lastY) {
        entry.element.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        entry.lastX = x;
        entry.lastY = y;
      }
    }
  }

  destroy(): void {
    if (this.frameHandle) {
      cancelAnimationFrame(this.frameHandle);
      this.frameHandle = 0;
    }
    for (const entry of this.entries.values()) entry.element.remove();
    this.entries.clear();
  }

  /** ピン要素の DOM を作る。テキストは textContent のみで入れる（XSS 対策）。 */
  private createEntry(pin: Pin): PinEntry {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'pin';
    element.dataset.pinId = pin.id;
    element.hidden = true;

    const marker = document.createElement('span');
    marker.className = 'pin__marker';
    marker.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.className = 'pin__label';

    element.append(marker, label);
    element.addEventListener('click', (event) => {
      event.stopPropagation();
      this.onSelect?.(pin.id);
    });

    this.layer.append(element);

    const entry: PinEntry = {
      pin,
      element,
      label,
      lastX: Number.NaN,
      lastY: Number.NaN,
      lastHidden: true,
    };
    this.updateEntry(entry, pin);
    if (this.activeId === pin.id) element.classList.add('is-active');
    return entry;
  }

  private updateEntry(entry: PinEntry, pin: Pin): void {
    const moved = entry.pin.x !== pin.x || entry.pin.y !== pin.y;
    entry.pin = pin;
    const name = pin.name || '(名称未設定)';
    if (entry.label.textContent !== name) {
      entry.label.textContent = name;
      entry.element.title = pin.memo ? `${name}\n${pin.memo}` : name;
      entry.element.setAttribute('aria-label', `ブックマーク: ${name}`);
    }
    if (moved) {
      entry.lastX = Number.NaN;
      entry.lastY = Number.NaN;
    }
    this.applyStaleFlag(entry);
  }

  private applyStaleFlag(entry: PinEntry): void {
    const stale = Boolean(
      this.staleHash && entry.pin.sourceHash && entry.pin.sourceHash !== this.staleHash,
    );
    entry.element.classList.toggle('is-stale', stale);
  }

  /** レイヤーの寸法。毎フレームのレイアウト強制を避けるため viewport から得る。 */
  private layerSize(): { width: number; height: number } {
    return this.viewport.getViewportSize();
  }
}
