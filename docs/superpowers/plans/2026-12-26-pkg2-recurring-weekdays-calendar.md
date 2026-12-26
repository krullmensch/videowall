# Package 2: Recurring Weekday Schedules & Admin Calendar View — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.  
> **Recommended subagent split:** Claude Opus (`claude-opus-5-6`) for Tasks 1–2 (Shared/DB/Server API/Playlist), Claude Sonnet (`claude-sonnet-5-6`) for Tasks 3–4 (Admin Weekday UI & Calendar View). Run in Wave 2 after Package 1 merges so `AdminDashboardDesktop.tsx` has zero merge conflicts.

**Goal:** Enable admin-only recurring weekday scheduling (`Mo–So`, combinable with `abspielVon`/`abspielBis`), enforce it in server playlist generation and play-now validation, and provide a simple monthly **Kalender** view in the Admin UI (Desktop tab + Mobile `Liste | Kalender` toggle).

**Architecture:** Extend `packages/shared/src/dateRange.ts` and `Beitrag` with `abspielWochentage?: number[]` (ISO weekdays `1..7`) and a unified `isScheduledForDate()` predicate. Add nullable `abspiel_wochentage TEXT` to `beitraege` in SQLite, wire it into admin-only routes (`PATCH /api/admin/beitraege/:id`, `POST /api/admin/beitraege/:id/freigeben`), and switch `GET /api/device/playlist` and `POST /api/admin/queue/play-now` to `isScheduledForDate()`. Build reusable `WeekdayPicker` and `AdminCalendarView` components in `apps/web` without external calendar libraries.

