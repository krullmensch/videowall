import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { KeyboardSensor, useSensor, useSensors, type CollisionDetection, type DndContextProps } from '@dnd-kit/core';
import { type AdminDashboardResponse, type Beitrag } from '@videowand/shared';
import * as api from '../src/api/client';
import { App } from '../src/App';
import {
  AKTIV_DROP_ID,
  AdminQueueDndBoard,
  INAKTIV_DROP_ID,
  queueCollision,
  resolveQueueDrop,
} from '../src/components/admin/AdminQueueDndBoard';
import { DEACTIVATE_DROP_ID, sortableCollision } from '../src/components/admin/SortableQueueList';
import { clearToasts } from '../src/components/ui/Toaster';
import { MOBILE_MEDIA_QUERY } from '../src/hooks/useIsMobile';
import { FakeEventSource } from './fakeEventSource';

/** jsdom has no layout, so drags are driven through the callbacks of the (real) DndContext. */
const dnd = vi.hoisted(() => ({ props: null as unknown }));

vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/core')>();
  const { createElement } = await import('react');
  return {
    ...actual,
    DndContext: (props: Parameters<typeof actual.DndContext>[0]) => {
      dnd.props = props;
      return createElement(actual.DndContext, props);
    },
  };
});

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    adminMe: vi.fn(),
    getDashboard: vi.fn(),
    putQueue: vi.fn(),
    removeFromQueue: vi.fn(),
    getAssetPreviewStatus: vi.fn(),
  };
});

const context = () => dnd.props as DndContextProps;
const dragStart = (id: string) =>
  act(async () => {
    context().onDragStart?.({ active: { id } } as never);
  });
const dragEnd = (id: string, overId: string | null) =>
  act(async () => {
    context().onDragEnd?.({ active: { id }, over: overId ? { id: overId } : null } as never);
  });
const drag = async (id: string, overId: string | null) => {
  await dragStart(id);
  await dragEnd(id, overId);
};

/** Collision input with stacked 300 px wide boxes. */
function collisionArgs(
  boxes: Record<string, [top: number, height: number]>,
  pointerY: number | null,
  dragged: [top: number, height: number],
): Parameters<CollisionDetection>[0] {
  const rect = ([top, height]: [number, number]) => ({
    top,
    height,
    bottom: top + height,
    left: 0,
    right: 300,
    width: 300,
  });
  return {
    active: { id: 'dragged' },
    collisionRect: rect(dragged),
    pointerCoordinates: pointerY === null ? null : { x: 150, y: pointerY },
    droppableContainers: Object.keys(boxes).map((id) => ({ id })),
    droppableRects: new Map(Object.entries(boxes).map(([id, box]) => [id, rect(box)])),
  } as never;
}

const activeIds = ['a', 'b', 'c'];
const inactiveIds = ['x', 'y'];
const resolve = (activeId: string, overId: string | null, canActivate = (_: string) => true) =>
  resolveQueueDrop({ activeId, overId, activeIds, inactiveIds, canActivate });

describe('resolveQueueDrop', () => {
  it('sortiert, wenn ein aktiver Beitrag auf einem aktiven landet', () => {
    expect(resolve('a', 'c')).toEqual({ type: 'reorder', orderedIds: ['b', 'c', 'a'] });
  });

  it('deaktiviert beim Ablegen auf „Inaktiv“ oder einem inaktiven Beitrag', () => {
    expect(resolve('b', INAKTIV_DROP_ID)).toEqual({ type: 'deactivate', id: 'b' });
    expect(resolve('b', 'y')).toEqual({ type: 'deactivate', id: 'b' });
  });

  it('aktiviert am Ende beim Ablegen auf „Aktiv“', () => {
    expect(resolve('x', AKTIV_DROP_ID)).toEqual({ type: 'activate', id: 'x', orderedIds: ['a', 'b', 'c', 'x'] });
  });

  it('aktiviert an der Position des Ziels', () => {
    expect(resolve('x', 'b')).toEqual({ type: 'activate', id: 'x', orderedIds: ['a', 'x', 'b', 'c'] });
  });

  it('tut nichts für unfertige Beiträge', () => {
    const canActivate = () => false;
    expect(resolve('x', AKTIV_DROP_ID, canActivate)).toEqual({ type: 'noop' });
    expect(resolve('x', 'b', canActivate)).toEqual({ type: 'noop' });
  });

  it('tut nichts ohne Ziel, auf sich selbst oder innerhalb von „Inaktiv“', () => {
    for (const [from, over] of [
      ['a', null],
      ['a', 'a'],
      ['a', AKTIV_DROP_ID],
      ['x', INAKTIV_DROP_ID],
      ['x', 'y'],
    ] as const) {
      expect(resolve(from, over)).toEqual({ type: 'noop' });
    }
  });
});

