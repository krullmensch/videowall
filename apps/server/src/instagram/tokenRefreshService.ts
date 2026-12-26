import type { InstagramRepo } from '../db/instagramRepo.js';
import { InstagramApiError, sanitizeSecrets, type InstagramStoryProvider } from './provider.js';
import type { TokenCrypto } from './tokenCrypto.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Meta only allows a refresh for tokens at least 24 h old. */
const MIN_TOKEN_AGE_MS = DAY_MS;
/** Start refreshing once less than this much lifetime remains. */
const REFRESH_WINDOW_MS = 20 * DAY_MS;

export interface TokenRefreshDeps {
  instagram: InstagramRepo;
  provider: InstagramStoryProvider;
  /** `false` = no Meta app configured: nothing is refreshed (default `true`). */
  metaConfigured?: boolean;
  crypto: TokenCrypto;
  now?: () => Date;
  log?: (message: string) => void;
}

/**
 * Extends long-lived Instagram tokens. A failed refresh never touches the stored token: a transient
 * failure just waits for the next run; a permanent one is shown on the channel (status `error`).
 * The `expiring` warning (< 7 days left) is derived by the repository from `tokenExpiresAt`.
 */
export class TokenRefreshService {
  private readonly now: () => Date;
  private readonly log: (message: string) => void;

  constructor(private readonly deps: TokenRefreshDeps) {
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? ((message) => console.warn(message));
  }

  async refreshDueTokens(): Promise<{ refreshed: number; errors: number }> {
    const { instagram, provider, crypto, metaConfigured = true } = this.deps;
    if (!metaConfigured || instagram.getSettings().providerMode !== 'meta') return { refreshed: 0, errors: 0 };
    const nowMs = this.now().getTime();
    let refreshed = 0;
    let errors = 0;

    for (const channel of instagram.listChannels()) {
      const connection = instagram.getChannelConnection(channel.id);
      if (!connection) continue;
      if (!this.isDue(connection.tokenRefreshedAt, connection.tokenExpiresAt, nowMs)) continue;

      let token: string | null = null;
      try {
        token = crypto.decrypt(connection.accessTokenEnc);
        if (!connection.igUserId) throw new Error('Instagram-Konto-ID fehlt.');
        const result = await provider.refreshLongLivedToken(token);
        const refreshedAt = this.now();
        instagram.setChannelToken(channel.id, {
          igUserId: connection.igUserId,
          accessTokenEnc: crypto.encrypt(result.accessToken),
          tokenExpiresAt: new Date(refreshedAt.getTime() + result.expiresInSec * 1000).toISOString(),
          tokenRefreshedAt: refreshedAt.toISOString(),
        });
        refreshed += 1;
      } catch (error) {
        errors += 1;
        const message = sanitizeSecrets(error instanceof Error ? error.message : String(error), token ? [token] : []);
        const transient = error instanceof InstagramApiError && error.retryable;
        this.log(`Instagram-Token-Verlängerung für ${channel.handle} fehlgeschlagen${transient ? ' (vorübergehend)' : ''}: ${message}`);
        if (!transient) {
          instagram.recordSyncFailure(channel.id, this.now().toISOString(), `Token-Verlängerung fehlgeschlagen: ${message}`.slice(0, 500));
        }
      }
    }
    return { refreshed, errors };
  }

  private isDue(refreshedAt: string | null, expiresAt: string | null, nowMs: number): boolean {
    const refreshedMs = refreshedAt ? Date.parse(refreshedAt) : Number.NaN;
    const expiresMs = expiresAt ? Date.parse(expiresAt) : Number.NaN;
    // Unknown timestamps: try to refresh rather than letting the token silently run out.
    const oldEnough = Number.isFinite(refreshedMs) ? nowMs - refreshedMs > MIN_TOKEN_AGE_MS : true;
    const closeToExpiry = Number.isFinite(expiresMs) ? expiresMs - nowMs < REFRESH_WINDOW_MS : true;
    return oldEnough && closeToExpiry;
  }
}
