import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_BEZEL_PX,
  validateAbspielzeitraum,
  type Asset,
  type Beitrag,
  type BeitragDetailResponse,
  type BeitragStatus,
  type Timeline,
  type UpdateBeitragRequest,
} from '@videowand/shared';
import {
  ApiError,
  createBeitrag,
  deleteAsset,
  einreichen,
  getBeitrag,
  getPublicEinstellungen,
  updateBeitrag,
  zurueckziehen,
} from '../api/client';
import { useTimelineHistory } from './useTimelineHistory';

export const MOBILE_DRAFT_STORAGE_KEY = 'videowand.mobileDraftId.v1';

const EMPTY_TIMELINE: Timeline = { version: 1, clips: [] };
const AUTOSAVE_DEBOUNCE_MS = 1200;

export type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

export interface StudioControllerOptions {
  /** Existing Beitrag to load (status page). Omit for a new draft (upload page). */
  initialBeitragId?: string;
  /** Remember the draft id in localStorage and recover it on the next visit. */
  persistDraft?: boolean;
  /** Serialized, debounced draft autosave. */
  autoSaveEnabled?: boolean;
}

export interface SubmitFieldErrors {
  titel?: string;
  einreicherName?: string;
  timeline?: string;
  abspielzeitraum?: string;
}

export interface SubmitValidation {
  valid: boolean;
  fieldErrors: SubmitFieldErrors;
  firstMessage?: string;
}

export type SubmitResult =
  | { ok: true; id: string }
  | { ok: false; fieldErrors: SubmitFieldErrors; message?: string };

export interface SaveDraftOptions {
  notice?: string;
  errorMessage?: string;
}

type TimelineUpdate = Timeline | ((prev: Timeline) => Timeline);