**Tech Stack:** TypeScript monorepo (`@videowand/shared`, `@videowand/server` Fastify + SQLite, `@videowand/web` React 19 + Tailwind v4), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-26-videowall-improvements-design.md` (§5 Package 2)

## Global Constraints

- Weekday scheduling is **admin-only** — public upload, draft, and status pages/endpoints MUST NOT accept or display weekday fields.
- `abspielWochentage` uses ISO weekday integers `1 = Mo .. 7 = So`. Selecting all 7 days `[1,2,3,4,5,6,7]` or empty `[]` normalizes to `null` (unrestricted).
- Weekday evaluation uses UTC date-component math on `YYYY-MM-DD` (never local DST-sensitive `new Date(iso)` parsing) paired with server `localIsoDate(ctx.now())`.
- Queued Beiträge on non-matching weekdays go to `keepMediaIds` (never orphan-deleted by the worker).
- No external calendar libraries.
- Always run `pnpm --filter @videowand/shared build` after modifying `packages/shared`.

## Review Focus

- DST transition days (e.g. `2026-03-29` Sunday / `2026-10-25` Sunday in `Europe/Berlin`) must resolve to the exact ISO weekday (`7`) with zero off-by-one shift.
- Public `POST /api/beitraege` and `PATCH /api/beitraege/:id` must ignore/reject `abspielWochentage` so submitters cannot set recurring schedules.
- A Beitrag active on Mondays (`[1]`) inside a valid date range checked on a Wednesday must report status `'pausiert_wochentag'` (not `'abgelaufen'`), be excluded from `activeQueueIds` and `playableItems`, and remain in `keepMediaIds`.
- Calendar month grid must correctly handle months starting on Sunday (6-row grid, Monday-first padding) and leap-year February.
- Toggling `"Dauerläufer anzeigen"` off (default) must hide posts with neither `abspielVon`, `abspielBis`, nor `abspielWochentage`, while still displaying posts that have only `abspielWochentage` set (no date range).

---

### Task 1: Shared Weekday Types, Normalization & Date-Matching Helpers

**Files:**
- Modify: `packages/shared/src/types.ts`
- Modify: `packages/shared/src/dateRange.ts`
- Modify: `packages/shared/src/index.ts` (verify re-exports from `dateRange.ts`)
- Test: `packages/shared/test/dateRange.test.ts` (Modify or Create)

**Interfaces:**
- Consumes: `isWithinAbspielzeitraum`, `isValidIsoDate`, `localIsoDate` in `packages/shared/src/dateRange.ts`.
- Produces:
  - `Beitrag.abspielWochentage?: number[]` in `packages/shared/src/types.ts`.
  - `INVALID_ABSPIELWOCHENTAGE_ERROR: string`
  - `type NormalizeAbspielWochentageResult = { ok: true; value: number[] | null } | { ok: false; error: string }`
  - `normalizeAbspielWochentage(value: unknown): NormalizeAbspielWochentageResult`
  - `isoWeekdayOf(isoDate: string): number` (`1..7`, Mon..Sun)
  - `isScheduledForDate(von?: string | null, bis?: string | null, wochentage?: readonly number[] | null, isoDate?: string): boolean`
  - `formatAbspielWochentage(wochentage?: readonly number[] | null): string | null`
  - `nextScheduledDate(von?: string | null, bis?: string | null, wochentage?: readonly number[] | null, afterIsoDate?: string): string | null`

- [ ] **Step 1: Write failing unit tests in `packages/shared/test/dateRange.test.ts`**

Test:
1. `normalizeAbspielWochentage`: `null` → `null`, `[]` → `null`, `[1,2,3,4,5,6,7]` → `null`, `[5, 1, 3, 1]` → `[1, 3, 5]`, `[0]`, `[8]`, `['1']`, `[1.5]`, `'Mo'` → `{ ok: false, error: INVALID_ABSPIELWOCHENTAGE_ERROR }`.
2. `isoWeekdayOf`: `'2026-03-29'` (DST spring forward Sunday) → `7`, `'2026-10-25'` (DST fall back Sunday) → `7`, `'2026-12-28'` (Monday) → `1`, `'2026-12-26'` (Saturday) → `6`.
3. `isScheduledForDate`: combines `von..bis` AND `wochentage`; returns `true` when `wochentage` is `null`/`undefined` and inside range; `false` when inside range but weekday excluded; `false` when weekday matches but outside `von..bis`.
4. `formatAbspielWochentage`: `[1,2,3,4,5]` → `'Mo–Fr'`, `[6,7]` → `'Sa–So'`, `[1,3,5]` → `'Mo, Mi, Fr'`, `null`/`[]` → `null`.
5. `nextScheduledDate`: finds next matching date within 7 days respecting `von` and `bis`, returns `null` if past `bis`.

- [ ] **Step 2: Run shared tests to verify they fail**

Run: `pnpm --filter @videowand/shared test -- test/dateRange.test.ts --reporter=dot`  
Expected: FAIL (exports not defined).

- [ ] **Step 3: Implement types and helpers in `packages/shared`**

1. Add `abspielWochentage?: number[];` to `Beitrag` in `packages/shared/src/types.ts`.
2. Implement `normalizeAbspielWochentage`, `isoWeekdayOf` (using `new Date(Date.UTC(y, m - 1, d)).getUTCDay()`, mapping `0 → 7`), `isScheduledForDate`, `formatAbspielWochentage`, and `nextScheduledDate` in `packages/shared/src/dateRange.ts`.
3. Ensure `packages/shared/src/index.ts` exports all new symbols.

- [ ] **Step 4: Run shared tests and build `@videowand/shared`**

Run: `pnpm --filter @videowand/shared test -- test/dateRange.test.ts --reporter=dot; pnpm --filter @videowand/shared build`  
Expected: PASS and clean build.

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/types.ts packages/shared/src/dateRange.ts packages/shared/src/index.ts packages/shared/test/dateRange.test.ts
git commit -m "feat(shared): add recurring weekday schedule types and date evaluation helpers"
```

---

### Task 2: Database Column, Admin-Only API Validation, and Playlist / Play-Now Filtering

**Files:**
- Modify: `apps/server/src/db/schema.ts`
- Modify: `apps/server/src/db/beitraegeRepo.ts`
- Modify: `apps/server/src/routes/adminBeitraege.ts`
- Modify: `apps/server/src/routes/adminQueue.ts`
- Modify: `apps/server/src/routes/device.ts`
- Test: `apps/server/test/abspielWochentage.test.ts` (Create)

