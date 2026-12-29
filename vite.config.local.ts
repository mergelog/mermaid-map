import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/**
 * ローカル版（`file://`）のビルド設定。
 *
 * 配信サーバーを一切使わず、HTML を 1 枚ダブルクリックするだけで使えるようにする。
 * `dist/`（GitHub Pages 版）との違いは **配り方だけ** で、アプリのコードは共通。
 *
 * なぜ 1 枚にまとめるのか
 * - `file://` のページは不透明なオリジン（`null`）として扱われるため、
 *   `<script type="module" src="...">` や `<link rel="stylesheet">` といった
 *   **サブリソースの読み込みが CORS で全て拒否される**
 *   （"Cross origin requests are only supported for protocol schemes: http, https, ..."）。
 * - インラインの `<script type="module">` と `<style>` は取得が発生しないため動く。
 * - つまり `file://` で動かす条件は「外部ファイルを 1 つも参照しないこと」に尽きる。
 *
 * そのため
 * - コード分割を止めて JS を 1 チャンクに畳み（`codeSplitting: false`）、
 * - CSS もコード分割せず（`cssCodeSplit: false`）、
 * - 生成物を HTML に流し込んで `dist-local/mmd-view.html` 1 ファイルだけを出力する。
 */

const OUT_FILE = 'mmd-view.html';

/**
 * `file://` 向けの CSP。
 *
 * 不透明なオリジンでは `'self'` が何にもマッチしないため、`dist/` 版の
 * `script-src 'self'` は使えない。代わりに **インラインスクリプトのハッシュ**を許可する。
 * `'unsafe-inline'` にしないのは、スクリプトの中身が 1 バイトでも変われば
 * 実行されなくなる（＝ビルド成果物の改竄に気付ける）状態を保つため。
 */
