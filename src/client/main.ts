/**
 * クライアントのエントリポイント。各モジュールを結線する。
 *
 * 責務分離の方針
 * - 図の生成は MermaidRenderer、表示制御は ViewportController、
 *   ピンの描画は PinLayer、ピンの状態管理は BookmarkManager に任せる
 * - ここはそれらの接続と UI イベントのハンドリングだけを行う
 */
import './styles.css';
import { api, subscribeEvents } from './modules/api.js';
import { BookmarkManager } from './modules/BookmarkManager.js';
import { DiagramLod } from './modules/DiagramLod.js';
import { MermaidRenderer, MermaidRenderError, warmupMermaid } from './modules/MermaidRenderer.js';
import { PinLayer } from './modules/PinLayer.js';
import { ViewportController } from './modules/ViewportController.js';
import { BookmarkList } from './ui/BookmarkList.js';
import { icon } from './ui/icons.js';
import type { Pin, ServerEvent } from '../shared/types.js';

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`要素が見つかりません: #${id}`);
  return found as T;
}

const dom = {
  app: document.querySelector<HTMLElement>('.app')!,
  sidebar: element('sidebar'),
  pinList: element('pinList'),
  pinCount: element('pinCount'),
  fileName: element('fileName'),
  viewport: element('viewport'),
  svgHost: element('svgHost'),
  pinLayer: element('pinLayer'),
  placementHint: element('placementHint'),
  toggleSidebar: element<HTMLButtonElement>('toggleSidebar'),
  addPin: element<HTMLButtonElement>('addPin'),
  togglePins: element<HTMLButtonElement>('togglePins'),
  zoomIn: element<HTMLButtonElement>('zoomIn'),
  zoomOut: element<HTMLButtonElement>('zoomOut'),
  zoomLevel: element<HTMLButtonElement>('zoomLevel'),
  lodBadge: element('lodBadge'),
  fitWidth: element<HTMLButtonElement>('fitWidth'),
  fit: element<HTMLButtonElement>('fit'),
  banner: element('banner'),
};

const renderer = new MermaidRenderer();

/** 縮小時にラベルを省略して描画コストを下げる（計測の根拠は DiagramLod を参照）。 */
const lod = new DiagramLod({
  onChange: (labelsHidden) => {
    dom.lodBadge.hidden = !labelsHidden;
  },
});

const viewport = new ViewportController({
  container: dom.viewport,
  // ツールバーが図の先頭に重ならないようにする
  topInsetPx: 58,
  onChange: (view) => {
    dom.zoomLevel.textContent = formatZoom(view.scale);
    lod.update(view.scale);
    pinLayer.scheduleUpdate();
  },
});

const pinLayer = new PinLayer({
  layer: dom.pinLayer,
  viewport,
  onSelect: (pinId) => void gotoPin(pinId),
});

const bookmarks = new BookmarkManager({
  store: { save: async (pins) => (await api.savePins(pins)).pins },
  onChange: (pins) => {
    pinLayer.setPins(pins);
    bookmarkList.setPins(pins);
  },
  onError: (error) => showBanner(`ピンの保存に失敗しました: ${error.message}`, 'error'),
});

const bookmarkList = new BookmarkList(dom.pinList, dom.pinCount, {
  onSelect: (pinId) => void gotoPin(pinId),
  onSave: (pinId, patch) => bookmarks.update(pinId, patch),
  onDelete: (pinId) => {
    bookmarks.remove(pinId);
    if (activePinId === pinId) setActivePin(undefined);
  },
  onReanchor: (pinId) => {
    const center = viewport.center;
    bookmarks.reanchor(pinId, {
      x: center.x,
      y: center.y,
      viewBox: viewport.viewBox,
      view: viewport.getState(),
      sourceHash: state.hash,
    });
    showBanner('現在の表示位置でピンを登録し直しました。', 'info');
  },
});

// ------------------------------------------------------------------ 状態

