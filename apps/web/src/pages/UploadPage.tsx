import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Clip, Timeline } from '@videowand/shared';
import { FloppyDisk, HelpCircle, PagePlus, SendDiagonal } from 'iconoir-react';
import { AutosaveStatus } from '../components/AutosaveStatus';
import { DateRangePicker } from '../components/DateRangePicker';
import { HeaderActions } from '../components/HeaderSlot';
import { MediaLibrary } from '../components/MediaLibrary';
import { MobileStudio } from '../components/mobile/MobileStudio';
import {
  CONFLICT_MESSAGE,
  ClipInspector,
  MultiClipInspector,
  LayoutTemplates,
  TimelineEditor,
  type TimelineEditorHandle,
  hasClipConflict,
} from '../components/TimelineEditor';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { showToast } from '../components/ui/Toaster';
import { useDesktopTimelineActions } from '../hooks/useDesktopTimelineActions';
import { useDesktopUploadPlacement } from '../hooks/useDesktopUploadPlacement';
import { useIsMobile } from '../hooks/useIsMobile';
import { useStudioController } from '../hooks/useStudioController';
import { useUploadQueue } from '../hooks/useUploadQueue';
import { cn, ui } from '../lib/ui';
import { TUTORIAL_STEPS } from '../tutorial/steps';
import {
  TUTORIAL_DEMO_FORM,
  createTutorialDemoAsset,
  createTutorialDemoTimeline,
} from '../tutorial/demo';
import { TutorialTour } from '../tutorial/TutorialTour';
import { useTutorial } from '../tutorial/useTutorial';
import { deleteClips } from '../lib/timelineOps';

const EMPTY_TIMELINE: Timeline = { version: 1, clips: [] };
const NO_CLIP_IDS: string[] = [];
const SETTINGS_FALLBACK_MS = 1500;

