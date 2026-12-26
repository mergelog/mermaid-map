/** ローカル HTTP API（取得・保存・SSE）とセキュリティガードの検証。 */
import { mkdir, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDir } from './helpers.js';
import { LocalServer } from '../../src/server/LocalServer.js';
import { hashSource } from '../../src/server/source-file.js';
import type { Pin, StatePayload } from '../../src/shared/types.js';

const SOURCE = 'sequenceDiagram\n  A->>B: hello\n';

let dir: string;
let cleanup: () => Promise<void>;
let targetPath: string;
let server: LocalServer;
let origin: string;

function makePin(id: string): Pin {
  return {
    id,
    name: 'ピン',
    memo: '',
    x: 1,
    y: 2,
    viewBox: { x: 0, y: 0, width: 800, height: 600 },
    view: { centerX: 400, centerY: 300, scale: 1 },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    sourceHash: 'h',
  };
}

beforeEach(async () => {
  ({ dir, cleanup } = await createTempDir('mmd-view-server-'));
  targetPath = path.join(dir, 'flow.mmd');
  await writeFile(targetPath, SOURCE, 'utf8');

  // 静的配信用の最小クライアント（本物の dist/client の代わり）
  const clientDir = path.join(dir, 'client');
  await mkdir(clientDir, { recursive: true });
  await writeFile(
    path.join(clientDir, 'index.html'),
    '<!doctype html><meta name="mmd-view-token" content="__MMD_VIEW_TOKEN__"><body></body>',
    'utf8',
  );
  await writeFile(path.join(clientDir, 'app.js'), 'export const ok = 1;\n', 'utf8');

  server = new LocalServer({ targetPath, port: 0, clientDir, logger: { log() {}, warn() {}, error() {} } });
  const started = await server.start();
  origin = started.url;
});

afterEach(async () => {
  await server.stop();
  await cleanup();
});

const get = (path: string, init?: RequestInit) =>
  fetch(`${origin}${path}`, { ...init, headers: { Origin: origin, ...init?.headers } });

/** 禁止ヘッダ（Host など）を指定するための生 HTTP リクエスト。 */
function rawStatus(port: number, path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('バインド先', () => {
  it('127.0.0.1 で待ち受ける', () => {
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });
});

describe('GET /api/state', () => {
  it('ソース・ハッシュ・ピンをまとめて返す', async () => {
    const response = await get('/api/state');
    expect(response.status).toBe(200);
    const payload = (await response.json()) as StatePayload;
    expect(payload.source).toBe(SOURCE);
    expect(payload.hash).toBe(hashSource(SOURCE));
    expect(payload.pins).toEqual([]);
    expect(payload.file).toEqual({ name: 'flow.mmd', pinsName: 'flow.mmd.pins.json' });
  });
});

describe('PUT /api/pins', () => {
  it('トークン付きなら保存でき、再取得で復元される', async () => {
    const response = await get('/api/pins', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Mmd-View-Token': server.csrfToken },
      body: JSON.stringify({ pins: [makePin('p-1')] }),
    });
    expect(response.status).toBe(200);

    const reloaded = await (await get('/api/pins')).json();
    expect(reloaded.pins).toHaveLength(1);
    expect(reloaded.pins[0].id).toBe('p-1');

    const state = (await (await get('/api/state')).json()) as StatePayload;
    expect(state.pins).toHaveLength(1);
  });

  it('不正なピンは除去される', async () => {
    const response = await get('/api/pins', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Mmd-View-Token': server.csrfToken },
      body: JSON.stringify({ pins: [makePin('p-1'), { id: '../x' }, 'nope'] }),
    });
    const saved = await response.json();
    expect(saved.pins.map((pin: Pin) => pin.id)).toEqual(['p-1']);
  });
});

describe('セキュリティ', () => {
  it('CSRF トークンが無い変更要求を拒否する', async () => {
    const response = await get('/api/pins', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pins: [] }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'invalid_token' });
  });

  it('トークンが誤っていれば拒否する', async () => {
    const response = await get('/api/pins', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Mmd-View-Token': 'wrong' },
      body: JSON.stringify({ pins: [] }),
    });
    expect(response.status).toBe(403);
  });

  it('別オリジンからの要求を拒否する', async () => {
    const response = await fetch(`${origin}/api/state`, {
      headers: { Origin: 'http://evil.example.com' },
    });
    expect(response.status).toBe(403);
  });

  it('Host ヘッダが別名なら拒否する（DNS リバインディング対策）', async () => {
    // fetch は Host を上書きできない（禁止ヘッダ）ため、生の http.request で検証する
    const { port } = new URL(origin);
    expect(await rawStatus(Number(port), '/api/state', { Host: 'attacker.example.com' })).toBe(403);
    expect(await rawStatus(Number(port), '/api/state', { Host: `127.0.0.1:${port}` })).toBe(200);
  });

  it('クロスサイトからのリクエストを拒否する', async () => {
    const response = await fetch(`${origin}/api/state`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(response.status).toBe(403);
  });

  it('HTML には CSP と埋め込みトークンが付く', async () => {
    const response = await get('/');
    const csp = response.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(await response.text()).toContain(`content="${server.csrfToken}"`);
  });

  it('指定ファイル以外を読み出す経路が無い', async () => {
    for (const target of [
      '/../../etc/passwd',
      '/api/source?path=/etc/passwd',
      '/%2e%2e/%2e%2e/etc/passwd',
    ]) {
      const response = await get(target);
      if (target.startsWith('/api/source')) {
        // クエリは無視され、常に起動時に指定されたファイルが返る
        expect((await response.json()).source).toBe(SOURCE);
      } else {
        expect([400, 403, 404]).toContain(response.status);
      }
    }
  });
});

describe('静的配信', () => {
  it('アセットを配信する', async () => {
    const response = await get('/app.js');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('export const ok');
  });

  it('未知のパスは 404 JSON', async () => {
    const response = await get('/does-not-exist');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found' });
  });
});

describe('SSE', () => {
  it('接続直後に hello を送り、変更時に source-changed を送る', async () => {
    const controller = new AbortController();
    const response = await get('/api/events', { signal: controller.signal });
    expect(response.headers.get('content-type')).toContain('text/event-stream');

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const readEvent = async (): Promise<Record<string, unknown>> => {
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) throw new Error('ストリームが閉じました');
        buffer += decoder.decode(value, { stream: true });
        const match = /data: (.*)\n\n/.exec(buffer);
        if (match) return JSON.parse(match[1] as string);
      }
    };

    const hello = await readEvent();
    expect(hello).toMatchObject({ type: 'hello', hash: hashSource(SOURCE) });

    const next = 'sequenceDiagram\n  A->>B: changed\n';
    await new Promise((resolve) => setTimeout(resolve, 150));
    await writeFile(targetPath, next, 'utf8');

    const changed = await readEvent();
    expect(changed).toMatchObject({ type: 'source-changed', hash: hashSource(next) });

    controller.abort();
  });
});
