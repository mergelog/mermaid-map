/**
 * ビューポート幾何計算（純粋関数）。
 *
 * 画面座標（CSS ピクセル）と SVG 座標の相互変換は、ViewportController と
 * PinLayer の双方が必要とするため、ここに一本化する。DOM に触れないので
 * Node 上のユニットテストでそのまま検証できる。
 *
 * 前提：ルート `<svg>` はコンテナいっぱいに広がり、viewBox のアスペクト比は
 * 常にコンテナのアスペクト比と一致させる。これにより preserveAspectRatio による
 * レターボックスが発生せず、
 *
 *   screenX = (svgX - viewBox.x) * scale
 *   scale   = containerWidth / viewBox.width = containerHeight / viewBox.height
 *
 * が厳密に成り立つ。
 */
import type { Point, ViewBox, ViewState } from './types.js';

/** コンテナの CSS ピクセルサイズ。 */
export interface Size {
  width: number;
  height: number;
}

/** 0 除算を避けるための下限（コンテナが非表示のときなど）。 */
const MIN_SIZE = 1;

export function normalizeSize(size: Size): Size {
  return {
    width: Number.isFinite(size.width) && size.width > 0 ? size.width : MIN_SIZE,
    height: Number.isFinite(size.height) && size.height > 0 ? size.height : MIN_SIZE,
  };
}

/** 表示状態（中心 + 倍率）とコンテナサイズから viewBox を求める。 */
export function viewStateToViewBox(view: ViewState, size: Size): ViewBox {
  const { width, height } = normalizeSize(size);
  const w = width / view.scale;
  const h = height / view.scale;
  return {
    x: view.centerX - w / 2,
    y: view.centerY - h / 2,
    width: w,
    height: h,
  };
}

/** viewBox とコンテナサイズから表示状態（中心 + 倍率）を求める。 */
export function viewBoxToViewState(viewBox: ViewBox, size: Size): ViewState {
  const { width } = normalizeSize(size);
  return {
    centerX: viewBox.x + viewBox.width / 2,
    centerY: viewBox.y + viewBox.height / 2,
    scale: width / viewBox.width,
  };
}

/**
 * コンテナ内のローカル座標（左上基準の CSS ピクセル）を SVG 座標に変換する。
 * `getScreenCTM()` が使える環境ではそちらを優先するが、結果はこれと一致する。
 */
export function localToSvg(local: Point, view: ViewState, size: Size): Point {
  const { width, height } = normalizeSize(size);
  return {
    x: view.centerX + (local.x - width / 2) / view.scale,
    y: view.centerY + (local.y - height / 2) / view.scale,
  };
}

/** SVG 座標をコンテナ内のローカル座標（左上基準の CSS ピクセル）に変換する。 */
export function svgToLocal(svg: Point, view: ViewState, size: Size): Point {
  const { width, height } = normalizeSize(size);
  return {
    x: width / 2 + (svg.x - view.centerX) * view.scale,
    y: height / 2 + (svg.y - view.centerY) * view.scale,
  };
}

/**
 * 指定したローカル座標を固定したまま倍率だけ変える（カーソル中心ズーム）。
 * ズーム後も `anchorLocal` の位置に同じ SVG 座標が来るような中心を返す。
 */
export function zoomAtLocal(
  view: ViewState,
  anchorLocal: Point,
  nextScale: number,
  size: Size,
): ViewState {
  const { width, height } = normalizeSize(size);
  // ズーム前にアンカー位置が指していた SVG 座標
  const anchorSvg = localToSvg(anchorLocal, view, size);
  return {
    centerX: anchorSvg.x + (width / 2 - anchorLocal.x) / nextScale,
    centerY: anchorSvg.y + (height / 2 - anchorLocal.y) / nextScale,
    scale: nextScale,
  };
}

/** 画面上の移動量（px）だけ表示をずらす（ドラッグ）。 */
export function panByScreen(view: ViewState, dx: number, dy: number): ViewState {
  return {
    centerX: view.centerX - dx / view.scale,
    centerY: view.centerY - dy / view.scale,
    scale: view.scale,
  };
}

