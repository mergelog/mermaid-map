/**
 * クライアントのエントリポイント。各モジュールを結線する。
 *
 * 本アプリはサーバーを持たず、ブラウザだけで動作する。
 * ファイルの読み書きは File System Access API 経由で、
 * ユーザーが選んだ（またはドロップした）フォルダの中だけに閉じている。
 *
 * 責務分離の方針
 * - 図の生成は MermaidRenderer、表示制御は ViewportController、
 *   ピンの描画は PinLayer、ピンの状態管理は BookmarkManager、
 *   ファイルの出入りは workspace/ 以下に任せる
 * - ここはそれらの接続と UI イベントのハンドリングだけを行う
 */
import './styles.css';
import { BookmarkManager } from './modules/BookmarkManager.js';
import { DiagramLod } from './modules/DiagramLod.js';
import { MermaidRenderer, MermaidRenderError, warmupMermaid } from './modules/MermaidRenderer.js';
import { PinLayer } from './modules/PinLayer.js';
import { ViewportController } from './modules/ViewportController.js';
import type { BookmarkRepository } from './modules/workspace/BookmarkRepository.js';
import { FileWatcher } from './modules/workspace/FileWatcher.js';
import {
  clearLastWorkspace,
  loadLastWorkspace,
  loadWorkspace,
  rememberWorkspace,
} from './modules/workspace/handle-store.js';
import {
  baseUrlOf,
  parseShortcutHash,
  shortcutUrl,
  type ShortcutTarget,
} from './modules/workspace/shortcut.js';
import { hasPermission, isFileSystemAccessSupported } from './modules/workspace/permissions.js';
import { NoMermaidBlockError, readDiagramFile, pinsNameFor } from './modules/workspace/source.js';
import type { SourceSnapshot } from './modules/workspace/source.js';
import { Workspace } from './modules/workspace/Workspace.js';
import { BookmarkList } from './ui/BookmarkList.js';
import { FileList } from './ui/FileList.js';
import { icon } from './ui/icons.js';
import type { Pin } from '../shared/types.js';

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`要素が見つかりません: #${id}`);
  return found as T;
}

