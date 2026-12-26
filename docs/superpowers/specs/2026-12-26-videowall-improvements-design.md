# Videowall Improvements — Design Specification

**Date:** 2026-12-26  
**Scope:** 4 independent work packages covering Admin UX fixes, recurring weekday scheduling + calendar view, static design templates + agent prompt popup, and a switchable Instagram dummy-account session provider.  
**Execution target:** Modular plan designed for parallel/staged execution with Claude Opus and Claude Sonnet subagents.

---

## 1. Intent & Why

The Videowall web app is in active daily use at HSBI. Nine concrete friction points and feature gaps emerged from real-world operation:

1. **Admin polish & ergonomics:** The reorder handle icon looks like a 4-way expand icon instead of a grip/bars icon; deactivating or reactivating posts requires opening menus instead of dragging between Active and Inactive; mobile Live view has an unnecessary "Vergrößern" fullscreen button; desktop approval notices stick permanently to the top of the viewport; upload hints still mention Canva.
2. **Schedule control & visibility:** Recurring weekday content (e.g. weekly events) currently cannot be scheduled without manual toggling, and admins lack a calendar overview of what is scheduled when.
3. **Creator onboarding:** Contributors working in Adobe, DaVinci Resolve, Affinity, or with AI agents lack downloadable pixel-accurate wall templates and a copyable standard prompt directly in the upload header.
4. **Instagram Stories resilience:** Official Meta Graph API setup/review is heavy; admins want to test fetching stories via a dedicated dummy Instagram account using a browser session cookie, while keeping the official Meta API intact and switchable.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Fix all 4 quick UI/UX bugs cleanly on both Desktop and Mobile where applicable.
- Enable intuitive drag-and-drop between **Aktiv** and **Inaktiv** while preserving server invariants (only finished renders enter Aktiv).
- Support admin-only recurring **weekday** schedules (`Mo–So`) combined with existing `abspielVon`/`abspielBis` date ranges, evaluated consistently on server playback and in a simple monthly **Kalender** tab.
- Provide a header-triggered **Vorlagen & KI-Prompt** popup with pre-generated static templates (PNG, SVG, PSD for Adobe / DaVinci Resolve / Affinity) for the fixed wall geometry (`bezelPx = 99`) and an easily editable standard prompt block.
- Add a switchable `session` provider mode alongside the existing `meta` provider for Instagram Stories, reusing the entire rendering, preset, expiry, and playlist pipeline.

### Non-Goals
- No time-of-day scheduling slots (e.g. "10:00–14:00") or complex RRULE intervals (monthly/yearly/every-N-weeks) — weekdays only for now.
- No recurrence controls on the public upload/submission or status pages — admin-only.
- No runtime/dynamic template generation or `bezelPx`-dependent template rendering — `bezelPx` is permanently fixed at `99 px`.
- No code-generated proprietary binary project files (`.aep`, `.drp`, `.afdesign`) — PNG/SVG/PSD cover Adobe, DaVinci, and Affinity directly, with a static drop-in directory for future native project files.
- No username/password automated Instagram login or Python sidecar — browser `sessionid` cookie only.
- No final agent prompt copywriting — provide a clean placeholder in a single editable file.

### Anti-Goals (Failure Conditions)
- Breaking existing Meta Graph API OAuth flow when `providerMode === 'meta'`.
- Hammering Instagram after a `401`/`403`/checkpoint error and getting the dummy account permanently banned, or leaking `sessionid` into logs/DB errors/API responses.
- Expiring already-rendered Instagram stories on transient dummy-session fetch errors, or orphan-deleting rendered Beiträge on non-matching weekdays.
- Drag-and-drop allowing unfinished/failed Beiträge into the active playback queue.
- Flooding the calendar view with unscheduled evergreen posts by default.

---

## 3. Constraints

- **Tech stack:** TypeScript monorepo (`packages/shared`, `apps/server` Fastify + SQLite, `apps/web` React + Tailwind v4 + `@base-ui/react` + `iconoir-react` + `@dnd-kit/*`, `apps/worker`).
- **Fixed wall geometry (`bezelPx = 99`):**
  - 3 portrait monitors: `1080 × 1920 px` each (9:16).
  - 2 bezel strips: `99 px` wide (`x = 1080..1178` and `x = 2259..2357`).
  - Full virtual canvas: `3438 × 1920 px`.
  - Standard playback specs: `30 fps`, no audio, recommended max `60 s`, accepted exports `JPG/PNG/GIF/MP4/MOV`.
