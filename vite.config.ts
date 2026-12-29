import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/**
 * ブラウザのみで動作する静的サイトとしてビルドする。
 * 出力（dist/）はそのまま任意の静的ホスティングに置ける。
 */

/** 外部との通信を禁止する CSP を、ビルド時だけ meta として差し込む。 */
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  // Mermaid は生成した SVG 内に <style> を埋め込むため inline style が必要
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  // 外部送信を一切行わないことを CSP でも保証する
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  // frame-ancestors は meta では無視される（ヘッダ専用）。
  // 埋め込みを禁止したい場合は配信側で X-Frame-Options / CSP ヘッダを付ける。
  "object-src 'none'",
].join('; ');

function cspPlugin(): Plugin {
  return {
    name: 'mmd-view-csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (html) =>
        html.replace(
          '<meta name="color-scheme"',
          `<meta http-equiv="Content-Security-Policy" content="${CSP}" />\n    <meta name="color-scheme"`,
        ),
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('./src/client', import.meta.url)),
  // 相対パスで出力し、サブディレクトリ配信（GitHub Pages など）でも動くようにする
  base: './',
  plugins: [cspPlugin()],
  build: {
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: true,
    target: 'es2022',
    // ソースマップは出さない。
    // DevTools が *.js.map を取得しようとすると connect-src 'none' に弾かれ、
    // チャンクの数だけコンソールに CSP 違反が並ぶため（動作には影響しないがノイズになる）。
    // 公開物のサイズも 14MB → 2.6MB に減る。デバッグは npm run dev 側で行う。
    sourcemap: false,
    chunkSizeWarningLimit: 4096,
    // Chromium 限定のため modulepreload のポリフィル（インラインスクリプト）は不要。
    // CSP の script-src 'self' を 'unsafe-inline' なしで通すためにも外す。
    modulePreload: { polyfill: false },
  },
  server: {
    host: '127.0.0.1',
  },
  preview: {
    host: '127.0.0.1',
  },
});
