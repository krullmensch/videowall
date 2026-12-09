import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {
  DEFAULT_CENTER_BLUR_QR_CONFIG,
  STORY_PRESETS,
  ZOOM_FACTOR_MAX,
  ZOOM_FACTOR_MIN,
  type AdminInstagramOverviewResponse,
  type BlurStrength,
  type CenterBlurQrConfig,
  type InstagramChannel,
  type InstagramSettings,
  type InstagramStory,
  type QrPlacement,
  type StoryPresetId,
} from '@videowand/shared';
import {
  ApiError,
  blockInstagramStory,
  createInstagramChannel,
  deleteInstagramChannel,
  disconnectInstagramChannel,
  getInstagramOverview,
  instagramOAuthStartUrl,
  instagramStoryPreviewUrl,
  syncInstagramNow,
  unblockInstagramStory,
  updateInstagramChannel,
  updateInstagramSettings,
} from '../api/client';

export interface InstagramStoriesTabProps {
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onError: (message: string | null) => void;
  onNotice: (message: string | null) => void;
  refreshToken?: number;
}

type SettingsDraft = Record<Exclude<keyof InstagramSettings, 'musicFallbackAsImage'>, string> & {
  musicFallbackAsImage: boolean;
};

const SETTING_RANGES: ReadonlyArray<{
  key: Exclude<keyof InstagramSettings, 'musicFallbackAsImage'>;
  min: number;
  max: number;
  label: string;
  error: string;
}> = [
  {
    key: 'pollIntervalMinutes',
    min: 1,
    max: 60,
    label: 'Abruf-Intervall (Minuten)',
    error: 'Abruf-Intervall muss eine ganze Zahl von 1–60 Minuten sein.',
  },
  {
    key: 'minVideoDurationSec',
    min: 5,
    max: 120,
    label: 'Mindestdauer Video-Stories (Sekunden)',
    error: 'Mindestdauer für Video-Stories muss eine ganze Zahl von 5–120 Sekunden sein.',
  },
  {
    key: 'imageDurationSec',
    min: 5,
    max: 60,
    label: 'Dauer Foto-Stories (Sekunden)',
    error: 'Dauer für Foto-Stories muss eine ganze Zahl von 5–60 Sekunden sein.',
  },
  {
    key: 'insertEveryNBeitraege',
    min: 1,
    max: 20,
    label: 'Einschub nach jedem N-ten Beitrag',
    error: 'Häufigkeit muss eine ganze Zahl von 1–20 sein.',
  },
  {
    key: 'storiesPerSlot',
    min: 0,
    max: 10,
    label: 'Stories pro Einschub (0 = alle)',
    error: 'Stories pro Einschub muss eine ganze Zahl von 0–10 sein (0 = alle).',
  },
];

const ZOOM_ERROR = 'Zoom-Faktor muss zwischen 1,5 und 3,5 liegen.';

function toDraft(settings: InstagramSettings): SettingsDraft {
  return {
    pollIntervalMinutes: String(settings.pollIntervalMinutes),
    minVideoDurationSec: String(settings.minVideoDurationSec),
    imageDurationSec: String(settings.imageDurationSec),
    insertEveryNBeitraege: String(settings.insertEveryNBeitraege),
    storiesPerSlot: String(settings.storiesPerSlot),
    musicFallbackAsImage: settings.musicFallbackAsImage,
  };
}

function errorMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Aktion fehlgeschlagen.';
}

function formatDaysSuffix(days: number | null): string {
  return days === null ? '' : ` (${days} ${days === 1 ? 'Tag' : 'Tage'})`;
}

function connectionBadge(channel: InstagramChannel): { label: string; className: string } {
  switch (channel.connectionStatus) {
    case 'connected':
      return {
        label: `Verbunden${formatDaysSuffix(channel.tokenDaysRemaining)}`,
        className: 'status-freigegeben',
      };
    case 'expiring':
      return {
        label: `Läuft bald ab${formatDaysSuffix(channel.tokenDaysRemaining)}`,
        className: 'status-warn',
      };
    case 'error':
      return { label: 'Fehler', className: 'status-abgelehnt' };
    default:
      return { label: 'Nicht verbunden', className: '' };
  }
}

