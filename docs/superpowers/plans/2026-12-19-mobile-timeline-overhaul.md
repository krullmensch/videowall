# Mobile Timeline Overhaul Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the scene-based mobile editor with a free three-track touch timeline (tracks 1·2·3 + wall block) with filmstrip thumbnails, add undo/redo, continuous preview looping, and fix squashed portrait photos.

**Architecture:** Mobile drops the scene layer (`lib/mobileScenes.ts`) and edits the shared `Timeline` directly, like the desktop editor. Pure timeline operations (placement, snapping, drop resolution, image trim, video loops) live in a new `apps/web/src/lib/timelineOps.ts` used by mobile and desktop. The server generates filmstrip sprites with ffmpeg; one `ClipFilmstrip` component renders them in both timelines. Undo/redo lives in the studio controller so both UIs share it.

**Tech Stack:** React 19, TypeScript, Tailwind 4, vitest + Testing Library (web), Fastify + ffmpeg/ffprobe 9.x (server), pnpm workspace (`@videowand/shared`).

**Spec:** `docs/superpowers/specs/2026-12-19-mobile-timeline-overhaul-design.md`

## Global Constraints

- Timeline schema stays `version: 1`; `Clip` gets **no** new fields (loops are derived from `dauer`).
- Overlap rule = existing `clipsOverlap`/`domainsCollide` from `packages/shared/src/timeline.ts` (`'alle'` collides with 1, 2, 3).
- Track labels in all timelines: `1`, `2`, `3` (never `M1`/`Monitor 1` in the timeline UI). Wall clips span all three tracks.
- UI copy: German. "Szene"/"Szenen" → "Clip"/"Clips" everywhere in the mobile UI and the mobile tutorial.
- Video clip length on mobile = `N × videoLoopCycleDuration(clip, asset)`, N integer ≥ 1. Displayed loops = `dauer / cycle`, rounded to 1 decimal, German comma (`× 1,4`).
- Desktop keeps free video duration and its existing drag-trim behaviour (incl. left-trim shifting `inPunkt`); only the "Start im Video" number field disappears.
- Images: freely trimmable, min duration `MIN_DAUER = 0.1` s, default image duration on mobile `10` s.
- Snap tolerance: `10` CSS px converted to seconds at current zoom.
- Undo history: max `50` entries; edits within `400` ms coalesce into one entry.
- Filmstrip sprite: frame height `96` px, frames = `min(60, max(1, ceil(dauer)))`, single horizontal JPEG row.
- Portrait asset: `hoehe / breite >= 1.2`.
- Preview loops the whole timeline by default (mobile + desktop). No loop toggle UI in this plan.
- iOS Safari is the primary target: no long-press interactions; only a *selected* clip is draggable.
- Existing submitted/rendered Beiträge are not re-rendered.
- Run web tests with `pnpm --filter @videowand/web exec vitest run <file> --reporter=dot`; server `pnpm --filter @videowand/server exec vitest run <file> --reporter=dot`; shared `pnpm --filter @videowand/shared exec vitest run <file> --reporter=dot`.

## Model Routing (user preference)

Default implementer: local Qwen model via `delegate_task` (check `orchestrator_capabilities` first; if unavailable, say so and ask). Tasks marked **[Sonnet]** or **[Opus]** go to that model. Reviewers: Sonnet.

| Task | Model |
|---|---|
| 1 EXIF orientation | Sonnet |
| 2 Filmstrip server | Sonnet |
| 3 timelineOps | Sonnet |
| 4 Undo history | Qwen |
| 5 Preview loop | Qwen |
| 6 ClipFilmstrip + desktop | Sonnet |
| 7 MobileTimeline | Opus |
| 8 MobileStudio on Timeline | Opus |
| 9 Undo/Redo UI | Qwen |
| 10 Cleanup (Start im Video, copy, icon, tutorial) | Qwen |
| 11 Final verification | Sonnet |

Dependencies: 1–5 independent. 6 ← 2. 7 ← 3, 6. 8 ← 3, 4, 5, 7. 9 ← 4, 8. 10 ← 8.

## Review Focus

