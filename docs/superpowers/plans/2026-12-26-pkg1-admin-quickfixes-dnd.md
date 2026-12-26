# Package 1: Admin Quick-Fixes & Drag-and-Drop Aktiv↔Inaktiv — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.  
> **Recommended subagent model:** Claude Sonnet (`claude-sonnet-5-6`) — self-contained frontend UI changes, zero overlap with Package 3 or Package 4.

**Goal:** Resolve the 4 admin/upload UI quick-fixes (3-bar reorder icon, remove mobile "Vergrößern" button, fix sticky desktop approval toast, remove Canva copy) and enable bidirectional drag-and-drop between **Aktiv** and **Inaktiv** on desktop plus drag-to-deactivate in mobile sort mode.

**Architecture:** All changes live in `apps/web`. Quick-fixes update existing icons, copy, and toast dispatch to reuse the global `Toaster` (`showToast`). Drag-and-drop replaces the single-list `SortableQueueList` in `AdminDashboardDesktop.tsx` with a shared dual-container `@dnd-kit/core` component (`AdminQueueDndBoard.tsx`) spanning `aktiv` and `inaktiv`, and adds a bottom droppable deactivate zone in `AdminMobileQueue.tsx` sort mode.

**Tech Stack:** React 19, TypeScript, Tailwind CSS v4, `@dnd-kit/core` + `@dnd-kit/sortable`, `iconoir-react`, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-26-videowall-improvements-design.md` (§5 Package 1)

## Global Constraints

- No new npm dependencies.
- Only `Beitrag` items with `status === 'freigegeben' && renderStatus === 'fertig'` may be dragged from **Inaktiv** into **Aktiv** (server `PUT /api/admin/queue` rejects unfinished items).
- Keep existing keyboard/button fallbacks (`ArrowUp`/`ArrowDown`, ActionMenu `"Deaktivieren"`, `"Aktivieren"` button) intact for accessibility.
- No occurrence of `"Canva"` anywhere in user-facing UI strings.
- Git commits use existing repo author if needed; run targeted Vitest commands with `--reporter=dot`.

## Review Focus

- Dragging an active item into **Inaktiv** when `notInQueue` is empty (`0` items) must still have a visible droppable target and call `handleRemoveFromQueue` / `PUT /api/admin/queue` cleanly.
- Attempting to drag an unfinished (`renderStatus !== 'fertig'`) inactive item must not start a drag or call `PUT /api/admin/queue`.
- Clicking approve (`freigeben`) twice in rapid succession on desktop must show the new auto-dismissing toast (`showToast`) without leaving any sticky banner at `top-0`.
- Desktop `error` banner must remain visible on API failure and be dismissible via its close `X` button.
- Cancelling mobile sort mode after dropping an item onto the bottom `"Hier ablegen zum Deaktivieren"` zone must restore the original active queue without calling `PUT /api/admin/queue`.

---

### Task 1: Remove Canva Mentions & Replace Reorder Icon with Three Bars (`Menu`)

**Files:**
- Modify: `apps/web/src/components/MediaLibrary.tsx`
- Modify: `apps/web/src/components/mobile/MobileMediaSheet.tsx`
- Modify: `apps/web/src/hooks/useUploadQueue.ts`
- Modify: `apps/web/src/components/admin/AdminDashboardDesktop.tsx`
- Modify: `apps/web/src/components/admin/mobile/AdminMobileQueue.tsx`
- Test: `apps/web/test/UploadPage.test.tsx`
- Test: `apps/web/test/MobileUiFixes.test.tsx`

**Interfaces:**
- Consumes: `Menu` icon from `iconoir-react`.
- Produces: Updated copy strings without `"Canva"`; 3-bar `Menu` drag handle icons on desktop and mobile sort mode.

- [ ] **Step 1: Update and add failing tests for Canva removal and 3-bar icon**

In `apps/web/test/UploadPage.test.tsx` (around line 969) and `apps/web/test/MobileUiFixes.test.tsx` (around line 345), update existing Canva-copy assertions to assert:
- The upload hint text is `"JPG, PNG, GIF oder MP4, MOV · max. 4 GB · Kein Ton auf der Wand"` and does NOT match `/canva/i`.
- PDF rejection error in `useUploadQueue` does NOT match `/canva/i` and matches `/Als PNG \(Bild\) oder MP4 \(Video\) exportieren/`.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `pnpm --filter @videowand/web test -- test/UploadPage.test.tsx test/MobileUiFixes.test.tsx --reporter=dot`  
Expected: FAIL on updated Canva assertions.

- [ ] **Step 3: Apply copy and icon changes**

1. `apps/web/src/components/MediaLibrary.tsx:335` and `apps/web/src/components/mobile/MobileMediaSheet.tsx:261`: change hint text to `'JPG, PNG, GIF oder MP4, MOV · max. 4 GB · Kein Ton auf der Wand'`.
2. `apps/web/src/hooks/useUploadQueue.ts:8`: change PDF error message to `'PDF-Dateien werden nicht unterstützt. Tipp: Als PNG (Bild) oder MP4 (Video) exportieren.'`.
3. `apps/web/src/components/admin/AdminDashboardDesktop.tsx`: replace `Drag` import/usage with `Menu` from `iconoir-react` on the reorder handle (`<Menu className="size-4" aria-hidden="true" />`).
4. `apps/web/src/components/admin/mobile/AdminMobileQueue.tsx`: replace `Drag` import/usage with `Menu` from `iconoir-react` (`<Menu className="size-5" aria-hidden="true" />`).

- [ ] **Step 4: Run tests & typecheck**

Run: `pnpm --filter @videowand/web test -- test/UploadPage.test.tsx test/MobileUiFixes.test.tsx --reporter=dot`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/MediaLibrary.tsx apps/web/src/components/mobile/MobileMediaSheet.tsx apps/web/src/hooks/useUploadQueue.ts apps/web/src/components/admin/AdminDashboardDesktop.tsx apps/web/src/components/admin/mobile/AdminMobileQueue.tsx apps/web/test/UploadPage.test.tsx apps/web/test/MobileUiFixes.test.tsx
git commit -m "fix(web): remove Canva mentions and use 3-bar icon for queue reorder"
```