const state = {
  hash: '',
  /** 最後に描画に成功したソース。 */
  renderedSource: '',
  placing: false,
  bannerTimer: 0 as ReturnType<typeof setTimeout> | 0,
};

let activePinId: string | undefined;

// ------------------------------------------------------------------ 描画

type RenderResult = 'rendered' | 'failed' | 'superseded';

/**
 * ソースを描画する。
 * 非同期描画の競合に備えてトークンを使い、古い結果は捨てる（'superseded'）。
 * 構文エラー時は既存の描画結果をそのまま残し、'failed' を返す。
 */
async function renderSource(
  source: string,
  options: { keepView: boolean; initial?: 'fit' | 'fit-width' },
): Promise<RenderResult> {
  const token = renderer.nextToken();
  dom.viewport.classList.add('is-rendering');

  try {
    const output = await renderer.render(source, token);
    if (!renderer.isCurrent(token)) return 'superseded'; // 新しい描画が始まっている

    dom.svgHost.replaceChildren(output.svg);
    viewport.attach(output.svg, output.content, {
      keepView: options.keepView,
      ...(options.initial ? { initial: options.initial } : {}),
    });
    lod.attach(output.svg);
    lod.update(viewport.scale);
    state.renderedSource = source;
    pinLayer.update();
    clearBanner();

    if (output.warnings.length > 0) {
      showBanner(`Mermaid の警告: ${output.warnings.join(' / ')}`, 'warn');
    }
    return 'rendered';
  } catch (error) {
    if (!renderer.isCurrent(token)) return 'superseded';
    const message =
      error instanceof MermaidRenderError
        ? `Mermaid の構文エラー: ${error.message}`
        : `描画に失敗しました: ${(error as Error).message}`;
    // 直前の正常な描画結果は維持したままエラーだけ通知する
    showBanner(message, 'error', { sticky: true });
    return 'failed';
  } finally {
    if (renderer.isCurrent(token)) {
      dom.viewport.classList.remove('is-rendering');
    }
  }
}

// ------------------------------------------------------------------ ピン

function setActivePin(pinId: string | undefined): void {
  activePinId = pinId;
  pinLayer.setActive(pinId);
  bookmarkList.setActive(pinId);
}

/** ブックマークの登録時の表示位置・倍率へ滑らかに移動する。 */
async function gotoPin(pinId: string): Promise<void> {
  const pin = bookmarks.get(pinId);
  if (!pin) return;
  setActivePin(pinId);
  // 登録時の「中心 + 倍率」を復元する。
  // ウィンドウサイズが変わっていても中心と倍率は保たれる（viewBox は再計算される）。
  await viewport.setState(pin.view, { animate: true });
}

function startPlacement(): void {
  if (state.placing) {
    stopPlacement();
    return;
  }
  state.placing = true;
  dom.viewport.classList.add('is-placing');
  dom.placementHint.hidden = false;
  dom.addPin.classList.add('is-active');
}

function stopPlacement(): void {
  state.placing = false;
  dom.viewport.classList.remove('is-placing');
  dom.placementHint.hidden = true;
  dom.addPin.classList.remove('is-active');
}

function placePinAt(clientX: number, clientY: number): void {
  // getScreenCTM() による厳密な逆変換でクリック位置の SVG 座標を得る
  const point = viewport.clientToSvgExact({ x: clientX, y: clientY });
  const pin = bookmarks.add({
    name: `ピン ${bookmarks.size + 1}`,
    memo: '',
    x: point.x,
    y: point.y,
    viewBox: viewport.viewBox,
    view: viewport.getState(),
    sourceHash: state.hash,
  });
  stopPlacement();
  setActivePin(pin.id);
  if (!dom.app.classList.contains('is-sidebar-open')) toggleSidebar(true);
  bookmarkList.beginEdit(pin.id);
}

// ------------------------------------------------------------------ UI

function formatZoom(scale: number): string {
  const percent = scale * 100;
  if (percent >= 100) return `${Math.round(percent)}%`;
  if (percent >= 10) return `${percent.toFixed(1)}%`;
  return `${percent.toFixed(2)}%`;
}