1. Dragging a clip while the timeline is scrolling/playing on iPhone: an unselected clip must never move; scrolling must not seek-jitter.
2. Draft opened on mobile that was built on desktop (gaps, overlapping-free multi-track, non-integer video loops, `inPunkt > 0`): must load, render and save unchanged until the user edits a clip.
3. Undo after deleting an asset from the media library: must not resurrect clips pointing to the deleted asset (history is cleared on prune).
4. Portrait iPhone JPEG (EXIF orientation 6) uploaded, placed as wall clip with "Einpassen": preview AND worker render show it upright on monitor 2 only.
5. Video whose asset `dauer` is missing/0 (still probing) or images: loops control hidden, no division by zero.

---

### Task 1: EXIF orientation fix (probe, backfill, render) [Sonnet]

**Files:**
- Modify: `apps/server/src/media/probe.ts`
- Create: `apps/server/src/media/orientationBackfill.ts`
- Modify: server startup (where `ctx` is built; find via `grep -rn "createFfprobeProber" apps/server/src`)
- Create fixture: `apps/server/test/fixtures/portrait-exif6.jpg` (stored 40×30, EXIF Orientation = 6)
- Test: `apps/server/test/probeOrientation.test.ts`
- Possibly modify: `apps/worker/src/timelineFilterBuilder.ts`, `apps/worker/src/presets/shared.ts`

**Interfaces:**
- Produces: `probe()` returns `breite/hoehe` in *display* orientation for images. `runOrientationBackfill(ctx): Promise<{ fixed: number }>` — runs once (done-flag persisted in the existing settings/einstellungen store under key `migration.exifOrientation.v1`).

- [ ] **Step 1: Create fixture** with Python Pillow (`Image.new('RGB',(40,30))`, save with `exif` Orientation tag 274 = 6). Commit the binary.
- [ ] **Step 2: Write failing test** `probe returns portrait dims for EXIF-6 jpeg`: `expect(r.typ).toBe('bild'); expect(r.breite).toBe(30); expect(r.hoehe).toBe(40)`. Also `landscape jpeg without EXIF keeps dims` (40×30 → 40/30).
- [ ] **Step 3: Run** `pnpm --filter @videowand/server exec vitest run test/probeOrientation.test.ts --reporter=dot` → FAIL (40/30).
- [ ] **Step 4: Implement**: for images, read orientation — first try ffprobe display-matrix side data / `tags.Orientation` (add `-show_entries` if needed); if ffprobe exposes nothing, parse the JPEG APP1 EXIF orientation tag directly (small reader, no new dependency). Orientation 5–8 → swap `breite/hoehe`.
- [ ] **Step 5: Run test** → PASS.
- [ ] **Step 6: Backfill test** `runOrientationBackfill fixes stored landscape dims of EXIF-6 image once`: seed an image asset with 40×30 pointing to fixture, run twice → dims 30×40, second run `fixed: 0`. Implement, wire into startup (fire-and-forget, log count). Run → PASS.
- [ ] **Step 7: Render check**: `ffmpeg -loop 1 -i apps/server/test/fixtures/portrait-exif6.jpg -frames:v 1 /tmp/o.png && ffprobe -v error -show_entries stream=width,height /tmp/o.png`. If output is 40×30 (no autorotate), add `transpose` per orientation for image inputs in `timelineFilterBuilder.ts` (orientation passed via asset or re-read) and add a test in `apps/worker/test/timelineFilterBuilder.test.ts` asserting the filter contains `transpose=1` for orientation 6. If 30×40, note "ffmpeg autorotates" in commit message, no worker change.
- [ ] **Step 8: Commit** `fix(server): respect EXIF orientation for image dimensions`.

### Task 2: Filmstrip sprite endpoint [Sonnet]

**Files:**
- Modify: `packages/shared/src/wallGeometry.ts` (or new `packages/shared/src/filmstrip.ts` exported from `index.ts`)
- Modify: `apps/server/src/media/storage.ts`, `apps/server/src/media/videoPreview.ts`, `apps/server/src/routes/publicBeitraege.ts`
- Modify: `apps/web/src/api/client.ts`
- Test: `packages/shared/test/filmstrip.test.ts`, `apps/server/test/publicBeitraege.test.ts`

