/**
 * ローカル HTTP API クライアント。
 *
 * 変更系リクエストには index.html に埋め込まれた CSRF トークンを付ける。
 * 外部サーバーへは一切アクセスしない（すべて同一オリジンの相対パス）。
 */
import type { Pin, PinFile, ServerEvent, SourcePayload, StatePayload } from '../../shared/types.js';

const TOKEN_HEADER = 'X-Mmd-View-Token';

function readToken(): string {
  const meta = document.querySelector('meta[name="mmd-view-token"]');
  return meta?.getAttribute('content') ?? '';
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.method && init.method !== 'GET' ? { [TOKEN_HEADER]: readToken() } : {}),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    throw new Error(`${init?.method ?? 'GET'} ${path} が失敗しました (HTTP ${response.status})`);
  }
  return (await response.json()) as T;
}

export const api = {
  getState: (): Promise<StatePayload> => request<StatePayload>('/api/state'),
  getSource: (): Promise<SourcePayload> => request<SourcePayload>('/api/source'),
  getPins: (): Promise<PinFile> => request<PinFile>('/api/pins'),
  savePins: (pins: readonly Pin[]): Promise<PinFile> =>
    request<PinFile>('/api/pins', {
      method: 'PUT',
      body: JSON.stringify({ pins }),
    }),
};

export interface EventStreamHandle {
  close(): void;
}

/**
 * SSE でサーバーからの通知を購読する。
 * EventSource は切断時に自動再接続するため、再接続処理は不要。
 */
export function subscribeEvents(
  onEvent: (event: ServerEvent) => void,
  onStatusChange?: (connected: boolean) => void,
): EventStreamHandle {
  const source = new EventSource('/api/events');

  source.addEventListener('open', () => onStatusChange?.(true));
  source.addEventListener('error', () => onStatusChange?.(false));
  source.addEventListener('message', (event) => {
    try {
      onEvent(JSON.parse((event as MessageEvent<string>).data) as ServerEvent);
    } catch {
      // 壊れたイベントは無視する
    }
  });

  return {
    close: () => source.close(),
  };
}