- **No heavy new dependencies:** No external calendar UI library (reuse custom calendar pattern from `DateRangePicker.tsx`); no Python/native sidecar for Instagram; no runtime image/PSD libraries shipped in the web bundle.
- **Timezone semantics:** Local wall calendar day (`localIsoDate`, server `TZ`, default `Europe/Berlin`) governs both date ranges and weekday evaluation; midnight rollover already triggers playlist revision bump.
- **Security:** Stored dummy session cookies must be encrypted at rest with `TokenCrypto` (AES-256-GCM), never returned in plaintext by any API, and scrubbed via `sanitizeSecrets()`.

---

## 4. Approaches Considered & Selected

### Overall Decomposition
- **Option A (Selected): 4 modular, low-conflict work packages**
  1. **Package 1 — Admin Quick-Fixes & Drag-and-Drop Aktiv↔Inaktiv** (ideal for Sonnet)
  2. **Package 2 — Recurring Weekday Schedules & Admin Calendar View** (Opus for DB/shared/API/playlist + Sonnet for UI/tests)
  3. **Package 3 — Static Design Templates & Header Popup with Agent Prompt** (ideal for Sonnet)
  4. **Package 4 — Switchable Instagram Dummy-Session Provider** (ideal for Opus)
  - *Trade-off:* Minimal file overlap across packages enables safe parallel delegation and isolated review; experimental Instagram changes stay decoupled from core UX fixes.
- **Option B (Rejected): Single monolithic sequential implementation**
  - *Trade-off:* Slower, larger diffs, mixes low-risk UI fixes with experimental Instagram session work.

### Instagram Dummy Account Client
- **Option 1 (Selected): Pure Node `fetch` provider in `apps/server`** calling Instagram web endpoints (`web_profile_info` + `reels_media`) with encrypted `sessionid` cookie.
  - *Trade-off:* Zero extra dependencies or Docker sidecars, easily unit-tested with mocked `fetch`, plugs directly into existing `InstagramSyncService`. Requires header/endpoint adjustment if Instagram changes web API details.
- **Option 2 (Rejected): Python `instagrapi` sidecar**
  - *Trade-off:* Extra container/runtime/IPC overhead disproportionate for an experimental provider.

### Templates Strategy
- **Option 1 (Selected): One-time locally generated static files committed in `apps/web/public/templates/`** (PNG, SVG, PSD for fixed `3438×1920` / `bezelPx = 99` + single monitor `1080×1920`) plus manifest for dropping in future `.aep`/`.drp`/`.afdesign` files.
  - *Trade-off:* Zero runtime overhead, zero frontend bundle bloat; viable specifically because `bezelPx` never changes.
- **Option 2 (Rejected): Dynamic browser/server template generation**
  - *Trade-off:* Unnecessary complexity and dependencies given fixed `bezelPx = 99`.

---

## 5. Detailed Design by Package

### Package 1: Admin Quick-Fixes & Drag-and-Drop Aktiv↔Inaktiv

#### 1.1 Reorder Icon → Three Bars
- Replace `Drag` (4 diagonal arrows) from `iconoir-react` with `Menu` (3 horizontal bars) in:
  - Desktop active/inactive draggable handles (`apps/web/src/components/admin/AdminDashboardDesktop.tsx`).
  - Mobile sort mode handle (`apps/web/src/components/admin/mobile/AdminMobileQueue.tsx`).

#### 1.2 Remove Mobile Admin "Vergrößern" Button
- In `apps/web/src/components/admin/mobile/AdminMobileLive.tsx`:
  - Remove the `"Vergrößern"` overlay pill, the clickable `<button>` wrapper around `<LiveWallPreview />`, the `previewOpen` state, and the fullscreen `MobileBottomSheet`.
  - Render `<LiveWallPreview previewKey={controller.refreshKey} />` directly inline in the Live tab.