function cspFor(scriptHash: string): string {
  return [
    "default-src 'none'",
    `script-src '${scriptHash}'`,
    // Mermaid は生成した SVG 内に <style> を埋め込むため inline style が必要
    "style-src 'unsafe-inline'",
    // 画像・フォントは読まない。favicon の data: URL だけ通す
    'img-src data:',
    'font-src data:',
    // 外部送信を一切行わないことを CSP でも保証する
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}

/**
 * コード分割を切ったときに残る、Vite の先読みプレースホルダ。
 *
 * Vite は動的 import を `__vitePreload(() => import(...), __VITE_PRELOAD__<hash>, ...)`
 * に書き換え、第 2 引数（先読みするチャンクの一覧）をチャンク確定後に埋める。
 * コード分割が無いと埋める処理が走らず、識別子のまま残って実行時に
 * `__VITE_PRELOAD__… is not defined` になる（Mermaid の図種別ロードが全滅する）。
 * 分割が無い＝先読みすべき依存も無いので、`void 0` に潰してよい。
 */
const PRELOAD_PLACEHOLDER = /__VITE_PRELOAD__[0-9a-f]+/g;

/** JS / CSS を HTML に流し込み、1 ファイルだけを出力する。 */
function singleFilePlugin(): Plugin {
  return {
    name: 'mmd-view-single-file',
    apply: 'build',
    enforce: 'post',
    renderChunk(code) {
      const replaced = code.replace(PRELOAD_PLACEHOLDER, 'void 0');
      return replaced === code ? null : { code: replaced, map: null };
    },
    generateBundle(_options, bundle) {
      const htmlKey = Object.keys(bundle).find((key) => key.endsWith('.html'));
      if (!htmlKey) return this.error('index.html が出力に見つかりません');
      const htmlAsset = bundle[htmlKey];
      if (!htmlAsset || htmlAsset.type !== 'asset') {
        return this.error('index.html が asset ではありません');
      }

      let code = '';
      let styles = '';
      const leftovers: string[] = [];

      for (const [key, item] of Object.entries(bundle)) {
        if (key === htmlKey) continue;
        if (item.type === 'chunk') {
          // codeSplitting: false により、エントリ 1 つに畳まれているはず。
          // 畳み切れていないチャンクが残ると file:// で読み込めないため、ここで止める。
          if (item.isEntry && !code) code = item.code;
          else leftovers.push(key);
        } else if (key.endsWith('.css')) {
          styles += String(item.source);
        } else {
          leftovers.push(key);
        }
        delete bundle[key];
      }

      if (!code) return this.error('エントリチャンクが見つかりません');
      if (leftovers.length > 0) {
        return this.error(
          `1 ファイルに畳めない成果物が残りました（file:// では読み込めません）: ${leftovers.join(', ')}`,
        );
      }

      // </script> が JS の文字列リテラルに現れると HTML 側でスクリプトが閉じてしまう。
      // 文字列中では \/ と / は同義なので、エスケープしても意味は変わらない。
      const inlineCode = code.replaceAll('</script', '<\\/script');
      const scriptHash = `sha256-${createHash('sha256').update(inlineCode, 'utf8').digest('base64')}`;

      // 先に外枠（HTML）だけを組み立て、最後に中身を流し込む。
      // 中身を入れる前に検査するのは、Mermaid のコードに含まれる href="..." のような
      // 文字列まで「外部参照」と誤検知しないため。
      const SCRIPT_SLOT = '<!--mmd-view:script-->';
      const STYLE_SLOT = '<!--mmd-view:style-->';
      const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${cspFor(scriptHash)}" />`;
      let html = String(htmlAsset.source)
        .replace(/<script type="module"[^>]*><\/script>/, () => SCRIPT_SLOT)
        .replace(/<link rel="stylesheet"[^>]*>/, () => STYLE_SLOT)
        .replace('<meta name="color-scheme"', () => `${cspMeta}\n    <meta name="color-scheme"`);

      if (!html.includes(SCRIPT_SLOT)) {
        return this.error('スクリプトタグを差し替えられませんでした');
      }
      if (!html.includes(STYLE_SLOT)) {
        return this.error('スタイルシートのリンクを差し替えられませんでした');
      }
      if (!html.includes('Content-Security-Policy')) {
        return this.error('CSP を差し込めませんでした');
      }
      if (inlineCode.includes('__VITE_PRELOAD__')) {
        return this.error('__VITE_PRELOAD__ のプレースホルダが残っています（動的 import が壊れます）');
      }
      const external = html.match(/(?:src|href)="(?!data:)[^"]*"/);
      if (external) {
        return this.error(
          `外部ファイルへの参照が残っています（file:// では読み込めません）: ${external[0]}`,
        );
      }

      html = html
        .replace(SCRIPT_SLOT, () => `<script type="module">${inlineCode}</script>`)
        .replace(STYLE_SLOT, () => `<style>${styles}</style>`);

      // Rolldown は bundle への代入を受け付けないため、出力は emitFile で作り直す
      // （元の index.html は上のループと同様に delete で取り下げる）。
      delete bundle[htmlKey];
      this.emitFile({ type: 'asset', fileName: OUT_FILE, source: html });
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('./src/client', import.meta.url)),
  base: './',
  plugins: [singleFilePlugin()],
  build: {
    outDir: fileURLToPath(new URL('./dist-local', import.meta.url)),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    // CSS を 1 つにまとめ、アセットは全てインライン化する（外部参照を残さないため）
    cssCodeSplit: false,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    chunkSizeWarningLimit: 8192,
    // 1 ファイルなので先読み（modulepreload）は不要。
    // なお false にしても Vite は動的 import を __vitePreload() で包むのをやめないため、
    // 残るプレースホルダは renderChunk 側で潰している（PRELOAD_PLACEHOLDER 参照）。
    modulePreload: false,
    rollupOptions: {
      output: {
        // Mermaid は図の種類ごとに動的 import するため、畳まないとチャンクが 200 個できる
        codeSplitting: false,
      },
    },
  },
});
