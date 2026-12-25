import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { DEFAULT_IMAGE_DURATION_SECONDS, type Asset, type Beitrag, type Clip, type Timeline } from '@videowand/shared';
import { createRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../src/api/client';
import { App } from '../src/App';
import { CONFLICT_MESSAGE, TimelineEditor, type TimelineEditorHandle } from '../src/components/TimelineEditor';
import { useDesktopTimelineActions } from '../src/hooks/useDesktopTimelineActions';
import type { StudioController } from '../src/hooks/useStudioController';
import { Toaster, clearToasts } from '../src/components/ui/Toaster';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    getPublicEinstellungen: vi.fn(),
    createBeitrag: vi.fn(),
    getBeitrag: vi.fn(),
    updateBeitrag: vi.fn(),
    einreichen: vi.fn(),
    zurueckziehen: vi.fn(),
    deleteAsset: vi.fn(),
    uploadAssetWithTus: vi.fn(),
  };
});

const asset = (id: string): Asset => ({
  id,
  beitragId: 'b-1',
  originalName: `${id}.png`,
  typ: 'bild',
  mimeType: 'image/png',
  breite: 1920,
  hoehe: 1080,
  groesseBytes: 1,
  pfad: `/tmp/${id}`,
  erstelltAm: '2026-12-09T10:00:00.000Z',
});

const BEITRAG: Beitrag = {
  id: 'b-1',
  titel: '',
  einreicherName: '',
  status: 'entwurf',
  erstelltAm: '2026-12-09T10:00:00.000Z',
  aktualisiertAm: '2026-12-09T10:00:00.000Z',
  timeline: { version: 1, clips: [] },
  renderStatus: 'ausstehend',
  sofortRendern: false,
  dauer: 0,
};

const clip = (id: string, bereich: Clip['bereich'], start = 0): Clip => ({
  id,
  assetId: 'a1',
  bereich,
  start,
  dauer: 10,
  einpassung: 'füllen',
});

/** Standard-Bilddauer und die daraus folgenden Beschriftungen. */
const D = DEFAULT_IMAGE_DURATION_SECONDS;
const span = (from: number, to: number) => `${from.toFixed(1)}–${to.toFixed(1)} s`;

const clipEls = () => Array.from(document.querySelectorAll<HTMLElement>('[data-clip-id]'));
const areas = () => clipEls().map((el) => el.getAttribute('data-bereich'));
const picker = () => within(screen.getByLabelText('Zeitleiste')).getByRole('group', { name: 'Bereich' });
const area = (name: string) => within(picker()).getByRole('button', { name });
/** Monitorwahl im Inspektor; verschiebt die ausgewählten Clips. */
const mover = () => screen.getByRole('group', { name: /^Monitor de[sr] Clips$/ });
const moveTo = (name: string) => within(mover()).getByRole('button', { name });
const pressed = (group = picker()) =>
  within(group)
    .getAllByRole('button')
    .filter((b) => b.getAttribute('aria-pressed') === 'true')
    .map((b) => b.textContent);
const press = (key: string, init: KeyboardEventInit = {}) => {
  (document.activeElement as HTMLElement | null)?.blur();
  fireEvent.keyDown(window, { key, ...init });
};

function Editor({ clips, onChange }: { clips: Clip[]; onChange?: (t: Timeline) => void }) {
  const [timeline, setTimeline] = useState<Timeline>({ version: 1, clips });
  return (
    <TimelineEditor
      timeline={timeline}
      assets={[asset('a1')]}
      bezelPx={99}
      onInsert={() => undefined}
      onChange={(next) => {
        onChange?.(next);
        setTimeline(next);
      }}
    />
  );
}

