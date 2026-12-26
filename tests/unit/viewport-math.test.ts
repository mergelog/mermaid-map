/**
 * 画面座標と SVG 座標の相互変換、カーソル中心ズーム、全体表示の検証。
 */
import { describe, expect, it } from 'vitest';
import {
  clampCenterToContent,
  fitViewState,
  fitWidthViewState,
  localToSvg,
  panByScreen,
  svgToLocal,
  viewBoxToViewState,
  viewStateToViewBox,
  zoomAtLocal,
} from '../../src/shared/viewport-math.js';
import type { ViewState } from '../../src/shared/types.js';

const SIZE = { width: 800, height: 600 };

describe('viewStateToViewBox / viewBoxToViewState', () => {
  it('viewBox のアスペクト比がコンテナと一致する', () => {
    const viewBox = viewStateToViewBox({ centerX: 100, centerY: 50, scale: 2 }, SIZE);
    expect(viewBox).toEqual({ x: 100 - 200, y: 50 - 150, width: 400, height: 300 });
    expect(viewBox.width / viewBox.height).toBeCloseTo(SIZE.width / SIZE.height, 10);
  });

  it('viewState -> viewBox -> viewState で元に戻る', () => {
    const view: ViewState = { centerX: -37.5, centerY: 912.25, scale: 0.0375 };
    const restored = viewBoxToViewState(viewStateToViewBox(view, SIZE), SIZE);
    expect(restored.centerX).toBeCloseTo(view.centerX, 10);
    expect(restored.centerY).toBeCloseTo(view.centerY, 10);
    expect(restored.scale).toBeCloseTo(view.scale, 10);
  });

  it('コンテナサイズが 0 でも破綻しない', () => {
    const viewBox = viewStateToViewBox({ centerX: 0, centerY: 0, scale: 1 }, { width: 0, height: 0 });
    expect(Number.isFinite(viewBox.width)).toBe(true);
    expect(viewBox.width).toBeGreaterThan(0);
  });
});

describe('localToSvg / svgToLocal', () => {
  const view: ViewState = { centerX: 500, centerY: 2000, scale: 0.25 };

  it('画面中央は表示中心に対応する', () => {
    expect(localToSvg({ x: 400, y: 300 }, view, SIZE)).toEqual({ x: 500, y: 2000 });
  });

  it('相互変換が可逆である', () => {
    for (const point of [
      { x: 0, y: 0 },
      { x: 800, y: 600 },
      { x: 123.4, y: 567.8 },
    ]) {
      const svg = localToSvg(point, view, SIZE);
      const back = svgToLocal(svg, view, SIZE);
      expect(back.x).toBeCloseTo(point.x, 9);
      expect(back.y).toBeCloseTo(point.y, 9);
    }
  });

  it('倍率どおりの距離になる', () => {
    const a = localToSvg({ x: 0, y: 0 }, view, SIZE);
    const b = localToSvg({ x: 100, y: 0 }, view, SIZE);
    // 画面 100px は SVG 座標で 100 / scale
    expect(b.x - a.x).toBeCloseTo(100 / view.scale, 9);
  });
});

describe('zoomAtLocal', () => {
  const view: ViewState = { centerX: 500, centerY: 2000, scale: 0.25 };

  it('カーソル位置の SVG 座標が動かない', () => {
    for (const anchor of [
      { x: 0, y: 0 },
      { x: 800, y: 600 },
      { x: 137, y: 489 },
      { x: 400, y: 300 },
    ]) {
      const before = localToSvg(anchor, view, SIZE);
      for (const factor of [1.2, 0.5, 4, 0.1]) {
        const next = zoomAtLocal(view, anchor, view.scale * factor, SIZE);
        const after = localToSvg(anchor, next, SIZE);
        expect(after.x).toBeCloseTo(before.x, 8);
        expect(after.y).toBeCloseTo(before.y, 8);
        expect(next.scale).toBeCloseTo(view.scale * factor, 10);
      }
    }
  });

  it('画面中央でのズームは中心を変えない', () => {
    const next = zoomAtLocal(view, { x: 400, y: 300 }, 1, SIZE);
    expect(next.centerX).toBeCloseTo(view.centerX, 10);
    expect(next.centerY).toBeCloseTo(view.centerY, 10);
  });

  it('連続ズームでアンカーがずれない', () => {
    const anchor = { x: 210, y: 90 };
    const expected = localToSvg(anchor, view, SIZE);
    let current = view;
    for (let i = 0; i < 50; i += 1) {
      current = zoomAtLocal(current, anchor, current.scale * 1.07, SIZE);
    }
    const actual = localToSvg(anchor, current, SIZE);
    expect(actual.x).toBeCloseTo(expected.x, 6);
    expect(actual.y).toBeCloseTo(expected.y, 6);
  });
});

