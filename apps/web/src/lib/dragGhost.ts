import type { Asset } from '@videowand/shared';

// --- Pendel-Physik -------------------------------------------------------------------------------------------------

/** Hanging drag thumbnail: pointer position, smoothed horizontal velocity and swing angle (deg, clockwise). */
export interface PendulumState {
  x: number;
  y: number;
  /** Smoothed horizontal pointer velocity in px/s. */
  vx: number;
  angle: number;
  angularVel: number;
}

export const PENDULUM_MAX_ANGLE = 24;
/** Degrees of swing per px/s of horizontal pointer speed (≈ 800 px/s reaches the clamp). */
const SWING_PER_VELOCITY = 0.03;
const STIFFNESS = 140;
const DAMPING = 13;
const VELOCITY_SMOOTHING = 14;

export function createPendulum(x: number, y: number): PendulumState {
  return { x, y, vx: 0, angle: 0, angularVel: 0 };
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

/**
 * Advances the pendulum by `dtSec`. Moving the pointer right drives a positive (clockwise) angle, so with the
 * transform origin at the top the card's bottom lags behind; a damped spring swings it back to 0° once the
 * pointer rests. The angle is clamped to ±{@link PENDULUM_MAX_ANGLE}.
 */
export function stepPendulum(state: PendulumState, targetX: number, targetY: number, dtSec: number): PendulumState {
  const dt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, 0.05) : 1 / 60;
  const instantVx = (targetX - state.x) / dt;
  const blend = 1 - Math.exp(-dt * VELOCITY_SMOOTHING);
  const vx = state.vx + (instantVx - state.vx) * blend;
  const targetAngle = clamp(vx * SWING_PER_VELOCITY, -PENDULUM_MAX_ANGLE, PENDULUM_MAX_ANGLE);

  const accel = STIFFNESS * (targetAngle - state.angle) - DAMPING * state.angularVel;
  let angularVel = state.angularVel + accel * dt;
  let angle = state.angle + angularVel * dt;
  if (angle > PENDULUM_MAX_ANGLE) {
    angle = PENDULUM_MAX_ANGLE;
    if (angularVel > 0) angularVel = 0;
  } else if (angle < -PENDULUM_MAX_ANGLE) {
    angle = -PENDULUM_MAX_ANGLE;
    if (angularVel < 0) angularVel = 0;
  }
  // Ruhezustand: kleine Restbewegung abschneiden, damit die Karte exakt senkrecht hängt.
  if (Math.abs(angle) < 0.01 && Math.abs(angularVel) < 0.05 && Math.abs(vx) < 0.5) {
    return { x: targetX, y: targetY, vx: 0, angle: 0, angularVel: 0 };
  }
  return { x: targetX, y: targetY, vx, angle, angularVel };
}

// --- Drag-Zustand (useSyncExternalStore) -----------------------------------------------------------------------------

export type ExternalDragKind = 'video' | 'bild' | 'mixed';

export interface ExternalDragSummary {
  count: number;
  kind: ExternalDragKind;
}

export type DragGhostSnapshot =
  | { kind: 'asset'; asset: Asset }
  | { kind: 'external'; summary: ExternalDragSummary }
  | null;

let snapshot: DragGhostSnapshot = null;
let pointer = { x: 0, y: 0 };
const listeners = new Set<() => void>();
const pointerListeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function resetPointer(x: number, y: number) {
  pointer = { x: Number.isFinite(x) ? x : pointer.x, y: Number.isFinite(y) ? y : pointer.y };
}

function setPointer(x: number, y: number) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  // Synthetische End-Koordinaten (0, 0) aus `drag`/`dragend` ignorieren.
  if (x === 0 && y === 0) return;
  pointer = { x, y };
  pointerListeners.forEach((l) => l());
}

export function startAssetDrag(asset: Asset, clientX: number, clientY: number): void {
  resetPointer(clientX, clientY);
  if (snapshot?.kind === 'asset' && snapshot.asset.id === asset.id) {
    setPointer(clientX, clientY);
    return;
  }
  snapshot = { kind: 'asset', asset };
  emit();
}

/** Idempotent: repeated `dragenter`/`dragover` keep the running ghost (and its swing) and only move it. */
export function startExternalFileDrag(summary: ExternalDragSummary, clientX: number, clientY: number): void {
  if (snapshot?.kind === 'asset') return;
  if (snapshot?.kind === 'external') {
    const prev = snapshot.summary;
    // Manche Browser liefern Dateitypen erst später; nur bei echter Änderung neu rendern.
    if (summary.count > 0 && (prev.count !== summary.count || prev.kind !== summary.kind)) {
      snapshot = { kind: 'external', summary };
      emit();
    }
    setPointer(clientX, clientY);
    return;
  }
  resetPointer(clientX, clientY);
  snapshot = { kind: 'external', summary };
  emit();
}

export function updateDragPosition(clientX: number, clientY: number): void {
  if (!snapshot) return;
  setPointer(clientX, clientY);
}

export function endDrag(): void {
  if (!snapshot) return;
  snapshot = null;
  emit();
}

export function subscribeDragGhost(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getDragGhostSnapshot(): DragGhostSnapshot {
  return snapshot;
}

/** Latest pointer position of the running drag (client px); read by the animation loop. */
export function getDragPointer(): { x: number; y: number } {
  return pointer;
}

export function subscribeDragPointer(listener: () => void): () => void {
  pointerListeners.add(listener);
  return () => {
    pointerListeners.delete(listener);
  };
}

// --- DataTransfer / Drag-Bild ----------------------------------------------------------------------------------------

/** Counts dragged files and classifies them (safe for real browsers, plain test objects and jsdom). */
export function inspectDataTransferItems(dt: DataTransfer | null | undefined): ExternalDragSummary {
  const types: string[] = [];
  const items = dt?.items as ArrayLike<DataTransferItem | undefined> | undefined;
  if (items && typeof items.length === 'number') {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item?.kind === 'file') types.push(String(item.type ?? ''));
    }
  }
  if (types.length === 0) {
    const files = dt?.files as ArrayLike<File | undefined> | undefined;
    if (files && typeof files.length === 'number') {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file) types.push(String(file.type ?? ''));
      }
    }
  }
  const count = types.length;
  const videos = types.filter((t) => t.startsWith('video/')).length;
  const images = types.filter((t) => t.startsWith('image/')).length;
  const kind: ExternalDragKind = count > 0 && videos === count ? 'video' : count > 0 && images === count ? 'bild' : 'mixed';
  return { count, kind };
}

let transparentDragImage: HTMLCanvasElement | null = null;

/**
 * 1×1 transparent canvas used with `setDragImage` to hide the native drag preview. It is parked off-screen in the
 * document because some browsers only render drag images of attached elements.
 */
export function getTransparentDragImage(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (transparentDragImage && transparentDragImage.isConnected) return transparentDragImage;
  try {
    const canvas = transparentDragImage ?? document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:fixed;left:-10px;top:-10px;width:1px;height:1px;pointer-events:none;';
    document.body?.appendChild(canvas);
    transparentDragImage = canvas;
    return canvas;
  } catch {
    return null;
  }
}
