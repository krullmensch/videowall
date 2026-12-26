import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type {
  InstagramChannel,
  InstagramConnectionStatus,
  InstagramDummySessionInfo,
  InstagramDummySessionStatus,
  InstagramMediaType,
  InstagramProviderMode,
  InstagramSettings,
  InstagramSourceKind,
  InstagramStory,
  InstagramStoryStatus,
  RenderStatus,
  StoryPresetConfig,
  StoryPresetId,
} from '@videowand/shared';
import { computeStoryConfigHash } from '../instagram/tokenCrypto.js';

const DAY_MS = 86_400_000;
/** Remaining token lifetime (days) below which a connected channel is reported as `expiring`. */
const EXPIRING_THRESHOLD_DAYS = 7;

type ChannelRow = {
  id: string; handle: string; profile_url: string; sort_order: number; enabled: number;
  preset_id: string; preset_config_json: string; ig_user_id: string | null;
  access_token_enc: string | null; token_expires_at: string | null; token_refreshed_at: string | null;
  connection_status: string; last_sync_at: string | null; last_sync_error: string | null;
  web_user_id: string | null; created_at: string; updated_at: string;
};

type StoryRow = {
  id: string; channel_id: string; channel_handle: string; ig_media_id: string; media_type: string;
  source_kind: string; posted_at: string; expires_at: string; last_seen_at: string;
  local_media_path: string | null; mime_type: string | null; breite: number | null; hoehe: number | null;
  source_dauer: number | null; status: string; render_status: string; render_fortschritt: number | null;
  render_fehler: string | null; target_config_hash: string; rendered_config_hash: string | null;
  active_render_id: string | null; rendered_dauer: number | null; vorschau_bild: string | null;
  created_at: string; updated_at: string;
};

type SettingsRow = {
  poll_interval_minutes: number; min_video_duration_sec: number; image_duration_sec: number;
  insert_every_n_beitraege: number; stories_per_slot: number; music_fallback_as_image: number;
  provider_mode: string; dummy_session_enc: string | null; dummy_session_username: string | null;
  dummy_session_status: string; dummy_session_error: string | null; dummy_session_updated_at: string | null;
};

const STORY_SELECT = `
  SELECT s.*, c.handle AS channel_handle
  FROM instagram_stories s
  JOIN instagram_channels c ON c.id = s.channel_id
`;

/** Story data the sync service and render worker need but the admin UI must not see. */
export interface InstagramStoryRecord extends InstagramStory {
  lastSeenAt: string;
  localMediaPath: string | null;
  mimeType: string | null;
  breite: number | null;
  hoehe: number | null;
  targetConfigHash: string;
  renderedConfigHash: string | null;
}

export interface InstagramStoryRenderJob extends InstagramStoryRecord {
  profileUrl: string;
  presetId: StoryPresetId;
  presetConfig: StoryPresetConfig;
}

/** A story that was just expired; callers delete its local files and bump the playlist revision. */
export interface ExpiredStoryInfo {
  id: string;
  channelId: string;
  igMediaId: string;
  localMediaPath: string | null;
  activeRenderId: string | null;
  vorschauBild: string | null;
  /** True when the story was active and had a rendered output, i.e. it was visible on the wall. */
  hadActiveRender: boolean;
}

export interface InstagramChannelConnection {
  igUserId: string | null;
  accessTokenEnc: string;
  tokenExpiresAt: string | null;
  tokenRefreshedAt: string | null;
}

export interface CreateChannelInput {
  handle: string;
  profileUrl?: string;
  sortOrder?: number;
  enabled?: boolean;
  presetId?: StoryPresetId;
  presetConfig?: StoryPresetConfig;
}

export interface UpdateChannelPatch {
  sortOrder?: number;
  enabled?: boolean;
  presetId?: StoryPresetId;
  presetConfig?: StoryPresetConfig;
}

export interface SetChannelTokenInput {
  igUserId: string;
  accessTokenEnc: string;
  tokenExpiresAt: string;
  tokenRefreshedAt: string;
}

/** Stored dummy-account session; `sessionEnc` is server-internal, only `info` may reach the admin UI. */
export interface DummySessionRecord {
  sessionEnc: string | null;
  info: InstagramDummySessionInfo;
}

