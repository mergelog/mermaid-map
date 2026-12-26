/**
 * ViewportController: パン・ズーム・座標変換・視点移動。
 *
 * Mermaid には依存しない汎用の SVG ビューポート制御モジュール。
 * 対象となる `<svg>` 要素と、その内容の境界（content box）を与えるだけで動く。
 *
 * 設計上の要点
 * - 状態の正は viewBox ではなく「表示中心 + 倍率(ViewState)」。
 *   こうするとウィンドウサイズが変わっても中心と倍率をそのまま維持できる。
 * - viewBox のアスペクト比は常にコンテナと一致させるため、
 *   画面座標と SVG 座標の変換は厳密な一次式になる（viewport-math.ts）。
 * - DOM への書き込み（viewBox 属性）は requestAnimationFrame で 1 フレーム 1 回に束ねる。
 * - パン・ズームでは SVG を再生成しない。属性 1 つの書き換えだけで済ませる。
 */
import type { Point, ViewBox, ViewState } from '../../shared/types.js';
import {
  clamp,
  clampCenterToContent,
  fitViewState,
  fitWidthViewState,
  formatViewBox,
  localToSvg,
  type Size,
  svgToLocal,
  viewStateEquals,
  viewStateToViewBox,
  zoomAtLocal,
} from '../../shared/viewport-math.js';

/** コンテナの寸法と原点の取得方法（テストから差し替えられるようにしている）。 */
export interface ViewportMetrics {
  getSize(): Size;
  /** コンテナ左上のビューポート座標（client 座標系）。 */
  getOrigin(): Point;
}

export interface ViewportControllerOptions {
  /** パン・ズーム操作を受け付ける要素。SVG はこの中に配置する。 */
  container: HTMLElement;
  metrics?: ViewportMetrics;
  /** 入力イベントを購読するか（既定: true）。 */
  interactive?: boolean;
  /** 表示状態が変わるたびに呼ばれる。 */
  onChange?: (view: ViewState) => void;
  /** ホイール 1 ノッチあたりのズーム感度。 */
  wheelSensitivity?: number;
  /** 全体表示に対する最小倍率の比。 */
  minScaleRatio?: number;
  maxScale?: number;
  /** アニメーション時間（ms）。 */
  animationMs?: number;
  /** 画面上端に重なる UI の高さ（px）。初期表示の位置決めに使う。 */
  topInsetPx?: number;
  /** rAF の差し替え（テスト用）。 */
  scheduler?: {
    request: (callback: FrameRequestCallback) => number;
    cancel: (handle: number) => void;
    now: () => number;
  };
}

const DEFAULTS = {
  wheelSensitivity: 0.0022,
  minScaleRatio: 0.25,
  maxScale: 16,
  animationMs: 520,
  topInsetPx: 0,
} as const;

/** ドラッグ時に表示領域とコンテンツが最低限重なる割合。 */
const PAN_OVERLAP_RATIO = 0.25;

/** ドラッグとみなすまでの移動量（クリックとの区別用）。 */
const DRAG_THRESHOLD_PX = 3;

export class ViewportController {
  private readonly container: HTMLElement;
  private readonly metrics: ViewportMetrics;
  private readonly options: Required<
    Pick<
      ViewportControllerOptions,
      'wheelSensitivity' | 'minScaleRatio' | 'maxScale' | 'animationMs' | 'topInsetPx'
    >
  >;
  private readonly scheduler: NonNullable<ViewportControllerOptions['scheduler']>;
  private readonly onChange: ((view: ViewState) => void) | undefined;

  private svg: SVGSVGElement | undefined;
  private content: ViewBox = { x: 0, y: 0, width: 1, height: 1 };
  private view: ViewState = { centerX: 0.5, centerY: 0.5, scale: 1 };

  /** 未反映の DOM 更新があるか。 */
  private frameHandle = 0;
  private animationHandle = 0;
  private resizeObserver: ResizeObserver | undefined;
  private readonly pointers = new Map<number, Point>();
  private dragOrigin: { pointerId: number; client: Point; view: ViewState } | undefined;
  private dragging = false;
  private pinchDistance = 0;
  private disposed = false;
  private readonly cleanups: Array<() => void> = [];

