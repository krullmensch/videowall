# Task 4 Report: Undo/redo history in studio controller

## What I implemented

**New hook** `apps/web/src/hooks/useTimelineHistory.ts` (reusable, value-agnostic `T extends object`):
- `useTimelineHistory(value, setCurrent)` with `past: T[]` / `future: T[]` kept in refs plus a `historyVersion` state bump so `canUndo`/`canRedo` are reactive without copying arrays on render.
- `record()` — called by the user-edit setter *before* each set. Resolves the previous value from `valueRef` (a ref mirroring the current timeline, so updater-function edits are recorded correctly). Coalescing: sliding window — the call is compared to the *previous* `setTimeline` call (not the last push); within `TIMELINE_HISTORY_COALESCE_MS = 400` ms no new entry is pushed. Any edit also empties `future`. Cap: `TIMELINE_HISTORY_LIMIT = 50` (oldest entries dropped).
- `undo()` / `redo()` — swap current value onto the opposite stack, apply via `setCurrent` (the controller's raw setter), reset the coalescing anchor, and return `boolean` (false when there was nothing to restore, so the controller does not spuriously mark dirty).
- `clear()` — empties both stacks and the coalescing anchor (hydrate, server refresh, prune, explicit save, reset).
- Cleanup effect clears refs on unmount.

**Controller** `apps/web/src/hooks/useStudioController.ts`:
- `const timelineHistory = useTimelineHistory(timeline, setTimelineRaw)` — timeline stays in the controller's `useState`.
- `setTimeline` (user edits) now calls `recordTimelineEdit()` before `setTimelineRaw(next)` + `markDirty()`.
- New exposed `undo` / `redo` call the hook and call `markDirty()` when a restore actually happened (autosave runs).
- Return object gains `undo, redo, canUndo, canRedo` → `StudioController` type (derived via `ReturnType`) picks them up automatically.
- All system-side `setTimelineRaw` paths now call `clearTimelineHistory()`:
  - `hydrate` (~line 229, also covers `reloadFromServer`)
  - `deleteAssetWithPrune` prune (~544) and the `restore()` rollback path (~548) — undo must not resurrect clips pointing at deleted assets (review focus #3)
  - `saveDraft` server-refresh (~607)
  - `resetLocalState` (~708, via `startFreshDraft`/`resetDraft`)
  - Callback dependency arrays updated accordingly.

**Test** `apps/web/test/useTimelineHistory.test.tsx` (7 tests, `renderHook` + `vi.useFakeTimers` + `vi.setSystemTime`, `advanceTimersByTime` for the 400 ms window):
- Harness mirroring the controller pattern (`history.record()` → `setValue(next)`, incl. updater functions): spaced edits (500 ms) → 3 undos back to initial, `canUndo` false, redo restores, new edit after undo clears redo (even inside the coalescing window); 5 edits 100 ms apart → one undo back to initial; 60 spaced edits → exactly 50 undos, oldest surviving state is clip 10, redo restores clip 11; updater functions record the pre-update value; `clear()` drops past + future and re-arms recording.
- Controller-level: user edits via `setTimeline` are undoable, `undo`/`redo` flip `isDirty` (markDirty → autosave), `reloadFromServer` (hydrate path) clears the history, `startFreshDraft` (reset path) clears it.

## TDD Evidence

**RED** — `pnpm --filter @videowand/web exec vitest run test/useTimelineHistory.test.tsx --reporter=dot` before implementation:
```
const __vi_import_4__ = await import('../src/hooks/useTimelineHistory')
    |                                       ^
 Test Files  1 failed (1)
      Tests  no tests
```
Expected: the test imports `useTimelineHistory` (does not exist yet) and asserts `controller.undo/canUndo/redo/canRedo` which the controller did not expose yet.

**GREEN** — same command after implementation:
```
 ✓ test/useTimelineHistory.test.tsx (7 tests) 21ms
 Test Files  1 passed (1)
      Tests  7 passed (7)
```

## Verification
- `pnpm --filter @videowand/web exec vitest run test/useTimelineHistory.test.tsx --reporter=dot` → 7/7 passing.
- `pnpm --filter @videowand/web exec vitest run test/MobileStudio.test.tsx --reporter=dot` → 22/22 passing.
- `pnpm --filter @videowand/web typecheck` → clean (tsc --noEmit, no output).
- Full web suite `pnpm --filter @videowand/web test` → 23 files, 289/289 passing.
- Test output pristine except a pre-existing Node 26 `ExperimentalWarning: localStorage is not available…` from jsdom (present in other test files too; handled by `test/setup.ts`, not caused by this change).

## Files changed
- `apps/web/src/hooks/useTimelineHistory.ts` (new)
- `apps/web/src/hooks/useStudioController.ts`
- `apps/web/test/useTimelineHistory.test.tsx` (new)

## Self-review findings
- First implementation used a push-anchored coalescing window; the 100 ms test caught it (5 rapid edits need a sliding window comparing consecutive calls). Fixed in `record()`.
- My own initial expectation in the cap test was wrong twice (redo after 50 undos restores clip 11, the oldest dropped-forward state — not clip 60/11 confusion); corrected with a comment.
- `undo`/`redo` return a boolean so `markDirty()` is skipped when there is nothing to restore (avoids a spurious autosave when the UI calls undo at `canUndo === false`).
- Existing "Rückgängig" scene-level undo in MobileStudio is a separate mechanism and untouched; the 22/22 MobileStudio tests confirm no regression.
- Pre-existing unstaged change in `.superpowers/.../task-1-report.md` was not committed (not part of this task).

## Concerns
None blocking.
