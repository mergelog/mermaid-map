import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

/**
 * クライアント（ブラウザ側）のビルド設定。
 * 出力は dist/client に置き、LocalServer が静的配信する。
 */
export default defineConfig({
  root: fileURLToPath(new URL('./src/client', import.meta.url)),
  base: '/',
  build: {
    outDir: fileURLToPath(new URL('./dist/client', import.meta.url)),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 4096,
  },
  server: {
    host: '127.0.0.1',
  },
});