  constructor(options: ViewportControllerOptions) {
    this.container = options.container;
    this.metrics = options.metrics ?? createDomMetrics(options.container);
    this.onChange = options.onChange;
    this.options = {
      wheelSensitivity: options.wheelSensitivity ?? DEFAULTS.wheelSensitivity,
      minScaleRatio: options.minScaleRatio ?? DEFAULTS.minScaleRatio,
      maxScale: options.maxScale ?? DEFAULTS.maxScale,
      animationMs: options.animationMs ?? DEFAULTS.animationMs,
      topInsetPx: options.topInsetPx ?? DEFAULTS.topInsetPx,
    };
    this.scheduler = options.scheduler ?? {
      request: (callback) => requestAnimationFrame(callback),
      cancel: (handle) => cancelAnimationFrame(handle),
      now: () => performance.now(),
    };

    if (options.interactive !== false) {
      this.bindInput();
      this.observeResize();
    }
  }

  // ---------------------------------------------------------------- 状態

  getState(): ViewState {
    return { ...this.view };
  }

  get scale(): number {
    return this.view.scale;
  }

  get center(): Point {
    return { x: this.view.centerX, y: this.view.centerY };
  }

  get contentBox(): ViewBox {
    return { ...this.content };
  }

  /** 現在の表示状態に対応する viewBox。 */
  get viewBox(): ViewBox {
    return viewStateToViewBox(this.view, this.metrics.getSize());
  }

  /** コンテナの CSS ピクセルサイズ。 */
  getViewportSize(): Size {
    return this.metrics.getSize();
  }

  /** 全体表示になる倍率。 */
  get fitScale(): number {
    return fitViewState(this.content, this.metrics.getSize()).scale;
  }

  get minScale(): number {
    return Math.max(1e-4, this.fitScale * this.options.minScaleRatio);
  }

  get maxScale(): number {
    return this.options.maxScale;
  }

  /**
   * 制御対象の SVG を差し替える。
   * 再描画時は `keepView: true` で呼ぶと表示中心と倍率が維持される。
   */
  attach(
    svg: SVGSVGElement | undefined,
    content: ViewBox,
    options: { keepView?: boolean; initial?: 'fit' | 'fit-width' } = {},
  ): void {
    this.cancelAnimation();
    this.svg = svg;
    this.content = { ...content };
    if (svg) {
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    }
    if (options.keepView) {
      void this.setState(this.view, { clampScale: true });
    } else if (options.initial === 'fit-width') {
      void this.fitWidth();
    } else {
      void this.fit();
    }
    this.flush();
  }

  detach(): void {
    this.cancelAnimation();
    this.svg = undefined;
  }

  /** 表示状態を設定する。`animate: true` で滑らかに移動する。 */
  setState(
    next: ViewState,
    options: {
      animate?: boolean | undefined;
      clampScale?: boolean | undefined;
      durationMs?: number | undefined;
    } = {},
  ): Promise<void> {
    const target: ViewState = {
      centerX: next.centerX,
      centerY: next.centerY,
      scale:
        options.clampScale === false
          ? next.scale
          : clamp(next.scale, this.minScale, this.maxScale),
    };

    if (!options.animate) {
      this.cancelAnimation();
      this.commit(target);
      return Promise.resolve();
    }
    return this.animateTo(target, options.durationMs ?? this.options.animationMs);
  }

  /** 全体表示にする。 */
  fit(options: { animate?: boolean | undefined } = {}): Promise<void> {
    const target = fitViewState(this.content, this.metrics.getSize());
    return this.setState(target, { animate: options.animate, clampScale: false });
  }

  /** 横幅を合わせ、図の先頭（上端）を表示する。 */
  fitWidth(options: { animate?: boolean | undefined } = {}): Promise<void> {
    const target = fitWidthViewState(this.content, this.metrics.getSize(), {
      maxScale: this.options.maxScale,
      topInsetPx: this.options.topInsetPx,
    });
    return this.setState(target, { animate: options.animate, clampScale: false });
  }