---

### Task 2: Remove Mobile Admin "Vergrößern" Button & Fix Desktop Sticky Approval Toast

**Files:**
- Modify: `apps/web/src/components/admin/mobile/AdminMobileLive.tsx`
- Modify: `apps/web/src/components/admin/AdminDashboardDesktop.tsx`
- Test: `apps/web/test/AdminQuickFixes.test.tsx` (Create)

**Interfaces:**
- Consumes: `showToast` from `apps/web/src/components/ui/Toaster.tsx`, `controller.notice`, `controller.setNotice`, `controller.error`, `controller.setError` (verify/expose `setError` in `useAdminDashboardController.ts` if not already returned).
- Produces: Inline-only `LiveWallPreview` in `AdminMobileLive`; desktop `notice` routed through `showToast({ id: 'admin-desktop-notice', title: notice, durationMs: 5000 })`; dismissible desktop `error` banner.

- [ ] **Step 1: Write failing tests in `apps/web/test/AdminQuickFixes.test.tsx`**

Write tests verifying:
1. `AdminMobileLive` renders `LiveWallPreview` inline and has NO button with accessible name `/vergrößern/i` and NO `"Vergrößern"` text.
2. When `controller.notice` is set to `'„Demo“ freigegeben.'` on `AdminDashboardDesktop`, `showToast` is triggered (toast visible in `Toaster` with close button and auto-dismiss timer), `setNotice(null)` is called, and no sticky `role="status"` banner remains rendered inside the desktop scroll area.
3. Repeated approval notices fire `showToast` again cleanly without leaving any stuck banner.
4. When `controller.error` is set on `AdminDashboardDesktop`, the error banner renders with a dismiss `X` button (`aria-label="Fehlermeldung schließen"`) that clears `error`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @videowand/web test -- test/AdminQuickFixes.test.tsx --reporter=dot`  
Expected: FAIL.

- [ ] **Step 3: Implement changes in `AdminMobileLive.tsx` and `AdminDashboardDesktop.tsx`**

1. In `apps/web/src/components/admin/mobile/AdminMobileLive.tsx`:
   - Remove `previewOpen` state, `Eye` import (if unused), `<button onClick={() => setPreviewOpen(true)} ...>` wrapper, `"Vergrößern"` overlay pill, and the `MobileBottomSheet` for `Live-Vorschau`.
   - Render `<LiveWallPreview previewKey={controller.refreshKey} />` directly inline in the preview frame container.
2. In `apps/web/src/hooks/useAdminDashboardController.ts`: ensure `setError` is returned alongside `setNotice` if not already exposed.
3. In `apps/web/src/components/admin/AdminDashboardDesktop.tsx`:
   - Import `showToast` from `../ui/Toaster` and `Xmark` from `iconoir-react`.
   - Add `useEffect` matching `AdminMobileShell.tsx`: when `notice` is truthy, call `showToast({ id: 'admin-desktop-notice', title: notice, durationMs: 5000 })` and `setNotice(null)`.
   - Remove the `notice` block from the `sticky top-0 z-20` container; render only `error` with a close `<button type="button" aria-label="Fehlermeldung schließen" onClick={() => setError(null)}><Xmark ... /></button>`.

- [ ] **Step 4: Run tests**

Run: `pnpm --filter @videowand/web test -- test/AdminQuickFixes.test.tsx --reporter=dot`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/admin/mobile/AdminMobileLive.tsx apps/web/src/components/admin/AdminDashboardDesktop.tsx apps/web/src/hooks/useAdminDashboardController.ts apps/web/test/AdminQuickFixes.test.tsx
git commit -m "fix(admin): remove mobile preview zoom button and route desktop notices through Toaster"
```