function toggleSidebar(open?: boolean): void {
  const next = open ?? !dom.app.classList.contains('is-sidebar-open');
  dom.app.classList.toggle('is-sidebar-open', next);
  dom.sidebar.hidden = !next;
  dom.toggleSidebar.replaceChildren(icon(next ? 'panelLeftClose' : 'panelLeftOpen', 16));
  dom.toggleSidebar.setAttribute('aria-pressed', String(next));
}

function togglePins(): void {
  const next = !pinLayer.isVisible();
  pinLayer.setVisible(next);
  dom.togglePins.replaceChildren(icon(next ? 'eye' : 'eyeOff', 16));
  dom.togglePins.setAttribute('aria-pressed', String(next));
  dom.togglePins.classList.toggle('is-off', !next);
}

type BannerKind = 'info' | 'warn' | 'error';

function showBanner(message: string, kind: BannerKind, options: { sticky?: boolean } = {}): void {
  if (state.bannerTimer) clearTimeout(state.bannerTimer);
  dom.banner.hidden = false;
  dom.banner.className = `banner banner--${kind}`;
  dom.banner.replaceChildren(
    icon(kind === 'error' || kind === 'warn' ? 'warning' : 'check', 15),
    document.createTextNode(message),
  );
  if (!options.sticky) {
    state.bannerTimer = setTimeout(clearBanner, 4000);
  }
}

function clearBanner(): void {
  if (state.bannerTimer) clearTimeout(state.bannerTimer);
  state.bannerTimer = 0;
  dom.banner.hidden = true;
  dom.banner.replaceChildren();
}

function bindUi(): void {
  dom.toggleSidebar.append(icon('panelLeftClose', 16));
  dom.togglePins.append(icon('eye', 16));
  dom.zoomIn.append(icon('zoomIn', 16));
  dom.zoomOut.append(icon('zoomOut', 16));
  dom.fitWidth.append(icon('fitWidth', 16));
  dom.fit.append(icon('expand', 16));
  dom.addPin.prepend(icon('plus', 15));

  dom.toggleSidebar.addEventListener('click', () => toggleSidebar());
  dom.togglePins.addEventListener('click', togglePins);
  dom.addPin.addEventListener('click', startPlacement);
  dom.zoomIn.addEventListener('click', () => void viewport.zoomByFactor(1.4, { animate: true }));
  dom.zoomOut.addEventListener('click', () =>
    void viewport.zoomByFactor(1 / 1.4, { animate: true }),
  );
  dom.fitWidth.addEventListener('click', () => void viewport.fitWidth({ animate: true }));
  dom.fit.addEventListener('click', () => void viewport.fit({ animate: true }));
  dom.zoomLevel.addEventListener('click', () =>
    void viewport.setState({ ...viewport.getState(), scale: 1 }, { animate: true }),
  );

  // 図を操作したらキーボード操作も受けられるようにフォーカスを移す。
  // 起動時に focus() すると :focus-visible のリングが出てしまうため、
  // 実際にポインタで触れたときだけフォーカスする。
  dom.viewport.addEventListener('pointerdown', () => {
    if (document.activeElement !== dom.viewport) dom.viewport.focus({ preventScroll: true });
  });

  // ピン配置モードのクリック。ドラッグとの誤判定を避けるため click で受ける。
  dom.viewport.addEventListener('click', (event) => {
    if (!state.placing) return;
    if ((event.target as HTMLElement).closest('.pin')) return;
    placePinAt(event.clientX, event.clientY);
  });

  window.addEventListener('keydown', (event) => {
    if (isTypingTarget(event.target)) return;
    if (event.key === 'Escape' && state.placing) {
      event.preventDefault();
      stopPlacement();
      return;
    }
    if (event.key === 'p' || event.key === 'P') {
      event.preventDefault();
      startPlacement();
      return;
    }
    if (event.key === 'b' || event.key === 'B') {
      event.preventDefault();
      toggleSidebar();
      return;
    }
    if (event.key === 'w' || event.key === 'W') {
      event.preventDefault();
      void viewport.fitWidth({ animate: true });
    }
  });

  window.addEventListener('beforeunload', () => {
    void bookmarks.flush();
  });
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.isContentEditable === true
  );
}

