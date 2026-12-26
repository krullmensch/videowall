import { formatAbspielWochentage, formatAbspielzeitraum } from '@videowand/shared';
import type { Beitrag, BeitragDetailResponse } from '@videowand/shared';
import {
  AntennaSignal,
  Archive,
  ArrowDown,
  ArrowUp,
  Calendar,
  Check,
  Download,
  Erase,
  Eye,
  EyeClosed,
  FloppyDisk,
  Instagram,
  LogOut,
  MailIn,
  MediaImage,
  Menu,
  MoreHoriz,
  Pause,
  Play,
  PlaylistPlay,
  Refresh,
  Settings,
  Trash,
  Undo,
  WarningTriangle,
  Xmark,
} from 'iconoir-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { AdminCalendarView } from './AdminCalendarView';
import { AdminQueueDndBoard } from './AdminQueueDndBoard';
import { LiveWallPreview } from './LiveWallPreview';
import { assetFileUrl, assetVideoPosterUrl } from '../../api/client';
import type { AdminDashboardController } from '../../hooks/useAdminDashboardController';
import { DauerAngabe } from './DauerAngabe';
import { ProgressBarSwitch } from './ProgressBarSwitch';
import { RenderProgress } from './RenderProgress';
import { RenderWindowSwitch } from './RenderWindowSwitch';
import { WeekdayPicker } from './WeekdayPicker';
import {
  ARCHIV_STATUS_LABELS,
  REJECTION_REASON_PRESETS,
  abspielBadgeText,
  abspielInactiveHint,
  sameWochentage,
  TAB_LABELS,
  deriveDashboardView,
  firstPreviewAsset,
  formatBytes,
  formatClock,
  formatCleanupSummary,
  formatRelativeHeartbeat,
  formatTime,
  inaktivHinweis,
  kontaktHref,
  pipelineStatus,
  renderAction,
  renderPlanText,
  timelineAssets,
  type Tab,
  ndiBadge,
} from '../../lib/adminFormat';
import { cn, ui } from '../../lib/ui';
import { CalibrationPanel } from '../CalibrationPanel';
import { DateRangePicker } from '../DateRangePicker';
import { HeaderActions } from '../HeaderSlot';
import { InstagramStoriesTab } from '../InstagramStoriesTab';
import { PreviewProcessingStatus } from '../PreviewProcessingStatus';
import { RenderFehler } from '../RenderFehler';
import { TimelineEditor } from '../TimelineEditor';
import { ActionMenu } from '../ui/ActionMenu';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { showToast } from '../ui/Toaster';

export interface AdminDashboardDesktopProps {
  controller: AdminDashboardController;
}

/** 56×36 thumbnail of the first clip; an icon if there is no picture or it fails to load. */
function EingangThumbnail({ entry }: { entry: BeitragDetailResponse }) {
  const asset = firstPreviewAsset(entry.assets, entry.beitrag.timeline);
  const src = asset && (asset.typ === 'video' ? assetVideoPosterUrl(asset.id) : assetFileUrl(asset.id));
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return (
    <span className="flex h-9 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md border border-white/10 bg-[#050507]">
      {src && src !== failedSrc ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(src)}
          className="size-full object-cover"
        />
      ) : (
        <MediaImage className="size-4 text-zinc-600" aria-hidden="true" />
      )}
    </span>
  );
}

const dragHandleClass =
  '-m-1 mt-[-2px] shrink-0 cursor-grab touch-none rounded p-1 text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 hover:text-zinc-300 active:cursor-grabbing disabled:cursor-default';

