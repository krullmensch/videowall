import { useEffect, useState, type ReactNode } from 'react';
import { localIsoDate, validateAbspielzeitraum } from '@videowand/shared';
import { cn } from '../../../lib/ui';
import { MobileBottomSheet } from '../../mobile/MobileBottomSheet';
import { WeekdayPicker } from '../WeekdayPicker';
import { adminMobileUi } from './adminMobileUi';

// ---------------------------------------------------------------------------
// AdminConfirmSheet
// ---------------------------------------------------------------------------

export interface AdminConfirmSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** Highlighted item title/info shown in a bordered box under the description. */
  detail?: string;
  /** Optional extra content (e.g. a form field) below `detail`. */
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  /** Failure of the last attempt; the error banner of the shell is hidden behind the sheet. */
  error?: string | null;
  onConfirm: () => void | Promise<void>;
}

/** Matte confirm dialog as a bottom sheet; buttons stacked in the sheet footer (safe-area aware). */
export function AdminConfirmSheet({
  open,
  onOpenChange,
  title,
  description,
  detail,
  children,
  confirmLabel,
  cancelLabel = 'Abbrechen',
  destructive = false,
  busy = false,
  error,
  onConfirm,
}: AdminConfirmSheetProps) {
  return (
    <MobileBottomSheet
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
      title={title}
      footer={
        <div className="flex flex-col gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void onConfirm()}
            className={cn('w-full', destructive ? adminMobileUi.btnDangerSolid : adminMobileUi.btnPrimary)}
          >
            {confirmLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onOpenChange(false)}
            className={cn('w-full', adminMobileUi.btnSecondary)}
          >
            {cancelLabel}
          </button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[14px] leading-relaxed text-zinc-300">{description}</p>
        {detail && (
          <div className={adminMobileUi.cardInner}>
            <p className="truncate text-[14px] font-medium text-zinc-100">{detail}</p>
          </div>
        )}
        {children}
        {error && (
          <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/15 px-3 py-2 text-[13px] text-red-200">
            {error}
          </p>
        )}
      </div>
    </MobileBottomSheet>
  );
}

// ---------------------------------------------------------------------------
// AdminActionSheet
// ---------------------------------------------------------------------------

export interface AdminActionSheetItem {
  id: string;
  label: string;
  icon?: ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  onSelect: () => void | Promise<void>;
}

export interface AdminActionSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  items: AdminActionSheetItem[];
}

function ActionRow({ item, busy, onPick }: { item: AdminActionSheetItem; busy: boolean; onPick: (item: AdminActionSheetItem) => void }) {
  return (
    <button
      type="button"
      disabled={busy || item.disabled}
      onClick={() => onPick(item)}
      className={cn(
        'flex min-h-[48px] w-full touch-manipulation items-center gap-3 rounded-xl px-3.5 text-left text-[15px] font-medium transition-colors disabled:opacity-40 disabled:pointer-events-none',
        item.destructive ? 'text-red-300 active:bg-red-500/10' : 'text-zinc-100 active:bg-white/[0.06]',
      )}
    >
      {item.icon && (
        <span className={cn('size-5 shrink-0', item.destructive ? 'text-red-400' : 'text-zinc-400')} aria-hidden="true">
          {item.icon}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
    </button>
  );
}

/** Bottom sheet action list; destructive items are separated below a hairline. */
export function AdminActionSheet({ open, onOpenChange, title, subtitle, items }: AdminActionSheetProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const busy = busyId !== null;

  const safeClose = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange(next);
  };

  const pick = async (item: AdminActionSheetItem) => {
    if (busy) return;
    setBusyId(item.id);
    onOpenChange(false);
    try {
      await item.onSelect();
    } finally {
      setBusyId(null);
    }
  };

  const normal = items.filter((i) => !i.destructive);
  const destructive = items.filter((i) => i.destructive);

  return (
    <MobileBottomSheet open={open} onOpenChange={safeClose} title={title} subtitle={subtitle}>
      <div className="flex flex-col gap-0.5 py-0.5">
        {normal.map((item) => (
          <ActionRow key={item.id} item={item} busy={busy} onPick={(i) => void pick(i)} />
        ))}
        {destructive.length > 0 && (
          <>
            <div className="my-1.5 h-px bg-white/10" aria-hidden="true" />
            {destructive.map((item) => (
              <ActionRow key={item.id} item={item} busy={busy} onPick={(i) => void pick(i)} />
            ))}
          </>
        )}
      </div>
    </MobileBottomSheet>
  );
}

// ---------------------------------------------------------------------------
// AdminDateRangeSheet
// ---------------------------------------------------------------------------

export interface AdminDateRangeSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  initialVon?: string;
  initialBis?: string;
  initialWochentage?: number[] | null;
  busy?: boolean;
  onSave: (von: string | null, bis: string | null, wochentage: number[] | null) => void | Promise<void>;
}

