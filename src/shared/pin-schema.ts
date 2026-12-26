/**
 * ピンデータの検証・正規化。
 *
 * JSON ファイルは外部から（手編集や別ツールで）壊される可能性があり、
 * API のリクエストボディも信用できないため、読み書きの境界で必ず通す。
 * XSS 対策の最終防衛線は「描画時に textContent を使う」ことだが、
 * ここでも型と長さを厳格に正規化しておく。
 */
import { PIN_FILE_VERSION, type Pin, type PinFile, type ViewBox, type ViewState } from './types.js';

export const LIMITS = {
  maxPins: 2000,
  maxNameLength: 200,
  maxMemoLength: 4000,
  maxIdLength: 64,
  maxHashLength: 128,
} as const;

/** ピン ID に許可する文字（ファイル名や DOM の id に埋め込むため厳格に）。 */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const ALLOWED_WHITESPACE = new Set(['\n', '\r', '\t']);

/** 改行・タブ以外の制御文字を取り除く。 */
function stripControlChars(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code < 0x20 || code === 0x7f) && !ALLOWED_WHITESPACE.has(ch)) continue;
    out += ch;
  }
  return out;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function toFiniteNumber(value: unknown, fallback: number): number {
  return isFiniteNumber(value) ? value : fallback;
}

/** 制御文字を取り除き、長さを制限した文字列にする。 */
function toSafeString(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  const cleaned = stripControlChars(value);
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

function normalizeViewBox(value: unknown): ViewBox {
  const raw = (value ?? {}) as Partial<ViewBox>;
  const width = toFiniteNumber(raw.width, 1);
  const height = toFiniteNumber(raw.height, 1);
  return {
    x: toFiniteNumber(raw.x, 0),
    y: toFiniteNumber(raw.y, 0),
    width: width > 0 ? width : 1,
    height: height > 0 ? height : 1,
  };
}

function normalizeViewState(value: unknown, fallbackFrom: ViewBox): ViewState {
  const raw = (value ?? {}) as Partial<ViewState>;
  const scale = toFiniteNumber(raw.scale, 0);
  return {
    centerX: toFiniteNumber(raw.centerX, fallbackFrom.x + fallbackFrom.width / 2),
    centerY: toFiniteNumber(raw.centerY, fallbackFrom.y + fallbackFrom.height / 2),
    // scale が壊れている場合は viewBox から復元できないため等倍にフォールバックする
    scale: scale > 0 ? scale : 1,
  };
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

/**
 * 任意の値を Pin として正規化する。ID が復元できない場合のみ `null`。
 * （ID はクライアントが採番する。サーバー側で振り直すと参照が壊れるため）
 */
export function normalizePin(value: unknown): Pin | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;

  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!ID_PATTERN.test(id)) return null;

  const viewBox = normalizeViewBox(raw.viewBox);
  const now = new Date().toISOString();
  const createdAt = isIsoDate(raw.createdAt) ? raw.createdAt : now;

  return {
    id,
    name: toSafeString(raw.name, LIMITS.maxNameLength),
    memo: toSafeString(raw.memo, LIMITS.maxMemoLength),
    x: toFiniteNumber(raw.x, viewBox.x + viewBox.width / 2),
    y: toFiniteNumber(raw.y, viewBox.y + viewBox.height / 2),
    viewBox,
    view: normalizeViewState(raw.view, viewBox),
    createdAt,
    updatedAt: isIsoDate(raw.updatedAt) ? raw.updatedAt : createdAt,
    sourceHash: toSafeString(raw.sourceHash, LIMITS.maxHashLength),
  };
}

/** ピン配列を正規化する。不正な要素は捨て、ID の重複は先勝ちで除去する。 */
export function normalizePins(value: unknown): Pin[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const pins: Pin[] = [];
  for (const entry of value) {
    if (pins.length >= LIMITS.maxPins) break;
    const pin = normalizePin(entry);
    if (!pin || seen.has(pin.id)) continue;
    seen.add(pin.id);
    pins.push(pin);
  }
  return pins;
}

/** 任意の値を PinFile として正規化する。 */
export function normalizePinFile(value: unknown, target: string): PinFile {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  return {
    version: PIN_FILE_VERSION,
    target,
    pins: normalizePins(raw.pins),
  };
}

/** ピン ID を生成する（`ID_PATTERN` を満たす形式）。 */
export function createPinId(random: () => number = Math.random): string {
  const time = Date.now().toString(36);
  const rand = Math.floor(random() * 0x100000000)
    .toString(36)
    .padStart(7, '0');
  return `p-${time}-${rand}`.slice(0, LIMITS.maxIdLength);
}
