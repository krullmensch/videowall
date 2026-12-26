import { Calendar, NavArrowLeft, NavArrowRight, Repeat } from 'iconoir-react';
import { useState, type ReactNode } from 'react';
import {
  formatAbspielWochentage,
  formatAbspielzeitraum,
  formatGermanDate,
  isScheduledForDate,
  localIsoDate,
  type Beitrag,
} from '@videowand/shared';
import { cn, ui } from '../../lib/ui';

export interface CalendarDay {
  iso: string;
  day: number;
  inCurrentMonth: boolean;
}

/** Monday-first grid of whole weeks around a month, at least five of them. Pure UTC math, so no DST shifts. */
export function buildMonthGrid(year: number, monthIndex0: number): CalendarDay[] {
  const first = new Date(Date.UTC(year, monthIndex0, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
  const length = Math.max(35, Math.ceil((lead + count) / 7) * 7);
  return Array.from({ length }, (_, i) => {
    const date = new Date(Date.UTC(year, monthIndex0, 1 - lead + i));
    return {
      iso: date.toISOString().slice(0, 10),
      day: date.getUTCDate(),
      inCurrentMonth: date.getUTCMonth() === first.getUTCMonth(),
    };
  });
}

export interface AdminCalendarViewProps {
  activeBeitraege: Beitrag[];
  inactiveBeitraege: Beitrag[];
  /** The day treated as today; shown first. */
  initialDate?: Date;
  onEditSchedule: (beitrag: Beitrag) => void;
  /** Schedule editor shown inline below a post in the day details. */
  renderEditor?: (beitrag: Beitrag) => ReactNode;
}

interface Entry {
  beitrag: Beitrag;
  aktiv: boolean;
  /** Without any date or weekday limit. */
  dauerlaeufer: boolean;
}

const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const MAX_PILLS = 3;

const monthFormat = new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFormat = new Intl.DateTimeFormat('de-DE', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

const hasSchedule = (b: Beitrag) => Boolean(b.abspielVon || b.abspielBis || b.abspielWochentage?.length);

const monthOf = (iso: string) => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) - 1 });

const pillClass = (entry: Entry) =>
  entry.dauerlaeufer
    ? 'border-dashed border-white/15 text-zinc-400'
    : entry.aktiv
      ? 'border-emerald-400/30 bg-emerald-400/15 text-emerald-100'
      : 'border-white/10 bg-white/[0.06] text-zinc-400';

