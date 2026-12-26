# Package 4: Switchable Instagram Dummy-Account Session Provider — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.  
> **Recommended subagent model:** Claude Opus (`claude-opus-5-6`) — auth/encryption, dual-provider sync/backoff safety, API surface, and Admin UI. Zero file overlap with Packages 1 and 3; only `apps/server/src/db/schema.ts` has a 1-line `ensureColumn` touchpoint with Package 2 (safe for Wave 1 parallel execution).

**Goal:** Add a switchable `session` provider mode alongside the existing official `meta` Graph API provider so admins can fetch Instagram Stories via a dummy account's encrypted browser `sessionid` cookie without modifying the story render, preset, expiry, or playlist pipeline.

**Architecture:** Decouple `IG_TOKEN_ENCRYPTION_KEY` from Meta OAuth env vars in `config.ts`. Add `provider_mode` + encrypted dummy-session columns to `instagram_settings` and a separate `web_user_id` column to `instagram_channels` (never colliding with Meta's `ig_user_id`). Implement `DummySessionInstagramProvider` using pure Node `fetch` against Instagram web endpoints (`web_profile_info` + `reels_media`), wire mode dispatch and global checkpoint/expired/429 backoff into `InstagramSyncService`, expose `/api/admin/instagram/session` endpoints, and add a mode switcher + global session panel in `InstagramStoriesTab.tsx` and `AdminMobileStories.tsx`.

**Tech Stack:** TypeScript monorepo (`@videowand/shared`, `@videowand/server` Fastify + SQLite + Node `fetch`, `@videowand/web` React 19 + Tailwind v4), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-26-videowall-improvements-design.md` (§5 Package 4)

## Global Constraints

- Existing `providerMode === 'meta'` OAuth flow, channel tokens, `ig_user_id`, and `TokenRefreshService` MUST remain 100% functional and untouched on mode switches.
- Zero new npm dependencies and no Python sidecar — pure Node `fetch` with injectable `fetchImpl` for unit tests.
- Dummy session cookies MUST be encrypted at rest via `TokenCrypto` (AES-256-GCM), NEVER returned in plaintext in any API response, and ALWAYS passed to `sanitizeSecrets()` before logging or persisting error strings.
- On `checkpoint`/`expired` (`401`/`403`/login redirect/`checkpoint_required`/`challenge_required`), automatic polling MUST halt globally until admin updates the cookie, and already downloaded active stories MUST NOT be expired early.
- Always run `pnpm --filter @videowand/shared build` after modifying `packages/shared`.

## Review Focus

- Switching `meta` → `session` → `meta` must preserve every channel's Meta `ig_user_id` and encrypted OAuth token intact (`web_user_id` stored in its own column; `disconnectChannel()` must not erase `web_user_id` and session sync must never overwrite `ig_user_id`).
- Pasting either a bare `sessionid` value OR a full multi-cookie browser `Cookie:` header into `PUT /api/admin/instagram/session` must extract `sessionid`, optional `csrftoken`, and derive `ds_user_id` from URL-encoded `sessionid` prefix (`<uid>%3A...`), rejecting input without a valid `sessionid` with HTTP `400`.
- If `verifySession` fails with HTTP `401` or `checkpoint_required` during `PUT /api/admin/instagram/session`, the encrypted cookie is still saved with `dummy_session_status = 'expired' | 'checkpoint'`, returns `200` with safe status (no raw cookie), and subsequent scheduled `syncAll()` runs perform **zero** HTTP fetches until a new cookie is saved or tested.
- If a single channel returns `404` on `web_profile_info` (renamed/deleted handle), only that channel gets `lastSyncError`; global `dummy_session_status` stays `'connected'` and other channels still sync.
- Setting only `IG_TOKEN_ENCRYPTION_KEY` (without `IG_APP_ID`/`IG_APP_SECRET`/`PUBLIC_BASE_URL`) must enable `sessionConfigured: true, metaConfigured: false` cleanly, while partial Meta vars (e.g. `IG_APP_ID` without `IG_APP_SECRET`) still throw on startup.

---

### Task 1: Shared Types, Server Config Decoupling & SQLite Schema/Repo

**Files:**
- Modify: `packages/shared/src/instagram.ts`
- Modify: `apps/server/src/config.ts`
- Modify: `apps/server/src/db/schema.ts`
- Modify: `apps/server/src/db/instagramRepo.ts`
- Test: `apps/server/test/instagramSessionRepo.test.ts` (Create)

**Interfaces:**
- Consumes: `parseEncryptionKey` from `apps/server/src/instagram/tokenCrypto.ts`.
- Produces:
  - In `packages/shared/src/instagram.ts`:
    - `export type InstagramProviderMode = 'meta' | 'session';`
    - `export type InstagramDummySessionStatus = 'disconnected' | 'connected' | 'checkpoint' | 'expired' | 'error';`
    - `export interface InstagramDummySessionInfo { configured: boolean; status: InstagramDummySessionStatus; username: string | null; updatedAt: string | null; error: string | null; }`
    - `InstagramSettings.providerMode: InstagramProviderMode` (default `'meta'`).
  - In `apps/server/src/config.ts`:
    - `InstagramServerConfig` with `encryptionKey: string`, `meta: { appId: string; appSecret: string; publicBaseUrl: string; configId?: string } | null` (keep backward-compatible helpers or update callers cleanly).
  - In `apps/server/src/db/instagramRepo.ts`:
    - `getDummySessionRecord(): { sessionEnc: string | null; info: InstagramDummySessionInfo }`
    - `saveDummySession(input: { sessionEnc: string; status: InstagramDummySessionStatus; username?: string | null; error?: string | null }): InstagramDummySessionInfo`
    - `updateDummySessionStatus(input: { status: InstagramDummySessionStatus; username?: string | null; error?: string | null }): InstagramDummySessionInfo`
    - `clearDummySession(): InstagramDummySessionInfo`
    - `getChannelWebUserId(channelId: string): string | null`
    - `setChannelWebUserId(channelId: string, webUserId: string): void`
    - `updateSettings` extended to persist `providerMode`.

- [ ] **Step 1: Write failing tests in `apps/server/test/instagramSessionRepo.test.ts`**

Test:
1. `readConfig`: only `IG_TOKEN_ENCRYPTION_KEY` set → `config.instagram !== null` with `config.instagram.meta === null`; all 4 Meta vars set → `config.instagram.meta !== null`; partial Meta vars (`IG_APP_ID` without `IG_APP_SECRET`) → throws; no Instagram vars → `config.instagram === null`.
2. `InstagramRepo`: default `providerMode === 'meta'`, `updateSettings({ providerMode: 'session' })` persists; `saveDummySession` / `updateDummySessionStatus` / `clearDummySession` round-trip safely.
3. `setChannelWebUserId` / `getChannelWebUserId` stores `web_user_id` independently of `setChannelToken` (`ig_user_id`) and survives `disconnectChannel()`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @videowand/server test -- test/instagramSessionRepo.test.ts --reporter=dot`  
Expected: FAIL.

- [ ] **Step 3: Implement shared types, config decoupling, schema columns, and repo methods**

1. Update `packages/shared/src/instagram.ts` and build `@videowand/shared`.
2. Update `apps/server/src/config.ts` (`readInstagramConfig`) and update any existing callers of `config.instagram.appId` / `appSecret` / `publicBaseUrl` / `configId` in `apps/server/src/app.ts` and `apps/server/src/routes/adminInstagram.ts` to read from `config.instagram.meta`.
3. Add `ensureColumn` migrations in `apps/server/src/db/schema.ts`:
   - `instagram_settings`: `provider_mode TEXT NOT NULL DEFAULT 'meta' CHECK (provider_mode IN ('meta', 'session'))`, `dummy_session_enc TEXT`, `dummy_session_username TEXT`, `dummy_session_status TEXT NOT NULL DEFAULT 'disconnected' CHECK (dummy_session_status IN ('disconnected', 'connected', 'checkpoint', 'expired', 'error'))`, `dummy_session_error TEXT`, `dummy_session_updated_at TEXT`.
   - `instagram_channels`: `web_user_id TEXT`.
4. Implement the new repo methods in `apps/server/src/db/instagramRepo.ts`.

- [ ] **Step 4: Run repo & existing server config tests**

Run: `pnpm --filter @videowand/shared build; pnpm --filter @videowand/server test -- test/instagramSessionRepo.test.ts --reporter=dot`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/instagram.ts apps/server/src/config.ts apps/server/src/db/schema.ts apps/server/src/db/instagramRepo.ts apps/server/src/app.ts apps/server/src/routes/adminInstagram.ts apps/server/test/instagramSessionRepo.test.ts
git commit -m "feat(instagram): add provider mode, dummy session storage and separate web_user_id column"
```

---

### Task 2: Pure Node `DummySessionInstagramProvider`

**Files:**
- Create: `apps/server/src/instagram/dummySessionProvider.ts`
- Modify: `apps/server/src/instagram/provider.ts` (export shared `downloadMediaToFile` helper if helpful to avoid duplicating the 100 MB HTTPS download logic)
- Test: `apps/server/test/dummySessionProvider.test.ts` (Create)

**Interfaces:**
- Consumes: `RemoteInstagramStory`, `InstagramApiError`, `sanitizeSecrets` from `apps/server/src/instagram/provider.ts`.
- Produces:
  - `export interface DummySessionCredentials { sessionId: string; csrfToken?: string; dsUserId?: string; userAgent?: string; }`
  - `export type DummySessionErrorKind = 'expired' | 'checkpoint' | 'rate_limited' | 'not_found' | 'transient';`
  - `export class DummySessionError extends InstagramApiError { readonly kind: DummySessionErrorKind; }`
  - `export function parseDummySessionInput(raw: string): { ok: true; credentials: DummySessionCredentials } | { ok: false; error: string }`
  - `export class DummySessionInstagramProvider`:
    - `verifySession(creds: DummySessionCredentials): Promise<{ username?: string; userId?: string }>`
    - `resolveUserId(handle: string, creds: DummySessionCredentials): Promise<string>`
    - `fetchActiveStoriesByHandle(handle: string, cachedWebUserId: string | null, creds: DummySessionCredentials): Promise<{ webUserId: string; stories: RemoteInstagramStory[] }>`
    - `downloadMedia(url: string, targetPath: string): Promise<void>`

- [ ] **Step 1: Write failing unit tests in `apps/server/test/dummySessionProvider.test.ts`**

Using mocked `fetchImpl`, test:
1. `parseDummySessionInput`: raw `sessionid` (`"12345678%3Aabc%3A27"` → extracts `sessionId` and derives `dsUserId: "12345678"`), full Cookie header (`"csrftoken=xyz; sessionid=12345%3Afoo; ds_user_id=999"` → extracts all 3), empty/garbage input without `sessionid` → `{ ok: false }`.
2. `verifySession`: `200` with `{ user: { username: 'dummy_hsbi', pk: '12345' } }` → returns username/userId; `401` / `login_required` → throws `DummySessionError` with `kind: 'expired'`; `checkpoint_required` / `challenge_required` → `kind: 'checkpoint'`; error message never contains raw `sessionId`.
3. `fetchActiveStoriesByHandle`:
   - When `cachedWebUserId` is `null`: calls `web_profile_info/?username=<handle>` first, then `reels_media/?reel_ids=<pk>`.
   - When `cachedWebUserId` is provided: skips `web_profile_info` and directly calls `reels_media`.
   - Maps `media_type: 2` (picks highest-width `video_versions` URL + `thumbnailUrl`) and `media_type: 1` (picks highest-width `image_versions2.candidates` URL), converts `taken_at` Unix epoch to ISO string.
   - `404` on `web_profile_info` → `DummySessionError` with `kind: 'not_found'`.
   - `429` → `DummySessionError` with `kind: 'rate_limited'`, `retryable: true`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @videowand/server test -- test/dummySessionProvider.test.ts --reporter=dot`  
Expected: FAIL.

- [ ] **Step 3: Implement `DummySessionInstagramProvider`**

1. Extract/export the HTTPS-only 100 MB capped download helper in `apps/server/src/instagram/provider.ts` so both providers share it without duplication.
2. Implement `apps/server/src/instagram/dummySessionProvider.ts` with:
   - `parseDummySessionInput` handling bare `sessionid` or `Cookie:` header string, stripping whitespace/prefix.
   - Standard headers (`User-Agent`, `x-ig-app-id: 936619743392459`, `x-requested-with: XMLHttpRequest`, `Referer: https://www.instagram.com/`, `Cookie`, optional `x-csrftoken`).
   - Strict detection of HTML login-redirect responses (when Instagram redirects to `/accounts/login/` with status 200/302 → `kind: 'expired'`) and JSON `checkpoint_required` / `challenge_required` / `login_required`.
   - `sanitizeSecrets(msg, [creds.sessionId, creds.csrfToken ?? ''])` on every thrown error.

- [ ] **Step 4: Run tests**

Run: `pnpm --filter @videowand/server test -- test/dummySessionProvider.test.ts --reporter=dot`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/instagram/provider.ts apps/server/src/instagram/dummySessionProvider.ts apps/server/test/dummySessionProvider.test.ts
git commit -m "feat(instagram): add pure-fetch DummySessionInstagramProvider with cookie parsing and error classification"
```

---

### Task 3: Dual-Mode `InstagramSyncService` & Admin Session Routes

**Files:**
- Modify: `apps/server/src/instagram/syncService.ts`
- Modify: `apps/server/src/instagram/tokenRefreshService.ts`
- Modify: `apps/server/src/routes/adminInstagram.ts`
- Modify: `apps/server/src/app.ts`
- Test: `apps/server/test/instagramDualModeSync.test.ts` (Create)

**Interfaces:**
- Consumes: `DummySessionInstagramProvider`, `DummySessionError`, `parseDummySessionInput`, `InstagramRepo` session methods, `TokenCrypto`.
- Produces:
  - `InstagramSyncService` supporting both `providerMode === 'meta'` and `providerMode === 'session'` (with injectable `channelDelayMs` defaulting to `1500..3000 ms` jitter in session mode, `0` in tests).
  - Admin endpoints:
    - `GET /api/admin/instagram` returning `{ configured, metaConfigured, sessionConfigured, presets, channels, settings, stories, dummySession }`.
    - `PATCH /api/admin/instagram/settings` accepting `providerMode: 'meta' | 'session'` (400 if target mode not configured).
    - `PUT /api/admin/instagram/session` (save-then-verify, returns `200 { dummySession }`, `400` on invalid cookie syntax).
    - `POST /api/admin/instagram/session/test` (re-verifies stored session, returns `200 { dummySession }`).
    - `DELETE /api/admin/instagram/session` (clears session, returns `200 { dummySession }`).

- [ ] **Step 1: Write failing tests in `apps/server/test/instagramDualModeSync.test.ts`**

Test:
1. In `session` mode with `connected` dummy session: `syncAll()` fetches stories via `DummySessionInstagramProvider`, caches `web_user_id` on channel without touching `ig_user_id`, downloads & upserts stories into `instagram_stories`.
2. On `DummySessionError('checkpoint')` or `('expired')`: sets `dummy_session_status` accordingly, stops remaining channels in that cycle, does NOT expire already-active stories, and the next `syncAll()` makes **0** provider calls until a fresh cookie is saved.
3. On `DummySessionError('rate_limited')`: enters global backoff (`5m → 15m → 30m → 60m`) without marking session permanently expired and without expiring active stories.
4. On `DummySessionError('not_found')` for one channel: sets `last_sync_error` on that channel only; global session stays `'connected'` and next channel still syncs.
5. `PUT /api/admin/instagram/session`: invalid input → `400`; valid cookie where `verifySession` returns `checkpoint` → saves encrypted cookie, persists `status: 'checkpoint'`, returns `200` with `dummySession` containing NO raw cookie string.
6. `PATCH /api/admin/instagram/settings` switching `providerMode` to `'meta'` when `metaConfigured === false` returns `400`; switching to `'session'` when `sessionConfigured === true` succeeds.
7. `TokenRefreshService.refreshDueTokens()` is a no-op when `providerMode === 'session'`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @videowand/server test -- test/instagramDualModeSync.test.ts --reporter=dot`  
Expected: FAIL.

- [ ] **Step 3: Implement sync dispatch, backoff, token-refresh guard, and admin routes**

1. Update `apps/server/src/instagram/syncService.ts`:
   - Accept optional `dummyProvider?: DummySessionInstagramProvider` and `sessionDelayMs?: () => number` in constructor/options.
   - Branch in `syncAll` on `repo.getSettings().providerMode`:
     - `'meta'`: existing per-channel OAuth flow unchanged.
     - `'session'`: read decrypted dummy session; skip immediately if missing or status is `'expired'`/`'checkpoint'` or inside global backoff window; iterate enabled channels (using cached `web_user_id`), persist newly resolved `web_user_id`, handle `DummySessionError` kinds (`expired`/`checkpoint` abort + global status update; `rate_limited`/`transient` global exponential backoff `5m → 15m → 30m → 60m`; `not_found` channel error only).
   - Add `resetSessionBackoff()` called when admin saves or tests a fresh cookie.
2. Guard `TokenRefreshService` (`apps/server/src/instagram/tokenRefreshService.ts`) to skip when `providerMode !== 'meta'` or `!metaConfigured`.
3. Update `apps/server/src/routes/adminInstagram.ts` and `apps/server/src/app.ts` to instantiate `DummySessionInstagramProvider` whenever `config.instagram !== null` and expose the 3 new `/api/admin/instagram/session*` routes + extended `GET` and `PATCH /settings`.

- [ ] **Step 4: Run all Instagram server tests and server typecheck**

Run: `pnpm --filter @videowand/server test -- test/instagramSessionRepo.test.ts test/dummySessionProvider.test.ts test/instagramDualModeSync.test.ts --reporter=dot; pnpm --filter @videowand/server typecheck`  
Expected: PASS and 0 errors.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/instagram/syncService.ts apps/server/src/instagram/tokenRefreshService.ts apps/server/src/routes/adminInstagram.ts apps/server/src/app.ts apps/server/test/instagramDualModeSync.test.ts
git commit -m "feat(instagram): wire dual-mode sync service, global session backoff and admin session routes"
```

---

### Task 4: Admin UI Mode Switcher & Dummy-Account Session Panel (Desktop + Mobile)

**Files:**
- Modify: `apps/web/src/lib/api.ts` (update `AdminInstagramOverview`, add `saveInstagramSession`, `testInstagramSession`, `deleteInstagramSession`, pass `providerMode` in `updateInstagramSettings`)
- Modify: `apps/web/src/hooks/useInstagramStoriesController.ts`
- Modify: `apps/web/src/components/InstagramStoriesTab.tsx`
- Modify: `apps/web/src/components/admin/mobile/AdminMobileStories.tsx`
- Test: `apps/web/test/InstagramDummySessionUi.test.tsx` (Create)

**Interfaces:**
- Consumes: `InstagramProviderMode`, `InstagramDummySessionInfo` from `@videowand/shared`; new API functions in `apps/web/src/lib/api.ts`.
- Produces: Mode switcher (`Meta API (Offiziell)` vs `Dummy-Account (Session-Cookie)`) + Dummy-Account Session panel on both Desktop and Mobile.

- [ ] **Step 1: Write failing UI tests in `apps/web/test/InstagramDummySessionUi.test.tsx`**

Test:
1. Renders mode switcher; clicking `"Dummy-Account (Session-Cookie)"` calls `updateInstagramSettings({ providerMode: 'session' })`.
2. In `'session'` mode: displays global Dummy-Account Session card (password-masked cookie input, `"Speichern & testen"`, `"Verbindung testen"`, `"Session löschen"`), hides per-channel `"Mit Instagram verbinden"` OAuth buttons, and shows a gentle rate-limit recommendation when `pollIntervalMinutes < 10`.
3. Submitting a session cookie calls `saveInstagramSession(input)` and clears the input field after save (never echoing raw cookie back).
4. Displays clear German status badges for `connected`, `checkpoint`, `expired`, and `disconnected`.
5. In `'meta'` mode: preserves existing per-channel Meta OAuth controls unchanged.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @videowand/web test -- test/InstagramDummySessionUi.test.tsx --reporter=dot`  
Expected: FAIL.

- [ ] **Step 3: Implement API client, controller actions, and Desktop + Mobile UI**

1. Update `apps/web/src/lib/api.ts`: extend `AdminInstagramOverview` with `metaConfigured`, `sessionConfigured`, `dummySession`; add `saveInstagramSession(cookie: string)`, `testInstagramSession()`, `deleteInstagramSession()`.
2. Update `apps/web/src/hooks/useInstagramStoriesController.ts`: expose `handleSetProviderMode`, `handleSaveDummySession`, `handleTestDummySession`, `handleDeleteDummySession`.
3. Update `apps/web/src/components/InstagramStoriesTab.tsx` and `apps/web/src/components/admin/mobile/AdminMobileStories.tsx`:
   - Add segmented mode toggle (`Meta API (Offiziell)` | `Dummy-Account (Session-Cookie)`), disabling any mode whose server flag (`metaConfigured` / `sessionConfigured`) is false with tooltip explaining required env var.
   - In `session` mode: render Dummy-Account Session card with status pill, username if known, sanitized error, masked `<input type="password">` + short 3-step DevTools cookie hint, action buttons, and warning notice if `pollIntervalMinutes < 10`. Hide per-channel OAuth connect/disconnect & token-expiry UI.
   - In `meta` mode: keep existing UI intact.

- [ ] **Step 4: Run web tests and full workspace typecheck**

Run: `pnpm --filter @videowand/web test -- test/InstagramDummySessionUi.test.tsx --reporter=dot; pnpm -r typecheck`  
Expected: PASS and 0 errors.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/api.ts apps/web/src/hooks/useInstagramStoriesController.ts apps/web/src/components/InstagramStoriesTab.tsx apps/web/src/components/admin/mobile/AdminMobileStories.tsx apps/web/test/InstagramDummySessionUi.test.tsx
git commit -m "feat(admin): add Instagram provider mode switcher and dummy-account session UI"
```
