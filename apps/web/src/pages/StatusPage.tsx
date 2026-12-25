import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import {
  computeTimelineDuration,
  formatAbspielzeitraum,
  type Beitrag,
  type BeitragStatus,
  type Clip,
  type ClipBereich,
  type RenderStatus,
  type Timeline,
} from '@videowand/shared';
import {
  Check,
  Copy,
  FloppyDisk,
  MediaImage,
  MoreHoriz,
  PauseSolid,
  PlaySolid,
  SendDiagonal,
  ShareIos,
  SkipPrev,
  Trash,
  Xmark,
} from 'iconoir-react';
import { ApiError, beitragPreviewUrl, zurueckziehen } from '../api/client';
import { AutosaveStatus } from '../components/AutosaveStatus';
import { DateRangePicker } from '../components/DateRangePicker';
import { HeaderActions } from '../components/HeaderSlot';
import { MediaLibrary } from '../components/MediaLibrary';
import { MobileStudio } from '../components/mobile/MobileStudio';
import { PreviewProcessingStatus } from '../components/PreviewProcessingStatus';
import { PreviewProgressBar } from '../components/PreviewProgressBar';
import { RenderFehler } from '../components/RenderFehler';
import {
  CONFLICT_MESSAGE,
  ClipInspector,
  MultiClipInspector,
  LayoutTemplates,
  TimelineEditor,
  type TimelineEditorHandle,
} from '../components/TimelineEditor';
import { ActionMenu } from '../components/ui/ActionMenu';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { showToast } from '../components/ui/Toaster';
import { WallPreviewCanvas, formatTime, type WallPreviewCanvasHandle } from '../components/WallPreviewCanvas';
import { useDesktopTimelineActions } from '../hooks/useDesktopTimelineActions';
import { useDesktopUploadPlacement } from '../hooks/useDesktopUploadPlacement';
import { useIsMobile } from '../hooks/useIsMobile';
import { usePlayback } from '../hooks/usePlayback';
import { useStudioController } from '../hooks/useStudioController';
import { useUploadQueue } from '../hooks/useUploadQueue';
import { subscribeSse } from '../lib/sse';
import { cn, ui } from '../lib/ui';
import { applyClipEdit, deleteClips, lengthEditClipIds, selectedSyncGroup, setClipsBereich } from '../lib/timelineOps';

const EMPTY_TIMELINE: Timeline = { version: 1, clips: [] };
const LOCKED_TEXT = 'Dieser Beitrag wurde bereits geprüft und kann nicht mehr geändert werden.';

const STATUS_LABELS: Record<BeitragStatus, string> = {
  entwurf: 'Entwurf',
  eingereicht: 'Eingereicht',
  freigegeben: 'Freigegeben',
  abgelehnt: 'Abgelehnt',
  archiviert: 'Archiviert',
};

const STATUS_DOT: Record<BeitragStatus, string> = {
  entwurf: 'bg-zinc-400',
  eingereicht: 'bg-sky-400',
  freigegeben: 'bg-emerald-400',
  abgelehnt: 'bg-red-400',
  archiviert: 'bg-zinc-500',
};

function renderStatusText(status: RenderStatus, fortschritt?: number): string {
  switch (status) {
    case 'ausstehend':
      return 'Wartet auf Freigabe';
    case 'geplant':
      return 'Render-Auftrag geplant';
    case 'laeuft':
      return `Wird gerendert (${Math.round(fortschritt ?? 0)} %)`;
    case 'fertig':
      return 'Fertig gerendert';
    case 'fehler':
      return 'Rendern fehlgeschlagen';
  }
}

type SchrittZustand = 'fertig' | 'aktuell' | 'fehler' | 'offen';

/** Weg eines eingereichten Beitrags bis zur Videowand; nur Schritte, die der Server wirklich kennt. */
function einreichungsSchritte({
  status,
  renderStatus,
}: Pick<Beitrag, 'status' | 'renderStatus'>): Array<{ label: string; zustand: SchrittZustand }> | null {
  if (status === 'entwurf' || status === 'archiviert') return null;
  const freigegeben = status === 'freigegeben';
  const gerendert = freigegeben && renderStatus === 'fertig';
  return [
    { label: 'Eingereicht', zustand: 'fertig' },
    { label: 'Prüfung', zustand: freigegeben ? 'fertig' : status === 'abgelehnt' ? 'fehler' : 'aktuell' },
    {
      label: 'Rendern',
      zustand: gerendert ? 'fertig' : !freigegeben ? 'offen' : renderStatus === 'fehler' ? 'fehler' : 'aktuell',
    },
    { label: 'Bereit', zustand: gerendert ? 'fertig' : 'offen' },
  ];
}