---

### Task 3: Bidirectional Drag-and-Drop Aktiv ↔ Inaktiv (Desktop & Mobile Sort Mode)

**Files:**
- Create: `apps/web/src/components/admin/AdminQueueDndBoard.tsx`
- Modify: `apps/web/src/components/admin/AdminDashboardDesktop.tsx`
- Modify: `apps/web/src/components/admin/SortableQueueList.tsx`
- Modify: `apps/web/src/components/admin/mobile/AdminMobileQueue.tsx`
- Modify: `apps/web/src/hooks/useAdminDashboardController.ts` (if helper `handleReorderIds` needs to accept inserting an inactive ID at a given index — verify it already calls `putQueue(ids)`)
- Test: `apps/web/test/AdminQueueDnd.test.tsx` (Create)

**Interfaces:**
- Consumes: `@dnd-kit/core` (`DndContext`, `DragOverlay`, `useDroppable`, `closestCorners`/`pointerWithin`), `@dnd-kit/sortable` (`SortableContext`, `useSortable`, `arrayMove`), `DragHandleProps` from `SortableQueueList.tsx`, `Menu` icon from `iconoir-react`.
- Produces:
  - `AdminQueueDndBoard` component accepting `activeIds: string[]`, `inactiveIds: string[]`, `canActivate: (id: string) => boolean`, `sensors`, `onReorderActive: (ids: string[]) => void`, `onDeactivate: (id: string) => void`, `onActivateAt: (id: string, targetIndex: number) => void`, `onDraggingChange?: (dragging: boolean) => void`, `renderActiveItem`, `renderInactiveItem`, `getLabel`.
  - Pure helper `resolveQueueDrop(args: { activeId: string; overId: string | null; activeIds: string[]; inactiveIds: string[]; canActivate: (id: string) => boolean }): { type: 'noop' } | { type: 'reorder'; orderedIds: string[] } | { type: 'deactivate'; id: string } | { type: 'activate'; id: string; orderedIds: string[] }` exported for direct unit testing.
  - Optional `deactivateZoneLabel?: string` and `onDeactivateDrop?: (id: string) => void` props on `SortableQueueList` for mobile sort mode's bottom deactivate drop zone.

- [ ] **Step 1: Write failing tests in `apps/web/test/AdminQueueDnd.test.tsx`**

