import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import type {
  AdminCleanupResult,
  AdminDashboardResponse,
  ArchivStatus,
  Beitrag,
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
  archivExport,
  archivieren,
  freigeben,
  getDashboard,
  neuRendernAlle,
  playNow,
  putQueue,
  removeFromQueue,
  runAdminCleanup,
  setKalibrierung,
  sofortRendern,
  updateAdminEinstellungen,
} from '../api/client';
import { CalibrationPanel } from '../components/CalibrationPanel';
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

function renderStatusLabel(b: Beitrag): string {
  switch (b.renderStatus) {
    case 'geplant':
      return b.sofortRendern ? 'Sofort geplant' : 'Geplant (Nachtfenster)';
    case 'laeuft':
      return 'Läuft';
    case 'fertig':
      return 'Fertig';
    case 'fehler':
      return 'Fehler';
    default:
      return 'Ausstehend';
  }
}

const ARCHIV_STATUS_LABELS: Record<ArchivStatus, { label: string; className: string }> = {
  warte_auf_video: { label: 'Wartet auf Video vom Mac', className: 'status-warn' },
  exportiert: { label: 'Exportiert', className: 'status-freigegeben' },
  fehler: { label: 'Export-Fehler', className: 'status-abgelehnt' },
};

function formatCleanupSummary(res: AdminCleanupResult): string {
  return `Aufgeräumt: ${res.deletedDrafts} Entwürfe, ${res.cleanedRejectedAssets} abgelehnte Medien, ${res.deletedStaleUploads} veraltete Uploads (${formatBytes(res.freedBytes)} freigegeben).`;
}

