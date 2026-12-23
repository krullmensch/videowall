import { useEffect, useState } from 'react';
import { formatAbspielzeitraum } from '@videowand/shared';
import type { BeitragDetailResponse } from '@videowand/shared';
import { Calendar, Check, Eye, MailIn, Xmark } from 'iconoir-react';
import type { AdminDashboardController } from '../../../hooks/useAdminDashboardController';
import { cn } from '../../../lib/ui';
import { MobileBottomSheet } from '../../mobile/MobileBottomSheet';
import { adminMobileUi } from './adminMobileUi';
import { AdminConfirmSheet, AdminDateRangeSheet } from './AdminMobileSheets';
import { AdminMobileWallPreview } from './AdminMobileWallPreview';

export interface AdminMobileEingangProps {
  controller: AdminDashboardController;
}

function MetaRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="shrink-0 text-[12px] text-zinc-500">{label}</span>
      <span className={cn('min-w-0 break-words text-right text-[13px] text-zinc-200', mono && 'font-mono tabular-nums')}>
        {value}
      </span>
    </div>
  );
}

/**
 * „Eingang“ tab: pending submissions with a near-fullscreen moderation sheet.
 * The sheet pauses background polling (`mobilePreviewOpen`) and auto-advances to the
 * next pending item after approve/reject.
 */
