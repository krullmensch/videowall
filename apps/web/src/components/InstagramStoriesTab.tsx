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
  Eye,
  EyeClosed,
  FloppyDisk,
  Instagram,
  LinkSlash,
  MoreHoriz,
  NavArrowDown,
  NavArrowUp,
  OpenNewWindow,
  Plus,
  Refresh,
  Trash,
} from 'iconoir-react';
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
import { cn, ui } from '../lib/ui';
import { ActionMenu, type ActionMenuItem } from './ui/ActionMenu';
import { ConfirmDialog } from './ui/ConfirmDialog';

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

function connectionBadge(channel: InstagramChannel): { label: string; dot: string } {
  switch (channel.connectionStatus) {
    case 'connected':
      return {
        label: `Verbunden${formatDaysSuffix(channel.tokenDaysRemaining)}`,
        dot: 'bg-emerald-400',
      };
    case 'expiring':
      return {
        label: `Läuft bald ab${formatDaysSuffix(channel.tokenDaysRemaining)}`,
        dot: 'bg-amber-400',
      };
    case 'error':
      return { label: 'Fehler', dot: 'bg-red-400' };
    default:
      return { label: 'Nicht verbunden', dot: 'bg-zinc-500' };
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
      className="flex shrink-0 gap-1.5 rounded-md border border-white/10 bg-[#050507] p-2"
      data-testid={`monitor-preview-${channel.id}`}
      data-preset={channel.presetId}
      role="img"
      aria-label="Schematische Vorschau der drei Monitore"
      style={{ '--zoom': config.zoomFactor } as CSSProperties}
    >
      {positions.map((position) => {
        const blurred = isBlurPreset && position !== 'center';
        const classes = [
          'mini-monitor relative flex h-[76px] w-[42px] items-center justify-center overflow-hidden rounded-[3px] border border-white/15 bg-[#111114]',
        ];
        if (blurred) classes.push('blurred', `blur-${config.blurStrength}`);
        return (
          <div key={position} className={classes.join(' ')} data-testid="mini-monitor" data-position={position}>
            <span
              className={cn(
                'mini-story absolute inset-1 rounded-[2px] border border-white/10',
                blurred ? 'bg-zinc-400/20' : 'bg-zinc-200/25',
              )}
              style={{
                transform: blurred ? `scale(${config.zoomFactor})` : undefined,
                filter: blurred
                  ? config.blurStrength === 'strong'
                    ? 'blur(5px) brightness(0.65)'
                    : 'blur(2.5px) brightness(0.65)'
                  : undefined,
              }}
            />
            {position !== 'center' && qr.has(position) && (
              <span
                className="mini-qr-card relative z-10 flex flex-col items-center gap-0.5 rounded-[2px] bg-white p-1"
                data-testid="mini-qr"
              >
                <span className="block size-4 bg-black/80" />
                {config.showHandleLabel && <span className="block h-[2px] w-4 rounded bg-zinc-600" />}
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
  onRequestDisconnect: (channel: InstagramChannel) => void;
  onRequestDelete: (channel: InstagramChannel) => void;
  onError: (message: string | null) => void;
}

function ChannelCard({
  channel,
  configured,
  busy,
  onUpdate,
  onRequestDisconnect,
  onRequestDelete,
  onError,
}: ChannelCardProps) {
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

  const connectLabel = channel.connectionStatus === 'disconnected' ? 'Mit Instagram verbinden' : 'Erneut verbinden';
  // Only the long label is collapsed to icon-only below `sm`; "Erneut verbinden" fits at 360px.
  const connectLabelLong = channel.connectionStatus === 'disconnected';
  const connectLabelClass = connectLabelLong ? ui.srLabel : undefined;

  const menuItems: ActionMenuItem[] = [];
  if (channel.connectionStatus !== 'disconnected') {
    menuItems.push({
      id: 'disconnect',
      label: 'Verbindung trennen',
      icon: <LinkSlash className="size-3.5" aria-hidden="true" />,
      disabled: busy,
      onSelect: () => onRequestDisconnect(channel),
    });
  }
  menuItems.push({
    id: 'delete',
    label: 'Kanal entfernen',
    icon: <Trash className="size-3.5" aria-hidden="true" />,
    destructive: true,
    disabled: busy,
    separatorBefore: menuItems.length > 0,
    onSelect: () => onRequestDelete(channel),
  });

  return (
    <article className={cn(ui.card, 'flex flex-col gap-3 p-4')} aria-label={`Kanal @${channel.handle}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[14px] font-semibold text-zinc-100">@{channel.handle}</h3>
            <span className={ui.badge}>
              <span className={cn('size-1.5 rounded-full', badge.dot)} aria-hidden="true" />
              <span>{badge.label}</span>
            </span>
            <a
              className="inline-flex min-h-8 items-center gap-1 text-[11px] text-zinc-400 hover:text-white sm:min-h-0"
              href={channel.profileUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              <span>Profil öffnen</span>
              <OpenNewWindow className="size-3 shrink-0" aria-hidden="true" />
            </a>
          </div>
          <p className="font-mono text-[11px] text-zinc-500">
            {channel.lastSyncAt
              ? `Letzter Abruf: ${new Date(channel.lastSyncAt).toLocaleString('de-DE')}`
              : 'Noch nicht abgerufen.'}
          </p>
          {channel.lastSyncError && (
            <p className="text-[12px] text-red-400">Fehler beim Abruf: {channel.lastSyncError}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 text-[12px] text-zinc-300 sm:min-h-0">
            <input
              type="checkbox"
              aria-label={`Kanal @${channel.handle} aktiv`}
              checked={channel.enabled}
              disabled={busy}
              onChange={(e) => onUpdate(channel, { enabled: e.target.checked })}
              className="size-3.5 accent-white"
            />
            <span>Aktiv</span>
          </label>

          {channel.connectionStatus !== 'connected' &&
            (configured ? (
              <a
                className={ui.primary}
                href={instagramOAuthStartUrl(channel.id)}
                aria-label={connectLabel}
                title={connectLabel}
              >
                <Instagram className="size-3.5" aria-hidden="true" />
                <span className={connectLabelClass}>{connectLabel}</span>
              </a>
            ) : (
              <span
                className={cn(ui.secondary, 'cursor-not-allowed opacity-40')}
                aria-disabled="true"
                title="Instagram ist noch nicht konfiguriert."
              >
                <Instagram className="size-3.5" aria-hidden="true" />
                <span className={connectLabelLong ? 'sr-only sm:not-sr-only' : undefined}>{connectLabel}</span>
              </span>
            ))}

          <ActionMenu
            triggerLabel={`Aktionen für @${channel.handle}`}
            triggerContent={<MoreHoriz className="size-4" aria-hidden="true" />}
            disabled={busy}
            items={menuItems}
          />
        </div>
      </div>

      <div className="flex flex-col gap-4 border-t border-white/[0.06] pt-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="max-w-sm">
            <label className="flex flex-col gap-1 text-[12px] text-zinc-300">
              <span>Darstellungsvariante</span>
              <select
                value={channel.presetId}
                disabled={busy}
                onChange={(e) => changePreset(e.target.value as StoryPresetId)}
                className={ui.select}
              >
                {STORY_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {preset && <p className="mt-1 text-[11px] text-zinc-500">{preset.description}</p>}
          </div>

          {isBlurPreset && (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              <label className="flex min-h-8 items-center gap-2 text-[12px] text-zinc-300 sm:min-h-0">
                <input
                  type="checkbox"
                  checked={config.showQr}
                  disabled={busy}
                  onChange={(e) => patchConfig({ showQr: e.target.checked })}
                  className="size-3.5 accent-white"
                />
                <span>QR-Code anzeigen</span>
              </label>

              <label className="flex min-h-8 items-center gap-2 text-[12px] text-zinc-300 sm:min-h-0">
                <input
                  type="checkbox"
                  checked={config.showHandleLabel}
                  disabled={busy || !config.showQr}
                  onChange={(e) => patchConfig({ showHandleLabel: e.target.checked })}
                  className="size-3.5 accent-white"
                />
                <span>@Handle-Text anzeigen</span>
              </label>

              <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
                <span>QR-Position</span>
                <select
                  value={config.qrPlacement}
                  disabled={busy || !config.showQr}
                  onChange={(e) => patchConfig({ qrPlacement: e.target.value as QrPlacement })}
                  className={ui.selectSm}
                >
                  <option value="both">Links und rechts</option>
                  <option value="left">Nur links</option>
                  <option value="right">Nur rechts</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
                <span>Blur-Stärke</span>
                <select
                  value={config.blurStrength}
                  disabled={busy}
                  onChange={(e) => patchConfig({ blurStrength: e.target.value as BlurStrength })}
                  className={ui.selectSm}
                >
                  <option value="medium">Mittel</option>
                  <option value="strong">Stark</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
                <span>Zoom-Faktor</span>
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
                  className={ui.inputSm}
                />
              </label>
            </div>
          )}
        </div>

        <MonitorPreview channel={channel} />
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
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [pendingAction, setPendingAction] = useState<{
    kind: 'disconnect' | 'delete';
    channel: InstagramChannel;
  } | null>(null);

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
        if (active)
          callbacks.current.onError(
            err instanceof ApiError ? err.message : 'Instagram-Daten konnten nicht geladen werden.',
          );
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

  const executePendingAction = () => {
    if (!pendingAction) return;
    const { kind, channel } = pendingAction;
    setPendingAction(null);
    if (kind === 'disconnect') {
      void act(async () => {
        const res = await disconnectInstagramChannel(channel.id);
        replaceChannel(res.channel);
        onNotice(`Verbindung zu @${channel.handle} getrennt.`);
      });
    } else {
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
    }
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
      <section className={cn(ui.card, 'p-4')}>
        <h2 className="text-[15px] font-semibold text-zinc-100">Instagram Stories</h2>
        <p className="mt-1 text-[12px] text-zinc-400">Lade Instagram-Daten…</p>
      </section>
    );
  }

  const channels = [...overview.channels].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.handle.localeCompare(b.handle),
  );
  const stories = overview.stories.filter((s) => s.status !== 'expired');

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-zinc-100">Instagram Stories</h2>
          <p className="text-[12px] text-zinc-400">Verbundene Konten, Darstellungsvarianten und aktive Stories</p>
        </div>
        <button
          type="button"
          className={ui.primary}
          disabled={busy || !overview.configured}
          onClick={handleSync}
        >
          <Refresh className="size-3.5" aria-hidden="true" />
          <span>Jetzt synchronisieren</span>
        </button>
      </div>

      {!overview.configured && (
        <div className="rounded-lg border border-amber-400/30 bg-amber-400/10 p-4 text-[12px] text-amber-200">
          <p className="font-semibold">Einrichtung erforderlich</p>
          <p className="mt-1 text-amber-200/80">
            Instagram ist auf dem Server noch nicht konfiguriert. Bis dahin sind Verbindung und Abruf nicht möglich.
          </p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-amber-100/90">
            <li>Meta App anlegen und IG_APP_ID, IG_APP_SECRET, IG_TOKEN_ENCRYPTION_KEY sowie PUBLIC_BASE_URL auf dem Server setzen.</li>
            <li>Die HSBI-Konten in der Instagram-App auf Creator (oder Business) umstellen.</li>
            <li>Die Konten als Instagram-Tester der App hinzufügen und die Einladung annehmen.</li>
          </ol>
        </div>
      )}

      {/* Kanäle */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h3 className={ui.label}>Kanäle ({channels.length})</h3>
          <form className="flex w-full items-end gap-2 sm:w-auto" onSubmit={handleAddChannel}>
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-[11px] text-zinc-400 sm:flex-none">
              <span>Instagram-Handle</span>
              <input
                type="text"
                value={newHandle}
                placeholder="@handle"
                disabled={busy}
                onChange={(e) => setNewHandle(e.target.value)}
                className={cn(ui.input, 'sm:w-48')}
              />
            </label>
            <button type="submit" disabled={busy} className={cn(ui.secondary, 'shrink-0')}>
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Kanal hinzufügen</span>
            </button>
          </form>
        </div>

        <div className="flex flex-col gap-2.5">
          {channels.length === 0 && (
            <p className="rounded-lg border border-dashed border-white/10 p-4 text-[12px] text-zinc-500">
              Noch keine Kanäle angelegt.
            </p>
          )}
          {channels.map((channel) => (
            <ChannelCard
              key={channel.id}
              channel={channel}
              configured={overview.configured}
              busy={busy}
              onUpdate={(c, body) => void handleUpdate(c, body)}
              onRequestDisconnect={(c) => setPendingAction({ kind: 'disconnect', channel: c })}
              onRequestDelete={(c) => setPendingAction({ kind: 'delete', channel: c })}
              onError={onError}
            />
          ))}
        </div>
      </section>

      {/* Aktive Stories */}
      <section className="flex flex-col gap-2.5">
        <h3 className={ui.label}>Aktive Stories ({stories.length})</h3>
        {stories.length === 0 ? (
          <p className="rounded-lg border border-dashed border-white/10 p-4 text-[12px] text-zinc-500">
            Aktuell keine aktiven Stories.
          </p>
        ) : (
          <ul className="grid grid-cols-1 gap-2.5 md:grid-cols-2" aria-label="Stories">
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
      </section>

      {/* Story-Einstellungen */}
      <section className="rounded-lg border border-white/10 bg-[#09090b]">
        <button
          type="button"
          onClick={() => setSettingsOpen((o) => !o)}
          className="flex w-full items-center justify-between px-4 py-3 text-left text-[13px] font-medium text-zinc-200 hover:bg-white/[0.03] cursor-pointer"
          aria-expanded={settingsOpen}
        >
          <span>Story-Einstellungen</span>
          {settingsOpen ? (
            <NavArrowUp className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
          ) : (
            <NavArrowDown className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
          )}
        </button>

        {settingsOpen && (
          <form className="flex flex-col gap-4 border-t border-white/10 p-4" onSubmit={handleSaveSettings} noValidate>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {SETTING_RANGES.map((range) => (
                <label key={range.key} className="flex flex-col gap-1 text-[11px] text-zinc-400">
                  <span>{range.label}</span>
                  <input
                    type="number"
                    min={range.min}
                    max={range.max}
                    step={1}
                    value={draft[range.key]}
                    disabled={busy}
                    onChange={(e) => setDraft({ ...draft, [range.key]: e.target.value })}
                    className={ui.inputSm}
                  />
                </label>
              ))}
              <label className="flex min-h-8 items-center gap-2 self-end text-[12px] text-zinc-300 sm:min-h-0 sm:pb-1.5">
                <input
                  type="checkbox"
                  checked={draft.musicFallbackAsImage}
                  disabled={busy}
                  onChange={(e) => setDraft({ ...draft, musicFallbackAsImage: e.target.checked })}
                  className="size-3.5 accent-white"
                />
                <span>Musik-Stories als Standbild anzeigen</span>
              </label>
            </div>
            <div className="flex justify-end">
              <button type="submit" className={ui.primary} disabled={busy}>
                <FloppyDisk className="size-3.5" aria-hidden="true" />
                <span>Story-Einstellungen speichern</span>
              </button>
            </div>
          </form>
        )}
      </section>

      <ConfirmDialog
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open) setPendingAction(null);
        }}
        title={
          pendingAction?.kind === 'disconnect'
            ? `Verbindung zu @${pendingAction.channel.handle} trennen?`
            : `Kanal @${pendingAction?.channel.handle ?? ''} entfernen?`
        }
        description={
          pendingAction?.kind === 'disconnect'
            ? 'Der Kanal wird deaktiviert und gespeicherte Zugriffs-Tokens werden verworfen.'
            : 'Der Kanal und alle synchronisierten Stories werden entfernt.'
        }
        confirmLabel={pendingAction?.kind === 'disconnect' ? 'Verbindung trennen' : 'Kanal entfernen'}
        busy={busy}
        onConfirm={executePendingAction}
      />
    </div>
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
  useEffect(() => setPreviewFailed(false), [story.activeRenderId, story.renderStatus]);
  const blocked = story.status === 'blocked';
  const toggleLabel = blocked ? 'Wieder einblenden' : 'Ausblenden';
  const expired = Date.parse(story.expiresAt) <= nowMs;
  const dot =
    story.renderStatus === 'fertig'
      ? 'bg-emerald-400'
      : story.renderStatus === 'fehler'
        ? 'bg-red-400'
        : story.renderStatus === 'laeuft'
          ? 'bg-sky-400'
          : 'bg-amber-400';

  return (
    <li className={cn(ui.card, 'flex items-center gap-3 p-3')}>
      {previewFailed ? (
        <div className="flex h-24 w-[54px] shrink-0 items-center justify-center rounded border border-dashed border-white/15 bg-black text-center text-[10px] text-zinc-500">
          Kein Bild
        </div>
      ) : (
        <img
          className="h-24 w-[54px] shrink-0 rounded border border-white/10 bg-black object-cover"
          src={instagramStoryPreviewUrl(story.id)}
          alt={`Vorschau Story @${story.channelHandle}`}
          loading="lazy"
          onError={() => setPreviewFailed(true)}
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={cn(ui.badge, 'max-w-full')} title={`@${story.channelHandle}`}>
            <span className="truncate">@{story.channelHandle}</span>
          </span>
          <span className={cn(ui.badge, 'max-w-full')} title={mediaLabel(story)}>
            <span className="truncate">{mediaLabel(story)}</span>
          </span>
          <span className={ui.badge}>
            <span className={cn('size-1.5 rounded-full', dot)} aria-hidden="true" />
            <span>{story.renderStatus}</span>
          </span>
          {blocked && (
            <span className={ui.badge}>
              <span className="size-1.5 rounded-full bg-red-400" aria-hidden="true" />
              <span>Ausgeblendet</span>
            </span>
          )}
        </div>
        <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">{formatRemaining(story.expiresAt, nowMs)}</p>
        {story.renderStatus === 'laeuft' && (
          <div
            className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10"
            aria-label={`Fortschritt ${story.renderFortschritt ?? 0} Prozent`}
          >
            <div
              className="h-full bg-white"
              style={{ width: `${Math.min(100, Math.max(0, story.renderFortschritt ?? 0))}%` }}
            />
          </div>
        )}
        {story.renderStatus === 'fehler' && story.renderFehler && (
          <p className="mt-1 text-[11px] text-red-400">{story.renderFehler}</p>
        )}
      </div>
      <button
        type="button"
        className={cn(blocked ? ui.secondary : ui.dangerGhost, 'shrink-0')}
        disabled={busy || (blocked && expired)}
        onClick={() => onToggle(story)}
        aria-label={toggleLabel}
        title={toggleLabel}
      >
        {blocked ? (
          <Eye className="size-3.5" aria-hidden="true" />
        ) : (
          <EyeClosed className="size-3.5" aria-hidden="true" />
        )}
        <span className={cn(ui.srLabel, 'md:hidden xl:inline')}>{toggleLabel}</span>
      </button>
    </li>
  );
}
