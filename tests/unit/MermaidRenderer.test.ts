/**
 * @vitest-environment jsdom
 *
 * SVG サニタイズと描画トークン（非同期描画の競合対策）の検証。
 * 実際の Mermaid 描画はブラウザ環境に依存するため E2E で検証する。
 */
import { describe, expect, it } from 'vitest';
import { MermaidRenderer, sanitizeSvg } from '../../src/client/modules/MermaidRenderer.js';

function parse(markup: string): SVGSVGElement {
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
  return doc.documentElement as unknown as SVGSVGElement;
}

describe('sanitizeSvg', () => {
  it('script 要素を取り除く', () => {
    const svg = parse('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><g/></svg>');
    sanitizeSvg(svg);
    expect(svg.querySelector('script')).toBeNull();
    expect(svg.querySelector('g')).not.toBeNull();
  });

  it('イベントハンドラ属性を取り除く', () => {
    const svg = parse(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect onclick="alert(1)" onload="x()" fill="red"/></svg>',
    );
    sanitizeSvg(svg);
    const rect = svg.querySelector('rect')!;
    expect(rect.getAttribute('onclick')).toBeNull();
    expect(rect.getAttribute('onload')).toBeNull();
    expect(rect.getAttribute('fill')).toBe('red');
  });

  it('javascript: スキームの href を取り除き、内部参照は残す', () => {
    const svg = parse(
      '<svg xmlns="http://www.w3.org/2000/svg">' +
        '<a href="javascript:alert(1)"><text>x</text></a>' +
        '<a href="#anchor"><text>y</text></a>' +
        '</svg>',
    );
    sanitizeSvg(svg);
    const links = [...svg.querySelectorAll('a')];
    expect(links[0]!.getAttribute('href')).toBeNull();
    expect(links[1]!.getAttribute('href')).toBe('#anchor');
  });

  it('正常な描画要素は保持する', () => {
    const svg = parse(
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.a{fill:red}</style>' +
        '<g><line x1="0" y1="0" x2="1" y2="1"/><text>Alice</text><polygon points="0,0 1,1"/></g></svg>',
    );
    sanitizeSvg(svg);
    expect(svg.querySelector('style')).not.toBeNull();
    expect(svg.querySelector('line')).not.toBeNull();
    expect(svg.querySelector('text')!.textContent).toBe('Alice');
    expect(svg.querySelector('polygon')).not.toBeNull();
  });
});

describe('描画トークン', () => {
  it('最新のトークンだけが有効になる（古い結果の破棄）', () => {
    const renderer = new MermaidRenderer();
    const first = renderer.nextToken();
    const second = renderer.nextToken();

    expect(renderer.isCurrent(first)).toBe(false);
    expect(renderer.isCurrent(second)).toBe(true);

    const third = renderer.nextToken();
    expect(renderer.isCurrent(second)).toBe(false);
    expect(renderer.isCurrent(third)).toBe(true);
  });
});