// ------------------------------------------------------------------ 起動

/** サーバーからの通知を処理する。 */
function handleServerEvent(event: ServerEvent): void {
  switch (event.type) {
    case 'source-changed':
      void reloadSource(event.hash);
      break;
    case 'source-missing':
      showBanner('Mermaid ファイルが見つかりません。直前の表示を維持しています。', 'warn', {
        sticky: true,
      });
      break;
    default:
      break;
  }
}

async function reloadSource(hash: string): Promise<void> {
  try {
    const payload = await api.getSource();
    if (payload.source === state.renderedSource) return;
    state.hash = payload.hash || hash;
    // 表示中心と倍率を維持したまま再描画する
    const result = await renderSource(payload.source, { keepView: true });
    // 失敗時のエラーバナーを上書きしないよう、成功したときだけ通知する
    if (result !== 'rendered') return;
    syncStaleFlags();
    showBanner('ファイルの変更を検知して再描画しました。', 'info');
  } catch (error) {
    showBanner(`再読み込みに失敗しました: ${(error as Error).message}`, 'error');
  }
}

function syncStaleFlags(): void {
  pinLayer.setCurrentSourceHash(state.hash);
  bookmarkList.setCurrentSourceHash(state.hash);
}

async function boot(): Promise<void> {
  bindUi();
  toggleSidebar(true);

  // Mermaid のチャンク先読みと初期データ取得を並行させる
  const warmup = warmupMermaid();

  try {
    const payload = await api.getState();
    await warmup;
    state.hash = payload.hash;
    document.title = `${payload.file.name} — mmd-view`;
    dom.fileName.textContent = payload.file.name;
    dom.fileName.title = `ピン: ${payload.file.pinsName}`;

    bookmarks.hydrate(payload.pins as Pin[]);
    // シーケンス図は縦長になりがちで、全体表示では何も読めない。
    // 初期表示は「幅を合わせて先頭から」にする。
    const result = await renderSource(payload.source, { keepView: false, initial: 'fit-width' });
    syncStaleFlags();
    if (result === 'failed') {
      // 初回描画が失敗した場合は図が無い状態なので、修正を促す表示のまま待機する
      showBanner(
        'Mermaid ファイルに構文エラーがあります。修正すると自動で再描画します。',
        'error',
        { sticky: true },
      );
    }
  } catch (error) {
    showBanner(`初期化に失敗しました: ${(error as Error).message}`, 'error', { sticky: true });
    return;
  }

  subscribeEvents(handleServerEvent, (connected) => {
    dom.app.classList.toggle('is-disconnected', !connected);
  });

  exposeTestHooks();
}

/**
 * E2E テストから表示状態を観測するための読み取り専用フック。
 * 外部通信は行わず、内部状態のスナップショットを返すだけ。
 */
function exposeTestHooks(): void {
  Object.defineProperty(window, '__mmdView', {
    value: Object.freeze({
      getState: () => viewport.getState(),
      getViewBox: () => viewport.viewBox,
      getContent: () => viewport.contentBox,
      getFitScale: () => viewport.fitScale,
      getPins: () => bookmarks.list().map((pin) => ({ ...pin })),
      getSourceHash: () => state.hash,
      getLabelsHidden: () => lod.labelsHidden,
      getReadableScale: () => lod.readableScale,
      clientToSvg: (x: number, y: number) => viewport.clientToSvgExact({ x, y }),
      svgToClient: (x: number, y: number) => viewport.svgToClient({ x, y }),
    }),
    writable: false,
    configurable: false,
  });
}

void boot();
