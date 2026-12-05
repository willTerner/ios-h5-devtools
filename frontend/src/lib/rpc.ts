import i18n from '../i18n';
import { SessionState } from './types';

type EventHandler = (params: Record<string, unknown>) => void;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: number;
}

/**
 * Native WebKit Inspector Protocol (WIP) WebSocket client.
 * Speaks directly to `/ws/inspect/{udid}/{appId}/{pageId}` without CDP translation.
 */
export class WIPClient {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private listeners = new Map<string, Set<EventHandler>>();
  private statusListeners = new Set<(connected: boolean) => void>();
  private domainLocks = new Map<string, Promise<void>>();
  public enabledDomains = new Set<string>();
  public connected = false;

  constructor(
    public readonly udid: string,
    public readonly appId: string,
    public readonly pageId: number,
  ) {}

  connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const lang = encodeURIComponent(i18n.language || 'en');
      const url = `${proto}//${location.host}/ws/inspect/${encodeURIComponent(this.udid)}/${encodeURIComponent(this.appId)}/${this.pageId}?lang=${lang}`;
      const ws = new WebSocket(url);
      this.ws = ws;
      let settled = false;

      ws.onopen = () => {
        this.connected = true;
        this.emitStatus(true);
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          return;
        }
        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id);
          if (entry) {
            window.clearTimeout(entry.timer);
            this.pending.delete(msg.id);
            if (msg.error) {
              const errObj = msg.error as { message?: string };
              entry.reject(new Error(errObj.message || JSON.stringify(msg.error)));
            } else {
              entry.resolve(msg.result ?? {});
            }
          }
          return;
        }
        if (typeof msg.method === 'string') {
          const params = (msg.params as Record<string, unknown>) || {};
          if (msg.method === 'H5DT.sessionState' && Array.isArray(params.enabled_domains)) {
            this.enabledDomains = new Set(params.enabled_domains as string[]);
          }
          this.dispatchEvent(msg.method, params);
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error(i18n.t('rpc.wsFailed')));
        }
      };

      ws.onclose = () => {
        this.connected = false;
        this.emitStatus(false);
        this.domainLocks.clear();
        for (const [id, req] of this.pending.entries()) {
          window.clearTimeout(req.timer);
          req.reject(new Error(i18n.t('rpc.wsClosed')));
          this.pending.delete(id);
        }
      };
    });
  }

  disconnect(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.connected = false;
    this.domainLocks.clear();
  }

  call<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 12000,
  ): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(i18n.t('rpc.notConnected')));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(i18n.t('rpc.timeout', { method })));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      this.ws!.send(JSON.stringify({ id, method, params }));
    });
  }

  /**
   * Lazily activate a WIP domain once. Avoids re-enabling already active domains
   * and protects iPhone WebContent RAM & JIT until the user actually uses a feature.
   */
  async ensureDomain(domain: string, params: Record<string, unknown> = {}): Promise<void> {
    if (this.enabledDomains.has(domain)) return;
    const existing = this.domainLocks.get(domain);
    if (existing) return existing;

    const promise = this.call(`${domain}.enable`, params)
      .then(() => {
        this.enabledDomains.add(domain);
      })
      .finally(() => {
        this.domainLocks.delete(domain);
      });
    this.domainLocks.set(domain, promise);
    return promise;
  }

  async disableDomain(domain: string): Promise<void> {
    if (!this.enabledDomains.has(domain)) return;
    await this.call(`${domain}.disable`, {});
    this.enabledDomains.delete(domain);
  }

  on(method: string, handler: EventHandler): () => void {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  onStatus(handler: (connected: boolean) => void): () => void {
    this.statusListeners.add(handler);
    return () => {
      this.statusListeners.delete(handler);
    };
  }

  private emitStatus(connected: boolean): void {
    for (const h of this.statusListeners) {
      h(connected);
    }
  }

  private dispatchEvent(method: string, params: Record<string, unknown>): void {
    const exact = this.listeners.get(method);
    if (exact) {
      for (const h of exact) h(params);
    }
    const wildcard = this.listeners.get('*');
    if (wildcard) {
      for (const h of wildcard) h({ method, params });
    }
  }
}

export async function postFreezeControl(
  udid: string,
  appId: string,
  pageId: number,
  body: { animations?: boolean; js?: boolean; both?: boolean; inspect?: boolean; force?: boolean },
): Promise<SessionState & { detail?: Record<string, unknown> }> {
  const res = await fetch(
    `/api/sessions/${encodeURIComponent(udid)}/${encodeURIComponent(appId)}/${pageId}/freeze`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Language': i18n.language || 'en',
      },
      body: JSON.stringify(body),
    },
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || data.error || `HTTP ${res.status}`);
  }
  return data;
}