describe('queueCollision', () => {
  const boxes: Record<string, [number, number]> = {
    [AKTIV_DROP_ID]: [0, 250],
    a: [40, 90],
    b: [140, 90],
    [INAKTIV_DROP_ID]: [270, 80],
  };
  const hit = (source: 'aktiv' | 'inaktiv', pointerY: number | null, top = 0) =>
    queueCollision(source, ['a', 'b'])(collisionArgs(boxes, pointerY, [top, 90]))[0]?.id;

  it('trifft mit dem Zeiger die Zeile vor dem Behälter und auch die leere „Inaktiv“-Fläche', () => {
    expect(hit('aktiv', 180)).toBe('b');
    expect(hit('aktiv', 300)).toBe(INAKTIV_DROP_ID);
  });

  it('trifft nichts, wenn der Zeiger außerhalb beider Gruppen ist (kein Deaktivieren aus Versehen)', () => {
    expect(hit('aktiv', 600)).toBeUndefined();
  });

  it('bleibt in der Lücke zwischen zwei Zeilen bei einer Zeile', () => {
    expect(hit('aktiv', 135, 100)).toBe('b');
    expect(hit('inaktiv', 135)).toBe('b');
    // Unter der letzten Zeile: ans Ende.
    expect(hit('inaktiv', 240)).toBe(AKTIV_DROP_ID);
  });

  it('nimmt mit der Tastatur das nächstgelegene Ziel', () => {
    expect(hit('aktiv', null, 140)).toBe('b');
  });

  it('aktiviert nicht per Tastatur: ohne Zeiger trifft ein Beitrag aus „Inaktiv“ nichts', () => {
    const tall: Record<string, [number, number]> = { ...boxes, [INAKTIV_DROP_ID]: [270, 500] };
    expect(queueCollision('inaktiv', ['a', 'b'])(collisionArgs(tall, null, [315, 80]))).toEqual([]);
  });
});

describe('sortableCollision (Sortiermodus)', () => {
  const boxes: Record<string, [number, number]> = { a: [0, 90], b: [100, 90], [DEACTIVATE_DROP_ID]: [200, 50] };

  it('wählt die Ablagefläche nur, wenn der Zeiger wirklich darauf liegt', () => {
    expect(sortableCollision(collisionArgs(boxes, 220, [180, 90]))[0]?.id).toBe(DEACTIVATE_DROP_ID);
    // Die gezogene Zeile ragt schon hinein, der Zeiger noch nicht.
    expect(sortableCollision(collisionArgs(boxes, 195, [165, 90]))[0]?.id).toBe('b');
  });
});

describe('AdminQueueDndBoard', () => {
  const props = () => ({
    activeIds: ['a', 'b'],
    inactiveIds: [] as string[],
    canActivate: (id: string) => id !== 'unfertig',
    sensors: [],
    onReorderActive: vi.fn(),
    onDeactivate: vi.fn(),
    onActivateAt: vi.fn(),
    onDraggingChange: vi.fn(),
    activeHeading: <h3 id="grp-aktiv">Aktiv</h3>,
    inactiveHeading: <h3 id="grp-inaktiv">Inaktiv</h3>,
    activeEmpty: <p>Leer</p>,
    itemClassName: '',
    renderActiveItem: (id: string) => <span>Zeile {id}</span>,
    renderInactiveItem: (id: string, handle: object | null) => (
      <>
        <span>Zeile {id}</span>
        {handle && <button type="button" {...handle}>{id} verschieben</button>}
      </>
    ),
    getLabel: (id: string) => id,
  });

  it('zeigt die leere „Inaktiv“-Fläche, solange ein aktiver Beitrag gezogen wird', async () => {
    const p = props();
    render(<AdminQueueDndBoard {...p} />);
    expect(screen.queryByRole('group', { name: 'Inaktiv' })).toBeNull();
    await dragStart('a');
    expect(screen.getByText('Hier ablegen zum Deaktivieren')).toBeInTheDocument();
    await dragEnd('a', INAKTIV_DROP_ID);
    expect(p.onDeactivate).toHaveBeenCalledWith('a');
    expect(p.onDraggingChange.mock.calls).toEqual([[true], [false]]);
    expect(screen.queryByText('Hier ablegen zum Deaktivieren')).toBeNull();
  });

  it('gibt unfertigen Beiträgen keinen Griff', () => {
    render(<AdminQueueDndBoard {...props()} inactiveIds={['fertig', 'unfertig']} />);
    expect(screen.getByRole('button', { name: 'fertig verschieben' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'unfertig verschieben' })).toBeNull();
  });

  it('nimmt den Griff unter „Inaktiv“ aus der Tastaturbedienung (dort bleibt „Aktivieren“)', async () => {
    const p = props();
    const sensors = renderHook(() => useSensors(useSensor(KeyboardSensor))).result.current;
    render(<AdminQueueDndBoard {...p} sensors={sensors} inactiveIds={['x']} />);
    const handle = screen.getByRole('button', { name: 'x verschieben' });
    expect(handle).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(handle, { code: 'Space' });
    fireEvent.keyDown(handle, { code: 'Enter' });
    expect(p.onDraggingChange).not.toHaveBeenCalled();
  });

  it('lässt das Nachladen gesperrt, bis Sortieren oder Aktivieren gespeichert ist', async () => {
    // Die Speicher-Aktion gibt selbst wieder frei; vorher darf kein Nachladen dazwischenfunken.
    const p = props();
    render(<AdminQueueDndBoard {...p} inactiveIds={['x']} />);
    await drag('a', 'b');
    expect(p.onReorderActive).toHaveBeenCalledWith(['b', 'a']);
    await drag('x', 'b');
    expect(p.onActivateAt).toHaveBeenCalledWith('x', ['a', 'x', 'b']);
    expect(p.onDraggingChange.mock.calls).toEqual([[true], [true]]);
  });

  it('gibt das Nachladen nach Fehlgriff und Abbruch wieder frei', async () => {
    const p = props();
    render(<AdminQueueDndBoard {...p} />);
    await drag('a', null);
    await dragStart('a');
    await act(async () => context().onDragCancel?.({ active: { id: 'a' } } as never));
    expect(p.onDraggingChange.mock.calls).toEqual([[true], [false], [true], [false]]);
    expect(p.onDeactivate).not.toHaveBeenCalled();
    expect(p.onReorderActive).not.toHaveBeenCalled();
  });
});

