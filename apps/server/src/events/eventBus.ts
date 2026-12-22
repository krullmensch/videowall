import type { FastifyReply, FastifyRequest } from 'fastify';

export type AdminEventScope = 'dashboard' | 'instagram' | 'all';

interface AdminSubscriber {
  send: (scope: AdminEventScope) => void;
  onClose: () => void;
  sessionKey?: string;
}

interface BeitragSubscriber {
  send: () => void;
  onClose: () => void;
}

const PING_INTERVAL_MS = 25_000;

const quietly = (action: () => void): void => {
  try { action(); } catch { /* a broken subscriber must never fail the mutating request */ }
};

/** In-process fan-out of change notifications to open SSE streams. */
export class EventBus {
  private readonly admins = new Set<AdminSubscriber>();
  private readonly beitraege = new Map<string, Set<BeitragSubscriber>>();

  subscribeAdmin(send: (scope: AdminEventScope) => void, onClose: () => void, sessionKey?: string): () => void {
    const subscriber = { send, onClose, sessionKey };
    this.admins.add(subscriber);
    return () => { this.admins.delete(subscriber); };
  }

  subscribeBeitrag(id: string, send: () => void, onClose: () => void): () => void {
    const subscriber = { send, onClose };
    const set = this.beitraege.get(id) ?? new Set<BeitragSubscriber>();
    set.add(subscriber);
    this.beitraege.set(id, set);
    return () => {
      set.delete(subscriber);
      if (set.size === 0 && this.beitraege.get(id) === set) this.beitraege.delete(id);
    };
  }

  emitAdmin(scope: AdminEventScope): void {
    for (const subscriber of [...this.admins]) quietly(() => subscriber.send(scope));
  }

  emitBeitrag(id: string): void {
    for (const subscriber of [...(this.beitraege.get(id) ?? [])]) quietly(() => subscriber.send());
  }

  /** Notifies every public subscriber, for bulk changes that may touch any contribution. */
  emitAllBeitraege(): void {
    for (const id of [...this.beitraege.keys()]) this.emitBeitrag(id);
  }

  /** Ends the admin streams opened with this session (logout). */
  closeAdminSession(sessionKey: string): void {
    for (const subscriber of [...this.admins]) {
      if (subscriber.sessionKey !== sessionKey) continue;
      this.admins.delete(subscriber);
      quietly(subscriber.onClose);
    }
  }

  /** Terminates every open stream; required for a clean server shutdown. */
  closeAll(): void {
    const all: Array<{ onClose: () => void }> = [...this.admins];
    for (const set of this.beitraege.values()) all.push(...set);
    this.admins.clear();
    this.beitraege.clear();
    for (const subscriber of all) quietly(subscriber.onClose);
  }
}

export interface SseStream {
  sendEvent(event: string, data: unknown): void;
  close(): void;
}

/**
 * Takes over the reply as a `text/event-stream`; `onCleanup` runs once when either side closes.
 * `isAllowed` is re-checked on every keep-alive ping; the stream ends once it returns false or throws.
 */
export function openSseStream(
  request: FastifyRequest,
  reply: FastifyReply,
  onCleanup: () => void,
  isAllowed?: () => boolean,
): SseStream {
  reply.hijack();
  const { raw } = reply;
  const socket = request.raw.socket;
  let closed = false;
  const writable = (): boolean => !closed && !raw.destroyed && !raw.writableEnded;

  raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  raw.write(': connected\n\n');
  const allowed = (): boolean => {
    try { return isAllowed?.() ?? true; } catch { return false; }
  };
  const ping = setInterval(() => {
    if (!allowed()) close();
    else if (writable()) raw.write(': ping\n\n');
  }, PING_INTERVAL_MS);
  ping.unref();

  const close = (): void => {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    onCleanup();
    // Drop the connection too: a lingering keep-alive socket would delay `server.close()`.
    if (!raw.destroyed && !raw.writableEnded) raw.end(() => socket?.destroy?.());
  };
  // The response's `close` fires on client disconnect; the request's may fire as soon as the request is read.
  raw.on('close', close);

  return {
    sendEvent(event, data) {
      if (writable()) raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    close,
  };
}