export function AdminDashboardDesktop({ controller }: AdminDashboardDesktopProps) {
  const queueSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const {
    dashboard,
    tab,
    setTab,
    selectedEingangId,
    setSelectedEingangId,
    eingangPreviewOpen,
    setEingangPreviewOpen,
    deleteTarget,
    setDeleteTarget,
    refreshKey,
    instagramRefreshToken,
    sseConnected,
    busy,
    setBusy,
    error,
    setError,
    notice,
    setNotice,
    cleanupResult,
    confirmArchiveCleanupOpen,
    setConfirmArchiveCleanupOpen,
    eingangDatesDraft,
    setEingangDatesDraft,
    editingDateItem,
    setEditingDateItem,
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
    handleReorder,
    handleReorderIds,
    setQueueDragging,
    handleSaveSettings,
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
    handleRefresh,
    handleLogout,
  } = controller;

  const [rejectTarget, setRejectTarget] = useState<Beitrag | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  // Bleibt bis zum Schließen gesetzt: `busy` fällt schon vorher ab, und der Toast rendert dazwischen.
  const [rejecting, setRejecting] = useState(false);
  const [playTarget, setPlayTarget] = useState<Beitrag | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<Beitrag | null>(null);
  const [confirmRerenderOpen, setConfirmRerenderOpen] = useState(false);
  const [confirmCalibrationOpen, setConfirmCalibrationOpen] = useState(false);
  const [confirmSettingsOpen, setConfirmSettingsOpen] = useState(false);
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);

  // Erfolgsmeldungen laufen als Toast, der von selbst verschwindet; Fehler bleiben im Banner stehen.
  useEffect(() => {
    if (!notice) return;
    showToast({ id: 'admin-desktop-notice', title: notice, durationMs: 5000 });
    setNotice(null);
  }, [notice, setNotice]);

  if (!dashboard) return null;

  const closeReject = () => {
    setRejectTarget(null);
    setRejectReason('');
  };

  /** A new FPS or bezel value re-renders everything, so it needs a confirmation first. */
  const submitSettings = (e: FormEvent) => {
    e.preventDefault();
    if (fpsChanged || bezelChanged) setConfirmSettingsOpen(true);
    else void handleSaveSettings(e);
  };

  const view = deriveDashboardView(dashboard);
  const {
    finishedBeitraege,
    notInQueue,
    etaById: queueStarts,
    abspielStatusById,
    alsNaechstes,
    fenster,
    allBeitraege,
    mussRendernCount,
    wirdGerendertCount,
    bereitCount,
    fehlerCount,
    archivCount,
  } = view;
  const { playerStatus, aktuellerBeitrag, aktuelleStory, online, currentPlayingId, playbackPos, playbackPercent } =
    view.jetztLaufend;
  const ndi = ndiBadge(playerStatus, online);
  const nextUp = alsNaechstes?.beitrag;
  const heartbeat = playerStatus ? formatRelativeHeartbeat(playerStatus.updatedAt) : null;
  const ausspielungTitel = aktuelleStory
    ? `Instagram Story · @${aktuelleStory.channelHandle}`
    : (aktuellerBeitrag?.titel ?? null);

  const selectedEingang =
    dashboard.eingang.find((e) => e.beitrag.id === selectedEingangId) ?? dashboard.eingang[0] ?? null;
  const eingangDates =
    selectedEingang && eingangDatesDraft?.id === selectedEingang.beitrag.id
      ? eingangDatesDraft
      : {
          id: selectedEingang?.beitrag.id ?? '',
          von: selectedEingang?.beitrag.abspielVon ?? '',
          bis: selectedEingang?.beitrag.abspielBis ?? '',
          wochentage: selectedEingang?.beitrag.abspielWochentage ?? null,
        };
  const eingangDatesChanged =
    eingangDates.von !== (selectedEingang?.beitrag.abspielVon ?? '') ||
    eingangDates.bis !== (selectedEingang?.beitrag.abspielBis ?? '') ||
    !sameWochentage(eingangDates.wochentage, selectedEingang?.beitrag.abspielWochentage);
  const eingangDatesInverted = Boolean(
    eingangDates.von && eingangDates.bis && eingangDates.bis < eingangDates.von,
  );
  // Abgelehnt wird nur die Fassung, die beim Öffnen des Dialogs zu sehen war (`rejectTarget`).
  const liveRejectEntry = rejectTarget
    ? (dashboard.eingang.find((e) => e.beitrag.id === rejectTarget.id)?.beitrag ?? null)
    : null;
  const rejectRemoved = rejectTarget !== null && liveRejectEntry === null;
  const rejectChanged =
    liveRejectEntry !== null && liveRejectEntry.aktualisiertAm !== rejectTarget?.aktualisiertAm;
  const selectedKontakt = selectedEingang?.beitrag.kontakt;
  const selectedKontaktHref = selectedKontakt ? kontaktHref(selectedKontakt) : null;

  const navItems: { key: Tab; label: string; count?: number; icon: typeof AntennaSignal }[] = [
    { key: 'uebersicht', label: TAB_LABELS.uebersicht, icon: PlaylistPlay },
    { key: 'kalender', label: TAB_LABELS.kalender, icon: Calendar },
    { key: 'archiv', label: `${TAB_LABELS.archiv} (${archivCount})`, count: archivCount, icon: Archive },
    { key: 'instagram', label: TAB_LABELS.instagram, icon: Instagram },
    { key: 'einstellungen', label: TAB_LABELS.einstellungen, icon: Settings },
  ];
  const vorschauLabel = eingangPreviewOpen ? 'Vorschau schließen' : 'Vorschau ansehen';

  /** Status-Badge, Zeitplan und Fehler eines freigegebenen Beitrags. */
  const renderPipeline = (b: Beitrag, inQueue: boolean) => {
    const info = pipelineStatus(b);
    const plan = renderPlanText(b, fenster);
    const start = queueStarts.get(b.id);
    const isLive = currentPlayingId === b.id;
    const zeitraum = formatAbspielzeitraum(b.abspielVon, b.abspielBis);
    const wochentage = formatAbspielWochentage(b.abspielWochentage);
    const inaktivText = inQueue ? abspielBadgeText(b, abspielStatusById.get(b.id)) : null;
    return (
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={ui.badge}>
            <span className={cn('size-1.5 rounded-full', info.dot)} aria-hidden="true" />
            <span>{info.label}</span>
          </span>
          {isLive && (
            <span className={ui.badge}>
              <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
              Läuft gerade
            </span>
          )}
          {inaktivText && (
            <span className={ui.badge}>
              <span className="size-1.5 rounded-full bg-zinc-500" aria-hidden="true" />
              {inaktivText}
            </span>
          )}
          {dashboard.einstellungen.notfallBeitragId === b.id && (
            <span className={ui.badge}>
              <span className="size-1.5 rounded-full bg-amber-400" aria-hidden="true" />
              Notfall
            </span>
          )}
        </div>
        <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-zinc-400">
          {zeitraum && <span>Abspielzeitraum: {zeitraum}</span>}
          {wochentage && <span>Wochentage: {wochentage}</span>}
          {plan && <span>Render: {plan}</span>}
          {inQueue && !isLive && start !== undefined && (
            <span title="Geschätzt aus der Reihenfolge der aktiven Beiträge; eingeschobene Instagram-Stories verschieben die Zeit nach hinten.">
              Abspielen: <span className="font-mono tabular-nums">frühestens ca. {formatClock(start)} Uhr</span>
            </span>
          )}
          {inQueue && !isLive && !inaktivText && start === undefined && (
            <span>
              {online
                ? 'Abspielzeit wird berechnet, sobald ein aktiver Beitrag läuft'
                : 'Abspielzeit unbekannt (Player offline)'}
            </span>
          )}
          {!inQueue && <span>{inaktivHinweis(b)}</span>}
        </p>
        {b.renderStatus === 'fehler' && (
          <RenderFehler fehler={b.renderFehler} hinweis="Klicke auf „Erneut versuchen“." />
        )}
      </div>
    );
  };

  const renderActionButton = (b: Beitrag) => {
    const action = renderAction(b, fenster, allBeitraege);
    if (!action) return null;
    const { label } = action;
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        className={ui.secondary}
        disabled={busy || action.disabled}
        onClick={() => void handleSofortRendern(b.id)}
      >
        <Refresh className="size-3.5" aria-hidden="true" />
        <span className={ui.srLabel}>{label}</span>
      </button>
    );
  };

  const toggleDateEditor = (b: Beitrag) =>
    setEditingDateItem((cur) =>
      cur?.id === b.id
        ? null
        : { id: b.id, von: b.abspielVon ?? '', bis: b.abspielBis ?? '', wochentage: b.abspielWochentage ?? null },
    );

  const renderDateEditButton = (b: Beitrag) => (
    <button
      type="button"
      aria-label={`Abspielzeitraum für ${b.titel} bearbeiten`}
      title="Abspielzeitraum bearbeiten"
      aria-expanded={editingDateItem?.id === b.id}
      className={ui.icon}
      disabled={busy}
      onClick={() => toggleDateEditor(b)}
    >
      <Calendar className="size-3.5" aria-hidden="true" />
    </button>
  );

  const renderDateEditor = (b: Beitrag) => {
    if (editingDateItem?.id !== b.id) return null;
    const { von, bis, wochentage } = editingDateItem;
    return (
      <div className="flex w-full flex-wrap items-center gap-2 border-t border-white/10 pt-3">
        <DateRangePicker
          compact
          idPrefix={`queue-${b.id}`}
          label="Abspielzeitraum"
          von={von}
          bis={bis}
          onChange={(next) => setEditingDateItem({ id: b.id, wochentage, ...next })}
          disabled={busy}
        />
        <WeekdayPicker
          value={wochentage}
          onChange={(next) => setEditingDateItem({ id: b.id, von, bis, wochentage: next })}
          disabled={busy}
        />
        <button
          type="button"
          className={ui.secondary}
          disabled={busy || Boolean(von && bis && bis < von)}
          onClick={() => void handleSaveBeitragDates(b.id, von || null, bis || null, wochentage)}
        >
          Speichern
        </button>
        <button type="button" className={ui.ghost} disabled={busy} onClick={() => setEditingDateItem(null)}>
          Abbrechen
        </button>
      </div>
    );
  };

  /** Position der Ausspielung; offline nur der letzte gemeldete Stand, ohne Fortschrittsbalken. */
  const renderPosition = (dauer: number) =>
    online ? (
      <>
        <p className="font-mono text-[12px] text-zinc-400 tabular-nums">
          Position: {formatTime(playbackPos)} / {formatTime(dauer)}
        </p>
        <div className="h-1 overflow-hidden rounded-full bg-white/10" aria-label="Wiedergabefortschritt">
          <div className="h-full bg-white" style={{ width: `${playbackPercent}%` }} />
        </div>
      </>
    ) : (
      <p className="font-mono text-[12px] text-zinc-400 tabular-nums">
        Stand: {formatTime(playbackPos)} von {formatTime(dauer)}
      </p>
    );

  const sectionHeading = (id: string, Icon: typeof AntennaSignal, title: string, count?: number) => (
    <h2 id={id} className="flex items-center gap-2 text-[15px] font-semibold text-zinc-100">
      <Icon className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
      <span>{title}</span>
      {count !== undefined && (
        <span className="font-mono text-[12px] font-normal text-zinc-500 tabular-nums">{count}</span>
      )}
    </h2>
  );

  /** Überschrift einer der beiden Gruppen „Aktiv“ und „Inaktiv“. */
  const groupHeading = (id: string, Icon: typeof Play, title: string, count: number, hint: string, aktiv: boolean) => (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <h3
        id={id}
        className={cn('flex items-center gap-2 text-[14px] font-semibold', aktiv ? 'text-emerald-200' : 'text-zinc-300')}
      >
        <Icon className={cn('size-4 shrink-0', aktiv ? 'text-emerald-400' : 'text-zinc-400')} aria-hidden="true" />
        <span>{title}</span>
        <span className="font-mono text-[12px] font-normal tabular-nums">{count}</span>
      </h3>
      <p className="text-[12px] text-zinc-400">{hint}</p>
    </div>
  );

  return (
    <main className="flex min-h-0 flex-1 flex-col md:flex-row">
      <HeaderActions>
        <button
          type="button"
          onClick={() => void handleRefresh()}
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
          onClick={() => {
            if (settingsDirty) setConfirmLogoutOpen(true);
            else void handleLogout();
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
          <p className="text-[11px] text-zinc-500">Freigaben, Beiträge &amp; Betrieb</p>
        </div>
        <nav className="flex gap-1 overflow-x-auto md:flex-col" aria-label="Verwaltungsbereiche">
          {navItems.map(({ key, label, count, icon: Icon }) => {
            const active = tab === key;
            const unsaved = key === 'einstellungen' && settingsDirty;
            const name = unsaved ? `${label}: Ungespeicherte Änderungen` : label;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                aria-label={name}
                title={name}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'inline-flex h-10 min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-1.5 text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap md:h-9 md:flex-none md:justify-start md:gap-2 md:px-2.5 md:text-[13px]',
                  active
                    ? 'bg-white text-black'
                    : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100',
                  unsaved && 'md:h-auto md:py-1.5',
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                {count !== undefined && (
                  <span className="font-mono text-[11px] tabular-nums md:hidden" aria-hidden="true">
                    {count}
                  </span>
                )}
                {unsaved && (
                  <WarningTriangle
                    className={cn('size-3.5 shrink-0 md:hidden', active ? 'text-amber-800' : 'text-amber-300')}
                    aria-hidden="true"
                  />
                )}
                <span className="hidden text-left md:inline">
                  {label}
                  {unsaved && (
                    <span className={cn('block text-[11px]', active ? 'text-amber-800' : 'text-amber-300')}>
                      Ungespeicherte Änderungen
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Hauptbereich */}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-black p-4 md:p-6">
        <div className="mx-auto flex max-w-5xl flex-col gap-4">
          {error && (
            <div className="sticky top-0 z-20 bg-black">
              <div
                className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-300"
                role="alert"
              >
                <span className="min-w-0 flex-1">{error}</span>
                <button
                  type="button"
                  aria-label="Fehlermeldung schließen"
                  title="Fehlermeldung schließen"
                  onClick={() => setError(null)}
                  className="-m-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-red-300 hover:bg-white/10 hover:text-red-100"
                >
                  <Xmark className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {tab === 'uebersicht' && (
            <div className="flex flex-col gap-8">
              {/* Zustand der Wand auf einen Blick; Vorschau und Einzelheiten stehen unter „Jetzt läuft“. */}
              <div
                role="group"
                aria-label="Live-Status der Videowand"
                className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-white/10 bg-[#09090b] px-3 py-2 text-[12px] text-zinc-400"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className={ui.badge}>
                    <span className={cn('size-1.5 rounded-full', online ? 'bg-emerald-400' : 'bg-red-400')} aria-hidden="true" />
                    <span>{online ? 'Online' : 'Offline'}</span>
                  </span>
                  <span className={ui.badge}>
                    <span className={cn('size-1.5 rounded-full', ndi.dotClass)} aria-hidden="true" />
                    <span>{ndi.label}</span>
                  </span>
                </span>
                <p className="min-w-0 break-words">
                  {online && dashboard.kalibrierungAktiv ? (
                    <strong className="font-medium text-amber-200">Testbild auf der Wand</strong>
                  ) : (
                    <>
                      {online ? 'Läuft: ' : 'Zuletzt gemeldet: '}
                      <strong className={cn('font-medium', online ? 'text-zinc-100' : 'text-zinc-300')}>
                        {ausspielungTitel ?? 'kein Beitrag'}
                      </strong>
                      {!online && heartbeat && ` (${heartbeat})`}
                    </>
                  )}
                </p>
                {nextUp && (
                  <p className="min-w-0 break-words">
                    Als Nächstes: <strong className="font-medium text-zinc-100">{nextUp.titel}</strong>
                  </p>
                )}
              </div>

              {/* 1. Eingang (Master-Detail) */}
              <section aria-labelledby="sec-eingang" className="flex flex-col gap-3">
                {sectionHeading('sec-eingang', MailIn, 'Eingang', dashboard.eingang.length)}
                {dashboard.eingang.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-white/10 p-4 text-[13px] text-zinc-500">
                    Keine offenen Einreichungen vorhanden.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_1fr]">
                    <ul className="flex flex-col gap-1.5">
                      {dashboard.eingang.map((entry) => {
                        const { beitrag } = entry;
                        const isSel = selectedEingang?.beitrag.id === beitrag.id;
                        return (
                          <li key={beitrag.id}>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedEingangId(beitrag.id);
                                setEingangDatesDraft(null);
                              }}
                              className={cn(
                                'flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors cursor-pointer',
                                isSel
                                  ? 'border-white/40 bg-[#111114]'
                                  : 'border-white/10 bg-[#09090b] hover:border-white/20',
                              )}
                            >
                              <EingangThumbnail entry={entry} />
                              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="line-clamp-2 text-[13px] leading-snug font-medium text-zinc-100">{beitrag.titel}</span>
                                <span className="flex text-[11px] text-zinc-400">
                                  <span className="truncate" title={beitrag.einreicherName}>
                                    {beitrag.einreicherName}
                                  </span>
                                  <span className="shrink-0 whitespace-pre">
                                    {' · '}
                                    <DauerAngabe sekunden={beitrag.dauer} />
                                  </span>
                                </span>
                                {formatAbspielzeitraum(beitrag.abspielVon, beitrag.abspielBis) && (
                                  <span className="text-[11px] text-zinc-400">
                                    Abspielzeitraum: {formatAbspielzeitraum(beitrag.abspielVon, beitrag.abspielBis)}
                                  </span>
                                )}
                                {formatAbspielWochentage(beitrag.abspielWochentage) && (
                                  <span className="text-[11px] text-zinc-400">
                                    Wochentage: {formatAbspielWochentage(beitrag.abspielWochentage)}
                                  </span>
                                )}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>

                    {selectedEingang && (
                      <article className="flex flex-col gap-4 rounded-lg border border-white/10 bg-[#09090b] p-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <h3 className="text-[15px] font-semibold text-zinc-100">{selectedEingang.beitrag.titel}</h3>
                            <p className="mt-0.5 text-[12px] text-zinc-400">
                              Von <strong className="text-zinc-200">{selectedEingang.beitrag.einreicherName}</strong>
                              {selectedKontakt && (
                                <>
                                  {' ('}
                                  {selectedKontaktHref ? (
                                    <a href={selectedKontaktHref} className="text-sky-300 underline underline-offset-2 hover:text-sky-200">
                                      {selectedKontakt}
                                    </a>
                                  ) : (
                                    selectedKontakt
                                  )}
                                  {')'}
                                </>
                              )}{' '}
                              · Dauer: <DauerAngabe sekunden={selectedEingang.beitrag.dauer} /> ·{' '}
                              {new Date(
                                selectedEingang.beitrag.eingereichtAm ?? selectedEingang.beitrag.erstelltAm,
                              ).toLocaleString('de-DE')}
                            </p>
                            <Link
                              to={`/beitrag/${selectedEingang.beitrag.id}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-1 inline-block text-[12px] text-sky-300 underline underline-offset-2 hover:text-sky-200"
                            >
                              Statusseite öffnen
                            </Link>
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
                              disabled={busy || eingangDatesInverted}
                              onClick={() =>
                                void handleApprove(selectedEingang.beitrag.id, selectedEingang.beitrag.aktualisiertAm)
                              }
                            >
                              <Check className="size-3.5" aria-hidden="true" />
                              <span>
                                {eingangDatesChanged && !eingangDatesInverted ? 'Freigeben inkl. Zeitraum' : 'Freigeben'}
                              </span>
                            </button>
                            <button
                              type="button"
                              className={ui.dangerGhost}
                              disabled={busy}
                              onClick={() => {
                                setError(null);
                                setRejectTarget(selectedEingang.beitrag);
                              }}
                            >
                              <Xmark className="size-3.5" aria-hidden="true" />
                              <span>Ablehnen</span>
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-end gap-3 rounded-md border border-white/10 bg-[#050507] p-3">
                          <DateRangePicker
                            idPrefix={`eingang-${selectedEingang.beitrag.id}`}
                            label="Abspielzeitraum"
                            von={eingangDates.von}
                            bis={eingangDates.bis}
                            onChange={({ von, bis }) =>
                              setEingangDatesDraft({ ...eingangDates, von, bis })
                            }
                            disabled={busy}
                          />
                          <WeekdayPicker
                            value={eingangDates.wochentage}
                            onChange={(wochentage) => setEingangDatesDraft({ ...eingangDates, wochentage })}
                            disabled={busy}
                          />
                          <button
                            type="button"
                            className={ui.secondary}
                            disabled={
                              busy || !eingangDatesChanged || eingangDatesInverted
                            }
                            onClick={() =>
                              void handleSaveBeitragDates(
                                selectedEingang.beitrag.id,
                                eingangDates.von || null,
                                eingangDates.bis || null,
                                eingangDates.wochentage,
                              )
                            }
                          >
                            <FloppyDisk className="size-3.5" aria-hidden="true" />
                            <span>Zeitraum speichern</span>
                          </button>
                        </div>

                        {eingangPreviewOpen && (
                          <PreviewProcessingStatus
                            key={selectedEingang.beitrag.id}
                            videos={timelineAssets(selectedEingang.assets, selectedEingang.beitrag.timeline)}
                          />
                        )}
                        {eingangPreviewOpen && (
                          <div className="flex flex-col overflow-hidden rounded-lg border border-white/10 bg-[#050507] md:h-[min(78vh,740px)]">
                            <TimelineEditor
                              key={selectedEingang.beitrag.id}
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

              {/* 2. Jetzt läuft */}
              <section aria-labelledby="sec-jetzt" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  {sectionHeading('sec-jetzt', AntennaSignal, 'Jetzt läuft')}
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={ui.badge}>
                      <span className={cn('size-1.5 rounded-full', online ? 'bg-emerald-400' : 'bg-red-400')} aria-hidden="true" />
                      <span>{online ? 'Online' : 'Offline'}</span>
                    </span>
                    <span className={ui.badge}>
                      <span
                        className={cn('size-1.5 rounded-full', ndi.dotClass)}
                        aria-hidden="true"
                      />
                      <span>{ndi.label}</span>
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
                      onClick={() => void handleToggleCalibration(false)}
                    >
                      Testbild beenden
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                  <div className="rounded-lg border border-white/10 bg-[#050507] p-3">
                    <LiveWallPreview previewKey={refreshKey} />
                  </div>

                  <div className="flex flex-col justify-between gap-4 rounded-lg border border-white/10 bg-[#09090b] p-4">
                    <div className="flex flex-col gap-2">
                      <span className={cn(ui.label, !online && 'text-amber-200')}>
                        {online ? 'Aktuelle Ausspielung' : heartbeat ? `Zuletzt gemeldet: ${heartbeat}` : 'Zuletzt gemeldet'}
                      </span>
                      {aktuelleStory ? (
                        <>
                          <h3 className={cn('text-[15px] font-semibold', online ? 'text-zinc-100' : 'text-zinc-400')}>
                            Instagram Story · @{aktuelleStory.channelHandle}
                          </h3>
                          {renderPosition(aktuelleStory.dauer)}
                        </>
                      ) : aktuellerBeitrag ? (
                        <>
                          <h3 className={cn('text-[15px] font-semibold', online ? 'text-zinc-100' : 'text-zinc-400')}>
                            {aktuellerBeitrag.titel}
                          </h3>
                          <p className="text-[12px] text-zinc-400">
                            Einreichende Person: <strong className="text-zinc-200">{aktuellerBeitrag.einreicherName}</strong>
                          </p>
                          {renderPosition(aktuellerBeitrag.dauer)}
                        </>
                      ) : (
                        <p className="text-[13px] text-zinc-500">
                          {online ? 'Aktuell kein Beitrag gemeldet.' : 'Kein Beitrag gemeldet.'}
                        </p>
                      )}
                    </div>

                    {nextUp && (
                      <div className="flex flex-col gap-1 border-t border-white/10 pt-3">
                        <span className={ui.label}>Als Nächstes</span>
                        <p className="text-[12px] text-zinc-300">
                          <strong className="text-zinc-100">{nextUp.titel}</strong>{' '}
                          <span className="font-mono text-zinc-400 tabular-nums">
                            frühestens ca. {formatClock(queueStarts.get(nextUp.id)!)} Uhr
                          </span>
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </section>

              {/* 3. Freigegebene Beiträge: Aktiv und Inaktiv */}
              <section aria-labelledby="sec-beitraege" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {sectionHeading('sec-beitraege', PlaylistPlay, 'Beiträge')}
                  <button
                    type="button"
                    disabled={busy || dashboard.renderListe.length === 0}
                    title="Plant alle freigegebenen Beiträge erneut zum Rendern ein (z. B. nach Cache-Verlust auf dem Mac)."
                    className={ui.secondary}
                    onClick={() => setConfirmRerenderOpen(true)}
                  >
                    <Refresh className="size-3.5" aria-hidden="true" />
                    <span>Alle neu rendern</span>
                  </button>
                </div>

                <ul className="flex flex-wrap gap-2 text-[12px]" aria-label="Status-Übersicht">
                  <li className={ui.badge}>
                    <span className="size-1.5 rounded-full bg-amber-400" aria-hidden="true" />
                    Muss gerendert werden: <span className="font-mono tabular-nums">{mussRendernCount}</span>
                  </li>
                  <li className={ui.badge}>
                    <span className="size-1.5 rounded-full bg-sky-400" aria-hidden="true" />
                    Wird gerendert: <span className="font-mono tabular-nums">{wirdGerendertCount}</span>
                  </li>
                  <li className={ui.badge}>
                    <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                    Bereit: <span className="font-mono tabular-nums">{bereitCount}</span>
                  </li>
                  {fehlerCount > 0 && (
                    <li className={ui.badge}>
                      <span className="size-1.5 rounded-full bg-red-400" aria-hidden="true" />
                      Render-Fehler: <span className="font-mono tabular-nums">{fehlerCount}</span>
                    </li>
                  )}
                </ul>

                <AdminQueueDndBoard
                  activeIds={dashboard.queue.map((q) => q.beitrag.id)}
                  inactiveIds={notInQueue.map((b) => b.id)}
                  canActivate={(id) =>
                    notInQueue.some((b) => b.id === id && b.status === 'freigegeben' && b.renderStatus === 'fertig')
                  }
                  isDisabled={(id) => busy || editingDateItem?.id === id}
                  sensors={queueSensors}
                  onReorderActive={(ids) => void handleReorderIds(ids)}
                  onDeactivate={(id) => void handleDragDeactivate(id)}
                  onActivateAt={(id, orderedIds) => void handleActivateAt(id, orderedIds)}
                  onDraggingChange={setQueueDragging}
                  getLabel={(id) =>
                    dashboard.queue.find((q) => q.beitrag.id === id)?.beitrag.titel ??
                    notInQueue.find((b) => b.id === id)?.titel ??
                    'Beitrag'
                  }
                  activeHeading={groupHeading('grp-aktiv', Play, 'Aktiv', dashboard.queue.length, 'Läuft in dieser Reihenfolge auf der Wand.', true)}
                  inactiveHeading={groupHeading('grp-inaktiv', Pause, 'Inaktiv', notInQueue.length, 'Läuft derzeit nicht auf der Wand.', false)}
                  activeEmpty={
                    <p className="rounded-lg border border-dashed border-white/10 p-4 text-[13px] text-zinc-400">
                      Kein aktiver Beitrag. Freigegebene Beiträge werden nach dem Rendern automatisch aktiv.
                    </p>
                  }
                  itemClassName={cn(ui.card, 'flex flex-wrap items-center justify-between gap-3')}
                  inactiveItemClassName="bg-[#09090b]"
                  renderActiveItem={(id, index, handle, lifted) => {
                    const beitrag = dashboard.queue.find((q) => q.beitrag.id === id)?.beitrag;
                    if (!beitrag) return null;
                    const inaktiv = abspielStatusById.get(beitrag.id) !== 'aktiv';
                    return (
                      <>
                        <div className="flex min-w-0 items-start gap-3 sm:flex-1">
                          <button
                            type="button"
                            {...handle}
                            aria-label={`${beitrag.titel} verschieben`}
                            title="Ziehen zum Sortieren"
                            disabled={busy || editingDateItem?.id === beitrag.id}
                            className={dragHandleClass}
                          >
                            <Menu className="size-4" aria-hidden="true" />
                          </button>
                          <span className="w-6 shrink-0 font-mono text-[12px] font-semibold text-zinc-400 tabular-nums">
                            {index + 1}.
                          </span>
                          <div className="flex min-w-0 flex-col gap-1.5">
                            <div>
                              <strong className="truncate text-[13px] text-zinc-100">{beitrag.titel}</strong>
                              <p className="text-[11px] text-zinc-400">
                                Von {beitrag.einreicherName} ·{' '}
                                <span className="font-mono tabular-nums">{beitrag.dauer.toFixed(1)} s</span>
                              </p>
                            </div>
                            {renderPipeline(beitrag, true)}
                          </div>
                        </div>

                        {!lifted && (
                          <>
                            <div className="ml-auto flex shrink-0 items-center gap-1.5">
                              {renderActionButton(beitrag)}
                              {renderDateEditButton(beitrag)}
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
                                title={inaktiv ? abspielInactiveHint(beitrag, abspielStatusById.get(beitrag.id)) : 'Jetzt abspielen'}
                                className={ui.secondary}
                                disabled={busy || inaktiv}
                                onClick={() => setPlayTarget(beitrag)}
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
                                    label: 'Deaktivieren',
                                    icon: <Pause className="size-3.5" aria-hidden="true" />,
                                    onSelect: () => void handleRemoveFromQueue(beitrag.id),
                                  },
                                  {
                                    id: 'archive',
                                    label: 'Archivieren',
                                    icon: <Archive className="size-3.5" aria-hidden="true" />,
                                    onSelect: () => setArchiveTarget(beitrag),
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
                            {renderDateEditor(beitrag)}
                          </>
                        )}
                        <RenderProgress beitrag={beitrag} />
                      </>
                    );
                  }}
                  renderInactiveItem={(id, handle, lifted) => {
                    const b = notInQueue.find((x) => x.id === id);
                    if (!b) return null;
                    return (
                      <>
                        <div className="flex min-w-0 items-start gap-3 sm:flex-1">
                          {handle ? (
                            <button
                              type="button"
                              {...handle}
                              aria-label={`${b.titel} verschieben`}
                              title="Nach „Aktiv“ ziehen"
                              disabled={busy || editingDateItem?.id === b.id}
                              className={dragHandleClass}
                            >
                              <Menu className="size-4" aria-hidden="true" />
                            </button>
                          ) : (
                            // Unfertige Beiträge lassen sich nicht aktivieren.
                            <span className="mt-0.5 shrink-0 text-zinc-700" title="Erst nach dem Rendern verschiebbar">
                              <Menu className="size-4" aria-hidden="true" />
                            </span>
                          )}
                          <div className="flex min-w-0 flex-col gap-1.5">
                            <div>
                              <strong className="text-[13px] text-zinc-100">{b.titel}</strong>
                              <p className="text-[11px] text-zinc-400">
                                Von {b.einreicherName} ·{' '}
                                <span className="font-mono tabular-nums">{b.dauer.toFixed(1)} s</span>
                              </p>
                            </div>
                            {renderPipeline(b, false)}
                          </div>
                        </div>
                        {!lifted && (
                          <div className="ml-auto flex shrink-0 items-center gap-1.5">
                            {renderActionButton(b)}
                            {renderDateEditButton(b)}
                            {b.renderStatus === 'fertig' && (
                              <button
                                type="button"
                                aria-label={`${b.titel} aktivieren`}
                                title="Aktivieren"
                                className={ui.primary}
                                disabled={busy}
                                onClick={() => void handleAddToQueue(b.id)}
                              >
                                <Play className="size-3.5" aria-hidden="true" />
                                <span className={ui.srLabel}>Aktivieren</span>
                              </button>
                            )}
                            <ActionMenu
                              triggerLabel={`Weitere Aktionen für ${b.titel}`}
                              triggerContent={<MoreHoriz className="size-4" aria-hidden="true" />}
                              disabled={busy}
                              items={[
                                {
                                  id: 'archive',
                                  label: 'Archivieren',
                                  icon: <Archive className="size-3.5" aria-hidden="true" />,
                                  onSelect: () => setArchiveTarget(b),
                                },
                                {
                                  id: 'delete',
                                  label: 'Löschen',
                                  icon: <Trash className="size-3.5" aria-hidden="true" />,
                                  destructive: true,
                                  separatorBefore: true,
                                  onSelect: () => setDeleteTarget(b),
                                },
                              ]}
                            />
                          </div>
                        )}
                        <RenderProgress beitrag={b} />
                        {!lifted && renderDateEditor(b)}
                      </>
                    );
                  }}
                />
              </section>
            </div>
          )}

          {tab === 'kalender' && (
            <section aria-labelledby="sec-kalender" className="flex flex-col gap-3">
              {sectionHeading('sec-kalender', Calendar, TAB_LABELS.kalender)}
              <AdminCalendarView
                activeBeitraege={dashboard.queue.map((q) => q.beitrag)}
                inactiveBeitraege={notInQueue}
                onEditSchedule={toggleDateEditor}
                renderEditor={renderDateEditor}
              />
            </section>
          )}

          {/* Archiv & Abgelehnt */}
          {tab === 'archiv' && (
            <section aria-labelledby="sec-archiv" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {sectionHeading('sec-archiv', Archive, 'Archiv & Abgelehnt', archivCount)}
                <button
                  type="button"
                  disabled={busy || archivCount === 0}
                  onClick={() => setConfirmArchiveCleanupOpen(true)}
                  className={ui.dangerGhost}
                >
                  <Erase className="size-3.5" aria-hidden="true" />
                  <span>Archiv leeren</span>
                </button>
              </div>
              {archivCount === 0 ? (
                <p className="rounded-lg border border-dashed border-white/10 p-4 text-[13px] text-zinc-500">
                  Keine archivierten oder abgelehnten Beiträge.
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {[...dashboard.archivierte, ...dashboard.abgelehnte].map((b) => {
                    const archivBadge = b.archivStatus ? ARCHIV_STATUS_LABELS[b.archivStatus] : null;
                    return (
                      <li
                        key={b.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-[#09090b] p-3"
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
                          {b.status === 'abgelehnt' && b.ablehnungsgrund && (
                            <p className="mt-1 break-words text-[12px] text-zinc-400">Begründung: {b.ablehnungsgrund}</p>
                          )}
                          {b.archivPfad && (
                            <p className="mt-1 break-all font-mono text-[11px] text-zinc-500">
                              Archivpfad: <code>{b.archivPfad}</code>
                            </p>
                          )}
                          {b.archivFehler && <p className="mt-1 text-[11px] text-red-400">{b.archivFehler}</p>}
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          {b.status === 'abgelehnt' && (
                            <button
                              type="button"
                              className={ui.secondary}
                              disabled={busy}
                              onClick={() => void handleRestore(b.id)}
                            >
                              <Undo className="size-3.5" aria-hidden="true" />
                              <span>Zurück in Eingang</span>
                            </button>
                          )}
                          {dashboard.archiveConfigured && b.archivStatus === 'warte_auf_video' && (
                            <button
                              type="button"
                              aria-label="Ohne Video exportieren"
                              title="Ohne Video exportieren"
                              className={ui.secondary}
                              disabled={busy}
                              onClick={() => void handleExportNoVideo(b.id)}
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
                                onClick={() => void handleRetryExport(b.id)}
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
              sseConnected={sseConnected}
            />
          )}

          {/* TAB: Einstellungen & Kalibrierung */}
          {tab === 'einstellungen' && (
            <section className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_1fr]">
              <div className="flex flex-col gap-4">
                {/* Über dem Formular: Das Renderfenster blendet dort Felder ein, der Schalter bleibt dabei stehen. */}
                <div
                  role="group"
                  aria-labelledby="grp-sofort"
                  className="flex flex-col gap-3 rounded-lg border border-white/10 bg-[#09090b] p-4"
                >
                  <h2 id="grp-sofort" className="text-[15px] font-semibold text-zinc-100">Wirkt sofort</h2>
                  <RenderWindowSwitch controller={controller} />
                  <div className="border-t border-white/10 pt-3">
                    <ProgressBarSwitch controller={controller} />
                  </div>
                </div>

                <form
                  onSubmit={submitSettings}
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
                          markSettingsDirty();
                          setFps(Number(e.target.value));
                        }}
                        className={ui.inputSm}
                      />
                    </label>
                    <label htmlFor="cfg-bezel" className="flex flex-col gap-1 text-[11px] text-zinc-400">
                      <span>Steg-Abstand (px)</span>
                      <input
                        id="cfg-bezel"
                        type="number"
                        min={0}
                        max={500}
                        value={bezelPx}
                        onChange={(e) => {
                          markSettingsDirty();
                          setBezelPx(Number(e.target.value));
                        }}
                        className={ui.inputSm}
                      />
                    </label>
                    <div className="col-span-full flex flex-col gap-1">
                      <label htmlFor="cfg-notfall" className="flex flex-col gap-1 text-[11px] text-zinc-400">
                        <span>Notfall-Beitrag</span>
                        <select
                          id="cfg-notfall"
                          aria-describedby="cfg-notfall-hint"
                          value={notfallId}
                          onChange={(e) => {
                            markSettingsDirty();
                            setNotfallId(e.target.value);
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
                      <p id="cfg-notfall-hint" className="text-[11px] text-zinc-400">
                        Wird auf der Wand gezeigt, wenn kein Beitrag aktiv ist.
                      </p>
                    </div>
                    {fenster.aktiv && (
                      <>
                        <label htmlFor="cfg-start" className="flex flex-col gap-1 text-[11px] text-zinc-400">
                          <span>Renderfenster Start (HH:MM)</span>
                          <input
                            id="cfg-start"
                            type="time"
                            value={renderStart}
                            onChange={(e) => {
                              markSettingsDirty();
                              setRenderStart(e.target.value);
                            }}
                            className={ui.inputSm}
                          />
                        </label>
                        <label htmlFor="cfg-end" className="flex flex-col gap-1 text-[11px] text-zinc-400">
                          <span>Renderfenster Ende (HH:MM)</span>
                          <input
                            id="cfg-end"
                            type="time"
                            value={renderEnde}
                            onChange={(e) => {
                              markSettingsDirty();
                              setRenderEnde(e.target.value);
                            }}
                            className={ui.inputSm}
                          />
                        </label>
                      </>
                    )}
                    <label htmlFor="cfg-archiv" className="col-span-full flex flex-col gap-1 text-[11px] text-zinc-400">
                      <span>Archiv-Zielordner</span>
                      <input
                        id="cfg-archiv"
                        type="text"
                        value={archivZiel}
                        onChange={(e) => {
                          markSettingsDirty();
                          setArchivZiel(e.target.value);
                        }}
                        className={ui.input}
                      />
                    </label>
                  </div>

                  <p className="text-[11px] text-zinc-500">
                    Hinweis: Das Speichern einer geänderten Bildrate (FPS) oder eines geänderten Steg-Abstands plant alle freigegebenen Beiträge zum erneuten Rendern ein.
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
                              markSettingsDirty();
                              const next = [...rotations] as typeof rotations;
                              next[idx] = e.target.value as (typeof rotations)[number];
                              setRotations(next);
                            }}
                            className={ui.selectSm}
                          >
                            <option value="cw">90° rechts (cw)</option>
                            <option value="ccw">90° links (ccw)</option>
                          </select>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-3">
                    {settingsDirty && (
                      <span id="cfg-ungespeichert" className="text-[12px] text-amber-300">
                        Ungespeicherte Änderungen
                      </span>
                    )}
                    <button
                      type="submit"
                      className={ui.primary}
                      disabled={busy}
                      aria-describedby={settingsDirty ? 'cfg-ungespeichert' : undefined}
                    >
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
                  <p className="font-mono text-[12px] text-zinc-300 tabular-nums">
                    Server-Medien: {formatBytes(dashboard.speicher.serverBytes)}
                  </p>
                  <p className="font-mono text-[12px] text-zinc-400 tabular-nums">
                    Mac-Player:{' '}
                    {dashboard.speicher.macUsedBytes !== null && dashboard.speicher.macFreeBytes !== null
                      ? `${formatBytes(dashboard.speicher.macUsedBytes)} belegt · ${formatBytes(dashboard.speicher.macFreeBytes)} frei`
                      : 'Keine Daten vom Mac'}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={busy}
                      className={ui.secondary}
                      onClick={() => void handleCleanupNow()}
                    >
                      <Erase className="size-3.5" aria-hidden="true" />
                      <span>Alte Dateien aufräumen</span>
                    </button>
                    {cleanupResult && (
                      <span className="text-[12px] text-zinc-400">{formatCleanupSummary(cleanupResult)}</span>
                    )}
                  </div>
                </div>
              </div>

              <div>
                <CalibrationPanel
                  bezelPx={bezelPx}
                  rotations={rotations}
                  unsaved={
                    bezelChanged ||
                    rotations.some((r, i) => r !== dashboard.einstellungen.drehungProMonitor[i])
                  }
                  active={Boolean(dashboard.kalibrierungAktiv)}
                  busy={busy}
                  onToggle={(nextActive) => {
                    if (nextActive) setConfirmCalibrationOpen(true);
                    else void handleToggleCalibration(false);
                  }}
                />
              </div>
            </section>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmArchiveCleanupOpen}
        onOpenChange={setConfirmArchiveCleanupOpen}
        title="Archiv & Abgelehnt endgültig löschen?"
        description="Alle archivierten und abgelehnten Beiträge sowie deren verbleibende Mediendateien auf dem Server werden sofort und unwiderruflich gelöscht. Bereits exportierte Archiv-Ordner bleiben erhalten."
        confirmLabel="Endgültig löschen"
        destructive={true}
        busy={busy}
        onConfirm={() => {
          setConfirmArchiveCleanupOpen(false);
          void handlePurgeArchiv();
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={`„${deleteTarget?.titel ?? ''}“ löschen?`}
        description="Der Beitrag wird samt Medien aus Wiedergabe, Render-Liste und Speicher gelöscht."
        confirmLabel="Endgültig löschen"
        busy={busy}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) {
            void handleDeleteBeitrag(target.id, target.titel);
          }
        }}
      />

      <ConfirmDialog
        open={rejectTarget !== null}
        onOpenChange={(open) => {
          if (!open && !busy && !rejecting) closeReject();
        }}
        title="Einreichung ablehnen?"
        description={`„${rejectTarget?.titel ?? ''}“ wird aus dem Eingang entfernt. Die Begründung wird auf der Statusseite des Beitrags angezeigt.`}
        confirmLabel="Ablehnen"
        destructive
        busy={busy || rejecting}
        confirmDisabled={rejectRemoved || rejectChanged}
        onConfirm={async () => {
          if (!rejectTarget) return;
          // Erst bei Erfolg schließen, damit der getippte Grund bei einem Fehler erhalten bleibt.
          setRejecting(true);
          try {
            const ok = await handleReject(
              rejectTarget.id,
              rejectReason.trim() || null,
              rejectTarget.aktualisiertAm,
            );
            if (ok) closeReject();
          } finally {
            setRejecting(false);
          }
        }}
      >
        {error && (
          <p role="alert" className="mt-3 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-300">
            {error}
          </p>
        )}
        {!busy && !rejecting && (rejectRemoved || rejectChanged) && (
          <p role="status" className="mt-3 rounded-md border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[12px] text-amber-200">
            {rejectRemoved
              ? 'Dieser Beitrag ist nicht mehr im Eingang.'
              : 'Der Beitrag wurde zwischenzeitlich geändert. Bitte Dialog schließen und die neue Fassung prüfen.'}
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Häufige Gründe">
          {REJECTION_REASON_PRESETS.map((preset) => {
            const active = rejectReason === preset;
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={active}
                className={cn(ui.chip, active && ui.chipActive)}
                onClick={() => setRejectReason(active ? '' : preset)}
              >
                {preset}
              </button>
            );
          })}
        </div>
        <textarea
          aria-label="Ablehnungsgrund (optional)"
          placeholder="Ablehnungsgrund (optional)"
          maxLength={500}
          rows={3}
          value={rejectReason}
          onChange={(e) => setRejectReason(e.target.value)}
          className={cn(ui.input, 'mt-2 h-auto resize-none py-2 sm:h-auto')}
        />
      </ConfirmDialog>

      <ConfirmDialog
        open={playTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPlayTarget(null);
        }}
        title="Sofort abspielen?"
        description={`„${playTarget?.titel ?? ''}“ unterbricht die laufende Wiedergabe auf der Videowand.`}
        confirmLabel="Jetzt abspielen"
        destructive={false}
        busy={busy}
        onConfirm={() => {
          const target = playTarget;
          setPlayTarget(null);
          if (target) void handlePlayNow(target.id);
        }}
      />

      <ConfirmDialog
        open={archiveTarget !== null}
        onOpenChange={(open) => {
          if (!open) setArchiveTarget(null);
        }}
        title="Beitrag archivieren?"
        description={`„${archiveTarget?.titel ?? ''}“ wird aus der Wiedergabe genommen und ins Archiv verschoben.`}
        confirmLabel="Archivieren"
        destructive={false}
        busy={busy}
        onConfirm={() => {
          const target = archiveTarget;
          setArchiveTarget(null);
          if (target) void handleArchive(target.id);
        }}
      />

      <ConfirmDialog
        open={confirmRerenderOpen}
        onOpenChange={setConfirmRerenderOpen}
        title="Alle Beiträge neu rendern?"
        description="Alle freigegebenen Beiträge werden erneut zum Rendern eingeplant. Das kann einige Zeit dauern."
        confirmLabel="Alle neu rendern"
        destructive={false}
        busy={busy}
        onConfirm={() => {
          setConfirmRerenderOpen(false);
          void handleRerenderAll();
        }}
      />

      <ConfirmDialog
        open={confirmCalibrationOpen}
        onOpenChange={setConfirmCalibrationOpen}
        title="Testbild aktivieren?"
        description="Das Kalibrierungs-Testbild ersetzt vorübergehend die Wiedergabe auf der Videowand, bis es beendet wird."
        confirmLabel="Testbild aktivieren"
        destructive={false}
        busy={busy}
        onConfirm={() => {
          setConfirmCalibrationOpen(false);
          void handleToggleCalibration(true);
        }}
      />

      <ConfirmDialog
        open={confirmSettingsOpen}
        onOpenChange={setConfirmSettingsOpen}
        title="Alles neu rendern?"
        description={`${[
          ...(bezelChanged ? [`Steg-Abstand: ${baseBezelPx} → ${bezelPx} px`] : []),
          ...(fpsChanged ? [`Bildrate: ${baseFps} → ${fps} FPS`] : []),
        ].join(', ')}. Alle freigegebenen Beiträge und Instagram-Stories werden neu gerendert. Das kann einige Zeit dauern.`}
        confirmLabel="Speichern und neu rendern"
        destructive={false}
        busy={busy}
        onConfirm={() => {
          setConfirmSettingsOpen(false);
          void handleSaveSettings({ preventDefault() {} } as FormEvent);
        }}
      />

      <ConfirmDialog
        open={confirmLogoutOpen}
        onOpenChange={setConfirmLogoutOpen}
        title="Abmelden?"
        description="Ungespeicherte Einstellungen gehen verloren. Du kannst dich jederzeit wieder anmelden."
        confirmLabel="Abmelden"
        destructive
        onConfirm={() => {
          setConfirmLogoutOpen(false);
          void handleLogout();
        }}
      />
    </main>
  );
}
