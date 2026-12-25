import { useRef, useState } from 'react';
import type { Asset } from '@videowand/shared';
import { MediaImage, Movie, Upload, WarningTriangle, Xmark } from 'iconoir-react';
import type { UploadQueue, UploadQueueItem } from '../../hooks/useUploadQueue';
import { useVideoPreviewStatus } from '../../hooks/useVideoPreviewStatus';
import { assetFileUrl, assetVideoPosterUrl } from '../../api/client';
import { cn, ui } from '../../lib/ui';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MobileBottomSheet } from './MobileBottomSheet';

export interface MobileMediaSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** e.g. "Monitor 1" or "Ganze Wand"; null: placed automatically by format */
  targetLabel: string | null;
  assets: Asset[];
  uploadQueue: UploadQueue;
  onUploadFiles: (files: FileList | File[]) => void;
  onSelectAsset: (asset: Asset) => void;
  onDeleteAsset: (assetId: string) => Promise<boolean>;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds - m * 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

/** One upload-queue row: name, size, progress, warning/error and a 44px cancel/dismiss target. */
function UploadQueueRow({
  item,
  onCancel,
  onRetry,
  onDismiss,
}: {
  item: UploadQueueItem;
  onCancel: (uploadId: string) => void;
  onRetry: (uploadId: string) => void;
  onDismiss: (uploadId: string) => void;
}) {
  const active = item.status === 'queued' || item.status === 'uploading';
  const showProgress = active;
  const canRetry = (item.status === 'error' || item.status === 'aborted') && item.retryable !== false;
  return (
    <li className="rounded-lg border border-white/10 bg-[#111114] p-3">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <p className="truncate text-[13px] font-medium text-zinc-100" title={item.name}>
              {item.name}
            </p>
            <p className="shrink-0 font-mono text-[12px] text-zinc-500 tabular-nums">
              {formatBytes(item.sizeBytes)}
            </p>
          </div>
          {showProgress && (
            <div className="mt-2">
              <div
                className="h-1 w-full overflow-hidden rounded-full bg-white/10"
                role="progressbar"
                aria-valuenow={Math.round(item.progress)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`Upload-Fortschritt für ${item.name}`}
              >
                <div
                  className="h-full rounded-full bg-white transition-[width] duration-300"
                  style={{ width: `${Math.max(2, Math.round(item.progress))}%` }}
                />
              </div>
              <p className="mt-1 font-mono text-[12px] text-zinc-400 tabular-nums">
                {item.status === 'queued' ? 'Warteschlange' : `${Math.round(item.progress)} %`}
              </p>
            </div>
          )}
          {item.status === 'aborted' && (
            <p className="mt-1.5 text-[12px] text-zinc-500">Abgebrochen</p>
          )}
          {item.warning && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[12px] leading-snug text-amber-300">
              <WarningTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>{item.warning}</span>
            </p>
          )}
          {item.error && (
            <p className="mt-1.5 text-[12px] leading-snug text-red-400">{item.error}</p>
          )}
          {canRetry && (
            <button
              type="button"
              onClick={() => onRetry(item.id)}
              className="mt-2 inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center justify-center rounded-lg border border-white/15 px-4 text-[13px] font-medium text-zinc-100 active:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
            >
              Erneut versuchen
            </button>
          )}
        </div>
        <button
          type="button"
          aria-label={active ? `Upload „${item.name}“ abbrechen` : `Eintrag „${item.name}“ schließen`}
          title={active ? 'Abbrechen' : 'Schließen'}
          onClick={() => (active ? onCancel(item.id) : onDismiss(item.id))}
          className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.07] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
        >
          <Xmark className="size-4" aria-hidden="true" />
        </button>
      </div>
    </li>
  );
}

