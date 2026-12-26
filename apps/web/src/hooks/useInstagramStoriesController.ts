import { useCallback, useEffect, useRef, useState, type FormEvent, type SetStateAction } from 'react';
import type {
  AdminInstagramOverviewResponse,
  InstagramChannel,
  InstagramDummySessionInfo,
  InstagramProviderMode,
  InstagramSettings,
  InstagramStory,
} from '@videowand/shared';
import {
  ApiError,
  blockInstagramStory,
  createInstagramChannel,
  deleteInstagramChannel,
  deleteInstagramSession,
  disconnectInstagramChannel,
  getInstagramOverview,
  saveInstagramSession,
  syncInstagramNow,
  testInstagramSession,
  unblockInstagramStory,
  updateInstagramChannel,
  updateInstagramSettings,
} from '../api/client';

/** Zahlenfelder des Einstellungsformulars; der Anbieter-Modus hat seinen eigenen Umschalter. */
type NumericSettingKey = Exclude<keyof InstagramSettings, 'musicFallbackAsImage' | 'providerMode'>;

export type SettingsDraft = Record<NumericSettingKey, string> & {
  musicFallbackAsImage: boolean;
};

export const SETTING_RANGES: ReadonlyArray<{
  key: NumericSettingKey;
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

const RENDER_POLL_MS = 5_000;
/** Ohne Ereignisstrom: neu synchronisierte Stories trotzdem sehen. */
const DISCONNECTED_POLL_MS = 12_000;

/** Empfohlenes Mindestintervall im Dummy-Account-Modus. */
export const SESSION_MIN_POLL_MINUTES = 10;

export const ZOOM_ERROR = 'Zoom-Faktor muss zwischen 1,5 und 3,5 liegen.';

export function toDraft(settings: InstagramSettings): SettingsDraft {
  return {
    pollIntervalMinutes: String(settings.pollIntervalMinutes),
    minVideoDurationSec: String(settings.minVideoDurationSec),
    imageDurationSec: String(settings.imageDurationSec),
    insertEveryNBeitraege: String(settings.insertEveryNBeitraege),
    storiesPerSlot: String(settings.storiesPerSlot),
    musicFallbackAsImage: settings.musicFallbackAsImage,
  };
}

export function errorMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Aktion fehlgeschlagen.';
}

function formatDaysSuffix(days: number | null): string {
  return days === null ? '' : ` (${days} ${days === 1 ? 'Tag' : 'Tage'})`;
}

