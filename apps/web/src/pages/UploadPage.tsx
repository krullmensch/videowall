import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  DEFAULT_BEZEL_PX,
  type Asset,
  type Clip,
  type Timeline,
} from '@videowand/shared';
import { FloppyDisk, SendDiagonal } from 'iconoir-react';
import {
  ApiError,
  createBeitrag,
  deleteAsset,
  einreichen,
  getBeitrag,
  getPublicEinstellungen,
  updateBeitrag,
} from '../api/client';
import { HeaderActions } from '../components/HeaderSlot';
import { MediaLibrary } from '../components/MediaLibrary';
import {
  CONFLICT_MESSAGE,
  ClipInspector,
  TimelineEditor,
  hasClipConflict,
} from '../components/TimelineEditor';
import { cn, ui } from '../lib/ui';

const EMPTY_TIMELINE: Timeline = { version: 1, clips: [] };

export function UploadPage() {
  const navigate = useNavigate();
  const [bezelPx, setBezelPx] = useState(DEFAULT_BEZEL_PX);
  const [beitragId, setBeitragId] = useState<string | null>(null);
  const beitragIdRef = useRef<string | null>(null);

  const [titel, setTitel] = useState('');
  const [einreicherName, setEinreicherName] = useState('');
  const [kontakt, setKontakt] = useState('');
  const [assets, setAssets] = useState<Asset[]>([]);
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [timeline, setTimeline] = useState<Timeline>(EMPTY_TIMELINE);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<'beitrag' | 'clip'>('beitrag');
  const [inspectorConflict, setInspectorConflict] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draftStatusPath, setDraftStatusPath] = useState<string | null>(null);

  const titelInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    getPublicEinstellungen()
      .then((res) => {
        if (active && typeof res.bezelPx === 'number') setBezelPx(res.bezelPx);
      })
      .catch(() => {
        /* fallback to DEFAULT_BEZEL_PX */
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSelectClip = (clipId: string | null) => {
    setSelectedClipId(clipId);
    setRightTab(clipId ? 'clip' : 'beitrag');
  };

  const ensureBeitrag = async (): Promise<string> => {
    if (beitragIdRef.current) return beitragIdRef.current;
    const created = await createBeitrag({
      titel: titel.trim(),
      einreicherName: einreicherName.trim(),
      kontakt: kontakt.trim() || undefined,
    });
    beitragIdRef.current = created.beitrag.id;
    setBeitragId(created.beitrag.id);
    setAssets(created.assets);
    return created.beitrag.id;
  };

  const reloadBeitrag = async () => {
    const id = beitragIdRef.current;
    if (!id) return;
    const detail = await getBeitrag(id);
    setAssets(detail.assets);
  };

  const handleToggleSelect = (assetId: string) => {
    setSelectedAssetIds((prev) =>
      prev.includes(assetId) ? prev.filter((id) => id !== assetId) : [...prev, assetId],
    );
  };

  const handleDeleteAsset = async (assetId: string) => {
    const id = beitragIdRef.current;
    if (!id) return;
    setError(null);
    try {
      await deleteAsset(id, assetId);
      setSelectedAssetIds((prev) => prev.filter((x) => x !== assetId));
      await reloadBeitrag();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Datei konnte nicht gelöscht werden.');
    }
  };

  const handleSaveDraft = async () => {
    setError(null);
    setNotice(null);
    setDraftStatusPath(null);
    setBusy(true);
    try {
      const id = await ensureBeitrag();
      const updated = await updateBeitrag(id, {
        titel: titel.trim(),
        einreicherName: einreicherName.trim(),
        kontakt: kontakt.trim(),
        timeline,
      });
      setAssets(updated.assets);
      setTimeline(updated.beitrag.timeline);
      setNotice('Entwurf gespeichert.');
      setDraftStatusPath(`/beitrag/${id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Entwurf konnte nicht gespeichert werden.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async () => {
    setError(null);
    setNotice(null);
    setDraftStatusPath(null);

    if (!titel.trim()) {
      setRightTab('beitrag');
      setError('Bitte gib einen Titel an.');
      titelInputRef.current?.focus();
      return;
    }
    if (!einreicherName.trim()) {
      setRightTab('beitrag');
      setError('Bitte gib deinen Namen an.');
      nameInputRef.current?.focus();
      return;
    }
    if (timeline.clips.length === 0) {
      setError('Bitte füge mindestens einen Clip in die Timeline ein.');
      return;
    }

    setBusy(true);
    try {
      const id = await ensureBeitrag();
      await updateBeitrag(id, {
        titel: titel.trim(),
        einreicherName: einreicherName.trim(),
        kontakt: kontakt.trim(),
        timeline,
      });
      const submitted = await einreichen(id);
      navigate(`/beitrag/${submitted.beitrag.id}`, { state: { justSubmitted: true } });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Einreichen fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  const selectedClip = timeline.clips.find((c) => c.id === selectedClipId) ?? null;
  const selectedAsset = selectedClip ? assets.find((a) => a.id === selectedClip.assetId) : undefined;

  const updateInspectorClip = (next: Clip): boolean => {
    if (hasClipConflict(next, timeline.clips)) {
      setInspectorConflict(CONFLICT_MESSAGE);
      return false;
    }
    setInspectorConflict(null);
    setTimeline((prev) => ({ ...prev, clips: prev.clips.map((c) => (c.id === next.id ? next : c)) }));
    return true;
  };

  const removeInspectorClip = () => {
    if (!selectedClip) return;
    setInspectorConflict(null);
    setTimeline((prev) => ({ ...prev, clips: prev.clips.filter((c) => c.id !== selectedClip.id) }));
    handleSelectClip(null);
  };

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <HeaderActions>
        <span className={cn(ui.badge, 'hidden sm:inline-flex')}>
          <span className="size-1.5 rounded-full bg-zinc-400" aria-hidden="true" />
          {beitragId ? 'Entwurf' : 'Neuer Beitrag'}
        </span>
        <button
          type="button"
          onClick={handleSaveDraft}
          disabled={busy}
          aria-label="Entwurf speichern"
          title="Entwurf speichern"
          className={ui.secondary}
        >
          <FloppyDisk className="size-3.5" aria-hidden="true" />
          <span className={ui.srLabel}>Entwurf speichern</span>
        </button>
        <button
          type="button"
          onClick={handleSubmit}
          disabled={busy}
          aria-label={busy ? 'Wird eingereicht…' : 'Beitrag einreichen'}
          title={
            !titel.trim()
              ? 'Titel angeben'
              : !einreicherName.trim()
                ? 'Namen angeben'
                : timeline.clips.length === 0
                  ? 'Mindestens einen Clip anlegen'
                  : 'Beitrag einreichen'
          }
          className={ui.primary}
        >
          <SendDiagonal className="size-3.5" aria-hidden="true" />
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
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* Linke Spalte: Medien */}
        <aside className="order-2 w-full shrink-0 border-t border-white/10 bg-[#09090b] md:order-1 md:w-64 md:overflow-y-auto md:border-r md:border-t-0">
          <MediaLibrary
            beitragId={beitragId}
            ensureBeitrag={ensureBeitrag}
            assets={assets}
            selectedAssetIds={selectedAssetIds}
            onToggleSelect={handleToggleSelect}
            onUploaded={reloadBeitrag}
            onDeleteAsset={handleDeleteAsset}
          />
        </aside>

        {/* Mitte: Unified 3-Monitor-Bühne + 3-Zeilen-Timeline-Dock */}
        <section className="order-3 flex min-h-0 min-w-0 flex-1 flex-col bg-[#050507] md:order-2">
          <TimelineEditor
            timeline={timeline}
            assets={assets}
            bezelPx={bezelPx}
            selectedAssetIds={selectedAssetIds}
            selectedClipId={selectedClipId}
            onSelectClip={handleSelectClip}
            renderInspectorExternally
            externalConflict={inspectorConflict}
            onClearExternalConflict={() => setInspectorConflict(null)}
            compactMobile
            onChange={setTimeline}
          />
        </section>

        {/* Rechte Spalte: Tabbed Inspector (Beitrag | Clip) */}
        <aside className="order-1 flex w-full shrink-0 flex-col border-b border-white/10 bg-[#09090b] md:order-3 md:w-80 md:border-b-0 md:border-l">
          <div className="flex h-12 shrink-0 items-center border-b border-white/10 px-2 sm:h-10" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'beitrag'}
              onClick={() => setRightTab('beitrag')}
              className={cn(
                'min-h-9 flex-1 rounded px-2 py-1 text-[12px] sm:min-h-0 font-medium transition-colors cursor-pointer',
                rightTab === 'beitrag' ? 'bg-white/[0.08] text-white' : 'text-zinc-400 hover:text-zinc-200',
              )}
            >
              Beitrag
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'clip'}
              onClick={() => setRightTab('clip')}
              className={cn(
                'min-h-9 flex-1 rounded px-2 py-1 text-[12px] sm:min-h-0 font-medium transition-colors cursor-pointer',
                rightTab === 'clip' ? 'bg-white/[0.08] text-white' : 'text-zinc-400 hover:text-zinc-200',
              )}
            >
              Clip
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className={cn('flex flex-col gap-3 p-4', rightTab !== 'beitrag' && 'hidden')}>
              <div>
                <h1 className="text-[14px] font-semibold text-zinc-100 text-balance">
                  Beitrag einreichen
                </h1>
                <p className="mt-1 text-[12px] text-zinc-400 text-pretty">
                  Ordne Bilder und Videos auf den drei Hochformat-Monitoren an und prüfe die Vorschau.
                </p>
              </div>

              <label htmlFor="titel" className="flex flex-col gap-1 text-[12px] text-zinc-300">
                <span>Titel *</span>
                <input
                  ref={titelInputRef}
                  id="titel"
                  type="text"
                  value={titel}
                  onChange={(e) => setTitel(e.target.value)}
                  placeholder="z. B. Semesterausstellung 2026"
                  className={ui.input}
                />
              </label>

              <label htmlFor="einreicherName" className="flex flex-col gap-1 text-[12px] text-zinc-300">
                <span>Dein Name *</span>
                <input
                  ref={nameInputRef}
                  id="einreicherName"
                  type="text"
                  value={einreicherName}
                  onChange={(e) => setEinreicherName(e.target.value)}
                  placeholder="Vor- und Nachname"
                  className={ui.input}
                />
              </label>

              <label htmlFor="kontakt" className="flex flex-col gap-1 text-[12px] text-zinc-300">
                <span>Kontakt (optional)</span>
                <input
                  id="kontakt"
                  type="text"
                  value={kontakt}
                  onChange={(e) => setKontakt(e.target.value)}
                  placeholder="E-Mail für Rückfragen"
                  className={ui.input}
                />
              </label>
            </div>

            {rightTab === 'clip' && (
              <ClipInspector
                clip={selectedClip}
                asset={selectedAsset}
                bezelPx={bezelPx}
                onUpdate={updateInspectorClip}
                onRemove={removeInspectorClip}
              />
            )}
          </div>
        </aside>
      </div>
    </main>
  );
}