export function UploadPage() {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  // Shared state lives above the mobile/desktop branch so rotating the device never drops edits or uploads.
  const controller = useStudioController({ persistDraft: true, autoSaveEnabled: true });
  const uploadQueue = useUploadQueue({
    ensureBeitrag: controller.ensureBeitrag,
    onReloadAssets: () => controller.reloadBeitrag(),
    onNotifyError: (msg) => showToast({ title: msg }),
    onNotifyWarning: (msg) => showToast({ title: msg }),
  });

  const {
    bezelPx,
    beitragId,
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
    selectedAssetIds,
    toggleSelectAsset,
    timeline,
    setTimeline,
    selectedClipId,
    setSelectedClipId,
    selectedClipIds,
    setSelectedClipIds,
    inspectorConflict,
    setInspectorConflict,
    busy,
    error,
    notice,
    draftStatusPath,
    setHasActiveUploads,
    redirectToStatusPath,
  } = controller;

  const editorRef = useRef<TimelineEditorHandle>(null);

  useEffect(() => {
    setHasActiveUploads(uploadQueue.hasActiveUploads);
  }, [setHasActiveUploads, uploadQueue.hasActiveUploads]);

  useEffect(() => {
    if (redirectToStatusPath) navigate(redirectToStatusPath, { replace: true });
  }, [navigate, redirectToStatusPath]);

  // Start the tutorial even if the settings request hangs.
  const [settingsTimedOut, setSettingsTimedOut] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettingsTimedOut(true), SETTINGS_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, []);
  const tutorialReady =
    (controller.settingsReady || settingsTimedOut) &&
    !controller.loadingDraft &&
    !controller.loadError &&
    !controller.redirectToStatusPath;
  const tutorial = useTutorial(tutorialReady);

  // Desktop and mobile tours use different steps: restart from step 0 synchronously when the breakpoint flips.
  const [tourVariant, setTourVariant] = useState(isMobile);
  const effectiveStepIndex = tourVariant !== isMobile ? 0 : tutorial.stepIndex;
  const { setStepIndex: setTutorialStepIndex } = tutorial;
  useEffect(() => {
    if (tourVariant !== isMobile) {
      setTourVariant(isMobile);
      if (tutorial.active && tutorial.stepIndex !== 0) setTutorialStepIndex(0);
    }
  }, [isMobile, tourVariant, tutorial.active, tutorial.stepIndex, setTutorialStepIndex]);

  const [resetOpen, setResetOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<{ titel?: string; einreicherName?: string }>({});

  const titelInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const tourActive = tutorial.active;
  const { insertChecked, quickInsert, applyFullWall, applyThreeMonitors, mediaPrompt } = useDesktopTimelineActions(
    controller,
    editorRef,
    { paused: tourActive },
  );
  const { handleUploadFiles, clearPendingUploads } = useDesktopUploadPlacement({
    uploadQueue,
    assets,
    beitragId,
    timeline,
    setTimeline,
    setSelectedClipIds,
    paused: tourActive,
    editorRef,
  });
  const demo = useMemo(() => {
    if (!tourActive || isMobile) return null;
    const asset = createTutorialDemoAsset(bezelPx);
    return { asset, ...createTutorialDemoTimeline(asset) };
  }, [tourActive, isMobile, bezelPx]);

  if (isMobile) {
    return (
      <MobileStudio
        controller={controller}
        uploadQueue={uploadQueue}
        tutorial={{ ...tutorial, stepIndex: effectiveStepIndex }}
      />
    );
  }

  if (controller.loadingDraft) {
    return (
      <main className="flex min-h-0 flex-1 items-center justify-center">
        <p className="text-[13px] text-zinc-400">Lade Entwurf…</p>
      </main>
    );
  }

  if (controller.loadError) {
    return (
      <main className="flex min-h-0 flex-1 items-center justify-center p-6">
        <div role="alert" className={cn(ui.card, 'flex w-full max-w-sm flex-col gap-4 text-center')}>
          <div className="flex flex-col gap-1.5">
            <h1 className="text-[15px] font-semibold text-zinc-50">Entwurf konnte nicht geladen werden</h1>
            <p className="text-[13px] text-zinc-300">{controller.loadError}</p>
            <p className="text-[12px] text-zinc-400">
              Dein gespeicherter Entwurf bleibt erhalten. Prüfe die Verbindung und lade erneut.
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <button type="button" onClick={() => void controller.retryLoadDraft()} className={ui.primary}>
              Erneut laden
            </button>
            <button type="button" onClick={controller.startFreshDraft} className={ui.secondary}>
              Neuen Entwurf starten
            </button>
          </div>
        </div>
      </main>
    );
  }

  const handleDeleteAsset = async (assetId: string): Promise<void> => {
    if (tourActive) return;
    await controller.deleteAssetWithPrune(assetId);
  };

  const handleSaveDraft = async () => {
    if (tourActive) return;
    await controller.saveDraft();
  };

  const handleConfirmReset = async () => {
    setResetBusy(true);
    try {
      uploadQueue.clearAll();
      clearPendingUploads();
      await controller.resetDraft();
    } finally {
      setResetBusy(false);
      setResetOpen(false);
    }
  };

  const handleSubmit = async () => {
    if (tourActive) return;
    controller.setNotice(null);
    const validation = controller.validateSubmit();
    setFieldErrors(validation.fieldErrors);
    if (!validation.valid) {
      controller.setError(validation.firstMessage ?? null);
      if (validation.fieldErrors.titel) titelInputRef.current?.focus();
      else if (validation.fieldErrors.einreicherName) nameInputRef.current?.focus();
      return;
    }
    const res = await controller.submit({ hasActiveUploads: uploadQueue.hasActiveUploads });
    if (res.ok) navigate(`/beitrag/${res.id}`, { state: { justSubmitted: true } });
  };

  const shownAssets = demo ? [demo.asset] : assets;
  const shownTimeline = demo ? (effectiveStepIndex >= 1 ? demo.timeline : EMPTY_TIMELINE) : timeline;
  const shownSelectedAssetIds = demo ? [] : selectedAssetIds;
  const shownSelectedClipId = demo ? null : selectedClipId;
  const shownSelectedClipIds = demo ? NO_CLIP_IDS : selectedClipIds;
  const shownTitel = demo ? TUTORIAL_DEMO_FORM.titel : titel;
  const shownName = demo ? TUTORIAL_DEMO_FORM.einreicherName : einreicherName;
  const shownKontakt = demo ? TUTORIAL_DEMO_FORM.kontakt : kontakt;
  const shownVon = demo ? TUTORIAL_DEMO_FORM.abspielVon : abspielVon;
  const shownBis = demo ? TUTORIAL_DEMO_FORM.abspielBis : abspielBis;
  const playbackCommand = tourActive && effectiveStepIndex >= 2 ? 'play-from-start' : 'stop';

  const selectedClip = shownTimeline.clips.find((c) => c.id === shownSelectedClipId) ?? null;
  const selectedAsset = selectedClip ? shownAssets.find((a) => a.id === selectedClip.assetId) : undefined;

  const updateInspectorClip = (next: Clip): boolean => {
    if (tourActive) return false;
    if (hasClipConflict(next, timeline.clips)) {
      setInspectorConflict(CONFLICT_MESSAGE);
      return false;
    }
    setInspectorConflict(null);
    setTimeline((prev) => ({ ...prev, clips: prev.clips.map((c) => (c.id === next.id ? next : c)) }));
    return true;
  };

  const removeInspectorClip = () => {
    if (tourActive) return;
    if (!selectedClip) return;
    setInspectorConflict(null);
    setTimeline((prev) => ({ ...prev, clips: prev.clips.filter((c) => c.id !== selectedClip.id) }));
    setSelectedClipId(null);
  };

  const removeInspectorClips = () => {
    if (tourActive) return;
    setInspectorConflict(null);
    setTimeline((prev) => deleteClips(prev, selectedClipIds));
    setSelectedClipIds([]);
  };

  const handleFullWallTemplate = () => !tourActive && applyFullWall();
  const handleThreeMonitorTemplate = () => !tourActive && applyThreeMonitors();

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <HeaderActions>
        <span className={cn(ui.badge, 'hidden sm:inline-flex')}>
          <span className="size-1.5 rounded-full bg-zinc-400" aria-hidden="true" />
          {beitragId ? 'Entwurf' : 'Neuer Beitrag'}
        </span>
        {/* Ohne angelegten Entwurf wird nichts gespeichert, also auch nichts behauptet. */}
        {beitragId && !tourActive && (
          <AutosaveStatus
            status={controller.saveStatus}
            error={controller.saveError}
            onRetry={() => void controller.flushSave()}
          />
        )}
        {beitragId && !tourActive && (
          <button
            type="button"
            onClick={() => setResetOpen(true)}
            disabled={busy}
            aria-label="Neuer Entwurf"
            title="Neuer Entwurf"
            className={ui.ghost}
          >
            <PagePlus className="size-4" aria-hidden="true" />
            <span className={ui.srLabel}>Neuer Entwurf</span>
          </button>
        )}
        <button
          type="button"
          onClick={tutorial.start}
          aria-label="Tutorial starten"
          title="Tutorial starten"
          className={ui.ghost}
        >
          <HelpCircle className="size-4" aria-hidden="true" />
          <span className={ui.srLabel}>Tutorial starten</span>
        </button>
        <button
          type="button"
          onClick={handleSaveDraft}
          disabled={busy}
          aria-label="Entwurf speichern"
          title="Entwurf speichern"
          className={ui.secondary}
        >
          <FloppyDisk className="size-4" aria-hidden="true" />
          <span className={ui.srLabel}>Entwurf speichern</span>
        </button>
        <button
          type="button"
          onClick={handleSubmit}
          disabled={busy}
          data-tour="einreichen"
          aria-label={busy ? 'Wird eingereicht…' : 'Beitrag einreichen'}
          title={
            !shownTitel.trim()
              ? 'Titel angeben'
              : !shownName.trim()
                ? 'Namen angeben'
                : shownTimeline.clips.length === 0
                  ? 'Mindestens einen Clip anlegen'
                  : 'Beitrag einreichen'
          }
          // Ohne Clip ist Hochladen der nächste Schritt, nicht Einreichen.
          className={shownTimeline.clips.length > 0 ? ui.primary : ui.secondary}
        >
          <SendDiagonal className="size-4" aria-hidden="true" />
          <span className={ui.srLabel}>{busy ? 'Wird eingereicht…' : 'Beitrag einreichen'}</span>
        </button>
      </HeaderActions>

      {error && (
        <div
          className="border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-[12px] text-red-300"
          role="alert"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          className="flex flex-wrap items-center gap-2 border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-[12px] text-emerald-200"
          role="status"
        >
          <span>{notice}</span>
          {draftStatusPath && (
            <span className="min-w-0">
              Privater Status-Link:{' '}
              <Link to={draftStatusPath} className="break-all font-mono underline">
                {`${window.location.origin}${draftStatusPath}`}
              </Link>
            </span>
          )}
        </div>
      )}

      {/* 3-Spalten Studio-Workbench */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Linke Spalte: Medien */}
        <aside data-tour="medien" className="w-full shrink-0 border-b border-white/10 bg-[#09090b] lg:w-56 lg:overflow-y-auto lg:border-b-0 lg:border-r xl:w-64">
          <MediaLibrary
            uploadQueue={uploadQueue}
            assets={shownAssets}
            readOnly={tourActive}
            selectedAssetIds={shownSelectedAssetIds}
            onToggleSelect={toggleSelectAsset}
            onDeleteAsset={handleDeleteAsset}
            onQuickInsert={tourActive ? undefined : quickInsert}
            onUploadFiles={tourActive ? undefined : handleUploadFiles}
            prompt={demo ? null : mediaPrompt}
          />
        </aside>

        {/* Mitte: Unified 3-Monitor-Bühne + 3-Zeilen-Timeline-Dock */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#050507] md:max-lg:h-[max(34rem,80dvh)] md:max-lg:flex-none">
          <TimelineEditor
            ref={editorRef}
            onInsert={tourActive ? undefined : insertChecked}
            timeline={shownTimeline}
            assets={shownAssets}
            bezelPx={bezelPx}
            readOnly={tourActive}
            playbackCommand={playbackCommand}
            selectedClipIds={shownSelectedClipIds}
            onSelectClips={tourActive ? undefined : setSelectedClipIds}
            renderInspectorExternally
            externalConflict={inspectorConflict}
            onClearExternalConflict={() => setInspectorConflict(null)}
            compactMobile
            onChange={tourActive ? undefined : setTimeline}
            onUndo={tourActive ? undefined : controller.undo}
            onRedo={tourActive ? undefined : controller.redo}
            canUndo={tourActive ? false : controller.canUndo}
            canRedo={tourActive ? false : controller.canRedo}
          />
        </section>

        {/* Rechte Spalte: Beitrag-Details, Vorlagen und ausgewähltes Medium in einer Ansicht */}
        <aside className="flex w-full shrink-0 flex-col border-t border-white/10 bg-[#09090b] lg:w-64 lg:border-l lg:border-t-0 xl:w-80">
          <div className="min-h-0 flex-1 divide-y divide-white/[0.08] overflow-y-auto">
            <div data-tour="details" className="flex flex-col gap-3 p-4">
              <h1 className="sr-only">Beitrag einreichen</h1>

              <label htmlFor="titel" className="flex flex-col gap-1 text-[12px] text-zinc-300">
                <span className={ui.label}>Titel *</span>
                <input
                  ref={titelInputRef}
                  id="titel"
                  type="text"
                  value={shownTitel}
                  readOnly={tourActive}
                  onChange={(e) => {
                    setTitel(e.target.value);
                    setFieldErrors((prev) => ({ ...prev, titel: undefined }));
                  }}
                  aria-invalid={Boolean(fieldErrors.titel) || undefined}
                  aria-describedby={fieldErrors.titel ? 'titel-error' : undefined}
                  placeholder="z. B. Semesterausstellung 2026"
                  className={cn(ui.input, fieldErrors.titel && 'border-red-400/70')}
                />
              </label>
              {fieldErrors.titel && (
                <p id="titel-error" className="-mt-2 text-[12px] text-red-400">{fieldErrors.titel}</p>
              )}

              <label htmlFor="einreicherName" className="flex flex-col gap-1 text-[12px] text-zinc-300">
                <span className={ui.label}>Dein Name *</span>
                <input
                  ref={nameInputRef}
                  id="einreicherName"
                  type="text"
                  value={shownName}
                  readOnly={tourActive}
                  onChange={(e) => {
                    setEinreicherName(e.target.value);
                    setFieldErrors((prev) => ({ ...prev, einreicherName: undefined }));
                  }}
                  autoComplete="name"
                  aria-invalid={Boolean(fieldErrors.einreicherName) || undefined}
                  aria-describedby={fieldErrors.einreicherName ? 'einreicherName-error' : undefined}
                  placeholder="Vor- und Nachname"
                  className={cn(ui.input, fieldErrors.einreicherName && 'border-red-400/70')}
                />
              </label>
              {fieldErrors.einreicherName && (
                <p id="einreicherName-error" className="-mt-2 text-[12px] text-red-400">{fieldErrors.einreicherName}</p>
              )}

              <label htmlFor="kontakt" className="flex flex-col gap-1 text-[12px] text-zinc-300">
                <span className={ui.label}>Kontakt (optional)</span>
                <input
                  id="kontakt"
                  type="text"
                  maxLength={254}
                  value={shownKontakt}
                  readOnly={tourActive}
                  onChange={(e) => setKontakt(e.target.value)}
                  placeholder="E-Mail für Rückfragen"
                  className={ui.input}
                />
              </label>

              <DateRangePicker
                label="Abspielzeitraum (optional)"
                idPrefix="upload-abspiel"
                von={shownVon}
                bis={shownBis}
                onChange={({ von, bis }) => {
                  setAbspielVon(von);
                  setAbspielBis(bis);
                }}
                disabled={busy || tourActive}
                popoverAlign="end"
                disallowPastEnd
              />
              <p className="text-[11px] text-zinc-500">Hinweis: Die Videowand spielt keinen Ton ab.</p>
            </div>

            <div className="p-4">
              <LayoutTemplates
                onFullWall={handleFullWallTemplate}
                onThreeMonitors={handleThreeMonitorTemplate}
                disabled={busy || tourActive}
              />
            </div>

            <section aria-label="Ausgewähltes Medium">
              <div className="px-4 pt-3">
                <span className={ui.label}>Ausgewähltes Medium</span>
              </div>
              {shownSelectedClipIds.length > 1 ? (
                <MultiClipInspector count={shownSelectedClipIds.length} onRemove={removeInspectorClips} />
              ) : (
                <ClipInspector
                  clip={selectedClip}
                  asset={selectedAsset}
                  bezelPx={bezelPx}
                  onUpdate={updateInspectorClip}
                  onRemove={removeInspectorClip}
                />
              )}
            </section>
          </div>
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/[0.08] px-4 py-2">
            <Link
              to="/datenschutz"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-6 items-center text-[12px] text-zinc-400 underline hover:text-zinc-200"
            >
              Datenschutz
            </Link>
            <Link to="/admin" className="inline-flex min-h-6 items-center text-[12px] text-zinc-400 underline hover:text-zinc-200">
              Admin
            </Link>
          </div>
        </aside>
      </div>

      <ConfirmDialog
        open={!tourActive && resetOpen}
        onOpenChange={setResetOpen}
        title="Entwurf verwerfen?"
        description="Alle Clips, hochgeladenen Medien und Angaben dieses Entwurfs werden gelöscht."
        confirmLabel="Verwerfen"
        destructive
        busy={resetBusy}
        onConfirm={() => void handleConfirmReset()}
      />

      {tourActive && (
        <TutorialTour
          steps={TUTORIAL_STEPS}
          stepIndex={effectiveStepIndex}
          onStepChange={tutorial.setStepIndex}
          onFinish={tutorial.finish}
          onSkip={tutorial.skip}
        />
      )}
    </main>
  );
}
