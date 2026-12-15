import { useRef, useState, type DragEvent } from 'react';
import type { Asset } from '@videowand/shared';
import { MediaImage, Movie, Trash, Upload } from 'iconoir-react';
import { ApiError, uploadAssetWithTus } from '../api/client';
import { cn, ui } from '../lib/ui';

export interface MediaLibraryProps {
  beitragId: string | null;
  ensureBeitrag: () => Promise<string>;
  assets: Asset[];
  selectedAssetIds: string[];
  onToggleSelect: (id: string) => void;
  onUploaded: () => Promise<void>;
  onDeleteAsset?: (assetId: string) => Promise<void>;
  readOnly?: boolean;
}

interface ActiveUpload {
  name: string;
  percent: number;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds - m * 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function MediaLibrary({
  beitragId,
  ensureBeitrag,
  assets,
  selectedAssetIds,
  onToggleSelect,
  onUploaded,
  onDeleteAsset,
  readOnly = false,
}: MediaLibraryProps) {
  const [uploads, setUploads] = useState<ActiveUpload[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const uploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setError(null);
    let id = beitragId;
    try {
      id = id ?? (await ensureBeitrag());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Beitrag konnte nicht angelegt werden.');
      return;
    }
    for (const file of files) {
      setUploads((u) => [...u, { name: file.name, percent: 0 }]);
      try {
        const { promise } = uploadAssetWithTus({
          beitragId: id,
          file,
          onProgress: (percent) =>
            setUploads((u) => u.map((x) => (x.name === file.name ? { ...x, percent } : x))),
        });
        await promise;
        await onUploaded();
      } catch (e) {
        const msg = e instanceof ApiError || e instanceof Error ? e.message : 'Upload fehlgeschlagen.';
        setError(`„${file.name}“ konnte nicht hochgeladen werden: ${msg}`);
      } finally {
        setUploads((u) => u.filter((x) => x.name !== file.name));
      }
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    void uploadFiles(Array.from(e.dataTransfer.files));
  };

  return (
    <section className="flex flex-col gap-3 p-3" aria-label="Medien">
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
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={onDrop}
        >
          <Upload className="size-4 text-zinc-500" aria-hidden="true" />
          <p className="text-[12px] text-zinc-400">Videos oder Bilder hierher ziehen</p>
          <button type="button" onClick={() => inputRef.current?.click()} className={cn(ui.secondary, 'h-9 text-[12px] sm:h-7')}>
            <Upload className="size-3.5" aria-hidden="true" />
            Dateien auswählen
          </button>
          <input
            ref={inputRef}
            type="file"
            accept="video/*,image/*"
            multiple
            hidden
            aria-label="Dateien hochladen"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              void uploadFiles(files);
            }}
          />
        </div>
      )}

      {error && (
        <div className="rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-[12px] text-red-300" role="alert">
          {error}
        </div>
      )}

      {uploads.map((u) => (
        <div key={u.name} className="flex flex-col gap-1 rounded-md border border-white/10 bg-[#111114] p-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="truncate text-zinc-200">{u.name}</span>
            <span className="ml-2 font-mono text-zinc-400 tabular-nums">{Math.round(u.percent)} %</span>
          </div>
          <div
            className="h-1 overflow-hidden rounded-full bg-white/10"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(u.percent)}
          >
            <div className="h-full bg-white transition-[width]" style={{ width: `${u.percent}%` }} />
          </div>
        </div>
      ))}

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
                  e.dataTransfer.setData('application/x-videowand-asset', asset.id);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
              >
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() => onToggleSelect(asset.id)}
                  aria-label={`${asset.originalName} auswählen`}
                  className="size-3.5 shrink-0 accent-white"
                />
                <span className="shrink-0 text-zinc-500">
                  {asset.typ === 'video' ? (
                    <Movie className="size-3.5" aria-hidden="true" />
                  ) : (
                    <MediaImage className="size-3.5" aria-hidden="true" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-medium text-zinc-100" title={asset.originalName}>
                    {asset.originalName}
                  </p>
                  <p className="font-mono text-[10px] text-zinc-500 tabular-nums">
                    {asset.typ === 'video' ? 'Video' : 'Bild'} · {asset.breite}×{asset.hoehe}
                    {asset.typ === 'video' && typeof asset.dauer === 'number'
                      ? ` · ${formatDuration(asset.dauer)}`
                      : ''}
                  </p>
                </div>
                {!readOnly && onDeleteAsset && (
                  <button
                    type="button"
                    aria-label={`${asset.originalName} löschen`}
                    title="Löschen"
                    onClick={() => {
                      setError(null);
                      onDeleteAsset(asset.id).catch((e: unknown) =>
                        setError(e instanceof Error ? e.message : 'Löschen fehlgeschlagen.'),
                      );
                    }}
                    className={cn(ui.icon, 'size-8 text-zinc-500 hover:text-red-400 sm:size-6')}
                  >
                    <Trash className="size-3.5" aria-hidden="true" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
