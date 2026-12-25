import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { localIsoDate, validateAbspielzeitraum } from '@videowand/shared';
import type { SaveStatus } from '../../hooks/useStudioController';
import { cn, ui } from '../../lib/ui';
import { MobileBottomSheet } from './MobileBottomSheet';

export interface MobileSubmitSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clipCount: number;
  totalDuration: number;
  hasFullWallClips: boolean;
  titel: string;
  einrichterName: string;
  kontakt: string;
  abspielVon: string;
  abspielBis: string;
  onChangeTitel: (v: string) => void;
  onChangeName: (v: string) => void;
  onChangeKontakt: (v: string) => void;
  onChangeAbspielVon: (v: string) => void;
  onChangeAbspielBis: (v: string) => void;
  busy: boolean;
  hasActiveUploads: boolean;
  saveStatus: SaveStatus;
  submitError: string | null;
  fieldErrors: {
    titel?: string;
    einrichterName?: string;
    timeline?: string;
    abspielzeitraum?: string;
  };
  onSubmit: () => void;
}

/** Same wording as the desktop DateRangePicker. */
const MSG_PAST_END = 'Das Enddatum liegt in der Vergangenheit – der Beitrag würde nie abgespielt.';

function formatTotalDuration(seconds: number): string {
  return `${seconds.toFixed(1).replace('.', ',')} s`;
}

function FieldError({ id, message }: { id: string; message: string }) {
  return <p id={id} className="text-[12px] leading-snug text-red-400">{message}</p>;
}

