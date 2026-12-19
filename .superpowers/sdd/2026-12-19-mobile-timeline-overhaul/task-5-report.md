# Task 5 Report: Continuous preview loop

## What I implemented

- `apps/web/src/hooks/usePlaybackClock.ts`
  - `PlaybackClockOptions.loop?: boolean`, default `true`.
  - `PlaybackClock.setLoop(loop: boolean)`.
  - `tick`: when `next >= total` and looping (`total > 0`), time wraps via modulo —
    `setTime((next - total) % total)` — and playback continues; with `loop: false` the
    old behaviour is unchanged (stop at `total`).
  - `usePlaybackClock` applies `options.loop` (when provided) via `setLoop` in an effect.
- `apps/web/src/hooks/usePlayback.ts`
  - New `UsePlaybackOptions` with `loop?: boolean`, default `true`.
  - Same modulo wrap in the rAF tick; `loop` read through a ref and included in the
    effect deps so toggling it takes effect on the running loop.
- `apps/web/src/pages/StatusPage.tsx`
  - `submittedPlayback` now passes `{ loop: true }` explicitly.
- `apps/web/test/playbackLoop.test.ts` (new)
  - Manual rAF queue mock with deterministic time source (`mockRaf` + `tick(dtMs)`).
  - Cases: clock defaults to loop and wraps 2.1 s → ≈ 0.1 still playing; `loop: false`
    stops at 2; `setLoop(false)` stops, `setLoop(true)` resumes looping; same for
    `usePlayback` (default loop + wrap, `loop: false` stops at 2).

Note on the brief's numbers: 21 ticks × 0.1 s of *advance* plus one 0 ms tick that
establishes the rAF time reference (both hooks set `last = now` on the first callback
with dt 0) land exactly at 2.1 s. The first 20 advances sum to 2.0000000000000004
(float), which is what triggers the wrap.

## TDD Evidence

**RED** — the final test file run against the pre-implementation source
(`git checkout 7d4fa91~1 -- apps/web/src/hooks apps/web/src/pages/StatusPage.tsx`):

```
× test/playbackLoop.test.ts > createPlaybackClock loop > defaultet auf loop: true
   → expected false to be true   (clock stopped at 2 instead of looping)
✓ test/playbackLoop.test.ts > createPlaybackClock loop > loop: false stoppt am Ende (bestehendes Verhalten)
× test/playbackLoop.test.ts > createPlaybackClock loop > setLoop(false) stoppt, setLoop(true) schaltet Loop wieder ein
   → clock.setLoop is not a function
× test/playbackLoop.test.ts > usePlayback loop > defaultet auf loop: true und wrappt
   → expected false to be true   (stopped at 2 instead of looping)
✓ test/playbackLoop.test.ts > usePlayback loop > loop: false stoppt am Ende (bestehendes Verhalten)
 Tests  3 failed | 2 passed (5)
```
Expected failure: no `loop` option / `setLoop` existed, so playback always stopped at
the end. The two `loop: false` guard tests are green on the old code by construction
(they pin the old behaviour).

**GREEN** — same command after implementation:

```
✓ test/playbackLoop.test.ts > createPlaybackClock loop > defaultet auf loop: true
✓ test/playbackLoop.test.ts > createPlaybackClock loop > loop: false stoppt am Ende (bestehendes Verhalten)
✓ test/playbackLoop.test.ts > createPlaybackClock loop > setLoop(false) stoppt, setLoop(true) schaltet Loop wieder ein
✓ test/playbackLoop.test.ts > usePlayback loop > defaultet auf loop: true und wrappt
✓ test/playbackLoop.test.ts > usePlayback loop > loop: false stoppt am Ende (bestehendes Verhalten)
 Test Files  1 passed (1)
      Tests  5 passed (5)
```

## Full suite + typecheck

- `pnpm --filter @videowand/web exec vitest run --reporter=dot` →
  `Test Files 24 passed (24)`, `Tests 295 passed (295)`.
- `pnpm --filter @videowand/web typecheck` → clean (`tsc --noEmit`, no errors).
- No existing test asserted "stops at end" against a real playback loop (all playback
  tests use paused clocks or `playing={false}` props), so no existing test had to be
  updated; the `loop: false` guard tests in the new file preserve the old behaviour
  explicitly.
- Pre-existing noise: 3 "wrap tests with act" warnings and 1 `ExperimentalWarning`
  (localStorage) also appear on the unmodified branch (verified via `git stash`); the
  new test file produces zero warnings.

## Files changed

- `apps/web/src/hooks/usePlaybackClock.ts`
- `apps/web/src/hooks/usePlayback.ts`
- `apps/web/src/pages/StatusPage.tsx`
- `apps/web/test/playbackLoop.test.ts` (new)

## Self-review findings

- Wrap uses modulo so a dt larger than `total` (impossible in the clock due to the
  0.25 s clamp, possible in `usePlayback` which has no clamp) still stays in [0, total).
- `setTotal` shrinking below the current time is unchanged; the wrap only ever happens
  inside `tick` where `total > 0` is guarded.
- `usePlaybackClock` only calls `setLoop` when `loop` is explicitly provided, so
  existing callers (MobileStudio, AdminMobileWallPreview) now default to looping as
  required by the plan ("Preview loops the whole timeline by default, mobile + desktop").
- YAGNI: no loop toggle UI (excluded by the plan), no extra exports beyond the brief.

## Issues / concerns

None.