const SCHRITT_TEXT: Record<SchrittZustand, string> = {
  fertig: 'erledigt',
  aktuell: 'aktueller Schritt',
  fehler: 'nicht erfolgreich',
  offen: 'steht noch aus',
};

const SCHRITT_PUNKT: Record<SchrittZustand, string> = {
  fertig: 'border-emerald-400 bg-emerald-400 text-black',
  aktuell: 'border-sky-400 bg-sky-400/15',
  fehler: 'border-red-400 bg-red-400 text-black',
  offen: 'border-white/25',
};

function EinreichungsSchritte({ beitrag }: { beitrag: Beitrag }) {
  const schritte = einreichungsSchritte(beitrag);
  if (!schritte) return null;
  return (
    <ol data-testid="submission-steps" aria-label="Stand der Einreichung" className="mt-4 grid grid-cols-4">
      {schritte.map(({ label, zustand }, i) => (
        <li
          key={label}
          data-state={zustand}
          aria-current={zustand === 'aktuell' ? 'step' : undefined}
          className="relative flex flex-col items-center gap-1.5"
        >
          {i > 0 && (
            <span
              className={cn(
                'absolute top-3 right-1/2 mr-4 h-px w-[calc(100%-2rem)]',
                zustand === 'offen' ? 'bg-white/15' : 'bg-white/45',
              )}
              aria-hidden="true"
            />
          )}
          <span
            className={cn('flex size-6 items-center justify-center rounded-full border', SCHRITT_PUNKT[zustand])}
            aria-hidden="true"
          >
            {zustand === 'fertig' && <Check className="size-4" />}
            {zustand === 'fehler' && <Xmark className="size-4" />}
            {zustand === 'aktuell' && <span className="size-2 animate-pulse rounded-full bg-sky-400" />}
          </span>
          <span className={cn('text-[12px]', zustand === 'offen' ? 'text-zinc-400' : 'font-medium text-zinc-100')}>
            {label}
          </span>
          <span className="sr-only">{SCHRITT_TEXT[zustand]}</span>
        </li>
      ))}
    </ol>
  );
}

const RENDER_HINWEIS: Partial<Record<RenderStatus, string>> = {
  ausstehend: 'Der Beitrag ist freigegeben. Das Rendern ist noch nicht geplant.',
  geplant: 'Der Beitrag ist freigegeben. Das Rendern für die Videowand startet automatisch.',
  laeuft: 'Der Beitrag wird für die Videowand gerendert.',
  fertig: 'Fertig gerendert. Der Beitrag steht für die Videowand bereit.',
};

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function canUseWebShare(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof window !== 'undefined' &&
    window.isSecureContext
  );
}

const RENDER_POLL_MS = 5000;
const RENDER_POLL_MAX = 120;