  /** 画面上の移動量（px）だけパンする。図を見失わない範囲に制限する。 */
  panByScreen(dx: number, dy: number): void {
    this.commit(
      this.clampPan({
        centerX: this.view.centerX - dx / this.view.scale,
        centerY: this.view.centerY - dy / this.view.scale,
        scale: this.view.scale,
      }),
    );
  }

  /** パン後の表示中心を、コンテンツと一定以上重なる範囲へ丸める。 */
  private clampPan(view: ViewState): ViewState {
    return clampCenterToContent(view, this.content, this.metrics.getSize(), PAN_OVERLAP_RATIO);
  }

  /** 画面上の座標（client 座標）を中心に倍率を factor 倍する。 */
  zoomAtClient(clientPoint: Point, factor: number): void {
    const nextScale = clamp(this.view.scale * factor, this.minScale, this.maxScale);
    if (nextScale === this.view.scale) return;
    const local = this.clientToLocal(clientPoint);
    this.commit(zoomAtLocal(this.view, local, nextScale, this.metrics.getSize()));
  }

  /** 画面中央を基準に倍率を factor 倍する。 */
  zoomByFactor(factor: number, options: { animate?: boolean | undefined } = {}): Promise<void> {
    const nextScale = clamp(this.view.scale * factor, this.minScale, this.maxScale);
    return this.setState({ ...this.view, scale: nextScale }, { animate: options.animate });
  }

  // ------------------------------------------------------------ 座標変換

  /** client 座標 → コンテナ内ローカル座標。 */
  clientToLocal(clientPoint: Point): Point {
    const origin = this.metrics.getOrigin();
    return { x: clientPoint.x - origin.x, y: clientPoint.y - origin.y };
  }

  /** コンテナ内ローカル座標 → client 座標。 */
  localToClient(local: Point): Point {
    const origin = this.metrics.getOrigin();
    return { x: local.x + origin.x, y: local.y + origin.y };
  }

  /**
   * client 座標 → SVG 座標（解析解）。
   * レイアウトを強制しないため、毎フレーム呼ばれる用途（PinLayer）はこちらを使う。
   */
  clientToSvg(clientPoint: Point): Point {
    return localToSvg(this.clientToLocal(clientPoint), this.view, this.metrics.getSize());
  }

  /** SVG 座標 → client 座標（解析解）。 */
  svgToClient(svgPoint: Point): Point {
    return this.localToClient(svgToLocal(svgPoint, this.view, this.metrics.getSize()));
  }

  /** SVG 座標 → コンテナ内ローカル座標（解析解）。PinLayer が使う。 */
  svgToLocalPoint(svgPoint: Point): Point {
    return svgToLocal(svgPoint, this.view, this.metrics.getSize());
  }

  /**
   * client 座標 → SVG 座標（`getScreenCTM()` による厳密解）。
   * CSS 変換やデバイスピクセル比の影響まで含めて実際の描画行列から逆算する。
   * レイアウトを強制するので、ピン追加のような単発の操作でのみ使う。
   */
  clientToSvgExact(clientPoint: Point): Point {
    const svg = this.svg;
    if (svg && typeof svg.getScreenCTM === 'function') {
      // 未反映の viewBox があると CTM が 1 フレーム古くなるため先に反映する
      this.flush();
      const ctm = svg.getScreenCTM();
      if (ctm) {
        const point = new DOMPoint(clientPoint.x, clientPoint.y).matrixTransform(ctm.inverse());
        return { x: point.x, y: point.y };
      }
    }
    return this.clientToSvg(clientPoint);
  }

  // ------------------------------------------------------------ 内部処理

  /** 表示状態を更新し、DOM 反映を次フレームに予約する。 */
  private commit(next: ViewState): void {
    if (this.disposed) return;
    if (viewStateEquals(this.view, next)) return;
    this.view = next;
    this.scheduleFrame();
    this.onChange?.(this.getState());
  }