**Interfaces:**
- Consumes: `normalizeAbspielWochentage`, `isScheduledForDate` from `@videowand/shared`.
- Produces:
  - SQLite column `beitraege.abspiel_wochentage TEXT` (JSON array or `NULL`).
  - `DraftPatch.abspielWochentage?: number[] | null` in `BeitraegeRepo.updateDraft`.
  - `PATCH /api/admin/beitraege/:id` and `POST /api/admin/beitraege/:id/freigeben` accepting optional `abspielWochentage: number[] | null`.
  - `GET /api/device/playlist` partitioning queued items via `isScheduledForDate`.
  - `POST /api/admin/queue/play-now` rejecting (`409`) when `isScheduledForDate` is false for today.

- [ ] **Step 1: Write failing server integration tests in `apps/server/test/abspielWochentage.test.ts`**

Using the existing Fastify test harness pattern (`apps/server/test/`), test:
1. `PATCH /api/admin/beitraege/:id` persists `abspielWochentage: [1, 3]` and bumps playlist revision when queued; rejects invalid values (`[0]`, `[8]`, `'Mo'`) with `400`; normalizes `[1,2,3,4,5,6,7]` and `[]` to `undefined`/cleared.
2. `POST /api/admin/beitraege/:id/freigeben` accepts `abspielWochentage` alongside `abspielVon`/`abspielBis`.
3. Public `POST /api/beitraege` and `PATCH /api/beitraege/:id` do NOT persist `abspielWochentage` even if sent in request body.
4. `GET /api/device/playlist` with fixed `now` on a Monday (`2026-12-28`) includes a queued Beitrag with `abspielWochentage: [1, 3]` in `items`, and on a Tuesday (`2026-12-29`) excludes it from `items` while keeping its ID in `keepMediaIds`.
5. `POST /api/admin/queue/play-now` returns `409` on a non-matching weekday and `200` on a matching weekday.

- [ ] **Step 2: Run server test to verify it fails**

Run: `pnpm --filter @videowand/server test -- test/abspielWochentage.test.ts --reporter=dot`  
Expected: FAIL.

- [ ] **Step 3: Implement DB, repo, and route updates**

1. `apps/server/src/db/schema.ts`: add `abspiel_wochentage TEXT` to `CREATE TABLE IF NOT EXISTS beitraege` and `ensureColumn(db, 'beitraege', 'abspiel_wochentage', 'TEXT')`.
2. `apps/server/src/db/beitraegeRepo.ts`:
   - Add `abspiel_wochentage: string | null` to `BeitragRow`, map in `mapBeitrag` (parse JSON array when non-null).
   - Add `abspielWochentage?: number[] | null` to `DraftPatch` and serialize to `JSON.stringify(val)` (or `null`) in `updateDraft`.
3. `apps/server/src/routes/adminBeitraege.ts`:
   - Extend `parseAbspielPatch` (and `freigeben` body check) to normalize `abspielWochentage` when `!== undefined`.
   - Bump `ctx.queue.bumpRevision()` in `PATCH /api/admin/beitraege/:id` when `abspielWochentage` changed as well as `abspielVon`/`abspielBis`.
4. `apps/server/src/routes/device.ts` (`GET /api/device/playlist`) and `apps/server/src/routes/adminQueue.ts` (`POST /api/admin/queue/play-now`): replace `isWithinAbspielzeitraum(b.abspielVon, b.abspielBis, todayIso)` with `isScheduledForDate(b.abspielVon, b.abspielBis, b.abspielWochentage, todayIso)`.

- [ ] **Step 4: Run server tests and typecheck**

