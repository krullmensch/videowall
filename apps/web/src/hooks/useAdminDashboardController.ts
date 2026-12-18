import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import type {
  AdminCleanupResult,
  AdminDashboardResponse,
  Beitrag,
  MonitorRotation,
  UpdateEinstellungenRequest,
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
} from '../api/client';
import {
  OAUTH_ERROR_FALLBACK,
  OAUTH_ERROR_MESSAGES,
  formatBytes,
  formatCleanupSummary,
  type Tab,
} from '../lib/adminFormat';

type Rotations = [MonitorRotation, MonitorRotation, MonitorRotation];
type DateEdit = { id: string; von: string; bis: string };

const POLL_INTERVAL_MS = 5_000;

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
  const [eingangPreviewOpen, setEingangPreviewOpen] = useState(false);
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
  const [mobileSorting, setMobileSorting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Beitrag | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [instagramRefreshToken, setInstagramRefreshToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cleanupResult, setCleanupResult] = useState<AdminCleanupResult | null>(null);
  const [confirmArchiveCleanupOpen, setConfirmArchiveCleanupOpen] = useState(false);
  // Ungespeicherter Entwurf des Abspielzeitraums im Eingang; Hintergrund-Polling darf ihn nicht überschreiben.
  const [eingangDatesDraft, setEingangDatesDraft] = useState<DateEdit | null>(null);
  // Inline-Editor für den Abspielzeitraum in der Warteschlange / „Noch nicht in der Wiedergabe“.
  const [editingDateItem, setEditingDateItem] = useState<DateEdit | null>(null);
  const oauthHandled = useRef(false);
  const settingsDirtyRef = useRef(false);

  const [fps, setFps] = useState(30);
  const [notfallId, setNotfallId] = useState<string>('');
  const [renderStart, setRenderStart] = useState('01:00');
  const [renderEnde, setRenderEnde] = useState('06:00');
  const [archivZiel, setArchivZiel] = useState('');
  const [rotations, setRotations] = useState<Rotations>(['cw', 'cw', 'cw']);

  const syncSettings = useCallback((data: AdminDashboardResponse) => {
    const e = data.einstellungen;
    setFps(e.fps);
    setNotfallId(e.notfallBeitragId ?? '');
    setRenderStart(e.renderFensterStart);
    setRenderEnde(e.renderFensterEnde);
    setArchivZiel(e.archivZiel);
    setRotations([...e.drehungProMonitor] as Rotations);
  }, []);

  const loadDashboard = useCallback(async (opts?: { silent?: boolean }) => {
    try {
      const data = await getDashboard();
      setDashboard(data);
      if (!settingsDirtyRef.current) {
        syncSettings(data);
      }
      setRefreshKey((k) => k + 1);
      // Hintergrund-Polling darf Fehlermeldungen von Aktionen nicht wegwischen.
      if (!opts?.silent) setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthState('unauthenticated');
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Dashboard konnte nicht geladen werden.');
    }
  }, [syncSettings]);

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

  useEffect(() => {
    if (authState !== 'authenticated') return;
    // Kein Polling, solange eine Vorschau offen ist oder mobil umsortiert wird:
    // sonst bekäme der Editor / die Liste alle 5 s neue Props.
    if (tab !== 'uebersicht' || eingangPreviewOpen || mobilePreviewOpen || mobileSorting) return;
    const timer = setInterval(() => {
      // Im Hintergrund-Tab nicht pollen (spart Akku und Traffic).
      if (typeof document !== 'undefined' && document.hidden === true) return;
      void loadDashboard({ silent: true });
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [authState, tab, eingangPreviewOpen, mobilePreviewOpen, mobileSorting, loadDashboard]);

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
        eingangDatesDraft.bis === (entry.beitrag.abspielBis ?? ''))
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

  const handleReorder = async (fromIdx: number, toIdx: number): Promise<boolean> => {
    if (!dashboard || fromIdx === toIdx || toIdx < 0 || toIdx >= dashboard.queue.length) return false;
    const ids = dashboard.queue.map((q) => q.beitrag.id);
    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved);
    return runAction(() => putQueue(ids), 'Warteschlange aktualisiert.');
  };

  /** Übernimmt eine komplett neu sortierte Warteschlange in EINEM `putQueue`-Aufruf. */
  const handleReorderBatch = (orderedIds: string[]): Promise<boolean> =>
    runAction(() => putQueue(orderedIds), 'Warteschlange aktualisiert.');

  const handleDropOnQueue = (targetIdx: number) => (e: DragEvent) => {
    e.preventDefault();
    if (dragIndex !== null && dragIndex !== targetIdx) {
      void handleReorder(dragIndex, targetIdx);
    }
    setDragIndex(null);
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    const payload: UpdateEinstellungenRequest = {
      fps: Number(fps),
      notfallBeitragId: notfallId || null,
      renderFensterStart: renderStart,
      renderFensterEnde: renderEnde,
      archivZiel,
      drehungProMonitor: rotations,
    };
    await runAction(async () => {
      await updateAdminEinstellungen(payload);
      settingsDirtyRef.current = false;
    }, 'Einstellungen gespeichert.');
  };

  /**
   * Speichert nur einzelne Einstellungen. Der Patch wird ausschließlich auf den gespeicherten
   * Serverstand gelegt – ungespeicherte lokale Entwürfe (z. B. `fps`) fließen nie mit ein.
   */
  const handleSavePartialSettings = async (
    patch: Partial<UpdateEinstellungenRequest>,
    successMsg = 'Einstellungen gespeichert.',
  ): Promise<boolean> => {
    if (!dashboard) return false;
    const saved = dashboard.einstellungen;
    const payload: UpdateEinstellungenRequest = {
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
      // Gespeicherte Felder im lokalen Entwurf nachziehen. Das Dirty-Flag bleibt bestehen, damit
      // das anschließende Neuladen andere, noch ungespeicherte Entwurfsfelder nicht überschreibt.
      if (patch.fps !== undefined) setFps(patch.fps);
      if (patch.notfallBeitragId !== undefined) setNotfallId(patch.notfallBeitragId ?? '');
      if (patch.renderFensterStart !== undefined) setRenderStart(patch.renderFensterStart);
      if (patch.renderFensterEnde !== undefined) setRenderEnde(patch.renderFensterEnde);
      if (patch.archivZiel !== undefined) setArchivZiel(patch.archivZiel);
      if (patch.drehungProMonitor !== undefined) setRotations([...patch.drehungProMonitor] as Rotations);
    }, successMsg);
  };

  const handleApprove = (id: string) => runAction(() => freigeben(id), `„${titleOf(id)}“ freigegeben.`);
  const handleReject = (id: string) => runAction(() => ablehnen(id), `„${titleOf(id)}“ abgelehnt.`);
  const handlePlayNow = (id: string) =>
    runAction(() => playNow(id), `„${titleOf(id)}“ wird sofort abgespielt.`);
  const handleSofortRendern = (id: string) =>
    runAction(() => sofortRendern(id), `„${titleOf(id)}“ für sofortiges Rendern vorgemerkt.`);
  const handleRemoveFromQueue = (id: string) =>
    runAction(() => removeFromQueue(id), 'Aus Warteschlange entfernt.');
  const handleAddToQueue = (id: string) => {
    const currentIds = dashboard?.queue.map((q) => q.beitrag.id) ?? [];
    return runAction(() => putQueue([...currentIds, id]), `„${titleOf(id)}“ in die Warteschlange aufgenommen.`);
  };
  const handleArchive = (id: string) => runAction(() => archivieren(id), `„${titleOf(id)}“ archiviert.`);
  /** `titel` optional, falls der Beitrag schon nicht mehr im geladenen Dashboard steht (z. B. Lösch-Dialog). */
  const handleDeleteBeitrag = (id: string, titel?: string) =>
    runAction(() => adminDeleteBeitrag(id), `„${titel ?? titleOf(id)}“ gelöscht.`);
  const handleSaveBeitragDates = (id: string, von: string | null, bis: string | null) =>
    runAction(async () => {
      await adminUpdateBeitrag(id, { abspielVon: von, abspielBis: bis });
      setEditingDateItem((cur) => (cur?.id === id ? null : cur));
    }, 'Abspielzeitraum gespeichert.');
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

  return {
    // Auth & Daten
    authState,
    dashboard,
    refreshKey,
    loadDashboard,
    handleLoggedIn,
    handleLogout,
    handleRefresh,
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
    // Dialoge
    deleteTarget,
    setDeleteTarget,
    confirmArchiveCleanupOpen,
    setConfirmArchiveCleanupOpen,
    // Drag & Drop / Entwürfe
    dragIndex,
    setDragIndex,
    eingangDatesDraft,
    setEingangDatesDraft,
    editingDateItem,
    setEditingDateItem,
    // Einstellungen (Entwurf)
    settingsDirtyRef,
    markSettingsDirty,
    fps,
    setFps,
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
    handleDropOnQueue,
    handleSaveSettings,
    handleSavePartialSettings,
    handleApprove,
    handleReject,
    handlePlayNow,
    handleSofortRendern,
    handleRemoveFromQueue,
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
