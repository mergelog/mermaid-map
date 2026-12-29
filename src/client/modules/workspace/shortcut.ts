/**
 * ショートカット（フォルダに置く HTML リダイレクタ）の組み立てとリンクの解釈。
 *
 * ローカルファイルをダブルクリックして目的の図まで一気に開けるようにする。
 * `.url`（Windows のインターネットショートカット）は Chromium が書き込みを
 * 拒否する（`Name is not allowed.`）ため、どの OS でも開ける HTML を置く。
 *
 * 対象の指定は **ハッシュ**（`#ws=...&file=...`）で行う。クエリにするとホスティング側へ
 * 送信されるが、ハッシュならブラウザの外に出ないため、フォルダ ID とファイル名が
 * サーバーのログに残らない。
 */

/** リンクが指す対象。 */
export interface ShortcutTarget {
  /** アプリの URL（ハッシュ・クエリを除く）。 */
  baseUrl: string;
  /** IndexedDB に記憶したフォルダの ID。 */
  workspaceId: string;
  /** 開くファイル名（省略時はフォルダだけを開く）。 */
  fileName?: string;
}

/** ハッシュから読み取った対象。 */
export interface ShortcutRequest {
  workspaceId?: string;
  fileName?: string;
}

/** `<ファイル名>.open.html`（ピン JSON と同じ命名規則にそろえる）。 */
export function shortcutNameFor(fileName: string): string {
  return `${fileName}.open.html`;
}

/** 対象を指す URL。 */
export function shortcutUrl(target: ShortcutTarget): string {
  const params = new URLSearchParams({ ws: target.workspaceId });
  if (target.fileName) params.set('file', target.fileName);
  return `${target.baseUrl}#${params.toString()}`;
}

/** 現在の場所から、ハッシュを除いたアプリの URL を得る。 */
export function baseUrlOf(location: { origin: string; pathname: string }): string {
  return `${location.origin}${location.pathname}`;
}

/** `#ws=...&file=...` を読み取る。 */
export function parseShortcutHash(hash: string): ShortcutRequest {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const workspaceId = params.get('ws') ?? undefined;
  const fileName = params.get('file') ?? undefined;
  return {
    ...(workspaceId ? { workspaceId } : {}),
    ...(fileName ? { fileName } : {}),
  };
}

/**
 * ショートカットの中身。
 *
 * - `meta refresh` を主役にする（JavaScript が無効でも転送される）
 * - 転送されなかった場合に備えてリンクも置く
 * - ファイル名やフォルダ名はユーザー由来の文字列なので必ずエスケープする
 */
export function shortcutHtml(target: ShortcutTarget, label: string): string {
  const url = shortcutUrl(target);
  const escapedUrl = escapeHtml(url);
  const escapedLabel = escapeHtml(label);
  return `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <title>mmd-view で開く — ${escapedLabel}</title>
    <meta http-equiv="refresh" content="0; url=${escapedUrl}" />
    <meta name="robots" content="noindex" />
    <style>
      body {
        margin: 0;
        display: grid;
        place-items: center;
        min-height: 100vh;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Hiragino Sans',
          'Noto Sans JP', sans-serif;
        color: #1c1f26;
        background: #f6f7f9;
      }
      .card { text-align: center; }
      a { color: #3d5afe; }
      p { margin: 6px 0; font-size: 14px; }
      .dim { color: #666d7a; font-size: 12px; }
    </style>
  </head>
  <body>
    <div class="card">
      <p>mmd-view で <strong>${escapedLabel}</strong> を開いています…</p>
      <p><a href="${escapedUrl}">開かない場合はこちら</a></p>
      <p class="dim">
        このファイルは mmd-view が作成したショートカットです。<br />
        初めて使うブラウザではフォルダの選択が必要になります。
      </p>
    </div>
  </body>
</html>
`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