**Interfaces:**
- Produces (shared): `FILMSTRIP_FRAME_HEIGHT = 96`; `filmstripLayout(asset: Pick<Asset,'typ'|'dauer'|'breite'|'hoehe'>): { frames: number; frameWidth: number; frameHeight: 96; interval: number } | null` (null for images or missing `dauer`). `frameWidth = max(1, round(96 * breite / hoehe))`, `frames = min(60, max(1, ceil(dauer)))`, `interval = dauer / frames`.
- Produces (server): `GET /api/assets/:assetId/filmstrip` → `image/jpeg` sprite (width `frames*frameWidth`, height 96), `Cache-Control: private, max-age=86400`; 202 `{status:'processing'}` while generating; 404 for images/unknown. Same lookup/access as `/poster`. `storage.videoFilmstripPath(assetId)`; `videoPreviews.resolveFilmstrip(asset): Promise<string|null>` (in-flight dedupe like `resolvePoster`), kicked off after upload next to `resolvePoster`, and removed in the same cleanup.
- Produces (web): `assetFilmstripUrl(assetId: string): string`.

- [ ] **Step 1: Failing shared tests**: 12.4 s 1080×1920 video → `{frames:13, frameWidth:54, frameHeight:96}`; 200 s → frames 60; image → null; `dauer` undefined → null.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Failing server test**: upload test video (existing test helpers), `GET /filmstrip` eventually 200 `image/jpeg`; image asset → 404.
- [ ] **Step 6: Implement** ffmpeg: `-i src -vf fps=<frames/dauer>,scale=<frameWidth>:96,tile=<frames>x1 -frames:v 1 -q:v 5` to tmp then rename.
- [ ] **Step 7: Run** → PASS. **Step 8: Commit** `feat(server): filmstrip sprites for video assets`.

### Task 3: Pure timeline operations lib [Sonnet]

**Files:**
- Create: `apps/web/src/lib/timelineOps.ts`
- Modify: `apps/web/src/components/TimelineEditor.tsx` (move `buildDefaultClip`, `hasClipConflict` here; re-export from TimelineEditor to keep imports working)
- Test: `apps/web/test/timelineOps.test.ts`

