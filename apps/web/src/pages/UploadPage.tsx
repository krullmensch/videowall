import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  DEFAULT_BEZEL_PX,
  type Asset,
  type Timeline,
} from '@videowand/shared';
import {
  ApiError,
  createBeitrag,
  deleteAsset,
  einreichen,
  getBeitrag,
  getPublicEinstellungen,
  updateBeitrag,
} from '../api/client';
import { MediaLibrary } from '../components/MediaLibrary';
import { TimelineEditor } from '../components/TimelineEditor';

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

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draftStatusPath, setDraftStatusPath] = useState<string | null>(null);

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
      setError('Bitte gib einen Titel an.');
      return;
    }
    if (!einreicherName.trim()) {
      setError('Bitte gib deinen Namen an.');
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

  return (
    <main className="page">
      <h1>Beitrag für die Videowand einreichen</h1>
      <p className="muted">
        Lade Videos oder Bilder hoch, ordne sie auf den drei Hochformat-Monitoren an und prüfe das Ergebnis in der Wandvorschau.
      </p>

      <section className="card">
        <h2>1. Angaben zum Beitrag</h2>
        <div className="form-grid">
          <label htmlFor="titel">
            Titel *
            <input
              id="titel"
              type="text"
              value={titel}
              onChange={(e) => setTitel(e.target.value)}
              placeholder="z. B. Semesterausstellung 2026"
            />
          </label>
          <label htmlFor="einreicherName">
            Dein Name *
            <input
              id="einreicherName"
              type="text"
              value={einreicherName}
              onChange={(e) => setEinreicherName(e.target.value)}
              placeholder="Vor- und Nachname"
            />
          </label>
          <label htmlFor="kontakt">
            Kontakt (optional)
            <input
              id="kontakt"
              type="text"
              value={kontakt}
              onChange={(e) => setKontakt(e.target.value)}
              placeholder="E-Mail für Rückfragen"
            />
          </label>
        </div>
      </section>

      <section className="card">
        <h2>2. Medien hochladen</h2>
        <MediaLibrary
          beitragId={beitragId}
          ensureBeitrag={ensureBeitrag}
          assets={assets}
          selectedAssetIds={selectedAssetIds}
          onToggleSelect={handleToggleSelect}
          onUploaded={reloadBeitrag}
          onDeleteAsset={handleDeleteAsset}
        />
      </section>

      <section className="card">
        <h2>3. Wandvorschau &amp; Timeline</h2>
        <TimelineEditor
          timeline={timeline}
          assets={assets}
          bezelPx={bezelPx}
          selectedAssetIds={selectedAssetIds}
          onChange={setTimeline}
        />
      </section>

      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="banner ok" role="status">
          <span>{notice}</span>
          {draftStatusPath && (
            <>
              {' '}
              Privater Status-Link:{' '}
              <Link to={draftStatusPath}>{`${window.location.origin}${draftStatusPath}`}</Link>
            </>
          )}
        </div>
      )}

      <div className="action-row">
        <button type="button" onClick={handleSaveDraft} disabled={busy}>
          Entwurf speichern
        </button>
        <button type="button" className="primary" onClick={handleSubmit} disabled={busy}>
          {busy ? 'Wird eingereicht…' : 'Beitrag einreichen'}
        </button>
      </div>
    </main>
  );
}