const dom = {
  app: element('app'),
  sidebar: element('sidebar'),
  fileList: element('fileList'),
  changeFolder: element<HTMLButtonElement>('changeFolder'),
  makeShortcut: element<HTMLButtonElement>('makeShortcut'),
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
  startScreen: element('startScreen'),
  openFolder: element<HTMLButtonElement>('openFolder'),
  reopenLast: element<HTMLButtonElement>('reopenLast'),
  lastFolderName: element('lastFolderName'),
  startError: element('startError'),
  unsupported: element('unsupported'),
  dropZone: element('dropZone'),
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
  // 保存先は選択中のファイルに追従するため、都度 state を見て委譲する
  store: {
    save: async (pins) => {
      if (!state.repository) return [...pins];
      return (await state.repository.save(pins)).pins;
    },
  },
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

const fileList = new FileList(dom.fileList, {
  onSelect: (name) => void selectFile(name),
});

const watcher = new FileWatcher({
  onChange: (snapshot) => void applyExternalChange(snapshot),
  onMissing: () =>
    showBanner('ファイルが見つかりません。直前の表示を維持しています。', 'warn', { sticky: true }),
  onError: (error) => {
    const message =
      error instanceof NoMermaidBlockError
        ? 'Markdown 内の mermaid ブロックが見つかりません。直前の表示を維持しています。'
        : `ファイルの読み込みに失敗しました: ${error.message}`;
    showBanner(message, 'warn', { sticky: true });
  },
});

// ------------------------------------------------------------------ 状態

const state = {
  hash: '',
  /** 最後に描画に成功したソース。 */
  renderedSource: '',
  placing: false,
  bannerTimer: 0 as ReturnType<typeof setTimeout> | 0,
  workspace: undefined as Workspace | undefined,
  workspaceId: '' as string,
  /** 開いているフォルダ内の図ファイル一覧（受け取った名前の検証に使う）。 */
  files: [] as readonly string[],
  fileName: '' as string,
  repository: undefined as BookmarkRepository | undefined,
};

let activePinId: string | undefined;

/**
 * フォルダ・ファイルの切り替えトークン。
 *
 * 切り替えは複数の await をまたぐため、素早く切り替えると処理が交錯する。
 * トークンが最新でなくなった時点で打ち切り、
 * 「古いファイルのピンを新しいファイルの JSON へ保存する」といった取り違えを防ぐ。
 */
let selectionToken = 0;

function nextSelection(): number {
  return ++selectionToken;
}

function isCurrentSelection(token: number): boolean {
  return token === selectionToken;
}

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

function showStartError(message: string): void {
  dom.startError.textContent = message;
  dom.startError.hidden = false;
}

function clearStartError(): void {
  dom.startError.hidden = true;
  dom.startError.textContent = '';
}

// ------------------------------------------------------------------ ファイル

/** フォルダを開く（権限確認 → ファイル一覧 → 1 件目を表示）。 */
async function openWorkspace(
  workspace: Workspace,
  options: { preferFile?: string } = {},
): Promise<void> {
  const token = nextSelection();
  clearStartError();

  if (!(await workspace.ensurePermission('readwrite'))) {
    showStartError('フォルダへのアクセスが許可されませんでした。もう一度お試しください。');
    return;
  }
  if (!isCurrentSelection(token)) return;

  let files: string[];
  try {
    files = await workspace.listDiagrams();
  } catch (error) {
    showStartError(`フォルダを読めませんでした: ${(error as Error).message}`);
    return;
  }
  if (!isCurrentSelection(token)) return;

  if (files.length === 0) {
    showStartError(
      `${workspace.name} に .mmd / .mermaid / .md がありません。別のフォルダを選んでください。`,
    );
    return;
  }

  state.workspace = workspace;
  state.files = files;
  state.workspaceId = await rememberWorkspace(workspace.dir);
  if (!isCurrentSelection(token)) return;

  dom.startScreen.hidden = true;
  dom.app.hidden = false;

  const preferred = options.preferFile && files.includes(options.preferFile)
    ? options.preferFile
    : (files[0] as string);
  fileList.setFiles(files, preferred);
  await selectFile(preferred);
}

/**
 * 表示するファイルを切り替える。
 *
 * フォルダ内に実在する図ファイルしか受け付けない。
 * 名前はファイル一覧だけでなく URL のハッシュからも来るため、ここで必ず検証する。
 */
async function selectFile(name: string): Promise<void> {
  const workspace = state.workspace;
  if (!workspace) return;
  if (!state.files.includes(name)) {
    showBanner(`${name} はこのフォルダにありません。`, 'warn');
    return;
  }

  const token = nextSelection();

  // 直前のファイルへの保存を取りこぼさないよう、切り替え前に書き切る
  await bookmarks.flush();
  if (!isCurrentSelection(token)) return;
  watcher.stop();

  state.fileName = name;
  fileList.setSelected(name);
  document.title = `${name} — mmd-view`;
  dom.fileName.textContent = `${workspace.name}/${name}`;
  dom.fileName.title = `ピン: ${pinsNameFor(name)}`;
  setActivePin(undefined);

  let handle: FileSystemFileHandle;
  let snapshot: SourceSnapshot;
  try {
    handle = await workspace.getFileHandle(name);
    snapshot = await readDiagramFile(handle);
  } catch (error) {
    if (!isCurrentSelection(token)) return;
    state.repository = undefined;
    bookmarks.hydrate([]);
    dom.svgHost.replaceChildren();
    const message =
      error instanceof NoMermaidBlockError
        ? `${name} に mermaid のコードブロックがありません。`
        : `${name} を読めませんでした: ${(error as Error).message}`;
    showBanner(message, 'error', { sticky: true });
    return;
  }

  if (!isCurrentSelection(token)) return;
  state.hash = snapshot.hash;
  const repository = workspace.repositoryFor(name);
  state.repository = repository;

  const pinFile = await repository.load();
  if (!isCurrentSelection(token)) return;
  bookmarks.hydrate(pinFile.pins as Pin[]);

  // シーケンス図は縦長になりがちで、全体表示では何も読めない。
  // 初期表示は「幅を合わせて先頭から」にする。
  const result = await renderSource(snapshot.source, { keepView: false, initial: 'fit-width' });
  if (!isCurrentSelection(token)) return;
  syncStaleFlags();
  if (result === 'failed') {
    showBanner('Mermaid の構文エラーがあります。修正すると自動で再描画します。', 'error', {
      sticky: true,
    });
  } else if (snapshot.markdown && snapshot.markdown.blockCount > 1) {
    // どのブロックを表示しているかはユーザーから見て分からないので明示する
    showBanner(
      `Markdown 内の mermaid ブロック ${snapshot.markdown.blockCount} 個のうち、先頭を表示しています。`,
      'info',
    );
  }

  watcher.watch(handle, snapshot);
  void rememberWorkspace(workspace.dir, name);
  syncLocationHash();
}

/**
 * 現在開いているフォルダ・ファイルを URL のハッシュに反映する。
 * ブラウザのブックマークがそのままショートカットとして使えるようにするため。
 * ハッシュはサーバーへ送られないので、フォルダ ID やファイル名が外に出ることはない。
 */
function syncLocationHash(): void {
  if (!state.workspaceId || !state.fileName) return;
  const hash = shortcutUrl(currentShortcutTarget()).replace(/^[^#]*/, '');
  if (location.hash === hash) return;
  history.replaceState(null, '', hash);
}

/**
 * ハッシュ（ショートカット）が指すフォルダ・ファイルを開く。
 * 処理したら true。
 *
 * 起動時だけでなく hashchange でも呼ぶ。アプリを開いたままショートカットを踏むと
 * ハッシュだけが変わり、ページは再読み込みされないため。
 */
async function applyShortcutHash(): Promise<boolean> {
  const requested = parseShortcutHash(location.hash);
  if (!requested.workspaceId) return false;

  // 同じフォルダなら、ファイルの切り替えだけで済む
  if (requested.workspaceId === state.workspaceId && state.workspace) {
    if (requested.fileName && requested.fileName !== state.fileName) {
      await selectFile(requested.fileName);
    }
    return true;
  }

  const stored = await loadWorkspace(requested.workspaceId);
  if (!stored) {
    const message =
      'このショートカットが指すフォルダは、このブラウザにまだ登録されていません。フォルダを選んでください。';
    if (state.workspace) showBanner(message, 'warn');
    else showStartError(message);
    return false;
  }

  const workspace = new Workspace(stored.dir);
  const preferFile = requested.fileName ?? stored.fileName;
  if (await hasPermission(stored.dir, 'readwrite')) {
    await openWorkspace(workspace, { ...(preferFile ? { preferFile } : {}) });
    return true;
  }

  // 権限が切れている。requestPermission はユーザー操作中にしか呼べないのでボタンに紐づける
  dom.app.hidden = true;
  dom.startScreen.hidden = false;
  offerReopen(workspace, stored.dir.name, preferFile);
  return true;
}

function currentShortcutTarget(): ShortcutTarget {
  return {
    baseUrl: baseUrlOf(location),
    workspaceId: state.workspaceId,
    ...(state.fileName ? { fileName: state.fileName } : {}),
  };
}

/** 現在のファイルを開くショートカットを、同じフォルダに書き出す。 */
async function createShortcut(): Promise<void> {
  const workspace = state.workspace;
  // 読み込みに失敗したファイル（repository 未設定）には作らせない
  if (!workspace || !state.fileName || !state.repository) return;
  try {
    const name = await workspace.writeShortcut(currentShortcutTarget(), state.fileName);
    showBanner(`${name} を作成しました。ダブルクリックでこの図を開けます。`, 'info');
  } catch (error) {
    showBanner(`ショートカットを作成できませんでした: ${(error as Error).message}`, 'error');
  }
}

/** 外部エディタ・AI エージェントによる変更を反映する。 */
async function applyExternalChange(snapshot: SourceSnapshot): Promise<void> {
  if (snapshot.source === state.renderedSource) return;
  state.hash = snapshot.hash;
  // 表示中心と倍率を維持したまま再描画する
  const result = await renderSource(snapshot.source, { keepView: true });
  // 失敗時のエラーバナーを上書きしないよう、成功したときだけ通知する
  if (result !== 'rendered') return;
  syncStaleFlags();
  showBanner('ファイルの変更を検知して再描画しました。', 'info');
}

function syncStaleFlags(): void {
  pinLayer.setCurrentSourceHash(state.hash);
  bookmarkList.setCurrentSourceHash(state.hash);
}

/** フォルダ選択ダイアログ。 */
async function pickWorkspace(startIn?: FileSystemHandle): Promise<void> {
  try {
    const workspace = await Workspace.pick(startIn ? { startIn } : {});
    if (!workspace) return; // キャンセル
    await openWorkspace(workspace);
  } catch (error) {
    showStartError(`フォルダを開けませんでした: ${(error as Error).message}`);
  }
}

/** ドロップされたフォルダ／ファイルを開く。 */
async function openDropped(transfer: DataTransfer): Promise<void> {
  const dropped = await Workspace.fromDataTransfer(transfer);
  if (!dropped) {
    showStartError('フォルダ、または .mmd / .md ファイルをドロップしてください。');
    return;
  }

  if (dropped.kind === 'directory') {
    await openWorkspace(new Workspace(dropped.dir));
    return;
  }

  // ファイル単体ではピンの保存先（同じフォルダ）に書き込めないため、
  // そのファイルのある場所を起点にフォルダ選択を出す。
  showStartError(
    `${dropped.file.name} の入っているフォルダを選んでください（ピンを同じ場所に保存するため）。`,
  );
  const workspace = await Workspace.pick({ startIn: dropped.file });
  if (!workspace) return;
  const name = (await workspace.findEntryName(dropped.file)) ?? dropped.file.name;
  await openWorkspace(workspace, { preferFile: name });
}

// ------------------------------------------------------------------ 起動

function bindUi(): void {
  dom.toggleSidebar.append(icon('panelLeftClose', 16));
  dom.togglePins.append(icon('eye', 16));
  dom.zoomIn.append(icon('zoomIn', 16));
  dom.zoomOut.append(icon('zoomOut', 16));
  dom.fitWidth.append(icon('fitWidth', 16));
  dom.fit.append(icon('expand', 16));
  dom.addPin.prepend(icon('plus', 15));
  dom.changeFolder.prepend(icon('folder', 14));
  dom.makeShortcut.append(icon('link', 14));
  dom.openFolder.prepend(icon('folder', 16));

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

  dom.openFolder.addEventListener('click', () => void pickWorkspace());
  dom.changeFolder.addEventListener('click', () => void pickWorkspace());
  dom.makeShortcut.addEventListener('click', () => void createShortcut());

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

  // ハッシュだけが変わる遷移（アプリを開いたままショートカットを踏んだ場合）に追従する。
  // syncLocationHash() は replaceState を使うため、このイベントは発火しない。
  window.addEventListener('hashchange', () => {
    void applyShortcutHash();
  });

  window.addEventListener('beforeunload', () => {
    void bookmarks.flush();
  });

  bindDragAndDrop();
}

/** ウィンドウ全体でフォルダのドロップを受ける。 */
function bindDragAndDrop(): void {
  let depth = 0;

  const show = (visible: boolean): void => {
    dom.dropZone.hidden = !visible;
  };

  window.addEventListener('dragenter', (event) => {
    if (!hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    depth += 1;
    show(true);
  });

  window.addEventListener('dragover', (event) => {
    if (!hasFiles(event.dataTransfer)) return;
    // ここで preventDefault しないと、ブラウザがそのファイルを開いてしまう
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) show(false);
  });

  window.addEventListener('drop', (event) => {
    if (!hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    depth = 0;
    show(false);
    const transfer = event.dataTransfer;
    if (transfer) void openDropped(transfer);
  });
}

function hasFiles(transfer: DataTransfer | null): boolean {
  return Boolean(transfer && Array.from(transfer.types).includes('Files'));
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable === true;
}

async function boot(): Promise<void> {
  bindUi();
  toggleSidebar(true);

  if (!isFileSystemAccessSupported()) {
    dom.unsupported.hidden = false;
    dom.openFolder.disabled = true;
    return;
  }

  // Mermaid のチャンク先読みは、ユーザーがフォルダを選んでいる間に済ませておく
  void warmupMermaid();
  exposeTestHooks();

  // ショートカット（#ws=<id>&file=<name>）から開かれた場合は、そのフォルダを優先する
  if (await applyShortcutHash()) return;

  const last = await loadLastWorkspace();
  if (last) {
    // 権限が残っていれば自動で開く。残っていなければ 1 クリックで再取得する
    // （requestPermission はユーザー操作中にしか呼べないため）。
    if (await hasPermission(last.dir, 'readwrite')) {
      await openWorkspace(new Workspace(last.dir), {
        ...(last.fileName ? { preferFile: last.fileName } : {}),
      });
    } else {
      offerReopen(new Workspace(last.dir), last.dir.name, last.fileName);
    }
  }
}

/**
 * 権限が切れているフォルダを 1 クリックで開き直せるようにする。
 * `requestPermission()` はユーザー操作中にしか呼べないため、ボタンに紐づける。
 */
function offerReopen(workspace: Workspace, folderName: string, preferFile?: string): void {
  dom.lastFolderName.textContent = folderName;
  dom.reopenLast.hidden = false;
  // 起動時と hashchange の両方から呼ばれうるので、addEventListener だと二重に登録される
  dom.reopenLast.onclick = () => {
    void (async () => {
      if (!(await workspace.ensurePermission('readwrite'))) {
        showStartError('アクセスが許可されませんでした。');
        await clearLastWorkspace();
        return;
      }
      await openWorkspace(workspace, { ...(preferFile ? { preferFile } : {}) });
    })();
  };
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
      getFileName: () => state.fileName,
      getWorkspaceId: () => state.workspaceId,
      clientToSvg: (x: number, y: number) => viewport.clientToSvgExact({ x, y }),
      svgToClient: (x: number, y: number) => viewport.svgToClient({ x, y }),
      checkForChanges: () => watcher.check(),
      flushPins: () => bookmarks.flush(),
    }),
    writable: false,
    configurable: false,
  });
}

void boot();