export function AdminMobileEingang({ controller }: AdminMobileEingangProps) {
  // Snapshot of the open submission: survives the dashboard reload that follows an action.
  const [openEntry, setOpenEntry] = useState<BeitragDetailResponse | null>(null);
  const [previewLoaded, setPreviewLoaded] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [dateOpen, setDateOpen] = useState(false);

  const detailOpen = openEntry !== null;

  // Pause the 5 s dashboard polling while the moderation sheet is open.
  useEffect(() => {
    if (!detailOpen) return;
    controller.setMobilePreviewOpen(true);
    return () => controller.setMobilePreviewOpen(false);
  }, [detailOpen, controller.setMobilePreviewOpen]);

  // Never leave the polling pause behind on unmount.
  useEffect(() => () => controller.setMobilePreviewOpen(false), [controller.setMobilePreviewOpen]);

  const dashboard = controller.dashboard;

  // Nach einer Änderung (z. B. Konflikt beim Freigeben) zeigt das Sheet den neuen Stand.
  useEffect(() => {
    setOpenEntry((cur) => {
      const fresh = cur && dashboard?.eingang.find((e) => e.beitrag.id === cur.beitrag.id);
      return fresh && fresh.beitrag.aktualisiertAm !== cur.beitrag.aktualisiertAm ? fresh : cur;
    });
  }, [dashboard]);

  if (!dashboard) return null;

  const openDetail = (entry: BeitragDetailResponse) => {
    setPreviewLoaded(false);
    setRejectOpen(false);
    setDateOpen(false);
    setOpenEntry(entry);
  };

  const closeDetail = () => {
    setPreviewLoaded(false);
    setRejectOpen(false);
    setDateOpen(false);
    setOpenEntry(null);
  };

  /** Moves the sheet to the next pending item (or closes it when the list is exhausted). */
  const advanceAfterAction = (id: string) => {
    const list = controller.dashboard?.eingang ?? [];
    const rest = list.filter((e) => e.beitrag.id !== id);
    if (rest.length === 0) {
      closeDetail();
      return;
    }
    const idx = list.findIndex((e) => e.beitrag.id === id);
    const next = idx >= 0 ? rest[Math.min(idx, rest.length - 1)] : rest[0];
    setPreviewLoaded(false);
    setRejectOpen(false);
    setDateOpen(false);
    setOpenEntry(next);
  };

  const handleApprove = async (id: string) => {
    const ok = await controller.handleApprove(id);
    if (ok) advanceAfterAction(id);
  };

  return (
    <div className="flex flex-col gap-3">
      {dashboard.eingang.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-white/10 px-4 py-10 text-center">
          <MailIn className="size-6 text-zinc-600" aria-hidden="true" />
          <p className="text-[13px] text-zinc-500">Keine offenen Einreichungen vorhanden.</p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2.5" aria-label="Offene Einreichungen">
          {dashboard.eingang.map((entry) => {
            const b = entry.beitrag;
            const zeitraum = formatAbspielzeitraum(b.abspielVon, b.abspielBis);
            return (
              <li key={b.id}>
                <button
                  type="button"
                  onClick={() => openDetail(entry)}
                  className={cn(
                    adminMobileUi.card,
                    'flex w-full touch-manipulation flex-col gap-1 text-left transition-colors active:bg-white/[0.06]',
                  )}
                >
                  <span className="truncate text-[15px] font-semibold text-zinc-100">{b.titel}</span>
                  <span className="truncate text-[12px] text-zinc-400">
                    {b.einreicherName} · <span className="font-mono tabular-nums">{b.dauer.toFixed(1)} s</span> ·{' '}
                    {entry.assets.length} Medien
                  </span>
                  <span className="text-[11px] text-zinc-500">
                    Eingereicht am {new Date(b.erstelltAm).toLocaleDateString('de-DE')}
                  </span>
                  {zeitraum && <span className="truncate text-[11px] text-zinc-500">Abspielzeitraum: {zeitraum}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <MobileBottomSheet
        open={detailOpen}
        onOpenChange={(next) => {
          if (!next) closeDetail();
        }}
        title={openEntry?.beitrag.titel ?? 'Einreichung'}
        subtitle={openEntry ? `Von ${openEntry.beitrag.einreicherName}` : undefined}
        maxHeightVh={94}
        footer={
          openEntry ? (
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={controller.busy}
                onClick={() => setRejectOpen(true)}
                className={cn(adminMobileUi.btnDanger, 'min-h-[48px]')}
              >
                <Xmark className="size-4" aria-hidden="true" />
                <span>Ablehnen</span>
              </button>
              <button
                type="button"
                disabled={controller.busy}
                onClick={() => void handleApprove(openEntry.beitrag.id)}
                className={cn(adminMobileUi.btnPrimary, 'min-h-[48px]')}
              >
                <Check className="size-4" aria-hidden="true" />
                <span>Freigeben</span>
              </button>
            </div>
          ) : undefined
        }
      >
        {openEntry && (
          <div className="flex flex-col gap-3.5">
            {/* Das Fehlerbanner der Shell liegt hinter dem Sheet. */}
            {controller.error && (
              <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/15 px-3 py-2 text-[13px] text-red-200">
                {controller.error}
              </p>
            )}
            {previewLoaded ? (
              <AdminMobileWallPreview
                bezelPx={dashboard.einstellungen.bezelPx}
                timeline={openEntry.beitrag.timeline}
                assets={openEntry.assets}
              />
            ) : (
              <button
                type="button"
                onClick={() => setPreviewLoaded(true)}
                className={cn('w-full min-h-[48px]', adminMobileUi.btnSecondary)}
              >
                <Eye className="size-4" aria-hidden="true" />
                <span>Vorschau laden</span>
              </button>
            )}

            <div className={cn(adminMobileUi.cardInner, 'flex flex-col gap-2')}>
              <MetaRow label="Einreichende Person" value={openEntry.beitrag.einreicherName} />
              {openEntry.beitrag.kontakt && <MetaRow label="Kontakt" value={openEntry.beitrag.kontakt} />}
              <MetaRow label="Dauer" value={`${openEntry.beitrag.dauer.toFixed(1)} s`} mono />
              <MetaRow label="Eingereicht" value={new Date(openEntry.beitrag.erstelltAm).toLocaleString('de-DE')} />
              <MetaRow label="Medien" value={String(openEntry.assets.length)} mono />
            </div>

            <div className={cn(adminMobileUi.cardInner, 'flex flex-col gap-2.5')}>
              <div className="flex items-baseline justify-between gap-3">
                <span className={adminMobileUi.sectionLabel}>Abspielzeitraum</span>
                <span className="min-w-0 truncate text-[13px] font-medium text-zinc-200">
                  {formatAbspielzeitraum(openEntry.beitrag.abspielVon, openEntry.beitrag.abspielBis) ?? 'Unbegrenzt'}
                </span>
              </div>
              <button
                type="button"
                disabled={controller.busy}
                onClick={() => setDateOpen(true)}
                className={cn('w-full', adminMobileUi.btnSecondary)}
              >
                <Calendar className="size-4" aria-hidden="true" />
                <span>Zeitraum ändern</span>
              </button>
            </div>
          </div>
        )}
      </MobileBottomSheet>

      <AdminConfirmSheet
        open={rejectOpen}
        onOpenChange={setRejectOpen}
        title="Einreichung ablehnen"
        description="Der Beitrag wird abgelehnt und aus dem Eingang entfernt. Das kann nicht rückgängig gemacht werden."
        detail={openEntry?.beitrag.titel}
        confirmLabel="Ablehnen"
        destructive
        busy={controller.busy}
        onConfirm={async () => {
          if (!openEntry) return;
          const id = openEntry.beitrag.id;
          const ok = await controller.handleReject(id);
          if (ok) {
            setRejectOpen(false);
            advanceAfterAction(id);
          }
        }}
      />

      <AdminDateRangeSheet
        open={dateOpen && openEntry !== null}
        onOpenChange={setDateOpen}
        title="Abspielzeitraum"
        initialVon={openEntry?.beitrag.abspielVon ?? ''}
        initialBis={openEntry?.beitrag.abspielBis ?? ''}
        busy={controller.busy}
        onSave={async (von, bis) => {
          if (!openEntry) return;
          const id = openEntry.beitrag.id;
          const ok = await controller.handleSaveBeitragDates(id, von, bis);
          if (!ok) return;
          setDateOpen(false);
          setOpenEntry((cur) =>
            cur && cur.beitrag.id === id
              ? {
                  ...cur,
                  beitrag: { ...cur.beitrag, abspielVon: von ?? undefined, abspielBis: bis ?? undefined },
                }
              : cur,
          );
        }}
      />
    </div>
  );
}
