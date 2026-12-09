import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import {
  DEFAULT_BEZEL_PX,
  type Asset,
  type Beitrag,
  type BeitragStatus,
  type RenderStatus,
  type Timeline,
} from '@videowand/shared';
import {
  ApiError,
  deleteAsset,
  einreichen,
  getBeitrag,
  getPublicEinstellungen,
  updateBeitrag,
  zurueckziehen,
} from '../api/client';
import { MediaLibrary } from '../components/MediaLibrary';
import { TimelineEditor } from '../components/TimelineEditor';

const STATUS_LABELS: Record<BeitragStatus, string> = {
  entwurf: 'Entwurf',
  eingereicht: 'Eingereicht',
  freigegeben: 'Freigegeben',
  abgelehnt: 'Abgelehnt',
  archiviert: 'Archiviert',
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

  const [titel, setTitel] = useState('');
  const [einreicherName, setEinreicherName] = useState('');
  const [kontakt, setKontakt] = useState('');
  const [timeline, setTimeline] = useState<Timeline>({ version: 1, clips: [] });

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [withdrawn, setWithdrawn] = useState(false);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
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

  if (!id) {
    return (
      <main className="page">
        <div className="banner error">Ungültiger Beitrags-Link.</div>
      </main>
    );
  }

  if (loading) {
    return (
      <main className="page">
        <p className="muted">Lade Beitrag…</p>
      </main>
    );
  }

  if (withdrawn) {
    return (
      <main className="page">
        <section className="card">
          <h1>Beitrag wurde zurückgezogen</h1>
          <p className="muted">Alle hochgeladenen Dateien wurden gelöscht.</p>
          <Link to="/" className="button-link">
            Neuen Beitrag einreichen
          </Link>
        </section>
      </main>
    );
  }

  if (!beitrag) {
    return (
      <main className="page">
        <div className="banner error" role="alert">
          {error ?? 'Beitrag nicht gefunden.'}
        </div>
        <Link to="/" className="button-link">
          Zur Startseite
        </Link>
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
      setConfirmWithdraw(false);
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

  return (
    <main className="page">
      <div className="status-header">
        <div>
          <h1>{beitrag.titel || 'Unbenannter Beitrag'}</h1>
          <p className="muted">Eingereicht von {beitrag.einreicherName || 'Unbekannt'}</p>
        </div>
        <div className="badge-row">
          <span className={`badge status-${beitrag.status}`}>{STATUS_LABELS[beitrag.status]}</span>
          {beitrag.status === 'freigegeben' && (
            <span className={`badge render-${beitrag.renderStatus}`}>
              {renderStatusText(beitrag.renderStatus, beitrag.renderFortschritt, beitrag.renderFehler)}
            </span>
          )}
        </div>
      </div>

      {justSubmitted && (
        <div className="banner ok" role="status">
          Vielen Dank! Dein Beitrag wurde eingereicht. Speichere dir den privaten Status-Link unten ab.
        </div>
      )}

      <section className="card link-box">
        <div>
          <strong>Privater Status-Link</strong>
          <p className="muted small-text">
            Über diesen Link kannst du jederzeit den Status prüfen und deinen Beitrag bis zur Freigabe bearbeiten oder zurückziehen.
          </p>
          <code className="status-link-code">{privateLink}</code>
        </div>
        <button type="button" onClick={handleCopyLink}>
          {copied ? 'Kopiert!' : 'Link kopieren'}
        </button>
      </section>

      {!isEditable && (
        <div className="banner hint" role="status">
          Dieser Beitrag wurde bereits geprüft und kann nicht mehr geändert werden.
        </div>
      )}

      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="banner ok" role="status">
          {notice}
        </div>
      )}

      {isEditable ? (
        <>
          <section className="card">
            <h2>Angaben bearbeiten</h2>
            <div className="form-grid">
              <label htmlFor="status-titel">
                Titel *
                <input
                  id="status-titel"
                  type="text"
                  value={titel}
                  onChange={(e) => setTitel(e.target.value)}
                />
              </label>
              <label htmlFor="status-name">
                Dein Name *
                <input
                  id="status-name"
                  type="text"
                  value={einreicherName}
                  onChange={(e) => setEinreicherName(e.target.value)}
                />
              </label>
              <label htmlFor="status-kontakt">
                Kontakt (optional)
                <input
                  id="status-kontakt"
                  type="text"
                  value={kontakt}
                  onChange={(e) => setKontakt(e.target.value)}
                />
              </label>
            </div>
          </section>

          <section className="card">
            <h2>Medien</h2>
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
          </section>

          <section className="card">
            <h2>Wandvorschau &amp; Timeline</h2>
            <TimelineEditor
              timeline={timeline}
              assets={assets}
              bezelPx={bezelPx}
              selectedAssetIds={selectedAssetIds}
              onChange={setTimeline}
            />
          </section>

          <div className="action-row">
            <button type="button" className="primary" onClick={handleSave} disabled={busy}>
              Änderungen speichern
            </button>
            {beitrag.status === 'entwurf' && (
              <button type="button" className="primary" onClick={handleSubmit} disabled={busy}>
                Beitrag einreichen
              </button>
            )}
            {!confirmWithdraw ? (
              <button
                type="button"
                className="danger"
                onClick={() => setConfirmWithdraw(true)}
                disabled={busy}
              >
                Beitrag zurückziehen
              </button>
            ) : (
              <span className="confirm-group">
                <span>Wirklich löschen?</span>
                <button type="button" className="danger" onClick={handleWithdraw} disabled={busy}>
                  Endgültig zurückziehen
                </button>
                <button type="button" onClick={() => setConfirmWithdraw(false)} disabled={busy}>
                  Abbrechen
                </button>
              </span>
            )}
          </div>
        </>
      ) : (
        <section className="card">
          <h2>Wandvorschau (nur lesend)</h2>
          <p className="muted">
            Kontakt: {beitrag.kontakt || '–'} · Gesamtdauer: {beitrag.dauer.toFixed(1)} s
          </p>
          <TimelineEditor timeline={beitrag.timeline} assets={assets} bezelPx={bezelPx} readOnly />
        </section>
      )}
    </main>
  );
}
