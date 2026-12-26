/**
 * クライアント／サーバーで共有する型定義。
 * ここには DOM / Node いずれの API にも依存しないものだけを置く。
 */

/** SVG 座標系の点。 */
export interface Point {
  x: number;
  y: number;
}

/** SVG の viewBox。 */
export interface ViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * ビューポートの論理状態。
 * - `centerX` / `centerY` : 画面中央に来る SVG 座標
 * - `scale` : SVG 1 単位あたりの画面ピクセル数（1 = 等倍）
 *
 * viewBox ではなく「中心 + 倍率」を正とすることで、
 * ウィンドウサイズが変わっても中心と倍率をそのまま維持できる。
 */
export interface ViewState {
  centerX: number;
  centerY: number;
  scale: number;
}

/** ブックマーク（ピン）1 件。 */
export interface Pin {
  /** 一意な ID。 */
  id: string;
  /** 表示名。 */
  name: string;
  /** メモ（自由記述）。 */
  memo: string;
  /** ピンを打った SVG 座標。 */
  x: number;
  y: number;
  /** 登録時の viewBox（参考情報 / 互換のために保持）。 */
  viewBox: ViewBox;
  /** 登録時の表示中心と拡大率（視点復元に使う正の情報）。 */
  view: ViewState;
  /** 登録日時（ISO 8601）。 */
  createdAt: string;
  /** 最終更新日時（ISO 8601）。 */
  updatedAt: string;
  /** 登録時の Mermaid ソースのハッシュ。 */
  sourceHash: string;
}

/** `*.mmd.pins.json` の中身。 */
export interface PinFile {
  version: 1;
  /** 対象 Mermaid ファイル名（basename のみ。移動しても壊れないようにするため）。 */
  target: string;
  pins: Pin[];
}

/** `GET /api/state` のレスポンス。 */
export interface StatePayload {
  file: {
    name: string;
    pinsName: string;
  };
  source: string;
  hash: string;
  mtimeMs: number;
  pins: Pin[];
}

/** `GET /api/source` のレスポンス。 */
export interface SourcePayload {
  source: string;
  hash: string;
  mtimeMs: number;
}

/** SSE でサーバーからクライアントへ送るイベント。 */
export type ServerEvent =
  | { type: 'hello'; hash: string; mtimeMs: number }
  | { type: 'source-changed'; hash: string; mtimeMs: number }
  | { type: 'source-missing' }
  | { type: 'ping' };

export const PIN_FILE_VERSION = 1 as const;