#### 1.3 Fix Sticky Approval Toast on Desktop
- Root cause: `AdminDashboardDesktop.tsx` renders `notice` inside a `sticky top-0 z-20` banner without an auto-dismiss timer or close button, whereas `AdminMobileShell.tsx` already forwards `notice` to `showToast()`.
- Change:
  - Forward desktop `notice` to the existing global `Toaster` via `showToast({ id: 'admin-desktop-notice', title: notice, durationMs: 5000 })` in a `useEffect` and clear `notice` via `setNotice(null)` (matching `AdminMobileShell.tsx`).
  - Remove `notice` rendering from the `sticky top-0` banner in `AdminDashboardDesktop.tsx`.
  - Keep `error` in the alert banner, and add a dismiss `X` button *(design call: errors should stay visible until dismissed or resolved, not auto-vanish)*.

#### 1.4 Remove Canva Mentions
- Remove all 3 user-facing Canva references:
  - `apps/web/src/components/MediaLibrary.tsx`: `"JPG, PNG, GIF oder MP4, MOV · max. 4 GB · Kein Ton auf der Wand"`.
  - `apps/web/src/components/mobile/MobileMediaSheet.tsx`: same string.
  - `apps/web/src/hooks/useUploadQueue.ts`: `"PDF-Dateien werden nicht unterstützt. Tipp: Als PNG (Bild) oder MP4 (Video) exportieren."`.
- Update tests in `apps/web/test/UploadPage.test.tsx` and `apps/web/test/MobileUiFixes.test.tsx`.

#### 1.5 Drag-and-Drop into (and from) "Inaktiv"
- **Desktop (`AdminDashboardDesktop.tsx` + refactored/extended DnD container):**
  - Wrap both **Aktiv** and **Inaktiv** sections in a single `@dnd-kit/core` `DndContext` with two droppable containers (`aktiv`, `inaktiv`) and a shared `<DragOverlay>`.
  - **Aktiv → Aktiv:** Reorders queue as today (`PUT /api/admin/queue`).
  - **Aktiv → Inaktiv:** Removes item from queue (via existing `handleRemoveFromQueue` or `PUT /api/admin/queue` without the ID).
  - **Inaktiv → Aktiv:** Only items with `status === 'freigegeben' && renderStatus === 'fertig'` are draggable (show the 3-bar handle on eligible inactive items; hide/disable handle on rendering/failed items). Dropping into Aktiv inserts the item at the target index (or end if dropped on container) and submits the new full ID list via `PUT /api/admin/queue`.
  - **Empty Inaktiv state:** When `notInQueue.length === 0`, still render the `Inaktiv` section as a visible droppable drop-zone while dragging an active item (e.g. dashed border `"Hier ablegen zum Deaktivieren"`) so deactivation by drag always works.
  - Keep existing keyboard/button fallbacks (`ArrowUp`/`ArrowDown`, ActionMenu "Deaktivieren", "Aktivieren" button) intact for accessibility.
