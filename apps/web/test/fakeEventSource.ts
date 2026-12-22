/** Stand-in for EventSource, which jsdom lacks. */
export class FakeEventSource extends EventTarget {
  static instances: FakeEventSource[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  closed = false;
  readyState = 0;

  constructor(readonly url: string) {
    super();
    FakeEventSource.instances.push(this);
  }

  close() {
    this.closed = true;
    this.readyState = 2;
  }

  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }

  /** The browser gives up for good, e.g. after a 502. */
  failFatally() {
    this.readyState = 2;
    this.dispatchEvent(new Event('error'));
  }

  fail() {
    this.readyState = 0;
    this.dispatchEvent(new Event('error'));
  }

  update(data: unknown) {
    this.dispatchEvent(new MessageEvent('update', { data: JSON.stringify(data) }));
  }

  /** The open stream for a URL. */
  static for(url: string): FakeEventSource {
    const found = FakeEventSource.instances.find((s) => s.url === url && !s.closed);
    if (!found) throw new Error(`no EventSource for ${url}`);
    return found;
  }
}