describe('panByScreen', () => {
  it('画面上の移動量どおりに図がついてくる', () => {
    const view: ViewState = { centerX: 0, centerY: 0, scale: 0.5 };
    const moved = panByScreen(view, 100, -50);
    expect(moved.centerX).toBeCloseTo(-200, 10);
    expect(moved.centerY).toBeCloseTo(100, 10);
    expect(moved.scale).toBe(view.scale);
  });

  it('掴んだ点が指に追従する', () => {
    const view: ViewState = { centerX: 10, centerY: 20, scale: 2 };
    const grabbed = { x: 300, y: 200 };
    const svgUnderCursor = localToSvg(grabbed, view, SIZE);
    const dx = 73;
    const dy = -42;
    const moved = panByScreen(view, dx, dy);
    const nowAt = svgToLocal(svgUnderCursor, moved, SIZE);
    expect(nowAt.x).toBeCloseTo(grabbed.x + dx, 8);
    expect(nowAt.y).toBeCloseTo(grabbed.y + dy, 8);
  });
});

describe('fitViewState', () => {
  it('コンテンツ全体が収まる', () => {
    const content = { x: -50, y: -50, width: 2000, height: 50000 };
    const view = fitViewState(content, SIZE, 0);
    const viewBox = viewStateToViewBox(view, SIZE);
    expect(viewBox.x).toBeLessThanOrEqual(content.x + 1e-6);
    expect(viewBox.y).toBeLessThanOrEqual(content.y + 1e-6);
    expect(viewBox.x + viewBox.width).toBeGreaterThanOrEqual(content.x + content.width - 1e-6);
    expect(viewBox.y + viewBox.height).toBeGreaterThanOrEqual(content.y + content.height - 1e-6);
    expect(view.centerX).toBeCloseTo(950, 10);
    expect(view.centerY).toBeCloseTo(24950, 10);
  });

  it('余白ぶん縮小される', () => {
    const content = { x: 0, y: 0, width: 800, height: 600 };
    expect(fitViewState(content, SIZE, 0).scale).toBeCloseTo(1, 10);
    expect(fitViewState(content, SIZE, 0.25).scale).toBeCloseTo(1 / 1.5, 10);
  });
});

describe('fitWidthViewState', () => {
  it('横幅を合わせ、図の先頭が画面上端付近に来る', () => {
    // シーケンス図によくある「細長く縦に伸びる」形
    const content = { x: -50, y: -50, width: 2000, height: 26000 };
    const view = fitWidthViewState(content, SIZE, { padding: 0.04 });
    const viewBox = viewStateToViewBox(view, SIZE);

    // 横は収まっている
    expect(viewBox.x).toBeLessThanOrEqual(content.x);
    expect(viewBox.x + viewBox.width).toBeGreaterThanOrEqual(content.x + content.width);

    // 上端は画面の上のほうにある（余白は表示高さの数％にとどまる）
    const topGap = content.y - viewBox.y;
    expect(topGap).toBeGreaterThan(0);
    expect(topGap).toBeLessThan(viewBox.height * 0.1);

    // 全体表示よりはるかに拡大されている
    expect(view.scale).toBeGreaterThan(fitViewState(content, SIZE).scale * 5);
  });

  it('縦にも収まる図は中央に置く', () => {
    const content = { x: 0, y: 0, width: 800, height: 300 };
    const view = fitWidthViewState(content, SIZE, { padding: 0 });
    expect(view.centerY).toBeCloseTo(150, 10);
    expect(view.centerX).toBeCloseTo(400, 10);
  });

  it('maxScale を超えて拡大しない', () => {
    const content = { x: 0, y: 0, width: 50, height: 4000 };
    const view = fitWidthViewState(content, SIZE, { maxScale: 4 });
    expect(view.scale).toBeLessThanOrEqual(4);
  });
});

describe('clampCenterToContent', () => {
  const content = { x: 0, y: 0, width: 2000, height: 20000 };

  it('コンテンツ内の中心はそのまま通る', () => {
    const view = { centerX: 1000, centerY: 10000, scale: 1 };
    expect(clampCenterToContent(view, content, SIZE)).toEqual(view);
  });

  it('遠くへ離れても表示領域の一部がコンテンツに重なる', () => {
    const view = { centerX: 999999, centerY: -999999, scale: 0.5 };
    const clamped = clampCenterToContent(view, content, SIZE, 0.25);
    const viewBox = viewStateToViewBox(clamped, SIZE);

    const overlapX =
      Math.min(viewBox.x + viewBox.width, content.x + content.width) -
      Math.max(viewBox.x, content.x);
    const overlapY =
      Math.min(viewBox.y + viewBox.height, content.y + content.height) -
      Math.max(viewBox.y, content.y);

    expect(overlapX).toBeGreaterThan(viewBox.width * 0.24);
    expect(overlapY).toBeGreaterThan(viewBox.height * 0.24);
  });

  it('倍率は変えない', () => {
    const view = { centerX: -500000, centerY: 500000, scale: 3.25 };
    expect(clampCenterToContent(view, content, SIZE).scale).toBe(3.25);
  });
});
