import type { MediaPrompt } from '../hooks/useDesktopTimelineActions';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Asset } from '@videowand/shared';
import { Check, Plus, Trash, Upload, WarningTriangle } from 'iconoir-react';
import type { UploadQueue, UploadQueueItem } from '../hooks/useUploadQueue';
import { useVideoPreviewStatus } from '../hooks/useVideoPreviewStatus';
import { fileTypeLabel } from '../lib/browserPlayback';
import {
  endDrag,
  getDragGhostSnapshot,
  getTransparentDragImage,
  inspectDataTransferItems,
  startAssetDrag,
  startExternalFileDrag,
  updateDragPosition,
} from '../lib/dragGhost';
import { cn, ui } from '../lib/ui';
import { AssetThumbnail, DragThumbnailOverlay } from './DragThumbnailOverlay';
import { PreviewProgressBar } from './PreviewProgressBar';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { showToast } from './ui/Toaster';

let conversionToastShown = false;

const ASSET_MIME = 'application/x-videowand-asset';

function isExternalFileDrag(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types ?? []);
  if (types.includes(ASSET_MIME)) return false;
  return types.includes('Files') || (dt.files?.length ?? 0) > 0;
}

export interface MediaLibraryProps {
  uploadQueue: UploadQueue;
  assets: Asset[];
  selectedAssetIds: string[];
  onToggleSelect: (id: string) => void;
  onDeleteAsset?: (assetId: string) => Promise<void>;
  /** „Auf Wand legen“ je Medium; ohne Handler gibt es den Button nicht. */
  onQuickInsert?: (asset: Asset) => void;
  /** Nimmt gewählte Dateien statt der Warteschlange entgegen (z. B. für Auto-Placement). */
  onUploadFiles?: (files: File[]) => void;
  readOnly?: boolean;
  /** Hinweis samt Hervorhebung, z. B. wenn beim Einfügen nichts angehakt ist. */
  prompt?: MediaPrompt | null;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds - m * 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** One unfinished upload: progress, warning/error and cancel/retry/dismiss. */
function UploadRow({ item, queue }: { item: UploadQueueItem; queue: UploadQueue }) {
  const active = item.status === 'queued' || item.status === 'uploading';
  const canRetry = (item.status === 'error' || item.status === 'aborted') && item.retryable !== false;
  const percent = Math.round(item.progress);
  const stateLabel = active
    ? item.status === 'queued'
      ? 'Warteschlange'
      : 'Wird hochgeladen'
    : item.status === 'aborted'
      ? 'Abgebrochen'
      : 'Fehlgeschlagen';
  return (
    <div className="flex flex-col gap-1 rounded-md border border-white/10 bg-[#111114] p-2">
      <div className="flex items-center justify-between text-[11px]">
        <span className="flex min-w-0 items-center gap-1">
          <span className="shrink-0 font-medium text-zinc-400">{stateLabel}</span>
          <span className="text-zinc-600" aria-hidden="true">·</span>
          <span className="truncate text-zinc-200" title={item.name}>{item.name}</span>
        </span>
        {active && <span className="ml-2 font-mono text-zinc-400 tabular-nums">{percent} %</span>}
      </div>
      {active && (
        <div
          className="h-1 overflow-hidden rounded-full bg-white/10"
          role="progressbar"
          aria-label={`Upload-Fortschritt für ${item.name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div className="h-full bg-white transition-[width]" style={{ width: `${item.progress}%` }} />
        </div>
      )}
      {item.warning && <p className="text-[11px] leading-snug text-amber-300">{item.warning}</p>}
      {item.error && <p className="text-[11px] leading-snug text-red-300">{item.error}</p>}
      <div className="flex justify-end gap-1">
        {active ? (
          <button
            type="button"
            aria-label={`Upload „${item.name}“ abbrechen`}
            onClick={() => queue.cancelUpload(item.id)}
            className={cn(ui.ghost, 'h-7 px-2 text-[11px]')}
          >
            Abbrechen
          </button>
        ) : (
          <>
            {canRetry && (
              <button
                type="button"
                onClick={() => queue.retryUpload(item.id)}
                className={cn(ui.ghost, 'h-7 px-2 text-[11px]')}
              >
                Erneut versuchen
              </button>
            )}
            <button
              type="button"
              aria-label={`Eintrag „${item.name}“ schließen`}
              onClick={() => queue.dismissUpload(item.id)}
              className={cn(ui.ghost, 'h-7 px-2 text-[11px]')}
            >
              Schließen
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Proxy/preview generation state for a video asset row: progress while processing, warning on failure. */
function AssetPreviewState({ asset }: { asset: Asset }) {
  const { status, progress } = useVideoPreviewStatus(asset.typ === 'video' ? asset.id : null);

  // Einmal pro Seitenaufruf darauf hinweisen, dass ein anderer Browser nicht auf die Konvertierung warten müsste.
  useEffect(() => {
    if (status !== 'processing' || conversionToastShown) return;
    conversionToastShown = true;
    showToast({
      id: 'preview-conversion',
      title: 'Upload fertig – Vorschau wird konvertiert',
      body: `${fileTypeLabel(asset)} läuft nicht zuverlässig in allen Browsern, deshalb erstellt der Server eine H.264-Vorschau. Der Upload ist abgeschlossen – du kannst schon weiterarbeiten.`,
      durationMs: 12000,
    });
  }, [status, asset]);

  if (status === 'processing') {
    const queued = typeof progress !== 'number';
    const phase = queued
        ? 'Wartet auf Konvertierung…'
        : 'Vorschau wird konvertiert';
    return (
      <div className="mt-1.5 flex flex-col gap-1" data-testid="asset-preview-processing">
        <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-sky-300">
          <span className="flex min-w-0 items-center gap-1">
            <Check className="size-3 shrink-0 text-emerald-400" aria-hidden="true" />
            <span className="shrink-0 text-emerald-300">Hochgeladen</span>
            <span className="text-zinc-600" aria-hidden="true">·</span>
            <span className="truncate">{phase}</span>
          </span>
          {!queued && <span className="font-mono tabular-nums">{Math.round(progress ?? 0)} %</span>}
        </div>
        <PreviewProgressBar
          progress={progress}
          label={`Vorschau für ${asset.originalName} wird konvertiert`}
        />
        <p className="text-[11px] leading-snug text-zinc-400">
          {`${fileTypeLabel(asset)} läuft nicht in jedem Browser, deshalb erstellt der Server eine H.264-Vorschau. Der Upload selbst ist schon fertig.`}
        </p>
      </div>
    );
  }
  if (status === 'failed') {
    return (
      <p
        className="mt-1.5 flex items-center gap-1 text-[11px] text-amber-300"
        data-testid="asset-preview-failed"
        title="Die Browser-Vorschau konnte nicht erstellt werden. Der Export auf die Videowand funktioniert trotzdem."
      >
        <WarningTriangle className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">Vorschau fehlgeschlagen (Export funktioniert)</span>
      </p>
    );
  }
  return null;
}

export function MediaLibrary({
  uploadQueue,
  assets,
  selectedAssetIds,
  onToggleSelect,
  onDeleteAsset,
  onQuickInsert,
  onUploadFiles,
  readOnly = false,
  prompt = null,
}: MediaLibraryProps) {
  const [error, setError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Asset | null>(null);
  const [pageDragActive, setPageDragActive] = useState(false);
  const dragDepthRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const [highlight, setHighlight] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!prompt) {
      setHighlight(false);
      return;
    }
    setHighlight(true);
    listRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    const timer = window.setTimeout(() => setHighlight(false), 2000);
    return () => window.clearTimeout(timer);
  }, [prompt?.nonce]);

  const uploadFiles = (files: File[]) => {
    if (files.length === 0) return;
    setError(null);
    if (onUploadFiles) onUploadFiles(files);
    else void uploadQueue.enqueueFiles(files);
  };

  const uploadFilesRef = useRef(uploadFiles);
  uploadFilesRef.current = uploadFiles;

  useEffect(() => {
    if (readOnly) {
      dragDepthRef.current = 0;
      setPageDragActive(false);
      return;
    }

    const hasOpenDialog = () => Boolean(document.querySelector("[role='dialog'], [role='alertdialog']"));

    const resetDrag = () => {
      dragDepthRef.current = 0;
      setPageDragActive(false);
      setDragActive(false);
      // Nur den Finder-Datei-Ghost beenden; Asset-Drags aus der Bibliothek enden über dragend/drop.
      if (getDragGhostSnapshot()?.kind === 'external') endDrag();
    };

    const onWindowDragEnter = (e: globalThis.DragEvent) => {
      if (hasOpenDialog() || !isExternalFileDrag(e.dataTransfer)) return;
      dragDepthRef.current += 1;
      setPageDragActive(true);
      startExternalFileDrag(inspectDataTransferItems(e.dataTransfer), e.clientX, e.clientY);
    };

    const onWindowDragOver = (e: globalThis.DragEvent) => {
      if (hasOpenDialog() || !isExternalFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      setPageDragActive(true);
      if (getDragGhostSnapshot()?.kind === 'external') updateDragPosition(e.clientX, e.clientY);
      else startExternalFileDrag(inspectDataTransferItems(e.dataTransfer), e.clientX, e.clientY);
    };

    const onWindowDragLeave = (e: globalThis.DragEvent) => {
      if (dragDepthRef.current > 0) dragDepthRef.current -= 1;
      if (dragDepthRef.current === 0 || !e.relatedTarget) resetDrag();
    };

    const onWindowDrop = (e: globalThis.DragEvent) => {
      const external = isExternalFileDrag(e.dataTransfer);
      resetDrag();
      if (!external || e.defaultPrevented || hasOpenDialog()) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) uploadFilesRef.current(files);
    };

    window.addEventListener('dragenter', onWindowDragEnter);
    window.addEventListener('dragover', onWindowDragOver);
    window.addEventListener('dragleave', onWindowDragLeave);
    window.addEventListener('drop', onWindowDrop);
    window.addEventListener('dragend', resetDrag);
    window.addEventListener('blur', resetDrag);
    return () => {
      window.removeEventListener('dragenter', onWindowDragEnter);
      window.removeEventListener('dragover', onWindowDragOver);
      window.removeEventListener('dragleave', onWindowDragLeave);
      window.removeEventListener('drop', onWindowDrop);
      window.removeEventListener('dragend', resetDrag);
      window.removeEventListener('blur', resetDrag);
    };
  }, [readOnly]);

  const onDrop = (e: DragEvent) => {
    if (!isExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDragActive(false);
    setPageDragActive(false);
    endDrag();
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) uploadFiles(files);
  };

  return (
    <section
      className={cn('flex flex-col gap-3 p-3', highlight && 'media-highlight')}
      data-highlight={highlight || undefined}
      aria-label="Medien"
    >
      <div className="flex items-center justify-between">
        <span className={ui.label}>Medien</span>
        <span className="font-mono text-[11px] text-zinc-500 tabular-nums">{assets.length}</span>
      </div>

      {!readOnly && (
        <div
          className={cn(
            'flex flex-col items-center gap-2 rounded-md border border-dashed px-3 py-4 text-center transition-colors',
            dragActive
              ? 'border-white/50 bg-white/[0.06] text-zinc-100'
              : 'border-white/15 bg-black/50 text-zinc-400',
          )}
          onDragOver={(e) => {
            if (!isExternalFileDrag(e.dataTransfer)) return;
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={onDrop}
        >
          <Upload className="size-5 text-zinc-500" aria-hidden="true" />
          <p className="text-[12px] text-zinc-400">Videos oder Bilder überall auf der Seite ablegen</p>
          <button type="button" onClick={() => inputRef.current?.click()} className={assets.length === 0 ? ui.primary : ui.secondary}>
            <Upload className="size-4" aria-hidden="true" />
            Dateien auswählen
          </button>
          <p className="text-[11px] leading-snug text-zinc-500 text-pretty">
            JPG, PNG, GIF oder MP4, MOV · max. 4 GB · Kein Ton auf der Wand · Canva: als PNG/MP4 exportieren
          </p>
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,video/*"
            multiple
            hidden
            aria-label="Dateien hochladen"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              uploadFiles(files);
            }}
          />
        </div>
      )}

      {error && (
        <div className="rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-[12px] text-red-300" role="alert">
          {error}
        </div>
      )}

      {!readOnly &&
        uploadQueue.items
          .filter((item) => item.status !== 'done')
          .map((item) => <UploadRow key={item.id} item={item} queue={uploadQueue} />)}

      <div ref={listRef} className="flex flex-col gap-3">
        {/* Die Live-Region bleibt stehen, damit Screenreader den Text melden; die Rolle nur mit Inhalt. */}
        <div aria-live="polite" role={prompt ? 'status' : undefined} className={prompt ? undefined : 'sr-only'}>
          {prompt && (
            <p key={prompt.nonce} className="text-[12px] font-medium text-amber-200 text-pretty">
              {prompt.message}
            </p>
          )}
        </div>
        {assets.length === 0 ? (
          <p className="py-2 text-[12px] text-zinc-500">Noch keine Medien hochgeladen.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {assets.map((asset) => {
              const selected = selectedAssetIds.includes(asset.id);
              return (
                <li
                  key={asset.id}
                  className={cn(
                    'group flex cursor-grab items-center gap-2 rounded-md border px-2.5 py-2 transition-colors active:cursor-grabbing',
                    selected
                      ? 'border-white/40 bg-white/[0.08]'
                      : 'border-white/10 bg-[#111114] hover:border-white/20',
                  )}
                  draggable={!readOnly}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(ASSET_MIME, asset.id);
                    e.dataTransfer.effectAllowed = 'copy';
                    // Native Drag-Vorschau ausblenden; stattdessen hängt das Thumbnail am Zeiger (DragThumbnailOverlay).
                    try {
                      const img = getTransparentDragImage();
                      if (img) e.dataTransfer.setDragImage?.(img, 0, 0);
                    } catch {
                      /* setDragImage nicht unterstützt */
                    }
                    startAssetDrag(asset, e.clientX, e.clientY);
                  }}
                  onDragEnd={() => endDrag()}
                >
                  {/* Das Label vergrößert die Klickfläche der Checkbox. */}
                  <label className="-m-1.5 flex shrink-0 cursor-pointer p-1.5">
                    <input
                      type="checkbox"
                      checked={selected}
                      onChange={() => onToggleSelect(asset.id)}
                      aria-label={`${asset.originalName} auswählen`}
                      className="size-4 accent-white"
                    />
                  </label>
                  <AssetThumbnail
                    asset={asset}
                    className="size-9 shrink-0 overflow-hidden rounded border border-white/10 bg-black"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12px] font-medium text-zinc-100" title={asset.originalName}>
                      {asset.originalName}
                    </p>
                    <p className="text-[11px] text-zinc-400 tabular-nums">
                      {asset.typ === 'video' ? 'Video' : 'Bild'} · {asset.breite}×{asset.hoehe}
                      {asset.typ === 'video' && typeof asset.dauer === 'number'
                        ? ` · ${formatDuration(asset.dauer)}`
                        : ''}
                    </p>
                    <AssetPreviewState asset={asset} />
                  </div>
                  {!readOnly && (onQuickInsert || onDeleteAsset) && (
                    // Untereinander, damit der Dateiname in der schmalen Spalte lesbar bleibt.
                    <div className="flex shrink-0 flex-col items-center">
                      {onQuickInsert && (
                        <button
                          type="button"
                          aria-label={`${asset.originalName} auf die Wand legen`}
                          title="Auf Wand legen"
                          onClick={() => onQuickInsert(asset)}
                          className={cn(ui.icon, 'size-7 sm:size-7 text-zinc-300 hover:text-white')}
                        >
                          <Plus className="size-4" aria-hidden="true" />
                        </button>
                      )}
                      {onDeleteAsset && (
                        <button
                          type="button"
                          aria-label={`${asset.originalName} löschen`}
                          title="Löschen"
                          onClick={() => setPendingDelete(asset)}
                          className={cn(ui.icon, 'size-7 sm:size-7 text-zinc-500 hover:text-red-400')}
                        >
                          <Trash className="size-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {!readOnly && <DragThumbnailOverlay />}

      <ConfirmDialog
        open={!readOnly && pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title="Medium löschen?"
        description="Clips mit diesem Medium werden aus der Timeline entfernt."
        confirmLabel="Löschen"
        onConfirm={() => {
          const id = pendingDelete?.id;
          setPendingDelete(null);
          if (!id || !onDeleteAsset) return;
          setError(null);
          onDeleteAsset(id).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Löschen fehlgeschlagen.'));
        }}
      />

      {pageDragActive &&
        !readOnly &&
        createPortal(
          <div
            data-testid="page-drop-overlay"
            className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6 backdrop-blur-[2px]"
          >
            <div className="flex max-w-md flex-col items-center gap-3 rounded-xl border-2 border-dashed border-white/50 bg-[#09090b]/95 px-10 py-8 text-center shadow-2xl shadow-black/80">
              <span className="flex size-12 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-white">
                <Upload className="size-6" aria-hidden="true" />
              </span>
              <p className="text-[16px] font-semibold text-zinc-50">Dateien hier ablegen</p>
              <p className="text-[13px] text-zinc-400 text-pretty">
                Bilder oder Videos werden direkt in deine Medienbibliothek hochgeladen.
              </p>
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
}