Test `resolveQueueDrop` and component behavior:
1. Active item dropped onto another active item → `{ type: 'reorder', orderedIds }`.
2. Active item dropped onto `'inaktiv-dropzone'` or any inactive item ID → `{ type: 'deactivate', id }`.
3. Eligible (`canActivate(id) === true`) inactive item dropped onto `'aktiv-dropzone'` → `{ type: 'activate', id, orderedIds: [...activeIds, id] }`.
4. Eligible inactive item dropped onto specific active item at index `1` → `{ type: 'activate', id, orderedIds }` with `id` inserted at index `1`.
5. Ineligible (`canActivate(id) === false`, i.e. `renderStatus !== 'fertig'`) inactive item → `{ type: 'noop' }` and rendered without an active drag handle.
6. Rendering `AdminQueueDndBoard` with empty `inactiveIds: []` renders the `"Hier ablegen zum Deaktivieren"` drop zone while dragging an active item.
7. Mobile sort mode in `AdminMobileQueue`: dropping an item onto the deactivate zone removes it from `draftOrder` without calling `PUT /api/admin/queue` until `"Fertig"` is clicked; clicking `"Abbrechen"` restores original order without API call.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @videowand/web test -- test/AdminQueueDnd.test.tsx --reporter=dot`  
Expected: FAIL (`AdminQueueDndBoard` / `resolveQueueDrop` not found).

- [ ] **Step 3: Implement `AdminQueueDndBoard.tsx`, desktop integration, and mobile sort deactivate zone**

1. Create `apps/web/src/components/admin/AdminQueueDndBoard.tsx`:
   - Export `AKTIV_DROP_ID = 'aktiv-dropzone'`, `INAKTIV_DROP_ID = 'inaktiv-dropzone'`, and pure `resolveQueueDrop(...)`.
   - Mount single `DndContext` with collision detection combining `pointerWithin` fallback to `closestCorners` so dropping onto an empty `inaktiv-dropzone` container registers reliably.
   - `Aktiv` container: `useDroppable({ id: AKTIV_DROP_ID })` + `SortableContext` over `activeIds`.
   - `Inaktiv` container: `useDroppable({ id: INAKTIV_DROP_ID })`; always mounted when `inactiveIds.length > 0` OR when `activeDragSource === 'aktiv'` (showing dashed empty drop target `"Hier ablegen zum Deaktivieren"`). Each inactive item uses `useDraggable({ id, disabled: !canActivate(id) })` so only `renderStatus === 'fertig'` items can be dragged into Aktiv.
   - Shared `<DragOverlay>` portal showing the lifted row.
2. Wire `AdminQueueDndBoard` into `apps/web/src/components/admin/AdminDashboardDesktop.tsx`:
   - Replace separate `SortableQueueList` + plain `Inaktiv` `<ul>` with `AdminQueueDndBoard`.
   - `canActivate={(id) => notInQueueById.get(id)?.renderStatus === 'fertig'}`.
   - `onDeactivate={handleRemoveFromQueue}`.
   - `onActivateAt={(_, orderedIds) => void handleReorderIds(orderedIds)}` (or call `putQueue(orderedIds)` via controller so inserting at index works in a single atomic `PUT /api/admin/queue`!).
   - Render 3-bar `Menu` handle on eligible inactive items (`renderStatus === 'fertig'`); show a subtle placeholder/disabled state on non-finished inactive items.
3. Update `apps/web/src/components/admin/SortableQueueList.tsx` + `apps/web/src/components/admin/mobile/AdminMobileQueue.tsx`:
   - Add optional `deactivateZoneLabel` / `onDeactivateDrop` to `SortableQueueList` rendering a `useDroppable({ id: '__deactivate__' })` drop zone below the list when an item is dragged.
   - In `AdminMobileQueue.tsx` sort mode, pass `deactivateZoneLabel="Hier ablegen zum Deaktivieren"` and `onDeactivateDrop={(id) => setDraftOrder((prev) => prev.filter((x) => x !== id))}`. Show a subtle count badge if items were staged for deactivation; commit via `onReorderIds(draftOrder)` on `"Fertig"`, revert on `"Abbrechen"`.

- [ ] **Step 4: Run all Package 1 tests and web typecheck**

Run: `pnpm --filter @videowand/web test -- test/AdminQueueDnd.test.tsx test/AdminQuickFixes.test.tsx test/UploadPage.test.tsx test/MobileUiFixes.test.tsx --reporter=dot; pnpm --filter @videowand/web typecheck`  
Expected: PASS and 0 TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/admin/AdminQueueDndBoard.tsx apps/web/src/components/admin/AdminDashboardDesktop.tsx apps/web/src/components/admin/SortableQueueList.tsx apps/web/src/components/admin/mobile/AdminMobileQueue.tsx apps/web/src/hooks/useAdminDashboardController.ts apps/web/test/AdminQueueDnd.test.tsx
git commit -m "feat(admin): support drag-and-drop between active and inactive queues"
```