Run: `pnpm --filter @videowand/server test -- test/abspielWochentage.test.ts --reporter=dot; pnpm --filter @videowand/server typecheck`  
Expected: PASS and 0 errors.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/db/schema.ts apps/server/src/db/beitraegeRepo.ts apps/server/src/routes/adminBeitraege.ts apps/server/src/routes/adminQueue.ts apps/server/src/routes/device.ts apps/server/test/abspielWochentage.test.ts
git commit -m "feat(server): support admin-only recurring weekday schedules in DB, API and playlist"
```

---

### Task 3: Admin UI Weekday Picker & Status Badges (Desktop + Mobile)

**Files:**
- Create: `apps/web/src/components/admin/WeekdayPicker.tsx`
- Modify: `apps/web/src/lib/api.ts` (update `adminUpdateBeitrag` and `freigeben` payloads with `abspielWochentage?: number[] | null`)
- Modify: `apps/web/src/lib/adminFormat.ts` (update `abspielStatus` & `abspielBadgeText` for `'pausiert_wochentag'` and weekday summary formatting)
- Modify: `apps/web/src/hooks/useAdminDashboardController.ts` (extend `handleApprove` & `handleSaveBeitragDates` to pass `abspielWochentage`)
- Modify: `apps/web/src/components/admin/AdminDashboardDesktop.tsx`
- Modify: `apps/web/src/components/admin/mobile/AdminMobileSheets.tsx`
- Modify: `apps/web/src/components/admin/mobile/AdminMobileInbox.tsx` (if approval sheet passes dates)
- Test: `apps/web/test/WeekdayPicker.test.tsx` (Create)

**Interfaces:**
- Consumes: `isScheduledForDate`, `formatAbspielWochentage`, `nextScheduledDate` from `@videowand/shared`.
- Produces:
  - `WeekdayPicker({ value, onChange, disabled }: { value: number[] | null; onChange: (next: number[] | null) => void; disabled?: boolean })`
  - `AbspielStatus = 'aktiv' | 'geplant' | 'pausiert_wochentag' | 'abgelaufen'` in `apps/web/src/lib/adminFormat.ts`.

- [ ] **Step 1: Write failing tests in `apps/web/test/WeekdayPicker.test.tsx`**

Test:
1. `WeekdayPicker` renders 7 toggle buttons (`Mo`–`So`) with `aria-pressed`; clicking `Mo` and `Mi` emits `[1, 3]`; selecting all 7 emits `null`; clicking quick preset `"Mo–Fr"` emits `[1, 2, 3, 4, 5]`, `"Jeden Tag"` emits `null`.
2. `abspielStatus` returns `'pausiert_wochentag'` when today is inside `von..bis` (or open) on a Wednesday and `abspielWochentage` is `[1, 5]`; `abspielBadgeText` returns `'Heute pausiert (Mo, Fr)'` (not `'Zeitraum abgelaufen'`).
3. `playableItems` excludes `'pausiert_wochentag'`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @videowand/web test -- test/WeekdayPicker.test.tsx --reporter=dot`  
Expected: FAIL.

- [ ] **Step 3: Implement `WeekdayPicker`, `adminFormat.ts` updates, and wire Desktop + Mobile editors**

1. Create `apps/web/src/components/admin/WeekdayPicker.tsx` with 7 accessible toggle chips (`Mo`, `Di`, `Mi`, `Do`, `Fr`, `Sa`, `So`) and compact reset/preset buttons (`Jeden Tag`, `Mo–Fr`).
2. Update `apps/web/src/lib/api.ts`, `apps/web/src/lib/adminFormat.ts`, and `apps/web/src/hooks/useAdminDashboardController.ts` so approval and schedule-save accept `abspielWochentage?: number[] | null`.
3. Render `WeekdayPicker` alongside `DateRangePicker` in desktop `Eingang` approval panel, desktop `Beiträge` date-edit popover/panel, and mobile `AdminDateRangeSheet` / approval flow; display formatted weekday summary alongside `Abspielzeitraum`.
4. Verify zero references to `WeekdayPicker` exist in `UploadPage.tsx`, `MobileSubmitSheet.tsx`, or `StatusPage.tsx`.

- [ ] **Step 4: Run tests**