/** Bottom sheet collecting the required submission data and the submit action. */
export function MobileSubmitSheet({
  open,
  onOpenChange,
  clipCount,
  totalDuration,
  hasFullWallClips,
  titel,
  einrichterName,
  kontakt,
  abspielVon,
  abspielBis,
  onChangeTitel,
  onChangeName,
  onChangeKontakt,
  onChangeAbspielVon,
  onChangeAbspielBis,
  busy,
  hasActiveUploads,
  saveStatus,
  submitError,
  fieldErrors,
  onSubmit,
}: MobileSubmitSheetProps) {
  const hasAnyDate = abspielVon !== '' || abspielBis !== '';
  const rangeResult = validateAbspielzeitraum(abspielVon || null, abspielBis || null);
  const rangeError =
    fieldErrors.abspielzeitraum ?? (!rangeResult.valid ? rangeResult.error : undefined);
  // Only a hint: submitting stays possible.
  const endInPast = !rangeError && abspielBis !== '' && abspielBis < localIsoDate();

  // The timeline can only be filled outside the sheet, so its error ends with the first clip.
  const timelineError = clipCount === 0 ? fieldErrors.timeline : undefined;

  // Set by a submit, so that errors cleared while typing never move the focus.
  const focusErrorRef = useRef(false);
  useEffect(() => {
    if (!focusErrorRef.current) return;
    const invalidId = fieldErrors.titel
      ? 'mobile-titel'
      : fieldErrors.einrichterName
        ? 'mobile-name'
        : fieldErrors.abspielzeitraum
          ? 'mobile-von'
          : null;
    if (!invalidId) return;
    focusErrorRef.current = false;
    // The bottom sheet scrolls a focused field into view; native scrolling would also move the page.
    if (open) document.getElementById(invalidId)?.focus({ preventScroll: true });
  }, [fieldErrors, open]);

  const submitLabel = busy
    ? 'Wird eingereicht…'
    : hasActiveUploads
      ? 'Uploads laufen noch…'
      : saveStatus === 'saving'
        ? 'Änderungen werden gespeichert…'
        : 'Beitrag einreichen';
  const submitDisabled = busy || hasActiveUploads || saveStatus === 'saving';

  return (
    <MobileBottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Beitrag einreichen"
      maxHeightVh={90}
      footer={
        <div className="flex flex-col gap-2.5">
          {submitError && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-[13px] leading-snug text-red-300"
            >
              {submitError}
            </div>
          )}
          {timelineError && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-[13px] leading-snug text-red-300"
            >
              {timelineError}
            </div>
          )}
          <button
            type="submit"
            form="mobile-submit-form"
            disabled={submitDisabled}
            className="min-h-[48px] w-full rounded-xl bg-white text-black text-[15px] font-semibold transition-colors hover:bg-zinc-200 active:bg-zinc-300 disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          >
            {submitLabel}
          </button>
        </div>
      }
    >
      <form
        id="mobile-submit-form"
        onSubmit={(e) => {
          e.preventDefault();
          // Closes the keyboard, so that progress and errors in the footer are visible.
          if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
          focusErrorRef.current = true;
          onSubmit();
        }}
        noValidate
      >
        <div className="flex flex-col gap-3.5 pb-1">
          <div className="rounded-xl border border-white/10 bg-[#111114] px-3.5 py-3">
            <p className="text-[14px] font-semibold text-white tabular-nums">
              {clipCount} {clipCount === 1 ? 'Clip' : 'Clips'} · Gesamtdauer{' '}
              {formatTotalDuration(totalDuration)}
            </p>
            <p className={cn('mt-1.5 text-[12px]', totalDuration > 60 ? 'text-amber-300' : 'text-zinc-400')}>
              Empfohlen sind 30–45 Sekunden (max. 60 Sekunden).
            </p>
            <p className="mt-1.5 text-[12px] text-zinc-400">Hinweis: Die Videowand spielt keinen Ton ab.</p>
            {hasFullWallClips && (
              <p className="mt-1.5 text-[12px] text-zinc-400">
                Bei &bdquo;Ganze Wand&ldquo; werden die Stege zwischen den 3 Monitoren berücksichtigt.
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="mobile-titel" className={cn(ui.label, 'text-zinc-300')}>
              Titel *
            </label>
            <input
              id="mobile-titel"
              type="text"
              value={titel}
              onChange={(e) => onChangeTitel(e.target.value)}
              placeholder="z. B. Aktion Sommer 2026"
              aria-invalid={Boolean(fieldErrors.titel)}
              aria-describedby={fieldErrors.titel ? 'mobile-titel-error' : undefined}
              className={cn(ui.input, 'h-11 min-h-[44px] text-[16px]')}
            />
            {fieldErrors.titel && (
              <FieldError id="mobile-titel-error" message={fieldErrors.titel} />
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="mobile-name" className={cn(ui.label, 'text-zinc-300')}>
              Dein Name *
            </label>
            <input
              id="mobile-name"
              type="text"
              value={einrichterName}
              onChange={(e) => onChangeName(e.target.value)}
              placeholder="Vor- und Nachname"
              autoComplete="name"
              aria-invalid={Boolean(fieldErrors.einrichterName)}
              aria-describedby={fieldErrors.einrichterName ? 'mobile-name-error' : undefined}
              className={cn(ui.input, 'h-11 min-h-[44px] text-[16px]')}
            />
            {fieldErrors.einrichterName && (
              <FieldError id="mobile-name-error" message={fieldErrors.einrichterName} />
            )}
          </div>

          <div className="flex flex-col gap-4 rounded-xl border border-white/10 bg-[#111114] px-3.5 py-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="mobile-kontakt" className={ui.label}>
                Kontakt (optional)
              </label>
              <input
                id="mobile-kontakt"
                type="text"
                maxLength={254}
                value={kontakt}
                onChange={(e) => onChangeKontakt(e.target.value)}
                placeholder="E-Mail oder Telefon für Rückfragen"
                className={cn(ui.input, 'h-11 min-h-[44px] text-[16px]')}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className={ui.label}>Abspielzeitraum (optional)</span>
              {/* Above the inputs: below them the sticky footer would cover it when the field is focused. */}
              {rangeError && <FieldError id="mobile-range-error" message={rangeError} />}
              <div className="grid grid-cols-2 gap-2">
                <label className="flex min-w-0 flex-col gap-1.5">
                  <span className="text-[12px] text-zinc-400">von</span>
                  <input
                    id="mobile-von"
                    type="date"
                    value={abspielVon}
                    onChange={(e) => onChangeAbspielVon(e.target.value)}
                    aria-invalid={Boolean(rangeError)}
                    aria-describedby={rangeError ? 'mobile-range-error' : undefined}
                    className={cn(
                      ui.input,
                      'block h-11 min-h-[44px] w-full min-w-0 max-w-full appearance-none px-2.5 text-[16px] [&::-webkit-date-and-time-value]:text-left',
                    )}
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1.5">
                  <span className="text-[12px] text-zinc-400">bis</span>
                  <input
                    id="mobile-bis"
                    type="date"
                    value={abspielBis}
                    onChange={(e) => onChangeAbspielBis(e.target.value)}
                    aria-invalid={Boolean(rangeError)}
                    aria-describedby={rangeError ? 'mobile-range-error' : undefined}
                    className={cn(
                      ui.input,
                      'block h-11 min-h-[44px] w-full min-w-0 max-w-full appearance-none px-2.5 text-[16px] [&::-webkit-date-and-time-value]:text-left',
                    )}
                  />
                </label>
              </div>
              {endInPast && (
                <p role="status" className="text-[12px] leading-snug text-amber-300">
                  {MSG_PAST_END}
                </p>
              )}
              {hasAnyDate && (
                <button
                  type="button"
                  onClick={() => {
                    onChangeAbspielVon('');
                    onChangeAbspielBis('');
                  }}
                  className="inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-lg border border-white/10 bg-black text-[13px] text-zinc-300 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                >
                  Zeitraum löschen
                </button>
              )}
            </div>
          </div>

          <Link
            to="/datenschutz"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[44px] items-center text-[13px] text-zinc-400 underline underline-offset-4 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          >
            Datenschutzhinweise ansehen
          </Link>
        </div>
      </form>
    </MobileBottomSheet>
  );
}
