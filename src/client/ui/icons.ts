/**
 * Lucide アイコンを SVG 要素として生成する薄いラッパー。
 * 必要なアイコンだけを個別 import して、バンドルサイズを抑える。
 */
import {
  Check,
  createElement,
  Crosshair,
  FileCode2,
  FolderOpen,
  Link2,
  Expand,
  Eye,
  EyeOff,
  MapPin,
  MoveHorizontal,
  Pencil,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Trash2,
  TriangleAlert,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide';

const ICONS = {
  check: Check,
  crosshair: Crosshair,
  file: FileCode2,
  folder: FolderOpen,
  link: Link2,
  expand: Expand,
  eye: Eye,
  eyeOff: EyeOff,
  mapPin: MapPin,
  fitWidth: MoveHorizontal,
  pencil: Pencil,
  panelLeftClose: PanelLeftClose,
  panelLeftOpen: PanelLeftOpen,
  plus: Plus,
  refresh: RefreshCw,
  trash: Trash2,
  warning: TriangleAlert,
  x: X,
  zoomIn: ZoomIn,
  zoomOut: ZoomOut,
} as const;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName, size = 16): SVGElement {
  const element = createElement(ICONS[name], {
    width: String(size),
    height: String(size),
    'stroke-width': '1.75',
    'aria-hidden': 'true',
    focusable: 'false',
  });
  element.classList.add('icon');
  return element;
}

/** ボタンにアイコンを差し込む（既存の子は置き換えない）。 */
export function prependIcon(button: HTMLElement, name: IconName, size = 16): void {
  button.prepend(icon(name, size));
}
