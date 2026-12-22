/** Reconnect delays after the browser gave up on a stream (HTTP error, redeploy). */
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000];

export interface SseHandlers {
  onEvent?: (event: MessageEvent<string>) => void;
  /** Every successful connect, so the owner can catch up on missed events. */
  onOpen?: () => void;
  onStatusChange?: (connected: boolean) => void;
}

/**
 * Subscribes to the `update` events of a stream. Closed while the tab is hidden (HTTP/1.1 allows
 * only six connections per origin) and reopened when it shows again. Returns the unsubscribe.
 */
export function subscribeSse(url: string, { onEvent, onOpen, onStatusChange }: SseHandlers): () => void {
  if (typeof EventSource === 'undefined') return () => {};
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let connected = false;

  const setConnected = (value: boolean) => {
    if (value === connected) return;
    connected = value;
    onStatusChange?.(value);
  };

  const close = () => {
    clearTimeout(timer);
    source?.close();
    source = null;
    setConnected(false);
  };

  const connect = () => {
    if (source || document.hidden === true) return;
    const next = new EventSource(url);
    source = next;
    next.addEventListener('open', () => {
      attempt = 0;
      setConnected(true);
      onOpen?.();
    });
    next.addEventListener('error', () => {
      setConnected(false);
      // While CONNECTING the browser retries on its own; CLOSED is final.
      if (next.readyState !== EventSource.CLOSED) return;
      close();
      timer = setTimeout(connect, BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
      attempt += 1;
    });
    next.addEventListener('update', (event) => onEvent?.(event as MessageEvent<string>));
  };

  const onVisibility = () => {
    if (document.hidden === true) {
      close();
    } else if (!source) {
      clearTimeout(timer);
      attempt = 0;
      connect();
    }
  };

  document.addEventListener('visibilitychange', onVisibility);
  connect();
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    close();
  };
}