describe('Bereichsauswahl in der Abspielleiste', () => {
  it('steht mit „Einfügen“ in der Abspielleiste, auch eingeklappt', async () => {
    const user = userEvent.setup();
    render(<Editor clips={[]} />);
    const dock = screen.getByLabelText('Zeitleiste');
    expect(dock).toContainElement(picker());
    expect(within(picker()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Alle', '1', '2', '3']);
    expect(pressed()).toEqual(['Alle']);
    await user.click(screen.getByRole('button', { name: 'Timeline einklappen' }));
    expect(dock).toContainElement(picker());
    expect(screen.getByRole('button', { name: 'Einfügen' })).toBeInTheDocument();
  });

  it('fehlt im Nur-Lesen-Modus', () => {
    render(<TimelineEditor timeline={{ version: 1, clips: [] }} assets={[]} bezelPx={99} readOnly onInsert={vi.fn()} />);
    expect(screen.queryByRole('group', { name: 'Bereich' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Einfügen' })).toBeNull();
    expect(screen.queryByRole('button', { name: /hinzufügen/ })).toBeNull();
  });

  it('übergibt das gewählte Ziel an „Einfügen“ und die Spur an „+“', async () => {
    const user = userEvent.setup();
    const onInsert = vi.fn();
    render(<TimelineEditor timeline={{ version: 1, clips: [] }} assets={[]} bezelPx={99} onInsert={onInsert} />);
    await user.click(screen.getByRole('button', { name: 'Einfügen' }));
    await user.click(area('2'));
    expect(pressed()).toEqual(['2']);
    await user.click(screen.getByRole('button', { name: 'Einfügen' }));
    await user.click(screen.getByRole('button', { name: 'Clip zu „Monitor 3“ hinzufügen' }));
    await user.click(screen.getByRole('button', { name: 'Clip über alle drei Monitore hinzufügen' }));
    press('3');
    await user.click(screen.getByRole('button', { name: 'Einfügen' }));
    expect(onInsert.mock.calls.map((c) => c[0])).toEqual(['alle', 2, 3, 'alle', 3]);
  });

  it('verschiebt den ausgewählten Clip im Inspektor, das Ziel der Leiste bleibt', async () => {
    const user = userEvent.setup();
    render(<Editor clips={[clip('c1', 2)]} />);
    await user.click(screen.getByText('a1.png'));
    expect(pressed(mover())).toEqual(['2']);
    await user.click(moveTo('3'));
    expect(areas()).toEqual(['3']);
    expect(pressed(mover())).toEqual(['3']);
    expect(pressed()).toEqual(['Alle']);
    await user.click(area('1'));
    expect(areas()).toEqual(['3']);
    expect(pressed()).toEqual(['1']);
  });

  it('fügt auch mit Auswahl beim Ziel der Leiste ein', async () => {
    const user = userEvent.setup();
    const onInsert = vi.fn();
    render(
      <TimelineEditor timeline={{ version: 1, clips: [clip('c1', 2)] }} assets={[asset('a1')]} bezelPx={99} onInsert={onInsert} />,
    );
    await user.click(screen.getByText('a1.png'));
    await user.click(screen.getByRole('button', { name: 'Einfügen' }));
    expect(onInsert).toHaveBeenCalledWith('alle');
  });

  it('verschiebt mehrere Clips im Inspektor gemeinsam', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Editor clips={[clip('c1', 1), clip('c2', 2, 10)]} onChange={onChange} />);
    press('a', { metaKey: true });
    await user.click(moveTo('3'));
    expect(areas()).toEqual(['3', '3']);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('drückt bei gemischter Gruppe nichts und lässt bei Kollision alles stehen', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Editor clips={[clip('c1', 1), clip('c2', 2)]} onChange={onChange} />);
    press('a', { metaKey: true });
    expect(pressed(mover())).toEqual([]);
    await user.click(moveTo('3'));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(CONFLICT_MESSAGE);
    expect(areas()).toEqual(['1', '2']);
  });

  it('wendet die Tasten A, 1, 2, 3 auf die ganze Gruppe an', () => {
    render(<Editor clips={[clip('c1', 1), clip('c2', 1, 10)]} />);
    press('a', { metaKey: true });
    for (const [key, expected] of [['2', '2'], ['3', '3'], ['a', 'alle'], ['1', '1']] as const) {
      press(key);
      expect(areas()).toEqual([expected, expected]);
    }
  });

  it('springt mit revealTime auch hinter die bisherige Länge und scrollt dorthin', () => {
    const ref = createRef<TimelineEditorHandle>();
    const short: Timeline = { version: 1, clips: [clip('c1', 1)] };
    const long: Timeline = { version: 1, clips: [clip('c1', 1), clip('c2', 1, 90)] };
    const { rerender } = render(<TimelineEditor ref={ref} timeline={short} assets={[]} bezelPx={99} />);
    const scroller = screen.getByTestId('timeline-grid').parentElement!;
    Object.defineProperty(scroller, 'clientWidth', { value: 736, configurable: true });
    const lane = scroller.querySelector<HTMLElement>('[data-testid="timeline-grid"] > .pointer-events-none.relative')!;
    lane.getBoundingClientRect = () => ({ width: 1050 }) as DOMRect;

    act(() => {
      rerender(<TimelineEditor ref={ref} timeline={long} assets={[]} bezelPx={99} />);
      ref.current!.revealTime(90);
    });

    expect(ref.current!.getTime()).toBe(90);
    // Ansicht 105 s, Spur 1050 px: 90 s liegt bei 900 px, sichtbar sind 644 px.
    expect(scroller.scrollLeft).toBeCloseTo(835.6);
  });
});

/** Vorlagen ohne Oberfläche: prüft die erzeugten Clips Feld für Feld. */
function templates(assets: Asset[], checked: string[], clips: Clip[] = [], selected: string[] = []) {
  const controller = {
    assets,
    selectedAssetIds: checked,
    timeline: { version: 1, clips } as Timeline,
    selectedClipIds: selected,
    setTimeline: vi.fn(),
    setSelectedClipIds: vi.fn(),
    setInspectorConflict: vi.fn(),
  };
  const editor = { current: { getTime: () => 0, revealTime: vi.fn() } };
  const { result } = renderHook(() =>
    useDesktopTimelineActions(controller as unknown as StudioController, editor),
  );
  return { controller, editor: editor.current, result };
}

describe('Vorlagen', () => {
  it('„Querformat“ legt einen Wand-Clip mit Standard-Bilddauer an', () => {
    const { controller, result } = templates([asset('a1')], ['a1']);
    act(() => result.current.applyFullWall());

    expect(controller.setTimeline).toHaveBeenCalledTimes(1);
    const next: Timeline = controller.setTimeline.mock.calls[0]![0];
    expect(next.clips).toHaveLength(1);
    expect(next.clips[0]).toMatchObject({ bereich: 'alle', einpassung: 'füllen', dauer: D, assetId: 'a1', start: 0 });
  });

  it('„Drei Hochformate“ nimmt die ersten drei angehakten mit gleicher Mindestdauer und projektion=monitor', () => {
    const video = (id: string, dauer: number): Asset => ({ ...asset(id), typ: 'video', mimeType: 'video/mp4', dauer });
    const { controller, result } = templates(
      [asset('a0'), video('a1', 12), asset('a2'), video('a3', 20), asset('a4')],
      ['a1', 'a2', 'a3', 'a4'],
    );
    act(() => result.current.applyThreeMonitors());

    const next: Timeline = controller.setTimeline.mock.calls[0]![0];
    expect(next.clips.map((c) => c.assetId)).toEqual(['a1', 'a2', 'a3']);
    expect(next.clips.map((c) => c.bereich)).toEqual([1, 2, 3]);
    expect(next.clips.every((c) => c.projektion === 'monitor' && c.start === 0 && c.dauer === 12)).toBe(true);
  });

  it('tut ohne Haken und Auswahl nichts, wenn die Wahl uneindeutig ist', () => {
    const two = [asset('a1'), asset('a2')];
    const { controller, editor, result } = templates(two, []);
    act(() => result.current.applyFullWall());
    expect(result.current.mediaPrompt?.message).toBe('Hake zuerst ein Medium an.');
    act(() => result.current.applyThreeMonitors());
    expect(result.current.mediaPrompt?.message).toBe('Hake drei Medien an.');
    expect(controller.setTimeline).not.toHaveBeenCalled();
    expect(editor.revealTime).not.toHaveBeenCalled();
  });

  it('nimmt ohne Haken das einzige Medium', () => {
    const { controller, result } = templates([asset('a1')], []);
    act(() => result.current.applyFullWall());
    const next: Timeline = controller.setTimeline.mock.calls[0]![0];
    expect(next.clips.map((c) => c.assetId)).toEqual(['a1']);
    expect(result.current.mediaPrompt).toBeNull();
  });

  it('nimmt ohne Haken alle drei Medien, wenn es genau drei sind', () => {
    const { controller, result } = templates([asset('a1'), asset('a2'), asset('a3')], []);
    act(() => result.current.applyThreeMonitors());
    const next: Timeline = controller.setTimeline.mock.calls[0]![0];
    expect(next.clips.map((c) => c.assetId)).toEqual(['a1', 'a2', 'a3']);
    expect(result.current.mediaPrompt).toBeNull();
  });

  it.each([
    ['Querformat', { breite: 1920, hoehe: 1080 }, 'füllen'],
    ['Quadrat', { breite: 1080, hoehe: 1080 }, 'einpassen'],
  ])('„quickInsert“ legt ein %s auf die ganze Wand', (_name, size, einpassung) => {
    const medium = { ...asset('a1'), ...size };
    const { controller, editor, result } = templates([medium, asset('a2')], []);
    act(() => result.current.quickInsert(medium));
    const next: Timeline = controller.setTimeline.mock.calls[0]![0];
    expect(next.clips).toHaveLength(1);
    expect(next.clips[0]).toMatchObject({ assetId: 'a1', bereich: 'alle', einpassung, start: 0 });
    expect(controller.setSelectedClipIds).toHaveBeenCalledWith([next.clips[0]!.id]);
    expect(editor.revealTime).toHaveBeenCalledWith(0);
  });

  it('„quickInsert“ legt ein Hochformat synchron auf 1·2·3', () => {
    const tall = { ...asset('hoch'), breite: 1080, hoehe: 1920 };
    const { controller, result } = templates([tall], []);
    act(() => result.current.quickInsert(tall));
    const next: Timeline = controller.setTimeline.mock.calls[0]![0];
    expect(next.clips.map((c) => [c.assetId, c.bereich, c.start])).toEqual([
      ['hoch', 1, 0],
      ['hoch', 2, 0],
      ['hoch', 3, 0],
    ]);
  });

  it('„Nur Monitor 1“ ändert nichts, solange die Aktionen pausiert sind', () => {
    clearToasts();
    const tall = { ...asset('hoch'), breite: 1080, hoehe: 1920 };
    const controller = {
      assets: [tall],
      selectedAssetIds: [] as string[],
      timeline: { version: 1, clips: [] } as Timeline,
      selectedClipIds: [] as string[],
      setTimeline: vi.fn((next: Timeline) => void (controller.timeline = next)),
      setSelectedClipIds: vi.fn(),
      setInspectorConflict: vi.fn(),
    };
    const editor = { current: { getTime: () => 0, revealTime: vi.fn() } };
    render(<Toaster />);
    const { result, rerender } = renderHook(
      ({ paused }) => useDesktopTimelineActions(controller as unknown as StudioController, editor, { paused }),
      { initialProps: { paused: false } },
    );
    act(() => result.current.quickInsert(tall));
    rerender({ paused: true });
    fireEvent.click(screen.getByRole('button', { name: 'Nur Monitor 1' }));
    expect(controller.setTimeline).toHaveBeenCalledTimes(1);
    expect(controller.timeline.clips).toHaveLength(3);
  });

  it('legt keinen Undo-Schritt an, wenn die Auswahl schon passt', () => {
    const wall: Clip = { ...clip('c1', 'alle', 5), projektion: 'wand' };
    const { controller, editor, result } = templates([asset('a1')], [], [wall], ['c1']);
    act(() => result.current.applyFullWall());
    expect(controller.setTimeline).not.toHaveBeenCalled();
    expect(editor.revealTime).toHaveBeenCalledWith(5);
  });
});

describe.each([
  ['UploadPage', '/'],
  ['StatusPage', '/beitrag/b-1'],
])('Einfügen auf der %s', (_name, path) => {
  const upload = () => path === '/';

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    clearToasts();
    localStorage.setItem('videowand.tutorial.v1', 'done');
    vi.mocked(api.getPublicEinstellungen).mockResolvedValue({ bezelPx: 99, fps: 30 });
    vi.mocked(api.createBeitrag).mockResolvedValue({ beitrag: BEITRAG, assets: [] });
    vi.mocked(api.uploadAssetWithTus).mockReturnValue({ promise: Promise.resolve('a1'), abort: vi.fn() });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function setup(assets: Asset[]) {
    const user = userEvent.setup();
    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: BEITRAG, assets });
    if (upload()) localStorage.setItem('videowand.mobileDraftId.v1', BEITRAG.id);
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole('button', { name: 'Einfügen' });
    if (assets.length > 0) await screen.findByText(assets[0]!.originalName);
    return user;
  }

  const uploadFile = (user: ReturnType<typeof userEvent.setup>) =>
    user.upload(
      document.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['x'], 'a1.png', { type: 'image/png' }),
    );
  const check = (user: ReturnType<typeof userEvent.setup>, name: string) =>
    user.click(screen.getByRole('checkbox', { name: `${name}.png auswählen` }));
  const media = () => screen.getByRole('region', { name: 'Medien' });
  const insert = () => screen.getByRole('button', { name: 'Einfügen' });

  it('setzt nur angehakte Medien in Haken-Reihenfolge auf den gewählten Monitor', async () => {
    const user = await setup([asset('a1'), asset('a2'), asset('a3')]);
    expect(screen.getAllByRole('group', { name: 'Bereich' })).toHaveLength(1);
    await check(user, 'a3');
    await check(user, 'a2');
    expect(pressed()).toEqual(['Alle']);
    await user.click(area('2'));
    await user.click(insert());

    expect(areas()).toEqual(['2', '2']);
    expect(clipEls().map((el) => el.getAttribute('aria-label')!.split(',')[0])).toEqual(['a3.png', 'a2.png']);
    expect(clipEls().map((el) => el.getAttribute('aria-pressed'))).toEqual(['true', 'true']);
    expect(screen.getByRole('checkbox', { name: 'a3.png auswählen' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'a2.png auswählen' })).toBeChecked();
    expect(media()).not.toHaveAttribute('data-highlight', 'true');
  });

  it('setzt den Abspielkopf auf den neuen Clip, auch wenn die Timeline wächst', async () => {
    const user = await setup([asset('a1')]);
    await check(user, 'a1');
    await user.click(insert());
    const first = parseFloat(clipEls()[0]!.style.width);
    await user.click(insert());

    expect(clipEls()).toHaveLength(2);
    expect(screen.getByTestId('timeline-playhead').style.left).toBe(clipEls()[1]!.style.left);
    expect(parseFloat(clipEls()[1]!.style.left)).toBeCloseTo(first);
  });

  it('fügt ohne Haken nichts ein und hebt die Medien-Leiste 2 s hervor', async () => {
    const user = await setup([asset('a1'), asset('a2')]);
    await user.click(screen.getByRole('button', { name: 'Clip zu „Monitor 1“ hinzufügen' }));
    expect(clipEls()).toHaveLength(0);
    expect(within(media()).getByRole('status')).toHaveTextContent('Hake zuerst ein Medium an.');
    await check(user, 'a1');
    expect(within(media()).queryByRole('status')).toBeNull();
    await check(user, 'a1');

    vi.useFakeTimers();
    fireEvent.click(insert());
    expect(clipEls()).toHaveLength(0);
    expect(media()).toHaveAttribute('data-highlight', 'true');
    act(() => void vi.advanceTimersByTime(1999));
    expect(media()).toHaveAttribute('data-highlight', 'true');
    act(() => void vi.advanceTimersByTime(1));
    expect(media()).not.toHaveAttribute('data-highlight', 'true');
    // Der Text bleibt, ein zweiter Klick löst erneut aus.
    expect(within(media()).getByRole('status')).toHaveTextContent('Hake zuerst ein Medium an.');
    fireEvent.click(insert());
    expect(media()).toHaveAttribute('data-highlight', 'true');
  });

  it('bittet ohne Medien um einen Upload und räumt den Text danach weg', async () => {
    const user = await setup([]);
    await user.click(insert());
    expect(within(media()).getByRole('status')).toHaveTextContent('Lade zuerst ein Medium hoch.');
    expect(clipEls()).toHaveLength(0);

    vi.mocked(api.getBeitrag).mockResolvedValue({ beitrag: BEITRAG, assets: [asset('a1')] });
    await uploadFile(user);
    await screen.findByRole('checkbox', { name: 'a1.png auswählen' });
    expect(within(media()).queryByRole('status')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'a1.png auswählen' })).not.toBeChecked();
  });

  it('„Auf Wand legen“ fügt ein Medium ohne Haken ein', async () => {
    const user = await setup([asset('a1'), asset('a2')]);
    await user.click(screen.getByRole('button', { name: 'a2.png auf die Wand legen' }));
    expect(areas()).toEqual(['alle']);
    expect(clipEls()[0]!.getAttribute('aria-label')).toMatch(/^a2\.png/);
  });

  it('„Auf Wand legen“ setzt Hochformat auf 1·2·3 und „Nur Monitor 1“ nimmt das zurück', async () => {
    const tall = { ...asset('a2'), breite: 1080, hoehe: 1920 };
    const user = await setup([asset('a1'), tall]);
    await user.click(screen.getByRole('button', { name: 'a2.png auf die Wand legen' }));
    expect(areas()).toEqual(['1', '2', '3']);
    expect(screen.getByText('Hochformat synchron auf allen 3 Monitoren platziert')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Nur Monitor 1' }));
    expect(areas()).toEqual(['1']);
    expect(clipEls()[0]).toHaveAttribute('aria-pressed', 'true');
  });

  const fullWall = () => screen.getByRole('button', { name: 'Querformat über alle drei verteilen' });
  const threeUp = () => screen.getByRole('button', { name: 'Drei Hochformate nebeneinander' });
  const playheadAt = () => Number(screen.getByRole('slider', { name: 'Abspielposition' }).getAttribute('aria-valuenow'));
  const names = () => clipEls().map((el) => el.getAttribute('aria-label')!.split(',')[0]);
  const spans = () => clipEls().map((el) => el.getAttribute('aria-label')!.match(/[\d.]+–[\d.]+ s/)![0]);
  const selected = () => clipEls().map((el) => el.getAttribute('aria-pressed'));
  const state = () => clipEls().map((el) => el.getAttribute('aria-label'));

  /** Führt die Aktion als eigenen Undo-Schritt aus und prüft, dass ein Undo genau sie zurücknimmt. */
  async function expectSingleUndoStep(user: ReturnType<typeof userEvent.setup>, action: () => Promise<void>) {
    const realNow = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 10_000);
    const before = state();
    await action();
    const after = state();
    // Redo stellt die Auswahl neu angelegter Clips nicht wieder her: direkt nach der Aktion lesen.
    const picked = selected();
    await user.click(screen.getByRole('button', { name: 'Rückgängig' }));
    expect(state()).toEqual(before);
    await user.click(screen.getByRole('button', { name: 'Wiederholen' }));
    expect(state()).toEqual(after);
    spy.mockRestore();
    return picked;
  }

  it('„Querformat“ hängt hinter den belegten Anfang an und der Abspielkopf springt dorthin', async () => {
    const user = await setup([asset('a1')]);
    await check(user, 'a1');
    await user.click(insert());
    press('Escape');
    expect(spans()).toEqual([span(0, D)]);
    expect(playheadAt()).toBe(0);

    await expectSingleUndoStep(user, () => user.click(fullWall()));

    await user.click(screen.getByRole('button', { name: 'Zum Anfang' }));
    press('Escape');
    await user.click(screen.getByRole('button', { name: 'Rückgängig' }));
    await user.click(fullWall());
    expect(areas()).toEqual(['alle', 'alle']);
    expect(spans()).toEqual([span(0, D), span(D, 2 * D)]);
    expect(selected()).toEqual(['false', 'true']);
    expect(playheadAt()).toBe(D);
  });

  it('„Querformat“ reiht zwei angehakte Medien als Wand-Clips aneinander', async () => {
    const user = await setup([asset('a1'), asset('a2')]);
    await check(user, 'a2');
    await check(user, 'a1');
    const picked = await expectSingleUndoStep(user, () => user.click(fullWall()));
    expect(areas()).toEqual(['alle', 'alle']);
    expect(names()).toEqual(['a2.png', 'a1.png']);
    expect(spans()).toEqual([span(0, D), span(D, 2 * D)]);
    expect(picked).toEqual(['true', 'true']);
  });

  it('„Querformat“ macht ausgewählte Clips zu Wand-Clips, ohne Haken', async () => {
    const user = await setup([asset('a1'), asset('a2')]);
    await check(user, 'a1');
    await check(user, 'a2');
    await user.click(area('1'));
    await user.click(insert());
    await check(user, 'a1');
    await check(user, 'a2');
    expect(areas()).toEqual(['1', '1']);

    await expectSingleUndoStep(user, () => user.click(fullWall()));
    expect(areas()).toEqual(['alle', 'alle']);
    expect(selected()).toEqual(['true', 'true']);
  });

  it('„Drei Hochformate“ ordnet genau drei ausgewählte Clips um, ohne Haken', async () => {
    const user = await setup([asset('a1'), asset('a2'), asset('a3')]);
    for (const id of ['a1', 'a2', 'a3']) await check(user, id);
    await user.click(insert());
    for (const id of ['a1', 'a2', 'a3']) await check(user, id);
    expect(areas()).toEqual(['alle', 'alle', 'alle']);

    await expectSingleUndoStep(user, () => user.click(threeUp()));
    expect(areas()).toEqual(['1', '2', '3']);
    expect(spans()).toEqual([span(0, D), span(0, D), span(0, D)]);
    expect(selected()).toEqual(['true', 'true', 'true']);
    expect(playheadAt()).toBe(0);
  });

  it('„Drei Hochformate“ fügt drei angehakte ein, mit zwei Haken bleibt alles stehen', async () => {
    const user = await setup([asset('a1'), asset('a2'), asset('a3')]);
    await check(user, 'a1');
    await check(user, 'a2');
    await user.click(threeUp());
    expect(clipEls()).toHaveLength(0);
    expect(within(media()).getByRole('status')).toHaveTextContent('Hake drei Medien an.');

    await check(user, 'a3');
    const picked = await expectSingleUndoStep(user, () => user.click(threeUp()));
    expect(areas()).toEqual(['1', '2', '3']);
    expect(names()).toEqual(['a1.png', 'a2.png', 'a3.png']);
    expect(picked).toEqual(['true', 'true', 'true']);
  });
});
