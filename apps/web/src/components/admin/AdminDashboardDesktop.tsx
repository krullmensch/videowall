import { formatAbspielzeitraum } from '@videowand/shared';
import type { Beitrag } from '@videowand/shared';
import {
  AntennaSignal,
  Archive,
  ArrowDown,
  ArrowUp,
  Calendar,
  Check,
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
  Play,
  PlaylistPlay,
  PlaylistPlus,
  Refresh,
  Settings,
  Trash,
  Xmark,
} from 'iconoir-react';
import { KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { SortableQueueList } from './SortableQueueList';
import { LiveWallPreview } from './LiveWallPreview';
import type { AdminDashboardController } from '../../hooks/useAdminDashboardController';
import { ProgressBarSwitch } from './ProgressBarSwitch';
import {
  ABSPIEL_INACTIVE_HINT,
  ARCHIV_STATUS_LABELS,
  abspielBadgeText,
  TAB_LABELS,
  deriveDashboardView,
  formatBytes,
  formatClock,
  formatCleanupSummary,
  formatTime,
  pipelineStatus,
  renderPlanText,
  type Tab,
  ndiBadge,
} from '../../lib/adminFormat';
import { cn, ui } from '../../lib/ui';
import { CalibrationPanel } from '../CalibrationPanel';
import { DateRangePicker } from '../DateRangePicker';
import { HeaderActions } from '../HeaderSlot';
import { InstagramStoriesTab } from '../InstagramStoriesTab';
import { TimelineEditor } from '../TimelineEditor';
import { ActionMenu } from '../ui/ActionMenu';
import { ConfirmDialog } from '../ui/ConfirmDialog';

export interface AdminDashboardDesktopProps {
  controller: AdminDashboardController;
}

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
    handleReorder,
    handleReorderIds,
    setQueueDragging,
    handleSaveSettings,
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
    handleRefresh,
    handleLogout,
  } = controller;

  if (!dashboard) return null;

  const view = deriveDashboardView(dashboard);
  const {
    finishedBeitraege,
    unqueuedPending,
    unqueuedFinished,
    etaById: queueStarts,
    abspielStatusById,
    alsNaechstes,
    fensterStart,
    fensterEnde,
    mussRendernCount,
    wirdGerendertCount,
    bereitCount,
    fehlerCount,
    archivCount,
  } = view;
  const { playerStatus, aktuellerBeitrag, aktuelleStory, online, currentPlayingId, playbackPos, playbackPercent } =
    view.jetztLaufend;
  const ndi = ndiBadge(playerStatus);
  const nextUp = alsNaechstes?.beitrag;

  const selectedEingang =
    dashboard.eingang.find((e) => e.beitrag.id === selectedEingangId) ?? dashboard.eingang[0] ?? null;
  const eingangDates =
    selectedEingang && eingangDatesDraft?.id === selectedEingang.beitrag.id
      ? eingangDatesDraft
      : {
          id: selectedEingang?.beitrag.id ?? '',
          von: selectedEingang?.beitrag.abspielVon ?? '',
          bis: selectedEingang?.beitrag.abspielBis ?? '',
        };

  const navItems: { key: Tab; label: string; count?: number; icon: typeof AntennaSignal }[] = [
    { key: 'uebersicht', label: TAB_LABELS.uebersicht, icon: PlaylistPlay },
    { key: 'archiv', label: `${TAB_LABELS.archiv} (${archivCount})`, count: archivCount, icon: Archive },
    { key: 'instagram', label: TAB_LABELS.instagram, icon: Instagram },
    { key: 'einstellungen', label: TAB_LABELS.einstellungen, icon: Settings },
  ];
  const vorschauLabel = eingangPreviewOpen ? 'Vorschau schließen' : 'Vorschau ansehen';

  /** Status-Badge, Zeitplan, Fortschritt und Fehler eines Beitrags in der Warteschlange. */
  const renderPipeline = (b: Beitrag, inQueue: boolean) => {
    const info = pipelineStatus(b);
    const plan = renderPlanText(b, fensterStart, fensterEnde);
    const start = queueStarts.get(b.id);
    const isLive = currentPlayingId === b.id;
    const zeitraum = formatAbspielzeitraum(b.abspielVon, b.abspielBis);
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
          {plan && <span>Render: {plan}</span>}
          {inQueue && !isLive && start !== undefined && (
            <span title="Geschätzt aus der Warteschlangen-Reihenfolge; eingeschobene Instagram-Stories verschieben die Zeit nach hinten.">
              Abspielen: <span className="font-mono tabular-nums">frühestens ca. {formatClock(start)} Uhr</span>
            </span>
          )}
          {inQueue && !isLive && start === undefined && (
            <span>
              {online
                ? 'Abspielzeit wird berechnet, sobald ein Warteschlangen-Beitrag läuft'
                : 'Abspielzeit unbekannt (Player offline)'}
            </span>
          )}
          {!inQueue && b.renderStatus === 'fertig' && <span>Noch nicht für die Wiedergabe eingeplant</span>}
        </p>
        {b.renderStatus === 'laeuft' && (
          <div className="flex items-center gap-2">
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
          <p className="text-[11px] text-red-400">{b.renderFehler}</p>
        )}
      </div>
    );
  };

  const renderActionButton = (b: Beitrag) => {
    if (b.renderStatus !== 'geplant' && b.renderStatus !== 'fehler') return null;
    const label = b.renderStatus === 'fehler' ? 'Erneut versuchen' : 'Sofort rendern';
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        className={ui.secondary}
        disabled={busy || (b.renderStatus === 'geplant' && b.sofortRendern)}
        onClick={() => void handleSofortRendern(b.id)}
      >
        <Refresh className="size-3.5" aria-hidden="true" />
        <span className={ui.srLabel}>{label}</span>
      </button>
    );
  };

  const toggleDateEditor = (b: Beitrag) =>
    setEditingDateItem((cur) => (cur?.id === b.id ? null : { id: b.id, von: b.abspielVon ?? '', bis: b.abspielBis ?? '' }));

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
    const { von, bis } = editingDateItem;
    return (
      <div className="flex w-full flex-wrap items-center gap-2 border-t border-white/10 pt-3">
        <DateRangePicker
          compact
          idPrefix={`queue-${b.id}`}
          label="Abspielzeitraum"
          von={von}
          bis={bis}
          onChange={(next) => setEditingDateItem({ id: b.id, ...next })}
          disabled={busy}
        />
        <button
          type="button"
          className={ui.secondary}
          disabled={busy || Boolean(von && bis && bis < von)}
          onClick={() => void handleSaveBeitragDates(b.id, von || null, bis || null)}
        >
          Speichern
        </button>
        <button type="button" className={ui.ghost} disabled={busy} onClick={() => setEditingDateItem(null)}>
          Abbrechen
        </button>
      </div>
    );
  };

  const sectionHeading = (id: string, Icon: typeof AntennaSignal, title: string, count?: number) => (
    <h2 id={id} className="flex items-center gap-2 text-[15px] font-semibold text-zinc-100">
      <Icon className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
      <span>{title}</span>
      {count !== undefined && (
        <span className="font-mono text-[12px] font-normal text-zinc-500 tabular-nums">{count}</span>
      )}
    </h2>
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
          onClick={() => void handleLogout()}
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
                aria-current={active ? 'page' : undefined}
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

          {tab === 'uebersicht' && (
            <div className="flex flex-col gap-8">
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
                      {dashboard.eingang.map(({ beitrag }) => {
                        const isSel = selectedEingang?.beitrag.id === beitrag.id;
                        return (
                          <li key={beitrag.id}>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedEingangId(beitrag.id);
                                setEingangPreviewOpen(false);
                                setEingangDatesDraft(null);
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
                              {formatAbspielzeitraum(beitrag.abspielVon, beitrag.abspielBis) && (
                                <span className="truncate text-[11px] text-zinc-400">
                                  Abspielzeitraum: {formatAbspielzeitraum(beitrag.abspielVon, beitrag.abspielBis)}
                                </span>
                              )}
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
                              onClick={() => void handleApprove(selectedEingang.beitrag.id)}
                            >
                              <Check className="size-3.5" aria-hidden="true" />
                              <span>Freigeben</span>
                            </button>
                            <button
                              type="button"
                              className={ui.dangerGhost}
                              disabled={busy}
                              onClick={() => void handleReject(selectedEingang.beitrag.id)}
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
                              setEingangDatesDraft({ id: selectedEingang.beitrag.id, von, bis })
                            }
                            disabled={busy}
                          />
                          <button
                            type="button"
                            className={ui.secondary}
                            disabled={
                              busy ||
                              (eingangDates.von === (selectedEingang.beitrag.abspielVon ?? '') &&
                                eingangDates.bis === (selectedEingang.beitrag.abspielBis ?? '')) ||
                              Boolean(eingangDates.von && eingangDates.bis && eingangDates.bis < eingangDates.von)
                            }
                            onClick={() =>
                              void handleSaveBeitragDates(
                                selectedEingang.beitrag.id,
                                eingangDates.von || null,
                                eingangDates.bis || null,
                              )
                            }
                          >
                            <FloppyDisk className="size-3.5" aria-hidden="true" />
                            <span>Zeitraum speichern</span>
                          </button>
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

              {/* 3. Warteschlange */}
              <section aria-labelledby="sec-warteschlange" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {sectionHeading('sec-warteschlange', PlaylistPlay, 'Warteschlange', dashboard.queue.length)}
                  <button
                    type="button"
                    disabled={busy || dashboard.renderListe.length === 0}
                    title="Plant alle freigegebenen Beiträge erneut zum Rendern ein (z. B. nach Cache-Verlust auf dem Mac)."
                    className={ui.secondary}
                    onClick={() => void handleRerenderAll()}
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

                <h3 className={ui.label}>Wiedergabe-Reihenfolge</h3>
                {dashboard.queue.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-white/10 p-4 text-[13px] text-zinc-500">
                    Die Warteschlange ist leer. Fertig gerenderte Beiträge erscheinen hier automatisch.
                  </p>
                ) : (
                  <SortableQueueList
                    ids={dashboard.queue.map((q) => q.beitrag.id)}
                    sensors={queueSensors}
                    isDisabled={(id) => busy || editingDateItem?.id === id}
                    onReorder={(ids) => void handleReorderIds(ids)}
                    onDraggingChange={setQueueDragging}
                    getLabel={(id) => dashboard.queue.find((q) => q.beitrag.id === id)?.beitrag.titel ?? 'Beitrag'}
                    className="flex flex-col gap-2"
                    itemClassName={cn(ui.card, 'flex flex-wrap items-center justify-between gap-3')}
                    renderItem={(id, index, handle, lifted) => {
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
                              className="mt-0.5 shrink-0 cursor-grab touch-none rounded text-zinc-600 hover:text-zinc-300 active:cursor-grabbing disabled:cursor-default"
                            >
                              <Drag className="size-4" aria-hidden="true" />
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
                                  title={inaktiv ? ABSPIEL_INACTIVE_HINT : 'Jetzt abspielen'}
                                  className={ui.secondary}
                                  disabled={busy || inaktiv}
                                  onClick={() => void handlePlayNow(beitrag.id)}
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
                                      onSelect: () => void handleRemoveFromQueue(beitrag.id),
                                    },
                                    {
                                      id: 'archive',
                                      label: 'Archivieren',
                                      icon: <Archive className="size-3.5" aria-hidden="true" />,
                                      onSelect: () => void handleArchive(beitrag.id),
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
                        </>
                      );
                    }}
                  />
                )}

                {(unqueuedPending.length > 0 || unqueuedFinished.length > 0) && (
                  <>
                    <h3 className={cn(ui.label, 'mt-2')}>Noch nicht in der Wiedergabe</h3>
                    <ul className="flex flex-col gap-2">
                      {[...unqueuedPending, ...unqueuedFinished].map((b) => (
                        <li
                          key={b.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-[#09090b] p-3"
                        >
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
                          <div className="ml-auto flex shrink-0 items-center gap-1.5">
                            {renderActionButton(b)}
                            {renderDateEditButton(b)}
                            {b.renderStatus === 'fertig' && (
                              <button
                                type="button"
                                aria-label="In Warteschlange"
                                title="In Warteschlange"
                                className={ui.primary}
                                disabled={busy}
                                onClick={() => void handleAddToQueue(b.id)}
                              >
                                <PlaylistPlus className="size-3.5" aria-hidden="true" />
                                <span className={ui.srLabel}>In Warteschlange</span>
                              </button>
                            )}
                          </div>
                          {renderDateEditor(b)}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
            </div>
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
                  <span>Aufräumen</span>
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
                          markSettingsDirty();
                          setFps(Number(e.target.value));
                        }}
                        className={ui.inputSm}
                      />
                    </label>
                    <label htmlFor="cfg-notfall" className="flex flex-col gap-1 text-[11px] text-zinc-400">
                      <span>Notfall-Beitrag</span>
                      <select
                        id="cfg-notfall"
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
                    <label htmlFor="cfg-start" className="flex flex-col gap-1 text-[11px] text-zinc-400">
                      <span>Render-Fenster Start (HH:MM)</span>
                      <input
                        id="cfg-start"
                        type="text"
                        value={renderStart}
                        onChange={(e) => {
                          markSettingsDirty();
                          setRenderStart(e.target.value);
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
                        value={renderEnde}
                        onChange={(e) => {
                          markSettingsDirty();
                          setRenderEnde(e.target.value);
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
                          markSettingsDirty();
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
                              markSettingsDirty();
                              const next = [...rotations] as typeof rotations;
                              next[idx] = e.target.value as (typeof rotations)[number];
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

                  <div className="border-t border-white/10 pt-3">
                    <ProgressBarSwitch controller={controller} />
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
                  onToggle={(nextActive) => void handleToggleCalibration(nextActive)}
                />
              </div>
            </section>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmArchiveCleanupOpen}
        onOpenChange={setConfirmArchiveCleanupOpen}
        title="Archiv & Abgelehnt sofort aufräumen?"
        description="Alle archivierten und abgelehnten Beiträge sowie deren verbleibende Mediendateien auf dem Server werden sofort und unwiderruflich gelöscht. Bereits exportierte Archiv-Ordner bleiben erhalten."
        confirmLabel="Sofort aufräumen"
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
        description="Der Beitrag wird samt Medien aus Warteschlange, Render-Liste und Speicher gelöscht."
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
    </main>
  );
}
