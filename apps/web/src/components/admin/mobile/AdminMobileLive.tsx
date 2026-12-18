import { useEffect, useState } from 'react';
import { ControlSlider, Eye, Refresh, WarningTriangle } from 'iconoir-react';
import { adminPlayerPreviewUrl } from '../../../api/client';
import type { AdminDashboardController } from '../../../hooks/useAdminDashboardController';
import {
  deriveDashboardView,
  formatClock,
  formatRelativeHeartbeat,
  formatTime,
} from '../../../lib/adminFormat';
import { cn } from '../../../lib/ui';
import { MobileBottomSheet } from '../../mobile/MobileBottomSheet';
import { adminMobileUi } from './adminMobileUi';
import { AdminConfirmSheet } from './AdminMobileSheets';

export interface AdminMobileLiveProps {
  controller: AdminDashboardController;
  onOpenMehr: () => void;
}

/** Relative heartbeat stays honest without a full dashboard reload. */
const HEARTBEAT_TICK_MS = 15_000;

function StatusPill({ label, dotClass }: { label: string; dotClass: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#111114] px-2.5 py-1 text-[11px] font-medium text-zinc-300">
      <span className={cn('size-1.5 shrink-0 rounded-full', dotClass)} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

/**
 * „Live“ tab: online/NDI state, tappable live preview, current playback plus the two
 * quick controls (Kalibrierung, Notfall-Beitrag).
 */
export function AdminMobileLive({ controller, onOpenMehr }: AdminMobileLiveProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [previewOpen, setPreviewOpen] = useState(false);
  const [confirmTestbildOpen, setConfirmTestbildOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), HEARTBEAT_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const dashboard = controller.dashboard;
  if (!dashboard) return null;

  const view = deriveDashboardView(dashboard, nowMs);
  const { online, playerStatus, aktuellerBeitrag, aktuelleStory, playbackPos, playbackDuration, playbackPercent } =
    view.jetztLaufend;
  const hasPreviewImage = playerStatus?.hasPreviewImage === true;
  const previewSrc = `${adminPlayerPreviewUrl}?t=${controller.refreshKey}`;
  const heartbeat = playerStatus ? formatRelativeHeartbeat(playerStatus.updatedAt, nowMs) : null;

  const kalibrierungAktiv = dashboard.kalibrierungAktiv === true;

  const notfallId = dashboard.einstellungen.notfallBeitragId;
  const notfallTitel = notfallId
    ? (dashboard.queue.find((q) => q.beitrag.id === notfallId)?.beitrag.titel ??
      dashboard.renderListe.find((b) => b.id === notfallId)?.titel ??
      dashboard.archivierte.find((b) => b.id === notfallId)?.titel ??
      dashboard.abgelehnte.find((b) => b.id === notfallId)?.titel ??
      dashboard.eingang.find((e) => e.beitrag.id === notfallId)?.beitrag.titel ??
      null)
    : null;

  const handleRefreshPreview = async () => {
    setRefreshing(true);
    try {
      await controller.handleRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="flex flex-col gap-3.5">
      {/* Status */}
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill label={online ? 'Online' : 'Offline'} dotClass={online ? 'bg-emerald-400' : 'bg-red-400'} />
        <StatusPill
          label={playerStatus?.ndiActive ? 'NDI aktiv' : 'NDI inaktiv'}
          dotClass={playerStatus?.ndiActive ? 'bg-emerald-400' : 'bg-zinc-500'}
        />
        <span className="font-mono text-[11px] tabular-nums text-zinc-500">
          {heartbeat ? `Lebenszeichen: ${heartbeat}` : 'Kein Lebenszeichen'}
        </span>
      </div>

      {/* Live preview — tap to enlarge */}
      <button
        type="button"
        onClick={() => setPreviewOpen(true)}
        aria-label="Live-Vorschau vergrößern"
        className={cn(
          'relative block w-full touch-manipulation overflow-hidden rounded-2xl bg-[#050507] text-left transition-opacity active:opacity-80',
          hasPreviewImage ? 'border border-white/10' : 'border border-dashed border-white/10',
        )}
      >
        {hasPreviewImage ? (
          <img src={previewSrc} alt="Live-Vorschau der Videowand" className="block w-full" />
        ) : (
          <div className="flex aspect-video items-center justify-center px-4 text-center text-[12px] text-zinc-500">
            Noch kein Live-Vorschaubild vom Player.
          </div>
        )}
        {hasPreviewImage && (
          <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium text-zinc-200 backdrop-blur-sm">
            <Eye className="size-3.5" aria-hidden="true" />
            <span>Vergrößern</span>
          </span>
        )}
      </button>

      {/* Aktuelle Ausspielung */}
      <section aria-labelledby="mobile-live-jetzt" className={cn(adminMobileUi.card, 'flex flex-col gap-2.5')}>
        <h2 id="mobile-live-jetzt" className={adminMobileUi.sectionLabel}>
          Aktuelle Ausspielung
        </h2>

        {aktuelleStory ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-[15px] font-semibold text-zinc-100">
              Instagram Story · @{aktuelleStory.channelHandle}
            </p>
            <p className="font-mono text-[12px] tabular-nums text-zinc-400">
              {formatTime(playbackPos)} / {formatTime(playbackDuration)}
            </p>
          </div>
        ) : aktuellerBeitrag ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-[15px] font-semibold text-zinc-100">{aktuellerBeitrag.titel}</p>
            <p className="text-[12px] text-zinc-400">
              Von <span className="text-zinc-200">{aktuellerBeitrag.einreicherName}</span>
            </p>
            <p className="font-mono text-[12px] tabular-nums text-zinc-400">
              {formatTime(playbackPos)} / {formatTime(playbackDuration)}
            </p>
          </div>
        ) : (
          <p className="text-[13px] text-zinc-500">Aktuell kein Beitrag gemeldet.</p>
        )}

        <div
          className="h-1.5 overflow-hidden rounded-full bg-white/10"
          role="progressbar"
          aria-label="Wiedergabefortschritt"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(playbackPercent)}
        >
          <div className="h-full bg-white" style={{ width: `${playbackPercent}%` }} />
        </div>

        <div className="flex flex-col gap-1 border-t border-white/10 pt-2.5">
          <span className={adminMobileUi.sectionLabel}>Als Nächstes</span>
          {view.alsNaechstes ? (
            <p className="text-[12px] text-zinc-300">
              <strong className="font-semibold text-zinc-100">{view.alsNaechstes.beitrag.titel}</strong>{' '}
              <span className="font-mono tabular-nums text-zinc-400">
                frühestens {formatClock(view.alsNaechstes.startMs)} Uhr
              </span>
            </p>
          ) : (
            <p className="text-[12px] text-zinc-500">Kein nächster Beitrag geplant.</p>
          )}
        </div>
      </section>

      {/* Quick controls */}
      <section aria-label="Schnellzugriff" className="flex flex-col gap-3">
        <div className={adminMobileUi.card}>
          <div className="flex items-center gap-2">
            <ControlSlider className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
            <span className={adminMobileUi.sectionLabel}>Kalibrierung</span>
            <span
              className={cn(
                'ml-auto inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#111114] px-2.5 py-1 text-[11px] font-medium',
                kalibrierungAktiv ? 'text-amber-200' : 'text-zinc-400',
              )}
            >
              <span
                className={cn('size-1.5 shrink-0 rounded-full', kalibrierungAktiv ? 'bg-amber-400' : 'bg-zinc-500')}
                aria-hidden="true"
              />
              <span>{kalibrierungAktiv ? 'Aktiv' : 'Inaktiv'}</span>
            </span>
          </div>
          <p className="mt-2 text-[13px] leading-snug text-zinc-400">
            {kalibrierungAktiv
              ? 'Das Testbild läuft aktuell auf der Videowand.'
              : 'Zeigt ein Testbild auf der Wand, um Bezel und Ausrichtung zu prüfen.'}
          </p>
          <button
            type="button"
            disabled={controller.busy}
            onClick={() => {
              if (kalibrierungAktiv) {
                void controller.handleToggleCalibration(false);
              } else {
                setConfirmTestbildOpen(true);
              }
            }}
            className={cn('mt-3 w-full', kalibrierungAktiv ? adminMobileUi.btnSecondary : adminMobileUi.btnPrimary)}
          >
            {kalibrierungAktiv ? 'Testbild beenden' : 'Testbild aktivieren'}
          </button>
        </div>

        <div className={adminMobileUi.card}>
          <div className="flex items-center gap-2">
            <WarningTriangle className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
            <span className={adminMobileUi.sectionLabel}>Notfall-Beitrag</span>
          </div>
          <p className={cn('mt-2 truncate text-[14px] font-medium', notfallTitel ? 'text-zinc-100' : 'text-zinc-500')}>
            {notfallTitel ?? 'Keiner gesetzt'}
          </p>
          <p className="mt-1 text-[12px] leading-snug text-zinc-500">
            Wird auf der Wand gezeigt, wenn die Warteschlange leer ist.
          </p>
          <button type="button" onClick={onOpenMehr} className={cn('mt-3 w-full', adminMobileUi.btnSecondary)}>
            Einstellen
          </button>
        </div>
      </section>

      {/* Enlarged preview */}
      <MobileBottomSheet
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        title="Live-Vorschau"
        subtitle={heartbeat ? `Lebenszeichen: ${heartbeat}` : undefined}
        maxHeightVh={92}
      >
        <div className="flex flex-col gap-3">
          {hasPreviewImage ? (
            <img
              src={previewSrc}
              alt="Live-Vorschau der Videowand"
              className="block w-full rounded-xl border border-white/10 bg-black"
            />
          ) : (
            <div className="flex aspect-video items-center justify-center rounded-xl border border-dashed border-white/10 px-4 text-center text-[13px] text-zinc-500">
              Noch kein Live-Vorschaubild vom Player.
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill label={online ? 'Online' : 'Offline'} dotClass={online ? 'bg-emerald-400' : 'bg-red-400'} />
            <StatusPill
              label={playerStatus?.ndiActive ? 'NDI aktiv' : 'NDI inaktiv'}
              dotClass={playerStatus?.ndiActive ? 'bg-emerald-400' : 'bg-zinc-500'}
            />
          </div>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefreshPreview()}
            className={cn('w-full', adminMobileUi.btnSecondary)}
          >
            <Refresh className="size-4" aria-hidden="true" />
            <span>{refreshing ? 'Wird aktualisiert …' : 'Aktualisieren'}</span>
          </button>
        </div>
      </MobileBottomSheet>

      <AdminConfirmSheet
        open={confirmTestbildOpen}
        onOpenChange={setConfirmTestbildOpen}
        title="Testbild aktivieren"
        description="Auf der Videowand wird ein Kalibrierungs-Testbild angezeigt, bis du es wieder beendest."
        confirmLabel="Testbild aktivieren"
        busy={controller.busy}
        onConfirm={async () => {
          const ok = await controller.handleToggleCalibration(true);
          if (ok) setConfirmTestbildOpen(false);
        }}
      />
    </div>
  );
}
