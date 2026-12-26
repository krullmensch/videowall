import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  DEFAULT_BEZEL_PX,
  validateAbspielzeitraum,
  type AdminCleanupResult,
  type AdminDashboardResponse,
  type Beitrag,
  type MonitorRotation,
  type UpdateEinstellungenRequest,
} from '@videowand/shared';
import {
  ApiError,
  ablehnen,
  adminDeleteBeitrag,
  adminLogout,
  adminMe,
  adminUpdateBeitrag,
  archivExport,
  archivieren,
  freigeben,
  getDashboard,
  neuRendernAlle,
  playNow,
  putQueue,
  removeFromQueue,
  runAdminArchiveCleanup,
  runAdminCleanup,
  setKalibrierung,
  sofortRendern,
  updateAdminEinstellungen,
  wiederherstellen,
} from '../api/client';
import {
  OAUTH_ERROR_FALLBACK,
  OAUTH_ERROR_MESSAGES,
  formatBytes,
  formatCleanupSummary,
  sameWochentage,
  type Tab,
} from '../lib/adminFormat';
import { subscribeSse } from '../lib/sse';
import { showToast } from '../components/ui/Toaster';

type Rotations = [MonitorRotation, MonitorRotation, MonitorRotation];
type DateEdit = { id: string; von: string; bis: string; wochentage: number[] | null };

const POLL_INTERVAL_MS = 5_000;
/** Mit verbundenem Ereignisstrom ist Polling nur noch Sicherheitsnetz. */
const SSE_POLL_INTERVAL_MS = 15_000;
const SSE_COALESCE_MS = 150;

/** Übernimmt unveränderte Eingang-Einträge als dasselbe Objekt, damit eine offene Vorschau nicht neu lädt. */
function keepEingangRefs(prev: AdminDashboardResponse | null, next: AdminDashboardResponse): AdminDashboardResponse {
  if (!prev) return next;
  const prevById = new Map(prev.eingang.map((e) => [e.beitrag.id, e]));
  return {
    ...next,
    eingang: next.eingang.map((entry) => {
      const old = prevById.get(entry.beitrag.id);
      return old && JSON.stringify(old) === JSON.stringify(entry) ? old : entry;
    }),
  };
}

/**
 * Zustand und Aktionen der Admin-Verwaltung (Auth, Dashboard-Laden, Polling, Entwürfe, Dialoge).
 * Wird von der Desktop- und der Mobile-Ansicht gemeinsam genutzt.
 */
