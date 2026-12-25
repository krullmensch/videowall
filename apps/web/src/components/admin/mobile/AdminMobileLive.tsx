import { useEffect, useState } from 'react';
import { Eye, Refresh, WarningTriangle } from 'iconoir-react';
import type { AdminDashboardController } from '../../../hooks/useAdminDashboardController';
import {
  deriveDashboardView,
  formatClock,
  formatRelativeHeartbeat,
  formatTime,
  ndiBadge,
} from '../../../lib/adminFormat';
import { cn } from '../../../lib/ui';
import { MobileBottomSheet } from '../../mobile/MobileBottomSheet';
import { LiveWallPreview } from '../LiveWallPreview';
import { adminMobileUi } from './adminMobileUi';

export interface AdminMobileLiveProps {
  controller: AdminDashboardController;
  onOpenMehr: () => void;
}

/** Relative heartbeat stays honest without a full dashboard reload. */
const HEARTBEAT_TICK_MS = 15_000;

function StatusPill({ label, dotClass }: { label: string; dotClass: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#111114] px-2.5 py-1 text-[12px] font-medium text-zinc-300">
      <span className={cn('size-1.5 shrink-0 rounded-full', dotClass)} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

/**
 * „Live“ tab: online/NDI state, tappable live preview, current playback plus the
 * Notfall-Beitrag quick control (calibration lives in „Mehr“ and the global banner).
 */
export function AdminMobileLive({ controller, onOpenMehr }: AdminMobileLiveProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [previewOpen, setPreviewOpen] = useState(false);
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
  const ndi = ndiBadge(playerStatus, online);
  const heartbeat = playerStatus ? formatRelativeHeartbeat(playerStatus.updatedAt, nowMs) : null;

  const titleTone = online ? 'text-zinc-100' : 'text-zinc-400';
  const positionText = online
    ? `${formatTime(playbackPos)} / ${formatTime(playbackDuration)}`
    : `Stand: ${formatTime(playbackPos)} von ${formatTime(playbackDuration)}`;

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
          label={ndi.label}
          dotClass={ndi.dotClass}
        />
        <span className="font-mono text-[12px] tabular-nums text-zinc-500">
          {heartbeat ? `Lebenszeichen: ${heartbeat}` : 'Kein Lebenszeichen'}
        </span>
      </div>

      {/* Live preview — tap to enlarge */}
      <button
        type="button"
        onClick={() => setPreviewOpen(true)}
        aria-label="Live-Vorschau vergrößern"
        className="relative block w-full touch-manipulation text-left transition-opacity active:opacity-80"
      >
        <LiveWallPreview previewKey={controller.refreshKey} paused={previewOpen} />
        <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-1 text-[12px] font-medium text-zinc-200 backdrop-blur-sm">
          <Eye className="size-3.5" aria-hidden="true" />
          <span>Vergrößern</span>
        </span>
      </button>

      {/* Aktuelle Ausspielung */}
      <section aria-labelledby="mobile-live-jetzt" className={cn(adminMobileUi.card, 'flex flex-col gap-2.5')}>
        {/* Offline nothing may look live: the last report is named as such, without a progress bar. */}
        <h2 id="mobile-live-jetzt" className={cn(adminMobileUi.sectionLabel, !online && 'text-[12px] text-amber-200')}>
          {online ? 'Aktuelle Ausspielung' : heartbeat ? `Zuletzt gemeldet: ${heartbeat}` : 'Zuletzt gemeldet'}
        </h2>

        {aktuelleStory ? (
          <div className="flex flex-col gap-1.5">
            <p className={cn('text-[15px] font-semibold', titleTone)}>
              Instagram Story · @{aktuelleStory.channelHandle}
            </p>
            <p className="font-mono text-[12px] tabular-nums text-zinc-400">
              {positionText}
            </p>
          </div>
        ) : aktuellerBeitrag ? (
          <div className="flex flex-col gap-1.5">
            <p className={cn('text-[15px] font-semibold', titleTone)}>{aktuellerBeitrag.titel}</p>
            <p className="text-[12px] text-zinc-400">
              Von <span className="text-zinc-200">{aktuellerBeitrag.einreicherName}</span>
            </p>
            <p className="font-mono text-[12px] tabular-nums text-zinc-400">
              {positionText}
            </p>
          </div>
        ) : (
          <p className="text-[13px] text-zinc-500">
            {online ? 'Aktuell kein Beitrag gemeldet.' : 'Kein Beitrag gemeldet.'}
          </p>
        )}

        {online && (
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
        )}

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
            <p className="text-[12px] text-zinc-500">
              {online ? 'Kein nächster Beitrag geplant.' : 'Unbekannt, solange die Wand offline ist.'}
            </p>
          )}
        </div>
      </section>

      {/* Quick controls */}
      <section aria-label="Schnellzugriff" className="flex flex-col gap-3">
        <div className={adminMobileUi.card}>
          <div className="flex items-center gap-2">
            <WarningTriangle className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />
            <span className={adminMobileUi.sectionLabel}>Notfall-Beitrag</span>
          </div>
          <p className={cn('mt-2 truncate text-[14px] font-medium', notfallTitel ? 'text-zinc-100' : 'text-zinc-500')}>
            {notfallTitel ?? 'Keiner gesetzt'}
          </p>
          <p className="mt-1 text-[12px] leading-snug text-zinc-400">
            Wird auf der Wand gezeigt, wenn kein Beitrag aktiv ist.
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
          <LiveWallPreview previewKey={controller.refreshKey} />
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill label={online ? 'Online' : 'Offline'} dotClass={online ? 'bg-emerald-400' : 'bg-red-400'} />
            <StatusPill
              label={ndi.label}
              dotClass={ndi.dotClass}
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
    </div>
  );
}