export interface UpdateDummySessionStatusInput {
  status: InstagramDummySessionStatus;
  /** Omitted = keep the known account name. */
  username?: string | null;
  /** Omitted = no error. */
  error?: string | null;
}

export interface UpsertDiscoveredStoryInput {
  channelId: string;
  igMediaId: string;
  mediaType: InstagramMediaType;
  sourceKind: InstagramSourceKind;
  postedAt: string;
  expiresAt: string;
  seenAt: string;
  localMediaPath?: string | null;
  mimeType?: string | null;
  breite?: number | null;
  hoehe?: number | null;
  sourceDauer?: number | null;
  targetConfigHash: string;
}

export type ReactivateStoryInput = Pick<UpsertDiscoveredStoryInput, 'sourceKind' | 'seenAt' | 'targetConfigHash'> & {
  localMediaPath: string;
  mimeType: string | null;
  breite: number | null;
  hoehe: number | null;
  sourceDauer: number | null;
};

export interface StoryRenderStatePatch {
  renderStatus?: RenderStatus;
  renderFortschritt?: number | null;
  renderFehler?: string | null;
  /**
   * Config hash the reporting render job was started with. When given, the patch is only applied
   * if the story is still `active` and its `target_config_hash` equals this value, so progress or
   * errors of a stale job cannot overwrite a newer `geplant` plan.
   */
  expectedConfigHash?: string;
}

export interface SetStoryRenderStateResult {
  /** `true` when the patch was written; `false` when the story is missing or the guard rejected it. */
  updated: boolean;
  /** Current story (unchanged when `updated` is false); `null` only when the story does not exist. */
  story: InstagramStory | null;
}

export interface PromoteRenderedStoryInput {
  outputId: string;
  configHash: string;
  dauer: number;
  vorschauBild: string;
}

export interface PromoteRenderedStoryResult {
  promoted: boolean;
  story: InstagramStory | null;
}