function makeBeitrag(overrides: Partial<Beitrag>): Beitrag {
  return {
    id: 'id-1',
    titel: 'Beitrag',
    einreicherName: 'Person',
    status: 'freigegeben',
    erstelltAm: '2026-12-09T10:00:00.000Z',
    aktualisiertAm: '2026-12-09T10:00:00.000Z',
    timeline: { version: 1, clips: [] },
    renderStatus: 'fertig',
    sofortRendern: false,
    dauer: 30,
    ...overrides,
  };
}

const q1 = makeBeitrag({ id: 'b-q1', titel: 'Erster' });
const q2 = makeBeitrag({ id: 'b-q2', titel: 'Zweiter' });
const ready = makeBeitrag({ id: 'b-ok', titel: 'Fertiger' });
const pending = makeBeitrag({ id: 'b-wait', titel: 'Wartender', renderStatus: 'geplant' });

function dashboardWith(queue: Beitrag[], others: Beitrag[] = []): AdminDashboardResponse {
  return {
    jetztLaeuft: { online: false, playerStatus: null, aktuellerBeitrag: null },
    eingang: [],
    queue: queue.map((beitrag, position) => ({ position, beitrag })),
    renderListe: [...queue, ...others],
    archivierte: [],
    abgelehnte: [],
    einstellungen: {
      bezelPx: 99,
      fps: 30,
      notfallBeitragId: null,
      renderFensterAktiv: true,
      renderFensterStart: '23:00',
      renderFensterEnde: '05:00',
      archivZiel: '/Volumes/Archiv',
      drehungProMonitor: ['cw', 'cw', 'cw'],
      laufzeitbalken: true,
    },
    speicher: { serverBytes: 1, macUsedBytes: 1, macFreeBytes: 1 },
  };
}

const originalMatchMedia: typeof window.matchMedia | undefined = window.matchMedia;

const renderAdmin = () =>
  render(
    <MemoryRouter initialEntries={['/admin']}>
      <App />
    </MemoryRouter>,
  );

