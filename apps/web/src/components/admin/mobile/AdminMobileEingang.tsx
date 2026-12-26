import { useEffect, useState, type ReactNode } from 'react';
import { formatAbspielWochentage, formatAbspielzeitraum } from '@videowand/shared';
import type { Beitrag, BeitragDetailResponse } from '@videowand/shared';
import { Calendar, Check, MailIn, MediaImage, Xmark } from 'iconoir-react';
import { assetFileUrl, assetVideoPosterUrl } from '../../../api/client';
import type { AdminDashboardController } from '../../../hooks/useAdminDashboardController';
import { REJECTION_REASON_PRESETS, firstPreviewAsset, kontaktHref, timelineAssets } from '../../../lib/adminFormat';
import { cn } from '../../../lib/ui';
import { MobileBottomSheet } from '../../mobile/MobileBottomSheet';
import { PreviewProcessingStatus } from '../../PreviewProcessingStatus';
import { DauerAngabe } from '../DauerAngabe';
import { adminMobileUi } from './adminMobileUi';
import { AdminConfirmSheet, AdminDateRangeSheet } from './AdminMobileSheets';
import { AdminMobileWallPreview } from './AdminMobileWallPreview';

export interface AdminMobileEingangProps {
  controller: AdminDashboardController;
}

type RejectTarget = Pick<Beitrag, 'id' | 'titel' | 'aktualisiertAm'>;

/** Buttons stay locked this long after the sheet moved on, so a double tap cannot hit the next submission. */
const ADVANCE_COOLDOWN_MS = 800;

/** 56×36 thumbnail of the first clip; an icon if there is no picture or it fails to load. */
function EingangThumbnail({ entry }: { entry: BeitragDetailResponse }) {
  const asset = firstPreviewAsset(entry.assets, entry.beitrag.timeline);
  const src = asset && (asset.typ === 'video' ? assetVideoPosterUrl(asset.id) : assetFileUrl(asset.id));
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return (
    <span className="flex h-9 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md border border-white/10 bg-[#050507]">
      {src && src !== failedSrc ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(src)}
          className="size-full object-cover"
        />
      ) : (
        <MediaImage className="size-4 text-zinc-600" aria-hidden="true" />
      )}
    </span>
  );
}

function KontaktValue({ kontakt }: { kontakt: string }) {
  const href = kontaktHref(kontakt);
  if (!href) return <>{kontakt}</>;
  return (
    <a href={href} className="touch-manipulation text-sky-300 underline underline-offset-2 active:text-sky-200">
      {kontakt}
    </a>
  );
}

