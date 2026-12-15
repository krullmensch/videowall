import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import {
  DEFAULT_BEZEL_PX,
  type Asset,
  type Beitrag,
  type BeitragStatus,
  type Clip,
  type RenderStatus,
  type Timeline,
} from '@videowand/shared';
import { Check, Copy, FloppyDisk, MoreHoriz, SendDiagonal, Trash } from 'iconoir-react';
import {
  ApiError,
  deleteAsset,
  einreichen,
  getBeitrag,
  getPublicEinstellungen,
  updateBeitrag,
  zurueckziehen,
} from '../api/client';
import { HeaderActions } from '../components/HeaderSlot';
import { MediaLibrary } from '../components/MediaLibrary';
import {
  CONFLICT_MESSAGE,
  ClipInspector,
  TimelineEditor,
  hasClipConflict,
} from '../components/TimelineEditor';
import { ActionMenu } from '../components/ui/ActionMenu';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { cn, ui } from '../lib/ui';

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

function renderStatusText(status: RenderStatus, fortschritt?: number, fehler?: string): string {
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
      return `Renderfehler: ${fehler || 'Unbekannter Fehler'}`;
  }
}

export function StatusPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const justSubmitted = Boolean((location.state as { justSubmitted?: boolean } | null)?.justSubmitted);

  const [bezelPx, setBezelPx] = useState(DEFAULT_BEZEL_PX);
  const [beitrag, setBeitrag] = useState<Beitrag | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<'beitrag' | 'clip'>('beitrag');
  const [inspectorConflict, setInspectorConflict] = useState<string | null>(null);

  const [titel, setTitel] = useState('');
  const [einreicherName, setEinreicherName] = useState('');
  const [kontakt, setKontakt] = useState('');
  const [timeline, setTimeline] = useState<Timeline>({ version: 1, clips: [] });

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [withdrawn, setWithdrawn] = useState(false);
  const [confirmWithdrawOpen, setConfirmWithdrawOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const [detail, pub] = await Promise.all([
        getBeitrag(id),
        getPublicEinstellungen().catch(() => ({ bezelPx: DEFAULT_BEZEL_PX, fps: 30 })),
      ]);
      setBeitrag(detail.beitrag);
      setAssets(detail.assets);
      setTitel(detail.beitrag.titel);
      setEinreicherName(detail.beitrag.einreicherName);
      setKontakt(detail.beitrag.kontakt ?? '');
      setTimeline(detail.beitrag.timeline);
      setBezelPx(pub.bezelPx);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Beitrag konnte nicht geladen werden.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSelectClip = (clipId: string | null) => {
    setSelectedClipId(clipId);
    setRightTab(clipId ? 'clip' : 'beitrag');
  };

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
          {error ?? 'Beitrag nicht gefunden.'}
        </div>
        <div>
          <Link to="/" className={ui.secondary}>
            Zur Startseite
          </Link>
        </div>
      </main>
    );
  }

  const isEditable = beitrag.status === 'entwurf' || beitrag.status === 'eingereicht';
  const privateLink = `${window.location.origin}/beitrag/${beitrag.id}`;

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard?.writeText(privateLink);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleSave = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const updated = await updateBeitrag(beitrag.id, {
        titel: titel.trim(),
        einreicherName: einreicherName.trim(),
        kontakt: kontakt.trim(),
        timeline,
      });
      setBeitrag(updated.beitrag);
      setAssets(updated.assets);
      setTimeline(updated.beitrag.timeline);
      setNotice('Änderungen gespeichert.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Speichern fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await updateBeitrag(beitrag.id, {
        titel: titel.trim(),
        einreicherName: einreicherName.trim(),
        kontakt: kontakt.trim(),
        timeline,
      });
      const submitted = await einreichen(beitrag.id);
      setBeitrag(submitted.beitrag);
      setAssets(submitted.assets);
      setNotice('Beitrag wurde eingereicht.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Einreichen fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async () => {
    setError(null);
    setBusy(true);
    try {
      await zurueckziehen(beitrag.id);
      setWithdrawn(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Zurückziehen fehlgeschlagen.');
    } finally {
      setBusy(false);
      setConfirmWithdrawOpen(false);
    }
  };

  const handleDeleteAsset = async (assetId: string) => {
    setError(null);
    try {
      await deleteAsset(beitrag.id, assetId);
      setSelectedAssetIds((prev) => prev.filter((x) => x !== assetId));
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Datei konnte nicht gelöscht werden.');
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
        <span className={ui.badge}>
          <span className={cn('size-1.5 rounded-full', STATUS_DOT[beitrag.status])} aria-hidden="true" />
          <span>{STATUS_LABELS[beitrag.status]}</span>
        </span>
        {beitrag.status === 'freigegeben' && (
          <span className={cn(ui.badge, 'hidden sm:inline-flex')}>
            {renderStatusText(beitrag.renderStatus, beitrag.renderFortschritt, beitrag.renderFehler)}
          </span>
        )}
        {isEditable && (
          <>
            <button
              type="button"
              onClick={handleSave}
              disabled={busy}
              aria-label="Änderungen speichern"
              title="Änderungen speichern"
              className={ui.secondary}
            >
              <FloppyDisk className="size-3.5" aria-hidden="true" />
              <span className={ui.srLabel}>Änderungen speichern</span>
            </button>
            {beitrag.status === 'entwurf' && (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={busy}
                aria-label="Beitrag einreichen"
                title="Beitrag einreichen"
                className={ui.primary}
              >
                <SendDiagonal className="size-3.5" aria-hidden="true" />
                <span className={ui.srLabel}>Beitrag einreichen</span>
              </button>
            )}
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
          </>
        )}
      </HeaderActions>

      {/* Kompakte Status-Link-Leiste */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#09090b] px-4 py-1.5 text-[12px]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 font-medium text-zinc-400">Privater Status-Link</span>
          <code className="truncate rounded border border-white/10 bg-black px-2 py-0.5 font-mono text-[11px] text-zinc-200">
            {privateLink}
          </code>
        </div>
        <button type="button" onClick={handleCopyLink} className={cn(ui.ghost, 'h-8 px-2 text-[11px] sm:h-6')}>
          {copied ? (
            <Check className="size-3.5 text-emerald-400" aria-hidden="true" />
          ) : (
            <Copy className="size-3.5" aria-hidden="true" />
          )}
          <span>{copied ? 'Kopiert!' : 'Link kopieren'}</span>
        </button>
      </div>

      {justSubmitted && (
        <div
          className="border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-[12px] text-emerald-200"
          role="status"
        >
          Vielen Dank! Dein Beitrag wurde eingereicht. Speichere dir den privaten Status-Link oben ab.
        </div>
      )}

      {!isEditable && (
        <div
          className="border-b border-amber-400/20 bg-amber-400/10 px-4 py-2 text-[12px] text-amber-200"
          role="status"
        >
          Dieser Beitrag wurde bereits geprüft und kann nicht mehr geändert werden.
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

      {/* Workbench */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {isEditable && (
          <aside className="order-2 w-full shrink-0 border-t border-white/10 bg-[#09090b] md:order-1 md:w-64 md:overflow-y-auto md:border-r md:border-t-0">
            <MediaLibrary
              beitragId={beitrag.id}
              ensureBeitrag={async () => beitrag.id}
              assets={assets}
              selectedAssetIds={selectedAssetIds}
              onToggleSelect={(assetId) =>
                setSelectedAssetIds((prev) =>
                  prev.includes(assetId) ? prev.filter((x) => x !== assetId) : [...prev, assetId],
                )
              }
              onUploaded={load}
              onDeleteAsset={handleDeleteAsset}
            />
          </aside>
        )}

        <section className="order-3 flex min-h-0 min-w-0 flex-1 flex-col bg-[#050507] md:order-2">
          <TimelineEditor
            timeline={isEditable ? timeline : beitrag.timeline}
            assets={assets}
            bezelPx={bezelPx}
            readOnly={!isEditable}
            selectedAssetIds={selectedAssetIds}
            selectedClipId={selectedClipId}
            onSelectClip={handleSelectClip}
            renderInspectorExternally
            externalConflict={inspectorConflict}
            onClearExternalConflict={() => setInspectorConflict(null)}
            onChange={setTimeline}
          />
        </section>

        <aside className="order-1 flex w-full shrink-0 flex-col border-b border-white/10 bg-[#09090b] md:order-3 md:w-80 md:border-b-0 md:border-l">
          {isEditable ? (
            <>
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
                  <h1 className="text-[14px] font-semibold text-zinc-100 truncate">
                    {beitrag.titel || 'Unbenannter Beitrag'}
                  </h1>
                  <label htmlFor="status-titel" className="flex flex-col gap-1 text-[12px] text-zinc-300">
                    <span>Titel *</span>
                    <input
                      id="status-titel"
                      type="text"
                      value={titel}
                      onChange={(e) => setTitel(e.target.value)}
                      className={ui.input}
                    />
                  </label>
                  <label htmlFor="status-name" className="flex flex-col gap-1 text-[12px] text-zinc-300">
                    <span>Dein Name *</span>
                    <input
                      id="status-name"
                      type="text"
                      value={einreicherName}
                      onChange={(e) => setEinreicherName(e.target.value)}
                      className={ui.input}
                    />
                  </label>
                  <label htmlFor="status-kontakt" className="flex flex-col gap-1 text-[12px] text-zinc-300">
                    <span>Kontakt (optional)</span>
                    <input
                      id="status-kontakt"
                      type="text"
                      value={kontakt}
                      onChange={(e) => setKontakt(e.target.value)}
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
            </>
          ) : (
            <div className="flex flex-col gap-3 p-4">
              <div>
                <h1 className="text-[14px] font-semibold text-zinc-100">
                  {beitrag.titel || 'Unbenannter Beitrag'}
                </h1>
                <p className="mt-0.5 text-[12px] text-zinc-400">
                  Eingereicht von {beitrag.einreicherName || 'Unbekannt'}
                </p>
              </div>
              <dl className="grid grid-cols-2 gap-2 border-t border-white/10 pt-3 text-[12px]">
                <dt className="text-zinc-500">Kontakt</dt>
                <dd className="text-right text-zinc-200">{beitrag.kontakt || '–'}</dd>
                <dt className="text-zinc-500">Gesamtdauer</dt>
                <dd className="text-right font-mono tabular-nums text-zinc-200">{beitrag.dauer.toFixed(1)} s</dd>
              </dl>
            </div>
          )}
        </aside>
      </div>

      <ConfirmDialog
        open={confirmWithdrawOpen}
        onOpenChange={setConfirmWithdrawOpen}
        title="Beitrag endgültig zurückziehen?"
        description="Alle hochgeladenen Medien und Timeline-Daten dieses Beitrags werden unwiderruflich gelöscht."
        confirmLabel="Endgültig zurückziehen"
        busy={busy}
        onConfirm={() => void handleWithdraw()}
      />
    </main>
  );
}
