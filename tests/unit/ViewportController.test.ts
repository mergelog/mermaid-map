/**
 * @vitest-environment jsdom
 *
 * ViewportController の検証：
 * 初期描画、ドラッグ移動、カーソル中心ズーム、座標変換、
 * ウィンドウサイズ変更時の表示維持、視点復元。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewportController } from '../../src/client/modules/ViewportController.js';
import type { ViewBox } from '../../src/shared/types.js';

const SIZE = { width: 800, height: 600 };
const ORIGIN = { x: 40, y: 20 };
const CONTENT: ViewBox = { x: -50, y: -50, width: 2000, height: 50000 };

/** テスト用に寸法を固定した metrics。 */
function createMetrics(size = { ...SIZE }) {
  return {
    size,
    getSize: () => ({ ...size }),
    getOrigin: () => ({ ...ORIGIN }),
  };
}

/** rAF を手動で進められるスケジューラ。 */
function createScheduler() {
  const tasks = new Map<number, FrameRequestCallback>();
  let nextHandle = 1;
  let time = 0;
  return {
    request: (callback: FrameRequestCallback) => {
      const handle = nextHandle++;
      tasks.set(handle, callback);
      return handle;
    },
    cancel: (handle: number) => {
      tasks.delete(handle);
    },
    now: () => time,
    advance(ms: number) {
      time += ms;
      const pending = [...tasks.entries()];
      tasks.clear();
      for (const [, callback] of pending) callback(time);
    },
    get pendingCount() {
      return tasks.size;
    },
  };
}

function createSvg(): SVGSVGElement {
  return document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement;
}

function readViewBox(svg: SVGSVGElement): number[] {
  return (svg.getAttribute('viewBox') ?? '').split(' ').map(Number);
}

let container: HTMLElement;

beforeEach(() => {
  document.body.replaceChildren();
  container = document.createElement('div');
  document.body.append(container);
});

function setup(options: { size?: { width: number; height: number } } = {}) {
  const metrics = createMetrics(options.size ? { ...options.size } : undefined);
  const scheduler = createScheduler();
  const onChange = vi.fn();
  const controller = new ViewportController({
    container,
    metrics,
    scheduler,
    onChange,
    animationMs: 100,
  });
  const svg = createSvg();
  container.append(svg);
  controller.attach(svg, CONTENT);
  return { controller, svg, metrics, scheduler, onChange };
}

describe('初期描画', () => {
  it('attach で全体表示になり viewBox が書き込まれる', () => {
    const { controller, svg } = setup();
    const [x, y, w, h] = readViewBox(svg);
    expect(w).toBeGreaterThan(0);
    expect(h).toBeGreaterThan(0);
    // コンテナのアスペクト比と一致する
    expect((w as number) / (h as number)).toBeCloseTo(SIZE.width / SIZE.height, 6);
    // コンテンツ全体を含む
    expect(x as number).toBeLessThanOrEqual(CONTENT.x);
    expect((y as number) + (h as number)).toBeGreaterThanOrEqual(CONTENT.y + CONTENT.height);
    expect(controller.scale).toBeCloseTo(controller.fitScale, 10);
    controller.destroy();
  });

  it('preserveAspectRatio が設定される', () => {
    const { controller, svg } = setup();
    expect(svg.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    controller.destroy();
  });
});

describe('ドラッグ移動', () => {
  it('panByScreen で表示中心が移動量ぶん動く', () => {
    const { controller, scheduler, svg } = setup();
    const before = controller.getState();
    controller.panByScreen(120, -60);
    const after = controller.getState();
    expect(after.centerX).toBeCloseTo(before.centerX - 120 / before.scale, 8);
    expect(after.centerY).toBeCloseTo(before.centerY + 60 / before.scale, 8);
    expect(after.scale).toBe(before.scale);

    // DOM への書き込みは次フレームまで遅延する
    const pending = readViewBox(svg);
    scheduler.advance(16);
    expect(readViewBox(svg)).not.toEqual(pending);
    controller.destroy();
  });

  it('ポインタ操作でドラッグできる', () => {
    const { controller, scheduler } = setup();
    const before = controller.getState();

    container.dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 300, clientY: 300, bubbles: true }),
    );
    container.dispatchEvent(
      new PointerEvent('pointermove', { pointerId: 1, clientX: 260, clientY: 330, bubbles: true }),
    );
    scheduler.advance(16);

    const after = controller.getState();
    expect(after.centerX).toBeCloseTo(before.centerX + 40 / before.scale, 6);
    expect(after.centerY).toBeCloseTo(before.centerY - 30 / before.scale, 6);
    expect(container.classList.contains('is-panning')).toBe(true);

    container.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, bubbles: true }));
    expect(container.classList.contains('is-panning')).toBe(false);
    controller.destroy();
  });

  it('しきい値未満の微小な動きではパンしない（クリックと区別する）', () => {
    const { controller, scheduler } = setup();
    const before = controller.getState();
    container.dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 300, clientY: 300, bubbles: true }),
    );
    container.dispatchEvent(
      new PointerEvent('pointermove', { pointerId: 1, clientX: 301, clientY: 301, bubbles: true }),
    );
    scheduler.advance(16);
    expect(controller.getState()).toEqual(before);
    controller.destroy();
  });
});