export function StatusPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const justSubmitted = Boolean((location.state as { justSubmitted?: boolean } | null)?.justSubmitted);

  const isMobile = useIsMobile();
  // The controller owns the single getBeitrag() fetch for this page (draft and submitted views).
  const controller = useStudioController({
    initialBeitragId: id,
    persistDraft: false,
    autoSaveEnabled: true,
  });
  const uploadQueue = useUploadQueue({
    ensureBeitrag: controller.ensureBeitrag,
    onReloadAssets: () => controller.reloadBeitrag(),
    onNotifyError: (msg) => showToast({ title: msg }),
    onNotifyWarning: (msg) => showToast({ title: msg }),
  });

  const {
    bezelPx,
    loadedBeitrag: beitrag,
    loadingDraft: loading,
    loadError,
    assets,
    selectedAssetIds,
    toggleSelectAsset,
    selectedClipId,
    setSelectedClipId,
    selectedClipIds,
    setSelectedClipIds,
    inspectorConflict,
    setInspectorConflict,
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
    timeline,
    setTimeline,
    busy: controllerBusy,
    error,
    setError,
    notice,
    setNotice,
    reloadBeitrag,
    reloadFromServer,
    setHasActiveUploads,
  } = controller;

  const editorRef = useRef<TimelineEditorHandle>(null);
  const isDraft = beitrag?.status === 'entwurf';
  const { insertChecked, quickInsert, applyFullWall, applyThreeMonitors, mediaPrompt } = useDesktopTimelineActions(
    controller,
    editorRef,
    { paused: !isDraft },
  );

  const [fieldErrors, setFieldErrors] = useState<{ titel?: string; einreicherName?: string }>({});
  const [withdrawBusy, setWithdrawBusy] = useState(false);
  const [withdrawn, setWithdrawn] = useState(false);
  const [confirmWithdrawOpen, setConfirmWithdrawOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const busy = controllerBusy || withdrawBusy;

  useEffect(() => {
    setHasActiveUploads(uploadQueue.hasActiveUploads);
  }, [setHasActiveUploads, uploadQueue.hasActiveUploads]);

  const load = useCallback(async () => {
    try {
      await reloadFromServer();
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Beitrag konnte nicht geladen werden.');
    }
  }, [reloadFromServer, setError]);

  // Instant updates for the status view; drafts are edited locally and never reloaded.
  const pollStatus = beitrag?.status;
  const pollRenderStatus = beitrag?.renderStatus;
  const liveUpdates = Boolean(id) && pollStatus !== undefined && pollStatus !== 'entwurf';
  const sseConnectedRef = useRef(false);
  useEffect(() => {
    if (!id || !liveUpdates) return;
    const reload = () => void reloadBeitrag(id).catch(() => undefined);
    return subscribeSse(`/api/beitraege/${encodeURIComponent(id)}/events`, {
      onEvent: reload,
      onOpen: reload,
      onStatusChange: (connected) => {
        sseConnectedRef.current = connected;
      },
    });
  }, [id, liveUpdates, reloadBeitrag]);

  // Fallback poll while the review or the rendering is still pending.
  const awaiting =
    pollStatus === 'eingereicht' ||
    (pollStatus === 'freigegeben' && pollRenderStatus !== 'fertig' && pollRenderStatus !== 'fehler');
  const pollCountRef = useRef(0);
  useEffect(() => {
    pollCountRef.current = 0;
  }, [id, pollStatus]);
  useEffect(() => {
    if (!id || !awaiting) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      // The cap only applies while the event stream can still report the change.
      if (pollCountRef.current >= RENDER_POLL_MAX && sseConnectedRef.current) return;
      pollCountRef.current += 1;
      void reloadBeitrag(id).catch(() => undefined);
    }, RENDER_POLL_MS);
    return () => window.clearInterval(timer);
  }, [id, awaiting, pollStatus, reloadBeitrag]);

  const { handleUploadFiles } = useDesktopUploadPlacement({
    uploadQueue,
    assets,
    beitragId: controller.beitragId,
    timeline,
    setTimeline,
    setSelectedClipIds,
    paused: !isDraft,
    editorRef,
  });
  // Hook muss vor allen frühen Returns stehen; treibt die Vorschau nach dem Einreichen
  const submittedPlayback = usePlayback(
    isDraft ? 0 : computeTimelineDuration(beitrag?.timeline ?? EMPTY_TIMELINE),
    { loop: true },
  );

  const submittedCanvasRef = useRef<WallPreviewCanvasHandle | null>(null);
  const pauseSubmitted = submittedPlayback.pause;
  const handlePlaybackBlocked = useCallback(() => {
    pauseSubmitted();
    showToast({
      id: 'status-playback-blocked',
      title: 'Der Browser hat die Wiedergabe blockiert. Tippe noch einmal auf Abspielen oder schalte den Stromsparmodus aus.',
    });
  }, [pauseSubmitted]);
  const submittedTimeline = beitrag?.timeline;
  const timelineVideos = useMemo(() => {
    const used = new Set(submittedTimeline?.clips.map((c) => c.assetId));
    return assets.filter((a) => a.typ === 'video' && used.has(a.id));
  }, [assets, submittedTimeline]);

  if (!id) {
    return (
      <main className="mx-auto max-w-xl p-6">
        <div className="rounded-md border border-red-500/30 bg-red-500/10 p-3 text-[13px] text-red-300">
          Ungültiger Beitrags-Link.
        </div>
      </main>
    );
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-xl p-6">
        <p className="text-[13px] text-zinc-400">Lade Beitrag…</p>
      </main>
    );
  }

  if (withdrawn) {
    return (
      <main className="mx-auto flex max-w-lg flex-col gap-3 p-6">
        <section className={ui.card}>
          <h1 className="text-[16px] font-semibold text-zinc-50">Beitrag wurde zurückgezogen</h1>
          <p className="mt-1 text-[13px] text-zinc-400">Alle hochgeladenen Dateien wurden gelöscht.</p>
          <div className="mt-4">
            <Link to="/" className={ui.primary}>
              Neuen Beitrag einreichen
            </Link>
          </div>
        </section>
      </main>
    );
  }

  if (!beitrag) {
    return (
      <main className="mx-auto flex max-w-lg flex-col gap-3 p-6">
        <div className="rounded-md border border-red-500/30 bg-red-500/10 p-3 text-[13px] text-red-300" role="alert">
          {loadError ?? error ?? 'Beitrag nicht gefunden.'}
        </div>
        <div>
          <Link to="/" className={ui.secondary}>
            Zur Startseite
          </Link>
        </div>
      </main>
    );
  }

  const privateLink = `${window.location.origin}/beitrag/${beitrag.id}`;
  const shareAvailable = canUseWebShare();

  const handleCopyLink = async () => {
    const ok = await copyTextToClipboard(privateLink);
    if (!ok) {
      setCopied(false);
      showToast({ title: 'Link konnte nicht kopiert werden.' });
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
    if (isMobile) showToast({ id: 'status-link-copied', title: 'Status-Link kopiert.', durationMs: 2500 });
  };

  const handleShareLink = async () => {
    try {
      await navigator.share({ title: beitrag.titel || 'Videowand-Beitrag', url: privateLink });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      showToast({ title: 'Link konnte nicht geteilt werden.' });
    }
  };

  const handleSave = async () => {
    await controller.saveDraft({ notice: 'Änderungen gespeichert.', errorMessage: 'Speichern fehlgeschlagen.' });
  };

  const handleSubmit = async () => {
    const res = await controller.submit({ hasActiveUploads: uploadQueue.hasActiveUploads });
    setFieldErrors(res.ok ? {} : res.fieldErrors);
    if (res.ok) setNotice('Beitrag wurde eingereicht.');
  };

  const handleWithdraw = async () => {
    setError(null);
    setWithdrawBusy(true);
    try {
      await zurueckziehen(beitrag.id);
      controller.discardLocalChanges();
      uploadQueue.clearAll();
      setWithdrawn(true);
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Zurückziehen fehlgeschlagen.';
      setError(message);
      if (isMobile) showToast({ title: message });
    } finally {
      setWithdrawBusy(false);
      setConfirmWithdrawOpen(false);
    }
  };

  const handleDeleteAsset = async (assetId: string): Promise<void> => {
    // Prunes clips and PATCHes the timeline before the DELETE; no full reload needed.
    await controller.deleteAssetWithPrune(assetId);
  };

  const withdrawDialog = (
    <ConfirmDialog
      open={confirmWithdrawOpen}
      onOpenChange={setConfirmWithdrawOpen}
      title="Beitrag endgültig zurückziehen?"
      description="Alle hochgeladenen Medien und Timeline-Daten dieses Beitrags werden unwiderruflich gelöscht."
      confirmLabel="Endgültig zurückziehen"
      destructive
      busy={busy}
      onConfirm={() => void handleWithdraw()}
    />
  );

  if (isDraft && isMobile) {
    return (
      <>
        <MobileStudio
          controller={controller}
          uploadQueue={uploadQueue}
          isStatusPageDraft
          privateLink={privateLink}
          onCopyLink={() => void handleCopyLink()}
          onWithdraw={() => setConfirmWithdrawOpen(true)}
          onSubmitted={load}
        />
        {withdrawDialog}
      </>
    );
  }

  const selectedClip = timeline.clips.find((c) => c.id === selectedClipId) ?? null;
  const selectedAsset = selectedClip ? assets.find((a) => a.id === selectedClip.assetId) : undefined;

  const syncGroup = selectedSyncGroup(timeline.clips, selectedClipIds);

  const updateInspectorClip = (next: Clip, opts?: { einzeln?: boolean }): boolean => {
    if (applyClipEdit(timeline.clips, next, opts) === null) {
      setInspectorConflict(CONFLICT_MESSAGE);
      return false;
    }
    setInspectorConflict(null);
    setTimeline((prev) => ({ ...prev, clips: applyClipEdit(prev.clips, next, opts) ?? prev.clips }));
    return true;
  };

  const removeInspectorClip = () => {
    if (!selectedClip) return;
    setInspectorConflict(null);
    setTimeline((prev) => ({ ...prev, clips: prev.clips.filter((c) => c.id !== selectedClip.id) }));
    setSelectedClipId(null);
  };

  /** Moves all selected clips; a Synchron group already covers every monitor. */
  const moveInspectorClips = (bereich: ClipBereich) => {
    const next = setClipsBereich(timeline, selectedClipIds, bereich, assets);
    setInspectorConflict(next ? null : CONFLICT_MESSAGE);
    if (next) setTimeline(next);
  };
  const selectedBereiche = new Set(timeline.clips.filter((c) => selectedClipIds.includes(c.id)).map((c) => c.bereich));

  const removeInspectorClips = () => {
    setInspectorConflict(null);
    setTimeline((prev) => deleteClips(prev, selectedClipIds));
    setSelectedClipIds([]);
  };

  const withdrawMenu = (
    <ActionMenu
      triggerLabel="Weitere Aktionen"
      triggerContent={<MoreHoriz className="size-4" aria-hidden="true" />}
      disabled={busy}
      items={[
        {
          id: 'withdraw',
          label: 'Beitrag zurückziehen',
          icon: <Trash className="size-3.5" aria-hidden="true" />,
          destructive: true,
          onSelect: () => setConfirmWithdrawOpen(true),
        },
      ]}
    />
  );

  const submittedDuration = computeTimelineDuration(beitrag.timeline);
  const abspielzeitraumText = formatAbspielzeitraum(beitrag.abspielVon, beitrag.abspielBis);

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <HeaderActions>
        <span className={ui.badge}>
          <span className={cn('size-1.5 rounded-full', STATUS_DOT[beitrag.status])} aria-hidden="true" />
          <span>{STATUS_LABELS[beitrag.status]}</span>
        </span>
        {beitrag.status === 'freigegeben' && (
          <span className={cn(ui.badge, 'hidden sm:inline-flex')}>
            {renderStatusText(beitrag.renderStatus, beitrag.renderFortschritt)}
          </span>
        )}
        {isDraft && (
          <>
            <AutosaveStatus
              status={controller.saveStatus}
              error={controller.saveError}
              onRetry={() => void controller.flushSave()}
            />
            <button
              type="button"
              onClick={handleSave}
              disabled={busy}
              aria-label="Änderungen speichern"
              title="Änderungen speichern"
              className={ui.secondary}
            >
              <FloppyDisk className="size-4" aria-hidden="true" />
              <span className={ui.srLabel}>Änderungen speichern</span>
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={busy}
              aria-label="Beitrag einreichen"
              title="Beitrag einreichen"
              className={ui.primary}
            >
              <SendDiagonal className="size-4" aria-hidden="true" />
              <span className={ui.srLabel}>Beitrag einreichen</span>
            </button>
            {withdrawMenu}
          </>
        )}
        {beitrag.status === 'eingereicht' && withdrawMenu}
      </HeaderActions>

      {/* Kompakte Status-Link-Leiste */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#09090b] px-4 py-0.5 text-[12px] sm:py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 font-medium text-zinc-400">Privater Status-Link</span>
          <code className="hidden truncate sm:block rounded border border-white/10 bg-black px-2 py-0.5 font-mono text-[11px] text-zinc-200">
            {privateLink}
          </code>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void handleCopyLink()}
            className={cn(ui.ghost, 'px-2.5 text-[12px]')}
          >
            {copied ? (
              <Check className="size-4 text-emerald-400" aria-hidden="true" />
            ) : (
              <Copy className="size-4" aria-hidden="true" />
            )}
            <span>{copied ? 'Kopiert!' : 'Link kopieren'}</span>
          </button>
          {shareAvailable && (
            <button
              type="button"
              onClick={() => void handleShareLink()}
              className={cn(ui.ghost, 'px-2.5 text-[12px]')}
            >
              <ShareIos className="size-4" aria-hidden="true" />
              <span>Teilen</span>
            </button>
          )}
        </div>
      </div>

      {justSubmitted && (
        <div
          className="border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-[12px] text-emerald-200"
          role="status"
        >
          Vielen Dank! Dein Beitrag wurde eingereicht. Speichere dir den privaten Status-Link oben ab.
        </div>
      )}

      {error && (
        <div className="border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-[12px] text-red-300" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div
          className="border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-[12px] text-emerald-200"
          role="status"
        >
          {notice}
        </div>
      )}

      {isDraft ? (
        /* Editierbare Workbench (nur Entwurf) */
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <aside className="w-full shrink-0 border-b border-white/10 bg-[#09090b] lg:w-56 lg:overflow-y-auto lg:border-b-0 lg:border-r xl:w-64">
            <MediaLibrary
              uploadQueue={uploadQueue}
              assets={assets}
              selectedAssetIds={selectedAssetIds}
              onToggleSelect={toggleSelectAsset}
              onDeleteAsset={handleDeleteAsset}
              onQuickInsert={quickInsert}
              onUploadFiles={handleUploadFiles}
              prompt={mediaPrompt}
            />
          </aside>

          <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#050507] md:max-lg:h-[max(34rem,80dvh)] md:max-lg:flex-none">
            <TimelineEditor
              ref={editorRef}
              onInsert={insertChecked}
              timeline={timeline}
              assets={assets}
              bezelPx={bezelPx}
              selectedClipIds={selectedClipIds}
              onSelectClips={setSelectedClipIds}
              renderInspectorExternally
              externalConflict={inspectorConflict}
              onClearExternalConflict={() => setInspectorConflict(null)}
              onChange={setTimeline}
              onUndo={controller.undo}
              onRedo={controller.redo}
              canUndo={controller.canUndo}
              canRedo={controller.canRedo}
            />
          </section>

          <aside className="flex w-full shrink-0 flex-col border-t border-white/10 bg-[#09090b] lg:w-64 lg:border-l lg:border-t-0 xl:w-80">
            <div className="min-h-0 flex-1 divide-y divide-white/[0.08] overflow-y-auto">
              <div className="flex flex-col gap-3 p-4">
                <h1 className="text-[14px] font-semibold text-zinc-100 truncate">
                  {beitrag.titel || 'Unbenannter Beitrag'}
                </h1>
                <label htmlFor="status-titel" className="flex flex-col gap-1 text-[12px] text-zinc-300">
                  <span className={ui.label}>Titel *</span>
                  <input
                    id="status-titel"
                    type="text"
                    value={titel}
                    onChange={(e) => {
                      setTitel(e.target.value);
                      setFieldErrors((prev) => ({ ...prev, titel: undefined }));
                    }}
                    aria-invalid={Boolean(fieldErrors.titel) || undefined}
                    aria-describedby={fieldErrors.titel ? 'status-titel-error' : undefined}
                    className={cn(ui.input, fieldErrors.titel && 'border-red-400/70')}
                  />
                </label>
                {fieldErrors.titel && (
                  <p id="status-titel-error" className="-mt-2 text-[12px] text-red-400">{fieldErrors.titel}</p>
                )}
                <label htmlFor="status-name" className="flex flex-col gap-1 text-[12px] text-zinc-300">
                  <span className={ui.label}>Dein Name *</span>
                  <input
                    id="status-name"
                    type="text"
                    value={einreicherName}
                    onChange={(e) => {
                      setEinreicherName(e.target.value);
                      setFieldErrors((prev) => ({ ...prev, einreicherName: undefined }));
                    }}
                    aria-invalid={Boolean(fieldErrors.einreicherName) || undefined}
                    aria-describedby={fieldErrors.einreicherName ? 'status-name-error' : undefined}
                    className={cn(ui.input, fieldErrors.einreicherName && 'border-red-400/70')}
                  />
                </label>
                {fieldErrors.einreicherName && (
                  <p id="status-name-error" className="-mt-2 text-[12px] text-red-400">{fieldErrors.einreicherName}</p>
                )}
                <label htmlFor="status-kontakt" className="flex flex-col gap-1 text-[12px] text-zinc-300">
                  <span className={ui.label}>Kontakt (optional)</span>
                  <input
                    id="status-kontakt"
                    type="text"
                    maxLength={254}
                    value={kontakt}
                    onChange={(e) => setKontakt(e.target.value)}
                    placeholder="E-Mail oder Telefon für Rückfragen"
                    className={ui.input}
                  />
                </label>
                <DateRangePicker
                  label="Abspielzeitraum (optional)"
                  idPrefix="status-abspiel"
                  von={abspielVon}
                  bis={abspielBis}
                  onChange={({ von, bis }) => {
                    setAbspielVon(von);
                    setAbspielBis(bis);
                  }}
                  disabled={busy}
                  popoverAlign="end"
                  disallowPastEnd
                />
                <p className="text-[11px] text-zinc-500">Hinweis: Die Videowand spielt keinen Ton ab.</p>
              </div>

              <div className="p-4">
                <LayoutTemplates
                  onFullWall={applyFullWall}
                  onThreeMonitors={applyThreeMonitors}
                  disabled={busy}
                />
              </div>

              <section aria-label="Ausgewähltes Medium">
                <div className="px-4 pt-3">
                  <span className={ui.label}>Ausgewähltes Medium</span>
                </div>
                {selectedClipIds.length > 1 ? (
                  <MultiClipInspector
                    count={selectedClipIds.length}
                    onRemove={removeInspectorClips}
                    bereich={selectedBereiche.size === 1 ? [...selectedBereiche][0] : null}
                    onSetBereich={syncGroup ? undefined : moveInspectorClips}
                    gruppenDauer={syncGroup?.[0]?.dauer}
                    onSetGruppenDauer={
                      syncGroup ? (dauer) => updateInspectorClip({ ...syncGroup[0]!, dauer }) : undefined
                    }
                  />
                ) : (
                  <ClipInspector
                    clip={selectedClip}
                    asset={selectedAsset}
                    bezelPx={bezelPx}
                    istSynchron={Boolean(selectedClip) && lengthEditClipIds(timeline.clips, selectedClip!).length === 3}
                    onUpdate={updateInspectorClip}
                    onRemove={removeInspectorClip}
                  />
                )}
              </section>
            </div>
          </aside>
        </div>
      ) : (
        /* Eingereicht: nur große Vorschau + aktueller Status */
        <div
          data-testid="submitted-status-view"
          className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto bg-[#050507] px-4 py-6"
        >
          {/* Status zuerst: Er ist der Grund, warum der Link geöffnet wird. */}
          <section
            data-testid="submitted-status-card"
            className="mb-6 mt-auto w-full max-w-xl shrink-0 rounded-lg border border-white/10 bg-[#09090b] p-5 text-center"
          >
            <span className={cn(ui.badge, 'h-7 px-3 text-[13px]')}>
              <span className={cn('size-2 rounded-full', STATUS_DOT[beitrag.status])} aria-hidden="true" />
              <span>{STATUS_LABELS[beitrag.status]}</span>
            </span>
            <h1 className="mt-3 text-[16px] font-semibold text-zinc-50 text-balance">
              {beitrag.titel || 'Unbenannter Beitrag'}
            </h1>
            <p className="mt-1 text-[12px] text-zinc-400">
              Von {beitrag.einreicherName} · {beitrag.dauer.toFixed(1)} s
            </p>
            {abspielzeitraumText && (
              <p className="mt-0.5 text-[12px] text-zinc-400">Abspielzeitraum: {abspielzeitraumText}</p>
            )}
            <EinreichungsSchritte beitrag={beitrag} />
            <div
              className="mt-4 flex flex-col gap-1.5 text-[13px] text-zinc-300 text-pretty"
              role="status"
              aria-live="polite"
            >
              {beitrag.status === 'eingereicht' && (
                <p>Dein Beitrag wurde eingereicht und wartet auf Freigabe.</p>
              )}
              {beitrag.status === 'freigegeben' && beitrag.renderStatus !== 'fehler' && (
                <p>{RENDER_HINWEIS[beitrag.renderStatus]}</p>
              )}
              {beitrag.status === 'freigegeben' && beitrag.renderStatus === 'fehler' && (
                <RenderFehler
                  fehler={beitrag.renderFehler}
                  hinweis="Du kannst hier selbst nichts tun und musst nichts neu hochladen. Das Team kann das Rendern erneut starten."
                />
              )}
              {beitrag.status === 'abgelehnt' && <p>Dieser Beitrag wurde abgelehnt.</p>}
              {beitrag.status === 'abgelehnt' && beitrag.ablehnungsgrund && (
                <p data-testid="rejection-reason" className="break-words text-zinc-200">
                  Begründung: {beitrag.ablehnungsgrund}
                </p>
              )}
              {beitrag.status === 'archiviert' && <p>Dieser Beitrag wurde archiviert.</p>}
              {beitrag.status !== 'eingereicht' && <p className="text-zinc-400">{LOCKED_TEXT}</p>}
            </div>
            {beitrag.status === 'freigegeben' && beitrag.renderStatus === 'laeuft' && (
              <div data-testid="render-progress" className="mt-3 flex items-center gap-3">
                <PreviewProgressBar
                  progress={beitrag.renderFortschritt ?? undefined}
                  label="Fortschritt beim Rendern"
                  className="flex-1"
                />
                {typeof beitrag.renderFortschritt === 'number' && (
                  <span className="font-mono text-[12px] text-zinc-200 tabular-nums">
                    {Math.round(beitrag.renderFortschritt)} %
                  </span>
                )}
              </div>
            )}
          </section>
          <div className="flex w-full max-w-4xl flex-col items-center gap-3 mb-auto">
            {assets.length > 0 && beitrag.timeline.clips.length > 0 ? (
              <>
                <PreviewProcessingStatus videos={timelineVideos} />
                {/* Ab md misst sich die Leinwand an ihrer Höhe (wall-stage). */}
                <div className="flex w-full flex-col md:h-[44dvh] md:shrink-0">
                  <WallPreviewCanvas
                    bezelPx={bezelPx}
                    timeline={beitrag.timeline}
                    assets={assets}
                    currentTime={submittedPlayback.currentTime}
                    playing={submittedPlayback.playing}
                    readOnly
                    canvasHandleRef={submittedCanvasRef}
                    onPlaybackBlocked={handlePlaybackBlocked}
                  />
                </div>
                <div className="flex w-full items-center gap-2" aria-label="Wiedergabe">
                  <button
                    type="button"
                    className={ui.icon}
                    aria-label="Zum Anfang"
                    onClick={() => submittedPlayback.rewind()}
                  >
                    <SkipPrev className="size-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md bg-white text-black transition-colors hover:bg-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:opacity-40 sm:size-9"
                    aria-label={submittedPlayback.playing ? 'Pause' : 'Abspielen'}
                    disabled={submittedDuration <= 0}
                    onClick={() => {
                      // Muss in der Nutzergeste laufen, sonst blockiert iOS im Stromsparmodus.
                      if (!submittedPlayback.playing) void submittedCanvasRef.current?.unlockPlayback();
                      submittedPlayback.togglePlay();
                    }}
                  >
                    {submittedPlayback.playing ? (
                      <PauseSolid className="size-4" aria-hidden="true" />
                    ) : (
                      <PlaySolid className="size-4" aria-hidden="true" />
                    )}
                  </button>
                  <span className="whitespace-nowrap font-mono text-[13px] tabular-nums text-zinc-200">
                    {formatTime(submittedPlayback.currentTime)}
                    <span className="text-zinc-500"> / {formatTime(submittedDuration)}</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={submittedDuration}
                    step={0.1}
                    value={submittedPlayback.currentTime}
                    onChange={(e) => {
                      submittedPlayback.pause();
                      submittedPlayback.seek(Number(e.target.value));
                    }}
                    aria-label="Abspielposition"
                    className="h-11 min-w-0 flex-1 accent-white sm:h-6"
                  />
                </div>
              </>
            ) : beitrag.vorschauBild ? (
              <img
                src={beitragPreviewUrl(beitrag.id)}
                alt={`Vorschau: ${beitrag.titel || 'Beitrag'}`}
                className="max-h-[60vh] w-auto rounded-lg border border-white/10 bg-black object-contain"
              />
            ) : (
              <div className="flex aspect-video w-full max-w-2xl flex-col items-center justify-center gap-2 rounded-lg border border-white/10 bg-[#09090b] text-zinc-500">
                <MediaImage className="size-6" aria-hidden="true" />
                <p className="text-[13px]">Vorschau nicht verfügbar</p>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/10 bg-[#09090b] px-4 sm:py-2">
        <Link
          to="/datenschutz"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center text-[12px] text-zinc-400 underline hover:text-zinc-200 sm:min-h-6"
        >
          Datenschutz
        </Link>
        <Link to="/admin" className="inline-flex min-h-11 items-center text-[12px] text-zinc-400 underline hover:text-zinc-200 sm:min-h-6">
          Admin
        </Link>
      </div>

      {withdrawDialog}
    </main>
  );
}
