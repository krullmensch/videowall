import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import type {
  AdminDashboardResponse,
  MonitorRotation,
  UpdateEinstellungenRequest,
} from '@videowand/shared';
import {
  ApiError,
  ablehnen,
  adminDeleteBeitrag,
  adminLogout,
  adminMe,
  adminPlayerPreviewUrl,
  archivieren,
  freigeben,
  getDashboard,
  playNow,
  putQueue,
  removeFromQueue,
  sofortRendern,
  updateAdminEinstellungen,
} from '../api/client';
import { InstagramStoriesTab } from '../components/InstagramStoriesTab';
import { TimelineEditor } from '../components/TimelineEditor';
import { AdminLoginPage } from './AdminLoginPage';

type TabKey = 'jetzt' | 'eingang' | 'warteschlange' | 'render' | 'instagram' | 'einstellungen';

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  invalid_state: 'Die Anmeldung ist abgelaufen oder ungültig. Bitte erneut versuchen.',
  access_denied: 'Der Zugriff wurde bei Instagram abgelehnt.',
  missing_code: 'Instagram hat keinen Autorisierungscode geliefert. Bitte erneut versuchen.',
  not_configured: 'Instagram ist auf dem Server noch nicht konfiguriert.',
  channel_not_found: 'Der Kanal wurde nicht gefunden.',
  handle_mismatch: 'Das angemeldete Instagram-Konto passt nicht zum gewählten Kanal.',
  oauth_failed: 'Die Verbindung mit Instagram ist fehlgeschlagen. Bitte erneut versuchen.',
};
const OAUTH_ERROR_FALLBACK = 'Die Verbindung mit Instagram ist fehlgeschlagen.';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatTime(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function AdminDashboardPage() {
  const [authState, setAuthState] = useState<'checking' | 'unauthenticated' | 'authenticated'>('checking');
  const [dashboard, setDashboard] = useState<AdminDashboardResponse | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<TabKey>(() => (searchParams.get('tab') === 'instagram' ? 'instagram' : 'jetzt'));
  const [expandedEingangId, setExpandedEingangId] = useState<string | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const oauthHandled = useRef(false);

  const [bezelPx, setBezelPx] = useState(99);
  const [fps, setFps] = useState(30);
  const [notfallBeitragId, setNotfallBeitragId] = useState<string>('');
  const [renderFensterStart, setRenderFensterStart] = useState('23:00');
  const [renderFensterEnde, setRenderFensterEnde] = useState('05:00');
  const [archivZiel, setArchivZiel] = useState('');
  const [rotations, setRotations] = useState<[MonitorRotation, MonitorRotation, MonitorRotation]>([
    'cw',
    'cw',
    'cw',
  ]);

  const syncSettings = (data: AdminDashboardResponse) => {
    const e = data.einstellungen;
    setBezelPx(e.bezelPx);
    setFps(e.fps);
    setNotfallBeitragId(e.notfallBeitragId ?? '');
    setRenderFensterStart(e.renderFensterStart);
    setRenderFensterEnde(e.renderFensterEnde);
    setArchivZiel(e.archivZiel);
    setRotations([...e.drehungProMonitor] as [MonitorRotation, MonitorRotation, MonitorRotation]);
  };

  const loadDashboard = useCallback(async () => {
    try {
      const data = await getDashboard();
      setDashboard(data);
      syncSettings(data);
      setRefreshKey((k) => k + 1);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthState('unauthenticated');
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Dashboard konnte nicht geladen werden.');
    }
  }, []);

  useEffect(() => {
    let active = true;
    adminMe()
      .then((res) => {
        if (!active) return;
        if (res.authenticated) {
          setAuthState('authenticated');
          void loadDashboard();
        } else {
          setAuthState('unauthenticated');
        }
      })
      .catch(() => {
        if (active) setAuthState('unauthenticated');
      });
    return () => {
      active = false;
    };
  }, [loadDashboard]);

  // Rückkehr vom Instagram-OAuth-Flow: Ergebnis anzeigen und Query-Parameter entfernen.
  useEffect(() => {
    if (authState !== 'authenticated' || oauthHandled.current) return;
    const oauth = searchParams.get('oauth');
    if (!oauth) return;
    oauthHandled.current = true;
    setTab('instagram');
    if (oauth === 'ok') {
      setError(null);
      setNotice('Instagram-Kanal erfolgreich verbunden.');
    } else if (oauth === 'error') {
      const reason = searchParams.get('reason') ?? '';
      setNotice(null);
      setError(OAUTH_ERROR_MESSAGES[reason] ?? OAUTH_ERROR_FALLBACK);
    }
    setSearchParams({}, { replace: true });
  }, [authState, searchParams, setSearchParams]);

  const runAction = async (fn: () => Promise<unknown>, okMessage?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      await loadDashboard();
      if (okMessage) setNotice(okMessage);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Aktion fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  const handleReorder = async (fromIdx: number, toIdx: number) => {
    if (!dashboard || fromIdx === toIdx || toIdx < 0 || toIdx >= dashboard.queue.length) return;
    const ids = dashboard.queue.map((q) => q.beitrag.id);
    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved);
    await runAction(() => putQueue(ids), 'Warteschlange aktualisiert.');
  };

  const handleDropOnQueue = (targetIdx: number) => (e: DragEvent) => {
    e.preventDefault();
    if (dragIndex !== null && dragIndex !== targetIdx) {
      void handleReorder(dragIndex, targetIdx);
    }
    setDragIndex(null);
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    const payload: UpdateEinstellungenRequest = {
      bezelPx: Number(bezelPx),
      fps: Number(fps),
      notfallBeitragId: notfallBeitragId || null,
      renderFensterStart,
      renderFensterEnde,
      archivZiel,
      drehungProMonitor: rotations,
    };
    await runAction(() => updateAdminEinstellungen(payload), 'Einstellungen gespeichert.');
  };

  if (authState === 'checking') {
    return (
      <main className="page">
        <p className="muted">Prüfe Anmeldung…</p>
      </main>
    );
  }

  if (authState === 'unauthenticated') {
    return (
      <AdminLoginPage
        onLoggedIn={() => {
          setAuthState('authenticated');
          void loadDashboard();
        }}
      />
    );
  }

  if (!dashboard) {
    return (
      <main className="page">
        <p className="muted">Lade Verwaltung…</p>
      </main>
    );
  }

  const finishedBeitraege = dashboard.renderListe.filter((b) => b.renderStatus === 'fertig');
  const { playerStatus, aktuellerBeitrag, aktuelleStory, online } = dashboard.jetztLaeuft;

  return (
    <main className="page">
      <div className="status-header">
        <div>
          <h1>Videowand-Verwaltung</h1>
          <p className="muted">Freigaben, Warteschlange, Render-Status und Einstellungen</p>
        </div>
        <div className="action-row">
          <button type="button" onClick={() => void loadDashboard()} disabled={busy}>
            Aktualisieren
          </button>
          <button
            type="button"
            onClick={async () => {
              await adminLogout().catch(() => {});
              setDashboard(null);
              setAuthState('unauthenticated');
            }}
          >
            Abmelden
          </button>
        </div>
      </div>

      <nav className="tabs" aria-label="Verwaltungsbereiche">
        <button type="button" className={tab === 'jetzt' ? 'primary' : ''} onClick={() => setTab('jetzt')}>
          Jetzt läuft
        </button>
        <button type="button" className={tab === 'eingang' ? 'primary' : ''} onClick={() => setTab('eingang')}>
          Eingang ({dashboard.eingang.length})
        </button>
        <button
          type="button"
          className={tab === 'warteschlange' ? 'primary' : ''}
          onClick={() => setTab('warteschlange')}
        >
          Warteschlange ({dashboard.queue.length})
        </button>
        <button type="button" className={tab === 'render' ? 'primary' : ''} onClick={() => setTab('render')}>
          Render-Status ({dashboard.renderListe.length})
        </button>
        <button
          type="button"
          className={tab === 'instagram' ? 'primary' : ''}
          onClick={() => setTab('instagram')}
        >
          Instagram Stories
        </button>
        <button
          type="button"
          className={tab === 'einstellungen' ? 'primary' : ''}
          onClick={() => setTab('einstellungen')}
        >
          Einstellungen
        </button>
      </nav>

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

      {tab === 'jetzt' && <section className="card">
        <h2>Jetzt läuft</h2>
        <div className="badge-row">
          <span className={`badge ${online ? 'status-freigegeben' : 'status-abgelehnt'}`}>
            {online ? 'Online' : 'Offline'}
          </span>
          <span className="badge">
            {playerStatus?.ndiActive ? 'NDI aktiv' : 'NDI inaktiv'}
          </span>
          {playerStatus && (
            <span className="muted small-text">
              Letztes Lebenszeichen: {new Date(playerStatus.updatedAt).toLocaleString('de-DE')}
            </span>
          )}
        </div>

        <div className="now-playing-grid">
          <div>
            {aktuelleStory ? (
              <>
                <h3>Instagram Story · @{aktuelleStory.channelHandle}</h3>
                <p className="muted">
                  Position: {formatTime(playerStatus?.positionSeconds ?? 0)} / {formatTime(aktuelleStory.dauer)}
                </p>
              </>
            ) : aktuellerBeitrag ? (
              <>
                <h3>{aktuellerBeitrag.titel}</h3>
                <p>
                  Einreichende Person: <strong>{aktuellerBeitrag.einreicherName}</strong>
                </p>
                <p className="muted">
                  Position: {formatTime(playerStatus?.positionSeconds ?? 0)} / {formatTime(aktuellerBeitrag.dauer)}
                </p>
              </>
            ) : (
              <p className="muted">Aktuell kein Beitrag gemeldet.</p>
            )}

            <div className="storage-box">
              <strong>Speicher</strong>
              <p className="muted">Server-Medien: {formatBytes(dashboard.speicher.serverBytes)}</p>
              <p className="muted">
                Mac-Player:{' '}
                {dashboard.speicher.macUsedBytes !== null && dashboard.speicher.macFreeBytes !== null
                  ? `${formatBytes(dashboard.speicher.macUsedBytes)} belegt · ${formatBytes(dashboard.speicher.macFreeBytes)} frei`
                  : 'Keine Daten vom Mac'}
              </p>
            </div>
          </div>

          <div>
            {playerStatus?.hasPreviewImage ? (
              <img
                src={`${adminPlayerPreviewUrl}?t=${refreshKey}`}
                alt="Live-Vorschau der Videowand"
                className="live-preview-img"
              />
            ) : (
              <div className="empty-preview">Noch kein Live-Vorschaubild vom Player.</div>
            )}
          </div>
        </div>
      </section>}

      {tab === 'eingang' && <section className="card">
        <h2>Eingang</h2>
        {dashboard.eingang.length === 0 ? (
          <p className="muted">Keine offenen Einreichungen vorhanden.</p>
        ) : (
          <div className="stack">
            {dashboard.eingang.map(({ beitrag, assets }) => {
              const isOpen = expandedEingangId === beitrag.id;
              return (
                <article key={beitrag.id} className="subcard">
                  <div className="subcard-head">
                    <div>
                      <h3>{beitrag.titel}</h3>
                      <p className="muted small-text">
                        Von <strong>{beitrag.einreicherName}</strong>
                        {beitrag.kontakt ? ` (${beitrag.kontakt})` : ''} · Dauer: {beitrag.dauer.toFixed(1)} s ·{' '}
                        {new Date(beitrag.erstelltAm).toLocaleString('de-DE')}
                      </p>
                    </div>
                    <div className="action-row">
                      <button
                        type="button"
                        onClick={() => setExpandedEingangId(isOpen ? null : beitrag.id)}
                      >
                        {isOpen ? 'Vorschau schließen' : 'Vorschau ansehen'}
                      </button>
                      <button
                        type="button"
                        className="primary"
                        disabled={busy}
                        onClick={() => void runAction(() => freigeben(beitrag.id), `„${beitrag.titel}“ freigegeben.`)}
                      >
                        Freigeben
                      </button>
                      <button
                        type="button"
                        className="danger"
                        disabled={busy}
                        onClick={() => void runAction(() => ablehnen(beitrag.id), `„${beitrag.titel}“ abgelehnt.`)}
                      >
                        Ablehnen
                      </button>
                    </div>
                  </div>
                  {isOpen && (
                    <div className="preview-collapse">
                      <TimelineEditor
                        timeline={beitrag.timeline}
                        assets={assets}
                        bezelPx={dashboard.einstellungen.bezelPx}
                        readOnly
                      />
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>}

      {tab === 'warteschlange' && <section className="card">
        <h2>Warteschlange</h2>
        {dashboard.queue.length === 0 ? (
          <p className="muted">Die Warteschlange ist leer. Fertig gerenderte Beiträge erscheinen hier automatisch.</p>
        ) : (
          <ol className="queue-list">
            {dashboard.queue.map(({ beitrag }, index) => (
              <li
                key={beitrag.id}
                className="queue-item"
                draggable
                onDragStart={() => setDragIndex(index)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleDropOnQueue(index)}
              >
                <div className="queue-meta">
                  <span className="queue-pos">{index + 1}.</span>
                  <div>
                    <strong>{beitrag.titel}</strong>
                    <div className="muted small-text">
                      Von {beitrag.einreicherName} · {beitrag.dauer.toFixed(1)} s
                    </div>
                  </div>
                </div>
                <div className="action-row">
                  <button
                    type="button"
                    aria-label={`${beitrag.titel} nach oben`}
                    disabled={busy || index === 0}
                    onClick={() => void handleReorder(index, index - 1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    aria-label={`${beitrag.titel} nach unten`}
                    disabled={busy || index === dashboard.queue.length - 1}
                    onClick={() => void handleReorder(index, index + 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void runAction(() => playNow(beitrag.id), `„${beitrag.titel}“ wird sofort abgespielt.`)}
                  >
                    Jetzt abspielen
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runAction(() => removeFromQueue(beitrag.id), 'Aus Warteschlange entfernt.')}
                  >
                    Aus Warteschlange
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runAction(() => archivieren(beitrag.id), `„${beitrag.titel}“ archiviert.`)}
                  >
                    Archivieren
                  </button>
                  <button
                    type="button"
                    className="danger"
                    disabled={busy}
                    onClick={() => void runAction(() => adminDeleteBeitrag(beitrag.id), `„${beitrag.titel}“ gelöscht.`)}
                  >
                    Löschen
                  </button>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>}

      {tab === 'render' && <section className="card">
        <h2>Render-Status</h2>
        {dashboard.renderListe.length === 0 ? (
          <p className="muted">Keine freigegebenen Beiträge vorhanden.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Titel</th>
                <th>Einreichende Person</th>
                <th>Status</th>
                <th>Aktion</th>
              </tr>
            </thead>
            <tbody>
              {dashboard.renderListe.map((b) => (
                <tr key={b.id}>
                  <td>{b.titel}</td>
                  <td>{b.einreicherName}</td>
                  <td>
                    <span className={`badge render-${b.renderStatus}`}>{b.renderStatus}</span>
                    {b.renderStatus === 'laeuft' && (
                      <div className="progress" aria-label={`Fortschritt ${b.renderFortschritt ?? 0} Prozent`}>
                        <div style={{ width: `${Math.min(100, Math.max(0, b.renderFortschritt ?? 0))}%` }} />
                      </div>
                    )}
                    {b.renderStatus === 'fehler' && b.renderFehler && (
                      <div className="small-text error-text">{b.renderFehler}</div>
                    )}
                  </td>
                  <td>
                    {(b.renderStatus === 'geplant' || b.renderStatus === 'fehler') && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(() => sofortRendern(b.id), `„${b.titel}“ für sofortiges Rendern vorgemerkt.`)
                        }
                      >
                        {b.renderStatus === 'fehler' ? 'Erneut versuchen' : 'Sofort rendern'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {(dashboard.archivierte.length > 0 || dashboard.abgelehnte.length > 0) && (
          <div className="secondary-lists">
            <h3>Archiv &amp; Abgelehnt</h3>
            <ul>
              {[...dashboard.archivierte, ...dashboard.abgelehnte].map((b) => (
                <li key={b.id} className="queue-item">
                  <span>
                    <strong>{b.titel}</strong> ({b.einreicherName}) – <span className="badge">{b.status}</span>
                  </span>
                  <button
                    type="button"
                    className="danger"
                    disabled={busy}
                    onClick={() => void runAction(() => adminDeleteBeitrag(b.id), `„${b.titel}“ gelöscht.`)}
                  >
                    Löschen
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>}

      {tab === 'instagram' && (
        <InstagramStoriesTab busy={busy} onBusy={setBusy} onError={setError} onNotice={setNotice} />
      )}

      {tab === 'einstellungen' && <section className="card">
        <h2>Einstellungen</h2>
        <form onSubmit={handleSaveSettings} className="settings-form">
          <div className="form-grid">
            <label htmlFor="cfg-bezel">
              Stegbreite (bezelPx)
              <input
                id="cfg-bezel"
                type="number"
                min={0}
                max={500}
                value={bezelPx}
                onChange={(e) => setBezelPx(Number(e.target.value))}
              />
            </label>
            <label htmlFor="cfg-fps">
              Bildrate (FPS)
              <input
                id="cfg-fps"
                type="number"
                min={15}
                max={60}
                value={fps}
                onChange={(e) => setFps(Number(e.target.value))}
              />
            </label>
            <label htmlFor="cfg-notfall">
              Notfall-Beitrag
              <select
                id="cfg-notfall"
                value={notfallBeitragId}
                onChange={(e) => setNotfallBeitragId(e.target.value)}
              >
                <option value="">Kein Notfall-Beitrag</option>
                {finishedBeitraege.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.titel} ({b.einreicherName})
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor="cfg-start">
              Render-Fenster Start (HH:MM)
              <input
                id="cfg-start"
                type="text"
                value={renderFensterStart}
                onChange={(e) => setRenderFensterStart(e.target.value)}
                placeholder="23:00"
              />
            </label>
            <label htmlFor="cfg-end">
              Render-Fenster Ende (HH:MM)
              <input
                id="cfg-end"
                type="text"
                value={renderFensterEnde}
                onChange={(e) => setRenderFensterEnde(e.target.value)}
                placeholder="05:00"
              />
            </label>
            <label htmlFor="cfg-archiv">
              Archiv-Zielordner
              <input
                id="cfg-archiv"
                type="text"
                value={archivZiel}
                onChange={(e) => setArchivZiel(e.target.value)}
              />
            </label>
          </div>

          <h3>Drehrichtung je Monitor</h3>
          <div className="form-grid">
            {([0, 1, 2] as const).map((idx) => (
              <label key={idx} htmlFor={`cfg-rot-${idx}`}>
                Monitor {idx + 1}
                <select
                  id={`cfg-rot-${idx}`}
                  value={rotations[idx]}
                  onChange={(e) => {
                    const next = [...rotations] as [MonitorRotation, MonitorRotation, MonitorRotation];
                    next[idx] = e.target.value as MonitorRotation;
                    setRotations(next);
                  }}
                >
                  <option value="cw">90° im Uhrzeigersinn (cw)</option>
                  <option value="ccw">90° gegen Uhrzeigersinn (ccw)</option>
                </select>
              </label>
            ))}
          </div>

          <div className="action-row">
            <button type="submit" className="primary" disabled={busy}>
              Einstellungen speichern
            </button>
          </div>
        </form>
      </section>}
    </main>
  );
}
