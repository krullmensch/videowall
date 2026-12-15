import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import type {
  AdminCleanupResult,
  AdminDashboardResponse,
  ArchivStatus,
  Beitrag,
  MonitorRotation,
  UpdateEinstellungenRequest,
} from '@videowand/shared';
import {
  AntennaSignal,
  Archive,
  ArrowDown,
  ArrowUp,
  Check,
  Cpu,
  Download,
  Drag,
  Erase,
  Eye,
  EyeClosed,
  FloppyDisk,
  Instagram,
  LogOut,
  MailIn,
  MoreHoriz,
  NavArrowDown,
  NavArrowUp,
  Play,
  PlaylistPlay,
  PlaylistPlus,
  Refresh,
  Settings,
  Trash,
  Xmark,
} from 'iconoir-react';
import {
  ApiError,
  ablehnen,
  adminDeleteBeitrag,
  adminLogout,
  adminMe,
  adminPlayerPreviewUrl,
  archivExport,
  archivieren,
  freigeben,
  getDashboard,
  neuRendernAlle,
  playNow,
  putQueue,
  removeFromQueue,
  runAdminCleanup,
  setKalibrierung,
  sofortRendern,
  updateAdminEinstellungen,
} from '../api/client';
import { CalibrationPanel } from '../components/CalibrationPanel';
import { HeaderActions } from '../components/HeaderSlot';
import { InstagramStoriesTab } from '../components/InstagramStoriesTab';
import { TimelineEditor } from '../components/TimelineEditor';
import { ActionMenu } from '../components/ui/ActionMenu';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { cn, ui } from '../lib/ui';
import { AdminLoginPage } from './AdminLoginPage';

