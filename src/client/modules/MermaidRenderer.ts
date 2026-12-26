/**
 * MermaidRenderer: Mermaid ソースから SVG を生成する。
 *
 * - Mermaid 公式 API（`initialize` / `parse` / `render`）だけを使う。
 *   独自パーサーや独自描画は持たない。
 * - 生成された SVG は「コンテナいっぱいに広がる 1 枚」として扱えるように整形し、
 *   幅・高さ属性を外して viewBox を ViewportController に委ねる。
 * - 非同期描画の競合に備え、各描画にトークンを振って古い結果を破棄する。
 */
import mermaid from 'mermaid';
import type { ViewBox } from '../../shared/types.js';

export interface RenderOutput {
  svg: SVGSVGElement;
  /** 生成直後の viewBox（= 図全体の境界）。 */
  content: ViewBox;
  diagramType: string;
  warnings: readonly string[];
}

export class MermaidRenderError extends Error {
  readonly code: string | undefined;

  constructor(message: string, code: string | undefined, cause?: unknown) {
    super(message, { cause });
    this.name = 'MermaidRenderError';
    this.code = code;
  }
}

/**
 * 大規模なシーケンス図を扱うため、既定の上限を引き上げる。
 * 入力はユーザーがローカルで指定したファイルに限られるため、
 * 上限はメモリ保護を目的とした現実的な値にしている。
 */
const LIMITS = {
  maxSourceLength: 4_000_000,
  maxEdges: 100_000,
  maxNodes: 50_000,
  maxOutputLength: 64_000_000,
} as const;

let initialized = false;
let preloaded: Promise<void> | undefined;

/**
 * Mermaid を一度だけ初期化する。
 *
 * Mermaid 13 は図種別ごとにチャンクを遅延ロードするため、
 * 初回描画の待ち時間を削るためにシーケンス図を先読みしておく
 * （他の種別も遅延ロードでそのまま動く）。
 */
export function initializeMermaid(): void {
  if (initialized) return;
  mermaid.initialize({
    startOnLoad: false,
    // 'stricter' は相対リンクのみ許可し、クリックコールバックも無効化する最も安全な設定
    securityLevel: 'stricter',
    /*
     * 図は常にライトテーマで描く（'auto' にしない）。
     *
     * Mermaid 13 の 'auto' は prefers-color-scheme: dark のとき文字色だけを
     * 明色（#e8e9f7）へ反転させるが、参加者ボックスの塗りは
     * fill="#fdf4ff" のようにライト固定のパレットが属性で直接焼き込まれる。
     * 結果、ダークモードでは参加者名が白地に白で読めなくなる。
     *
     * 加えて本アプリは外部で書かれた .mmd を表示するビューアーであり、
     * ソース側の `rect rgb(238, 242, 252)` のような明るい背景指定も
     * ダークテーマの明色テキストと衝突する。
     * 図の見た目を作者の意図（mermaid.live や GitHub と同じライト描画）に
     * 合わせるほうが破綻が少ないため、テーマを固定する。
     * 図の描画領域の背景は styles.css の --canvas 側でライトに揃えている。
     */
    theme: 'default',
    logLevel: 'error',
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif',
    sequence: {
      // 親要素の幅に合わせて縮小させない。寸法はこちらで制御する。
      useMaxWidth: false,
    },
    limits: LIMITS,
  });
  initialized = true;
  preloaded = mermaid.preload({ types: ['sequence'] }).catch(() => undefined);
}

/** シーケンス図のチャンク先読みが終わるまで待つ。 */
export function warmupMermaid(): Promise<void> {
  initializeMermaid();
  return preloaded ?? Promise.resolve();
}

export class MermaidRenderer {
  private token = 0;

  /** 最新の描画トークンを発行する。 */
  nextToken(): number {
    return ++this.token;
  }

  /** `token` が最新かどうか（古い非同期結果の破棄判定）。 */
  isCurrent(token: number): boolean {
    return token === this.token;
  }

  /**
   * SVG を生成する。
   * 戻り値の SVG はまだ DOM に挿入されていない独立した要素。
   */
  async render(source: string, idSuffix: string | number = 0): Promise<RenderOutput> {
    await warmupMermaid();

    let result: Awaited<ReturnType<typeof mermaid.render>>;
    try {
      result = await mermaid.render(`mmd-view-${idSuffix}`, source);
    } catch (error) {
      throw toRenderError(error);
    }

    const svg = parseSvg(result.svg);
    const content = readContentBox(svg, result.width, result.height);
    prepareSvgElement(svg);

    return {
      svg,
      content,
      diagramType: result.diagramType,
      warnings: result.warnings.map((warning) => String(warning.message ?? warning)),
    };
  }
}

/** Mermaid が返した SVG 文字列を要素に変換する。 */
function parseSvg(markup: string): SVGSVGElement {
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
  const parseError = doc.querySelector('parsererror');
  if (parseError) {
    throw new MermaidRenderError('生成された SVG を解析できませんでした', 'SVG_PARSE');
  }
  const svg = doc.documentElement;
  if (!(svg instanceof SVGSVGElement)) {
    throw new MermaidRenderError('生成結果が SVG ではありません', 'SVG_PARSE');
  }
  sanitizeSvg(svg);
  return svg;
}

/**
 * 多層防御としての SVG サニタイズ。
 *
 * Mermaid は securityLevel: 'stricter' で安全な出力を保証しており、
 * シーケンス図の出力に script / foreignObject / use は現れない。
 * それでも万一混入した場合に実行されないよう、
 * スクリプト実行経路（script・iframe・on* 属性・危険なスキームの href）だけを落とす。
 * 描画要素そのものは消さない（消すと正常な図が壊れるため）。
 */
export function sanitizeSvg(root: Element): void {
  for (const element of [root, ...root.querySelectorAll('*')]) {
    const tag = element.tagName.toLowerCase();
    if (tag === 'script' || tag === 'iframe' || tag === 'object' || tag === 'embed') {
      element.remove();
      continue;
    }
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith('on')) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (
        (name === 'href' || name === 'xlink:href' || name === 'src') &&
        !isSafeHref(attribute.value)
      ) {
        element.removeAttribute(attribute.name);
      }
    }
  }
}

function isSafeHref(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  if (trimmed.startsWith('#') || trimmed.startsWith('/') || trimmed.startsWith('./')) return true;
  return !/^[a-z][a-z0-9+.-]*:/.test(trimmed);
}

/** 生成直後の viewBox（なければ width/height）から図全体の境界を読み取る。 */
function readContentBox(svg: SVGSVGElement, width: number, height: number): ViewBox {
  const raw = svg.getAttribute('viewBox');
  if (raw) {
    const parts = raw.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every((value) => Number.isFinite(value))) {
      const [x, y, w, h] = parts as [number, number, number, number];
      if (w > 0 && h > 0) return { x, y, width: w, height: h };
    }
  }
  return { x: 0, y: 0, width: width > 0 ? width : 1, height: height > 0 ? height : 1 };
}

/** コンテナいっぱいに広げ、viewBox 制御に委ねられる形に整える。 */
function prepareSvgElement(svg: SVGSVGElement): void {
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.classList.add('diagram-svg');
  // 表示サイズは CSS 側（.diagram-svg）で 100% にする
  svg.style.removeProperty('max-width');
}

function toRenderError(error: unknown): MermaidRenderError {
  if (error instanceof MermaidRenderError) return error;
  const code = (error as { code?: string } | undefined)?.code;
  const message = error instanceof Error ? error.message : String(error);
  return new MermaidRenderError(message, code, error);
}
