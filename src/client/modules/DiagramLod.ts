/**
 * DiagramLod: 拡大率に応じた表示詳細度（Level of Detail）の制御。
 *
 * 【計測に基づく根拠】
 * 1,000 メッセージ（SVG 要素 6,514 / うち text 2,148）の図で viewBox を毎フレーム
 * 書き換えた場合のフレーム間隔を Chrome で実測した結果は次のとおり:
 *
 *   何も表示しない基準            : p50 16.7ms (60fps)
 *   そのまま                      : p50 35〜76ms
 *   text だけ非表示にする         : p50 16.6ms (60fps)
 *   CSS transform で動かす        : p50 70ms   （viewBox と同等。改善しない）
 *   画面外の行を display:none     : p50 35.9ms （改善しない）
 *   text-rendering/shape-rendering: p50 35〜57ms（改善しない）
 *
 * つまりボトルネックは viewBox の更新コストでも画面外要素でもなく、
 * Chrome における SVG テキストの処理コストだった。
 * そこで地図アプリと同じく「読めない大きさのラベルは描かない」方針を採る。
 * メッセージ本文と連番だけを対象にし、参加者名とノートは残すことで、
 * 縮小時でも全体構造の手がかりは失わない。
 */

export interface DiagramLodOptions {
  /** これより小さい実効文字サイズ（px）ではラベルを隠す。 */
  minReadablePx?: number;
  /** Mermaid の既定フォントサイズ（px）。 */
  baseFontPx?: number;
  onChange?: (labelsHidden: boolean) => void;
}

const HIDDEN_CLASS = 'is-labels-hidden';

export class DiagramLod {
  private readonly minReadablePx: number;
  private readonly baseFontPx: number;
  private readonly onChange: ((labelsHidden: boolean) => void) | undefined;

  private svg: SVGSVGElement | undefined;
  private hidden = false;

  constructor(options: DiagramLodOptions = {}) {
    this.minReadablePx = options.minReadablePx ?? 5;
    this.baseFontPx = options.baseFontPx ?? 14;
    this.onChange = options.onChange;
  }

  /** 制御対象の SVG を差し替える。 */
  attach(svg: SVGSVGElement | undefined): void {
    this.svg = svg;
    this.apply(this.hidden, { force: true });
  }

  /** 現在ラベルを隠しているか。 */
  get labelsHidden(): boolean {
    return this.hidden;
  }

  /** ラベルが読める最小の倍率。 */
  get readableScale(): number {
    return this.minReadablePx / this.baseFontPx;
  }

  /** 倍率に応じて詳細度を更新する。クラスを 1 つ付け外しするだけ。 */
  update(scale: number): void {
    this.apply(scale * this.baseFontPx < this.minReadablePx);
  }

  private apply(hidden: boolean, options: { force?: boolean } = {}): void {
    const changed = hidden !== this.hidden;
    this.hidden = hidden;
    if (!changed && !options.force) return;
    this.svg?.classList.toggle(HIDDEN_CLASS, hidden);
    if (changed) this.onChange?.(hidden);
  }
}