/** Month calendar of the scheduled and recurring posts with the details of one day below. */
export function AdminCalendarView({
  activeBeitraege,
  inactiveBeitraege,
  initialDate,
  onEditSchedule,
  renderEditor,
}: AdminCalendarViewProps) {
  const today = localIsoDate(initialDate ?? new Date());
  const [view, setView] = useState(() => monthOf(today));
  const [selected, setSelected] = useState<string | null>(null);
  const [showEvergreen, setShowEvergreen] = useState(false);

  const scheduled: Entry[] = [
    ...activeBeitraege.map((beitrag) => ({ beitrag, aktiv: true, dauerlaeufer: false })),
    ...inactiveBeitraege.map((beitrag) => ({ beitrag, aktiv: false, dauerlaeufer: false })),
  ].filter((e) => hasSchedule(e.beitrag));
  const evergreen: Entry[] = showEvergreen
    ? activeBeitraege.filter((b) => !hasSchedule(b)).map((beitrag) => ({ beitrag, aktiv: true, dauerlaeufer: true }))
    : [];
  // Evergreen posts go last, so they never push a scheduled one into „+N weitere“.
  const entriesFor = (iso: string): Entry[] => [
    ...scheduled.filter(({ beitrag: b }) =>
      isScheduledForDate(b.abspielVon, b.abspielBis, b.abspielWochentage, iso),
    ),
    ...evergreen,
  ];

  const shiftMonth = (delta: number) => {
    setView(({ year, month }) => {
      const date = new Date(Date.UTC(year, month + delta, 1));
      return { year: date.getUTCFullYear(), month: date.getUTCMonth() };
    });
    setSelected(null);
  };

  const showToday = () => {
    setView(monthOf(today));
    setSelected(today);
  };

  const selectedEntries = selected ? entriesFor(selected) : [];

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button type="button" className={ui.icon} aria-label="Vorheriger Monat" onClick={() => shiftMonth(-1)}>
            <NavArrowLeft className="size-4" aria-hidden="true" />
          </button>
          <p className="min-w-[9.5rem] text-center text-[14px] font-semibold text-zinc-100" aria-live="polite">
            {monthFormat.format(new Date(Date.UTC(view.year, view.month, 1)))}
          </p>
          <button type="button" className={ui.icon} aria-label="Nächster Monat" onClick={() => shiftMonth(1)}>
            <NavArrowRight className="size-4" aria-hidden="true" />
          </button>
          <button type="button" className={ui.secondary} onClick={showToday}>
            Heute
          </button>
        </div>
        <label className="flex min-h-8 cursor-pointer items-center gap-2 text-[12px] text-zinc-300">
          <input
            type="checkbox"
            checked={showEvergreen}
            onChange={(e) => setShowEvergreen(e.target.checked)}
            className="size-4 accent-white"
          />
          Dauerläufer anzeigen
        </label>
      </div>

      <div>
        <div className="mb-1 grid grid-cols-7 gap-1 text-center text-[11px] text-zinc-500">
          {WEEKDAYS.map((weekday) => (
            <div key={weekday}>{weekday}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {buildMonthGrid(view.year, view.month).map(({ iso, day, inCurrentMonth }) => {
            const entries = entriesFor(iso);
            const count = entries.length === 0 ? 'keine' : entries.length;
            return (
              <button
                key={iso}
                type="button"
                aria-label={`${formatGermanDate(iso)}, ${count} ${entries.length === 1 ? 'Beitrag' : 'Beiträge'}`}
                aria-pressed={selected === iso}
                aria-current={iso === today ? 'date' : undefined}
                onClick={() => setSelected(iso)}
                className={cn(
                  'flex min-h-16 min-w-0 cursor-pointer flex-col justify-start gap-0.5 rounded-md border p-1 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 sm:min-h-24',
                  inCurrentMonth ? 'bg-[#09090b]' : 'bg-transparent opacity-50',
                  selected === iso ? 'border-white/60' : 'border-white/10 hover:border-white/30',
                )}
              >
                <span
                  className={cn(
                    'self-start rounded px-1 text-[11px] tabular-nums',
                    iso === today ? 'bg-white font-semibold text-black' : 'text-zinc-400',
                  )}
                >
                  {day}
                </span>
                {entries.slice(0, MAX_PILLS).map((entry) => (
                  <span
                    key={entry.beitrag.id}
                    title={entry.beitrag.titel}
                    className={cn(
                      'flex min-w-0 items-center gap-0.5 rounded border px-0.5 text-[10px] leading-4 sm:px-1 sm:text-[11px]',
                      pillClass(entry),
                    )}
                  >
                    {entry.beitrag.abspielWochentage?.length ? (
                      <Repeat className="hidden size-3 shrink-0 sm:block" aria-hidden="true" />
                    ) : null}
                    <span className="truncate">{entry.beitrag.titel}</span>
                  </span>
                ))}
                {entries.length > MAX_PILLS && (
                  <span className="truncate text-[10px] text-zinc-400 sm:text-[11px]">
                    +{entries.length - MAX_PILLS} weitere
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-400" aria-label="Legende">
        <li className="flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-emerald-400" aria-hidden="true" />
          Aktiv
        </li>
        <li className="flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-zinc-500" aria-hidden="true" />
          Inaktiv
        </li>
        <li className="flex items-center gap-1.5">
          <Repeat className="size-3" aria-hidden="true" />
          Wiederholt sich an Wochentagen
        </li>
      </ul>

      {selected ? (
        <section
          aria-label="Tagesdetails"
          className="flex flex-col gap-2 rounded-lg border border-white/10 bg-[#09090b] p-3"
        >
          <h3 className="text-[14px] font-semibold text-zinc-100">
            {dayFormat.format(new Date(`${selected}T00:00:00Z`))}
          </h3>
          {selectedEntries.length === 0 ? (
            <p className="text-[13px] text-zinc-500">Für diesen Tag ist nichts geplant.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {selectedEntries.map(({ beitrag: b, aktiv, dauerlaeufer }) => {
                const wochentage = formatAbspielWochentage(b.abspielWochentage);
                return (
                  <li key={b.id} className={cn(ui.card, 'flex flex-col gap-2')}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="break-words text-[13px] text-zinc-100">{b.titel}</strong>
                          <span className={ui.badge}>
                            <span
                              className={cn('size-1.5 rounded-full', aktiv ? 'bg-emerald-400' : 'bg-zinc-500')}
                              aria-hidden="true"
                            />
                            {aktiv ? 'Aktiv' : 'Inaktiv'}
                          </span>
                          {dauerlaeufer && <span className={ui.badge}>Dauerläufer</span>}
                        </div>
                        <p className="flex flex-wrap gap-x-3 text-[11px] text-zinc-400">
                          <span>
                            Abspielzeitraum: {formatAbspielzeitraum(b.abspielVon, b.abspielBis) ?? 'unbegrenzt'}
                          </span>
                          {wochentage && <span>Wochentage: {wochentage}</span>}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label={`Zeitraum bearbeiten: ${b.titel}`}
                        className={ui.secondary}
                        onClick={() => onEditSchedule(b)}
                      >
                        <Calendar className="size-3.5" aria-hidden="true" />
                        Zeitraum bearbeiten
                      </button>
                    </div>
                    {renderEditor?.(b)}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : (
        <p className="text-[12px] text-zinc-500">Tag antippen, um alle Beiträge und ihre Zeiträume zu sehen.</p>
      )}
    </div>
  );
}
