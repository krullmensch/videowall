import { useRef, useState, type DragEvent } from 'react';
import type { Asset } from '@videowand/shared';
import { ApiError, uploadAssetWithTus } from '../api/client';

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
  return `${m}:${String(s).padStart(2, '0')} min`;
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
    <section className="card media-library" aria-label="Medien">
      <h2>Medien</h2>
      {!readOnly && (
        <div
          className={`dropzone${dragActive ? ' active' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={onDrop}
        >
          <p>Videos und Bilder hierher ziehen oder</p>
          <button type="button" onClick={() => inputRef.current?.click()}>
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
        <div className="banner error" role="alert">
          {error}
        </div>
      )}

      {uploads.map((u) => (
        <div key={u.name} className="upload-progress">
          <span>
            {u.name} – {Math.round(u.percent)} %
          </span>
          <div
            className="progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(u.percent)}
          >
            <div style={{ width: `${u.percent}%` }} />
          </div>
        </div>
      ))}

      {assets.length === 0 ? (
        <p className="muted">Noch keine Medien hochgeladen.</p>
      ) : (
        <ul className="asset-list">
          {assets.map((asset) => {
            const selected = selectedAssetIds.includes(asset.id);
            return (
              <li
                key={asset.id}
                className={`asset-item${selected ? ' selected' : ''}`}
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
                />
                <span className="name" title={asset.originalName}>
                  {asset.originalName}
                </span>
                <span className="badge">{asset.typ === 'video' ? 'Video' : 'Bild'}</span>
                <span className="muted">
                  {asset.breite}×{asset.hoehe}
                </span>
                {asset.typ === 'video' && typeof asset.dauer === 'number' && (
                  <span className="muted">{formatDuration(asset.dauer)}</span>
                )}
                {!readOnly && onDeleteAsset && (
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      setError(null);
                      onDeleteAsset(asset.id).catch((e: unknown) =>
                        setError(e instanceof Error ? e.message : 'Löschen fehlgeschlagen.'),
                      );
                    }}
                  >
                    Löschen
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