const toPublicStory = (record: InstagramStoryRecord): InstagramStory => {
  const story: InstagramStory = {
    id: record.id,
    channelId: record.channelId,
    channelHandle: record.channelHandle,
    igMediaId: record.igMediaId,
    mediaType: record.mediaType,
    sourceKind: record.sourceKind,
    postedAt: record.postedAt,
    expiresAt: record.expiresAt,
    status: record.status,
    renderStatus: record.renderStatus,
    sourceDauer: record.sourceDauer,
    renderedDauer: record.renderedDauer,
    activeRenderId: record.activeRenderId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
  if (record.renderFortschritt !== undefined) story.renderFortschritt = record.renderFortschritt;
  if (record.renderFehler !== undefined) story.renderFehler = record.renderFehler;
  if (record.vorschauBild !== undefined) story.vorschauBild = record.vorschauBild;
  return story;
};

export class InstagramRepo {
  constructor(
    private readonly db: Database.Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ---------------------------------------------------------------- channels

  private mapChannel(row: ChannelRow): InstagramChannel {
    let tokenDaysRemaining: number | null = null;
    let connectionStatus = row.connection_status as InstagramConnectionStatus;
    if (row.token_expires_at && connectionStatus !== 'disconnected') {
      const remainingMs = Date.parse(row.token_expires_at) - this.now().getTime();
      tokenDaysRemaining = Number.isFinite(remainingMs) ? Math.max(0, Math.floor(remainingMs / DAY_MS)) : null;
      if (connectionStatus === 'connected' && tokenDaysRemaining !== null && tokenDaysRemaining < EXPIRING_THRESHOLD_DAYS) {
        connectionStatus = 'expiring';
      }
    }
    return {
      id: row.id,
      handle: row.handle,
      profileUrl: row.profile_url,
      sortOrder: row.sort_order,
      enabled: row.enabled === 1,
      presetId: row.preset_id as StoryPresetId,
      presetConfig: JSON.parse(row.preset_config_json) as StoryPresetConfig,
      connectionStatus,
      tokenExpiresAt: row.token_expires_at,
      tokenDaysRemaining,
      lastSyncAt: row.last_sync_at,
      lastSyncError: row.last_sync_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private channelRow(id: string): ChannelRow | undefined {
    return this.db.prepare('SELECT * FROM instagram_channels WHERE id = ?').get(id) as ChannelRow | undefined;
  }

  listChannels(): InstagramChannel[] {
    const rows = this.db
      .prepare('SELECT * FROM instagram_channels ORDER BY sort_order ASC, created_at ASC, id ASC')
      .all() as ChannelRow[];
    return rows.map((row) => this.mapChannel(row));
  }

  findChannelById(id: string): InstagramChannel | null {
    const row = this.channelRow(id);
    return row ? this.mapChannel(row) : null;
  }

  findChannelByHandle(handle: string): InstagramChannel | null {
    const row = this.db
      .prepare('SELECT * FROM instagram_channels WHERE handle = ?')
      .get(handle.trim().replace(/^@/, '').toLowerCase()) as ChannelRow | undefined;
    return row ? this.mapChannel(row) : null;
  }

  createChannel(input: CreateChannelInput): InstagramChannel {
    const handle = input.handle.trim().replace(/^@/, '').toLowerCase();
    const id = randomUUID();
    const now = this.now().toISOString();
    const sortOrder = input.sortOrder
      ?? ((this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM instagram_channels').get() as { next: number }).next);
    this.db.prepare(`
      INSERT INTO instagram_channels
        (id, handle, profile_url, sort_order, enabled, preset_id, preset_config_json,
         connection_status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'disconnected', ?, ?)
    `).run(
      id,
      handle,
      input.profileUrl ?? `https://www.instagram.com/${handle}/`,
      sortOrder,
      input.enabled ? 1 : 0,
      input.presetId ?? 'center_blur_qr',
      JSON.stringify(input.presetConfig ?? {}),
      now,
      now,
    );
    return this.findChannelById(id)!;
  }

  updateChannel(id: string, patch: UpdateChannelPatch): InstagramChannel | null {
    if (!this.channelRow(id)) return null;
    const assignments: string[] = [];
    const values: unknown[] = [];
    const set = (column: string, value: unknown) => { assignments.push(`${column} = ?`); values.push(value); };
    if (patch.sortOrder !== undefined) set('sort_order', patch.sortOrder);
    if (patch.enabled !== undefined) set('enabled', patch.enabled ? 1 : 0);
    if (patch.presetId !== undefined) set('preset_id', patch.presetId);
    if (patch.presetConfig !== undefined) set('preset_config_json', JSON.stringify(patch.presetConfig));
    if (assignments.length) {
      this.db
        .prepare(`UPDATE instagram_channels SET ${assignments.join(', ')}, updated_at = ? WHERE id = ?`)
        .run(...values, this.now().toISOString(), id);
    }
    return this.findChannelById(id);
  }

  deleteChannel(id: string): boolean {
    return this.db.prepare('DELETE FROM instagram_channels WHERE id = ?').run(id).changes > 0;
  }

  setChannelToken(id: string, input: SetChannelTokenInput): InstagramChannel | null {
    const result = this.db.prepare(`
      UPDATE instagram_channels
      SET ig_user_id = ?, access_token_enc = ?, token_expires_at = ?, token_refreshed_at = ?,
          connection_status = 'connected', last_sync_error = NULL, updated_at = ?
      WHERE id = ?
    `).run(input.igUserId, input.accessTokenEnc, input.tokenExpiresAt, input.tokenRefreshedAt, this.now().toISOString(), id);
    return result.changes ? this.findChannelById(id) : null;
  }

  /** Encrypted token blob (never decrypted here); `null` when the channel is not connected. */
  getEncryptedToken(id: string): string | null {
    return this.channelRow(id)?.access_token_enc ?? null;
  }

  getChannelConnection(id: string): InstagramChannelConnection | null {
    const row = this.channelRow(id);
    if (!row?.access_token_enc) return null;
    return {
      igUserId: row.ig_user_id,
      accessTokenEnc: row.access_token_enc,
      tokenExpiresAt: row.token_expires_at,
      tokenRefreshedAt: row.token_refreshed_at,
    };
  }

  disconnectChannel(id: string): InstagramChannel | null {
    const result = this.db.prepare(`
      UPDATE instagram_channels
      SET ig_user_id = NULL, access_token_enc = NULL, token_expires_at = NULL, token_refreshed_at = NULL,
          connection_status = 'disconnected', last_sync_error = NULL, updated_at = ?
      WHERE id = ?
    `).run(this.now().toISOString(), id);
    return result.changes ? this.findChannelById(id) : null;
  }

  recordSyncSuccess(id: string, syncedAt: string): void {
    this.db.prepare(`
      UPDATE instagram_channels
      SET last_sync_at = ?, last_sync_error = NULL, updated_at = ?,
          connection_status = CASE WHEN access_token_enc IS NULL THEN 'disconnected' ELSE 'connected' END
      WHERE id = ?
    `).run(syncedAt, this.now().toISOString(), id);
  }

  recordSyncFailure(id: string, syncedAt: string, errorMessage: string): void {
    this.db.prepare(`
      UPDATE instagram_channels
      SET last_sync_at = ?, last_sync_error = ?, updated_at = ?,
          connection_status = CASE WHEN access_token_enc IS NULL THEN 'disconnected' ELSE 'error' END
      WHERE id = ?
    `).run(syncedAt, errorMessage, this.now().toISOString(), id);
  }

  /**
   * Outcome of a session-mode poll (`error === null` = success). Leaves `connection_status` alone:
   * that column describes the Meta connection, which must survive a stay in session mode unchanged.
   */
  recordSessionSync(id: string, syncedAt: string, error: string | null): void {
    this.db
      .prepare('UPDATE instagram_channels SET last_sync_at = ?, last_sync_error = ?, updated_at = ? WHERE id = ?')
      .run(syncedAt, error, this.now().toISOString(), id);
  }

  /** Cached Instagram Web user id (session mode); independent of Meta's `ig_user_id`. */
  getChannelWebUserId(channelId: string): string | null {
    return this.channelRow(channelId)?.web_user_id ?? null;
  }

  setChannelWebUserId(channelId: string, webUserId: string): void {
    this.db.prepare('UPDATE instagram_channels SET web_user_id = ?, updated_at = ? WHERE id = ?')
      .run(webUserId, this.now().toISOString(), channelId);
  }

  // ----------------------------------------------------------- dummy session

  getDummySessionRecord(): DummySessionRecord {
    const row = this.settingsRow();
    return {
      sessionEnc: row.dummy_session_enc,
      info: {
        configured: row.dummy_session_enc !== null,
        status: row.dummy_session_status as InstagramDummySessionStatus,
        username: row.dummy_session_username,
        updatedAt: row.dummy_session_updated_at,
        error: row.dummy_session_error,
      },
    };
  }

  /** Store a new encrypted session, replacing the previous one and everything known about it. */
  saveDummySession(input: UpdateDummySessionStatusInput & { sessionEnc: string }): InstagramDummySessionInfo {
    return this.writeDummySession(input.sessionEnc, input.status, input.username ?? null, input.error ?? null);
  }

  updateDummySessionStatus(input: UpdateDummySessionStatusInput): InstagramDummySessionInfo {
    const { sessionEnc, info } = this.getDummySessionRecord();
    const username = input.username === undefined ? info.username : input.username;
    return this.writeDummySession(sessionEnc, input.status, username, input.error ?? null);
  }

  clearDummySession(): InstagramDummySessionInfo {
    return this.writeDummySession(null, 'disconnected', null, null);
  }

  private writeDummySession(
    sessionEnc: string | null,
    status: InstagramDummySessionStatus,
    username: string | null,
    error: string | null,
  ): InstagramDummySessionInfo {
    this.db.prepare(`
      UPDATE instagram_settings
      SET dummy_session_enc = ?, dummy_session_status = ?, dummy_session_username = ?, dummy_session_error = ?,
          dummy_session_updated_at = ?
      WHERE singleton = 1
    `).run(sessionEnc, status, username, error, this.now().toISOString());
    return this.getDummySessionRecord().info;
  }

  // ---------------------------------------------------------------- settings

  private settingsRow(): SettingsRow {
    return this.db.prepare('SELECT * FROM instagram_settings WHERE singleton = 1').get() as SettingsRow;
  }

  getSettings(): InstagramSettings {
    const row = this.settingsRow();
    return {
      providerMode: row.provider_mode as InstagramProviderMode,
      pollIntervalMinutes: row.poll_interval_minutes,
      minVideoDurationSec: row.min_video_duration_sec,
      imageDurationSec: row.image_duration_sec,
      insertEveryNBeitraege: row.insert_every_n_beitraege,
      storiesPerSlot: row.stories_per_slot,
      musicFallbackAsImage: row.music_fallback_as_image === 1,
    };
  }

  updateSettings(patch: Partial<InstagramSettings>): InstagramSettings {
    const columns: Array<[keyof InstagramSettings, string]> = [
      ['providerMode', 'provider_mode'],
      ['pollIntervalMinutes', 'poll_interval_minutes'],
      ['minVideoDurationSec', 'min_video_duration_sec'],
      ['imageDurationSec', 'image_duration_sec'],
      ['insertEveryNBeitraege', 'insert_every_n_beitraege'],
      ['storiesPerSlot', 'stories_per_slot'],
      ['musicFallbackAsImage', 'music_fallback_as_image'],
    ];
    const entries = columns.filter(([key]) => patch[key] !== undefined);
    if (entries.length) {
      const values = entries.map(([key]) => {
        const value = patch[key];
        return typeof value === 'boolean' ? (value ? 1 : 0) : value;
      });
      this.db
        .prepare(`UPDATE instagram_settings SET ${entries.map(([, column]) => `${column} = ?`).join(', ')} WHERE singleton = 1`)
        .run(...values);
    }
    return this.getSettings();
  }

  // ----------------------------------------------------------------- stories

  private mapRecord(row: StoryRow): InstagramStoryRecord {
    const record: InstagramStoryRecord = {
      id: row.id,
      channelId: row.channel_id,
      channelHandle: row.channel_handle,
      igMediaId: row.ig_media_id,
      mediaType: row.media_type as InstagramMediaType,
      sourceKind: row.source_kind as InstagramSourceKind,
      postedAt: row.posted_at,
      expiresAt: row.expires_at,
      status: row.status as InstagramStoryStatus,
      renderStatus: row.render_status as RenderStatus,
      sourceDauer: row.source_dauer,
      renderedDauer: row.rendered_dauer,
      activeRenderId: row.active_render_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastSeenAt: row.last_seen_at,
      localMediaPath: row.local_media_path,
      mimeType: row.mime_type,
      breite: row.breite,
      hoehe: row.hoehe,
      targetConfigHash: row.target_config_hash,
      renderedConfigHash: row.rendered_config_hash,
    };
    if (row.render_fortschritt !== null) record.renderFortschritt = row.render_fortschritt;
    if (row.render_fehler !== null) record.renderFehler = row.render_fehler;
    if (row.vorschau_bild !== null) record.vorschauBild = row.vorschau_bild;
    return record;
  }

  private recordById(id: string): InstagramStoryRecord | null {
    const row = this.db.prepare(`${STORY_SELECT} WHERE s.id = ?`).get(id) as StoryRow | undefined;
    return row ? this.mapRecord(row) : null;
  }

  private publicById(id: string): InstagramStory | null {
    const record = this.recordById(id);
    return record ? toPublicStory(record) : null;
  }

  /** Insert a newly seen story or refresh `last_seen_at` (and still-missing media info) of a known one. */
  upsertDiscoveredStory(input: UpsertDiscoveredStoryInput): { story: InstagramStory; created: boolean } {
    const now = this.now().toISOString();
    const upsert = this.db.transaction(() => {
      const existing = this.db.prepare('SELECT id FROM instagram_stories WHERE ig_media_id = ?').get(input.igMediaId) as { id: string } | undefined;
      if (existing) {
        this.db.prepare(`
          UPDATE instagram_stories
          SET last_seen_at = ?,
              local_media_path = COALESCE(local_media_path, ?),
              mime_type = COALESCE(mime_type, ?),
              breite = COALESCE(breite, ?),
              hoehe = COALESCE(hoehe, ?),
              source_dauer = COALESCE(source_dauer, ?),
              updated_at = ?
          WHERE id = ?
        `).run(
          input.seenAt,
          input.localMediaPath ?? null,
          input.mimeType ?? null,
          input.breite ?? null,
          input.hoehe ?? null,
          input.sourceDauer ?? null,
          now,
          existing.id,
        );
        return { id: existing.id, created: false };
      }
      const id = randomUUID();
      this.db.prepare(`
        INSERT INTO instagram_stories
          (id, channel_id, ig_media_id, media_type, source_kind, posted_at, expires_at, last_seen_at,
           local_media_path, mime_type, breite, hoehe, source_dauer, status, render_status,
           target_config_hash, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'geplant', ?, ?, ?)
      `).run(
        id,
        input.channelId,
        input.igMediaId,
        input.mediaType,
        input.sourceKind,
        input.postedAt,
        input.expiresAt,
        input.seenAt,
        input.localMediaPath ?? null,
        input.mimeType ?? null,
        input.breite ?? null,
        input.hoehe ?? null,
        input.sourceDauer ?? null,
        input.targetConfigHash,
        now,
        now,
      );
      return { id, created: true };
    });
    const { id, created } = upsert();
    return { story: this.publicById(id)!, created };
  }

  /**
   * Put an expired story back on the wall with freshly downloaded media. Everything about the old render is
   * cleared because its files were deleted on expiry; `expires_at` stays. Returns `false` unless it was `expired`.
   */
  reactivateExpiredStory(id: string, input: ReactivateStoryInput): boolean {
    return this.db.prepare(`
      UPDATE instagram_stories
      SET status = 'active', source_kind = ?, last_seen_at = ?, local_media_path = ?, mime_type = ?, breite = ?,
          hoehe = ?, source_dauer = ?, target_config_hash = ?, render_status = 'geplant', render_fortschritt = NULL,
          render_fehler = NULL, rendered_config_hash = NULL, active_render_id = NULL, rendered_dauer = NULL,
          vorschau_bild = NULL, updated_at = ?
      WHERE id = ? AND status = 'expired'
    `).run(
      input.sourceKind, input.seenAt, input.localMediaPath, input.mimeType, input.breite, input.hoehe,
      input.sourceDauer, input.targetConfigHash, this.now().toISOString(), id,
    ).changes > 0;
  }

  getStoryById(id: string): InstagramStory | null {
    return this.publicById(id);
  }

  /** Full record including local media path and config hashes (server-internal use only). */
  getStoryRecord(id: string): InstagramStoryRecord | null {
    return this.recordById(id);
  }

  findStoryByIgMediaId(igMediaId: string): InstagramStoryRecord | null {
    const row = this.db.prepare(`${STORY_SELECT} WHERE s.ig_media_id = ?`).get(igMediaId) as StoryRow | undefined;
    return row ? this.mapRecord(row) : null;
  }

  findByActiveRenderId(renderId: string): InstagramStory | null {
    const row = this.db.prepare(`${STORY_SELECT} WHERE s.active_render_id = ?`).get(renderId) as StoryRow | undefined;
    return row ? toPublicStory(this.mapRecord(row)) : null;
  }

  listStories(includeExpired = false): InstagramStory[] {
    const where = includeExpired ? '' : "WHERE s.status != 'expired'";
    const rows = this.db
      .prepare(`${STORY_SELECT} ${where} ORDER BY c.sort_order ASC, c.created_at ASC, s.posted_at DESC, s.id ASC`)
      .all() as StoryRow[];
    return rows.map((row) => toPublicStory(this.mapRecord(row)));
  }

  listActiveStoriesForChannel(channelId: string): InstagramStory[] {
    const rows = this.db
      .prepare(`${STORY_SELECT} WHERE s.channel_id = ? AND s.status = 'active' ORDER BY s.posted_at ASC, s.id ASC`)
      .all(channelId) as StoryRow[];
    return rows.map((row) => toPublicStory(this.mapRecord(row)));
  }

  /** Active stories with local media that still wait for (re-)rendering, oldest post first. */
  listPendingStoryRenderJobs(): InstagramStoryRenderJob[] {
    const rows = this.db.prepare(`
      SELECT s.*, c.handle AS channel_handle, c.profile_url AS channel_profile_url,
             c.preset_id AS channel_preset_id, c.preset_config_json AS channel_preset_config_json
      FROM instagram_stories s
      JOIN instagram_channels c ON c.id = s.channel_id
      WHERE s.status = 'active' AND s.render_status = 'geplant' AND s.local_media_path IS NOT NULL
      ORDER BY s.posted_at ASC, s.id ASC
    `).all() as Array<StoryRow & {
      channel_profile_url: string; channel_preset_id: string; channel_preset_config_json: string;
    }>;
    return rows.map((row) => ({
      ...this.mapRecord(row),
      profileUrl: row.channel_profile_url,
      presetId: row.channel_preset_id as StoryPresetId,
      presetConfig: JSON.parse(row.channel_preset_config_json) as StoryPresetConfig,
    }));
  }

  /**
   * Re-queue active stories stuck in `laeuft` (worker shut down / lost the `fertig` report): every
   * progress ping bumps `updated_at`, so `updated_at <= staleBeforeIso` means no worker is alive on it.
   * Returns the number of re-queued stories.
   */
  requeueStaleRunningStories(staleBeforeIso: string): number {
    return this.db.prepare(`
      UPDATE instagram_stories
      SET render_status = 'geplant', render_fortschritt = 0, updated_at = ?
      WHERE status = 'active' AND render_status = 'laeuft' AND updated_at <= ?
    `).run(this.now().toISOString(), staleBeforeIso).changes;
  }

  /** Render ids of stories currently allowed on the wall, in channel order then post time. */
  listPlayableStoryRenderIds(nowIso: string): string[] {
    const rows = this.db.prepare(`
      SELECT s.active_render_id AS render_id
      FROM instagram_stories s
      JOIN instagram_channels c ON c.id = s.channel_id
      WHERE s.status = 'active' AND c.enabled = 1
        AND s.active_render_id IS NOT NULL AND s.expires_at > ?
      ORDER BY c.sort_order ASC, c.created_at ASC, s.posted_at ASC, s.id ASC
    `).all(nowIso) as Array<{ render_id: string }>;
    return rows.map((row) => row.render_id);
  }

  private expireRows(rows: StoryRow[]): ExpiredStoryInfo[] {
    if (!rows.length) return [];
    const mark = this.db.prepare("UPDATE instagram_stories SET status = 'expired', updated_at = ? WHERE id = ?");
    const now = this.now().toISOString();
    for (const row of rows) mark.run(now, row.id);
    return rows.map((row) => ({
      id: row.id,
      channelId: row.channel_id,
      igMediaId: row.ig_media_id,
      localMediaPath: row.local_media_path,
      activeRenderId: row.active_render_id,
      vorschauBild: row.vorschau_bild,
      hadActiveRender: row.status === 'active' && row.active_render_id !== null,
    }));
  }

  /**
   * Expire the channel's active stories that Instagram no longer returns. Blocked ones are not on the wall anyway
   * and stay blocked until their 24 h are over, so the admin's decision holds if they are listed again.
   */
  markMissingStoriesExpired(channelId: string, seenIgMediaIds: string[], _nowIso: string): ExpiredStoryInfo[] {
    const seen = new Set(seenIgMediaIds);
    return this.db.transaction(() => {
      const rows = (this.db
        .prepare(`${STORY_SELECT} WHERE s.channel_id = ? AND s.status = 'active' ORDER BY s.posted_at ASC, s.id ASC`)
        .all(channelId) as StoryRow[]).filter((row) => !seen.has(row.ig_media_id));
      return this.expireRows(rows);
    })();
  }

  /** Expire stories whose 24 h lifetime has elapsed. */
  expireElapsedStories(nowIso: string): ExpiredStoryInfo[] {
    return this.db.transaction(() => {
      const rows = this.db
        .prepare(`${STORY_SELECT} WHERE s.status != 'expired' AND s.expires_at <= ? ORDER BY s.posted_at ASC, s.id ASC`)
        .all(nowIso) as StoryRow[];
      return this.expireRows(rows);
    })();
  }

  /**
   * Update render progress/status/error. Without `patch.expectedConfigHash` the patch is applied
   * unconditionally. With it, the write is a single guarded UPDATE that only matches while the
   * story is `active` and still targets that hash; otherwise nothing is written and `updated` is
   * `false` (a re-planned `geplant` target or a blocked/expired story stays untouched).
   * `story === null` means the story does not exist; `story !== null && !updated` means ignored.
   */
  setStoryRenderState(id: string, patch: StoryRenderStatePatch): SetStoryRenderStateResult {
    const assignments: string[] = [];
    const values: unknown[] = [];
    if (patch.renderStatus !== undefined) { assignments.push('render_status = ?'); values.push(patch.renderStatus); }
    if (patch.renderFortschritt !== undefined) { assignments.push('render_fortschritt = ?'); values.push(patch.renderFortschritt); }
    if (patch.renderFehler !== undefined) { assignments.push('render_fehler = ?'); values.push(patch.renderFehler); }
    let updated = false;
    if (assignments.length) {
      const guard = patch.expectedConfigHash !== undefined ? " AND status = 'active' AND target_config_hash = ?" : '';
      const params = patch.expectedConfigHash !== undefined ? [patch.expectedConfigHash] : [];
      updated = this.db
        .prepare(`UPDATE instagram_stories SET ${assignments.join(', ')}, updated_at = ? WHERE id = ?${guard}`)
        .run(...values, this.now().toISOString(), id, ...params).changes > 0;
    }
    const story = this.publicById(id);
    return { updated, story };
  }

  /**
   * Make a finished render the story's playing output. Refuses (without side effects) when the
   * story is no longer active or was re-planned with a different config hash while rendering.
   */
  promoteRenderedStory(id: string, input: PromoteRenderedStoryInput): PromoteRenderedStoryResult {
    return this.db.transaction((): PromoteRenderedStoryResult => {
      const record = this.recordById(id);
      if (!record) return { promoted: false, story: null };
      if (record.status !== 'active' || record.targetConfigHash !== input.configHash) {
        return { promoted: false, story: toPublicStory(record) };
      }
      this.db.prepare(`
        UPDATE instagram_stories
        SET active_render_id = ?, rendered_config_hash = ?, rendered_dauer = ?, vorschau_bild = ?,
            render_status = 'fertig', render_fortschritt = NULL, render_fehler = NULL, updated_at = ?
        WHERE id = ?
      `).run(input.outputId, input.configHash, input.dauer, input.vorschauBild, this.now().toISOString(), id);
      this.bumpPlaylistRevision();
      return { promoted: true, story: this.publicById(id) };
    })();
  }

  blockStory(id: string): InstagramStory | null {
    return this.changeVisibility(id, 'active', 'blocked');
  }

  unblockStory(id: string): InstagramStory | null {
    return this.changeVisibility(id, 'blocked', 'active');
  }

  /** Switch status and bump the playlist revision when a rendered story appears/disappears. */
  private changeVisibility(id: string, from: InstagramStoryStatus, to: InstagramStoryStatus): InstagramStory | null {
    return this.db.transaction(() => {
      const record = this.recordById(id);
      if (!record) return null;
      if (record.status === from) {
        this.db
          .prepare('UPDATE instagram_stories SET status = ?, updated_at = ? WHERE id = ?')
          .run(to, this.now().toISOString(), id);
        if (record.activeRenderId !== null) this.bumpPlaylistRevision();
      }
      return this.publicById(id);
    })();
  }

  /**
   * Re-plan stories whose render inputs changed. The old render keeps playing: `activeRenderId`
   * and `renderedConfigHash` stay until the new render is promoted. Returns the number re-planned.
   */
  refreshTargetHashesForChannel(channelId: string, settings: InstagramSettings, bezelPx: number, fps: number): number {
    return this.db.transaction(() => {
      const channel = this.channelRow(channelId);
      if (!channel) return 0;
      const hash = computeStoryConfigHash({
        presetId: channel.preset_id as StoryPresetId,
        presetConfig: JSON.parse(channel.preset_config_json) as StoryPresetConfig,
        minVideoDurationSec: settings.minVideoDurationSec,
        imageDurationSec: settings.imageDurationSec,
        bezelPx,
        fps,
      });
      return this.db.prepare(`
        UPDATE instagram_stories
        SET target_config_hash = ?, render_status = 'geplant', render_fortschritt = NULL,
            render_fehler = NULL, updated_at = ?
        WHERE channel_id = ? AND status != 'expired' AND target_config_hash != ?
      `).run(hash, this.now().toISOString(), channelId, hash).changes;
    })();
  }

  refreshTargetHashesForAllActive(bezelPx: number, fps: number): number {
    const settings = this.getSettings();
    return this.db.transaction(() =>
      this.listChannels().reduce((total, channel) => total + this.refreshTargetHashesForChannel(channel.id, settings, bezelPx, fps), 0),
    )();
  }

  bumpPlaylistRevision(): number {
    this.db.prepare('UPDATE playlist_meta SET revision = revision + 1 WHERE singleton = 1').run();
    return (this.db.prepare('SELECT revision FROM playlist_meta WHERE singleton = 1').get() as { revision: number }).revision;
  }
}