export function useAdminDashboardController() {
  const [authState, setAuthState] = useState<'checking' | 'unauthenticated' | 'authenticated'>('checking');
  const [dashboard, setDashboard] = useState<AdminDashboardResponse | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => (searchParams.get('tab') === 'instagram' ? 'instagram' : 'uebersicht'));
  const [selectedEingangId, setSelectedEingangId] = useState<string | null>(null);
  /** Die Vorschau im Eingang ist offen, solange es etwas zu prüfen gibt. */
  const [eingangPreviewOpen, setEingangPreviewOpen] = useState(true);
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
  const [mobileSorting, setMobileSorting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Beitrag | null>(null);
  const [reordering, setReordering] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  /** true, solange gezogen oder eine optimistische Reihenfolge gespeichert wird. */
  const reorderingRef = useRef(false);
  const pendingReloadRef = useRef(false);
  /** Zählt aufgeschobene Neuladungen: Nur ein danach gestarteter Abruf erledigt sie. */
  const deferredReloadsRef = useRef(0);
  /** true, solange ein Neuladen aufgeschoben ist und die Ansicht daher veraltet sein kann. */
  const [pendingDashboardUpdate, setPendingDashboardUpdate] = useState(false);
  const blockedRef = useRef(false);
  /** Ziehen und optimistisches Umsortieren entwerten Antworten, die davor angefragt wurden. */
  const epochRef = useRef(0);
  /** Höchstens ein Abruf läuft, höchstens einer wartet dahinter. */
  const inFlightRef = useRef<Promise<void> | null>(null);
  const queuedReloadRef = useRef<Promise<void> | null>(null);
  const queuedSilentRef = useRef(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [instagramRefreshToken, setInstagramRefreshToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cleanupResult, setCleanupResult] = useState<AdminCleanupResult | null>(null);
  const [confirmArchiveCleanupOpen, setConfirmArchiveCleanupOpen] = useState(false);
  // Ungespeicherter Entwurf des Abspielzeitraums im Eingang; Hintergrund-Polling darf ihn nicht überschreiben.
  const [eingangDatesDraft, setEingangDatesDraft] = useState<DateEdit | null>(null);
  // Inline-Editor für den Abspielzeitraum unter „Aktiv“ und „Inaktiv“.
  const [editingDateItem, setEditingDateItem] = useState<DateEdit | null>(null);
  const oauthHandled = useRef(false);
  const settingsDirtyRef = useRef(false);

  const [bezelPx, setBezelPx] = useState(DEFAULT_BEZEL_PX);
  const [fps, setFps] = useState(30);
  // Stand, von dem die beiden Entwürfe ausgehen. Nur eine echte Änderung daran wird gespeichert: Während
  // eines Entwurfs kann der Server neuere Werte haben, und ein alter Wert würde alles neu rendern lassen.
  const [baseBezelPx, setBaseBezelPx] = useState(DEFAULT_BEZEL_PX);
  const [baseFps, setBaseFps] = useState(30);
  const bezelChanged = Number(bezelPx) !== baseBezelPx;
  const fpsChanged = Number(fps) !== baseFps;
  const [notfallId, setNotfallId] = useState<string>('');
  const [renderStart, setRenderStart] = useState('01:00');
  const [renderEnde, setRenderEnde] = useState('06:00');
  const [archivZiel, setArchivZiel] = useState('');
  const [rotations, setRotations] = useState<Rotations>(['cw', 'cw', 'cw']);

  const syncSettings = useCallback((data: AdminDashboardResponse) => {
    const e = data.einstellungen;
    setBezelPx(e.bezelPx);
    setBaseBezelPx(e.bezelPx);
    setFps(e.fps);
    setBaseFps(e.fps);
    setNotfallId(e.notfallBeitragId ?? '');
    setRenderStart(e.renderFensterStart);
    setRenderEnde(e.renderFensterEnde);
    setArchivZiel(e.archivZiel);
    setRotations([...e.drehungProMonitor] as Rotations);
  }, []);

  const fetchDashboard = useCallback(async (silent: boolean) => {
    const epoch = epochRef.current;
    const deferred = deferredReloadsRef.current;
    try {
      const data = await getDashboard();
      if (epoch !== epochRef.current) return;
      setDashboard((prev) => keepEingangRefs(prev, data));
      if (deferred === deferredReloadsRef.current) setPendingDashboardUpdate(false);
      if (!settingsDirtyRef.current) {
        syncSettings(data);
      }
      // Hintergrund-Polling darf Fehlermeldungen von Aktionen nicht wegwischen.
      if (!silent) setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthState('unauthenticated');
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Dashboard konnte nicht geladen werden.');
    }
  }, [syncSettings]);

  /** Löst auf, sobald ein nach diesem Aufruf gestarteter Abruf angewendet wurde. */
  const loadDashboard = useCallback(
    (opts?: { silent?: boolean }): Promise<void> => {
      const start = (silent: boolean) => {
        const run: Promise<void> = fetchDashboard(silent).finally(() => {
          if (inFlightRef.current === run) inFlightRef.current = null;
        });
        inFlightRef.current = run;
        return run;
      };
      const silent = opts?.silent === true;
      const running = inFlightRef.current;
      if (!running && !queuedReloadRef.current) return start(silent);
      queuedSilentRef.current &&= silent;
      queuedReloadRef.current ??= running!.then(() => {
        queuedReloadRef.current = null;
        const next = queuedSilentRef.current;
        queuedSilentRef.current = true;
        return start(next);
      });
      return queuedReloadRef.current;
    },
    [fetchDashboard],
  );

  useEffect(() => {
    let active = true;
    adminMe()
      .then((res) => {
        if (!active) return;
        if (res.authenticated) {
          setAuthState('authenticated');
          void loadDashboard();
        } else {
          setAuthState('unauthenticated');
        }
      })
      .catch(() => {
        if (active) setAuthState('unauthenticated');
      });
    return () => {
      active = false;
    };
  }, [loadDashboard]);

  useEffect(() => {
    if (authState !== 'authenticated' || oauthHandled.current) return;
    const oauth = searchParams.get('oauth');
    if (!oauth) return;
    oauthHandled.current = true;
    setTab('instagram');
    if (oauth === 'ok') {
      setError(null);
      setNotice('Instagram-Kanal erfolgreich verbunden.');
    } else if (oauth === 'error') {
      const reason = searchParams.get('reason') ?? '';
      setNotice(null);
      setError(OAUTH_ERROR_MESSAGES[reason] ?? OAUTH_ERROR_FALLBACK);
    }
    setSearchParams({}, { replace: true });
  }, [authState, searchParams, setSearchParams]);

  const eingangCount = dashboard?.eingang.length ?? 0;
  // Die Desktop-Vorschau blockiert nicht: Unveränderte Einträge behalten beim Neuladen ihre Referenz.
  const reloadBlocked = mobilePreviewOpen || mobileSorting;
  blockedRef.current = reloadBlocked;

  // Leerer Eingang schließt die Vorschau, neue Einreichungen öffnen sie wieder.
  const hasEingang = dashboard ? eingangCount > 0 : null;
  useEffect(() => {
    if (hasEingang !== null) setEingangPreviewOpen(hasEingang);
  }, [hasEingang]);

  /** Lädt still neu – oder merkt es vor, solange Vorschau, Sortiermodus oder Ziehen aktiv sind. */
  const reloadWhenIdle = useCallback(() => {
    if (blockedRef.current || reorderingRef.current) {
      pendingReloadRef.current = true;
      deferredReloadsRef.current += 1;
      setPendingDashboardUpdate(true);
      return;
    }
    pendingReloadRef.current = false;
    void loadDashboard({ silent: true });
  }, [loadDashboard]);

  useEffect(() => {
    if (pendingReloadRef.current) reloadWhenIdle();
  }, [reloadBlocked, reordering, reloadWhenIdle]);

  useEffect(() => {
    if (authState !== 'authenticated') return;
    let dashboardTimer: ReturnType<typeof setTimeout> | undefined;
    let instagramTimer: ReturnType<typeof setTimeout> | undefined;
    const queueDashboard = () => {
      dashboardTimer ??= setTimeout(() => {
        dashboardTimer = undefined;
        reloadWhenIdle();
      }, SSE_COALESCE_MS);
    };
    const queueInstagram = () => {
      instagramTimer ??= setTimeout(() => {
        instagramTimer = undefined;
        setInstagramRefreshToken((n) => n + 1);
      }, SSE_COALESCE_MS);
    };
    const unsubscribe = subscribeSse('/api/admin/events', {
      onStatusChange: setSseConnected,
      // Beim Verbinden alles nachholen, was ohne Strom verpasst wurde.
      onOpen: () => {
        queueDashboard();
        queueInstagram();
      },
      onEvent: (event) => {
        let scope: unknown;
        try {
          scope = (JSON.parse(event.data) as { scope?: unknown }).scope;
        } catch {
          return;
        }
        if (scope === 'dashboard' || scope === 'all') queueDashboard();
        if (scope === 'instagram' || scope === 'all') queueInstagram();
      },
    });
    return () => {
      clearTimeout(dashboardTimer);
      clearTimeout(instagramTimer);
      unsubscribe();
    };
  }, [authState, reloadWhenIdle]);

  const previousTab = useRef(tab);
  useEffect(() => {
    if (previousTab.current === tab) return;
    previousTab.current = tab;
    if (authState !== 'authenticated' || !dashboard) return;
    if (tab === 'uebersicht' || tab === 'kalender' || tab === 'archiv') reloadWhenIdle();
  }, [tab, authState, dashboard, reloadWhenIdle]);

  useEffect(() => {
    if (authState !== 'authenticated') return;
    // Kein Polling, solange eine Vorschau offen ist oder mobil umsortiert wird:
    // sonst bekäme der Editor / die Liste alle 5 s neue Props.
    if ((tab !== 'uebersicht' && tab !== 'kalender') || reloadBlocked) return;
    const timer = setInterval(() => {
      // Im Hintergrund-Tab nicht pollen (spart Akku und Traffic).
      if (typeof document !== 'undefined' && document.hidden === true) return;
      if (reorderingRef.current) return;
      void loadDashboard({ silent: true });
    }, sseConnected ? SSE_POLL_INTERVAL_MS : POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [authState, tab, reloadBlocked, sseConnected, loadDashboard]);

  // Ersten Eingang automatisch selektieren, falls aktuell keiner gültig ausgewählt ist
  useEffect(() => {
    if (!dashboard) return;
    if (dashboard.eingang.length === 0) {
      setSelectedEingangId(null);
      return;
    }
    if (!selectedEingangId || !dashboard.eingang.some((e) => e.beitrag.id === selectedEingangId)) {
      setSelectedEingangId(dashboard.eingang[0].beitrag.id);
    }
  }, [dashboard, selectedEingangId]);

  // Entwurf verwerfen, sobald er mit dem gespeicherten Stand übereinstimmt (z. B. nach dem Speichern)
  // oder der Eingang nicht mehr existiert.
  useEffect(() => {
    if (!eingangDatesDraft || !dashboard) return;
    const entry = dashboard.eingang.find((e) => e.beitrag.id === eingangDatesDraft.id);
    if (
      !entry ||
      (eingangDatesDraft.von === (entry.beitrag.abspielVon ?? '') &&
        eingangDatesDraft.bis === (entry.beitrag.abspielBis ?? '') &&
        sameWochentage(eingangDatesDraft.wochentage, entry.beitrag.abspielWochentage))
    ) {
      setEingangDatesDraft(null);
    }
  }, [dashboard, eingangDatesDraft]);

  /** Führt eine API-Aktion aus, lädt das Dashboard neu und meldet Erfolg (`true`) oder Fehler (`false`). */
  const runAction = async <T>(
    fn: () => Promise<T>,
    okMessage?: string | ((result: T) => string),
  ): Promise<boolean> => {
    let ok = false;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await fn();
      await loadDashboard();
      if (okMessage) {
        setNotice(typeof okMessage === 'function' ? okMessage(result) : okMessage);
      }
      ok = true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Aktion fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
    return ok;
  };

  /** Titel eines Beitrags für Erfolgsmeldungen (aus dem zuletzt geladenen Dashboard). */
  const titleOf = (id: string): string => {
    if (!dashboard) return 'Beitrag';
    const found =
      dashboard.eingang.find((e) => e.beitrag.id === id)?.beitrag ??
      dashboard.queue.find((q) => q.beitrag.id === id)?.beitrag ??
      dashboard.renderListe.find((b) => b.id === id) ??
      dashboard.archivierte.find((b) => b.id === id) ??
      dashboard.abgelehnte.find((b) => b.id === id);
    return found?.titel ?? 'Beitrag';
  };

  const markSettingsDirty = () => {
    settingsDirtyRef.current = true;
  };

  const setReorderingActive = (active: boolean) => {
    reorderingRef.current = active;
    setReordering(active);
  };

  /** Während des Ziehens nicht neu laden; auch bereits laufende Antworten verfallen. */
  const setQueueDragging = (dragging: boolean) => {
    if (dragging) {
      epochRef.current += 1;
      pendingReloadRef.current = true;
    }
    setReorderingActive(dragging);
  };

  /** Zeigt `next` sofort als „Aktiv“, speichert mit `save` und rollt bei einem Fehler zurück. */
  const saveQueueOptimistically = async (
    next: AdminDashboardResponse['queue'],
    save: () => Promise<unknown>,
    okMessage: string,
  ): Promise<boolean> => {
    if (!dashboard) return false;
    const previous = dashboard.queue;
    setReorderingActive(true);
    epochRef.current += 1;
    setDashboard((cur) => (cur ? { ...cur, queue: next } : cur));
    setBusy(true);
    setError(null);
    setNotice(null);
    let ok = false;
    try {
      await save();
      // Der folgende Abruf deckt alles bis hierher Vorgemerkte ab.
      pendingReloadRef.current = false;
      await loadDashboard({ silent: true });
      setNotice(okMessage);
      ok = true;
    } catch (err) {
      epochRef.current += 1;
      pendingReloadRef.current = true;
      setDashboard((cur) => (cur ? { ...cur, queue: previous } : cur));
      setError(err instanceof ApiError ? err.message : 'Aktion fehlgeschlagen.');
    } finally {
      setReorderingActive(false);
      setBusy(false);
    }
    return ok;
  };

  /** Sortiert die aktiven Beiträge sofort um und speichert in EINEM `putQueue`; bei Fehler zurück. */
  /** `knownIds`: Stand, auf dem die neue Reihenfolge beruht (Standard: die geladene Reihenfolge). */
  const handleReorderIds = async (
    orderedIds: string[],
    knownIds?: string[],
    okMessage = 'Reihenfolge gespeichert.',
  ): Promise<boolean> => {
    if (!dashboard) return false;
    const previous = dashboard.queue;
    // Aus `renderListe` kommt, wer gerade erst aktiviert wird; so steht er schon beim Speichern am Platz.
    const byId = new Map([
      ...dashboard.renderListe.map((beitrag) => [beitrag.id, beitrag] as const),
      ...previous.map((q) => [q.beitrag.id, q.beitrag] as const),
    ]);
    const next = orderedIds.flatMap((id) => byId.get(id) ?? []).map((beitrag, position) => ({ position, beitrag }));
    return saveQueueOptimistically(
      next,
      () => putQueue(orderedIds, knownIds ?? previous.map((q) => q.beitrag.id)),
      okMessage,
    );
  };

  /** Aktivieren durch Ziehen: `orderedIds` ist die neue Reihenfolge samt `id`. */
  const handleActivateAt = (id: string, orderedIds: string[]) =>
    handleReorderIds(orderedIds, undefined, `„${titleOf(id)}“ aktiviert.`);

  const handleReorder = async (fromIdx: number, toIdx: number): Promise<boolean> => {
    if (!dashboard || fromIdx === toIdx || toIdx < 0 || toIdx >= dashboard.queue.length) return false;
    const ids = dashboard.queue.map((q) => q.beitrag.id);
    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved);
    return handleReorderIds(ids);
  };

  /** Sortiermodus (mobil): übernimmt die komplett neu sortierte Reihenfolge. */
  const handleReorderBatch = handleReorderIds;

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    const payload: UpdateEinstellungenRequest = {
      notfallBeitragId: notfallId || null,
      renderFensterStart: renderStart,
      renderFensterEnde: renderEnde,
      archivZiel,
      drehungProMonitor: rotations,
      ...(bezelChanged ? { bezelPx: Number(bezelPx) } : {}),
      ...(fpsChanged ? { fps: Number(fps) } : {}),
    };
    await runAction(async () => {
      await updateAdminEinstellungen(payload);
      settingsDirtyRef.current = false;
    }, 'Einstellungen gespeichert.');
  };

  /**
   * Speichert nur einzelne Einstellungen. Der Patch wird ausschließlich auf den gespeicherten
   * Serverstand gelegt – ungespeicherte lokale Entwürfe (z. B. `fps`) fließen nie mit ein.
   * `bezelPx` wird nur gesendet, wenn es im Patch steht.
   *
   * `complete`: Der Patch enthält alle Änderungen des Entwurfs. Dann wird nur er gesendet, und das
   * Neuladen übernimmt danach den Serverstand.
   */
  const handleSavePartialSettings = async (
    patch: Partial<UpdateEinstellungenRequest>,
    successMsg = 'Einstellungen gespeichert.',
    { complete = false }: { complete?: boolean } = {},
  ): Promise<boolean> => {
    if (!dashboard) return false;
    const saved = dashboard.einstellungen;
    const payload: UpdateEinstellungenRequest = complete ? patch : {
      fps: saved.fps,
      notfallBeitragId: saved.notfallBeitragId,
      renderFensterStart: saved.renderFensterStart,
      renderFensterEnde: saved.renderFensterEnde,
      archivZiel: saved.archivZiel,
      drehungProMonitor: saved.drehungProMonitor,
      ...patch,
    };
    return runAction(async () => {
      await updateAdminEinstellungen(payload);
      if (complete) settingsDirtyRef.current = false;
      // Gespeicherte Felder im lokalen Entwurf nachziehen. Das Dirty-Flag bleibt bestehen, damit
      // das anschließende Neuladen andere, noch ungespeicherte Entwurfsfelder nicht überschreibt.
      if (patch.bezelPx !== undefined) {
        setBezelPx(patch.bezelPx);
        setBaseBezelPx(patch.bezelPx);
      }
      if (patch.fps !== undefined) {
        setFps(patch.fps);
        setBaseFps(patch.fps);
      }
      if (patch.notfallBeitragId !== undefined) setNotfallId(patch.notfallBeitragId ?? '');
      if (patch.renderFensterStart !== undefined) setRenderStart(patch.renderFensterStart);
      if (patch.renderFensterEnde !== undefined) setRenderEnde(patch.renderFensterEnde);
      if (patch.archivZiel !== undefined) setArchivZiel(patch.archivZiel);
      if (patch.drehungProMonitor !== undefined) setRotations([...patch.drehungProMonitor] as Rotations);
    }, successMsg);
  };

  /** Verwirft alle ungespeicherten Einstellungen zugunsten des geladenen Serverstands. */
  const handleDiscardSettings = () => {
    settingsDirtyRef.current = false;
    if (dashboard) syncSettings(dashboard);
  };

  /** Gibt frei und speichert dabei einen noch ungespeicherten Abspielzeitraum aus dem Eingang mit. */
  const handleApprove = async (id: string, reviewedUpdatedAt?: string): Promise<boolean> => {
    const beitrag = dashboard?.eingang.find((e) => e.beitrag.id === id)?.beitrag;
    const expectedUpdatedAt = reviewedUpdatedAt ?? beitrag?.aktualisiertAm;
    const draft = eingangDatesDraft?.id === id ? eingangDatesDraft : null;
    const weekdaysChanged = draft !== null && !sameWochentage(draft.wochentage, beitrag?.abspielWochentage);
    const datesChanged =
      draft !== null &&
      (weekdaysChanged || draft.von !== (beitrag?.abspielVon ?? '') || draft.bis !== (beitrag?.abspielBis ?? ''));
    if (datesChanged) {
      const range = validateAbspielzeitraum(draft.von || null, draft.bis || null);
      if (!range.valid) {
        setNotice(null);
        setError(range.error);
        return false;
      }
    }
    const ok = await runAction(async () => {
      try {
        await freigeben(
          id,
          datesChanged
            ? {
                expectedUpdatedAt,
                abspielVon: draft.von || null,
                abspielBis: draft.bis || null,
                ...(weekdaysChanged ? { abspielWochentage: draft.wochentage } : {}),
              }
            : expectedUpdatedAt,
        );
      } catch (err) {
        // Geändert seit dem Laden: den aktuellen Stand zeigen; die Meldung bleibt stehen.
        if (err instanceof ApiError && err.status === 409) void loadDashboard({ silent: true });
        throw err;
      }
    }, `„${titleOf(id)}“ freigegeben.`);
    if (ok) setEingangDatesDraft((cur) => (cur?.id === id ? null : cur));
    return ok;
  };
  const handleRestore = (id: string): Promise<boolean> =>
    runAction(() => wiederherstellen(id), `„${titleOf(id)}“ wieder in den Eingang verschoben.`);
  /**
   * Meldet den Erfolg als Toast mit „Rückgängig“ statt über `notice`.
   * `expectedUpdatedAt` ist der geprüfte Stand (`aktualisiertAm`). Er kommt immer vom Aufrufer: Im Dashboard
   * kann der Beitrag schon fehlen, und ohne ihn lehnt der Server auch bereits freigegebene Beiträge ab.
   */
  const handleReject = async (
    id: string,
    grund: string | null | undefined,
    expectedUpdatedAt: string,
  ): Promise<boolean> => {
    const titel = titleOf(id);
    const ok = await runAction(async () => {
      try {
        await ablehnen(id, grund, expectedUpdatedAt);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) void loadDashboard({ silent: true });
        throw err;
      }
    });
    if (ok) {
      showToast({
        id: `admin-rejected-${id}`,
        title: `„${titel}“ abgelehnt.`,
        durationMs: 8000,
        actions: [{ label: 'Rückgängig', onClick: () => void handleRestore(id) }],
      });
    }
    return ok;
  };
  const handlePlayNow = (id: string) =>
    runAction(() => playNow(id), `„${titleOf(id)}“ wird sofort abgespielt.`);
  const handleSofortRendern = (id: string) =>
    runAction(() => sofortRendern(id), `„${titleOf(id)}“ für sofortiges Rendern vorgemerkt.`);
  const deactivatedMessage = (id: string) => {
    const fertig = dashboard?.queue.find((q) => q.beitrag.id === id)?.beitrag.renderStatus === 'fertig';
    // Nach jedem Rendern nimmt der Server den Beitrag von selbst wieder auf.
    return `„${titleOf(id)}“ deaktiviert.${fertig ? '' : ' Nach dem Rendern wird er automatisch wieder aktiv.'}`;
  };
  const handleRemoveFromQueue = (id: string) => runAction(() => removeFromQueue(id), deactivatedMessage(id));
  /** Deaktivieren durch Ziehen: nimmt die Zeile sofort heraus, damit sie nicht zurückspringt. */
  const handleDragDeactivate = async (id: string): Promise<boolean> => {
    if (!dashboard) return false;
    const next = dashboard.queue.filter((q) => q.beitrag.id !== id).map((q, position) => ({ ...q, position }));
    return saveQueueOptimistically(next, () => removeFromQueue(id), deactivatedMessage(id));
  };
  const handleAddToQueue = (id: string) => {
    const currentIds = dashboard?.queue.map((q) => q.beitrag.id) ?? [];
    return runAction(() => putQueue([...currentIds, id]), `„${titleOf(id)}“ aktiviert.`);
  };
  const handleArchive = (id: string) => runAction(() => archivieren(id), `„${titleOf(id)}“ archiviert.`);
  /** `titel` optional, falls der Beitrag schon nicht mehr im geladenen Dashboard steht (z. B. Lösch-Dialog). */
  const handleDeleteBeitrag = (id: string, titel?: string) =>
    runAction(() => adminDeleteBeitrag(id), `„${titel ?? titleOf(id)}“ gelöscht.`);
  /** `wochentage`: `undefined` or unchanged leaves the stored weekdays alone, `null` removes the restriction. */
  const handleSaveBeitragDates = (id: string, von: string | null, bis: string | null, wochentage?: number[] | null) => {
    const stored =
      dashboard?.eingang.find((e) => e.beitrag.id === id)?.beitrag ??
      dashboard?.queue.find((q) => q.beitrag.id === id)?.beitrag ??
      dashboard?.renderListe.find((b) => b.id === id);
    const weekdaysChanged = wochentage !== undefined && !sameWochentage(wochentage, stored?.abspielWochentage);
    return runAction(async () => {
      await adminUpdateBeitrag(id, {
        abspielVon: von,
        abspielBis: bis,
        ...(weekdaysChanged ? { abspielWochentage: wochentage } : {}),
      });
      setEditingDateItem((cur) => (cur?.id === id ? null : cur));
    }, 'Abspielzeitraum gespeichert.');
  };
  const handleToggleCalibration = (active: boolean) =>
    runAction(
      () => setKalibrierung(active),
      active ? 'Testbild auf der Wand aktiviert.' : 'Testbild beendet.',
    );
  const handleRerenderAll = () =>
    runAction(
      () => neuRendernAlle(),
      (res) => `${res.count} ${res.count === 1 ? 'Beitrag' : 'Beiträge'} zum erneuten Rendern eingeplant.`,
    );
  const handleExportNoVideo = (id: string) =>
    runAction(() => archivExport(id, { ohneVideo: true }), `„${titleOf(id)}“ ohne Video exportiert.`);
  const handleRetryExport = (id: string) =>
    runAction(() => archivExport(id), `Archiv-Export für „${titleOf(id)}“ gestartet.`);
  const handleCleanupNow = () =>
    runAction(async () => {
      const res = await runAdminCleanup();
      setCleanupResult(res);
      return res;
    }, formatCleanupSummary);
  const handlePurgeArchiv = () =>
    runAction(
      () => runAdminArchiveCleanup(),
      (res) =>
        `Aufgeräumt: ${res.deletedArchived} archivierte und ${res.deletedRejected} abgelehnte Beiträge gelöscht (${res.deletedFiles} Dateien, ${formatBytes(res.freedBytes)} freigegeben).`,
    );

  const handleRefresh = async (): Promise<void> => {
    // Nur dieser ausdrückliche Klick lädt Vorschaubild und gescheitertes Video neu.
    setRefreshKey((k) => k + 1);
    const loading = loadDashboard();
    if (tab === 'instagram') setInstagramRefreshToken((n) => n + 1);
    await loading;
  };

  const handleLogout = async (): Promise<void> => {
    await adminLogout().catch(() => {});
    settingsDirtyRef.current = false;
    setDashboard(null);
    setAuthState('unauthenticated');
  };

  const handleLoggedIn = () => {
    setAuthState('authenticated');
    void loadDashboard();
  };

  /** The settings form differs from what is saved. */
  const settingsDirty = (() => {
    if (!dashboard) return false;
    const saved = dashboard.einstellungen;
    return (
      bezelChanged ||
      fpsChanged ||
      (notfallId || null) !== (saved.notfallBeitragId ?? null) ||
      renderStart !== saved.renderFensterStart ||
      renderEnde !== saved.renderFensterEnde ||
      archivZiel !== saved.archivZiel ||
      rotations.some((r, i) => r !== saved.drehungProMonitor[i])
    );
  })();

  return {
    // Auth & Daten
    authState,
    dashboard,
    refreshKey,
    loadDashboard,
    handleLoggedIn,
    handleLogout,
    handleRefresh,
    pendingDashboardUpdate,
    // Navigation & Auswahl
    tab,
    setTab,
    selectedEingangId,
    setSelectedEingangId,
    eingangPreviewOpen,
    setEingangPreviewOpen,
    mobilePreviewOpen,
    setMobilePreviewOpen,
    mobileSorting,
    setMobileSorting,
    // Rückmeldungen
    busy,
    setBusy,
    error,
    setError,
    notice,
    setNotice,
    cleanupResult,
    instagramRefreshToken,
    sseConnected,
    // Dialoge
    deleteTarget,
    setDeleteTarget,
    confirmArchiveCleanupOpen,
    setConfirmArchiveCleanupOpen,
    // Drag & Drop / Entwürfe
    setQueueDragging,
    eingangDatesDraft,
    setEingangDatesDraft,
    editingDateItem,
    setEditingDateItem,
    // Einstellungen (Entwurf)
    settingsDirtyRef,
    settingsDirty,
    markSettingsDirty,
    bezelPx,
    setBezelPx,
    baseBezelPx,
    bezelChanged,
    fps,
    setFps,
    baseFps,
    fpsChanged,
    notfallId,
    setNotfallId,
    renderStart,
    setRenderStart,
    renderEnde,
    setRenderEnde,
    archivZiel,
    setArchivZiel,
    rotations,
    setRotations,
    // Aktionen
    runAction,
    handleReorder,
    handleReorderBatch,
    handleReorderIds,
    handleSaveSettings,
    handleSavePartialSettings,
    handleDiscardSettings,
    handleApprove,
    handleReject,
    handleRestore,
    handlePlayNow,
    handleSofortRendern,
    handleRemoveFromQueue,
    handleDragDeactivate,
    handleActivateAt,
    handleAddToQueue,
    handleArchive,
    handleDeleteBeitrag,
    handleSaveBeitragDates,
    handleToggleCalibration,
    handleRerenderAll,
    handleExportNoVideo,
    handleRetryExport,
    handleCleanupNow,
    handlePurgeArchiv,
  };
}

export type AdminDashboardController = ReturnType<typeof useAdminDashboardController>;
