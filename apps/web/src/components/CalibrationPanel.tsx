import { useEffect, useRef } from 'react';
import {
  MONITOR_HEIGHT,
  MONITOR_WIDTH,
  canvasSize,
  monitorRects,
  type MonitorRotation,
} from '@videowand/shared';
import { ControlSlider } from 'iconoir-react';
import { cn, ui } from '../lib/ui';

export interface CalibrationPanelProps {
  bezelPx: number;
  rotations: [MonitorRotation, MonitorRotation, MonitorRotation];
  active: boolean;
  busy: boolean;
  onToggle: (nextActive: boolean) => void;
  /** The canvas shows settings that are not saved yet. */
  unsaved?: boolean;
}

const INTERNAL_WIDTH = 960;
const MONITOR_BORDER_COLORS = ['#ff4d4f', '#4cd964', '#3b82f6'] as const;

/**
 * Draws the scale-accurate calibration test pattern onto the virtual canvas `(3240 + 2 * bezelPx) × 1920`,
 * masking the physical bezel gaps in dark gray and showing rotation/orientation markers per monitor.
 */
export function CalibrationPanel({
  bezelPx,
  rotations,
  active,
  busy,
  onToggle,
  unsaved = false,
}: CalibrationPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const safeBezel = Number.isFinite(bezelPx) ? Math.max(0, Math.round(bezelPx)) : 0;
  const wall = canvasSize(safeBezel);
  const scale = INTERNAL_WIDTH / wall.width;
  const height = Math.round(wall.height * scale);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.('2d') ?? null;
    if (!canvas || !ctx) return;

    const rects = monitorRects(safeBezel);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Virtueller Hintergrund
    ctx.fillStyle = '#111318';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.save();
    ctx.scale(scale, scale);

    // Rasterlinien
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 3;
    const step = 180;
    for (let x = step; x < wall.width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, wall.height);
      ctx.stroke();
    }
    for (let y = step; y < wall.height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(wall.width, y);
      ctx.stroke();
    }

    // Wandübergreifendes X (Gelb & Cyan), quert die Stegbereiche
    ctx.lineWidth = 12;
    ctx.strokeStyle = '#ffd400';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(wall.width, wall.height);
    ctx.stroke();

    ctx.strokeStyle = '#00e5ff';
    ctx.beginPath();
    ctx.moveTo(0, wall.height);
    ctx.lineTo(wall.width, 0);
    ctx.stroke();

    // Horizontale Mittellinie & Mittelkreis
    const centerY = wall.height / 2;
    const centerX = wall.width / 2;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(0, centerY);
    ctx.lineTo(wall.width, centerY);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(centerX, centerY, 420, 0, Math.PI * 2);
    ctx.stroke();

    // Steg-Masken (dunkelgrau) zwischen den drei Monitoren
    if (safeBezel > 0) {
      ctx.fillStyle = '#2a2d33';
      ctx.fillRect(MONITOR_WIDTH, 0, safeBezel, MONITOR_HEIGHT);
      ctx.fillRect(2 * MONITOR_WIDTH + safeBezel, 0, safeBezel, MONITOR_HEIGHT);
    }

    // Farbige Monitorrahmen, Nummern und Drehrichtung
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      const color = MONITOR_BORDER_COLORS[i];
      const rot = rotations[i];

      ctx.strokeStyle = color;
      ctx.lineWidth = 16;
      ctx.strokeRect(r.x + 8, r.y + 8, r.width - 16, r.height - 16);

      // OBEN-Indikator
      ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
      ctx.fillRect(r.x + r.width / 2 - 140, 44, 280, 96);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 54px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('▲ OBEN', r.x + r.width / 2, 92);

      // Monitornummer & Rotation
      ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
      ctx.fillRect(r.x + r.width / 2 - 200, centerY - 190, 400, 380);
      ctx.fillStyle = color;
      ctx.font = '800 180px system-ui, sans-serif';
      ctx.fillText(String(r.monitor), r.x + r.width / 2, centerY - 35);

      ctx.fillStyle = '#ffffff';
      ctx.font = '600 56px system-ui, sans-serif';
      ctx.fillText(`90° ${rot}`, r.x + r.width / 2, centerY + 125);
    }

    ctx.restore();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }, [safeBezel, rotations, scale, wall.width, wall.height]);

  return (
    <section className={cn(ui.card, 'flex flex-col gap-3 p-4')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-[14px] font-semibold text-zinc-100">
            <ControlSlider className="size-4 text-zinc-400" aria-hidden="true" />
            <span>Kalibrierung &amp; Steg-Testbild</span>
          </h3>
          <p className="mt-0.5 font-mono text-[11px] text-zinc-400 tabular-nums">
            Virtuelle Fläche: {wall.width} × {wall.height} px · Steg: {safeBezel} px
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {unsaved && (
            <span className={cn(ui.badge, 'border-amber-400/30 text-amber-200')}>Vorschau (ungespeichert)</span>
          )}
          {active && (
            <span className={cn(ui.badge, 'border-amber-400/30 bg-amber-400/10 text-amber-200')}>
              <span className="size-1.5 rounded-full bg-amber-400" aria-hidden="true" />
              Testbild aktiv
            </span>
          )}
        </div>
      </div>

      <canvas
        ref={canvasRef}
        className="h-auto w-full rounded-md border border-white/10 bg-[#050507]"
        width={INTERNAL_WIDTH}
        height={height}
        role="img"
        aria-label="Kalibrierungs-Testbild der Videowand"
      />

      <div className="flex flex-wrap items-center justify-end">
        <button
          type="button"
          className={cn(
            active
              ? 'inline-flex h-10 sm:h-9 items-center justify-center rounded-md bg-red-500 px-3 sm:px-3.5 text-[13px] font-medium whitespace-nowrap text-white hover:bg-red-400 cursor-pointer disabled:opacity-40'
              : ui.primary,
            'w-full sm:w-auto',
          )}
          disabled={busy}
          onClick={() => onToggle(!active)}
        >
          {active ? 'Testbild beenden' : 'Testbild auf der Wand anzeigen'}
        </button>
      </div>
    </section>
  );
}