type TabKey = 'jetzt' | 'eingang' | 'warteschlange' | 'render' | 'instagram' | 'einstellungen';

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  invalid_state: 'Die Anmeldung ist abgelaufen oder ungültig. Bitte erneut versuchen.',
  access_denied: 'Der Zugriff wurde bei Instagram abgelehnt.',
  missing_code: 'Instagram hat keinen Autorisierungscode geliefert. Bitte erneut versuchen.',
  not_configured: 'Instagram ist auf dem Server noch nicht konfiguriert.',
  channel_not_found: 'Der Kanal wurde nicht gefunden.',
  handle_mismatch: 'Das angemeldete Instagram-Konto passt nicht zum gewählten Kanal.',
  oauth_failed: 'Die Verbindung mit Instagram ist fehlgeschlagen. Bitte erneut versuchen.',
};
const OAUTH_ERROR_FALLBACK = 'Die Verbindung mit Instagram ist fehlgeschlagen.';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatTime(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function renderStatusInfo(b: Beitrag): { label: string; dot: string } {
  switch (b.renderStatus) {
    case 'geplant':
      return { label: b.sofortRendern ? 'Sofort geplant' : 'Geplant (Nachtfenster)', dot: 'bg-amber-400' };
    case 'laeuft':
      return { label: 'Läuft', dot: 'bg-sky-400' };
    case 'fertig':
      return { label: 'Fertig', dot: 'bg-emerald-400' };
    case 'fehler':
      return { label: 'Fehler', dot: 'bg-red-400' };
    default:
      return { label: 'Ausstehend', dot: 'bg-zinc-500' };
  }
}

const ARCHIV_STATUS_LABELS: Record<ArchivStatus, { label: string; dot: string }> = {
  warte_auf_video: { label: 'Wartet auf Video vom Mac', dot: 'bg-amber-400' },
  exportiert: { label: 'Exportiert', dot: 'bg-emerald-400' },
  fehler: { label: 'Export-Fehler', dot: 'bg-red-400' },
};

function formatCleanupSummary(res: AdminCleanupResult): string {
  return `Aufgeräumt: ${res.deletedDrafts} Entwürfe, ${res.cleanedRejectedAssets} abgelehnte Medien, ${res.deletedStaleUploads} veraltete Uploads (${formatBytes(res.freedBytes)} freigegeben).`;
}

export function AdminDashboardPage() {
  const [authState, setAuthState] = useState<'checking' | 'unauthenticated' | 'authenticated'>('checking');
  const [dashboard, setDashboard] = useState<AdminDashboardResponse | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<TabKey>(() => (searchParams.get('tab') === 'instagram' ? 'instagram' : 'jetzt'));
  const [selectedEingangId, setSelectedEingangId] = useState<string | null>(null);
  const [eingangPreviewOpen, setEingangPreviewOpen] = useState(false);
  const [readyOpen, setReadyOpen] = useState(true);
  const [archiveOpen, setArchiveOpen] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<Beitrag | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [instagramRefreshToken, setInstagramRefreshToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cleanupResult, setCleanupResult] = useState<AdminCleanupResult | null>(null);
  const oauthHandled = useRef(false);
  const settingsDirtyRef = useRef(false);

  const [fps, setFps] = useState(30);
  const [notfallBeitragId, setNotfallBeitragId] = useState<string>('');
  const [renderFensterStart, setRenderFensterStart] = useState('01:00');
  const [renderFensterEnde, setRenderFensterEnde] = useState('06:00');
  const [archivZiel, setArchivZiel] = useState('');
  const [rotations, setRotations] = useState<[MonitorRotation, MonitorRotation, MonitorRotation]>([
    'cw',
    'cw',
    'cw',
  ]);

  const syncSettings = useCallback((data: AdminDashboardResponse) => {
    const e = data.einstellungen;
    setFps(e.fps);
    setNotfallBeitragId(e.notfallBeitragId ?? '');
    setRenderFensterStart(e.renderFensterStart);
    setRenderFensterEnde(e.renderFensterEnde);
    setArchivZiel(e.archivZiel);
    setRotations([...e.drehungProMonitor] as [MonitorRotation, MonitorRotation, MonitorRotation]);
  }, []);

  const loadDashboard = useCallback(async () => {
    try {
      const data = await getDashboard();
      setDashboard(data);
      if (!settingsDirtyRef.current) {
        syncSettings(data);
      }
      setRefreshKey((k) => k + 1);
      setError(null);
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
    if (tab !== 'jetzt' && tab !== 'render') return;
    const timer = setInterval(() => {
      void loadDashboard();
    }, 5_000);
    return () => clearInterval(timer);
  }, [authState, tab, loadDashboard]);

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

  const runAction = async <T,>(
    fn: () => Promise<T>,
    okMessage?: string | ((result: T) => string),
  ) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await fn();
      await loadDashboard();
      if (okMessage) {
        setNotice(typeof okMessage === 'function' ? okMessage(result) : okMessage);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Aktion fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  const handleReorder = async (fromIdx: number, toIdx: number) => {
    if (!dashboard || fromIdx === toIdx || toIdx < 0 || toIdx >= dashboard.queue.length) return;
    const ids = dashboard.queue.map((q) => q.beitrag.id);
    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved);
    await runAction(() => putQueue(ids), 'Warteschlange aktualisiert.');
  };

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
      notfallBeitragId: notfallBeitragId || null,
      renderFensterStart,
      renderFensterEnde,
      archivZiel,
      drehungProMonitor: rotations,
    };
    await runAction(async () => {
      await updateAdminEinstellungen(payload);
      settingsDirtyRef.current = false;
    }, 'Einstellungen gespeichert.');
  };

  if (authState === 'checking') {
    return (
      <main className="p-6 text-[13px] text-zinc-400">
        Prüfe Anmeldung…
      </main>
    );
  }

  if (authState === 'unauthenticated') {
    return (
      <AdminLoginPage
        onLoggedIn={() => {
          setAuthState('authenticated');
          void loadDashboard();
        }}
      />
    );
  }

  if (!dashboard) {
    return (
      <main className="p-6 text-[13px] text-zinc-400">
        Lade Verwaltung…
      </main>
    );
  }

  const finishedBeitraege = dashboard.renderListe.filter((b) => b.renderStatus === 'fertig');
  const currentQueueIds = dashboard.queue.map((q) => q.beitrag.id);
  const queueIdSet = new Set(currentQueueIds);
  const unqueuedFinished = finishedBeitraege.filter((b) => !queueIdSet.has(b.id));
  const { playerStatus, aktuellerBeitrag, aktuelleStory, online } = dashboard.jetztLaeuft;
  const playbackDuration = aktuelleStory?.dauer ?? aktuellerBeitrag?.dauer ?? 0;
  const playbackPos = playerStatus?.positionSeconds ?? 0;
  const playbackPercent =
    playbackDuration > 0 ? Math.min(100, Math.max(0, (playbackPos / playbackDuration) * 100)) : 0;
  const selectedEingang =
    dashboard.eingang.find((e) => e.beitrag.id === selectedEingangId) ?? dashboard.eingang[0] ?? null;

  const navItems: { key: TabKey; label: string; count?: number; icon: typeof AntennaSignal }[] = [
    { key: 'jetzt', label: 'Jetzt läuft', icon: AntennaSignal },
    { key: 'eingang', label: `Eingang (${dashboard.eingang.length})`, count: dashboard.eingang.length, icon: MailIn },
    {
      key: 'warteschlange',
      label: `Warteschlange (${dashboard.queue.length})`,
      count: dashboard.queue.length,
      icon: PlaylistPlay,
    },
    {
      key: 'render',
      label: `Render-Status (${dashboard.renderListe.length})`,
      count: dashboard.renderListe.length,
      icon: Cpu,
    },
    { key: 'instagram', label: 'Instagram Stories', icon: Instagram },
    { key: 'einstellungen', label: 'Einstellungen', icon: Settings },
  ];
  const vorschauLabel = eingangPreviewOpen ? 'Vorschau schließen' : 'Vorschau ansehen';

  return (
    <main className="flex min-h-0 flex-1 flex-col md:flex-row">
      <HeaderActions>
        <button
          type="button"
          onClick={() => {
            void loadDashboard();
            if (tab === 'instagram') setInstagramRefreshToken((n) => n + 1);
          }}
          disabled={busy}
          aria-label="Aktualisieren"
          title="Aktualisieren"
          className={ui.secondary}
        >
          <Refresh className="size-4" aria-hidden="true" />
          <span className={ui.srLabel}>Aktualisieren</span>
        </button>
        <button
          type="button"
          onClick={async () => {
            await adminLogout().catch(() => {});
            settingsDirtyRef.current = false;
            setDashboard(null);
            setAuthState('unauthenticated');
          }}
          aria-label="Abmelden"
          title="Abmelden"
          className={ui.ghost}
        >
          <LogOut className="size-4" aria-hidden="true" />
          <span className={ui.srLabel}>Abmelden</span>
        </button>
      </HeaderActions>

      {/* Linke Studio-Navigation */}
      <aside className="shrink-0 border-b border-white/10 bg-[#09090b] p-2 md:w-56 md:border-b-0 md:border-r">
        <div className="hidden px-2.5 py-2 md:block">
          <h1 className="text-[12px] font-semibold text-zinc-200">Videowand-Verwaltung</h1>
          <p className="text-[11px] text-zinc-500">Freigaben, Queue &amp; Betrieb</p>
        </div>
        <nav className="flex gap-1 overflow-x-auto md:flex-col" aria-label="Verwaltungsbereiche">
          {navItems.map(({ key, label, count, icon: Icon }) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                aria-label={label}
                title={label}
                className={cn(
                  'inline-flex h-10 min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-1.5 text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap md:h-9 md:flex-none md:justify-start md:gap-2 md:px-2.5 md:text-[13px]',
                  active
                    ? 'bg-white text-black'
                    : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100',
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                {count !== undefined && (
                  <span className="font-mono text-[11px] tabular-nums md:hidden" aria-hidden="true">
                    {count}
                  </span>
                )}
                <span className="hidden md:inline">{label}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Hauptbereich */}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-black p-4 md:p-6">
        <div className="mx-auto flex max-w-5xl flex-col gap-4">
          {error && (
            <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-300" role="alert">
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-200" role="status">
              {notice}
            </div>
          )}

          {/* TAB: Jetzt läuft */}
          {tab === 'jetzt' && (
            <section className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-[15px] font-semibold text-zinc-100">Jetzt läuft</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={ui.badge}>
                    <span className={cn('size-1.5 rounded-full', online ? 'bg-emerald-400' : 'bg-red-400')} aria-hidden="true" />
                    <span>{online ? 'Online' : 'Offline'}</span>
                  </span>
                  <span className={ui.badge}>
                    <span
                      className={cn('size-1.5 rounded-full', playerStatus?.ndiActive ? 'bg-emerald-400' : 'bg-zinc-500')}
                      aria-hidden="true"
                    />
                    <span>{playerStatus?.ndiActive ? 'NDI aktiv' : 'NDI inaktiv'}</span>
                  </span>
                  {playerStatus && (
                    <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                      Letztes Lebenszeichen: {new Date(playerStatus.updatedAt).toLocaleString('de-DE')}
                    </span>
                  )}
                </div>
              </div>

              {dashboard.kalibrierungAktiv && (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-4 py-2.5 text-[12px] text-amber-200"
                  role="status"
                >
                  <span>Kalibrierungs-Testbild ist aktuell auf der Videowand aktiv.</span>
                  <button
                    type="button"
                    disabled={busy}
                    className={ui.secondary}
                    onClick={() => void runAction(() => setKalibrierung(false), 'Testbild beendet.')}
                  >
                    Testbild beenden
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* Live-Vorschau */}
                <div className="rounded-lg border border-white/10 bg-[#050507] p-3">
                  {playerStatus?.hasPreviewImage ? (
                    <img
                      src={`${adminPlayerPreviewUrl}?t=${refreshKey}`}
                      alt="Live-Vorschau der Videowand"
                      className="block w-full rounded border border-white/10 bg-black"
                    />
                  ) : (
                    <div className="flex aspect-video items-center justify-center rounded border border-dashed border-white/10 text-[12px] text-zinc-500">
                      Noch kein Live-Vorschaubild vom Player.
                    </div>
                  )}
                </div>

                {/* Telemetrie & Speicher */}
                <div className="flex flex-col justify-between gap-4 rounded-lg border border-white/10 bg-[#09090b] p-4">
                  <div className="flex flex-col gap-2">
                    <span className={ui.label}>Aktuelle Ausspielung</span>
                    {aktuelleStory ? (
                      <>
                        <h3 className="text-[15px] font-semibold text-zinc-100">
                          Instagram Story · @{aktuelleStory.channelHandle}
                        </h3>
                        <p className="font-mono text-[12px] text-zinc-400 tabular-nums">
                          Position: {formatTime(playbackPos)} / {formatTime(aktuelleStory.dauer)}
                        </p>
                        <div className="h-1 overflow-hidden rounded-full bg-white/10" aria-label="Wiedergabefortschritt">
                          <div className="h-full bg-white" style={{ width: `${playbackPercent}%` }} />
                        </div>
                      </>
                    ) : aktuellerBeitrag ? (
                      <>
                        <h3 className="text-[15px] font-semibold text-zinc-100">{aktuellerBeitrag.titel}</h3>
                        <p className="text-[12px] text-zinc-400">
                          Einreichende Person: <strong className="text-zinc-200">{aktuellerBeitrag.einreicherName}</strong>
                        </p>
                        <p className="font-mono text-[12px] text-zinc-400 tabular-nums">
                          Position: {formatTime(playbackPos)} / {formatTime(aktuellerBeitrag.dauer)}
                        </p>
                        <div className="h-1 overflow-hidden rounded-full bg-white/10" aria-label="Wiedergabefortschritt">
                          <div className="h-full bg-white" style={{ width: `${playbackPercent}%` }} />
                        </div>
                      </>
                    ) : (
                      <p className="text-[13px] text-zinc-500">Aktuell kein Beitrag gemeldet.</p>
                    )}
                  </div>

                  <div className="flex flex-col gap-1 border-t border-white/10 pt-3">
                    <span className={ui.label}>Speicher</span>
                    <p className="font-mono text-[12px] text-zinc-300 tabular-nums">
                      Server-Medien: {formatBytes(dashboard.speicher.serverBytes)}
                    </p>
                    <p className="font-mono text-[12px] text-zinc-400 tabular-nums">
                      Mac-Player:{' '}
                      {dashboard.speicher.macUsedBytes !== null && dashboard.speicher.macFreeBytes !== null
                        ? `${formatBytes(dashboard.speicher.macUsedBytes)} belegt · ${formatBytes(dashboard.speicher.macFreeBytes)} frei`
                        : 'Keine Daten vom Mac'}
                    </p>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* TAB: Eingang (Master-Detail) */}
          {tab === 'eingang' && (
            <section className="flex flex-col gap-3">
              <h2 className="text-[15px] font-semibold text-zinc-100">Eingang</h2>
              {dashboard.eingang.length === 0 ? (
                <p className="rounded-lg border border-dashed border-white/10 p-6 text-[13px] text-zinc-500">
                  Keine offenen Einreichungen vorhanden.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_1fr]">
                  {/* Liste links */}
                  <ul className="flex flex-col gap-1.5">
                    {dashboard.eingang.map(({ beitrag }) => {
                      const isSel = selectedEingang?.beitrag.id === beitrag.id;
                      return (
                        <li key={beitrag.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedEingangId(beitrag.id);
                              setEingangPreviewOpen(false);
                            }}
                            className={cn(
                              'flex w-full flex-col gap-0.5 rounded-lg border p-3 text-left transition-colors cursor-pointer',
                              isSel
                                ? 'border-white/40 bg-[#111114]'
                                : 'border-white/10 bg-[#09090b] hover:border-white/20',
                            )}
                          >
                            <span className="truncate text-[13px] font-medium text-zinc-100">{beitrag.titel}</span>
                            <span className="truncate text-[11px] text-zinc-400">
                              {beitrag.einreicherName} · <span className="font-mono tabular-nums">{beitrag.dauer.toFixed(1)} s</span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>

                  {/* Detailansicht rechts */}
                  {selectedEingang && (
                    <article className="flex flex-col gap-4 rounded-lg border border-white/10 bg-[#09090b] p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <h3 className="text-[15px] font-semibold text-zinc-100">{selectedEingang.beitrag.titel}</h3>
                          <p className="mt-0.5 text-[12px] text-zinc-400">
                            Von <strong className="text-zinc-200">{selectedEingang.beitrag.einreicherName}</strong>
                            {selectedEingang.beitrag.kontakt ? ` (${selectedEingang.beitrag.kontakt})` : ''} · Dauer:{' '}
                            <span className="font-mono tabular-nums">{selectedEingang.beitrag.dauer.toFixed(1)} s</span> ·{' '}
                            {new Date(selectedEingang.beitrag.erstelltAm).toLocaleString('de-DE')}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            aria-label={vorschauLabel}
                            title={vorschauLabel}
                            className={ui.secondary}
                            onClick={() => setEingangPreviewOpen((v) => !v)}
                          >
                            {eingangPreviewOpen ? (
                              <EyeClosed className="size-3.5" aria-hidden="true" />
                            ) : (
                              <Eye className="size-3.5" aria-hidden="true" />
                            )}
                            <span className={ui.srLabel}>{vorschauLabel}</span>
                          </button>
                          <button
                            type="button"
                            className={ui.primary}
                            disabled={busy}
                            onClick={() =>
                              void runAction(
                                () => freigeben(selectedEingang.beitrag.id),
                                `„${selectedEingang.beitrag.titel}“ freigegeben.`,
                              )
                            }
                          >
                            <Check className="size-3.5" aria-hidden="true" />
                            <span>Freigeben</span>
                          </button>
                          <button
                            type="button"
                            className={ui.dangerGhost}
                            disabled={busy}
                            onClick={() =>
                              void runAction(
                                () => ablehnen(selectedEingang.beitrag.id),
                                `„${selectedEingang.beitrag.titel}“ abgelehnt.`,
                              )
                            }
                          >
                            <Xmark className="size-3.5" aria-hidden="true" />
                            <span>Ablehnen</span>
                          </button>
                        </div>
                      </div>

                      {eingangPreviewOpen && (
                        <div className="flex flex-col overflow-hidden rounded-lg border border-white/10 bg-[#050507] md:h-[min(78vh,740px)]">
                          <TimelineEditor
                            timeline={selectedEingang.beitrag.timeline}
                            assets={selectedEingang.assets}
                            bezelPx={dashboard.einstellungen.bezelPx}
                            readOnly
                          />
                        </div>
                      )}
                    </article>
                  )}
                </div>
              )}
            </section>
          )}

          {/* TAB: Warteschlange */}
          {tab === 'warteschlange' && (
            <section className="flex flex-col gap-4">
              <h2 className="text-[15px] font-semibold text-zinc-100">Warteschlange</h2>
              {dashboard.queue.length === 0 ? (
                <p className="rounded-lg border border-dashed border-white/10 p-6 text-[13px] text-zinc-500">
                  Die Warteschlange ist leer. Fertig gerenderte Beiträge erscheinen hier automatisch.
                </p>
              ) : (
                <ol className="flex flex-col gap-2">
                  {dashboard.queue.map(({ beitrag }, index) => (
                    <li
                      key={beitrag.id}
                      draggable
                      onDragStart={() => setDragIndex(index)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={handleDropOnQueue(index)}
                      className={cn(
                        ui.card,
                        'flex flex-wrap items-center justify-between gap-3 cursor-grab active:cursor-grabbing',
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-3 sm:flex-1">
                        <Drag className="size-4 shrink-0 text-zinc-600" aria-hidden="true" />
                        <span className="w-6 shrink-0 font-mono text-[12px] font-semibold text-zinc-400 tabular-nums">
                          {index + 1}.
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <strong className="truncate text-[13px] text-zinc-100">{beitrag.titel}</strong>
                            {playerStatus?.currentBeitragId === beitrag.id && (
                              <span className={ui.badge}>
                                <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                                Läuft gerade
                              </span>
                            )}
                            {dashboard.einstellungen.notfallBeitragId === beitrag.id && (
                              <span className={ui.badge}>
                                <span className="size-1.5 rounded-full bg-amber-400" aria-hidden="true" />
                                Notfall
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-zinc-400">
                            Von {beitrag.einreicherName} ·{' '}
                            <span className="font-mono tabular-nums">{beitrag.dauer.toFixed(1)} s</span>
                          </p>
                        </div>
                      </div>

                      <div className="ml-auto flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          aria-label={`${beitrag.titel} nach oben`}
                          title="Nach oben"
                          disabled={busy || index === 0}
                          onClick={() => void handleReorder(index, index - 1)}
                          className={ui.icon}
                        >
                          <ArrowUp className="size-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={`${beitrag.titel} nach unten`}
                          title="Nach unten"
                          disabled={busy || index === dashboard.queue.length - 1}
                          onClick={() => void handleReorder(index, index + 1)}
                          className={ui.icon}
                        >
                          <ArrowDown className="size-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label="Jetzt abspielen"
                          title="Jetzt abspielen"
                          className={ui.secondary}
                          disabled={busy}
                          onClick={() =>
                            void runAction(() => playNow(beitrag.id), `„${beitrag.titel}“ wird sofort abgespielt.`)
                          }
                        >
                          <Play className="size-3.5" aria-hidden="true" />
                          <span className={ui.srLabel}>Jetzt abspielen</span>
                        </button>
                        <ActionMenu
                          triggerLabel={`Weitere Aktionen für ${beitrag.titel}`}
                          triggerContent={<MoreHoriz className="size-4" aria-hidden="true" />}
                          disabled={busy}
                          items={[
                            {
                              id: 'remove',
                              label: 'Aus Warteschlange',
                              onSelect: () =>
                                void runAction(() => removeFromQueue(beitrag.id), 'Aus Warteschlange entfernt.'),
                            },
                            {
                              id: 'archive',
                              label: 'Archivieren',
                              icon: <Archive className="size-3.5" aria-hidden="true" />,
                              onSelect: () =>
                                void runAction(() => archivieren(beitrag.id), `„${beitrag.titel}“ archiviert.`),
                            },
                            {
                              id: 'delete',
                              label: 'Löschen',
                              icon: <Trash className="size-3.5" aria-hidden="true" />,
                              destructive: true,
                              separatorBefore: true,
                              onSelect: () => setDeleteTarget(beitrag),
                            },
                          ]}
                        />
                      </div>
                    </li>
                  ))}
                </ol>
              )}

              {unqueuedFinished.length > 0 && (
                <div className="rounded-lg border border-white/10 bg-[#09090b]">
                  <h3 className="m-0">
                    <button
                      type="button"
                      onClick={() => setReadyOpen((o) => !o)}
                      className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-[13px] font-medium text-zinc-200 hover:bg-white/[0.03] cursor-pointer"
                      aria-expanded={readyOpen}
                    >
                      <span>Bereite Beiträge (nicht in Warteschlange)</span>
                      {readyOpen ? (
                        <NavArrowUp className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
                      ) : (
                        <NavArrowDown className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
                      )}
                    </button>
                  </h3>
                  {readyOpen && (
                    <ul className="flex flex-col gap-2 border-t border-white/10 p-3">
                      {unqueuedFinished.map((b) => (
                        <li
                          key={b.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/10 bg-[#111114] px-3 py-2 text-[12px]"
                        >
                          <span className="min-w-0">
                            <strong className="text-zinc-100">{b.titel}</strong>{' '}
                            <span className="text-zinc-400">({b.einreicherName})</span> ·{' '}
                            <span className="font-mono text-zinc-400 tabular-nums">{b.dauer.toFixed(1)} s</span>
                          </span>
                          <button
                            type="button"
                            aria-label="In Warteschlange"
                            title="In Warteschlange"
                            className={ui.primary}
                            disabled={busy}
                            onClick={() =>
                              void runAction(
                                () => putQueue([...currentQueueIds, b.id]),
                                `„${b.titel}“ in die Warteschlange aufgenommen.`,
                              )
                            }
                          >
                            <PlaylistPlus className="size-3.5" aria-hidden="true" />
                            <span className={ui.srLabel}>In Warteschlange</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>
          )}

          {/* TAB: Render-Status */}
          {tab === 'render' && (
            <section className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[15px] font-semibold text-zinc-100">Render-Status</h2>
                <button
                  type="button"
                  disabled={busy || dashboard.renderListe.length === 0}
                  title="Plant alle freigegebenen Beiträge erneut zum Rendern ein (z. B. nach Cache-Verlust auf dem Mac)."
                  className={ui.secondary}
                  onClick={() =>
                    void runAction(
                      () => neuRendernAlle(),
                      (res) =>
                        `${res.count} ${res.count === 1 ? 'Beitrag' : 'Beiträge'} zum erneuten Rendern eingeplant.`,
                    )
                  }
                >
                  <Refresh className="size-3.5" aria-hidden="true" />
                  <span>Alle neu rendern</span>
                </button>
              </div>

              {dashboard.renderListe.length === 0 ? (
                <p className="rounded-lg border border-dashed border-white/10 p-6 text-[13px] text-zinc-500">
                  Keine freigegebenen Beiträge vorhanden.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-white/10 bg-[#09090b]">
                  <table className="w-full border-collapse text-left text-[12px]">
                    <thead>
                      <tr className="border-b border-white/10 text-[11px] uppercase text-zinc-500">
                        <th className="px-3 py-2 font-medium">Titel</th>
                        <th className="px-3 py-2 font-medium">Einreichende Person</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                        <th className="px-3 py-2 text-right font-medium">Aktion</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {dashboard.renderListe.map((b) => {
                        const info = renderStatusInfo(b);
                        const renderActionLabel = b.renderStatus === 'fehler' ? 'Erneut versuchen' : 'Sofort rendern';
                        return (
                          <tr key={b.id} className="hover:bg-white/[0.02]">
                            <td className="px-3 py-2.5 font-medium text-zinc-100">{b.titel}</td>
                            <td className="px-3 py-2.5 text-zinc-400">{b.einreicherName}</td>
                            <td className="px-3 py-2.5">
                              <span className={ui.badge}>
                                <span className={cn('size-1.5 rounded-full', info.dot)} aria-hidden="true" />
                                <span>{info.label}</span>
                              </span>
                              {b.renderStatus === 'laeuft' && (
                                <div className="mt-1.5 flex items-center gap-2">
                                  <div
                                    className="h-1 w-28 overflow-hidden rounded-full bg-white/10"
                                    aria-label={`Fortschritt ${Math.round(b.renderFortschritt ?? 0)} Prozent`}
                                  >
                                    <div
                                      className="h-full bg-white"
                                      style={{ width: `${Math.min(100, Math.max(0, b.renderFortschritt ?? 0))}%` }}
                                    />
                                  </div>
                                  <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                                    {Math.round(b.renderFortschritt ?? 0)} %
                                  </span>
                                </div>
                              )}
                              {b.renderStatus === 'fehler' && b.renderFehler && (
                                <p className="mt-1 text-[11px] text-red-400">{b.renderFehler}</p>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              {(b.renderStatus === 'geplant' || b.renderStatus === 'fehler') && (
                                <button
                                  type="button"
                                  aria-label={renderActionLabel}
                                  title={renderActionLabel}
                                  className={ui.secondary}
                                  disabled={busy || (b.renderStatus === 'geplant' && b.sofortRendern)}
                                  onClick={() =>
                                    void runAction(
                                      () => sofortRendern(b.id),
                                      `„${b.titel}“ für sofortiges Rendern vorgemerkt.`,
                                    )
                                  }
                                >
                                  <Refresh className="size-3.5" aria-hidden="true" />
                                  <span className={ui.srLabel}>{renderActionLabel}</span>
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {(dashboard.archivierte.length > 0 || dashboard.abgelehnte.length > 0) && (
                <div className="rounded-lg border border-white/10 bg-[#09090b]">
                  <h3 className="m-0">
                    <button
                      type="button"
                      onClick={() => setArchiveOpen((o) => !o)}
                      className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-[13px] font-medium text-zinc-200 hover:bg-white/[0.03] cursor-pointer"
                      aria-expanded={archiveOpen}
                    >
                      <span>Archiv &amp; Abgelehnt</span>
                      {archiveOpen ? (
                        <NavArrowUp className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
                      ) : (
                        <NavArrowDown className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
                      )}
                    </button>
                  </h3>
                  {archiveOpen && (
                    <ul className="flex flex-col gap-2 border-t border-white/10 p-3">
                      {[...dashboard.archivierte, ...dashboard.abgelehnte].map((b) => {
                        const archivBadge = b.archivStatus ? ARCHIV_STATUS_LABELS[b.archivStatus] : null;
                        return (
                          <li
                            key={b.id}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-white/10 bg-[#111114] p-3"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <strong className="text-[13px] text-zinc-100">{b.titel}</strong>
                                <span className="text-[12px] text-zinc-400">({b.einreicherName})</span>
                                <span className={ui.badge}>{b.status}</span>
                                {archivBadge && (
                                  <span className={ui.badge}>
                                    <span className={cn('size-1.5 rounded-full', archivBadge.dot)} aria-hidden="true" />
                                    <span>{archivBadge.label}</span>
                                  </span>
                                )}
                              </div>
                              {b.archivPfad && (
                                <p className="mt-1 break-all font-mono text-[11px] text-zinc-500">
                                  Archivpfad: <code>{b.archivPfad}</code>
                                </p>
                              )}
                              {b.archivFehler && <p className="mt-1 text-[11px] text-red-400">{b.archivFehler}</p>}
                            </div>

                            <div className="flex shrink-0 flex-wrap items-center gap-2">
                              {dashboard.archiveConfigured && b.archivStatus === 'warte_auf_video' && (
                                <button
                                  type="button"
                                  aria-label="Ohne Video exportieren"
                                  title="Ohne Video exportieren"
                                  className={ui.secondary}
                                  disabled={busy}
                                  onClick={() =>
                                    void runAction(
                                      () => archivExport(b.id, { ohneVideo: true }),
                                      `„${b.titel}“ ohne Video exportiert.`,
                                    )
                                  }
                                >
                                  <Download className="size-3.5" aria-hidden="true" />
                                  <span className={ui.srLabel}>Ohne Video exportieren</span>
                                </button>
                              )}
                              {dashboard.archiveConfigured &&
                                (b.archivStatus === 'fehler' ||
                                  (b.status === 'archiviert' && b.archivStatus !== 'exportiert')) && (
                                  <button
                                    type="button"
                                    aria-label="Export erneut versuchen"
                                    title="Export erneut versuchen"
                                    className={ui.secondary}
                                    disabled={busy}
                                    onClick={() =>
                                      void runAction(
                                        () => archivExport(b.id),
                                        `Archiv-Export für „${b.titel}“ gestartet.`,
                                      )
                                    }
                                  >
                                    <Refresh className="size-3.5" aria-hidden="true" />
                                    <span className={ui.srLabel}>Export erneut versuchen</span>
                                  </button>
                                )}
                              <button
                                type="button"
                                className={ui.dangerGhost}
                                disabled={busy}
                                onClick={() => setDeleteTarget(b)}
                              >
                                <Trash className="size-3.5" aria-hidden="true" />
                                <span>Löschen</span>
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </section>
          )}

          {/* TAB: Instagram Stories */}
          {tab === 'instagram' && (
            <InstagramStoriesTab
              busy={busy}
              onBusy={setBusy}
              onError={setError}
              onNotice={setNotice}
              refreshToken={instagramRefreshToken}
            />
          )}

          {/* TAB: Einstellungen & Kalibrierung */}
          {tab === 'einstellungen' && (
            <section className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_1fr]">
              <div className="flex flex-col gap-4">
                <form
                  onSubmit={handleSaveSettings}
                  className="flex flex-col gap-4 rounded-lg border border-white/10 bg-[#09090b] p-4"
                >
                  <h2 className="text-[15px] font-semibold text-zinc-100">Einstellungen</h2>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label htmlFor="cfg-fps" className="flex flex-col gap-1 text-[11px] text-zinc-400">
                      <span>Bildrate (FPS)</span>
                      <input
                        id="cfg-fps"
                        type="number"
                        min={15}
                        max={60}
                        value={fps}
                        onChange={(e) => {
                          settingsDirtyRef.current = true;
                          setFps(Number(e.target.value));
                        }}
                        className={ui.inputSm}
                      />
                    </label>
                    <label htmlFor="cfg-notfall" className="flex flex-col gap-1 text-[11px] text-zinc-400">
                      <span>Notfall-Beitrag</span>
                      <select
                        id="cfg-notfall"
                        value={notfallBeitragId}
                        onChange={(e) => {
                          settingsDirtyRef.current = true;
                          setNotfallBeitragId(e.target.value);
                        }}
                        className={ui.selectSm}
                      >
                        <option value="">Kein Notfall-Beitrag</option>
                        {finishedBeitraege.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.titel} ({b.einreicherName})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label htmlFor="cfg-start" className="flex flex-col gap-1 text-[11px] text-zinc-400">
                      <span>Render-Fenster Start (HH:MM)</span>
                      <input
                        id="cfg-start"
                        type="text"
                        value={renderFensterStart}
                        onChange={(e) => {
                          settingsDirtyRef.current = true;
                          setRenderFensterStart(e.target.value);
                        }}
                        placeholder="01:00"
                        className={ui.inputSm}
                      />
                    </label>
                    <label htmlFor="cfg-end" className="flex flex-col gap-1 text-[11px] text-zinc-400">
                      <span>Render-Fenster Ende (HH:MM)</span>
                      <input
                        id="cfg-end"
                        type="text"
                        value={renderFensterEnde}
                        onChange={(e) => {
                          settingsDirtyRef.current = true;
                          setRenderFensterEnde(e.target.value);
                        }}
                        placeholder="06:00"
                        className={ui.inputSm}
                      />
                    </label>
                    <label htmlFor="cfg-archiv" className="col-span-full flex flex-col gap-1 text-[11px] text-zinc-400">
                      <span>Archiv-Zielordner</span>
                      <input
                        id="cfg-archiv"
                        type="text"
                        value={archivZiel}
                        onChange={(e) => {
                          settingsDirtyRef.current = true;
                          setArchivZiel(e.target.value);
                        }}
                        className={ui.input}
                      />
                    </label>
                  </div>

                  <p className="text-[11px] text-zinc-500">
                    Hinweis: Das Speichern einer geänderten Bildrate (FPS) plant alle freigegebenen Beiträge zum erneuten Rendern ein.
                  </p>

                  <div className="flex flex-col gap-2 border-t border-white/10 pt-3">
                    <h3 className={ui.label}>Drehrichtung je Monitor</h3>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {([0, 1, 2] as const).map((idx) => (
                        <label key={idx} htmlFor={`cfg-rot-${idx}`} className="flex flex-col gap-1 text-[11px] text-zinc-400">
                          <span>Monitor {idx + 1}</span>
                          <select
                            id={`cfg-rot-${idx}`}
                            value={rotations[idx]}
                            onChange={(e) => {
                              settingsDirtyRef.current = true;
                              const next = [...rotations] as [MonitorRotation, MonitorRotation, MonitorRotation];
                              next[idx] = e.target.value as MonitorRotation;
                              setRotations(next);
                            }}
                            className={ui.selectSm}
                          >
                            <option value="cw">90° im Uhrzeigersinn (cw)</option>
                            <option value="ccw">90° gegen Uhrzeigersinn (ccw)</option>
                          </select>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button type="submit" className={ui.primary} disabled={busy}>
                      <FloppyDisk className="size-3.5" aria-hidden="true" />
                      <span>Einstellungen speichern</span>
                    </button>
                  </div>
                </form>

                <div className="flex flex-col gap-2 rounded-lg border border-white/10 bg-[#09090b] p-4">
                  <h3 className="text-[13px] font-semibold text-zinc-100">Speicher &amp; Aufräumregeln</h3>
                  <p className="text-[12px] text-zinc-400">
                    Upload-Limit: 4 GB · Aufbewahrung: Entwürfe 7 Tage, Abgelehnte 14 Tage ·{' '}
                    {dashboard.archiveConfigured ? 'Archiv-Mount aktiv' : 'Kein ARCHIVE_ROOT konfiguriert'}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={busy}
                      className={ui.secondary}
                      onClick={() =>
                        void runAction(async () => {
                          const res = await runAdminCleanup();
                          setCleanupResult(res);
                          return res;
                        }, formatCleanupSummary)
                      }
                    >
                      <Erase className="size-3.5" aria-hidden="true" />
                      <span>Jetzt aufräumen</span>
                    </button>
                    {cleanupResult && (
                      <span className="text-[12px] text-zinc-400">{formatCleanupSummary(cleanupResult)}</span>
                    )}
                  </div>
                </div>
              </div>

              <div>
                <CalibrationPanel
                  bezelPx={dashboard.einstellungen.bezelPx}
                  rotations={rotations}
                  active={Boolean(dashboard.kalibrierungAktiv)}
                  busy={busy}
                  onToggle={(nextActive) =>
                    void runAction(
                      () => setKalibrierung(nextActive),
                      nextActive ? 'Testbild auf der Wand aktiviert.' : 'Testbild beendet.',
                    )
                  }
                />
              </div>
            </section>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={`„${deleteTarget?.titel ?? ''}“ löschen?`}
        description="Der Beitrag wird samt Medien aus Warteschlange, Render-Liste und Speicher gelöscht."
        confirmLabel="Endgültig löschen"
        busy={busy}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) {
            void runAction(() => adminDeleteBeitrag(target.id), `„${target.titel}“ gelöscht.`);
          }
        }}
      />
    </main>
  );
}