**Interfaces (Produces):**
```ts
export type TrackTarget = 1 | 2 | 3 | 'alle';
export const MOBILE_IMAGE_DURATION = 10;
export const MIN_DAUER = 0.1;
export function buildDefaultClip(asset: Asset, bereich: ClipBereich, start: number, dauer?: number): Clip;
export function hasClipConflict(candidate: Clip, clips: readonly Clip[]): boolean;
export function findInsertStart(clips: readonly Clip[], bereich: ClipBereich, dauer: number, at: number): number;
export function resolveDrop(clips: readonly Clip[], clip: Clip, desiredStart: number, bereich: ClipBereich, maxDistance: number): number | null;
export function collectSnapPoints(clips: readonly Clip[], excludeId: string | null, playhead: number): number[];
export function snapTime(t: number, points: readonly number[], tolerance: number): number;
export function placeAssets(timeline: Timeline, assets: Asset[], target: TrackTarget | 'sync', at: number): { timeline: Timeline; placedClipIds: string[] };
export function moveClip(timeline: Timeline, clipId: string, desiredStart: number, bereich: ClipBereich, maxDistance: number): Timeline; // unchanged timeline if resolveDrop → null
export function trimImageClip(timeline: Timeline, clipId: string, edge: 'start' | 'end', t: number): Timeline;
export function videoLoopCount(clip: Clip, asset: Asset | undefined): number | null; // 1 decimal, null for images / no dauer
export function setVideoLoops(timeline: Timeline, clipId: string, asset: Asset, loops: number): Timeline;
export function deleteClip(timeline: Timeline, clipId: string): Timeline;
export function isPortraitAsset(asset: Pick<Asset, 'breite' | 'hoehe'>): boolean;
```
Rules: `findInsertStart` = smallest `s ≥ at` with no collision (candidates: `at` and end of every colliding clip). `resolveDrop` = nearest collision-free start (candidates: desired, every other same-domain clip's `end`, and `start − dauer`; `≥ 0`) within `maxDistance`, else null. `placeAssets`: video `dauer` = `asset.dauer` (1 loop), image `MOBILE_IMAGE_DURATION`; monitor target with k assets → asset i on track `((target−1+i) % 3)+1`, each at `findInsertStart(…, at)`; `'alle'` and `'sync'` place assets one after another starting at `at` (`'sync'` = same asset on 1, 2, 3 at one common start that is free on all three). `trimImageClip` clamps to `≥ MIN_DAUER`, `start ≥ 0`, and the neighbours on colliding domains (never creates overlap); ignored for videos. `setVideoLoops` clamps loops to integer ≥ 1 and refuses (returns unchanged) if the longer clip would overlap. All times rounded to ms.

- [ ] **Step 1: Write failing tests** (one `it` each, exact values):
  - `findInsertStart` on track 1 with clips [0–5],[5–8] at 2 → 8; wall clip [0–4] blocks track 2 at 1 → 4.
  - `resolveDrop` desired 4.2 for 3 s clip next to [0–5] on same track, maxDistance 2 → 5; maxDistance 0.5 → null.
  - `snapTime(4.93,[5],0.1)` → 5; `snapTime(4.8,[5],0.1)` → 4.8.
  - `placeAssets` 3 images target 2 at 0 → bereiche [2,3,1], all start 0, dauer 10; `'sync'` video 12.5 s → three clips 1,2,3 start equal, dauer 12.5.
  - `trimImageClip` end → 3.04 with next clip at 3 → dauer ends at 3; end below start+0.1 → dauer 0.1.
  - `videoLoopCount` dauer 17.5, cycle 12.5 → 1.4; `setVideoLoops(…,3)` → dauer 37.5; image → null.
  - `isPortraitAsset` 1080×1920 true, 3024×4032 true, 4032×3024 false.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** test file + `test/TimelineEditor.test.tsx` → PASS.
- [ ] **Step 5: Commit** `feat(web): shared pure timeline operations`.

### Task 4: Undo/redo history in studio controller [Qwen]

**Files:**
- Create: `apps/web/src/hooks/useTimelineHistory.ts`
- Modify: `apps/web/src/hooks/useStudioController.ts`
- Test: `apps/web/test/useTimelineHistory.test.tsx`

**Interfaces:**
- Produces: `StudioController` gains `undo(): void; redo(): void; canUndo: boolean; canRedo: boolean`. `setTimeline` (user edits) records history; `setTimelineRaw` paths (hydrate, prune after asset delete, reset, server refresh) **clear** history. History limit 50, coalescing window 400 ms (consecutive `setTimeline` calls within 400 ms of the previous one do not push a new entry). Undo/redo call `markDirty()` so autosave runs.

- [ ] **Step 1: Failing tests** (renderHook with fake timers): 3 edits spaced 500 ms → undo×3 returns to initial, `canUndo` false; redo restores; new edit after undo clears redo; 5 edits within 100 ms each → one undo returns to initial; 60 spaced edits → only 50 undos possible; hydrate clears history.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** (store `past: Timeline[]`, `future: Timeline[]`, `lastPushAt`). **Step 4: Run** → PASS, plus `test/MobileStudio.test.tsx` still green.
- [ ] **Step 5: Commit** `feat(web): timeline undo/redo history`.

### Task 5: Continuous preview loop [Qwen]

**Files:**
- Modify: `apps/web/src/hooks/usePlaybackClock.ts`, `apps/web/src/hooks/usePlayback.ts`
- Test: extend existing clock/playback tests or create `apps/web/test/playbackLoop.test.ts`

**Interfaces:**
- Produces: `PlaybackClockOptions.loop?: boolean` (default `true`) and `PlaybackClock.setLoop(loop: boolean)`; same `loop` option for `usePlayback(totalDuration, { loop?: boolean })` (default `true`). When looping, reaching `total` wraps time to `time − total` and keeps playing. The submitted-Beitrag preview on `StatusPage` (`submittedPlayback`) passes `loop: true` as well.

- [ ] **Step 1: Failing test**: total 2, play, advance rAF 2.1 s in ticks of 0.1 → `getPlaying()` true, `getTime()` ≈ 0.1; with `loop:false` → stops at 2.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS (also `test/WallPreviewCanvas.test.tsx`, `test/MobileStudio.test.tsx`).
- [ ] **Step 5: Commit** `feat(web): loop preview playback by default`.

### Task 6: ClipFilmstrip component + desktop timeline [Sonnet]

**Files:**
- Create: `apps/web/src/components/ClipFilmstrip.tsx`
- Modify: `apps/web/src/components/TimelineEditor.tsx` (clip blocks render `ClipFilmstrip` as background; track labels `1`, `2`, `3`)
- Test: `apps/web/test/ClipFilmstrip.test.tsx`

**Interfaces:**
- Consumes: `filmstripLayout`, `assetFilmstripUrl`, `assetVideoPosterUrl`, `assetFileUrl`.
- Produces: `<ClipFilmstrip asset={Asset} clip={Clip} widthPx={number} heightPx={number} />`. Draws tiles of height `heightPx`, tile width = `heightPx * breite/hoehe`, tiles left→right across `widthPx`. Video tile k shows the sprite frame for source time `resolveVideoSourceTime(clip, asset, k*tileSec)` (loops repeat), via CSS `background-image` + `background-position`/`background-size` on the sprite. Image: the image repeated. Sprite not ready (202/error) → poster repeated, else neutral `bg-zinc-800` + type icon. Uses one `<img>` probe per asset URL (memoized) to know readiness; poll sprite every 3 s while 202, max 20 tries.

- [ ] **Step 1: Failing tests**: image asset → N tiles with `background-image` containing `/file`; video with sprite → tiles reference `/filmstrip` with `background-position` x = `-frameIndex*frameWidth*scale`; sprite error → poster URL.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement + wire into desktop clip blocks** (keep existing labels/handles above the strip). **Step 4: Run** test + `test/TimelineEditor.test.tsx` → PASS.
- [ ] **Step 5: Commit** `feat(web): filmstrip thumbnails on timeline clips`.

### Task 7: MobileTimeline touch component [Opus]

**Files:**
- Create: `apps/web/src/components/mobile/MobileTimeline.tsx`
- Test: `apps/web/test/MobileTimeline.test.tsx`

**Interfaces:**
- Consumes: Task 3 ops (`collectSnapPoints`, `snapTime`, `resolveDrop`, `trimImageClip` semantics via callbacks), Task 6 `ClipFilmstrip`, `useClockTime`/`PlaybackClock`.
- Produces:
```ts
export interface MobileTimelineProps {
  timeline: Timeline;
  assets: Asset[];
  clock: PlaybackClock;
  selectedClipId: string | null;
  onSelectClip: (clipId: string | null) => void;
  onMoveClip: (clipId: string, desiredStart: number, bereich: ClipBereich) => void;
  onTrimImage: (clipId: string, edge: 'start' | 'end', t: number) => void;
  onDeleteClip: (clipId: string) => void;
  onUserScrub?: () => void;
  readOnly?: boolean;
}
```
Layout (top→bottom, `data-tour="mobile-clips"` on root): play/pause button + timecode `0:04 / 0:23`; ruler; three lanes labelled `1`, `2`, `3` (lane height 44 px); wall clips drawn as one block spanning all three lanes. Fixed vertical playhead line at horizontal centre; horizontal scroll position ⇔ clock time (scroll → `clock.seek`, pause while user scrolls, call `onUserScrub`; while playing, scroll follows clock). Default zoom 40 px/s, pinch (two-pointer) zoom 10–160 px/s, plus `−`/`+` zoom buttons. Tap clip → `onSelectClip`; tap empty → `onSelectClip(null)`. Selected clip: yellow 2 px frame, `✕` button (aria-label `Clip löschen`) top-right → `onDeleteClip`; image clips show `‹ ›` handles (aria-labels `Anfang trimmen`, `Ende trimmen`). Pointer drag on the **selected** clip body moves it: horizontal → time (snapped with `snapTime` to `collectSnapPoints`, tolerance 10 px / zoom), vertical → lane 1/2/3 for monitor clips (wall clips horizontal only); on pointer up call `onMoveClip`. Drag on unselected clip/empty → native scroll (no `preventDefault`). Use `touch-action: none` only on the selected clip and handles. Live drag preview shows red outline when `resolveDrop` returns null at maxDistance = 2 s.

- [ ] **Step 1: Failing tests** (Testing Library, pointer events): renders lanes `1`,`2`,`3`; wall clip element has `data-span="3"`; tap selects; `✕` calls `onDeleteClip`; pointer drag on unselected clip does not call `onMoveClip`; drag selected image clip +100 px at 40 px/s → `onMoveClip(id, start+2.5, 1)` (snap off-grid); drag ending 3 px from another clip's end snaps to it; trim handle only on images; `readOnly` → no callbacks.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): mobile multi-track touch timeline`.

### Task 8: MobileStudio on Timeline (remove scenes) [Opus]

**Files:**
- Modify: `apps/web/src/components/mobile/MobileStudio.tsx`, `MobileEditSheet.tsx`, `MobileLayoutSheet.tsx`, `MobileWallStage.tsx`, `MobileMiniWallStrip.tsx`, `MobileMediaSheet.tsx` (only if placement API changes)
- Delete: `apps/web/src/components/mobile/MobileSceneStrip.tsx`, `apps/web/src/lib/mobileScenes.ts`, `apps/web/test/mobileScenes.test.ts` (move still-needed helpers `stepRotation90`, `computeClipPanOverhang`, `applyPanDelta` into `timelineOps.ts` with their tests)
- Test: update `apps/web/test/MobileStudio.test.tsx`, `MobileUiFixes.test.tsx`, `MobileStudioTutorial.test.tsx`

**Interfaces:**
- Consumes: Tasks 3, 4, 5, 7.
- State: `controller.timeline` is the single source; local `selectedClipId: string | null`; `target: TrackTarget` (last chosen track, default `1`). Remove `scenes`, `activeSceneId`, `isCompatible`/`INCOMPATIBLE_NOTICE`, `UndoEntry` toast-undo, `ALLE_LOCK_MESSAGE`.
- Behaviour:
  - Media pick → `placeAssets(timeline, assets, target, clock.getTime())`, select the first placed clip. Layout sheet: choose target `1|2|3|'alle'` and "Synchron auf 1·2·3" (`'sync'`).
  - Placing/switching a portrait image (`isPortraitAsset`) as `'alle'` → toast title `Hochformat passt genau auf einen Bildschirm`, actions `Synchron auf 1·2·3` (replace the wall clip with sync placement at same start) and `Weitere Medien wählen` (open media sheet with target `1`).
  - Edit sheet acts on the selected clip: Einpassung, rotation, pan, Wand↔Monitor switch (via Layout); **video**: `× Loops` stepper (`−`/`+`, shows `videoLoopCount`, calls `setVideoLoops`); **image**: duration shown read-only with hint "Länge per Griffe in der Timeline"; no scene duration, no presets, no "Start im Video", no move-scene buttons. Delete in sheet → `deleteClip`.
  - Wall stage / mini wall strip: derive "active" clips from `clock` time and `selectedClipId` instead of scene; focus logic: selected clip's bereich (`'alle'` → overview).
  - Replace `MobileSceneStrip` with `MobileTimeline`, wired as: `onMoveClip` → `setTimeline(moveClip(t, id, start, bereich, 2))`; `onTrimImage` → `trimImageClip`; `onDeleteClip` → `deleteClip` + clear selection.
- [ ] **Step 1: Update/write failing tests** in `MobileStudio.test.tsx`: desktop-built draft with gap + `inPunkt: 2` loads and autosaves byte-identical timeline when untouched; picking 2 images with target 1 creates clips on tracks 1 and 2 at playhead; `✕` removes clip and `undo` restores it; loops `+` on 12.5 s video → dauer 25; portrait image on `'alle'` shows the toast text; no text "Szene" rendered anywhere (`queryByText(/Szene/)` null).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** all mobile tests + `pnpm --filter @videowand/web typecheck` → PASS.
- [ ] **Step 5: Commit** `refactor(web): mobile studio edits timeline directly`.

### Task 9: Undo/redo buttons and shortcuts [Qwen]

**Files:**
- Modify: `apps/web/src/components/mobile/MobileTopBar.tsx`, `MobileStudio.tsx` (pass props), `apps/web/src/components/TimelineEditor.tsx`, `apps/web/src/pages/UploadPage.tsx`, `apps/web/src/pages/StatusPage.tsx`
- Test: `apps/web/test/MobileStudio.test.tsx`, `apps/web/test/TimelineEditor.test.tsx`

**Interfaces:**
- Consumes: Task 4 `undo/redo/canUndo/canRedo`.
- Produces: `MobileTopBarProps` + `TimelineEditorProps` gain `onUndo?`, `onRedo?`, `canUndo?`, `canRedo?`. Buttons with iconoir `Undo`/`Redo`, aria-labels `Rückgängig` / `Wiederholen`, disabled when not possible. Mobile: in top bar between help button and timecode. Desktop: in TimelineEditor toolbar; window keydown `metaKey||ctrlKey` + `z` → undo, + `shift` → redo; ignored when focus is in `input`, `textarea`, `select` or `contenteditable`; `preventDefault` when handled.
- [ ] **Step 1: Failing tests**: mobile `Rückgängig` disabled initially, enabled after delete, click restores clip; desktop `Cmd+Z` undoes, `Cmd+Shift+Z` redoes, `Cmd+Z` inside title input does nothing.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): undo/redo buttons and keyboard shortcuts`.

### Task 10: Cleanup — "Start im Video", copy, layout icon, tutorial [Qwen]

**Files:**
- Modify: `apps/web/src/components/TimelineEditor.tsx` (remove `inPunkt` number input + label; keep `numberEdit` for start/dauer)
- Modify: `apps/web/src/components/mobile/MobileToolDock.tsx` (replace `ViewGrid` with inline SVG `ThreeScreensIcon`: three upright rects, `viewBox="0 0 26 16"`, each `width=7 height=14 rx=1`, `x=0.5/9.5/18.5`, `y=1`, `fill="currentColor"` stroke none — same size class as other dock icons)
- Modify: `apps/web/src/tutorial/steps.ts` (`mobile-szenen` → id `mobile-clips`, title `Vorschau & Clips`, body: `Hier startest und spulst du die Vorschau. Spuren 1, 2 und 3 zeigen, was auf welchem Bildschirm läuft. Tippe einen Clip an, um ihn zu verschieben, zu kürzen oder mit ✕ zu löschen.`), `apps/web/src/tutorial/demo.ts` if it references scenes
- Grep-sweep: `grep -rn "Szene" apps/web/src` must return nothing in mobile/tutorial code.
- Test: `apps/web/test/TimelineEditor.test.tsx`, `MobileStudioTutorial.test.tsx`, `TutorialTour.test.tsx`
- [ ] **Step 1: Failing tests**: desktop inspector has no label `Start im Video`/`In-Punkt`; tool dock Layout button contains an `svg` with exactly 3 `rect`; tutorial step `mobile-clips` targets `[data-tour="mobile-clips"]`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `chore(web): remove start-in-video, rename scenes to clips, three-screen layout icon`.

### Task 11: Final verification [Sonnet]

- [ ] **Step 1:** `pnpm -r typecheck` → no errors.
- [ ] **Step 2:** `pnpm -r test` → all green (report exact failures if any).
- [ ] **Step 3:** `pnpm --filter @videowand/web build` → succeeds.
- [ ] **Step 4:** Manual iPhone checklist (hand to user): upload portrait iPhone photo → wall + Einpassen sits on monitor 2 only + toast; drag only after selecting; ✕ + undo; loops stepper; preview loops at end; desktop Cmd+Z; filmstrips visible on mobile and desktop.
- [ ] **Step 5:** Whole-branch review (superpowers:requesting-code-review), then superpowers:finishing-a-development-branch.