function readDraftId(): string | null {
  try {
    return window.localStorage.getItem(MOBILE_DRAFT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeDraftId(id: string): void {
  try {
    window.localStorage.setItem(MOBILE_DRAFT_STORAGE_KEY, id);
  } catch {
    /* storage unavailable (private mode) */
  }
}

function clearDraftId(): void {
  try {
    window.localStorage.removeItem(MOBILE_DRAFT_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function useStudioController({
  initialBeitragId,
  persistDraft = false,
  autoSaveEnabled = false,
}: StudioControllerOptions = {}) {
  const [bezelPx, setBezelPx] = useState(DEFAULT_BEZEL_PX);
  const [settingsReady, setSettingsReady] = useState(false);
  const [beitragId, setBeitragId] = useState<string | null>(null);
  const beitragIdRef = useRef<string | null>(null);
  const [beitragStatus, setBeitragStatus] = useState<BeitragStatus | null>(null);
  const [loadedBeitrag, setLoadedBeitrag] = useState<Beitrag | null>(null);
  const [loadingDraft, setLoadingDraft] = useState(
    () => Boolean(initialBeitragId) || (persistDraft && readDraftId() !== null),
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadErrorRef = useRef<string | null>(null);
  loadErrorRef.current = loadError;
  const loadSeqRef = useRef(0);
  const [redirectToStatusPath, setRedirectToStatusPath] = useState<string | null>(null);

  const [titel, setTitelRaw] = useState('');
  const [einreicherName, setEinreicherNameRaw] = useState('');
  const [kontakt, setKontaktRaw] = useState('');
  const [abspielVon, setAbspielVonRaw] = useState('');
  const [abspielBis, setAbspielBisRaw] = useState('');

  const [assets, setAssets] = useState<Asset[]>([]);
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [timeline, setTimelineRaw] = useState<Timeline>(EMPTY_TIMELINE);
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const selectedClipId = selectedClipIds.length === 1 ? selectedClipIds[0]! : null;
  const setSelectedClipId = useCallback((id: string | null) => setSelectedClipIds(id === null ? [] : [id]), []);
  const [inspectorConflict, setInspectorConflict] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draftStatusPath, setDraftStatusPath] = useState<string | null>(null);

  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);

  // --- refs mirroring the latest state for async code -------------------------------------------
  const optionsRef = useRef({ persistDraft, autoSaveEnabled });
  optionsRef.current = { persistDraft, autoSaveEnabled };
  const isDirtyRef = useRef(false);
  const beitragStatusRef = useRef<BeitragStatus | null>(null);
  beitragStatusRef.current = beitragStatus;
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const assetsRef = useRef(assets);
  assetsRef.current = assets;
  const selectedAssetIdsRef = useRef(selectedAssetIds);
  selectedAssetIdsRef.current = selectedAssetIds;
  const selectedClipIdsRef = useRef(selectedClipIds);
  selectedClipIdsRef.current = selectedClipIds;
  const hasActiveUploadsRef = useRef(false);

  const payload = useMemo(
    () => ({
      titel: titel.trim(),
      einreicherName: einreicherName.trim(),
      kontakt: kontakt.trim(),
      abspielVon: abspielVon || null,
      abspielBis: abspielBis || null,
      timeline,
    }),
    [titel, einreicherName, kontakt, abspielVon, abspielBis, timeline],
  );
  const payloadRef = useRef(payload);
  payloadRef.current = payload;

  const ensurePromiseRef = useRef<Promise<string> | null>(null);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);
  const pendingSaveRef = useRef(false);
  const saveSeqRef = useRef(0);
  const latestSeqRef = useRef(0);

  const cancelAutosaveTimer = useCallback(() => {
    if (autosaveTimerRef.current !== null) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  }, []);

  const markDirty = useCallback(() => {
    isDirtyRef.current = true;
    setIsDirty(true);
    setSaveStatus((prev) => (prev === 'saving' ? prev : 'dirty'));
    setSaveError(null);
  }, []);

  // --- Timeline undo/redo (systemseitige Sets leeren den Stack) ------------------------------------
  const timelineHistory = useTimelineHistory(timeline, setTimelineRaw);
  const {
    record: recordTimelineEdit,
    clear: clearTimelineHistory,
    undo: undoTimeline,
    redo: redoTimeline,
    canUndo,
    canRedo,
  } = timelineHistory;

  const undo = useCallback(() => {
    if (undoTimeline()) markDirty();
  }, [undoTimeline, markDirty]);
  const redo = useCallback(() => {
    if (redoTimeline()) markDirty();
  }, [redoTimeline, markDirty]);

  // --- user-edit setters (mark dirty) ------------------------------------------------------------
  const setTitel = useCallback((v: string) => {
    setTitelRaw(v);
    markDirty();
  }, [markDirty]);
  const setEinreicherName = useCallback((v: string) => {
    setEinreicherNameRaw(v);
    markDirty();
  }, [markDirty]);
  const setKontakt = useCallback((v: string) => {
    setKontaktRaw(v);
    markDirty();
  }, [markDirty]);
  const setAbspielVon = useCallback((v: string) => {
    setAbspielVonRaw(v);
    markDirty();
  }, [markDirty]);
  const setAbspielBis = useCallback((v: string) => {
    setAbspielBisRaw(v);
    markDirty();
  }, [markDirty]);
  const setTimeline = useCallback(
    (next: TimelineUpdate) => {
      recordTimelineEdit();
      setTimelineRaw(next);
      markDirty();
    },
    [markDirty, recordTimelineEdit],
  );

  const setHasActiveUploads = useCallback((active: boolean) => {
    hasActiveUploadsRef.current = active;
  }, []);

  // --- hydration ---------------------------------------------------------------------------------
  const hydrate = useCallback(
    (detail: BeitragDetailResponse) => {
      const b = detail.beitrag;
      beitragIdRef.current = b.id;
      setBeitragId(b.id);
      setBeitragStatus(b.status);
      setLoadedBeitrag(b);
      setTitelRaw(b.titel);
      setEinreicherNameRaw(b.einreicherName);
      setKontaktRaw(b.kontakt ?? '');
      setAbspielVonRaw(b.abspielVon ?? '');
      setAbspielBisRaw(b.abspielBis ?? '');
      setAssets(detail.assets);
      setTimelineRaw(b.timeline);
      clearTimelineHistory();
      isDirtyRef.current = false;
      setIsDirty(false);
      setSaveStatus('idle');
      setSaveError(null);
    },
    [clearTimelineHistory],
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await getPublicEinstellungen();
        if (active && res && typeof res.bezelPx === 'number') setBezelPx(res.bezelPx);
      } catch {
        /* fallback to DEFAULT_BEZEL_PX */
      } finally {
        if (active) setSettingsReady(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  /** Loads a stored/initial draft. Stale results (superseded by a newer load or a fresh start) are dropped. */
  const performLoad = useCallback(
    async (loadId: string, recoverId: string | null, isActive: () => boolean): Promise<void> => {
      loadSeqRef.current += 1;
      const seq = loadSeqRef.current;
      const current = () => isActive() && seq === loadSeqRef.current;
      setLoadingDraft(true);
      setLoadError(null);
      loadErrorRef.current = null;
      try {
        const detail = await getBeitrag(loadId);
        if (!current()) return;
        if (recoverId) {
          if (detail.beitrag.status !== 'entwurf') {
            clearDraftId();
            setRedirectToStatusPath(`/beitrag/${recoverId}`);
            return;
          }
        }
        hydrate(detail);
      } catch (err) {
        if (!current()) return;
        if (recoverId && err instanceof ApiError && err.status === 404) {
          clearDraftId();
          return;
        }
        const message = err instanceof ApiError ? err.message : 'Beitrag konnte nicht geladen werden.';
        loadErrorRef.current = message;
        setLoadError(message);
      } finally {
        if (current()) setLoadingDraft(false);
      }
    },
    [hydrate],
  );

  useEffect(() => {
    let active = true;
    const recoverId = initialBeitragId ? null : optionsRef.current.persistDraft ? readDraftId() : null;
    const loadId = initialBeitragId ?? recoverId;
    if (!loadId) {
      setLoadingDraft(false);
      return () => {
        active = false;
      };
    }
    void performLoad(loadId, recoverId, () => active);
    return () => {
      active = false;
    };
  }, [initialBeitragId, performLoad]);

  const retryLoadDraft = useCallback(async (): Promise<void> => {
    const recoverId = initialBeitragId ? null : optionsRef.current.persistDraft ? readDraftId() : null;
    const loadId = initialBeitragId ?? recoverId;
    if (!loadId) {
      loadErrorRef.current = null;
      setLoadError(null);
      setLoadingDraft(false);
      return;
    }
    await performLoad(loadId, recoverId, () => true);
  }, [initialBeitragId, performLoad]);

  // --- ensureBeitrag (single flight) ---------------------------------------------------------------
  const ensureBeitrag = useCallback((): Promise<string> => {
    if (beitragIdRef.current) return Promise.resolve(beitragIdRef.current);
    if (loadErrorRef.current !== null) {
      // The stored draft failed to load: creating a new one would overwrite its id in localStorage.
      return Promise.reject(
        new Error('Entwurf konnte nicht geladen werden. Bitte erneut versuchen oder neu beginnen.'),
      );
    }
    if (ensurePromiseRef.current) return ensurePromiseRef.current;
    const p = (async () => {
      try {
        const current = payloadRef.current;
        const created = await createBeitrag({
          titel: current.titel,
          einreicherName: current.einreicherName,
          kontakt: current.kontakt || undefined,
          abspielVon: current.abspielVon,
          abspielBis: current.abspielBis,
        });
        const id = created.beitrag.id;
        beitragIdRef.current = id;
        setBeitragId(id);
        setBeitragStatus(created.beitrag.status);
        setLoadedBeitrag(created.beitrag);
        setAssets(created.assets);
        if (optionsRef.current.persistDraft) writeDraftId(id);
        return id;
      } finally {
        ensurePromiseRef.current = null;
      }
    })();
    ensurePromiseRef.current = p;
    return p;
  }, []);

  const reloadBeitrag = useCallback(async (idOverride?: string): Promise<Asset[]> => {
    const id = idOverride ?? beitragIdRef.current;
    if (!id) return [];
    const detail = await getBeitrag(id);
    // The draft was reset while loading: don't bring its assets back.
    if (!idOverride && beitragIdRef.current !== id) return detail.assets;
    // Only assets/status are merged: the locally edited timeline and form fields stay untouched.
    setAssets(detail.assets);
    setLoadedBeitrag(detail.beitrag);
    setBeitragStatus(detail.beitrag.status);
    return detail.assets;
  }, []);

  /** Full re-hydration from the server (discards local edits). */
  const reloadFromServer = useCallback(async (idOverride?: string): Promise<void> => {
    const id = idOverride ?? beitragIdRef.current;
    if (!id) return;
    const detail = await getBeitrag(id);
    hydrate(detail);
  }, [hydrate]);

  // --- serialized autosave -----------------------------------------------------------------------------
  const isDraftEditable = () => beitragStatusRef.current === null || beitragStatusRef.current === 'entwurf';

  const saveOnce = useCallback(async (): Promise<boolean> => {
    const id = beitragIdRef.current;
    if (!id || !isDraftEditable()) return true;
    const sent = payloadRef.current;
    const range = validateAbspielzeitraum(sent.abspielVon, sent.abspielBis);
    if (!range.valid) {
      setSaveStatus('error');
      setSaveError(range.error);
      return false;
    }
    saveSeqRef.current += 1;
    const seq = saveSeqRef.current;
    latestSeqRef.current = seq;
    setSaveStatus('saving');
    setSaveError(null);
    try {
      const body: UpdateBeitragRequest = { ...sent };
      await updateBeitrag(id, body);
      if (beitragIdRef.current !== id) return true; // draft was reset meanwhile
      if (payloadRef.current === sent) {
        isDirtyRef.current = false;
        setIsDirty(false);
        if (seq === latestSeqRef.current) setSaveStatus('saved');
      } else if (seq === latestSeqRef.current) {
        setSaveStatus('dirty');
      }
      return true;
    } catch (err) {
      if (beitragIdRef.current === id && seq === latestSeqRef.current) {
        setSaveStatus('error');
        setSaveError(err instanceof ApiError ? err.message : 'Entwurf konnte nicht gespeichert werden.');
      }
      return false;
    }
  }, []);

  const runSave = useCallback((): Promise<boolean> => {
    if (saveInFlightRef.current) {
      pendingSaveRef.current = true;
      return saveInFlightRef.current;
    }
    const p = (async () => {
      try {
        let ok = true;
        do {
          pendingSaveRef.current = false;
          ok = await saveOnce();
        } while (pendingSaveRef.current && ok);
        return ok;
      } finally {
        saveInFlightRef.current = null;
      }
    })();
    saveInFlightRef.current = p;
    return p;
  }, [saveOnce]);

  const waitForInFlightSave = useCallback(async () => {
    const inFlight = saveInFlightRef.current;
    if (inFlight) {
      try {
        await inFlight;
      } catch {
        /* handled in saveOnce */
      }
    }
  }, []);

  useEffect(() => {
    if (!autoSaveEnabled || !beitragId || !isDirty) return;
    if (beitragStatus !== null && beitragStatus !== 'entwurf') return;
    const timer = setTimeout(() => {
      autosaveTimerRef.current = null;
      void runSave();
    }, AUTOSAVE_DEBOUNCE_MS);
    autosaveTimerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (autosaveTimerRef.current === timer) autosaveTimerRef.current = null;
    };
    // `payload` retriggers the debounce on every content change (never playback time).
  }, [autoSaveEnabled, beitragId, isDirty, beitragStatus, payload, runSave]);

  const flushSave = useCallback(async (): Promise<boolean> => {
    cancelAutosaveTimer();
    let ok = true;
    if (saveInFlightRef.current) ok = await saveInFlightRef.current;
    if (isDirtyRef.current && beitragIdRef.current && isDraftEditable()) ok = await runSave();
    return ok;
  }, [cancelAutosaveTimer, runSave]);

  /** Fire-and-forget PATCH that survives page unload / SPA unmount. No-op when nothing needs saving. */
  const sendKeepaliveSave = useCallback((): void => {
    const id = beitragIdRef.current;
    if (!id || !isDirtyRef.current || hasActiveUploadsRef.current || !isDraftEditable()) return;
    const body = payloadRef.current;
    if (!validateAbspielzeitraum(body.abspielVon, body.abspielBis).valid) return;
    try {
      void fetch(`/api/beitraege/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        keepalive: true,
      }).catch(() => undefined);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (!autoSaveEnabled) return;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') sendKeepaliveSave();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', sendKeepaliveSave);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', sendKeepaliveSave);
    };
  }, [autoSaveEnabled, sendKeepaliveSave]);

  // Warn before closing/reloading while edits or uploads would be lost. The uploads flag is ref-only,
  // so the listener is registered once and evaluates the refs when it fires.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!(isDirtyRef.current || hasActiveUploadsRef.current) || !isDraftEditable()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  /** Drops unsaved edits without saving, e.g. after the Beitrag was withdrawn. */
  const discardLocalChanges = useCallback((): void => {
    cancelAutosaveTimer();
    pendingSaveRef.current = false;
    isDirtyRef.current = false;
    setIsDirty(false);
    setSaveStatus('idle');
    setSaveError(null);
  }, [cancelAutosaveTimer]);

  // Unmount (e.g. SPA navigation): drop the debounce timer but never lose the last edits.
  useEffect(
    () => () => {
      cancelAutosaveTimer();
      if (
        optionsRef.current.autoSaveEnabled &&
        beitragIdRef.current &&
        isDirtyRef.current &&
        !hasActiveUploadsRef.current
      ) {
        sendKeepaliveSave();
      }
    },
    [cancelAutosaveTimer, sendKeepaliveSave],
  );

  // --- assets ---------------------------------------------------------------------------------------------
  const toggleSelectAsset = useCallback((assetId: string) => {
    setSelectedAssetIds((prev) =>
      prev.includes(assetId) ? prev.filter((id) => id !== assetId) : [...prev, assetId],
    );
  }, []);

  const deleteAssetWithPrune = useCallback(
    async (assetId: string): Promise<boolean> => {
      const snapshot = {
        timeline: timelineRef.current,
        assets: assetsRef.current,
        selectedAssetIds: selectedAssetIdsRef.current,
        selectedClipIds: selectedClipIdsRef.current,
      };
      const pruned: Timeline = {
        ...snapshot.timeline,
        clips: snapshot.timeline.clips.filter((c) => c.assetId !== assetId),
      };
      const changed = pruned.clips.length !== snapshot.timeline.clips.length;
      const keptSelected = snapshot.selectedClipIds.filter((id) => pruned.clips.some((c) => c.id === id));

      setError(null);
      // Only when pruning: the changed payload re-arms the timer. Otherwise pending edits would never be saved.
      if (changed) {
        cancelAutosaveTimer();
        setTimelineRaw(pruned);
      }
      // Auch ohne Prune: bereits gelöschte Clips stehen in der History, Undo würde sie auf das gelöschte Asset zurückholen.
      clearTimelineHistory();
      if (keptSelected.length !== snapshot.selectedClipIds.length) setSelectedClipIds(keptSelected);

      const restore = (message: string) => {
        setTimelineRaw(snapshot.timeline);
        clearTimelineHistory();
        setAssets(snapshot.assets);
        setSelectedAssetIds(snapshot.selectedAssetIds);
        setSelectedClipIds(snapshot.selectedClipIds);
        setError(message);
      };

      const id = beitragIdRef.current;
      if (id) {
        await waitForInFlightSave();
        try {
          // Persist the pruned timeline first so the server never holds a clip for a deleted asset.
          await updateBeitrag(id, { timeline: pruned });
        } catch (err) {
          restore(err instanceof ApiError ? err.message : 'Datei konnte nicht gelöscht werden.');
          return false;
        }
        try {
          await deleteAsset(id, assetId);
        } catch (err) {
          restore(err instanceof ApiError ? err.message : 'Datei konnte nicht gelöscht werden.');
          return false;
        }
      }
      setAssets((prev) => prev.filter((a) => a.id !== assetId));
      setSelectedAssetIds((prev) => prev.filter((x) => x !== assetId));
      return true;
    },
    [cancelAutosaveTimer, clearTimelineHistory, waitForInFlightSave],
  );

  // --- explicit save / submit -------------------------------------------------------------------------------
  const checkAbspielzeitraum = useCallback((): boolean => {
    const current = payloadRef.current;
    const result = validateAbspielzeitraum(current.abspielVon, current.abspielBis);
    if (!result.valid) {
      setError(result.error);
      return false;
    }
    return true;
  }, []);

  const saveDraft = useCallback(
    async (opts: SaveDraftOptions = {}): Promise<boolean> => {
      setError(null);
      setNotice(null);
      setDraftStatusPath(null);
      if (!checkAbspielzeitraum()) return false;
      setBusy(true);
      try {
        cancelAutosaveTimer();
        await waitForInFlightSave();
        const id = await ensureBeitrag();
        const sent = payloadRef.current;
        const updated = await updateBeitrag(id, { ...sent });
        setAssets(updated.assets);
        setBeitragStatus(updated.beitrag.status);
        setLoadedBeitrag(updated.beitrag);
        if (payloadRef.current === sent) {
          setTimelineRaw(updated.beitrag.timeline);
          isDirtyRef.current = false;
          setIsDirty(false);
          setSaveStatus('saved');
          setSaveError(null);
        }
        setNotice(opts.notice ?? 'Entwurf gespeichert.');
        setDraftStatusPath(`/beitrag/${id}`);
        return true;
      } catch (err) {
        const message =
          err instanceof ApiError ? err.message : (opts.errorMessage ?? 'Entwurf konnte nicht gespeichert werden.');
        setError(message);
        // The autosave timer was cancelled above; keep the retry action usable.
        if (beitragIdRef.current) isDirtyRef.current = true;
        setSaveStatus('error');
        setSaveError(message);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [cancelAutosaveTimer, checkAbspielzeitraum, ensureBeitrag, waitForInFlightSave],
  );

  const validateSubmit = useCallback((): SubmitValidation => {
    const current = payloadRef.current;
    const fieldErrors: SubmitFieldErrors = {};
    if (!current.titel) fieldErrors.titel = 'Bitte gib einen Titel an.';
    if (!current.einreicherName) fieldErrors.einreicherName = 'Bitte gib deinen Namen an.';
    if (current.timeline.clips.length === 0) {
      fieldErrors.timeline = 'Bitte füge mindestens einen Clip in die Timeline ein.';
    }
    const range = validateAbspielzeitraum(current.abspielVon, current.abspielBis);
    if (!range.valid) fieldErrors.abspielzeitraum = range.error;
    const firstMessage =
      fieldErrors.titel ?? fieldErrors.einreicherName ?? fieldErrors.timeline ?? fieldErrors.abspielzeitraum;
    return { valid: firstMessage === undefined, fieldErrors, firstMessage };
  }, []);

  const submit = useCallback(
    async (opts: { hasActiveUploads?: boolean } = {}): Promise<SubmitResult> => {
      setError(null);
      setNotice(null);
      setDraftStatusPath(null);
      if (opts.hasActiveUploads || hasActiveUploadsRef.current) {
        const message = 'Bitte warte, bis alle Uploads abgeschlossen sind.';
        setError(message);
        return { ok: false, fieldErrors: {}, message };
      }
      if (saveInFlightRef.current) {
        // Let the running autosave finish, then validate and submit the latest state.
        setBusy(true);
        await waitForInFlightSave();
      }
      const validation = validateSubmit();
      if (!validation.valid) {
        setBusy(false);
        setError(validation.firstMessage ?? null);
        return { ok: false, fieldErrors: validation.fieldErrors, message: validation.firstMessage };
      }

      setBusy(true);
      try {
        cancelAutosaveTimer();
        await waitForInFlightSave();
        const id = await ensureBeitrag();
        const sent = payloadRef.current;
        await updateBeitrag(id, { ...sent });
        if (payloadRef.current === sent) {
          isDirtyRef.current = false;
          setIsDirty(false);
          setSaveStatus('saved');
          setSaveError(null);
        }
        const submitted = await einreichen(id);
        // Also from the status page: a submitted draft must not be recovered on the upload page.
        if (readDraftId() === id) clearDraftId();
        setBeitragStatus(submitted.beitrag.status);
        setLoadedBeitrag(submitted.beitrag);
        setAssets(submitted.assets);
        isDirtyRef.current = false;
        setIsDirty(false);
        setSaveStatus('idle');
        return { ok: true, id: submitted.beitrag.id };
      } catch (err) {
        const message = err instanceof ApiError ? err.message : 'Einreichen fehlgeschlagen.';
        setError(message);
        if (isDirtyRef.current) {
          setSaveStatus('error');
          setSaveError(message);
        }
        return { ok: false, fieldErrors: {}, message };
      } finally {
        setBusy(false);
      }
    },
    [cancelAutosaveTimer, ensureBeitrag, validateSubmit, waitForInFlightSave],
  );

  /** Clears the stored draft id and returns every piece of draft state to empty. */
  const resetLocalState = useCallback((): void => {
    loadSeqRef.current += 1;
    clearDraftId();
    saveSeqRef.current += 1;
    latestSeqRef.current = saveSeqRef.current;
    pendingSaveRef.current = false;
    ensurePromiseRef.current = null;
    beitragIdRef.current = null;
    isDirtyRef.current = false;
    setBeitragId(null);
    setBeitragStatus(null);
    setLoadedBeitrag(null);
    setTitelRaw('');
    setEinreicherNameRaw('');
    setKontaktRaw('');
    setAbspielVonRaw('');
    setAbspielBisRaw('');
    setAssets([]);
    setSelectedAssetIds([]);
    setTimelineRaw(EMPTY_TIMELINE);
    clearTimelineHistory();
    setSelectedClipId(null);
    setInspectorConflict(null);
    setError(null);
    setNotice(null);
    setDraftStatusPath(null);
    setIsDirty(false);
    setSaveStatus('idle');
    setSaveError(null);
    setLoadError(null);
    loadErrorRef.current = null;
    setLoadingDraft(false);
  }, [clearTimelineHistory]);

  const startFreshDraft = useCallback((): void => {
    cancelAutosaveTimer();
    resetLocalState();
  }, [cancelAutosaveTimer, resetLocalState]);

  const resetDraft = useCallback(async (): Promise<void> => {
    cancelAutosaveTimer();
    await waitForInFlightSave();
    const id = beitragIdRef.current;
    if (id) {
      try {
        // Only ever delete a draft: it may have been submitted in another tab (409, stays on the server).
        await zurueckziehen(id, 'entwurf');
      } catch {
        /* server cleanup removes orphaned drafts; local reset must still succeed */
      }
    }
    resetLocalState();
  }, [cancelAutosaveTimer, resetLocalState, waitForInFlightSave]);

  return {
    bezelPx,
    settingsReady,
    beitragId,
    beitragIdRef,
    beitragStatus,
    loadedBeitrag,
    loadingDraft,
    loadError,
    retryLoadDraft,
    startFreshDraft,
    redirectToStatusPath,

    titel,
    einreicherName,
    kontakt,
    abspielVon,
    abspielBis,
    setTitel,
    setEinreicherName,
    setKontakt,
    setAbspielVon,
    setAbspielBis,

    assets,
    setAssets,
    selectedAssetIds,
    setSelectedAssetIds,
    toggleSelectAsset,
    timeline,
    setTimeline,
    undo,
    redo,
    canUndo,
    canRedo,
    selectedClipId,
    setSelectedClipId,
    selectedClipIds,
    setSelectedClipIds,
    inspectorConflict,
    setInspectorConflict,

    busy,
    error,
    setError,
    notice,
    setNotice,
    draftStatusPath,

    saveStatus,
    saveError,
    isDirty,
    markDirty,
    setHasActiveUploads,

    ensureBeitrag,
    reloadBeitrag,
    reloadFromServer,
    deleteAssetWithPrune,
    saveDraft,
    flushSave,
    discardLocalChanges,
    validateSubmit,
    submit,
    resetDraft,
  };
}

export type StudioController = ReturnType<typeof useStudioController>;
