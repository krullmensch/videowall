import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { localIsoDate, type Asset } from '@videowand/shared';
import { MobileBottomSheet } from '../src/components/mobile/MobileBottomSheet';
import { MobileMediaSheet } from '../src/components/mobile/MobileMediaSheet';
import { MobileSubmitSheet } from '../src/components/mobile/MobileSubmitSheet';
import { Toaster, clearToasts, showToast } from '../src/components/ui/Toaster';
import { HEIC_ERROR_MESSAGE, type UploadQueue, type UploadQueueItem } from '../src/hooks/useUploadQueue';

/** React synthesises pointerenter/leave from pointerover/pointerout; jsdom lacks PointerEvent. */
function firePointer(el: Element, type: 'pointerover' | 'pointerout', pointerType: string) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'pointerType', { value: pointerType });
  act(() => {
    el.dispatchEvent(ev);
  });
}

describe('Toaster (mobile top anchor, countdown, pause/resume)', () => {
  beforeEach(() => {
    clearToasts();
  });

  afterEach(() => {
    act(() => {
      clearToasts();
    });
    vi.useRealTimers();
  });

  it('renders a countdown bar for the toast duration and dismisses after it', async () => {
    vi.useFakeTimers();
    render(<Toaster />);

    act(() => {
      showToast({ title: 'Gespeichert', durationMs: 4000 });
    });

    expect(screen.getByRole('status')).toHaveTextContent('Gespeichert');
    const bar = screen.getByTestId('toast-progress-bar');
    expect(bar.style.animationDuration).toBe('4000ms');
    expect(bar.style.animationPlayState).toBe('running');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3999);
    });
    expect(screen.getByRole('status')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('renders action buttons that run their handler and dismiss the toast', () => {
    render(<Toaster />);
    const onSync = vi.fn();
    act(() => {
      showToast({ title: 'Hinweis', actions: [{ label: 'Synchron auf 1·2·3', onClick: onSync }] });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Synchron auf 1·2·3' }));
    expect(onSync).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('replaces a toast with the same id, resetting timer and progress bar', async () => {
    vi.useFakeTimers();
    render(<Toaster />);

    act(() => {
      showToast({ id: 'upload-1', title: 'Upload läuft', durationMs: 4000 });
    });
    const firstBar = screen.getByTestId('toast-progress-bar');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    act(() => {
      showToast({ id: 'upload-1', title: 'Upload fertig', durationMs: 4000 });
    });

    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Upload fertig');
    expect(screen.getByTestId('toast-progress-bar')).not.toBe(firstBar);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3999);
    });
    expect(screen.getByRole('status')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('pauses on mouse hover and resumes with the remaining duration', async () => {
    vi.useFakeTimers();
    render(<Toaster />);

    act(() => {
      showToast({ title: 'Hinweis', durationMs: 4000 });
    });
    const card = screen.getByRole('status');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    firePointer(card, 'pointerover', 'mouse');
    expect(screen.getByTestId('toast-progress-bar').style.animationPlayState).toBe('paused');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(screen.getByRole('status')).toBeInTheDocument();

    firePointer(card, 'pointerout', 'mouse');
    expect(screen.getByTestId('toast-progress-bar').style.animationPlayState).toBe('running');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2999);
    });
    expect(screen.getByRole('status')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does not pause on touch pointer events', async () => {
    vi.useFakeTimers();
    render(<Toaster />);

    act(() => {
      showToast({ title: 'Hinweis', durationMs: 4000 });
    });

    firePointer(screen.getByRole('status'), 'pointerover', 'touch');
    expect(screen.getByTestId('toast-progress-bar').style.animationPlayState).toBe('running');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does not stay paused when a hovered toast is replaced by the same id', async () => {
    vi.useFakeTimers();
    render(<Toaster />);

    act(() => {
      showToast({ id: 'same', title: 'Alt', durationMs: 4000 });
    });
    firePointer(screen.getByRole('status'), 'pointerover', 'mouse');
    expect(screen.getByTestId('toast-progress-bar').style.animationPlayState).toBe('paused');

    act(() => {
      showToast({ id: 'same', title: 'Neu', durationMs: 4000 });
    });

    expect(screen.getByRole('status')).toHaveTextContent('Neu');
    expect(screen.getByTestId('toast-progress-bar').style.animationPlayState).toBe('running');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('anchors top on mobile and bottom-right on desktop', () => {
    render(<Toaster />);
    act(() => {
      showToast({ title: 'Hinweis', durationMs: 4000 });
    });

    const container = screen.getByRole('status').parentElement!;
    expect(container).toHaveAttribute('aria-live', 'polite');
    expect(container.className).toContain('top-[var(--toaster-top,calc(env(safe-area-inset-top,0px)+0.5rem))]');
    expect(container.className).toContain('bottom-auto');
    expect(container.className).toContain('sm:top-auto');
    expect(container.className).toContain('sm:bottom-4');
    expect(container.className).toContain('sm:right-4');
    expect(container.className).toContain('z-[100]');
    expect(container.className).not.toContain('--toaster-bottom');
    expect(screen.getByTestId('toast-progress-bar').className).toContain('motion-reduce:animate-none');
  });
});

const SAMPLE_ASSET: Asset = {
  id: 'a1',
  beitragId: 'b1',
  originalName: 'plakat.png',
  typ: 'bild',
  mimeType: 'image/png',
  breite: 1200,
  hoehe: 800,
  groesseBytes: 123_456,
  pfad: '/data/a1',
  erstelltAm: '2026-01-01T00:00:00Z',
};

function makeQueue(items: UploadQueueItem[]): UploadQueue {
  const activeCount = items.filter((i) => i.status === 'queued' || i.status === 'uploading').length;
  return {
    items,
    hasActiveUploads: activeCount > 0,
    activeCount,
    enqueueFiles: vi.fn(async () => undefined),
    cancelUpload: vi.fn(),
    dismissUpload: vi.fn(),
    retryUpload: vi.fn(),
    clearAll: vi.fn(),
  };
}

function renderMediaSheet(assets: Asset[], queue: UploadQueue) {
  return render(
    <MobileMediaSheet
      open
      onOpenChange={vi.fn()}
      targetLabel="Monitor 1"
      assets={assets}
      uploadQueue={queue}
      onUploadFiles={vi.fn()}
      onSelectAsset={vi.fn()}
      onDeleteAsset={vi.fn(async () => true)}
    />,
  );
}

describe('MobileMediaSheet upload queue', () => {
  it('bietet „Erneut versuchen“ für fehlgeschlagene und abgebrochene Uploads, nicht für HEIC', async () => {
    const user = userEvent.setup();
    const item = (id: string, status: UploadQueueItem['status'], error?: string): UploadQueueItem => ({
      id,
      name: `${id}.jpg`,
      sizeBytes: 1,
      progress: 0,
      status,
      error,
    });
    const queue = makeQueue([
      item('fehler', 'error', 'Netz weg'),
      item('abbruch', 'aborted'),
      { ...item('heic', 'error', HEIC_ERROR_MESSAGE), retryable: false },
    ]);
    renderMediaSheet([], queue);

    const retry = screen.getAllByRole('button', { name: 'Erneut versuchen' });
    expect(retry).toHaveLength(2);
    expect(retry[0]).toHaveClass('min-h-[44px]');
    await user.click(retry[0]!);
    expect(queue.retryUpload).toHaveBeenCalledWith('fehler');
  });

  it('hides completed uploads while keeping active and failed rows plus asset thumbnails', () => {
    renderMediaSheet(
      [SAMPLE_ASSET],
      makeQueue([
        { id: 'u-done', name: 'fertig.jpg', sizeBytes: 2048, progress: 100, status: 'done' },
        { id: 'u-up', name: 'laeuft.jpg', sizeBytes: 4096, progress: 42, status: 'uploading' },
        {
          id: 'u-err',
          name: 'kaputt.heic',
          sizeBytes: 1024,
          progress: 0,
          status: 'error',
          error: 'HEIC wird nicht unterstützt.',
        },
      ]),
    );

    expect(screen.queryByText('Fertig hochgeladen')).toBeNull();
    expect(screen.queryByText('fertig.jpg')).toBeNull();

    const uploads = screen.getByRole('region', { name: 'Uploads' });
    expect(within(uploads).getByText('laeuft.jpg')).toBeInTheDocument();
    expect(within(uploads).getByText('42 %')).toBeInTheDocument();
    expect(within(uploads).getByText('kaputt.heic')).toBeInTheDocument();
    expect(within(uploads).getByText('HEIC wird nicht unterstützt.')).toBeInTheDocument();
    expect(within(uploads).queryByText('fertig.jpg')).toBeNull();

    expect(screen.getByText('Deine Medien')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Foto „plakat.png“ platzieren' }),
    ).toBeInTheDocument();
  });

  it('shows the empty state when only completed uploads exist and no assets are loaded', () => {
    renderMediaSheet(
      [],
      makeQueue([{ id: 'u-done', name: 'fertig.jpg', sizeBytes: 2048, progress: 100, status: 'done' }]),
    );

    expect(screen.queryByText('Fertig hochgeladen')).toBeNull();
    expect(screen.queryByText('fertig.jpg')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Uploads' })).toBeNull();
    expect(screen.getByText(/Noch keine Medien hochgeladen/)).toBeInTheDocument();
  });
});

function submitProps(overrides: Partial<ComponentProps<typeof MobileSubmitSheet>> = {}) {
  return {
    open: true,
    onOpenChange: vi.fn(),
    clipCount: 2,
    totalDuration: 24.5,
    hasFullWallClips: false,
    titel: 'Aktion Sommer',
    einrichterName: 'Max Mustermann',
    kontakt: '',
    abspielVon: '',
    abspielBis: '',
    onChangeTitel: vi.fn(),
    onChangeName: vi.fn(),
    onChangeKontakt: vi.fn(),
    onChangeAbspielVon: vi.fn(),
    onChangeAbspielBis: vi.fn(),
    busy: false,
    hasActiveUploads: false,
    saveStatus: 'idle' as const,
    submitError: null,
    fieldErrors: {},
    onSubmit: vi.fn(),
    ...overrides,
  };
}

function renderSubmitSheet(overrides: Partial<ComponentProps<typeof MobileSubmitSheet>> = {}) {
  const props = submitProps(overrides);
  render(
    <MemoryRouter>
      <MobileSubmitSheet {...props} />
    </MemoryRouter>,
  );
  return props;
}

describe('MobileMediaSheet Hinweise', () => {
  it('nennt Formate, fehlenden Ton und den Canva-Export und lässt GIFs zu', () => {
    renderMediaSheet([], makeQueue([]));
    expect(
      screen.getByText(
        'JPG, PNG, GIF oder MP4, MOV · max. 4 GB · Kein Ton auf der Wand · Canva: als PNG/MP4 exportieren',
      ),
    ).toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).toHaveAttribute(
      'accept',
      'image/jpeg,image/png,image/webp,image/gif,video/*',
    );
  });
});

describe('MobileSubmitSheet Zusammenfassung', () => {
  it('nennt fehlenden Ton und die empfohlene Länge, ab 60 s hervorgehoben', () => {
    renderSubmitSheet({ totalDuration: 61 });
    expect(screen.getByText('Hinweis: Die Videowand spielt keinen Ton ab.')).toBeInTheDocument();
    expect(screen.getByText('Empfohlen sind 30–45 Sekunden (max. 60 Sekunden).')).toHaveClass('text-amber-300');
  });
});

describe('MobileSubmitSheet Enddatum in der Vergangenheit', () => {
  const PAST_END = 'Das Enddatum liegt in der Vergangenheit – der Beitrag würde nie abgespielt.';

  it('weist auf ein vergangenes Enddatum hin, ohne das Einreichen zu blockieren', () => {
    const { onSubmit } = renderSubmitSheet({ abspielVon: '2020-01-01', abspielBis: '2020-01-02' });
    expect(screen.getByText(PAST_END)).toHaveClass('text-amber-300');
    const submit = screen.getByRole('button', { name: 'Beitrag einreichen' });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['heutigem', localIsoDate()],
    ['zukünftigem', '2999-12-31'],
  ])('zeigt bei %s Enddatum keinen Hinweis', (_label, abspielBis) => {
    renderSubmitSheet({ abspielBis });
    expect(screen.queryByText(PAST_END)).toBeNull();
  });

  it('zeigt bei umgekehrtem Zeitraum nur den Bereichsfehler', () => {
    renderSubmitSheet({ abspielVon: '2020-01-05', abspielBis: '2020-01-02' });
    expect(document.getElementById('mobile-range-error')).not.toBeNull();
    expect(screen.queryByText(PAST_END)).toBeNull();
  });
});

describe('MobileSubmitSheet optional fields', () => {
  it('always shows Kontakt and Abspielzeitraum without an accordion toggle', () => {
    renderSubmitSheet();

    expect(screen.queryByRole('button', { name: /Optional: Kontakt/ })).toBeNull();
    expect(screen.queryByText(/Optional: Kontakt/)).toBeNull();

    expect(screen.getByLabelText('Kontakt (optional)')).toBeInTheDocument();
    expect(screen.getByText('Abspielzeitraum (optional)')).toBeInTheDocument();
    expect(screen.getByLabelText('von')).toBeInTheDocument();
    expect(screen.getByLabelText('bis')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Zeitraum löschen' })).toBeNull();

    // iOS-Safari overflow guard for `<input type="date">` inside the 2-column grid.
    for (const id of ['mobile-von', 'mobile-bis']) {
      const input = document.getElementById(id)!;
      expect(input.className).toContain('appearance-none');
      expect(input.className).toContain('h-11');
      expect(input.className).toContain('min-h-[44px]');
      expect(input.className).toContain('w-full');
      expect(input.className).toContain('min-w-0');
      expect(input.className).toContain('max-w-full');
      expect(input.parentElement!.className).toContain('min-w-0');
    }
  });

  it('submits cleanly when the optional fields stay blank', () => {
    const { onSubmit } = renderSubmitSheet();

    const submit = screen.getByRole('button', { name: 'Beitrag einreichen' });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Enddatum muss/)).toBeNull();
    expect(screen.queryByText(/Ungültiges Datum/)).toBeNull();
  });
});

describe('MobileBottomSheet mit Bildschirmtastatur', () => {
  /** jsdom has neither a visual viewport nor a layout: both are simulated here. */
  class FakeViewport extends EventTarget {
    height = 812;
    offsetTop = 0;
    scale = 1;
  }
  let vv: FakeViewport;
  let scrollTo: ReturnType<typeof vi.fn>;

  function setWindow(props: Record<string, unknown>) {
    for (const [key, value] of Object.entries(props)) {
      Object.defineProperty(window, key, { value, configurable: true, writable: true });
    }
  }

  function rect(top: number, bottom: number): DOMRect {
    return { top, bottom, left: 0, right: 402, x: 0, y: top, width: 402, height: bottom - top, toJSON: () => ({}) };
  }

  /** Places an element at a fixed position inside the scrolling sheet body. */
  function place(el: Element, scroller: Element, top: number, height: number) {
    el.getBoundingClientRect = () => rect(top - scroller.scrollTop, top - scroller.scrollTop + height);
  }

  const original = { innerWidth: window.innerWidth, innerHeight: window.innerHeight, scrollTo: window.scrollTo };

  beforeEach(() => {
    vi.useFakeTimers();
    vv = new FakeViewport();
    scrollTo = vi.fn(() => setWindow({ scrollY: 0 }));
    setWindow({ visualViewport: vv, innerWidth: 402, innerHeight: 812, scrollY: 0, scrollTo });
  });

  afterEach(() => {
    vi.useRealTimers();
    setWindow({ visualViewport: undefined, scrollY: 0, ...original });
  });

  function setup() {
    render(
      <MobileBottomSheet open onOpenChange={vi.fn()} title="Test" footer={<button type="button">Senden</button>}>
        <label htmlFor="a">A</label>
        <input id="a" />
        <label htmlFor="b">B</label>
        <textarea id="b" />
        <input type="checkbox" aria-label="C" />
      </MobileBottomSheet>,
    );
    act(() => {
      vi.advanceTimersByTime(700);
    });
    const popup = screen.getByRole('dialog');
    const footer = screen.getByRole('button', { name: 'Senden' }).parentElement!;
    const scroller = footer.parentElement!;
    // Body from 80 px down to the lower edge of the visible area.
    scroller.getBoundingClientRect = () => rect(80, vv.height + vv.offsetTop);
    footer.getBoundingClientRect = () => rect(vv.height - 95, vv.height);
    place(screen.getByText('A'), scroller, 340, 20);
    place(screen.getByLabelText('A'), scroller, 366, 44);
    place(screen.getByText('B'), scroller, 600, 20);
    place(screen.getByLabelText('B'), scroller, 626, 60);
    return { popup, footer, scroller };
  }

  function viewport(props: Partial<Pick<FakeViewport, 'height' | 'offsetTop' | 'scale'>>, type = 'resize') {
    act(() => {
      Object.assign(vv, props);
      vv.dispatchEvent(new Event(type));
    });
  }

  function focus(label: string) {
    act(() => screen.getByLabelText(label).focus());
  }

  function settle() {
    act(() => {
      vi.advanceTimersByTime(700);
    });
  }

  /** Field and label lie inside the visible band, clear of the accessory bar. */
  function expectVisible(label: string, reserve = 60) {
    expect(screen.getByText(label).getBoundingClientRect().top).toBeGreaterThanOrEqual(80);
    expect(screen.getByLabelText(label).getBoundingClientRect().bottom).toBeLessThanOrEqual(
      vv.offsetTop + vv.height - reserve,
    );
  }

  it('iOS: hebt das Sheet über die Tastatur, zeigt Feld samt Label und löst den Footer', () => {
    const { popup, footer, scroller } = setup();
    expect(popup.style.maxHeight).toBe(`${812 * 0.85}px`);
    expect(footer).toHaveClass('sticky');

    focus('A');
    expect(scroller.scrollTop).toBe(0);
    viewport({ height: 416 });

    expect(popup.style.bottom).toBe('396px');
    expect(popup.style.maxHeight).toBe('408px');
    expect(footer).not.toHaveClass('sticky');
    expectVisible('A');

    act(() => (document.activeElement as HTMLElement).blur());
    // The layout must not change under a tap that takes the focus away.
    expect(footer).not.toHaveClass('sticky');
    viewport({ height: 812 });
    expect(popup.style.bottom).toBe('0px');
    expect(popup.style.maxHeight).toBe(`${812 * 0.85}px`);
    expect(footer).toHaveClass('sticky');
  });

  it('iOS: macht das Verschieben der Seite rückgängig', () => {
    const { popup } = setup();
    focus('A');
    setWindow({ scrollY: 161 });
    viewport({ height: 416, offsetTop: 161 });
    expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 0, behavior: 'instant' });

    viewport({ offsetTop: 0 }, 'scroll');
    expect(popup.style.bottom).toBe('396px');
    expectVisible('A');
  });

  it('iOS: liest Werte nach, die sich ohne Ereignis noch ändern', () => {
    const { popup } = setup();
    focus('A');
    viewport({ height: 416, offsetTop: 161 });
    expect(popup.style.bottom).toBe('235px');
    vv.offsetTop = 0;
    settle();
    expect(popup.style.bottom).toBe('396px');
    expectVisible('A');
  });

  it('hält das Feld beim Wechsel über die Pfeiltasten sichtbar', () => {
    const { scroller } = setup();
    focus('A');
    viewport({ height: 416 });
    settle();
    focus('B');
    expectVisible('B');
    focus('A');
    expectVisible('A');
    expect(scroller.scrollTop).toBeGreaterThan(0);
  });

  it('überlässt nach einer Berührung dem Nutzer die Scrollposition', () => {
    const { scroller } = setup();
    focus('B');
    viewport({ height: 416 });
    fireEvent.pointerDown(scroller);
    scroller.scrollTop = 0;
    settle();
    expect(scroller.scrollTop).toBe(0);
  });

  it('Android: gleicht einen verkleinerten Layout-Viewport nicht doppelt aus', () => {
    const { popup, footer } = setup();
    focus('A');
    setWindow({ innerHeight: 450 });
    viewport({ height: 450 });
    expect(popup.style.bottom).toBe('0px');
    expect(popup.style.maxHeight).toBe('442px');
    expect(footer).not.toHaveClass('sticky');
    expectVisible('A');
  });

  it('Querformat: verkleinert den Kopf und hält das Feld sichtbar', () => {
    const { popup } = setup();
    setWindow({ innerWidth: 874, innerHeight: 402 });
    viewport({ height: 402 });
    focus('B');
    viewport({ height: 200 });
    expect(popup.style.bottom).toBe('202px');
    expect(popup.querySelector('[role="presentation"]')).not.toHaveClass('pt-2');
    expectVisible('B', 25);
  });

  it('wechselt ohne Textfeld, durch Browserleisten oder Zoom nicht in den Tastaturmodus', () => {
    const { footer } = setup();
    viewport({ height: 416 });
    expect(footer).toHaveClass('sticky');
    viewport({ height: 812 });
    focus('C');
    viewport({ height: 416 });
    expect(footer).toHaveClass('sticky');
    viewport({ height: 812 });
    focus('A');
    viewport({ height: 740 });
    expect(footer).toHaveClass('sticky');
    viewport({ height: 406, scale: 2 });
    expect(footer).toHaveClass('sticky');
  });
});

describe('MobileSubmitSheet Absenden über die Tastatur', () => {
  it('nimmt den Fokus aus dem Feld, damit Status und Fehler im Footer sichtbar werden', () => {
    const { onSubmit } = renderSubmitSheet();
    const titel = screen.getByLabelText('Titel *');
    act(() => titel.focus());
    fireEvent.submit(document.getElementById('mobile-submit-form')!);
    expect(titel).not.toHaveFocus();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