export function connectionBadge(channel: InstagramChannel): { label: string; dot: string } {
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

export function dummySessionBadge(session: InstagramDummySessionInfo): { label: string; dot: string } {
  switch (session.status) {
    case 'connected':
      return { label: 'Verbunden', dot: 'bg-emerald-400' };
    case 'checkpoint':
      return { label: 'Checkpoint', dot: 'bg-amber-400' };
    case 'expired':
      return { label: 'Abgelaufen', dot: 'bg-red-400' };
    case 'error':
      return { label: 'Fehler', dot: 'bg-red-400' };
    default:
      return { label: 'Nicht eingerichtet', dot: 'bg-zinc-500' };
  }
}

/** Ob der aktive Anbieter überhaupt abrufen kann. */
export function canSyncInstagram(overview: AdminInstagramOverviewResponse): boolean {
  return overview.settings.providerMode === 'session'
    ? overview.sessionConfigured && overview.dummySession.configured
    : overview.metaConfigured;
}

export type InstagramPendingAction =
  | { kind: 'disconnect' | 'delete'; channel: InstagramChannel }
  | { kind: 'delete-session' };

/** Texte des Bestätigungsdialogs; `deleteLabel` ist je Ansicht „Kanal entfernen“ oder „Kanal löschen“. */
export function pendingActionTexts(
  action: InstagramPendingAction | null,
  deleteLabel: 'entfernen' | 'löschen',
): { title: string; description: string; confirmLabel: string } {
  if (action?.kind === 'delete-session') {
    return {
      title: 'Session löschen?',
      description: 'Der gespeicherte Cookie wird entfernt. Neue Stories werden erst nach dem Speichern eines neuen Cookies abgerufen.',
      confirmLabel: 'Session löschen',
    };
  }
  if (action?.kind === 'disconnect') {
    return {
      title: `Verbindung zu @${action.channel.handle} trennen?`,
      description: 'Der Kanal wird deaktiviert und gespeicherte Zugriffs-Tokens werden verworfen.',
      confirmLabel: 'Verbindung trennen',
    };
  }
  return {
    title: `Kanal @${action?.channel.handle ?? ''} ${deleteLabel}?`,
    description: 'Der Kanal und alle synchronisierten Stories werden entfernt.',
    confirmLabel: `Kanal ${deleteLabel}`,
  };
}

export function formatRemaining(expiresAt: string, nowMs: number): string {
  const ms = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(ms) || ms <= 0) return 'abgelaufen';
  const totalMinutes = Math.floor(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `noch ${hours} Std. ${minutes} Min.` : `noch ${minutes} Min.`;
}

export function mediaLabel(story: InstagramStory): string {
  if (story.sourceKind === 'music_thumbnail_fallback') return 'Foto (Musik-Standbild-Fallback)';
  return story.mediaType === 'VIDEO' ? 'Video' : 'Foto';
}

export interface UseInstagramStoriesControllerOptions {
  /** Sperrt Bedienelemente, solange irgendwo eine Aktion läuft (vom Elternteil gesteuert). */
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onError: (message: string | null) => void;
  onNotice: (message: string | null) => void;
  refreshToken?: number;
  /** `false`, solange der Ereignisstrom fehlt. */
  sseConnected?: boolean;
}

export function useInstagramStoriesController({
  disabled,
  onBusyChange,
  onError,
  onNotice,
  refreshToken,
  sseConnected,
}: UseInstagramStoriesControllerOptions) {
  const [overview, setOverview] = useState<AdminInstagramOverviewResponse | null>(null);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [newHandle, setNewHandle] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [pendingAction, setPendingAction] = useState<InstagramPendingAction | null>(null);

  const callbacks = useRef({ onBusyChange, onError, onNotice });
  callbacks.current = { onBusyChange, onError, onNotice };
  const prevRefreshToken = useRef(refreshToken ?? 0);
  /** Ungespeicherte Einstellungen: stille Neuladungen lassen den Entwurf dann stehen. */
  const settingsDirtyRef = useRef(false);
  /** Höchstens ein Abruf läuft, höchstens einer wartet dahinter. */
  const inFlightRef = useRef<Promise<void> | null>(null);
  const queuedReloadRef = useRef<Promise<void> | null>(null);
  const overrideRef = useRef<{ channel?: InstagramChannel; settings?: InstagramSettings }>({});

  const editDraft = useCallback((next: SetStateAction<SettingsDraft | null>) => {
    settingsDirtyRef.current = true;
    setDraft(next);
  }, []);

  const applyDraft = useCallback((settings: InstagramSettings) => {
    setDraft((prev) => (settingsDirtyRef.current && prev ? prev : toDraft(settings)));
  }, []);

  const fetchOverview = useCallback(async () => {
    const override = overrideRef.current;
    overrideRef.current = {};
    const data = await getInstagramOverview();
    const channels = override.channel
      ? data.channels.map((c) => (c.id === override.channel!.id ? override.channel! : c))
      : data.channels;
    const settings = override.settings ?? data.settings;
    setOverview({ ...data, channels, settings });
    applyDraft(settings);
  }, [applyDraft]);

  /** Löst auf, sobald ein nach diesem Aufruf gestarteter Abruf angewendet wurde. */
  const load = useCallback(
    (override?: { channel?: InstagramChannel; settings?: InstagramSettings }): Promise<void> => {
      Object.assign(overrideRef.current, override);
      const start = () => {
        const run: Promise<void> = fetchOverview().finally(() => {
          if (inFlightRef.current === run) inFlightRef.current = null;
        });
        inFlightRef.current = run;
        return run;
      };
      const running = inFlightRef.current;
      if (!running && !queuedReloadRef.current) return start();
      queuedReloadRef.current ??= running!
        .catch(() => undefined)
        .then(() => {
          queuedReloadRef.current = null;
          return start();
        });
      return queuedReloadRef.current;
    },
    [fetchOverview],
  );

  useEffect(() => {
    void load().catch((err) => {
      callbacks.current.onError(
        err instanceof ApiError ? err.message : 'Instagram-Daten konnten nicht geladen werden.',
      );
    });
  }, [load]);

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

  // Rückfall-Polling: während eine Story rendert, und solange der Ereignisstrom fehlt.
  const rendering = Boolean(
    overview?.stories.some(
      (s) => s.status !== 'expired' && (s.renderStatus === 'geplant' || s.renderStatus === 'laeuft'),
    ),
  );
  const fallbackMs = rendering ? RENDER_POLL_MS : sseConnected === false ? DISCONNECTED_POLL_MS : null;
  useEffect(() => {
    if (fallbackMs === null) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      void load().catch(() => undefined);
    }, fallbackMs);
    return () => clearInterval(timer);
  }, [fallbackMs, load]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const act = async (fn: () => Promise<void>) => {
    onBusyChange(true);
    onError(null);
    onNotice(null);
    try {
      await fn();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      onBusyChange(false);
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

  const handleSetProviderMode = (providerMode: InstagramProviderMode) => {
    if (overview?.settings.providerMode === providerMode) return;
    void act(async () => {
      const { settings } = await updateInstagramSettings({ providerMode });
      setOverview((prev) => (prev ? { ...prev, settings } : prev));
      onNotice(providerMode === 'session' ? 'Dummy-Account-Modus aktiv.' : 'Meta API aktiv.');
    });
  };

  const replaceSession = (dummySession: InstagramDummySessionInfo) =>
    setOverview((prev) => (prev ? { ...prev, dummySession } : prev));

  const reportSession = (session: InstagramDummySessionInfo, prefix: string) => {
    replaceSession(session);
    if (session.status === 'connected') {
      onNotice(`${prefix} Verbunden${session.username ? ` als @${session.username}` : ''}.`);
    } else {
      onError(`${prefix} ${session.error ?? 'Die Verbindung konnte nicht bestätigt werden.'}`);
    }
  };

  /** `true`, sobald der Server den Cookie gespeichert hat – auch wenn Instagram ihn danach ablehnt. */
  const handleSaveDummySession = async (cookie: string): Promise<boolean> => {
    let saved = false;
    await act(async () => {
      const res = await saveInstagramSession(cookie);
      saved = true;
      reportSession(res.dummySession, 'Session gespeichert.');
    });
    return saved;
  };

  const handleTestDummySession = () =>
    void act(async () => reportSession((await testInstagramSession()).dummySession, 'Verbindungstest:'));

  const handleDeleteDummySession = () =>
    void act(async () => {
      replaceSession((await deleteInstagramSession()).dummySession);
      onNotice('Session gelöscht.');
    });

  const executePendingAction = () => {
    if (!pendingAction) return;
    setPendingAction(null);
    if (pendingAction.kind === 'delete-session') {
      handleDeleteDummySession();
      return;
    }
    const { kind, channel } = pendingAction;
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
      const blocked = result.channels.find((c) => c.sessionFailure || c.skippedReason === 'session_unavailable');
      if (blocked) {
        onError(blocked.error ?? 'Kein Abruf: Die Dummy-Account-Session ist nicht nutzbar. Bitte einen neuen Session-Cookie speichern.');
        return;
      }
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
    const values: Partial<Record<NumericSettingKey, number>> = {};
    for (const range of SETTING_RANGES) {
      const raw = draft[range.key].trim();
      const value = Number(raw);
      if (raw === '' || !Number.isInteger(value) || value < range.min || value > range.max) {
        onError(range.error);
        return;
      }
      values[range.key] = value;
    }
    // Ohne `providerMode`: Speichern darf einen Moduswechsel aus einem anderen Fenster nicht zurückdrehen.
    const body: Omit<InstagramSettings, 'providerMode'> = {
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
      settingsDirtyRef.current = false;
      setDraft(toDraft(res.settings));
      await load({ settings: res.settings });
      onNotice('Story-Einstellungen gespeichert.');
    });
  };

  const channels = overview
    ? [...overview.channels].sort((a, b) => a.sortOrder - b.sortOrder || a.handle.localeCompare(b.handle))
    : [];
  const stories = overview ? overview.stories.filter((s) => s.status !== 'expired') : [];

  return {
    disabled,
    overview,
    draft,
    setDraft: editDraft,
    channels,
    stories,
    newHandle,
    setNewHandle,
    nowMs,
    settingsOpen,
    setSettingsOpen,
    pendingAction,
    setPendingAction,
    load,
    handleUpdate,
    handleSetProviderMode,
    handleSaveDummySession,
    handleTestDummySession,
    handleDeleteDummySession,
    executePendingAction,
    handleAddChannel,
    handleSync,
    handleBlock,
    handleSaveSettings,
  };
}

export type InstagramStoriesController = ReturnType<typeof useInstagramStoriesController>;