  private scheduleFrame(): void {
    if (this.frameHandle) return;
    this.frameHandle = this.scheduler.request(() => {
      this.frameHandle = 0;
      this.applyViewBox();
    });
  }

  /** 予約済みの DOM 更新を即座に反映する。 */
  flush(): void {
    if (this.frameHandle) {
      this.scheduler.cancel(this.frameHandle);
      this.frameHandle = 0;
    }
    this.applyViewBox();
  }

  private applyViewBox(): void {
    const svg = this.svg;
    if (!svg) return;
    svg.setAttribute('viewBox', formatViewBox(this.viewBox));
  }

  private animateTo(target: ViewState, durationMs: number): Promise<void> {
    this.cancelAnimation();
    const from = this.view;
    if (viewStateEquals(from, target) || durationMs <= 0) {
      this.commit(target);
      return Promise.resolve();
    }

    const start = this.scheduler.now();
    // 倍率は対数補間。等比で変化するほうが視覚的に一定速度に見える。
    const logFrom = Math.log(from.scale);
    const logTo = Math.log(target.scale);

    return new Promise<void>((resolve) => {
      const step = (): void => {
        const elapsed = this.scheduler.now() - start;
        const t = clamp(elapsed / durationMs, 0, 1);
        const eased = easeInOutCubic(t);
        this.view = {
          centerX: from.centerX + (target.centerX - from.centerX) * eased,
          centerY: from.centerY + (target.centerY - from.centerY) * eased,
          scale: Math.exp(logFrom + (logTo - logFrom) * eased),
        };
        this.applyViewBox();
        this.onChange?.(this.getState());

        if (t >= 1) {
          this.animationHandle = 0;
          this.view = { ...target };
          this.applyViewBox();
          resolve();
          return;
        }
        this.animationHandle = this.scheduler.request(step);
      };
      this.animationHandle = this.scheduler.request(step);
    });
  }

  private cancelAnimation(): void {
    if (this.animationHandle) {
      this.scheduler.cancel(this.animationHandle);
      this.animationHandle = 0;
    }
  }

  // ------------------------------------------------------------ 入力処理

  private bindInput(): void {
    const container = this.container;

    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 && event.button !== 1) return;
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

      if (this.pointers.size === 2) {
        this.dragOrigin = undefined;
        this.dragging = false;
        this.pinchDistance = this.currentPinchDistance();
        return;
      }

      this.cancelAnimation();
      this.dragOrigin = {
        pointerId: event.pointerId,
        client: { x: event.clientX, y: event.clientY },
        view: this.getState(),
      };
      container.setPointerCapture?.(event.pointerId);
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (!this.pointers.has(event.pointerId)) return;
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

      if (this.pointers.size >= 2) {
        this.handlePinch();
        return;
      }

      const origin = this.dragOrigin;
      if (!origin || origin.pointerId !== event.pointerId) return;

      const dx = event.clientX - origin.client.x;
      const dy = event.clientY - origin.client.y;
      if (!this.dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;

      if (!this.dragging) {
        this.dragging = true;
        container.classList.add('is-panning');
      }
      // 押下時の状態からの差分で計算する（誤差の蓄積を避けるため）
      this.commit(
        this.clampPan({
          centerX: origin.view.centerX - dx / origin.view.scale,
          centerY: origin.view.centerY - dy / origin.view.scale,
          scale: origin.view.scale,
        }),
      );
      event.preventDefault();
    };

