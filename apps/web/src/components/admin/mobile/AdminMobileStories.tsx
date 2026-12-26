import { useEffect, useState, type ReactNode } from 'react';
import {
  DEFAULT_CENTER_BLUR_QR_CONFIG,
  STORY_PRESETS,
  ZOOM_FACTOR_MAX,
  ZOOM_FACTOR_MIN,
  type BlurStrength,
  type CenterBlurQrConfig,
  type InstagramChannel,
  type InstagramStory,
  type QrPlacement,
  type RenderStatus,
  type StoryPresetId,
  type UpdateInstagramChannelRequest,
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
  Plus,
  Refresh,
  Trash,
} from 'iconoir-react';
import { instagramOAuthStartUrl, instagramStoryPreviewUrl } from '../../../api/client';
import {
  SETTING_RANGES,
  ZOOM_ERROR,
  canSyncInstagram,
  connectionBadge,
  formatRemaining,
  mediaLabel,
  pendingActionTexts,
  useInstagramStoriesController,
} from '../../../hooks/useInstagramStoriesController';
import type { AdminDashboardController } from '../../../hooks/useAdminDashboardController';
import { formatTime } from '../../../lib/adminFormat';
import { cn } from '../../../lib/ui';
import { MobileBottomSheet } from '../../mobile/MobileBottomSheet';
import { InstagramModeSwitch, InstagramSessionPanel } from '../../InstagramSessionPanel';
import { RenderFehler } from '../../RenderFehler';
import { AdminActionSheet, AdminConfirmSheet } from './AdminMobileSheets';
import { adminMobileUi } from './adminMobileUi';

export interface AdminMobileStoriesProps {
  controller: AdminDashboardController;
}

type Segment = 'stories' | 'kanaele' | 'einstellungen';

const SEGMENTS: Array<{ id: Segment; label: string }> = [
  { id: 'stories', label: 'Stories' },
  { id: 'kanaele', label: 'Kanäle' },
  { id: 'einstellungen', label: 'Einstellungen' },
];

const badgeCls =
  'inline-flex h-6 min-w-0 items-center gap-1.5 rounded-full border border-white/10 bg-[#111114] px-2.5 text-[12px] text-zinc-300';

/** German render-status label for story cards (matches the desktop render pipeline). */
function storyStatusPill(status: RenderStatus): { label: string; dot: string } {
  switch (status) {
    case 'fertig':
      return { label: 'Bereit', dot: 'bg-emerald-400' };
    case 'laeuft':
      return { label: 'Läuft', dot: 'bg-sky-400' };
    case 'geplant':
      return { label: 'Geplant', dot: 'bg-amber-400' };
    case 'ausstehend':
      return { label: 'Ausstehend', dot: 'bg-amber-400' };
    case 'fehler':
      return { label: 'Fehler', dot: 'bg-red-400' };
  }
}