/** 1:1 media tile with crisp thumbnail, "Konvertiert…" badge, name/duration overlay and a delete hit area. */
function MobileAssetTile({
  asset,
  onSelect,
  onRequestDelete,
}: {
  asset: Asset;
  onSelect: () => void;
  onRequestDelete: () => void;
}) {
  const isVideo = asset.typ === 'video';
  const { status } = useVideoPreviewStatus(asset.id, { enabled: isVideo });
  const src = isVideo ? assetVideoPosterUrl(asset.id) : assetFileUrl(asset.id);
  const [imgFailed, setImgFailed] = useState(false);
  return (
    <div className="relative aspect-square overflow-hidden rounded-lg border border-white/10 bg-black">
      <button
        type="button"
        onClick={onSelect}
        aria-label={`${isVideo ? 'Video' : 'Foto'} „${asset.originalName}“ platzieren`}
        className="absolute inset-0 h-full w-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/50"
      >
        <span className="absolute inset-0 flex items-center justify-center text-zinc-600">
          {isVideo ? (
            <Movie className="size-6" aria-hidden="true" />
          ) : (
            <MediaImage className="size-6" aria-hidden="true" />
          )}
        </span>
        {!imgFailed && (
          <img
            src={src}
            alt=""
            loading="lazy"
            draggable={false}
            className="absolute inset-0 size-full object-cover"
            onError={() => setImgFailed(true)}
          />
        )}
        <span className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-1 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-1.5 pb-1.5 pt-6 text-left">
          <span className="min-w-0 truncate text-[12px] font-medium text-zinc-200">
            {asset.originalName}
          </span>
          {isVideo && typeof asset.dauer === 'number' && (
            <span className="shrink-0 font-mono text-[12px] text-zinc-400 tabular-nums">
              {formatDuration(asset.dauer)}
            </span>
          )}
        </span>
      </button>
      {status === 'processing' && (
        <span className="absolute bottom-7 left-1 z-10 rounded-full border border-white/20 bg-black/80 px-2 py-0.5 text-[12px] font-medium text-zinc-100">
          Konvertiert…
        </span>
      )}
      <button
        type="button"
        aria-label={`„${asset.originalName}“ löschen`}
        title="Löschen"
        onClick={(e) => {
          e.stopPropagation();
          onRequestDelete();
        }}
        className="absolute right-1 top-1 z-10 inline-flex size-11 cursor-pointer items-center justify-center rounded-md bg-black/70 text-zinc-300 hover:bg-black/90 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/50"
      >
        <Xmark className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

/** Bottom sheet to pick or upload media; picks land at the playhead on the chosen track. */
export function MobileMediaSheet({
  open,
  onOpenChange,
  targetLabel,
  assets,
  uploadQueue,
  onUploadFiles,
  onSelectAsset,
  onDeleteAsset,
}: MobileMediaSheetProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [deleteTarget, setDeleteTarget] = useState<Asset | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  // Finished uploads already appear as thumbnails under "Deine Medien" – keep the queue lean.
  const visibleQueueItems = uploadQueue.items.filter((item) => item.status !== 'done');

  const isEmpty = assets.length === 0 && visibleQueueItems.length === 0;

  const handleFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) onUploadFiles(files);
    // Reset so the same file can be picked again in one session.
    e.target.value = '';
  };

  const confirmDelete = async () => {
    const target = deleteTarget;
    if (!target) return;
    setDeleteBusy(true);
    try {
      await onDeleteAsset(target.id);
      setDeleteTarget(null);
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <MobileBottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={targetLabel === null ? 'Medium hinzufügen' : `Medium für ${targetLabel}`}
      subtitle={
        targetLabel === null
          ? 'Wird passend zum Format platziert'
          : 'Tippe auf ein Medium zum Platzieren'
      }
    >
      <div className="flex flex-col gap-4">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,image/gif,video/*"
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={handleFiles}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-white text-black text-[14px] font-semibold hover:bg-zinc-200 active:bg-zinc-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        >
          <Upload className="size-4" aria-hidden="true" />
          Foto oder Video wählen
        </button>
        <p className="-mt-2 text-center text-[12px] leading-snug text-zinc-400">
          JPG, PNG, GIF oder MP4, MOV · max. 4 GB · Kein Ton auf der Wand · Canva: als PNG/MP4 exportieren
        </p>

        {visibleQueueItems.length > 0 && (
          <section className="flex flex-col gap-2" aria-label="Uploads">
            {uploadQueue.hasActiveUploads && (
              <p className="text-[12px] font-medium text-amber-300">
                App während des Uploads geöffnet lassen.
              </p>
            )}
            <ul className="flex flex-col gap-2">
              {visibleQueueItems.map((item) => (
                <UploadQueueRow
                  key={item.id}
                  item={item}
                  onCancel={uploadQueue.cancelUpload}
                  onRetry={uploadQueue.retryUpload}
                  onDismiss={uploadQueue.dismissUpload}
                />
              ))}
            </ul>
          </section>
        )}

        {isEmpty ? (
          <div className="rounded-xl border border-white/10 bg-[#111114] px-4 py-8 text-center">
            <p className="text-[13px] leading-relaxed text-zinc-400">
              Noch keine Medien hochgeladen. Wähle Fotos oder Videos aus deiner Mediathek.
            </p>
          </div>
        ) : (
          <section className="flex flex-col gap-2.5">
            <h3 className={cn(ui.label, 'text-zinc-300')}>Deine Medien</h3>
            <div className="grid grid-cols-3 gap-2">
              {assets.map((asset) => (
                <MobileAssetTile
                  key={asset.id}
                  asset={asset}
                  onSelect={() => {
                    onSelectAsset(asset);
                    onOpenChange(false);
                  }}
                  onRequestDelete={() => setDeleteTarget(asset)}
                />
              ))}
            </div>
          </section>
        )}
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleteBusy) setDeleteTarget(null);
        }}
        title="Medium löschen?"
        description="Clips mit diesem Medium werden aus der Timeline entfernt."
        confirmLabel="Löschen"
        destructive
        busy={deleteBusy}
        onConfirm={() => void confirmDelete()}
      />
    </MobileBottomSheet>
  );
}