export function AdminDashboardPage() {
  const [authState, setAuthState] = useState<'checking' | 'unauthenticated' | 'authenticated'>('checking');
  const [dashboard, setDashboard] = useState<AdminDashboardResponse | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<TabKey>(() => (searchParams.get('tab') === 'instagram' ? 'instagram' : 'jetzt'));
  const [expandedEingangId, setExpandedEingangId] = useState<string | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [instagramRefreshToken, setInstagramRefreshToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cleanupResult, setCleanupResult] = useState<AdminCleanupResult | null>(null);
  const oauthHandled = useRef(false);
  const settingsDirtyRef = useRef(false);

  const [bezelPx, setBezelPx] = useState(99);
  const [fps, setFps] = useState(30);
  const [notfallBeitragId, setNotfallBeitragId] = useState<string>('');
  const [renderFensterStart, setRenderFensterStart] = useState('01:00');
  const [renderFensterEnde, setRenderFensterEnde] = useState('06:00');
  const [archivZiel, setArchivZiel] = useState('');
  const [rotations, setRotations] = useState<[MonitorRotation, MonitorRotation, MonitorRotation]>([
    'cw',
    'cw',
    'cw',
  ]);

  const syncSettings = useCallback((data: AdminDashboardResponse) => {
    const e = data.einstellungen;
    setBezelPx(e.bezelPx);
    setFps(e.fps);
    setNotfallBeitragId(e.notfallBeitragId ?? '');
    setRenderFensterStart(e.renderFensterStart);
    setRenderFensterEnde(e.renderFensterEnde);
    setArchivZiel(e.archivZiel);
    setRotations([...e.drehungProMonitor] as [MonitorRotation, MonitorRotation, MonitorRotation]);
  }, []);

  const loadDashboard = useCallback(async () => {
    try {
      const data = await getDashboard();
      setDashboard(data);
      if (!settingsDirtyRef.current) {
        syncSettings(data);
      }
      setRefreshKey((k) => k + 1);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthState('unauthenticated');
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Dashboard konnte nicht geladen werden.');
    }
  }, [syncSettings]);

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

  // Automatisches 5-Sekunden-Polling auf "Jetzt läuft" und "Render-Status"
  useEffect(() => {
    if (authState !== 'authenticated') return;
    if (tab !== 'jetzt' && tab !== 'render') return;
    const timer = setInterval(() => {
      void loadDashboard();
    }, 5_000);
    return () => clearInterval(timer);
  }, [authState, tab, loadDashboard]);

  const runAction = async <T,>(
    fn: () => Promise<T>,
    okMessage?: string | ((result: T) => string),
  ) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await fn();
      await loadDashboard();
      if (okMessage) {
        setNotice(typeof okMessage === 'function' ? okMessage(result) : okMessage);
      }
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
    await runAction(async () => {
      await updateAdminEinstellungen(payload);
      settingsDirtyRef.current = false;
    }, 'Einstellungen gespeichert.');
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
  const currentQueueIds = dashboard.queue.map((q) => q.beitrag.id);
  const queueIdSet = new Set(currentQueueIds);
  const unqueuedFinished = finishedBeitraege.filter((b) => !queueIdSet.has(b.id));
  const { playerStatus, aktuellerBeitrag, aktuelleStory, online } = dashboard.jetztLaeuft;
  const playbackDuration = aktuelleStory?.dauer ?? aktuellerBeitrag?.dauer ?? 0;
  const playbackPos = playerStatus?.positionSeconds ?? 0;
  const playbackPercent =
    playbackDuration > 0 ? Math.min(100, Math.max(0, (playbackPos / playbackDuration) * 100)) : 0;

  return (
    <main className="page">
      <div className="status-header">
        <div>
          <h1>Videowand-Verwaltung</h1>
          <p className="muted">Freigaben, Warteschlange, Render-Status und Einstellungen</p>
        </div>
        <div className="action-row">
          <button
            type="button"
            onClick={() => {
              void loadDashboard();
              if (tab === 'instagram') setInstagramRefreshToken((n) => n + 1);
            }}
            disabled={busy}
          >
            Aktualisieren
          </button>
          <button
            type="button"
            onClick={async () => {
              await adminLogout().catch(() => {});
              settingsDirtyRef.current = false;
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
        {dashboard.kalibrierungAktiv && (
          <div className="banner hint calibration-banner" role="status">
            <span>Kalibrierungs-Testbild ist aktuell auf der Videowand aktiv.</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction(() => setKalibrierung(false), 'Testbild beendet.')}
            >
              Testbild beenden
            </button>
          </div>
        )}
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
                  Position: {formatTime(playbackPos)} / {formatTime(aktuelleStory.dauer)}
                </p>
                <div className="progress" aria-label="Wiedergabefortschritt">
                  <div style={{ width: `${playbackPercent}%` }} />
                </div>
              </>
            ) : aktuellerBeitrag ? (
              <>
                <h3>{aktuellerBeitrag.titel}</h3>
                <p>
                  Einreichende Person: <strong>{aktuellerBeitrag.einreicherName}</strong>
                </p>
                <p className="muted">
                  Position: {formatTime(playbackPos)} / {formatTime(aktuellerBeitrag.dauer)}
                </p>
                <div className="progress" aria-label="Wiedergabefortschritt">
                  <div style={{ width: `${playbackPercent}%` }} />
                </div>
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
                    <div className="badge-row">
                      <strong>{beitrag.titel}</strong>
                      {playerStatus?.currentBeitragId === beitrag.id && (
                        <span className="badge status-freigegeben">Läuft gerade</span>
                      )}
                      {dashboard.einstellungen.notfallBeitragId === beitrag.id && (
                        <span className="badge status-warn">Notfall</span>
                      )}
                    </div>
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

        {unqueuedFinished.length > 0 && (
          <div className="secondary-lists">
            <h3>Bereite Beiträge (nicht in Warteschlange)</h3>
            <ul>
              {unqueuedFinished.map((b) => (
                <li key={b.id} className="queue-item">
                  <span>
                    <strong>{b.titel}</strong> ({b.einreicherName}) · {b.dauer.toFixed(1)} s
                  </span>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      void runAction(
                        () => putQueue([...currentQueueIds, b.id]),
                        `„${b.titel}“ in die Warteschlange aufgenommen.`,
                      )
                    }
                  >
                    In Warteschlange
                  </button>
                </li>
              ))}
            </ul>
          </div>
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
                    <span className={`badge render-${b.renderStatus}`}>{renderStatusLabel(b)}</span>
                    {b.renderStatus === 'laeuft' && (
                      <div className="render-progress-row">
                        <div className="progress" aria-label={`Fortschritt ${Math.round(b.renderFortschritt ?? 0)} Prozent`}>
                          <div style={{ width: `${Math.min(100, Math.max(0, b.renderFortschritt ?? 0))}%` }} />
                        </div>
                        <span className="muted small-text">{Math.round(b.renderFortschritt ?? 0)} %</span>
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
                        disabled={busy || (b.renderStatus === 'geplant' && b.sofortRendern)}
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
              {[...dashboard.archivierte, ...dashboard.abgelehnte].map((b) => {
                const archivBadge = b.archivStatus ? ARCHIV_STATUS_LABELS[b.archivStatus] : null;
                return (
                  <li key={b.id} className="queue-item">
                    <div>
                      <div className="badge-row">
                        <strong>{b.titel}</strong> ({b.einreicherName})
                        <span className="badge">{b.status}</span>
                        {archivBadge && (
                          <span className={`badge ${archivBadge.className}`}>{archivBadge.label}</span>
                        )}
                      </div>
                      {b.archivPfad && (
                        <div className="small-text muted">
                          Archivpfad: <code>{b.archivPfad}</code>
                        </div>
                      )}
                      {b.archivFehler && <div className="small-text error-text">{b.archivFehler}</div>}
                    </div>
                    <div className="action-row">
                      {dashboard.archiveConfigured && b.archivStatus === 'warte_auf_video' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void runAction(
                              () => archivExport(b.id, { ohneVideo: true }),
                              `„${b.titel}“ ohne Video exportiert.`,
                            )
                          }
                        >
                          Ohne Video exportieren
                        </button>
                      )}
                      {dashboard.archiveConfigured &&
                        (b.archivStatus === 'fehler' ||
                          (b.status === 'archiviert' && b.archivStatus !== 'exportiert')) && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void runAction(
                                () => archivExport(b.id),
                                `Archiv-Export für „${b.titel}“ gestartet.`,
                              )
                            }
                          >
                            Export erneut versuchen
                          </button>
                        )}
                      <button
                        type="button"
                        className="danger"
                        disabled={busy}
                        onClick={() => void runAction(() => adminDeleteBeitrag(b.id), `„${b.titel}“ gelöscht.`)}
                      >
                        Löschen
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>}

      {tab === 'instagram' && (
        <InstagramStoriesTab
          busy={busy}
          onBusy={setBusy}
          onError={setError}
          onNotice={setNotice}
          refreshToken={instagramRefreshToken}
        />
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
                onChange={(e) => {
                  settingsDirtyRef.current = true;
                  setBezelPx(Number(e.target.value));
                }}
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
                onChange={(e) => {
                  settingsDirtyRef.current = true;
                  setFps(Number(e.target.value));
                }}
              />
            </label>
            <label htmlFor="cfg-notfall">
              Notfall-Beitrag
              <select
                id="cfg-notfall"
                value={notfallBeitragId}
                onChange={(e) => {
                  settingsDirtyRef.current = true;
                  setNotfallBeitragId(e.target.value);
                }}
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
                onChange={(e) => {
                  settingsDirtyRef.current = true;
                  setRenderFensterStart(e.target.value);
                }}
                placeholder="01:00"
              />
            </label>
            <label htmlFor="cfg-end">
              Render-Fenster Ende (HH:MM)
              <input
                id="cfg-end"
                type="text"
                value={renderFensterEnde}
                onChange={(e) => {
                  settingsDirtyRef.current = true;
                  setRenderFensterEnde(e.target.value);
                }}
                placeholder="06:00"
              />
            </label>
            <label htmlFor="cfg-archiv">
              Archiv-Zielordner
              <input
                id="cfg-archiv"
                type="text"
                value={archivZiel}
                onChange={(e) => {
                  settingsDirtyRef.current = true;
                  setArchivZiel(e.target.value);
                }}
              />
            </label>
          </div>

          <p className="muted small-text">
            Hinweis: Das Speichern einer geänderten Stegbreite oder Bildrate (FPS) plant alle freigegebenen Beiträge zum erneuten Rendern ein.
          </p>

          <h3>Drehrichtung je Monitor</h3>
          <div className="form-grid">
            {([0, 1, 2] as const).map((idx) => (
              <label key={idx} htmlFor={`cfg-rot-${idx}`}>
                Monitor {idx + 1}
                <select
                  id={`cfg-rot-${idx}`}
                  value={rotations[idx]}
                  onChange={(e) => {
                    settingsDirtyRef.current = true;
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

        <CalibrationPanel
          bezelPx={bezelPx}
          rotations={rotations}
          active={Boolean(dashboard.kalibrierungAktiv)}
          busy={busy}
          onToggle={(nextActive) =>
            void runAction(
              () => setKalibrierung(nextActive),
              nextActive ? 'Testbild auf der Wand aktiviert.' : 'Testbild beendet.',
            )
          }
          onReplanAll={() =>
            void runAction(
              () => neuRendernAlle(),
              (res) =>
                `${res.count} ${res.count === 1 ? 'Beitrag' : 'Beiträge'} zum erneuten Rendern eingeplant.`,
            )
          }
        />

        <div className="cleanup-box">
          <h3>Speicher &amp; Aufräumregeln</h3>
          <p className="muted small-text">
            Upload-Limit: 4 GB · Aufbewahrung: Entwürfe 7 Tage, Abgelehnte 14 Tage ·{' '}
            {dashboard.archiveConfigured ? 'Archiv-Mount aktiv' : 'Kein ARCHIVE_ROOT konfiguriert'}
          </p>
          <div className="action-row">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  const res = await runAdminCleanup();
                  setCleanupResult(res);
                  return res;
                }, formatCleanupSummary)
              }
            >
              Jetzt aufräumen
            </button>
            {cleanupResult && (
              <span className="muted small-text">{formatCleanupSummary(cleanupResult)}</span>
            )}
          </div>
        </div>
      </section>}
    </main>
  );
}
