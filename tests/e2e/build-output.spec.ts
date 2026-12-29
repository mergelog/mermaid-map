/**
 * 配信物（dist/）そのものの検査。
 *
 * ブラウザ上の振る舞いではなくビルド成果物を見るため、
 * ローカル版（file://）の実行では対象が違う（tests/e2e/local-file.spec.ts を参照）。
 */
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from './fixtures.js';

test('配信物にソースマップが含まれない（DevTools が CSP に弾かれないこと）', async () => {
  // *.js.map への参照が残っていると、DevTools を開いたときだけ
  // connect-src 'none' 違反がチャンクの数だけコンソールに並ぶ。
  // 実行時には現れない問題なので、ビルド成果物そのものを検査する。
  const distDir = fileURLToPath(new URL('../../dist/assets/', import.meta.url));

  const files = await readdir(distDir);
  expect(files.length).toBeGreaterThan(0);
  expect(files.filter((name) => name.endsWith('.map'))).toEqual([]);

  for (const name of files.filter((f) => f.endsWith('.js'))) {
    const body = await readFile(`${distDir}${name}`, 'utf8');
    expect(body, `${name} に sourceMappingURL が残っている`).not.toContain('sourceMappingURL');
  }
});
