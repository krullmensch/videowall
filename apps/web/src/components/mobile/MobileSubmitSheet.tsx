import { useState } from 'react';
import { Link } from 'react-router-dom';
import { validateAbspielzeitraum } from '@videowand/shared';
import type { SaveStatus } from '../../hooks/useStudioController';
import { cn, ui } from '../../lib/ui';
import { MobileBottomSheet } from './MobileBottomSheet';

export interface MobileSubmitSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sceneCount: number;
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
  sceneCount,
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
  const [optionalOpen, setOptionalOpen] = useState(
    () => kontakt.trim() !== '' || abspielVon !== '' || abspielBis !== '',
  );

  const hasAnyDate = abspielVon !== '' || abspielBis !== '';
  const rangeResult = validateAbspielzeitraum(abspielVon || null, abspielBis || null);
  const rangeError =
    fieldErrors.abspielzeitraum ?? (!rangeResult.valid ? rangeResult.error : undefined);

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
          {fieldErrors.timeline && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-[13px] leading-snug text-red-300"
            >
              {fieldErrors.timeline}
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
          onSubmit();
        }}
        noValidate
      >
        <div className="flex flex-col gap-3.5 pb-1">
          <div className="rounded-xl border border-white/10 bg-[#111114] px-3.5 py-3">
            <p className="text-[14px] font-semibold text-white tabular-nums">
              {sceneCount} {sceneCount === 1 ? 'Szene' : 'Szenen'} · Gesamtdauer{' '}
              {formatTotalDuration(totalDuration)}
            </p>
            {totalDuration > 60 && (
              <p className="mt-1.5 text-[12px] text-amber-300">Empfohlen sind max. 60 Sekunden.</p>
            )}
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
              aria-describedby="mobile-titel-error"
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
              aria-describedby="mobile-name-error"
              className={cn(ui.input, 'h-11 min-h-[44px] text-[16px]')}
            />
            {fieldErrors.einrichterName && (
              <FieldError id="mobile-name-error" message={fieldErrors.einrichterName} />
            )}
          </div>

          <div className="rounded-xl border border-white/10 bg-[#111114]">
            <button
              type="button"
              onClick={() => setOptionalOpen((v) => !v)}
              aria-expanded={optionalOpen}
              className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 px-3.5 text-[13px] font-medium text-zinc-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/30"
            >
              <span>Optional: Kontakt &amp; Zeitraum</span>
              <svg
                viewBox="0 0 12 8"
                className={cn('size-2.5 shrink-0 text-zinc-500 transition-transform', optionalOpen && 'rotate-180')}
                aria-hidden="true"
              >
                <path d="M1 1l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </button>
            {optionalOpen && (
              <div className="flex flex-col gap-4 border-t border-white/10 px-3.5 py-4">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="mobile-kontakt" className={ui.label}>
                    Kontakt
                  </label>
                  <input
                    id="mobile-kontakt"
                    type="text"
                    value={kontakt}
                    onChange={(e) => onChangeKontakt(e.target.value)}
                    placeholder="Telefon oder E-Mail (freiwillig)"
                    className={cn(ui.input, 'h-11 min-h-[44px] text-[16px]')}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className={ui.label}>Abspielzeitraum</span>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1.5">
                      <span className="text-[12px] text-zinc-400">von</span>
                      <input
                        id="mobile-von"
                        type="date"
                        value={abspielVon}
                        onChange={(e) => onChangeAbspielVon(e.target.value)}
                        className={cn(ui.input, 'min-h-[44px] px-2.5 text-[16px]')}
                      />
                    </label>
                    <label className="flex flex-col gap-1.5">
                      <span className="text-[12px] text-zinc-400">bis</span>
                      <input
                        id="mobile-bis"
                        type="date"
                        value={abspielBis}
                        onChange={(e) => onChangeAbspielBis(e.target.value)}
                        className={cn(ui.input, 'min-h-[44px] px-2.5 text-[16px]')}
                      />
                    </label>
                  </div>
                  {rangeError && <FieldError id="mobile-range-error" message={rangeError} />}
                  {hasAnyDate && (
                    <button
                      type="button"
                      onClick={() => {
                        onChangeAbspielVon('');
                        onChangeAbspielBis('');
                      }}
                      className="inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-lg border border-white/10 bg-black text-[13px] text-zinc-300 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
                    >
                      Zeitraum löschen
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <Link
            to="/datenschutz"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[44px] items-center text-[13px] text-zinc-400 underline underline-offset-4 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
          >
            Datenschutzhinweise ansehen
          </Link>
        </div>
      </form>
    </MobileBottomSheet>
  );
}
