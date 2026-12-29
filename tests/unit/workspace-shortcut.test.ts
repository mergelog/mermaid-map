/**
 * @vitest-environment jsdom
 *
 * ショートカット（HTML リダイレクタ）の組み立てとリンクの解釈の検証。
 */
import { describe, expect, it } from 'vitest';
import {
  baseUrlOf,
  parseShortcutHash,
  shortcutHtml,
  shortcutNameFor,
  shortcutUrl,
} from '../../src/client/modules/workspace/shortcut.js';

const BASE = 'https://mergelog.github.io/mermaid-map/';

it('ショートカットの名前はピン JSON と同じ命名規則', () => {
  expect(shortcutNameFor('authentication.mmd')).toBe('authentication.mmd.open.html');
});

describe('shortcutUrl', () => {
  it('フォルダ ID とファイル名をハッシュに載せる', () => {
    const url = shortcutUrl({ baseUrl: BASE, workspaceId: 'a1b2c3d4', fileName: 'flow.mmd' });
    expect(url).toBe(`${BASE}#ws=a1b2c3d4&file=flow.mmd`);
  });

  it('クエリではなくハッシュを使う（サーバーへ送信させないため）', () => {
    const url = shortcutUrl({ baseUrl: BASE, workspaceId: 'x', fileName: 'y.mmd' });
    expect(new URL(url).search).toBe('');
    expect(new URL(url).hash).not.toBe('');
  });

  it('ファイル名を省略するとフォルダだけを指す', () => {
    expect(shortcutUrl({ baseUrl: BASE, workspaceId: 'x' })).toBe(`${BASE}#ws=x`);
  });

  it('記号を含むファイル名をエスケープする', () => {
    const url = shortcutUrl({ baseUrl: BASE, workspaceId: 'x', fileName: '認証 & 認可.mmd' });
    expect(url).toContain('file=%E8%AA%8D%E8%A8%BC+%26+%E8%AA%8D%E5%8F%AF.mmd');
    expect(parseShortcutHash(new URL(url).hash).fileName).toBe('認証 & 認可.mmd');
  });
});

describe('parseShortcutHash', () => {
  it('ws と file を読み取る', () => {
    expect(parseShortcutHash('#ws=abc&file=flow.mmd')).toEqual({
      workspaceId: 'abc',
      fileName: 'flow.mmd',
    });
  });

  it('先頭の # が無くても読める', () => {
    expect(parseShortcutHash('ws=abc')).toEqual({ workspaceId: 'abc' });
  });

  it('空・無関係なハッシュでは何も返さない', () => {
    expect(parseShortcutHash('')).toEqual({});
    expect(parseShortcutHash('#')).toEqual({});
    expect(parseShortcutHash('#section-3')).toEqual({});
  });
});

it('baseUrlOf はハッシュを除いたアプリの URL を返す', () => {
  expect(baseUrlOf({ origin: 'https://example.com', pathname: '/app/' })).toBe(
    'https://example.com/app/',
  );
});

describe('shortcutHtml', () => {
  const target = { baseUrl: BASE, workspaceId: 'a1b2c3d4', fileName: 'flow.mmd' };

  it('meta refresh とリンクの両方を置く（JS 無効でも転送される）', () => {
    const html = shortcutHtml(target, 'flow.mmd');
    expect(html).toContain('<meta http-equiv="refresh"');
    expect(html).toContain(`${BASE}#ws=a1b2c3d4&amp;file=flow.mmd`);
    expect(html).toContain('<a href=');
    expect(html).not.toContain('<script');
  });

  it('ファイル名の HTML を無害化する', () => {
    const html = shortcutHtml(
      { ...target, fileName: '<img src=x onerror=alert(1)>.mmd' },
      '<img src=x onerror=alert(1)>.mmd',
    );
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');

    // 実際にパースしても要素が生えないこと
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelector('img')).toBeNull();
    expect(doc.querySelector('script')).toBeNull();
  });

  it('転送先がリンクと meta で一致する', () => {
    const doc = new DOMParser().parseFromString(shortcutHtml(target, 'flow.mmd'), 'text/html');
    const meta = doc.querySelector('meta[http-equiv="refresh"]')?.getAttribute('content') ?? '';
    const href = doc.querySelector('a')?.getAttribute('href');
    expect(meta).toBe(`0; url=${href}`);
    expect(href).toBe(`${BASE}#ws=a1b2c3d4&file=flow.mmd`);
  });
});