Run: `pnpm --filter @videowand/web test -- test/WeekdayPicker.test.tsx --reporter=dot`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/admin/WeekdayPicker.tsx apps/web/src/lib/api.ts apps/web/src/lib/adminFormat.ts apps/web/src/hooks/useAdminDashboardController.ts apps/web/src/components/admin/AdminDashboardDesktop.tsx apps/web/src/components/admin/mobile/AdminMobileSheets.tsx apps/web/src/components/admin/mobile/AdminMobileInbox.tsx apps/web/test/WeekdayPicker.test.tsx
git commit -m "feat(admin): add weekday recurrence picker and paused-weekday status badges"
```

---

### Task 4: Simple Admin Calendar View (Desktop Tab + Mobile Beiträge Switch)

**Files:**
- Create: `apps/web/src/components/admin/AdminCalendarView.tsx`
- Modify: `apps/web/src/lib/adminFormat.ts` (add `'kalender'` to `Tab` union)
- Modify: `apps/web/src/components/admin/AdminDashboardDesktop.tsx` (add `"Kalender"` sidebar nav item & render `AdminCalendarView`)
- Modify: `apps/web/src/components/admin/mobile/AdminMobileQueue.tsx` (add compact `Liste | Kalender` segmented toggle at top of Beiträge tab)
- Test: `apps/web/test/AdminCalendarView.test.tsx` (Create)

**Interfaces:**
- Consumes: `isScheduledForDate`, `formatAbspielzeitraum`, `formatAbspielWochentage`, `localIsoDate` from `@videowand/shared`; `WeekdayPicker` and `DateRangePicker` / `onEditSchedule(beitrag)`.
- Produces:
  - `buildMonthGrid(year: number, monthIndex0: number): Array<{ iso: string; day: number; inCurrentMonth: boolean }>` (pure helper, Monday-first 35 or 42 cells).
  - `AdminCalendarView` component accepting `activeBeitraege: Beitrag[]`, `inactiveBeitraege: Beitrag[]`, `initialDate?: Date`, `onEditSchedule: (beitrag: Beitrag) => void`.

- [ ] **Step 1: Write failing tests in `apps/web/test/AdminCalendarView.test.tsx`**

Test:
1. `buildMonthGrid(2026, 10)` (November 2026, starts on Sunday) produces a Monday-first 42-cell grid starting `2026-10-26`; `buildMonthGrid(2028, 1)` (leap February 2028) includes `2028-02-29`.
2. `AdminCalendarView` renders scheduled Beiträge (date-range and weekday-only recurring) on matching days and hides unscheduled evergreen posts by default.
3. Checking `"Dauerläufer anzeigen"` reveals unscheduled active posts across the month.
4. Navigating `<` / `>` / `Heute` switches months and recalculates day entries.
5. Clicking a day cell opens the day detail panel listing all Beiträge for that date with Aktiv/Inaktiv status and a `"Zeitraum bearbeiten"` button invoking `onEditSchedule(beitrag)`.
6. Overflow: when >3 Beiträge match a single day, shows 3 pills + `"+N weitere"` and clicking the day lists all of them in the detail panel.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @videowand/web test -- test/AdminCalendarView.test.tsx --reporter=dot`  
Expected: FAIL.

- [ ] **Step 3: Implement `AdminCalendarView.tsx` and wire Desktop + Mobile navigation**

1. Create `apps/web/src/components/admin/AdminCalendarView.tsx`:
   - Export `buildMonthGrid(year, monthIndex0)`.
   - Month navigation bar (`<`, German month+year via `Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric' })`, `Heute`, `>`) + `"Dauerläufer anzeigen"` toggle (default `false`).
   - 7-column responsive grid (`Mo`–`So`), highlighting today, compact pills distinguishing Aktiv (emerald/sky) vs Inaktiv (zinc) and repeat indicator for `abspielWochentage`, max 3 pills per cell + `"+N weitere"`.
   - Selected-day detail panel below (or side drawer on wide desktop) listing all Beiträge for that day with schedule text and `"Zeitraum bearbeiten"` button wired to `setEditingDateItem(b)` (which opens the existing schedule editor + `WeekdayPicker`).
2. Add `'kalender'` tab to `apps/web/src/lib/adminFormat.ts` and Desktop sidebar in `apps/web/src/components/admin/AdminDashboardDesktop.tsx`.
3. In `apps/web/src/components/admin/mobile/AdminMobileQueue.tsx`, add a compact `Liste | Kalender` toggle header (hidden during sort mode) rendering `AdminCalendarView` when `Kalender` is active.

- [ ] **Step 4: Run Package 2 tests and workspace typecheck**

Run: `pnpm --filter @videowand/web test -- test/AdminCalendarView.test.tsx test/WeekdayPicker.test.tsx --reporter=dot; pnpm -r typecheck`  
Expected: PASS and 0 errors.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/admin/AdminCalendarView.tsx apps/web/src/lib/adminFormat.ts apps/web/src/components/admin/AdminDashboardDesktop.tsx apps/web/src/components/admin/mobile/AdminMobileQueue.tsx apps/web/test/AdminCalendarView.test.tsx
git commit -m "feat(admin): add simple monthly calendar view for scheduled and recurring posts"
```
