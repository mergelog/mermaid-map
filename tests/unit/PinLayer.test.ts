/**
 * @vitest-environment jsdom
 *
 * PinLayer の検証：パン・ズームへの追従、画面サイズ一定、画面外カリング、XSS 対策。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PinLayer } from '../../src/client/modules/PinLayer.js';
import { ViewportController } from '../../src/client/modules/ViewportController.js';
import type { Pin } from '../../src/shared/types.js';

const SIZE = { width: 800, height: 600 };
const CONTENT = { x: 0, y: 0, width: 1000, height: 10000 };

function makePin(id: string, x: number, y: number, overrides: Partial<Pin> = {}): Pin {
  return {
    id,
    name: `ピン ${id}`,
    memo: '',
    x,
    y,
    viewBox: { x: 0, y: 0, width: 800, height: 600 },
    view: { centerX: x, centerY: y, scale: 1 },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    sourceHash: 'hash1',
    ...overrides,
  };
}

let container: HTMLElement;
let layerElement: HTMLElement;
let viewport: ViewportController;
let layer: PinLayer;

function translationOf(element: HTMLElement): { x: number; y: number } {
  const match = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(element.style.transform);
  if (!match) throw new Error(`transform が設定されていません: "${element.style.transform}"`);
  return { x: Number(match[1]), y: Number(match[2]) };
}

function pinElements(): HTMLElement[] {
  return [...layerElement.querySelectorAll<HTMLElement>('.pin')];
}

beforeEach(() => {
  document.body.replaceChildren();
  container = document.createElement('div');
  layerElement = document.createElement('div');
  document.body.append(container, layerElement);

  viewport = new ViewportController({
    container,
    metrics: { getSize: () => ({ ...SIZE }), getOrigin: () => ({ x: 0, y: 0 }) },
    interactive: false,
  });
  viewport.attach(
    document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement,
    CONTENT,
  );
  viewport.setState({ centerX: 500, centerY: 5000, scale: 1 });
  layer = new PinLayer({ layer: layerElement, viewport, cullMargin: 32 });
});

describe('描画', () => {
  it('ピンごとに要素を作り、名前を textContent で設定する', () => {
    layer.setPins([makePin('p-1', 500, 5000), makePin('p-2', 520, 5050)]);
    layer.update();

    const elements = pinElements();
    expect(elements).toHaveLength(2);
    expect(elements[0]!.dataset.pinId).toBe('p-1');
    expect(elements[0]!.querySelector('.pin__label')!.textContent).toBe('ピン p-1');
  });

  it('名前に HTML が含まれてもテキストとして扱う（XSS 対策）', () => {
    layer.setPins([makePin('p-1', 500, 5000, { name: '<img src=x onerror=alert(1)>' })]);
    layer.update();
    const label = layerElement.querySelector('.pin__label')!;
    expect(label.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(label.querySelector('img')).toBeNull();
    expect(layerElement.querySelectorAll('img')).toHaveLength(0);
  });

  it('差分更新で要素を使い回す', () => {
    layer.setPins([makePin('p-1', 500, 5000)]);
    layer.update();
    const first = pinElements()[0];

    layer.setPins([makePin('p-1', 500, 5000, { name: '改名' }), makePin('p-2', 520, 5020)]);
    layer.update();

    expect(pinElements()[0]).toBe(first);
    expect(first!.querySelector('.pin__label')!.textContent).toBe('改名');
    expect(pinElements()).toHaveLength(2);
  });

  it('削除されたピンの要素は取り除かれる', () => {
    layer.setPins([makePin('p-1', 500, 5000), makePin('p-2', 520, 5020)]);
    layer.update();
    layer.setPins([makePin('p-2', 520, 5020)]);
    layer.update();
    expect(pinElements().map((element) => element.dataset.pinId)).toEqual(['p-2']);
  });
});

describe('パン・ズームへの追従', () => {
  it('表示中心のピンは画面中央に置かれる', () => {
    layer.setPins([makePin('p-1', 500, 5000)]);
    layer.update();
    expect(translationOf(pinElements()[0]!)).toEqual({ x: 400, y: 300 });
  });

  it('パンするとピンが指に追従して画面上を動く', () => {
    layer.setPins([makePin('p-1', 500, 5000)]);
    layer.update();
    const before = translationOf(pinElements()[0]!);

    // 画面上で右に 100px、上に 40px ドラッグする
    viewport.panByScreen(100, -40);
    layer.update();

    const after = translationOf(pinElements()[0]!);
    expect(after.x).toBeCloseTo(before.x + 100, 1);
    expect(after.y).toBeCloseTo(before.y - 40, 1);
  });

  it('ズームすると SVG 座標どおりに位置が縮尺される', () => {
    layer.setPins([makePin('p-1', 600, 5000)]);
    layer.update();
    // scale=1 のとき中心から +100 SVG = +100px
    expect(translationOf(pinElements()[0]!).x).toBeCloseTo(500, 1);

    viewport.setState({ centerX: 500, centerY: 5000, scale: 2 });
    layer.update();
    expect(translationOf(pinElements()[0]!).x).toBeCloseTo(600, 1);
  });

  it('ピン要素自体にスケール変換はかからない（画面上のサイズが一定）', () => {
    layer.setPins([makePin('p-1', 500, 5000)]);
    layer.update();
    viewport.setState({ centerX: 500, centerY: 5000, scale: 8 });
    layer.update();
    expect(pinElements()[0]!.style.transform).not.toContain('scale');
  });
});

describe('画面外カリング', () => {
  it('表示範囲外のピンは hidden になる', () => {
    layer.setPins([makePin('p-in', 500, 5000), makePin('p-out', 500, 9000)]);
    layer.update();

    const [inside, outside] = pinElements();
    expect(inside!.hidden).toBe(false);
    expect(outside!.hidden).toBe(true);
  });

  it('画面内に戻ると再び表示される', () => {
    layer.setPins([makePin('p-1', 500, 9000)]);
    layer.update();
    expect(pinElements()[0]!.hidden).toBe(true);

    viewport.setState({ centerX: 500, centerY: 9000, scale: 1 });
    layer.update();
    expect(pinElements()[0]!.hidden).toBe(false);
  });
});

describe('状態表示', () => {
  it('選択中のピンに is-active が付く', () => {
    layer.setPins([makePin('p-1', 500, 5000), makePin('p-2', 520, 5020)]);
    layer.setActive('p-2');
    expect(pinElements()[1]!.classList.contains('is-active')).toBe(true);

    layer.setActive('p-1');
    expect(pinElements()[1]!.classList.contains('is-active')).toBe(false);
    expect(pinElements()[0]!.classList.contains('is-active')).toBe(true);
  });

  it('ソースハッシュが違うピンに is-stale が付く', () => {
    layer.setPins([
      makePin('p-1', 500, 5000, { sourceHash: 'hash1' }),
      makePin('p-2', 520, 5020, { sourceHash: 'old' }),
    ]);
    layer.setCurrentSourceHash('hash1');
    expect(pinElements()[0]!.classList.contains('is-stale')).toBe(false);
    expect(pinElements()[1]!.classList.contains('is-stale')).toBe(true);
  });

  it('表示切り替えでレイヤーごと隠せる', () => {
    layer.setPins([makePin('p-1', 500, 5000)]);
    layer.setVisible(false);
    expect(layerElement.hidden).toBe(true);
    expect(layer.isVisible()).toBe(false);

    layer.setVisible(true);
    expect(layerElement.hidden).toBe(false);
  });
});

describe('操作', () => {
  it('クリックで選択コールバックが呼ばれる', () => {
    const onSelect = vi.fn();
    const clickable = new PinLayer({ layer: layerElement, viewport, onSelect });
    clickable.setPins([makePin('p-1', 500, 5000)]);
    clickable.update();

    pinElements()[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onSelect).toHaveBeenCalledWith('p-1');
    clickable.destroy();
  });

  it('destroy で要素が片付く', () => {
    layer.setPins([makePin('p-1', 500, 5000)]);
    layer.destroy();
    expect(pinElements()).toHaveLength(0);
  });
});