- **Mobile (`AdminMobileQueue.tsx`):**
  - Inside sort mode (`sorting === true`), add a compact droppable zone at the bottom (`"Hier ablegen zum Deaktivieren"`), highlighted on hover/over while dragging an active item. Dropping there removes the item from `draftOrder` (or triggers deactivation on save / immediately — *design call: keep consistent with sort mode's draft/save flow: moving into the drop zone removes it from `draftOrder` and persists via `PUT /api/admin/queue` when tapping "Fertig", with an inline badge showing how many items will be deactivated, or undoable by cancelling sort mode*).

---

### Package 2: Recurring Weekday Schedules & Admin Calendar View

#### 2.1 Data Model & Shared Scheduling Logic
- **DB column:** Add nullable `abspiel_wochentage TEXT` to `beitraege` via `ensureColumn` in `apps/server/src/db/schema.ts`.
  - Stored format: JSON array of sorted, unique ISO weekday integers `1..7` (`1 = Mo, 2 = Di, 3 = Mi, 4 = Do, 5 = Fr, 6 = Sa, 7 = So`), e.g. `"[1,3,5]"`.
  - `NULL` means no weekday restriction (plays every day within `abspiel_von..abspiel_bis`).
- **Shared types & helpers (`packages/shared/src/types.ts`, `packages/shared/src/dateRange.ts`):**
  - Add `abspielWochentage?: number[]` to `Beitrag` (omitted/undefined when unrestricted).
  - `normalizeAbspielWochentage(value: unknown)`:
    - `null` or `[]` → `{ ok: true, value: null }`.
    - All 7 weekdays `[1,2,3,4,5,6,7]` → normalized to `{ ok: true, value: null }` *(design call: selecting all 7 days is semantically identical to unrestricted and keeps calendar/badges clean)*.
    - Non-empty array of integers in `1..7` → deduplicated & sorted ascending.
    - Anything else → `{ ok: false, error: 'Ungültige Wochentage (erwartet 1–7).' }`.
  - `isoWeekdayOf(isoDate: string): number` (returns `1..7` for `YYYY-MM-DD`, using UTC math on the parsed Y/M/D components so local DST transitions cannot shift the weekday).
  - `isScheduledForDate(von?: string | null, bis?: string | null, wochentage?: number[] | null, isoDate?: string): boolean`:
    - Returns `isWithinAbspielzeitraum(von, bis, isoDate) && (!wochentage || wochentage.length === 0 || wochentage.includes(isoWeekdayOf(isoDate)))`.
  - `formatAbspielWochentage(wochentage?: number[])`: e.g. `"Mo, Mi, Fr"` or `"Mo–Fr"` / `"Sa–So"`.
  - `nextScheduledDate(von, bis, wochentage, afterIsoDate)`: finds the next date within the next 7 days (bounded by `bis`) where `isScheduledForDate` is true, for helpful status badges.

#### 2.2 Server API & Playback Integration
- `PATCH /api/admin/beitraege/:id` and `POST /api/admin/beitraege/:id/freigeben`: accept optional `abspielWochentage: number[] | null`. Validate & normalize via `normalizeAbspielWochentage`; bump playlist revision if the Beitrag is in the queue.
- Public upload/draft endpoints (`POST /api/beitraege`, `PATCH /api/beitraege/:id`, etc.): **do NOT accept or expose** weekday editing (admin-only requirement).
- `GET /api/device/playlist` (`apps/server/src/routes/device.ts`):
  - Replace `isWithinAbspielzeitraum(b.abspielVon, b.abspielBis, todayIso)` with `isScheduledForDate(b.abspielVon, b.abspielBis, b.abspielWochentage, todayIso)`.
  - Non-matching weekdays go to `keepMediaIds` (never orphan-deleted).
  - `syncActiveItemsRevision` already detects daily midnight changes automatically.
- `POST /api/admin/queue/play-now` (`apps/server/src/routes/adminQueue.ts`):
  - Check `isScheduledForDate(...)` instead of only `isWithinAbspielzeitraum(...)`.

#### 2.3 Admin UI for Recurring Weekdays
- Create reusable `WeekdayPicker` component (`Mo Di Mi Do Fr Sa So` toggle buttons, accessible `aria-pressed`, optional quick presets `"Alle"` / `"Mo–Fr"`).
- Mount `WeekdayPicker` alongside `DateRangePicker` in:
  - Desktop `Eingang` approval detail panel (`AdminDashboardDesktop.tsx`).
  - Desktop `Beiträge` schedule editor (`AdminDashboardDesktop.tsx`).
  - Mobile `AdminDateRangeSheet` (`AdminMobileSheets.tsx`) and `Eingang` approval sheet.
- Update `abspielStatus(b, nowMs)` in `apps/web/src/lib/adminFormat.ts`:
  - Add status `'pausiert_wochentag'` (when date range matches today, but today's weekday is not in `abspielWochentage`), with clear badge text e.g. `"Heute pausiert (Mo, Mi)"` instead of `"Zeitraum abgelaufen"`.
  - `playableItems` and `etaById` exclude `'pausiert_wochentag'` just like `'geplant'`/`'abgelaufen'`.

#### 2.4 Simple Calendar View in Admin Interface
- **Navigation:**
  - Desktop: Add **„Kalender“** tab (`id: 'kalender'`) to the left sidebar in `AdminDashboardDesktop.tsx` (right after `Übersicht`).
  - Mobile: Add **„Kalender“** view accessible from the `Beiträge` tab via a compact top segmented switch (`Liste` | `Kalender`) *(design call: keeps the mobile bottom tab bar at 5 clean tabs without shrinking touch targets, while making Kalender 1 tap away from Beiträge)*.
- **Calendar Layout & Behavior (`AdminCalendarView.tsx`):**
  - Header bar: `<` prev month, Month + Year label (German, e.g. `Dezember 2026`), `Heute` button, `>` next month, plus a compact toggle checkbox `"Dauerläufer anzeigen"` (default: **off**).
  - 7-column Monday-first month grid (`Mo`–`So`), highlighting today's cell and muting adjacent-month days.
  - **Which Beiträge appear:**
    - Approved Beiträge (`queue` + `notInQueue`) that have at least one schedule constraint (`abspielVon`, `abspielBis`, or `abspielWochentage`).
    - When `"Dauerläufer anzeigen"` is toggled ON, also include unscheduled active Beiträge (`queue` with no date/weekday limits) styled subtly.
    - Visual distinction between **Aktiv** (queued, e.g. emerald/cyan pill) and **Inaktiv** (not in queue, muted zinc pill) and a small repeat icon/indicator for weekday-recurring items.
  - Each day cell renders up to 3 compact clickable pills + `"+N weitere"` overflow indicator.
  - **Day detail panel / drawer:** Clicking a day (or pill) shows all Beiträge active on that date (title, Aktiv/Inaktiv status, date range, weekdays) with an inline **"Zeitraum bearbeiten"** trigger (opening the existing date range + weekday editor) so admins can adjust schedules directly from the calendar.

---

### Package 3: Static Templates & Agent Prompt Popup

#### 3.1 Pre-Generated Static Templates (`apps/web/public/templates/`)
Generated once locally via a reproducible Node script (`scripts/generate-templates.mjs`) for fixed geometry (`3438 × 1920 px`, `1080 × 1920 px` monitors, `99 px` bezels at `x = 1080..1178` and `x = 2259..2357`), committed directly as static assets:

1. **`videowand-3438x1920-overlay.png`** — Transparent `3438 × 1920 px` PNG overlay with:
   - Subtle monitor border outlines (`Monitor 1`, `Monitor 2`, `Monitor 3`),
   - Semi-transparent red hatched bezel danger zones (`99 px` strips) labeled `"Steg (99 px) — kein wichtiger Inhalt"`,
   - 5 % title-safe margin guides.
2. **`videowand-einzelmonitor-1080x1920.png`** — Transparent `1080 × 1920 px` (9:16) single-monitor PNG overlay with safe-zone guides.
3. **`videowand-3438x1920-vorlage.svg`** — Clean layered SVG (`viewBox="0 0 3438 1920"`) with named `<g id="...">` groups (`Monitor_1`, `Monitor_2`, `Monitor_3`, `Stege_99px`, `Safe_Zones`) that opens cleanly with editable layers in **Adobe Illustrator** and **Affinity Designer**.
4. **`videowand-3438x1920-vorlage.psd`** — Valid uncompressed/RLE layered PSD (`3438 × 1920 px`, RGB 8-bit) with separate layers (`Hintergrund`, `Monitor_Masken`, `Steg_Warnzonen_99px`) and embedded vertical Photoshop guides at `x = 1080, 1179, 2259, 2358` — opens directly in **Adobe Photoshop**, **Affinity Photo/Designer**, **Adobe After Effects**, **Premiere Pro**, and **DaVinci Resolve**.
5. **Drop-in extensibility (`apps/web/src/config/templates.ts`):** Central typed list of downloadable templates (label, software badges, filename, path under `/templates/`, short description). Adding future native `.aep`, `.drp`, or `.afdesign` files is a single file drop into `apps/web/public/templates/` + 1 entry in `templates.ts`.

*(Builder note: Verify the generated PNG, SVG, and PSD headers/dimensions automatically in a test or verification script — e.g. valid PNG signature + `3438x1920` IHDR, valid `8BPS` PSD header + `3438x1920` dimensions + guide resource block `0x0408`.)*

#### 3.2 Standard Agent Prompt Config
- Create `apps/web/src/config/agentPrompt.ts` exporting `AGENT_STANDARD_PROMPT` as a plain template string.
- Populate with a clear, ready-to-use placeholder draft documenting the exact wall specs (`3438 × 1920 px`, 3× `1080 × 1920 px`, 2× `99 px` Stege, 30 fps, kein Ton, max. 60 s, Export als PNG/MP4) and a top comment explaining how to replace the prompt text later.

#### 3.3 Header Trigger & Popup Modal (`TemplatesModal.tsx`)
- **Desktop (`apps/web/src/pages/UploadPage.tsx`):** Add a **„Vorlagen“** button in `HeaderActions` (next to the Tutorial `?` button).
- **Mobile (`apps/web/src/components/mobile/MobileTopBar.tsx` + `MobileStudio.tsx`):** Add a **„Vorlagen“** icon button in the top bar (hidden on ultra-narrow `< 375 px` like the tutorial icon) AND a `"Vorlagen & KI-Prompt"` entry in the `•••` action menu.
- **Modal Content (`apps/web/src/components/TemplatesModal.tsx`):**
  - Clean modal dialog (keyboard Escape, backdrop click, accessible focus trap, dark zinc/black UI matching existing modals).
  - **Section 1 — Eckdaten:** Compact spec strip (`3438 × 1920 px` · 3 Monitore à `1080 × 1920 px` · `99 px` Stege · `30 fps` · Kein Ton · max. `60 s`).
  - **Section 2 — Vorlagen herunterladen:** Direct download buttons (`<a href="/templates/..." download>`) for PNG (Gesamt & Einzelmonitor), SVG, and PSD, grouped/badged with concise 1-line setup hints for **Adobe (Photoshop / Illustrator / After Effects / Premiere)**, **DaVinci Resolve** (`Timeline 3438×1920, 30 fps`, PNG/PSD als oberste Spur), and **Affinity (Designer / Photo)**.
  - **Section 3 — Standard-Prompt für KI-Agents:** Scrollable read-only `<pre>` / `<textarea>` showing `AGENT_STANDARD_PROMPT` + **"Prompt kopieren"** button using `navigator.clipboard.writeText` with confirmation feedback (`"Kopiert"` + toast).

---

### Package 4: Switchable Instagram Dummy-Account Provider

#### 4.1 Provider Mode & Configuration
- **DB (`instagram_settings` & `instagram_channels` via `ensureColumn` in `apps/server/src/db/schema.ts`):**
  - On `instagram_settings`:
    - `provider_mode TEXT NOT NULL DEFAULT 'meta' CHECK (provider_mode IN ('meta', 'session'))`
    - `dummy_session_enc TEXT` (AES-256-GCM encrypted JSON `{ sessionId: string; csrfToken?: string; dsUserId?: string; userAgent?: string }`)
    - `dummy_session_username TEXT` (display username returned by test/validation, optional)
    - `dummy_session_status TEXT NOT NULL DEFAULT 'disconnected' CHECK (dummy_session_status IN ('disconnected', 'connected', 'checkpoint', 'expired', 'error'))`
    - `dummy_session_error TEXT`
    - `dummy_session_updated_at TEXT`
  - On `instagram_channels`:
    - `web_user_id TEXT` (cached Instagram Web numeric user PK for session mode — intentionally separate from Meta's `ig_user_id` so switching `meta` ↔ `session` or calling `disconnectChannel()` never corrupts Meta Graph IDs).
- **Config (`apps/server/src/config.ts`):**
  - Decouple encryption key from Meta OAuth credentials so **session mode works even without `IG_APP_ID` / `IG_APP_SECRET` / `PUBLIC_BASE_URL`**:
    - `metaConfigured`: true iff `IG_APP_ID`, `IG_APP_SECRET`, `PUBLIC_BASE_URL` (https), and `IG_TOKEN_ENCRYPTION_KEY` are all set.
    - `sessionConfigured`: true iff `IG_TOKEN_ENCRYPTION_KEY` is set (or reuse existing encryption key validation).
    - `instagramConfigured`: `metaConfigured || sessionConfigured`.
    - Preserve strict partial-Meta-config validation error when some (but not all) of `IG_APP_ID`/`IG_APP_SECRET`/`PUBLIC_BASE_URL` are provided.

#### 4.2 `DummySessionInstagramProvider` (`apps/server/src/instagram/dummySessionProvider.ts`)
- Pure Node `fetch` implementation (no external npm packages, no Python sidecar), injectable `fetchImpl` for full unit testability.
- **Cookie parsing helper:** Accepts either a raw `sessionid` value OR a pasted browser `Cookie:` header string (extracting `sessionid`, optional `csrftoken`, optional `ds_user_id`; auto-deriving `ds_user_id` from the numeric prefix of URL-decoded `sessionid` `<uid>%3A...` when omitted).
- **HTTP headers:** Realistic desktop Chrome `User-Agent`, `x-ig-app-id: 936619743392459`, `x-requested-with: XMLHttpRequest`, `Referer: https://www.instagram.com/`, plus `x-csrftoken` when available.
- **Methods:**
  - `verifySession(session): Promise<{ username?: string; userId?: string }>` — checks session validity (e.g. `GET https://www.instagram.com/api/v1/accounts/current_user/?edit=true` or `web_profile_info` fallback) and classifies `401`/`403`/login-redirect/`checkpoint_required`/`challenge_required` cleanly.
  - `resolveUserId(handle, session): Promise<string>` — `GET https://www.instagram.com/api/v1/users/web_profile_info/?username=<handle>`, returning `data.user.id`. Result is cached on `instagram_channels.web_user_id` (separate from Meta's `ig_user_id`) to minimize requests.
  - `fetchActiveStoriesByHandle(handle, cachedWebUserId, session): Promise<{ webUserId: string; stories: RemoteInstagramStory[] }>` — resolves `webUserId` if missing, then calls `GET https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=<webUserId>` and maps each item:
    - `media_type === 2` → `'VIDEO'`, highest-resolution `video_versions` URL + `image_versions2.candidates[0].url` as `thumbnailUrl`.
    - `media_type === 1` → `'IMAGE'`, highest-resolution `image_versions2.candidates[0].url`.
    - `taken_at` (Unix seconds) → ISO-8601 UTC string.
    - `pk` or `id` → `RemoteInstagramStory.id`.
  - `downloadMedia(url, targetPath)` — reuses the same HTTPS-only, 100 MB capped streaming download logic as `MetaInstagramProvider`.

#### 4.3 Sync Service, Rate-Limiting & Failure Safety
- Update `InstagramSyncService` (`apps/server/src/instagram/syncService.ts`):
  - Check `settings.providerMode`:
    - `'meta'`: exact existing behavior (per-channel OAuth token, `MetaInstagramProvider`, `TokenRefreshService`).
    - `'session'`: load decrypted global dummy session. If missing or `dummy_session_status` is `'expired'`/`'checkpoint'`, skip automatic sync immediately (never hammer Instagram until admin updates cookie).
  - Between channels in `'session'` mode, add a small jittered delay (configurable, default `1500–3000 ms`, `0 ms` in tests) to avoid burst requests.
  - **Error classification:**
    - `session_expired` / `checkpoint_required` / `login_required` (HTTP 401/403 or Instagram JSON status `fail` with checkpoint/challenge/login message): set global `dummy_session_status` to `'checkpoint'` or `'expired'` with sanitized `dummy_session_error`, abort remaining channels in this cycle, and **do NOT expire** existing active stories.
    - `429` / `5xx` / network error: trigger global exponential backoff (`5m → 15m → 30m → 60m`) without marking the session permanently expired and without expiring existing stories.
    - Unknown handle (`404` on `web_profile_info`): record channel-level `last_sync_error` without invalidating the global session.
  - `TokenRefreshService`: skip refresh when `providerMode === 'session'` (or only refresh channels with Meta OAuth tokens when `metaConfigured`).

#### 4.4 Admin API & UI
- **API (`apps/server/src/routes/adminInstagram.ts`):**
  - `GET /api/admin/instagram`: return `metaConfigured`, `sessionConfigured`, `settings.providerMode`, and safe `dummySession: { configured, status, username, updatedAt, error }` (never raw cookies!).
  - `PATCH /api/admin/instagram/settings`: allow switching `providerMode: 'meta' | 'session'` (validate target mode is configured).
  - `PUT /api/admin/instagram/session`: validate syntax (return `400` if no valid `sessionid` found), encrypt & save the cookie immediately, then run `verifySession`, persist the resulting `dummy_session_status` (`connected` / `checkpoint` / `expired` / `error`) + `dummy_session_username`/`dummy_session_error`, and return `200` with the safe `dummySession` status object (allowing admins to retry `"Verbindung testen"` without re-pasting if Instagram transiently throttles verification).
  - **Mode switch story transition:** On rare `meta` ↔ `session` switches, reuse existing `applyPoll` / `instagram_stories` unchanged — story IDs differ between Meta Graph and Web API, so newly synced stories briefly re-render (high-priority worker queue, bypasses night window) rather than adding cross-provider ID matching.
  - `POST /api/admin/instagram/session/test`: re-verify stored session on demand.
  - `DELETE /api/admin/instagram/session`: wipe encrypted session and set status `'disconnected'`.
- **UI (`InstagramStoriesTab.tsx`, `AdminMobileStories.tsx`, `useInstagramStoriesController.ts`):**
  - Mode selector at top of Instagram tab: **„Meta API (Offiziell)“** vs. **„Dummy-Account (Session-Cookie)“**.
  - When `providerMode === 'session'`:
    - Show **Dummy-Account Session** card: connection badge (`Verbunden` / `Abgelaufen` / `Checkpoint` / `Nicht eingerichtet`), username if known, last error, password-masked input for `sessionid` (or full Cookie-Header) with concise 3-step browser copy hint, **"Speichern & testen"**, **"Verbindung testen"**, and **"Session löschen"** buttons.
    - Show a gentle hint if `pollIntervalMinutes < 10` recommending `≥ 10 Min.` in session mode to reduce rate-limit risk.
    - Per-channel rows hide Meta OAuth connect/disconnect/token-expiry controls and show handle, enabled toggle, preset picker, and sync status/error.
  - When `providerMode === 'meta'`: preserve existing Meta OAuth UI and behavior unchanged.

---

## 6. Design Calls Made (for Partner Review)

1. **Desktop Error Banner:** Kept error banners persistent at top (unlike success `notice` toasts) and added a manual dismiss `X` button so errors aren't missed.
2. **Mobile Sort Mode Deactivation:** Dropping an active item onto the mobile sort-mode bottom drop-zone removes it from `draftOrder` and commits via `PUT /api/admin/queue` on "Fertig" (cancellable via "Abbrechen").
3. **All 7 Weekdays Selected:** Selecting all 7 days (`Mo–So`) normalizes to unrestricted (`null`) so it behaves identically to no weekday filter.
4. **Mobile Calendar Placement:** Exposed Kalender via a compact `Liste | Kalender` toggle at the top of the mobile `Beiträge` tab (keeping the bottom navigation at 5 tabs).
5. **Dummy Session Error Safety:** On `checkpoint`/`expired`, automatic polling halts completely until the admin pastes a fresh cookie, and existing downloaded stories remain playable until their normal 24 h expiry.
6. **Save-then-Verify on `PUT /api/admin/instagram/session`:** Valid cookie syntax is encrypted and saved before running `verifySession`, persisting the exact outcome (`connected`/`checkpoint`/`expired`/`error`) so transient verification errors allow clicking `"Verbindung testen"` without re-pasting.
7. **Brief Re-Render on Provider Mode Switch:** Switching `meta` ↔ `session` reuses `applyPoll` unchanged (accepting a brief high-priority re-render of currently live stories because Meta Graph IDs and Web API PKs differ).

---

## 7. Left to the Builder

- Exact Tailwind utility classes, spacing, and animations consistent with existing Admin & Upload components.
- Exact test file organization (extending existing Vitest suites under `apps/web/test/`, `apps/server/test/`, `packages/shared/test/`).
- Exact PNG/PSD generation script implementation details (`scripts/generate-templates.mjs`) as long as outputs pass pixel-dimension, layer/guide, and visual sanity checks.
- Exact wording of German helper labels where not fixed verbatim above.