describe('カーソル中心ズーム', () => {
  it('カーソル下の SVG 座標が固定される', () => {
    const { controller } = setup();
    const client = { x: ORIGIN.x + 137, y: ORIGIN.y + 489 };
    const before = controller.clientToSvg(client);

    controller.zoomAtClient(client, 2.5);
    const after = controller.clientToSvg(client);

    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
    controller.destroy();
  });

  it('ホイールで拡大・縮小する', () => {
    const { controller } = setup();
    const start = controller.scale;

    container.dispatchEvent(
      new WheelEvent('wheel', { deltaY: -240, clientX: 400, clientY: 300, bubbles: true, cancelable: true }),
    );
    expect(controller.scale).toBeGreaterThan(start);

    const zoomed = controller.scale;
    container.dispatchEvent(
      new WheelEvent('wheel', { deltaY: 240, clientX: 400, clientY: 300, bubbles: true, cancelable: true }),
    );
    expect(controller.scale).toBeLessThan(zoomed);
    controller.destroy();
  });

  it('倍率は上限・下限でクランプされる', () => {
    const { controller } = setup();
    controller.zoomAtClient({ x: 400, y: 300 }, 1e6);
    expect(controller.scale).toBeCloseTo(controller.maxScale, 10);

    controller.zoomAtClient({ x: 400, y: 300 }, 1e-9);
    expect(controller.scale).toBeCloseTo(controller.minScale, 10);
    controller.destroy();
  });
});

describe('座標変換', () => {
  it('client 座標と SVG 座標を相互変換できる', () => {
    const { controller } = setup();
    for (const point of [
      { x: ORIGIN.x, y: ORIGIN.y },
      { x: ORIGIN.x + 800, y: ORIGIN.y + 600 },
      { x: ORIGIN.x + 321, y: ORIGIN.y + 123 },
    ]) {
      const svgPoint = controller.clientToSvg(point);
      const back = controller.svgToClient(svgPoint);
      expect(back.x).toBeCloseTo(point.x, 8);
      expect(back.y).toBeCloseTo(point.y, 8);
    }
    controller.destroy();
  });

  it('getScreenCTM が無い環境では解析解にフォールバックする', () => {
    const { controller } = setup();
    const client = { x: ORIGIN.x + 250, y: ORIGIN.y + 250 };
    expect(controller.clientToSvgExact(client)).toEqual(controller.clientToSvg(client));
    controller.destroy();
  });
});

describe('ウィンドウサイズ変更', () => {
  it('表示中心と倍率が維持される', () => {
    const { controller, metrics, svg } = setup();
    controller.setState({ centerX: 700, centerY: 12345, scale: 0.4 });
    const before = controller.getState();

    metrics.size.width = 1200;
    metrics.size.height = 400;
    controller.handleResize();

    const after = controller.getState();
    expect(after.centerX).toBeCloseTo(before.centerX, 10);
    expect(after.centerY).toBeCloseTo(before.centerY, 10);
    expect(after.scale).toBeCloseTo(before.scale, 10);

    // viewBox は新しいアスペクト比で作り直される
    const [, , w, h] = readViewBox(svg);
    expect((w as number) / (h as number)).toBeCloseTo(1200 / 400, 6);
    expect(w as number).toBeCloseTo(1200 / before.scale, 6);
    controller.destroy();
  });

  it('縮小しすぎた場合は下限にクランプされる', () => {
    const { controller, metrics } = setup();
    controller.setState({ centerX: 0, centerY: 0, scale: controller.minScale });
    metrics.size.width = 200;
    metrics.size.height = 150;
    controller.handleResize();
    expect(controller.scale).toBeGreaterThanOrEqual(controller.minScale - 1e-12);
    controller.destroy();
  });
});

describe('視点の復元', () => {
  it('アニメーション付きで目的の表示状態に到達する', async () => {
    const { controller, scheduler } = setup();
    const target = { centerX: 900, centerY: 31234, scale: 1.75 };

    const done = controller.setState(target, { animate: true, durationMs: 100 });
    scheduler.advance(50);
    const midway = controller.getState();
    expect(midway.scale).toBeGreaterThan(0);
    expect(midway.centerY).not.toBeCloseTo(target.centerY, 3);

    scheduler.advance(60);
    await done;

    const final = controller.getState();
    expect(final.centerX).toBeCloseTo(target.centerX, 8);
    expect(final.centerY).toBeCloseTo(target.centerY, 8);
    expect(final.scale).toBeCloseTo(target.scale, 8);
    controller.destroy();
  });

  it('全体表示に戻せる', async () => {
    const { controller } = setup();
    controller.setState({ centerX: 0, centerY: 0, scale: 5 });
    await controller.fit();
    expect(controller.scale).toBeCloseTo(controller.fitScale, 10);
    expect(controller.center.x).toBeCloseTo(CONTENT.x + CONTENT.width / 2, 8);
    controller.destroy();
  });

  it('再描画時に keepView で表示を維持する', () => {
    const { controller } = setup();
    controller.setState({ centerX: 123, centerY: 45678, scale: 0.9 });
    const before = controller.getState();

    const nextSvg = createSvg();
    controller.attach(nextSvg, { ...CONTENT, height: CONTENT.height + 500 }, { keepView: true });

    const after = controller.getState();
    expect(after.centerX).toBeCloseTo(before.centerX, 10);
    expect(after.centerY).toBeCloseTo(before.centerY, 10);
    expect(after.scale).toBeCloseTo(before.scale, 10);
    expect(nextSvg.getAttribute('viewBox')).toBeTruthy();
    controller.destroy();
  });
});

describe('リソース解放', () => {
  it('destroy 後はイベントを受け付けない', () => {
    const { controller, scheduler } = setup();
    const before = controller.getState();
    controller.destroy();

    container.dispatchEvent(
      new WheelEvent('wheel', { deltaY: -500, clientX: 400, clientY: 300, bubbles: true, cancelable: true }),
    );
    scheduler.advance(16);
    expect(controller.getState()).toEqual(before);
    expect(scheduler.pendingCount).toBe(0);
  });
});