    const endPointer = (event: PointerEvent): void => {
      this.pointers.delete(event.pointerId);
      if (this.dragOrigin?.pointerId === event.pointerId) {
        this.dragOrigin = undefined;
      }
      if (this.pointers.size < 2) this.pinchDistance = 0;
      if (this.pointers.size === 0 && this.dragging) {
        this.dragging = false;
        container.classList.remove('is-panning');
      }
      container.releasePointerCapture?.(event.pointerId);
    };

    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      this.cancelAnimation();
      const delta = normalizeWheelDelta(event);
      // トラックパットのピンチ（ctrlKey 付き）は感度を上げる
      const sensitivity = this.options.wheelSensitivity * (event.ctrlKey ? 3 : 1);
      const factor = Math.exp(-delta * sensitivity);
      this.zoomAtClient({ x: event.clientX, y: event.clientY }, factor);
    };

    const onKeyDown = (event: KeyboardEvent): void => this.handleKey(event);

    const onContextMenu = (event: MouseEvent): void => {
      if (this.dragging) event.preventDefault();
    };

    container.addEventListener('pointerdown', onPointerDown);
    container.addEventListener('pointermove', onPointerMove);
    container.addEventListener('pointerup', endPointer);
    container.addEventListener('pointercancel', endPointer);
    container.addEventListener('wheel', onWheel, { passive: false });
    container.addEventListener('keydown', onKeyDown);
    container.addEventListener('contextmenu', onContextMenu);

    this.cleanups.push(() => {
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('pointermove', onPointerMove);
      container.removeEventListener('pointerup', endPointer);
      container.removeEventListener('pointercancel', endPointer);
      container.removeEventListener('wheel', onWheel);
      container.removeEventListener('keydown', onKeyDown);
      container.removeEventListener('contextmenu', onContextMenu);
    });
  }

  private handleKey(event: KeyboardEvent): void {
    const step = event.shiftKey ? 240 : 80;
    switch (event.key) {
      case 'ArrowLeft':
        this.panByScreen(step, 0);
        break;
      case 'ArrowRight':
        this.panByScreen(-step, 0);
        break;
      case 'ArrowUp':
        this.panByScreen(0, step);
        break;
      case 'ArrowDown':
        this.panByScreen(0, -step);
        break;
      case '+':
      case '=':
        void this.zoomByFactor(1.25);
        break;
      case '-':
      case '_':
        void this.zoomByFactor(1 / 1.25);
        break;
      case '0':
        void this.fit({ animate: true });
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  private currentPinchDistance(): number {
    const [a, b] = [...this.pointers.values()];
    if (!a || !b) return 0;
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  private handlePinch(): void {
    const distance = this.currentPinchDistance();
    if (!this.pinchDistance || !distance) {
      this.pinchDistance = distance;
      return;
    }
    const [a, b] = [...this.pointers.values()];
    if (!a || !b) return;
    const anchor = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    this.zoomAtClient(anchor, distance / this.pinchDistance);
    this.pinchDistance = distance;
  }

  private observeResize(): void {
    if (typeof ResizeObserver === 'undefined') return;
    // 中心と倍率は保持したまま viewBox だけ作り直す（要件 5）
    this.resizeObserver = new ResizeObserver(() => {
      this.handleResize();
    });
    this.resizeObserver.observe(this.container);
  }

  /** コンテナサイズ変更時の再計算。中心と倍率は維持する。 */
  handleResize(): void {
    if (this.disposed) return;
    // 倍率の下限が変わるためクランプし直す
    const scale = clamp(this.view.scale, this.minScale, this.maxScale);
    if (scale !== this.view.scale) {
      this.view = { ...this.view, scale };
      this.onChange?.(this.getState());
    }
    this.applyViewBox();
  }

  destroy(): void {
    this.disposed = true;
    this.cancelAnimation();
    if (this.frameHandle) {
      this.scheduler.cancel(this.frameHandle);
      this.frameHandle = 0;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.pointers.clear();
    this.svg = undefined;
  }
}

function createDomMetrics(container: HTMLElement): ViewportMetrics {
  return {
    getSize: () => {
      const rect = container.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    },
    getOrigin: () => {
      const rect = container.getBoundingClientRect();
      return { x: rect.left, y: rect.top };
    },
  };
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/** deltaMode を吸収してピクセル相当のホイール量にする。 */
export function normalizeWheelDelta(event: Pick<WheelEvent, 'deltaY' | 'deltaMode'>): number {
  switch (event.deltaMode) {
    case 1: // DOM_DELTA_LINE
      return event.deltaY * 16;
    case 2: // DOM_DELTA_PAGE
      return event.deltaY * 400;
    default:
      return event.deltaY;
  }
}