/** Bottom sheet for the optional Abspielzeitraum (`von` / `bis`) and weekdays, local draft while open. */
export function AdminDateRangeSheet({
  open,
  onOpenChange,
  title = 'Abspielzeitraum',
  initialVon = '',
  initialBis = '',
  initialWochentage = null,
  busy = false,
  onSave,
}: AdminDateRangeSheetProps) {
  const [von, setVon] = useState(initialVon);
  const [bis, setBis] = useState(initialBis);
  const [wochentage, setWochentage] = useState(initialWochentage);
  // A dashboard reload hands over a new array with the same days; only real changes may reset the draft.
  const wochentageKey = (initialWochentage ?? []).join();

  // Re-initialize the local draft every time the sheet opens.
  useEffect(() => {
    if (open) {
      setVon(initialVon);
      setBis(initialBis);
      setWochentage(initialWochentage);
    }
  }, [open, initialVon, initialBis, wochentageKey]);

  const rangeResult = validateAbspielzeitraum(von || null, bis || null);
  const invalid = !rangeResult.valid;

  const safeClose = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange(next);
  };

  const chipBase =
    'inline-flex min-h-[40px] items-center justify-center rounded-full border px-3.5 text-[13px] font-medium touch-manipulation transition-colors';

  return (
    <MobileBottomSheet
      open={open}
      onOpenChange={safeClose}
      title={title}
      footer={
        <button
          type="button"
          disabled={busy || invalid}
          onClick={() => void onSave(von || null, bis || null, wochentage)}
          className={cn('min-h-[48px] w-full', adminMobileUi.btnPrimary)}
        >
          Speichern
        </button>
      }
    >
      <div className="flex flex-col gap-3.5">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setVon(localIsoDate())}
            className={cn(chipBase, adminMobileUi.pillInactive)}
          >
            Ab heute
          </button>
          <button
            type="button"
            disabled={von === '' && bis === '' && wochentage === null}
            onClick={() => {
              setVon('');
              setBis('');
              setWochentage(null);
            }}
            className={cn(chipBase, adminMobileUi.pillInactive, 'disabled:opacity-40 disabled:pointer-events-none')}
          >
            Zurücksetzen
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <label className="flex flex-col gap-1.5">
            <span className={adminMobileUi.sectionLabel}>Von</span>
            <input
              id="admin-mobile-von"
              type="date"
              value={von}
              onChange={(e) => setVon(e.target.value)}
              className={adminMobileUi.input}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={adminMobileUi.sectionLabel}>Bis</span>
            <input
              id="admin-mobile-bis"
              type="date"
              value={bis}
              onChange={(e) => setBis(e.target.value)}
              className={adminMobileUi.input}
            />
          </label>
        </div>

        <WeekdayPicker value={wochentage} onChange={setWochentage} disabled={busy} />

        {invalid && (
          <p role="alert" className="text-[13px] leading-snug text-red-400">
            {rangeResult.error}
          </p>
        )}
      </div>
    </MobileBottomSheet>
  );
}
