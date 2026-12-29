/**
 * 大規模シーケンス図の性能検証（要件 9）。
 *
 * 100 / 500 / 1000 メッセージのサンプルについて、
 * 初期描画時間・パン / ズーム時の応答性・JS ヒープ使用量を実測する。
 * 計測値はコンソールに出力し、README に記載する根拠とする。
 */
import { expect, test } from './fixtures.js';
import { createSource } from '../../scripts/generate-samples.js';

interface Metrics {
  messages: number;
  sourceChars: number;
  svgElements: number;
  contentHeight: number;
  initialRenderMs: number;
  /** 全体表示付近（ラベル省略あり）でのパン。 */
  panFrameMs: { median: number; p95: number; frames: number };
  zoomFrameMs: { median: number; p95: number; frames: number };
  /** ラベルを表示する倍率でのパン（詳細を読む状態）。 */
  panReadableMs: { median: number; p95: number; frames: number };
  labelsHiddenAtFit: boolean;
  heapMB: number;
}

const collected: Metrics[] = [];

/** rAF の間隔を記録しながら操作を実行し、フレーム時間の統計を返す。 */
async function measureFrames(
  page: import('@playwright/test').Page,
  action: () => Promise<void>,
): Promise<{ median: number; p95: number; frames: number }> {
  await page.evaluate(() => {
    const samples: number[] = [];
    (window as unknown as { __frames: number[] }).__frames = samples;
    let last = performance.now();
    const tick = (): void => {
      const now = performance.now();
      samples.push(now - last);
      last = now;
      (window as unknown as { __frameHandle: number }).__frameHandle = requestAnimationFrame(tick);
    };
    (window as unknown as { __frameHandle: number }).__frameHandle = requestAnimationFrame(tick);
  });

  await action();

  return page.evaluate(() => {
    const win = window as unknown as { __frames: number[]; __frameHandle: number };
    cancelAnimationFrame(win.__frameHandle);
    // 最初の数フレームは計測開始の影響を受けるため捨てる
    const samples = win.__frames.slice(3).sort((a, b) => a - b);
    if (samples.length === 0) return { median: 0, p95: 0, frames: 0 };
    const at = (ratio: number): number => samples[Math.min(samples.length - 1, Math.floor(samples.length * ratio))]!;
    return {
      median: Math.round(at(0.5) * 100) / 100,
      p95: Math.round(at(0.95) * 100) / 100,
      frames: samples.length,
    };
  });
}

for (const messages of [100, 500, 1000]) {
  test(`${messages} メッセージのシーケンス図を快適に操作できる`, async ({ page, startApp }) => {
    const source = createSource(messages);
    const app = await startApp({ source, fileName: `perf-${messages}.mmd`, open: false });

    // 初期描画時間：フォルダを開いてから viewBox が入るまで
    // （ファイル読み込み + Mermaid のパース・レイアウト・描画を含む）
    const startedAt = Date.now();
    await app.open();
    const initialRenderMs = Date.now() - startedAt;

    const info = await page.evaluate(() => ({
      svgElements: document.querySelectorAll('#svgHost svg *').length,
      content: window.__mmdView.getContent(),
    }));

    // 全体表示のままラベルが省略されているか。
    // ズーム操作のあとで読むと「全体表示での値」にならないため、ここで取る。
    const labelsHiddenAtFit = await page.evaluate(() => window.__mmdView.getLabelsHidden());

    // パン：画面中央から大きくドラッグする
    const panFrameMs = await measureFrames(page, async () => {
      await page.mouse.move(700, 400);
      await page.mouse.down();
      for (let i = 0; i < 30; i += 1) {
        await page.mouse.move(700 - i * 8, 400 - i * 6);
      }
      await page.mouse.up();
    });

    // ズーム：カーソル位置を中心に連続ズーム
    const zoomFrameMs = await measureFrames(page, async () => {
      await page.mouse.move(700, 400);
      for (let i = 0; i < 20; i += 1) {
        await page.mouse.wheel(0, i % 2 === 0 ? -160 : 120);
      }
      await page.waitForTimeout(120);
    });

    // ラベルが見える倍率（詳細を読む状態）でのパン応答性も測る
    for (let i = 0; i < 40; i += 1) {
      if (await page.evaluate(() => window.__mmdView.getState().scale >= 0.5)) break;
      await page.mouse.move(700, 400);
      await page.mouse.wheel(0, -500);
    }
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.__mmdView.getLabelsHidden())).toBe(false);
    const panReadableMs = await measureFrames(page, async () => {
      await page.mouse.move(700, 400);
      await page.mouse.down();
      for (let i = 0; i < 30; i += 1) {
        await page.mouse.move(700 - i * 8, 400 - i * 6);
      }
      await page.mouse.up();
    });

    const heapMB = await page.evaluate(() => {
      const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
      return memory ? Math.round((memory.usedJSHeapSize / 1024 / 1024) * 10) / 10 : 0;
    });

    const metrics: Metrics = {
      messages,
      sourceChars: source.length,
      svgElements: info.svgElements,
      contentHeight: Math.round(info.content.height),
      initialRenderMs,
      panFrameMs,
      zoomFrameMs,
      panReadableMs,
      labelsHiddenAtFit,
      heapMB,
    };
    collected.push(metrics);
    console.log(`[perf] ${JSON.stringify(metrics)}`);

    // 回帰検知のための緩い上限（環境差を考慮し、明確な破綻だけを検出する）
    expect(initialRenderMs).toBeLessThan(20_000);
    expect(panFrameMs.median).toBeLessThan(60);
    expect(zoomFrameMs.median).toBeLessThan(60);
    expect(panReadableMs.median).toBeLessThan(80);

    // パン・ズームで SVG を作り直していないこと
    await expect(page.locator('#svgHost svg')).toHaveCount(1);
  });
}

test.afterAll(() => {
  if (collected.length === 0) return;
  console.log('\n=== 性能計測結果 ===');
  console.log(
    [
      'messages'.padStart(9),
      'chars'.padStart(8),
      'svg要素'.padStart(8),
      '初期描画ms'.padStart(11),
      'panP50'.padStart(8),
      'panP95'.padStart(8),
      'zoomP50'.padStart(8),
      'zoomP95'.padStart(8),
      '読取panP50'.padStart(10),
      '読取panP95'.padStart(10),
      'heapMB'.padStart(7),
    ].join(' '),
  );
  for (const m of collected) {
    console.log(
      [
        String(m.messages).padStart(9),
        String(m.sourceChars).padStart(8),
        String(m.svgElements).padStart(8),
        String(m.initialRenderMs).padStart(11),
        String(m.panFrameMs.median).padStart(8),
        String(m.panFrameMs.p95).padStart(8),
        String(m.zoomFrameMs.median).padStart(8),
        String(m.zoomFrameMs.p95).padStart(8),
        String(m.panReadableMs.median).padStart(10),
        String(m.panReadableMs.p95).padStart(10),
        String(m.heapMB).padStart(7),
      ].join(' '),
    );
  }
});
