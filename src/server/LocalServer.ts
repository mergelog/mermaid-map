/**
 * LocalServer: HTTP API・SSE・静的ファイル配信。
 *
 * セキュリティ方針（要件 10）
 * - 127.0.0.1 のみにバインドする
 * - 起動時に指定された 1 ファイルしか読まない（パスはリクエストから受け取らない）
 * - Host ヘッダを検証して DNS リバインディングを防ぐ
 * - 変更系 API は CSRF トークン + Origin/Sec-Fetch-Site 検証を必須にする
 * - CSP で外部への接続・スクリプト読み込みを禁止する
 */
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { ServerEvent, StatePayload } from '../shared/types.js';
import { BookmarkRepository } from './BookmarkRepository.js';
import { FileWatcher } from './FileWatcher.js';
import { describeTarget, readSource, type SourceSnapshot } from './source-file.js';

const DEFAULT_HOST = '127.0.0.1';
const CSRF_HEADER = 'x-mmd-view-token';
const TOKEN_PLACEHOLDER = '__MMD_VIEW_TOKEN__';
/** SSE のアイドル接続を維持するための間隔。 */
const SSE_PING_INTERVAL_MS = 25_000;

export interface LocalServerOptions {
  targetPath: string;
  host?: string;
  /** 0 を指定すると空きポートを自動割り当てする。 */
  port?: number;
  /** 静的ファイル（ビルド済みクライアント）のディレクトリ。 */
  clientDir?: string;
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
}

export interface StartedServer {
  url: string;
  port: number;
  host: string;
}

export class LocalServer {
  private readonly targetPath: string;
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly clientDir: string;
  private readonly logger: Pick<Console, 'log' | 'warn' | 'error'>;
  private readonly token = randomBytes(24).toString('base64url');
  private readonly repository: BookmarkRepository;
  private readonly watcher: FileWatcher;
  private readonly clients = new Set<Response>();

  private server: Server | undefined;
  private started: StartedServer | undefined;
  private indexHtml: string | undefined;
  private pingTimer: NodeJS.Timeout | undefined;
  /** 直近に正常に読めたソース（構文エラーや一時削除時のフォールバック用）。 */
  private lastSnapshot: SourceSnapshot | undefined;

  constructor(options: LocalServerOptions) {
    this.targetPath = path.resolve(options.targetPath);
    this.host = options.host ?? DEFAULT_HOST;
    this.requestedPort = options.port ?? 0;
    this.clientDir = options.clientDir ?? defaultClientDir();
    this.logger = options.logger ?? console;
    this.repository = new BookmarkRepository(this.targetPath, { logger: this.logger });
    this.watcher = new FileWatcher({ targetPath: this.targetPath, logger: this.logger });
  }

  async start(): Promise<StartedServer> {
    if (this.started) return this.started;

    this.lastSnapshot = await readSource(this.targetPath);
    this.watcher.setKnownHash(this.lastSnapshot.hash);

    const app = this.createApp();
    this.server = await listen(app, this.requestedPort, this.host);

    const address = this.server.address();
    const port = typeof address === 'object' && address ? address.port : this.requestedPort;
    this.started = { url: `http://${this.host}:${port}`, port, host: this.host };

    this.watcher.on('change', (snapshot) => {
      this.lastSnapshot = snapshot;
      this.broadcast({
        type: 'source-changed',
        hash: snapshot.hash,
        mtimeMs: snapshot.mtimeMs,
      });
    });
    this.watcher.on('missing', () => {
      // ソースは直前の正常な内容を保持したままにする（再描画はさせない）
      this.broadcast({ type: 'source-missing' });
    });
    this.watcher.on('error', (error) => {
      this.logger.warn('[mmd-view] ファイル監視でエラーが発生しました:', error.message);
    });
    this.watcher.start();

    this.pingTimer = setInterval(() => this.broadcast({ type: 'ping' }), SSE_PING_INTERVAL_MS);
    this.pingTimer.unref?.();

    return this.started;
  }

