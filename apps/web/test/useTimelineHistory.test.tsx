import { useCallback, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type {
  Beitrag,
  BeitragDetailResponse,
  Clip,
  Timeline,
} from '@videowand/shared';
import * as api from '../src/api/client';
import { useStudioController } from '../src/hooks/useStudioController';
import { useTimelineHistory } from '../src/hooks/useTimelineHistory';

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

const INITIAL: Timeline = { version: 1, clips: [] };

function withClip(index: number): Timeline {
  const clip: Clip = {
    id: `clip-${index}`,
    assetId: 'asset-1',
    bereich: 1,
    start: 0,
    dauer: 10,
    einpassung: 'füllen',
  };
  return { version: 1, clips: [clip] };
}

/** Mini-Setup, das exakt wie useStudioController `setTimeline`/`setTimelineRaw` anwendet. */
function useHarness() {
  const [value, setValue] = useState<Timeline>(INITIAL);
  const history = useTimelineHistory(value, setValue);
  const set = useCallback(
    (next: Timeline | ((prev: Timeline) => Timeline)) => {
      history.record();
      setValue(next);
    },
    [history.record],
  );
  return { value, history, set };
}

async function openHarness() {
  const view = renderHook(useHarness);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return view;
}

function makeDraft(timeline: Timeline): Beitrag {
  return {
    id: 'b-1',
    titel: '',
    einreicherName: '',
    status: 'entwurf',
    erstelltAm: '2026-12-19T10:00:00.000Z',
    aktualisiertAm: '2026-12-19T10:00:00.000Z',
    timeline,
    renderStatus: 'ausstehend',
    sofortRendern: false,
    dauer: 0,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-19T10:00:00.000Z'));
  vi.mocked(api.getPublicEinstellungen).mockResolvedValue({
    bezelPx: 99,
    fps: 30,
  } as Awaited<ReturnType<typeof api.getPublicEinstellungen>>);
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('useTimelineHistory', () => {
  it('records spaced edits as separate entries: undo×3 back to initial, redo restores, new edit after undo clears redo', async () => {
    const { result } = await openHarness();
    expect(result.current.history.canUndo).toBe(false);
    expect(result.current.history.canRedo).toBe(false);

    act(() => result.current.set(withClip(1)));
    expect(result.current.value).toEqual(withClip(1));
    expect(result.current.history.canUndo).toBe(true);

    act(() => vi.advanceTimersByTime(500));
    act(() => result.current.set(withClip(2)));
    act(() => vi.advanceTimersByTime(500));
    act(() => result.current.set(withClip(3)));
    expect(result.current.value).toEqual(withClip(3));

    act(() => result.current.history.undo());
    expect(result.current.value).toEqual(withClip(2));
    act(() => result.current.history.undo());
    expect(result.current.value).toEqual(withClip(1));
    act(() => result.current.history.undo());
    expect(result.current.value).toEqual(INITIAL);
    expect(result.current.history.canUndo).toBe(false);

    act(() => result.current.history.redo());
    expect(result.current.value).toEqual(withClip(1));
    expect(result.current.history.canRedo).toBe(true);

    // Neue Bearbeitung nach Undo (auch innerhalb des Coalescing-Fensters) löscht den Redo-Stack.
    act(() => result.current.set(withClip(9)));
    expect(result.current.value).toEqual(withClip(9));
    expect(result.current.history.canRedo).toBe(false);
    expect(result.current.history.canUndo).toBe(true);
  });

  it('coalesces edits within 400 ms: 5 edits 100 ms apart are a single undo step', async () => {
    const { result } = await openHarness();

    act(() => result.current.set(withClip(1)));
    for (let i = 2; i <= 5; i += 1) {
      act(() => vi.advanceTimersByTime(100));
      act(() => result.current.set(withClip(i)));
    }
    expect(result.current.value).toEqual(withClip(5));
    expect(result.current.history.canUndo).toBe(true);

    act(() => result.current.history.undo());
    expect(result.current.value).toEqual(INITIAL);
    expect(result.current.history.canUndo).toBe(false);

    act(() => result.current.history.redo());
    expect(result.current.value).toEqual(withClip(5));
    expect(result.current.history.canRedo).toBe(false);
  });

  it('caps the history at 50 entries: after 60 spaced edits only 50 undos are possible', async () => {
    const { result } = await openHarness();

    for (let i = 1; i <= 60; i += 1) {
      if (i > 1) act(() => vi.advanceTimersByTime(500));
      act(() => result.current.set(withClip(i)));
    }
    expect(result.current.value).toEqual(withClip(60));

    let undos = 0;
    while (result.current.history.canUndo) {
      act(() => result.current.history.undo());
      undos += 1;
    }
    expect(undos).toBe(50);
    // 60 Edits − 50 History-Einträge: der älteste erhaltene Zustand ist clip 10.
    expect(result.current.value).toEqual(withClip(10));

    // Redo stellt den am meisten ge-undo-ten Zustand (clip 11) wieder her.
    act(() => result.current.history.redo());
    expect(result.current.value).toEqual(withClip(11));
  });

  it('supports updater functions: recorded entry is the value before the update', async () => {
    const { result } = await openHarness();

    act(() => result.current.set(withClip(1)));
    act(() => vi.advanceTimersByTime(500));
    act(() =>
      result.current.set((prev) => ({
        version: 1,
        clips: [...prev.clips, { ...prev.clips[0]!, id: 'clip-2' }],
      })),
    );
    expect(result.current.value.clips).toHaveLength(2);

    act(() => result.current.history.undo());
    expect(result.current.value).toEqual(withClip(1));
    act(() => result.current.history.undo());
    expect(result.current.value).toEqual(INITIAL);
  });

  it('clear() (hydrate / server refresh / prune / reset) drops past and future', async () => {
    const { result } = await openHarness();

    act(() => result.current.set(withClip(1)));
    act(() => vi.advanceTimersByTime(500));
    act(() => result.current.set(withClip(2)));
    act(() => result.current.history.undo());
    expect(result.current.history.canUndo).toBe(true);
    expect(result.current.history.canRedo).toBe(true);

    act(() => result.current.history.clear());
    expect(result.current.value).toEqual(withClip(1));
    expect(result.current.history.canUndo).toBe(false);
    expect(result.current.history.canRedo).toBe(false);

    // Nach clear() ist der nächste Edit wieder ein eigener History-Eintrag,
    // auch ohne Zeitfenster dazwischen.
    act(() => result.current.set(withClip(3)));
    expect(result.current.history.canUndo).toBe(true);
    act(() => result.current.history.undo());
    expect(result.current.value).toEqual(withClip(1));
  });
});

describe('useStudioController', () => {
  it('records user edits, marks undo/redo dirty, and hydrate() clears the history', async () => {
    const { result } = renderHook(() => useStudioController());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.canUndo).toBe(false);

    act(() => result.current.setTimeline(withClip(1)));
    expect(result.current.timeline).toEqual(withClip(1));
    expect(result.current.canUndo).toBe(true);

    act(() => vi.advanceTimersByTime(500));
    act(() => result.current.setTimeline((prev) => withClip(2)));
    expect(result.current.timeline).toEqual(withClip(2));

    act(() => result.current.undo());
    expect(result.current.timeline).toEqual(withClip(1));
    expect(result.current.canRedo).toBe(true);
    expect(result.current.isDirty).toBe(true); // Undo triggert markDirty → Autosave

    act(() => result.current.redo());
    expect(result.current.timeline).toEqual(withClip(2));
    expect(result.current.isDirty).toBe(true);

    // hydrate-Pfad: Full-Rehydration vom Server (reloadFromServer → hydrate) muss den History-Stack leeren.
    vi.mocked(api.getBeitrag).mockResolvedValueOnce({
      beitrag: makeDraft(withClip(3)),
      assets: [],
    } as BeitragDetailResponse);
    await act(async () => {
      await result.current.reloadFromServer('b-1');
    });
    expect(result.current.timeline).toEqual(withClip(3));
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
    expect(result.current.isDirty).toBe(false);
  });

  it('deleteAssetWithPrune clears the history so undo cannot resurrect pruned clips', async () => {
    const { result } = renderHook(() => useStudioController());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    act(() => result.current.setTimeline(withClip(1)));
    expect(result.current.canUndo).toBe(true);

    await act(async () => {
      await result.current.deleteAssetWithPrune('asset-1');
    });
    expect(result.current.timeline.clips).toHaveLength(0);
    expect(result.current.canUndo).toBe(false);
  });

  it('deleteAssetWithPrune clears the history even when no clip references the asset anymore', async () => {
    const { result } = renderHook(() => useStudioController());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Place a clip, delete it (recorded in history), then delete the asset from the library.
    act(() => result.current.setTimeline(withClip(1)));
    act(() => vi.advanceTimersByTime(500));
    act(() => result.current.setTimeline({ version: 1, clips: [] }));
    expect(result.current.canUndo).toBe(true);

    await act(async () => {
      await result.current.deleteAssetWithPrune('asset-1');
    });
    expect(result.current.timeline.clips).toHaveLength(0);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
  });

  it('resetLocalState (via startFreshDraft) clears the history', async () => {
    const { result } = renderHook(() => useStudioController());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    act(() => result.current.setTimeline(withClip(1)));
    act(() => vi.advanceTimersByTime(500));
    act(() => result.current.setTimeline(withClip(2)));
    expect(result.current.canUndo).toBe(true);

    act(() => result.current.startFreshDraft());
    expect(result.current.timeline).toEqual({ version: 1, clips: [] });
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
  });
});