/** コンテンツ全体が収まる表示状態を求める。 */
export function fitViewState(content: ViewBox, size: Size, padding = 0.04): ViewState {
  const { width, height } = normalizeSize(size);
  const contentWidth = content.width > 0 ? content.width : MIN_SIZE;
  const contentHeight = content.height > 0 ? content.height : MIN_SIZE;
  const factor = 1 / (1 + Math.max(0, padding) * 2);
  const scale = Math.min(width / contentWidth, height / contentHeight) * factor;
  return {
    centerX: content.x + contentWidth / 2,
    centerY: content.y + contentHeight / 2,
    scale: scale > 0 ? scale : 1,
  };
}

/**
 * 横幅をコンテナに合わせ、コンテンツ上端を画面上端に寄せた表示状態を求める。
 *
 * シーケンス図は「細長く縦に伸びる」形になりやすく、全体表示では
 * 倍率が小さくなりすぎて何も読めない。最初に見せる視点としては
 * 「幅を合わせて先頭から」のほうが実用的なため用意している。
 */
export function fitWidthViewState(
  content: ViewBox,
  size: Size,
  options: { padding?: number; maxScale?: number; topInsetPx?: number } = {},
): ViewState {
  const { width, height } = normalizeSize(size);
  const contentWidth = content.width > 0 ? content.width : MIN_SIZE;
  const contentHeight = content.height > 0 ? content.height : MIN_SIZE;
  const padding = options.padding ?? 0.04;
  const factor = 1 / (1 + Math.max(0, padding) * 2);
  const scale = Math.min(
    (width / contentWidth) * factor,
    options.maxScale ?? Number.POSITIVE_INFINITY,
  );

  const visibleHeight = height / scale;
  // 画面上端に重なる UI（ツールバー）の分だけ下にずらす
  const topInset = (options.topInsetPx ?? 0) / scale;
  // 縦方向にも収まるなら中央に置く。収まらなければ上端に寄せる。
  // 上の余白は「表示領域」に対する割合で取る（コンテンツ高に比例させると
  // 縦長の図で巨大な空白になってしまうため）。
  const centerY =
    visibleHeight >= contentHeight
      ? content.y + contentHeight / 2
      : content.y + visibleHeight / 2 - topInset - visibleHeight * padding;

  return { centerX: content.x + contentWidth / 2, centerY, scale: scale > 0 ? scale : 1 };
}

/**
 * 図を見失わないように表示中心を制限する。
 *
 * ドラッグし続けても、表示領域とコンテンツが `overlapRatio` 分は必ず重なるようにする。
 * ズーム時には適用しない（カーソル位置を厳密に固定する要件を優先するため）。
 */
export function clampCenterToContent(
  view: ViewState,
  content: ViewBox,
  size: Size,
  overlapRatio = 0.25,
): ViewState {
  const { width, height } = normalizeSize(size);
  const halfW = width / (2 * view.scale);
  const halfH = height / (2 * view.scale);
  // 端まで行ったときに表示領域の overlapRatio 分がコンテンツに重なる位置が限界
  const slackX = halfW * (1 - Math.min(1, Math.max(0, overlapRatio)) * 2);
  const slackY = halfH * (1 - Math.min(1, Math.max(0, overlapRatio)) * 2);

  const minX = content.x - slackX;
  const maxX = content.x + content.width + slackX;
  const minY = content.y - slackY;
  const maxY = content.y + content.height + slackY;

  return {
    centerX: clamp(view.centerX, Math.min(minX, maxX), Math.max(minX, maxX)),
    centerY: clamp(view.centerY, Math.min(minY, maxY), Math.max(minY, maxY)),
    scale: view.scale,
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** viewBox 属性値に整形する（桁を落として DOM 更新の文字列長を抑える）。 */
export function formatViewBox(viewBox: ViewBox): string {
  const round = (n: number): number => Math.round(n * 1000) / 1000;
  return `${round(viewBox.x)} ${round(viewBox.y)} ${round(viewBox.width)} ${round(viewBox.height)}`;
}

/** 表示状態が実質的に等しいか（再描画の抑制判定に使う）。 */
export function viewStateEquals(a: ViewState, b: ViewState, epsilon = 1e-6): boolean {
  return (
    Math.abs(a.centerX - b.centerX) < epsilon &&
    Math.abs(a.centerY - b.centerY) < epsilon &&
    Math.abs(a.scale - b.scale) < epsilon
  );
}