function MetaRow({ label, value, mono = false }: { label: string; value: ReactNode; mono?: boolean }) {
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
  // Stand beim Öffnen der Rückfrage: Ein Neuladen währenddessen darf nicht ändern, was abgelehnt wird.
  const [rejectTarget, setRejectTarget] = useState<RejectTarget | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [advanceCooldown, setAdvanceCooldown] = useState(false);
  /** Covers the renders between `controller.busy` ending and the sheet moving on. */
  const [actionPending, setActionPending] = useState(false);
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

  useEffect(() => {
    if (!advanceCooldown) return;
    const timer = setTimeout(() => setAdvanceCooldown(false), ADVANCE_COOLDOWN_MS);
    return () => clearTimeout(timer);
  }, [advanceCooldown]);

  const dashboard = controller.dashboard;

  // Nach einer Änderung (z. B. Konflikt beim Freigeben) zeigt das Sheet den neuen Stand.
  useEffect(() => {
    setOpenEntry((cur) => {
      const fresh = cur && dashboard?.eingang.find((e) => e.beitrag.id === cur.beitrag.id);
      return fresh && fresh.beitrag.aktualisiertAm !== cur.beitrag.aktualisiertAm ? fresh : cur;
    });
  }, [dashboard]);

  if (!dashboard) return null;

  // Während einer Aktion verschwindet der Beitrag regulär; erst danach ist sein Fehlen eine Meldung wert.
  const stillInEingang =
    openEntry !== null && dashboard.eingang.some((e) => e.beitrag.id === openEntry.beitrag.id);
  const busy = controller.busy || actionPending;
  const actionsDisabled = busy || advanceCooldown || !stillInEingang;

  /** Shows an entry (or none) and drops everything that belonged to the previous one. */
  const showEntry = (entry: BeitragDetailResponse | null, cooldown = false) => {
    setRejectTarget(null);
    setRejectReason('');
    setDateOpen(false);
    setAdvanceCooldown(cooldown);
    setOpenEntry(entry);
  };

  /** Moves the sheet to the next pending item (or closes it when the list is exhausted). */
  const advanceAfterAction = (id: string) => {
    const list = controller.dashboard?.eingang ?? [];
    const rest = list.filter((e) => e.beitrag.id !== id);
    if (rest.length === 0) {
      showEntry(null);
      return;
    }
    const idx = list.findIndex((e) => e.beitrag.id === id);
    const next = idx >= 0 ? rest[Math.min(idx, rest.length - 1)] : rest[0];
    showEntry(next, true);
  };

  /** Runs approve/reject and moves on in the same render that ends `actionPending`. */
  const runAndAdvance = async (id: string, action: () => Promise<boolean>): Promise<boolean> => {
    setActionPending(true);
    let ok = false;
    try {
      ok = await action();
    } finally {
      setActionPending(false);
    }
    if (ok) advanceAfterAction(id);
    return ok;
  };

  const handleApprove = ({ id, aktualisiertAm }: Beitrag) =>
    runAndAdvance(id, () => controller.handleApprove(id, aktualisiertAm));

  const openReject = ({ id, titel, aktualisiertAm }: Beitrag) => setRejectTarget({ id, titel, aktualisiertAm });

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
                  onClick={() => showEntry(entry)}
                  className={cn(
                    adminMobileUi.card,
                    'flex w-full touch-manipulation items-start gap-3 text-left transition-colors active:bg-white/[0.06]',
                  )}
                >
                  <EingangThumbnail entry={entry} />
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="line-clamp-2 text-[15px] leading-snug font-semibold text-zinc-100">{b.titel}</span>
                    <span className="flex min-w-0 gap-1 text-[12px] text-zinc-400">
                      <span className="truncate">{b.einreicherName}</span>
                      {/* Nur der Name wird gekürzt, damit die Längenmarke sichtbar bleibt. */}
                      <span className="shrink-0 whitespace-nowrap">
                        · <DauerAngabe sekunden={b.dauer} /> · {entry.assets.length}{' '}
                        {entry.assets.length === 1 ? 'Medium' : 'Medien'}
                      </span>
                    </span>
                    <span className="text-[12px] text-zinc-500">
                      Eingereicht am {new Date(b.eingereichtAm ?? b.erstelltAm).toLocaleDateString('de-DE')}
                    </span>
                    {zeitraum && <span className="text-[12px] text-zinc-500">Abspielzeitraum: {zeitraum}</span>}
                    {formatAbspielWochentage(b.abspielWochentage) && (
                      <span className="text-[12px] text-zinc-500">
                        Wochentage: {formatAbspielWochentage(b.abspielWochentage)}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <MobileBottomSheet
        open={detailOpen}
        onOpenChange={(next) => {
          if (!next) showEntry(null);
        }}
        title={openEntry?.beitrag.titel ?? 'Einreichung'}
        subtitle={openEntry ? `Von ${openEntry.beitrag.einreicherName}` : undefined}
        maxHeightVh={94}
        footer={
          openEntry ? (
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => openReject(openEntry.beitrag)}
                className={cn(adminMobileUi.btnDanger, 'min-h-[48px]')}
              >
                <Xmark className="size-4" aria-hidden="true" />
                <span>Ablehnen</span>
              </button>
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => void handleApprove(openEntry.beitrag)}
                className={cn(adminMobileUi.btnPrimary, 'min-h-[48px]')}
              >
                <Check className="size-4" aria-hidden="true" />
                <span>{advanceCooldown ? 'Lädt nächsten…' : 'Freigeben'}</span>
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
            {!stillInEingang && !busy && (
              <p role="alert" className="rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[13px] text-amber-200">
                Dieser Beitrag ist nicht mehr im Eingang.
              </p>
            )}
            <AdminMobileWallPreview
              key={openEntry.beitrag.id}
              bezelPx={dashboard.einstellungen.bezelPx}
              timeline={openEntry.beitrag.timeline}
              assets={openEntry.assets}
            />
            <PreviewProcessingStatus
              key={`status-${openEntry.beitrag.id}`}
              videos={timelineAssets(openEntry.assets, openEntry.beitrag.timeline)}
            />

            <div className={cn(adminMobileUi.cardInner, 'flex flex-col gap-2')}>
              <MetaRow label="Einreichende Person" value={openEntry.beitrag.einreicherName} />
              {openEntry.beitrag.kontakt && (
                <MetaRow label="Kontakt" value={<KontaktValue kontakt={openEntry.beitrag.kontakt} />} />
              )}
              <MetaRow label="Dauer" value={<DauerAngabe sekunden={openEntry.beitrag.dauer} />} />
              <MetaRow
                label="Eingereicht"
                value={new Date(openEntry.beitrag.eingereichtAm ?? openEntry.beitrag.erstelltAm).toLocaleString('de-DE')}
              />
              <MetaRow label="Medien" value={String(openEntry.assets.length)} mono />
            </div>

            <div className={cn(adminMobileUi.cardInner, 'flex flex-col gap-2.5')}>
              <div className="flex items-baseline justify-between gap-3">
                <span className={adminMobileUi.sectionLabel}>Abspielzeitraum</span>
                <span className="min-w-0 truncate text-[13px] font-medium text-zinc-200">
                  {formatAbspielzeitraum(openEntry.beitrag.abspielVon, openEntry.beitrag.abspielBis) ?? 'Unbegrenzt'}
                </span>
              </div>
              {formatAbspielWochentage(openEntry.beitrag.abspielWochentage) && (
                <p className="text-[13px] text-zinc-400">
                  Wochentage: {formatAbspielWochentage(openEntry.beitrag.abspielWochentage)}
                </p>
              )}
              <button
                type="button"
                disabled={busy}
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
        open={rejectTarget !== null}
        onOpenChange={(next) => {
          if (!next) setRejectTarget(null);
        }}
        title="Einreichung ablehnen"
        description="Der Beitrag wird aus dem Eingang entfernt. Du findest ihn danach unter „Mehr“ bei „Archiv & Abgelehnt“. Die Begründung wird auf der Statusseite des Beitrags angezeigt."
        detail={rejectTarget?.titel}
        confirmLabel="Ablehnen"
        destructive
        busy={busy}
        onConfirm={async () => {
          if (!rejectTarget) return;
          const { id, aktualisiertAm } = rejectTarget;
          const ok = await runAndAdvance(id, () =>
            controller.handleReject(id, rejectReason.trim() || null, aktualisiertAm),
          );
          // Fehler und neuer Stand stehen im Sheet darunter; der getippte Grund bleibt für den nächsten Versuch.
          if (!ok) setRejectTarget(null);
        }}
      >
        <div className="flex flex-wrap gap-2" role="group" aria-label="Häufige Gründe">
          {REJECTION_REASON_PRESETS.map((preset) => {
            const active = rejectReason === preset;
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={active}
                disabled={busy}
                onClick={() => setRejectReason(active ? '' : preset)}
                className={cn(
                  'inline-flex min-h-[40px] items-center rounded-full border px-3.5 text-left text-[13px] font-medium touch-manipulation transition-colors disabled:opacity-40',
                  active ? adminMobileUi.pillActive : adminMobileUi.pillInactive,
                )}
              >
                {preset}
              </button>
            );
          })}
        </div>
        <textarea
          aria-label="Ablehnungsgrund (optional)"
          placeholder="Ablehnungsgrund (optional)"
          maxLength={500}
          rows={3}
          value={rejectReason}
          disabled={busy}
          onChange={(e) => setRejectReason(e.target.value)}
          className="w-full resize-none rounded-xl border border-white/15 bg-black px-3 py-2.5 text-[16px] text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-white/70 disabled:opacity-50"
        />
      </AdminConfirmSheet>

      <AdminDateRangeSheet
        open={dateOpen && openEntry !== null}
        onOpenChange={setDateOpen}
        title="Abspielzeitraum"
        initialVon={openEntry?.beitrag.abspielVon ?? ''}
        initialBis={openEntry?.beitrag.abspielBis ?? ''}
        initialWochentage={openEntry?.beitrag.abspielWochentage ?? null}
        busy={busy}
        onSave={async (von, bis, wochentage) => {
          if (!openEntry) return;
          const id = openEntry.beitrag.id;
          const ok = await controller.handleSaveBeitragDates(id, von, bis, wochentage);
          if (!ok) return;
          setDateOpen(false);
          setOpenEntry((cur) =>
            cur && cur.beitrag.id === id
              ? {
                  ...cur,
                  beitrag: {
                    ...cur.beitrag,
                    abspielVon: von ?? undefined,
                    abspielBis: bis ?? undefined,
                    abspielWochentage: wochentage ?? undefined,
                  },
                }
              : cur,
          );
        }}
      />
    </div>
  );
}