describe('Admin: Ziehen zwischen „Aktiv“ und „Inaktiv“', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearToasts();
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.mocked(api.adminMe).mockResolvedValue({ authenticated: true });
    vi.mocked(api.getDashboard).mockReset().mockResolvedValue(dashboardWith([q1, q2], [ready, pending]));
    vi.mocked(api.putQueue).mockReset().mockResolvedValue({});
    vi.mocked(api.removeFromQueue).mockReset().mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalMatchMedia) window.matchMedia = originalMatchMedia;
    else delete (window as { matchMedia?: typeof window.matchMedia }).matchMedia;
  });

  const aktiv = () => screen.getByRole('list', { name: 'Aktive Beiträge in Wiedergabe-Reihenfolge' });
  const titles = (list: HTMLElement) => [...list.querySelectorAll(':scope > li strong')].map((e) => e.textContent);

  it('deaktiviert auch dann per Ziehen, wenn „Inaktiv“ leer ist', async () => {
    vi.mocked(api.getDashboard).mockResolvedValue(dashboardWith([q1, q2]));
    renderAdmin();
    await screen.findByRole('button', { name: 'Erster verschieben' });
    expect(screen.queryByRole('group', { name: /^Inaktiv/ })).toBeNull();

    await dragStart('b-q1');
    const zone = screen.getByRole('group', { name: /^Inaktiv\s*0$/ });
    expect(within(zone).getByText('Hier ablegen zum Deaktivieren')).toBeInTheDocument();
    await dragEnd('b-q1', INAKTIV_DROP_ID);

    await waitFor(() => expect(api.removeFromQueue).toHaveBeenCalledWith('b-q1'));
    expect(api.putQueue).not.toHaveBeenCalled();
    expect(await screen.findByText('„Erster“ deaktiviert.')).toBeInTheDocument();
  });

  it('startet für unfertige Beiträge kein Ziehen und speichert nichts', async () => {
    renderAdmin();
    await screen.findByRole('button', { name: 'Fertiger verschieben' });
    expect(screen.queryByRole('button', { name: 'Wartender verschieben' })).toBeNull();
    // Selbst ein erzwungenes Ablegen bleibt folgenlos.
    await drag('b-wait', AKTIV_DROP_ID);
    expect(api.putQueue).not.toHaveBeenCalled();
    expect(api.removeFromQueue).not.toHaveBeenCalled();
  });

  it('aktiviert einen fertigen Beitrag an der Zielposition mit einem einzigen Speichern', async () => {
    let finish!: () => void;
    vi.mocked(api.putQueue).mockImplementation(() => new Promise<object>((done) => (finish = () => done({}))));
    renderAdmin();
    await screen.findByRole('button', { name: 'Fertiger verschieben' });

    await drag('b-ok', 'b-q2');

    expect(api.putQueue).toHaveBeenCalledTimes(1);
    expect(api.putQueue).toHaveBeenCalledWith(['b-q1', 'b-ok', 'b-q2'], ['b-q1', 'b-q2']);
    // Schon während des Speicherns steht der Beitrag an seinem neuen Platz.
    expect(titles(aktiv())).toEqual(['Erster', 'Fertiger', 'Zweiter']);
    await act(async () => finish());
  });

  describe('mobiler Sortiermodus', () => {
    beforeEach(() => {
      window.matchMedia = vi.fn((query: string) => ({
        matches: query === MOBILE_MEDIA_QUERY,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })) as unknown as typeof window.matchMedia;
    });

    const enterSort = async () => {
      const user = userEvent.setup();
      renderAdmin();
      const tabs = await screen.findByRole('navigation', { name: 'Admin-Bereiche' });
      await user.click(within(tabs).getByRole('button', { name: /Beiträge/ }));
      await user.click(screen.getByRole('button', { name: 'Sortieren' }));
      return user;
    };

    const dropOnZone = async () => {
      expect(screen.queryByText('Hier ablegen zum Deaktivieren')).toBeNull();
      await dragStart('b-q1');
      expect(screen.getByText('Hier ablegen zum Deaktivieren')).toBeInTheDocument();
      await dragEnd('b-q1', DEACTIVATE_DROP_ID);
      expect(screen.queryByRole('button', { name: 'Erster verschieben' })).toBeNull();
      expect(screen.getByText('1 Beitrag wird mit „Fertig“ deaktiviert.')).toBeInTheDocument();
      expect(api.putQueue).not.toHaveBeenCalled();
    };

    it('„Abbrechen“ stellt die alte Reihenfolge ohne API-Aufruf wieder her', async () => {
      const user = await enterSort();
      await dropOnZone();
      await user.click(screen.getByRole('button', { name: 'Abbrechen' }));

      expect(titles2(aktiv())).toEqual(['Erster', 'Zweiter']);
      expect(api.putQueue).not.toHaveBeenCalled();
      expect(api.removeFromQueue).not.toHaveBeenCalled();
    });

    it('„Fertig“ speichert die Liste ohne den abgelegten Beitrag', async () => {
      const user = await enterSort();
      await dropOnZone();
      await user.click(screen.getByRole('button', { name: 'Fertig' }));

      await waitFor(() => expect(api.putQueue).toHaveBeenCalledWith(['b-q2'], ['b-q1', 'b-q2']));
      expect(api.removeFromQueue).not.toHaveBeenCalled();
    });

    /** Titles of the mobile rows, which use paragraphs instead of `strong`. */
    const titles2 = (list: HTMLElement) =>
      [...list.querySelectorAll(':scope > li p.line-clamp-2')].map((e) => e.textContent);
  });
});