function formatRemaining(expiresAt: string, nowMs: number): string {
  const ms = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(ms) || ms <= 0) return 'abgelaufen';
  const totalMinutes = Math.floor(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `noch ${hours} Std. ${minutes} Min.` : `noch ${minutes} Min.`;
}

function mediaLabel(story: InstagramStory): string {
  if (story.sourceKind === 'music_thumbnail_fallback') return 'Foto (Musik-Standbild-Fallback)';
  return story.mediaType === 'VIDEO' ? 'Video' : 'Foto';
}

function qrMonitors(config: CenterBlurQrConfig): Set<'left' | 'right'> {
  if (!config.showQr) return new Set();
  if (config.qrPlacement === 'left') return new Set(['left']);
  if (config.qrPlacement === 'right') return new Set(['right']);
  return new Set(['left', 'right']);
}

function MonitorPreview({ channel }: { channel: InstagramChannel }) {
  const isBlurPreset = channel.presetId === 'center_blur_qr';
  const config: CenterBlurQrConfig = {
    ...DEFAULT_CENTER_BLUR_QR_CONFIG,
    ...(isBlurPreset ? channel.presetConfig : {}),
  };
  const qr = isBlurPreset ? qrMonitors(config) : new Set<'left' | 'right'>();
  const positions = ['left', 'center', 'right'] as const;
  return (
    <div
      className="monitor-preview"
      data-testid={`monitor-preview-${channel.id}`}
      data-preset={channel.presetId}
      role="img"
      aria-label="Schematische Vorschau der drei Monitore"
      style={{ '--zoom': config.zoomFactor } as CSSProperties}
    >
      {positions.map((position) => {
        const blurred = isBlurPreset && position !== 'center';
        const classes = ['mini-monitor'];
        if (blurred) classes.push('blurred', `blur-${config.blurStrength}`);
        return (
          <div key={position} className={classes.join(' ')} data-testid="mini-monitor" data-position={position}>
            <span className="mini-story" />
            {position !== 'center' && qr.has(position) && (
              <span className="mini-qr-card" data-testid="mini-qr">
                <span className="mini-qr" />
                {config.showHandleLabel && <span className="mini-handle" />}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface ChannelCardProps {
  channel: InstagramChannel;
  configured: boolean;
  busy: boolean;
  onUpdate: (channel: InstagramChannel, body: Parameters<typeof updateInstagramChannel>[1]) => void;
  onDisconnect: (channel: InstagramChannel) => void;
  onDelete: (channel: InstagramChannel) => void;
  onError: (message: string | null) => void;
}

function ChannelCard({ channel, configured, busy, onUpdate, onDisconnect, onDelete, onError }: ChannelCardProps) {
  const preset = STORY_PRESETS.find((p) => p.id === channel.presetId);
  const isBlurPreset = channel.presetId === 'center_blur_qr';
  const config: CenterBlurQrConfig = { ...DEFAULT_CENTER_BLUR_QR_CONFIG, ...channel.presetConfig };
  const badge = connectionBadge(channel);
  const [zoomDraft, setZoomDraft] = useState(String(config.zoomFactor));

  useEffect(() => {
    setZoomDraft(String(config.zoomFactor));
  }, [config.zoomFactor]);

  const patchConfig = (patch: Partial<CenterBlurQrConfig>) =>
    onUpdate(channel, { presetConfig: { ...config, ...patch } });

  const commitZoom = () => {
    const value = Number(zoomDraft.replace(',', '.'));
    if (zoomDraft.trim() === '' || !Number.isFinite(value) || value < ZOOM_FACTOR_MIN || value > ZOOM_FACTOR_MAX) {
      onError(ZOOM_ERROR);
      setZoomDraft(String(config.zoomFactor));
      return;
    }
    if (value !== config.zoomFactor) patchConfig({ zoomFactor: value });
  };

  const changePreset = (presetId: StoryPresetId) => {
    const next = STORY_PRESETS.find((p) => p.id === presetId);
    if (!next || next.id === channel.presetId) return;
    onUpdate(channel, { presetId: next.id, presetConfig: { ...next.defaultConfig } });
  };

  return (
    <article className="subcard channel-card" aria-label={`Kanal @${channel.handle}`}>
      <div className="subcard-head">
        <div>
          <h3>@{channel.handle}</h3>
          <div className="badge-row">
            <span className={`badge ${badge.className}`}>{badge.label}</span>
            <a
              className="small-text"
              href={channel.profileUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              Profil öffnen
            </a>
          </div>
        </div>
        <label className="switch">
          <input
            type="checkbox"
            aria-label={`Kanal @${channel.handle} aktiv`}
            checked={channel.enabled}
            disabled={busy}
            onChange={(e) => onUpdate(channel, { enabled: e.target.checked })}
          />
          <span>Aktiv</span>
        </label>
      </div>

      <p className="muted small-text">
        {channel.lastSyncAt
          ? `Letzter Abruf: ${new Date(channel.lastSyncAt).toLocaleString('de-DE')}`
          : 'Noch nicht abgerufen.'}
      </p>
      {channel.lastSyncError && (
        <p className="small-text error-text">Fehler beim Abruf: {channel.lastSyncError}</p>
      )}

      <div className="channel-layout">
        <div className="channel-options">
          <label>
            Darstellungsvariante
            <select
              value={channel.presetId}
              disabled={busy}
              onChange={(e) => changePreset(e.target.value as StoryPresetId)}
            >
              {STORY_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {preset && <p className="muted small-text">{preset.description}</p>}

          {isBlurPreset && (
            <div className="form-grid preset-options">
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.showQr}
                  disabled={busy}
                  onChange={(e) => patchConfig({ showQr: e.target.checked })}
                />
                <span>QR-Code anzeigen</span>
              </label>
              <label>
                QR-Position
                <select
                  value={config.qrPlacement}
                  disabled={busy || !config.showQr}
                  onChange={(e) => patchConfig({ qrPlacement: e.target.value as QrPlacement })}
                >
                  <option value="both">Links und rechts</option>
                  <option value="left">Nur links</option>
                  <option value="right">Nur rechts</option>
                </select>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={config.showHandleLabel}
                  disabled={busy || !config.showQr}
                  onChange={(e) => patchConfig({ showHandleLabel: e.target.checked })}
                />
                <span>@Handle-Text anzeigen</span>
              </label>
              <label>
                Blur-Stärke
                <select
                  value={config.blurStrength}
                  disabled={busy}
                  onChange={(e) => patchConfig({ blurStrength: e.target.value as BlurStrength })}
                >
                  <option value="medium">Mittel</option>
                  <option value="strong">Stark</option>
                </select>
              </label>
              <label>
                Zoom-Faktor
                <input
                  type="number"
                  min={ZOOM_FACTOR_MIN}
                  max={ZOOM_FACTOR_MAX}
                  step={0.1}
                  value={zoomDraft}
                  disabled={busy}
                  onChange={(e) => setZoomDraft(e.target.value)}
                  onBlur={commitZoom}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitZoom();
                    }
                  }}
                />
              </label>
            </div>
          )}
        </div>
        <MonitorPreview channel={channel} />
      </div>

      <div className="action-row">
        {channel.connectionStatus !== 'connected' &&
          (configured ? (
            <a className="button-link primary-link" href={instagramOAuthStartUrl(channel.id)}>
              {channel.connectionStatus === 'disconnected' ? 'Mit Instagram verbinden' : 'Erneut verbinden'}
            </a>
          ) : (
            <span className="button-link disabled" aria-disabled="true" title="Instagram ist noch nicht konfiguriert.">
              {channel.connectionStatus === 'disconnected' ? 'Mit Instagram verbinden' : 'Erneut verbinden'}
            </span>
          ))}
        {channel.connectionStatus !== 'disconnected' && (
          <button type="button" disabled={busy} onClick={() => onDisconnect(channel)}>
            Verbindung trennen
          </button>
        )}
        <button type="button" className="danger" disabled={busy} onClick={() => onDelete(channel)}>
          Kanal entfernen
        </button>
      </div>
    </article>
  );
}

export function InstagramStoriesTab({
  busy,
  onBusy,
  onError,
  onNotice,
  refreshToken,
}: InstagramStoriesTabProps) {
  const [overview, setOverview] = useState<AdminInstagramOverviewResponse | null>(null);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [newHandle, setNewHandle] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const callbacks = useRef({ onBusy, onError, onNotice });
  callbacks.current = { onBusy, onError, onNotice };
  const prevRefreshToken = useRef(refreshToken ?? 0);

  const load = useCallback(
    async (override?: { channel?: InstagramChannel; settings?: InstagramSettings }) => {
      const data = await getInstagramOverview();
      const channels = override?.channel
        ? data.channels.map((c) => (c.id === override.channel!.id ? override.channel! : c))
        : data.channels;
      const settings = override?.settings ?? data.settings;
      setOverview({ ...data, channels, settings });
      setDraft(toDraft(settings));
    },
    [],
  );

  useEffect(() => {
    let active = true;
    getInstagramOverview()
      .then((data) => {
        if (!active) return;
        setOverview(data);
        setDraft(toDraft(data.settings));
      })
      .catch((err) => {
        if (active) callbacks.current.onError(err instanceof ApiError ? err.message : 'Instagram-Daten konnten nicht geladen werden.');
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const current = refreshToken ?? 0;
    if (current > 0 && current !== prevRefreshToken.current) {
      prevRefreshToken.current = current;
      void load().catch((err) => {
        callbacks.current.onError(
          err instanceof ApiError ? err.message : 'Instagram-Daten konnten nicht geladen werden.',
        );
      });
    }
  }, [refreshToken, load]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const act = async (fn: () => Promise<void>) => {
    onBusy(true);
    onError(null);
    onNotice(null);
    try {
      await fn();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      onBusy(false);
    }
  };

  const replaceChannel = (channel: InstagramChannel) =>
    setOverview((prev) =>
      prev ? { ...prev, channels: prev.channels.map((c) => (c.id === channel.id ? channel : c)) } : prev,
    );
  const replaceStory = (story: InstagramStory) =>
    setOverview((prev) =>
      prev ? { ...prev, stories: prev.stories.map((s) => (s.id === story.id ? story : s)) } : prev,
    );

  const handleUpdate = (channel: InstagramChannel, body: Parameters<typeof updateInstagramChannel>[1]) =>
    act(async () => {
      const res = await updateInstagramChannel(channel.id, body);
      replaceChannel(res.channel);
      if (body.presetId !== undefined || body.presetConfig !== undefined) {
        await load({ channel: res.channel });
      }
    });

  const handleDisconnect = (channel: InstagramChannel) => {
    if (!window.confirm(`Verbindung zu @${channel.handle} trennen? Der Kanal wird dabei deaktiviert.`)) return;
    void act(async () => {
      const res = await disconnectInstagramChannel(channel.id);
      replaceChannel(res.channel);
      onNotice(`Verbindung zu @${channel.handle} getrennt.`);
    });
  };

  const handleDelete = (channel: InstagramChannel) => {
    if (!window.confirm(`Kanal @${channel.handle} wirklich entfernen?`)) return;
    void act(async () => {
      await deleteInstagramChannel(channel.id);
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              channels: prev.channels.filter((c) => c.id !== channel.id),
              stories: prev.stories.filter((s) => s.channelId !== channel.id),
            }
          : prev,
      );
      onNotice(`Kanal @${channel.handle} entfernt.`);
    });
  };

  const handleAddChannel = (e: FormEvent) => {
    e.preventDefault();
    const handle = newHandle.trim();
    if (!handle) {
      onError('Bitte einen Instagram-Handle eingeben.');
      return;
    }
    void act(async () => {
      const res = await createInstagramChannel({ handle });
      setOverview((prev) => (prev ? { ...prev, channels: [...prev.channels, res.channel] } : prev));
      setNewHandle('');
      onNotice(`Kanal @${res.channel.handle} hinzugefügt.`);
    });
  };

  const handleSync = () =>
    void act(async () => {
      const result = await syncInstagramNow();
      await load();
      const newStories = result.channels.reduce((sum, c) => sum + c.newStories, 0);
      const expiredStories = result.channels.reduce((sum, c) => sum + c.expiredStories, 0);
      const stories = newStories === 1 ? '1 neue Story' : `${newStories} neue Stories`;
      const failed = result.failed > 0 ? `, ${result.failed} Kanal/Kanäle mit Fehler` : '';
      onNotice(`Abruf abgeschlossen: ${stories}, ${expiredStories} abgelaufen${failed}.`);
    });

  const handleBlock = (story: InstagramStory) =>
    void act(async () => {
      const res = await (story.status === 'blocked' ? unblockInstagramStory(story.id) : blockInstagramStory(story.id));
      replaceStory(res.story);
    });

  const handleSaveSettings = (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const values: Partial<Record<keyof InstagramSettings, number>> = {};
    for (const range of SETTING_RANGES) {
      const raw = draft[range.key].trim();
      const value = Number(raw);
      if (raw === '' || !Number.isInteger(value) || value < range.min || value > range.max) {
        onError(range.error);
        return;
      }
      values[range.key] = value;
    }
    const body: InstagramSettings = {
      pollIntervalMinutes: values.pollIntervalMinutes!,
      minVideoDurationSec: values.minVideoDurationSec!,
      imageDurationSec: values.imageDurationSec!,
      insertEveryNBeitraege: values.insertEveryNBeitraege!,
      storiesPerSlot: values.storiesPerSlot!,
      musicFallbackAsImage: draft.musicFallbackAsImage,
    };
    void act(async () => {
      const res = await updateInstagramSettings(body);
      setOverview((prev) => (prev ? { ...prev, settings: res.settings } : prev));
      setDraft(toDraft(res.settings));
      await load({ settings: res.settings });
      onNotice('Story-Einstellungen gespeichert.');
    });
  };

  if (!overview || !draft) {
    return (
      <section className="card">
        <h2>Instagram Stories</h2>
        <p className="muted">Lade Instagram-Daten…</p>
      </section>
    );
  }

  const channels = [...overview.channels].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.handle.localeCompare(b.handle),
  );
  const stories = overview.stories.filter((s) => s.status !== 'expired');

  return (
    <section className="card instagram-tab">
      <h2>Instagram Stories</h2>

      {!overview.configured && (
        <div className="banner hint setup-hint">
          <strong>Einrichtung erforderlich</strong>
          <p className="small-text">
            Instagram ist auf dem Server noch nicht konfiguriert. Bis dahin sind Verbindung und Abruf nicht möglich.
          </p>
          <ol className="setup-list">
            <li>Meta App anlegen und IG_APP_ID, IG_APP_SECRET, IG_TOKEN_ENCRYPTION_KEY sowie PUBLIC_BASE_URL auf dem Server setzen.</li>
            <li>Die HSBI-Konten in der Instagram-App auf Creator (oder Business) umstellen.</li>
            <li>Die Konten als Instagram-Tester der App hinzufügen und die Einladung annehmen.</li>
          </ol>
        </div>
      )}

      <h3>Kanäle</h3>
      <div className="stack">
        {channels.length === 0 && <p className="muted">Noch keine Kanäle angelegt.</p>}
        {channels.map((channel) => (
          <ChannelCard
            key={channel.id}
            channel={channel}
            configured={overview.configured}
            busy={busy}
            onUpdate={(c, body) => void handleUpdate(c, body)}
            onDisconnect={handleDisconnect}
            onDelete={handleDelete}
            onError={onError}
          />
        ))}
      </div>

      <form className="add-channel-form" onSubmit={handleAddChannel}>
        <h3>Neuen Kanal anlegen</h3>
        <div className="action-row">
          <label>
            Instagram-Handle
            <input
              type="text"
              value={newHandle}
              placeholder="@handle"
              disabled={busy}
              onChange={(e) => setNewHandle(e.target.value)}
            />
          </label>
          <button type="submit" disabled={busy}>
            Kanal hinzufügen
          </button>
        </div>
      </form>

      <div className="stories-head">
        <h3>Aktive Stories</h3>
        <button
          type="button"
          className="primary"
          disabled={busy || !overview.configured}
          onClick={handleSync}
        >
          Jetzt synchronisieren
        </button>
      </div>
      {stories.length === 0 ? (
        <p className="muted">Aktuell keine aktiven Stories.</p>
      ) : (
        <ul className="story-list" aria-label="Stories">
          {stories.map((story) => (
            <StoryRow
              key={story.id}
              story={story}
              nowMs={nowMs}
              busy={busy}
              onToggle={handleBlock}
            />
          ))}
        </ul>
      )}

      <form className="settings-form story-settings" onSubmit={handleSaveSettings} noValidate>
        <h3>Story-Einstellungen</h3>
        <div className="form-grid">
          {SETTING_RANGES.map((range) => (
            <label key={range.key}>
              {range.label}
              <input
                type="number"
                min={range.min}
                max={range.max}
                step={1}
                value={draft[range.key]}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, [range.key]: e.target.value })}
              />
            </label>
          ))}
          <label className="check">
            <input
              type="checkbox"
              checked={draft.musicFallbackAsImage}
              disabled={busy}
              onChange={(e) => setDraft({ ...draft, musicFallbackAsImage: e.target.checked })}
            />
            <span>Musik-Stories als Standbild anzeigen</span>
          </label>
        </div>
        <div className="action-row">
          <button type="submit" className="primary" disabled={busy}>
            Story-Einstellungen speichern
          </button>
        </div>
      </form>
    </section>
  );
}

function StoryRow({
  story,
  nowMs,
  busy,
  onToggle,
}: {
  story: InstagramStory;
  nowMs: number;
  busy: boolean;
  onToggle: (story: InstagramStory) => void;
}) {
  const [previewFailed, setPreviewFailed] = useState(false);
  // A story without a preview yet may get one once rendering progresses; retry the image then.
  useEffect(() => setPreviewFailed(false), [story.activeRenderId, story.renderStatus]);
  const blocked = story.status === 'blocked';
  const expired = Date.parse(story.expiresAt) <= nowMs;
  return (
    <li className="story-item">
      {previewFailed ? (
        <div className="story-thumb empty-preview">Kein Bild</div>
      ) : (
        <img
          className="story-thumb"
          src={instagramStoryPreviewUrl(story.id)}
          alt={`Vorschau Story @${story.channelHandle}`}
          loading="lazy"
          onError={() => setPreviewFailed(true)}
        />
      )}
      <div className="story-meta">
        <div className="badge-row">
          <span className="badge">@{story.channelHandle}</span>
          <span className="badge">{mediaLabel(story)}</span>
          <span className={`badge render-${story.renderStatus}`}>{story.renderStatus}</span>
          {blocked && <span className="badge status-abgelehnt">Ausgeblendet</span>}
        </div>
        <p className="muted small-text">{formatRemaining(story.expiresAt, nowMs)}</p>
        {story.renderStatus === 'laeuft' && (
          <div className="progress" aria-label={`Fortschritt ${story.renderFortschritt ?? 0} Prozent`}>
            <div style={{ width: `${Math.min(100, Math.max(0, story.renderFortschritt ?? 0))}%` }} />
          </div>
        )}
        {story.renderStatus === 'fehler' && story.renderFehler && (
          <p className="small-text error-text">{story.renderFehler}</p>
        )}
      </div>
      <button
        type="button"
        className={blocked ? '' : 'danger'}
        disabled={busy || (blocked && expired)}
        onClick={() => onToggle(story)}
      >
        {blocked ? 'Wieder einblenden' : 'Ausblenden'}
      </button>
    </li>
  );
}
