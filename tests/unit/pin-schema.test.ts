/** ピンデータの正規化（破損 JSON / 不正入力への耐性）の検証。 */
import { describe, expect, it } from 'vitest';
import {
  createPinId,
  LIMITS,
  normalizePin,
  normalizePinFile,
  normalizePins,
} from '../../src/shared/pin-schema.js';

const validPin = {
  id: 'p-abc123',
  name: 'ログイン開始',
  memo: 'ここから認証フロー',
  x: 120.5,
  y: 3400,
  viewBox: { x: 0, y: 3000, width: 800, height: 600 },
  view: { centerX: 400, centerY: 3300, scale: 1.25 },
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
  sourceHash: 'abc123',
};

const BELL = String.fromCharCode(0x07);
const NUL = String.fromCharCode(0x00);

describe('normalizePin', () => {
  it('正常なピンはそのまま通る', () => {
    expect(normalizePin(validPin)).toEqual(validPin);
  });

  it('ID が無い・不正な場合は null', () => {
    expect(normalizePin({ ...validPin, id: undefined })).toBeNull();
    expect(normalizePin({ ...validPin, id: '../etc/passwd' })).toBeNull();
    expect(normalizePin({ ...validPin, id: '' })).toBeNull();
    expect(normalizePin(null)).toBeNull();
    expect(normalizePin('x')).toBeNull();
  });

  it('数値が壊れていても安全な既定値に落ちる', () => {
    const pin = normalizePin({
      ...validPin,
      x: 'NaN',
      y: Number.POSITIVE_INFINITY,
      view: { centerX: null, centerY: undefined, scale: -3 },
      viewBox: { x: 'a', y: 'b', width: 0, height: -1 },
    });
    expect(pin).not.toBeNull();
    expect(Number.isFinite(pin!.x)).toBe(true);
    expect(Number.isFinite(pin!.y)).toBe(true);
    expect(pin!.view.scale).toBeGreaterThan(0);
    expect(pin!.viewBox.width).toBeGreaterThan(0);
    expect(pin!.viewBox.height).toBeGreaterThan(0);
  });

  it('名前とメモは長さ制限と制御文字除去がかかる', () => {
    const pin = normalizePin({
      ...validPin,
      name: `a${'b'.repeat(500)}`,
      memo: `line1\nline2${BELL}${NUL}`,
    });
    expect(pin!.name).toHaveLength(LIMITS.maxNameLength);
    expect(pin!.memo).toBe('line1\nline2');
  });

  it('スクリプトらしき文字列も文字列として保持する（描画側で textContent 固定のため）', () => {
    const pin = normalizePin({ ...validPin, name: '<img src=x onerror=alert(1)>' });
    expect(pin!.name).toBe('<img src=x onerror=alert(1)>');
  });

  it('日付が不正なら現在時刻で補完される', () => {
    const pin = normalizePin({ ...validPin, createdAt: 'not-a-date', updatedAt: 42 });
    expect(Number.isNaN(Date.parse(pin!.createdAt))).toBe(false);
    expect(pin!.updatedAt).toBe(pin!.createdAt);
  });
});

describe('normalizePins', () => {
  it('不正な要素を落とし、ID 重複を除去する', () => {
    const pins = normalizePins([
      validPin,
      { ...validPin, name: '重複' },
      null,
      { id: 'bad id' },
      { ...validPin, id: 'p-def456' },
    ]);
    expect(pins.map((pin) => pin.id)).toEqual(['p-abc123', 'p-def456']);
    expect(pins[0]!.name).toBe('ログイン開始');
  });

  it('配列でなければ空になる', () => {
    expect(normalizePins(undefined)).toEqual([]);
    expect(normalizePins({ pins: [] })).toEqual([]);
  });

  it('件数上限で打ち切られる', () => {
    const many = Array.from({ length: LIMITS.maxPins + 50 }, (_, index) => ({
      ...validPin,
      id: `p-${index}`,
    }));
    expect(normalizePins(many)).toHaveLength(LIMITS.maxPins);
  });
});

describe('normalizePinFile', () => {
  it('壊れた中身でも空のファイルとして扱える', () => {
    expect(normalizePinFile('garbage', 'a.mmd')).toEqual({ version: 1, target: 'a.mmd', pins: [] });
    expect(normalizePinFile({ version: 99, pins: 'x' }, 'a.mmd').version).toBe(1);
  });
});

describe('createPinId', () => {
  it('ID 形式を満たし、重複しにくい', () => {
    const ids = new Set(Array.from({ length: 500 }, () => createPinId()));
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      expect(normalizePin({ ...validPin, id })).not.toBeNull();
    }
    expect(ids.size).toBeGreaterThan(400);
  });
});