function ToggleRow({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 touch-manipulation">
      <span className="text-[14px] text-zinc-200">{label}</span>
      <input
        type="checkbox"
        className="size-4 shrink-0 accent-white"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

function Disclosure({
  open,
  onToggle,
  title,
  children,
}: {
  open: boolean;
  onToggle: (open: boolean) => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className={adminMobileUi.cardInner}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onToggle(!open)}
        className="flex min-h-[44px] w-full touch-manipulation items-center justify-between gap-2 text-left"
      >
        <span className="text-[14px] font-medium text-zinc-100">{title}</span>
        {open ? (
          <NavArrowUp className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
        ) : (
          <NavArrowDown className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
        )}
      </button>
      {open && <div className="mt-2 flex flex-col gap-3">{children}</div>}
    </div>
  );
}

function StoryRenderFehler({ story }: { story: InstagramStory }) {
  const danach = story.status === 'blocked' ? ', sobald die Story wieder eingeblendet ist' : '';
  return (
    <RenderFehler
      fehler={story.renderFehler}
      hinweis={`Es gibt keinen Knopf zum erneuten Rendern. Ändere unter „Kanäle“ bei @${story.channelHandle} die „Darstellung & QR“, dann wird neu gerendert${danach}.`}
    />
  );
}

function StoryPreviewSheet({
  story,
  open,
  onOpenChange,
  nowMs,
}: {
  story: InstagramStory | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nowMs: number;
}) {
  const [previewFailed, setPreviewFailed] = useState(false);
  useEffect(() => {
    setPreviewFailed(false);
  }, [story?.id, story?.activeRenderId, story?.renderStatus]);

  if (!story) return null;
  const pill = storyStatusPill(story.renderStatus);

  return (
    <MobileBottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={`Story · @${story.channelHandle}`}
      maxHeightVh={90}
    >
      <div className="flex flex-col gap-3">
        <div className="mx-auto w-[min(46vw,190px)]">
          {previewFailed ? (
            <div className="flex aspect-[9/16] items-center justify-center rounded-lg border border-dashed border-white/15 bg-black text-[12px] text-zinc-500">
              Kein Bild
            </div>
          ) : (
            <img
              src={instagramStoryPreviewUrl(story.id)}
              alt={`Vorschau Story @${story.channelHandle}`}
              className="aspect-[9/16] w-full rounded-lg border border-white/10 bg-black object-cover"
              onError={() => setPreviewFailed(true)}
            />
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <span className={badgeCls}>{mediaLabel(story)}</span>
          <span className={badgeCls}>
            <span className={cn('size-1.5 rounded-full', pill.dot)} aria-hidden="true" />
            <span>{pill.label}</span>
          </span>
          {story.status === 'blocked' && <span className={badgeCls}>Ausgeblendet</span>}
        </div>
        <dl className="flex flex-col gap-1.5 text-[12px]">
          <div className="flex justify-between gap-3">
            <dt className="text-zinc-500">Laufzeit</dt>
            <dd className="font-mono tabular-nums text-zinc-300">
              {formatRemaining(story.expiresAt, nowMs)}
            </dd>
          </div>
          {story.sourceDauer !== null && (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500">Medien-Dauer</dt>
              <dd className="font-mono tabular-nums text-zinc-300">{formatTime(story.sourceDauer)}</dd>
            </div>
          )}
          {story.renderedDauer !== null && (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500">Render-Dauer</dt>
              <dd className="font-mono tabular-nums text-zinc-300">{formatTime(story.renderedDauer)}</dd>
            </div>
          )}
        </dl>
        {story.renderStatus === 'fehler' && <StoryRenderFehler story={story} />}
      </div>
    </MobileBottomSheet>
  );
}

function StoryCard({
  story,
  nowMs,
  busy,
  onPreview,
  onToggle,
}: {
  story: InstagramStory;
  nowMs: number;
  busy: boolean;
  onPreview: (story: InstagramStory) => void;
  onToggle: (story: InstagramStory) => void;
}) {
  const [previewFailed, setPreviewFailed] = useState(false);
  useEffect(() => {
    setPreviewFailed(false);
  }, [story.id, story.activeRenderId, story.renderStatus]);

  const blocked = story.status === 'blocked';
  const pill = storyStatusPill(story.renderStatus);
  const expired = Date.parse(story.expiresAt) <= nowMs;

  return (
    <li className={adminMobileUi.card}>
      <div className="flex items-start gap-3">
        <button
          type="button"
          aria-label={`Vorschau öffnen · Story @${story.channelHandle}`}
          onClick={() => onPreview(story)}
          className="size-[72px] shrink-0 overflow-hidden rounded-lg border border-white/10 bg-black touch-manipulation"
        >
          {previewFailed ? (
            <span className="flex size-full items-center justify-center text-[12px] text-zinc-500">
              Kein Bild
            </span>
          ) : (
            <img
              src={instagramStoryPreviewUrl(story.id)}
              alt=""
              className="size-full object-cover"
              loading="lazy"
              onError={() => setPreviewFailed(true)}
            />
          )}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={cn(badgeCls, 'max-w-full')}>
              <span className="truncate">@{story.channelHandle}</span>
            </span>
            <span className={badgeCls}>{mediaLabel(story)}</span>
            <span className={badgeCls}>
              <span className={cn('size-1.5 rounded-full', pill.dot)} aria-hidden="true" />
              <span>{pill.label}</span>
            </span>
            {blocked && (
              <span className={badgeCls}>
                <span className="size-1.5 rounded-full bg-red-400" aria-hidden="true" />
                <span>Ausgeblendet</span>
              </span>
            )}
          </div>
          <p className="mt-1.5 font-mono text-[12px] tabular-nums text-zinc-400">
            {formatRemaining(story.expiresAt, nowMs)}
          </p>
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
          {story.renderStatus === 'fehler' && (
            <div className="mt-1">
              <StoryRenderFehler story={story} />
            </div>
          )}
        </div>
      </div>
      <button
        type="button"
        disabled={busy || (blocked && expired)}
        onClick={() => onToggle(story)}
        className={cn(adminMobileUi.btnSecondary, 'mt-3 min-h-[48px] w-full')}
      >
        {blocked ? (
          <Eye className="size-4" aria-hidden="true" />
        ) : (
          <EyeClosed className="size-4" aria-hidden="true" />
        )}
        <span>{blocked ? 'Wieder einblenden' : 'Ausblenden'}</span>
      </button>
    </li>
  );
}

interface ChannelCardProps {
  channel: InstagramChannel;
  /** Im Dummy-Account-Modus entfallen Verbindungsstatus und OAuth-Aktionen des Kanals. */
  sessionMode: boolean;
  configured: boolean;
  busy: boolean;
  onUpdate: (channel: InstagramChannel, body: UpdateInstagramChannelRequest) => void;
  onRequestAction: (kind: 'disconnect' | 'delete', channel: InstagramChannel) => void;
  onError: (message: string | null) => void;
}

function ChannelCard({ channel, sessionMode, configured, busy, onUpdate, onRequestAction, onError }: ChannelCardProps) {
  const [detailOpen, setDetailOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [zoomDraft, setZoomDraft] = useState('');
  const isBlurPreset = channel.presetId === 'center_blur_qr';
  const preset = STORY_PRESETS.find((p) => p.id === channel.presetId);
  const badge = connectionBadge(channel);

  const config: CenterBlurQrConfig = {
    ...DEFAULT_CENTER_BLUR_QR_CONFIG,
    ...(isBlurPreset ? (channel.presetConfig as CenterBlurQrConfig) : {}),
  };

  useEffect(() => {
    if (detailOpen) setZoomDraft(String(config.zoomFactor));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailOpen, config.zoomFactor]);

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

  const connectLabel =
    channel.connectionStatus === 'disconnected' ? 'Mit Instagram verbinden' : 'Erneut verbinden';
  const connectDisabled = channel.connectionStatus === 'disconnected' && !configured;

  return (
    <div className={adminMobileUi.card}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="text-[14px] font-semibold text-zinc-100">@{channel.handle}</h4>
            {!sessionMode && (
              <span className={badgeCls}>
                <span className={cn('size-1.5 rounded-full', badge.dot)} aria-hidden="true" />
                <span className="truncate">{badge.label}</span>
              </span>
            )}
          </div>
          <p className="mt-0.5 font-mono text-[12px] text-zinc-500">
            {channel.lastSyncAt
              ? `Letzter Abruf: ${new Date(channel.lastSyncAt).toLocaleString('de-DE')}`
              : 'Noch nicht abgerufen.'}
          </p>
          {channel.lastSyncError && (
            <p className="mt-0.5 text-[12px] text-red-400">Fehler beim Abruf: {channel.lastSyncError}</p>
          )}
        </div>
        <button
          type="button"
          aria-label={`Aktionen für @${channel.handle}`}
          disabled={busy}
          onClick={() => setMenuOpen(true)}
          className={adminMobileUi.btnIcon}
        >
          <MoreHoriz className="size-5" aria-hidden="true" />
        </button>
      </div>

      <div className="mt-3 flex flex-col gap-2">
        <ToggleRow
          label="Kanal aktiv"
          checked={channel.enabled}
          disabled={busy}
          onChange={(active) => onUpdate(channel, { enabled: active })}
        />
        {!sessionMode && channel.connectionStatus !== 'connected' && (
          <>
            <a
              href={configured ? instagramOAuthStartUrl(channel.id) : undefined}
              aria-disabled={connectDisabled || undefined}
              onClick={(e) => {
                if (connectDisabled) e.preventDefault();
              }}
              className={cn(
                'inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-3.5 text-[14px] font-medium touch-manipulation transition-colors',
                connectDisabled
                  ? 'cursor-not-allowed border border-white/10 bg-[#111114] text-zinc-500'
                  : 'border border-white/15 bg-[#111114] text-zinc-100 active:bg-white/[0.08]',
              )}
            >
              <Instagram className="size-4" aria-hidden="true" />
              <span>{connectLabel}</span>
            </a>
            <p className="text-[12px] leading-snug text-zinc-500">
              Die OAuth-Anmeldung öffnet den Browser – am Desktop am zuverlässigsten.
            </p>
          </>
        )}
      </div>

      <div className="mt-2">
        <Disclosure open={detailOpen} onToggle={setDetailOpen} title="Darstellung & QR">
          <label className="flex flex-col gap-1.5">
            <span className={adminMobileUi.sectionLabel}>Darstellungsvariante</span>
            <select
              value={channel.presetId}
              disabled={busy}
              onChange={(e) => changePreset(e.target.value as StoryPresetId)}
              className={adminMobileUi.select}
            >
              {STORY_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {preset && <span className="text-[12px] leading-snug text-zinc-500">{preset.description}</span>}
          </label>

          {isBlurPreset && (
            <>
              <label className="flex flex-col gap-1.5">
                <span className={adminMobileUi.sectionLabel}>Blur-Stärke</span>
                <select
                  value={config.blurStrength}
                  disabled={busy}
                  onChange={(e) => patchConfig({ blurStrength: e.target.value as BlurStrength })}
                  className={adminMobileUi.select}
                >
                  <option value="medium">Mittel</option>
                  <option value="strong">Stark</option>
                </select>
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={adminMobileUi.sectionLabel}>Zoom-Faktor ({ZOOM_FACTOR_MIN}–{ZOOM_FACTOR_MAX})</span>
                <input
                  type="number"
                  inputMode="decimal"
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
                  className={adminMobileUi.input}
                />
              </label>
              <ToggleRow
                label="QR-Code anzeigen"
                checked={config.showQr}
                disabled={busy}
                onChange={(showQr) => patchConfig({ showQr })}
              />
              <label className="flex flex-col gap-1.5">
                <span className={adminMobileUi.sectionLabel}>QR-Position</span>
                <select
                  value={config.qrPlacement}
                  disabled={busy || !config.showQr}
                  onChange={(e) => patchConfig({ qrPlacement: e.target.value as QrPlacement })}
                  className={adminMobileUi.select}
                >
                  <option value="both">Links und rechts</option>
                  <option value="left">Nur links</option>
                  <option value="right">Nur rechts</option>
                </select>
              </label>
              <ToggleRow
                label="@Handle-Text anzeigen"
                checked={config.showHandleLabel}
                disabled={busy || !config.showQr}
                onChange={(showHandleLabel) => patchConfig({ showHandleLabel })}
              />
            </>
          )}
        </Disclosure>
      </div>

      <AdminActionSheet
        open={menuOpen}
        onOpenChange={setMenuOpen}
        title={`@${channel.handle}`}
        items={
          [
            !sessionMode && channel.connectionStatus !== 'disconnected'
              ? {
                  id: 'disconnect',
                  label: 'Verbindung trennen',
                  icon: <LinkSlash className="size-4" aria-hidden="true" />,
                  onSelect: () => onRequestAction('disconnect', channel),
                }
              : null,
            {
              id: 'delete',
              label: 'Kanal löschen',
              icon: <Trash className="size-4" aria-hidden="true" />,
              destructive: true,
              onSelect: () => onRequestAction('delete', channel),
            },
          ].filter((item): item is NonNullable<typeof item> => item !== null)
        }
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// AdminMobileStories
// ---------------------------------------------------------------------------

/**
 * Mobile Instagram-Segment: Stories / Kanäle / Einstellungen. Verwaltet den
 * Stories-Controller selbst und hängt Busy/Error/Notice an den Admin-Controller.
 */
export function AdminMobileStories({ controller }: AdminMobileStoriesProps) {
  const [segment, setSegment] = useState<Segment>('stories');
  const [previewStory, setPreviewStory] = useState<InstagramStory | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);

  const stories = useInstagramStoriesController({
    disabled: controller.busy,
    onBusyChange: controller.setBusy,
    onError: controller.setError,
    onNotice: controller.setNotice,
    refreshToken: controller.instagramRefreshToken,
    sseConnected: controller.sseConnected,
  });
  const { overview, draft, setDraft, channels, stories: storyList } = stories;
  const busy = stories.disabled;

  const openPreview = (story: InstagramStory) => {
    setPreviewStory(story);
    setPreviewOpen(true);
  };

  const sessionMode = overview?.settings.providerMode === 'session';
  const setupNeeded = !sessionMode && (channels.length === 0 || !overview?.metaConfigured) && segment === 'kanaele';
  const dialog = pendingActionTexts(stories.pendingAction, 'löschen');

  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        disabled={busy || !overview || !canSyncInstagram(overview)}
        onClick={stories.handleSync}
        className={cn(adminMobileUi.btnPrimary, 'min-h-[44px] w-full')}
      >
        <Refresh className="size-4" aria-hidden="true" />
        <span>Jetzt synchronisieren</span>
      </button>

      {overview && (
        <InstagramModeSwitch overview={overview} busy={busy} onChange={stories.handleSetProviderMode} variant="mobile" />
      )}

      <div className="grid grid-cols-3 gap-1 rounded-xl border border-white/10 bg-[#111114] p-1" role="tablist" aria-label="Instagram-Bereiche">
        {SEGMENTS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={segment === id}
            onClick={() => setSegment(id)}
            className={cn(
              'min-h-[44px] rounded-lg text-[13px] font-semibold touch-manipulation transition-colors',
              segment === id ? 'bg-white text-black' : 'text-zinc-300 active:bg-white/[0.06]',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {segment === 'stories' && (
        <div className="flex flex-col gap-2.5">
          {storyList.length === 0 ? (
            <div className={cn(adminMobileUi.card, 'text-center text-[13px] text-zinc-500')}>
              Aktuell keine aktiven Stories.
            </div>
          ) : (
            <ul className="flex flex-col gap-2.5" aria-label="Aktive Stories">
              {storyList.map((story) => (
                <StoryCard
                  key={story.id}
                  story={story}
                  nowMs={stories.nowMs}
                  busy={busy}
                  onPreview={openPreview}
                  onToggle={stories.handleBlock}
                />
              ))}
            </ul>
          )}
        </div>
      )}

      {segment === 'kanaele' && (
        <div className="flex flex-col gap-2.5">
          {overview && sessionMode && (
            <InstagramSessionPanel overview={overview} busy={busy} controller={stories} variant="mobile" />
          )}
          {setupNeeded && (
            <Disclosure open={setupOpen} onToggle={setSetupOpen} title="Einrichtung: Meta App & OAuth">
              <ol className="list-decimal space-y-1.5 pl-5 text-[13px] leading-snug text-zinc-400">
                <li>
                  Meta App anlegen und IG_APP_ID, IG_APP_SECRET, IG_TOKEN_ENCRYPTION_KEY sowie PUBLIC_BASE_URL auf dem
                  Server setzen.
                </li>
                <li>Die Instagram-Konten in der App auf Creator (oder Business) umstellen.</li>
                <li>Die Konten als Instagram-Tester der App hinzufügen und die Einladung annehmen.</li>
                <li>Dann „Mit Instagram verbinden“ drücken – die OAuth-Anmeldung läuft im Browser durch.</li>
              </ol>
            </Disclosure>
          )}

          <div className="flex flex-col gap-2.5">
            {channels.length === 0 && (
              <p className={cn(adminMobileUi.card, 'text-[13px] text-zinc-500')}>Noch keine Kanäle angelegt.</p>
            )}
            {channels.map((channel) => (
              <ChannelCard
                key={channel.id}
                channel={channel}
                sessionMode={sessionMode}
                configured={Boolean(overview?.metaConfigured)}
                busy={busy}
                onUpdate={(c, body) => void stories.handleUpdate(c, body)}
                onRequestAction={(kind, c) => stories.setPendingAction({ kind, channel: c })}
                onError={controller.setError}
              />
            ))}
          </div>

          <form
            className={adminMobileUi.card}
            onSubmit={(e) => {
              e.preventDefault();
              stories.handleAddChannel(e);
            }}
          >
            <span className={adminMobileUi.sectionLabel}>Kanal hinzufügen</span>
            <div className="mt-2 flex items-end gap-2">
              <input
                type="text"
                value={stories.newHandle}
                placeholder="@handle"
                disabled={busy || !overview?.configured}
                onChange={(e) => stories.setNewHandle(e.target.value)}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                className={adminMobileUi.input}
                aria-label="Instagram-Handle"
              />
              <button type="submit" disabled={busy || !overview?.configured} className={adminMobileUi.btnPrimary}>
                <Plus className="size-4" aria-hidden="true" />
                <span>Hinzufügen</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {segment === 'einstellungen' && (
        <form
          className={adminMobileUi.card}
          onSubmit={(e) => {
            e.preventDefault();
            stories.handleSaveSettings(e);
          }}
          noValidate
        >
          <div className="flex flex-col gap-3">
            {draft &&
              SETTING_RANGES.map((range) => (
                <label key={range.key} className="flex flex-col gap-1.5">
                  <span className={adminMobileUi.sectionLabel}>
                    {range.label} ({range.min}–{range.max})
                  </span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={range.min}
                    max={range.max}
                    step={1}
                    value={draft[range.key]}
                    disabled={busy}
                    onChange={(e) => setDraft({ ...draft, [range.key]: e.target.value })}
                    className={adminMobileUi.input}
                  />
                </label>
              ))}
            {draft && (
              <ToggleRow
                label="Musik-Stories als Standbild anzeigen"
                checked={draft.musicFallbackAsImage}
                disabled={busy}
                onChange={(musicFallbackAsImage) => setDraft({ ...draft, musicFallbackAsImage })}
              />
            )}
            <button type="submit" disabled={busy || !draft} className={cn(adminMobileUi.btnPrimary, 'min-h-[48px] w-full')}>
              <FloppyDisk className="size-4" aria-hidden="true" />
              <span>Speichern</span>
            </button>
          </div>
        </form>
      )}

      <StoryPreviewSheet
        story={previewStory}
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        nowMs={stories.nowMs}
      />

      <AdminConfirmSheet
        open={stories.pendingAction !== null}
        onOpenChange={(open) => {
          if (!open) stories.setPendingAction(null);
        }}
        title={dialog.title}
        description={dialog.description}
        confirmLabel={dialog.confirmLabel}
        destructive={stories.pendingAction?.kind !== 'disconnect'}
        busy={busy}
        onConfirm={stories.executePendingAction}
      />
    </div>
  );
}