  async stop(): Promise<void> {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
    await this.watcher.stop();
    for (const client of this.clients) client.end();
    this.clients.clear();

    const server = this.server;
    this.server = undefined;
    this.started = undefined;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  /** テスト用: ブラウザが使うトークン。 */
  get csrfToken(): string {
    return this.token;
  }

  private createApp(): express.Express {
    const app = express();
    app.disable('x-powered-by');
    app.set('etag', false);

    app.use((req, res, next) => this.guard(req, res, next));
    app.use(express.json({ limit: '4mb' }));

    app.get('/', (_req, res, next) => {
      void this.sendIndex(res).catch(next);
    });
    app.get('/index.html', (_req, res, next) => {
      void this.sendIndex(res).catch(next);
    });

    app.get('/api/state', (_req, res, next) => {
      void this.handleState(res).catch(next);
    });
    app.get('/api/source', (_req, res, next) => {
      void this.handleSource(res).catch(next);
    });
    app.get('/api/pins', (_req, res, next) => {
      void this.repository
        .load()
        .then((file) => res.json(file))
        .catch(next);
    });
    app.put('/api/pins', (req, res, next) => {
      const body = req.body as { pins?: unknown } | undefined;
      void this.repository
        .save(body?.pins)
        .then((file) => res.json(file))
        .catch(next);
    });
    app.get('/api/events', (req, res) => this.handleEvents(req, res));

    app.use(
      express.static(this.clientDir, {
        index: false,
        dotfiles: 'deny',
        etag: true,
        maxAge: 0,
        setHeaders: (res) => {
          res.setHeader('Cache-Control', 'no-cache');
        },
      }),
    );

    app.use((_req, res) => {
      res.status(404).json({ error: 'not_found' });
    });

    app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      this.logger.error('[mmd-view] リクエスト処理に失敗しました:', error);
      if (res.headersSent) return;
      res.status(500).json({ error: 'internal_error' });
    });

    return app;
  }

  /** Host / Origin / CSRF の検証と共通セキュリティヘッダ。 */
  private guard(req: Request, res: Response, next: NextFunction): void {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

    if (!this.isAllowedHost(req.headers.host)) {
      res.status(403).json({ error: 'forbidden_host' });
      return;
    }

    const origin = req.headers.origin;
    if (typeof origin === 'string' && !this.isAllowedOrigin(origin)) {
      res.status(403).json({ error: 'forbidden_origin' });
      return;
    }

    const site = req.headers['sec-fetch-site'];
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') {
      res.status(403).json({ error: 'forbidden_site' });
      return;
    }

    const isMutating = req.method !== 'GET' && req.method !== 'HEAD';
    if (isMutating && req.headers[CSRF_HEADER] !== this.token) {
      res.status(403).json({ error: 'invalid_token' });
      return;
    }

    next();
  }

  private isAllowedHost(host: string | undefined): boolean {
    if (!host) return false;
    const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
  }

  private isAllowedOrigin(origin: string): boolean {
    try {
      const url = new URL(origin);
      return (
        url.protocol === 'http:' &&
        this.isAllowedHost(url.host) &&
        (!this.started || url.port === String(this.started.port))
      );
    } catch {
      return false;
    }
  }

  private async sendIndex(res: Response): Promise<void> {
    if (this.indexHtml === undefined) {
      const raw = await readFile(path.join(this.clientDir, 'index.html'), 'utf8');
      this.indexHtml = raw.replaceAll(TOKEN_PLACEHOLDER, this.token);
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'none'",
        "script-src 'self'",
        // Mermaid は生成した SVG 内に <style> を埋め込むため inline style が必要
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
        "object-src 'none'",
      ].join('; '),
    );
    res.send(this.indexHtml);
  }

  private async handleState(res: Response): Promise<void> {
    const snapshot = await this.readSourceSafely();
    const file = await this.repository.load();
    const payload: StatePayload = {
      file: describeTarget(this.targetPath),
      source: snapshot.source,
      hash: snapshot.hash,
      mtimeMs: snapshot.mtimeMs,
      pins: file.pins,
    };
    res.setHeader('Cache-Control', 'no-store');
    res.json(payload);
  }

  private async handleSource(res: Response): Promise<void> {
    const snapshot = await this.readSourceSafely();
    res.setHeader('Cache-Control', 'no-store');
    res.json(snapshot);
  }

  /**
   * ソースを読む。一時的に削除されている場合は直前の正常な内容を返し、
   * クライアント側の描画を維持する。
   */
  private async readSourceSafely(): Promise<SourceSnapshot> {
    try {
      const snapshot = await readSource(this.targetPath);
      this.lastSnapshot = snapshot;
      return snapshot;
    } catch (error) {
      if (this.lastSnapshot) return this.lastSnapshot;
      throw error;
    }
  }

  private handleEvents(req: Request, res: Response): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    this.clients.add(res);
    this.write(res, {
      type: 'hello',
      hash: this.lastSnapshot?.hash ?? '',
      mtimeMs: this.lastSnapshot?.mtimeMs ?? 0,
    });

    const cleanup = (): void => {
      this.clients.delete(res);
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
  }

  private broadcast(event: ServerEvent): void {
    for (const client of this.clients) {
      this.write(client, event);
    }
  }

  private write(res: Response, event: ServerEvent): void {
    try {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      this.clients.delete(res);
    }
  }
}

function listen(app: express.Express, port: number, host: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    server.once('listening', () => {
      server.removeListener('error', reject);
      resolve(server);
    });
    server.once('error', reject);
  });
}

function defaultClientDir(): string {
  // dist/server/LocalServer.js -> dist/client
  return fileURLToPath(new URL('../client/', import.meta.url));
}
