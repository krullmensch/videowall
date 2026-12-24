import { Calendar, NavArrowLeft, NavArrowRight } from 'iconoir-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { localIsoDate } from '@videowand/shared';
import { cn, ui } from '../lib/ui';

export interface DateRangePickerProps {
  /** 'YYYY-MM-DD' or '' */
  von: string;
  /** 'YYYY-MM-DD' or '' */
  bis: string;
  onChange: (next: { von: string; bis: string }) => void;
  disabled?: boolean;
  idPrefix?: string;
  label?: string;
  compact?: boolean;
  popoverAlign?: 'start' | 'end';
  /** Marks an end date before today as an error (the change is still reported via `onChange`). */
  disallowPastEnd?: boolean;
}

const MONTHS = [
  'Januar',
  'Februar',
  'März',
  'April',
  'Mai',
  'Juni',
  'Juli',
  'August',
  'September',
  'Oktober',
  'November',
  'Dezember',
];
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

const MSG_INVALID = 'Bitte gültiges Datum im Format TT.MM.JJJJ eingeben.';
const MSG_ORDER = 'Enddatum darf nicht vor dem Anfangsdatum liegen.';
const MSG_PAST_END = 'Das Enddatum liegt in der Vergangenheit – der Beitrag würde nie abgespielt.';

// ── lokale Datums-Helfer (kalendarisch validiert, ohne Zeitzonen-Drift) ──────

const pad = (n: number, len = 2) => String(n).padStart(len, '0');

function toIso(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

/** 'YYYY-MM-DD' → 'DD.MM.YYYY'; '' bei ungültiger Eingabe. */
function formatDe(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m || !toIso(Number(m[1]), Number(m[2]), Number(m[3]))) return '';
  return `${m[3]}.${m[2]}.${m[1]}`;
}

/** Akzeptiert 'D.M.YYYY', 'DD.MM.YYYY' und 'YYYY-MM-DD'; liefert 'YYYY-MM-DD' oder null. */
function parseDate(text: string): string | null {
  const t = text.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (iso) return toIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const de = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t);
  if (de) return toIso(Number(de[3]), Number(de[2]), Number(de[1]));
  return null;
}

interface ViewMonth {
  y: number;
  m: number; // 0-11
}

function viewFor(iso: string): ViewMonth {
  const p = parseDate(iso) ?? localIsoDate();
  return { y: Number(p.slice(0, 4)), m: Number(p.slice(5, 7)) - 1 };
}

type Field = 'von' | 'bis';

export function DateRangePicker({
  von,
  bis,
  onChange,
  disabled = false,
  idPrefix,
  label,
  compact = false,
  popoverAlign = 'start',
  disallowPastEnd = false,
}: DateRangePickerProps) {
  const uid = useId();
  const errorId = `${uid}-error`;
  const rootRef = useRef<HTMLDivElement>(null);

  const [vonText, setVonText] = useState(() => formatDe(von));
  const [bisText, setBisText] = useState(() => formatDe(bis));
  const [textError, setTextError] = useState<Field | null>(null);

  const [open, setOpen] = useState(false);
  const [view, setView] = useState<ViewMonth>(() => viewFor(von || bis));
  const [phase, setPhase] = useState<'start' | 'end'>('start');
  const [anchor, setAnchor] = useState('');
  const [hover, setHover] = useState('');

  // Externe Prop-Änderungen (Auswahl wechseln, Reset, Kalender-Klick) in den Text spiegeln,
  // ohne eine gerade getippte, noch unvollständige Eingabe zu überschreiben.
  useEffect(() => {
    setVonText((t) => (parseDate(t) === (von || null) ? t : formatDe(von)));
    if (!von) setTextError((e) => (e === 'von' ? null : e));
    // A start date typed while the calendar waits for the end date moves the anchor along.
    if (von) setAnchor((a) => (a ? von : a));
  }, [von]);
  useEffect(() => {
    setBisText((t) => (parseDate(t) === (bis || null) ? t : formatDe(bis)));
    if (!bis) setTextError((e) => (e === 'bis' ? null : e));
  }, [bis]);

  /** Opened from the end date field with a start date set, the first click picks the end date. */
  const openCalendar = useCallback(
    (forField?: Field) => {
      if (disabled) return;
      const pickEnd = forField === 'bis' && von !== '';
      if (open) {
        // Already open: moving to the other field switches what the next click picks.
        if (pickEnd && phase === 'start') {
          setPhase('end');
          setAnchor(von);
          setHover('');
        } else if (forField === 'von' && phase === 'end') {
          setPhase('start');
          setHover('');
        }
        return;
      }
      setView(viewFor(pickEnd ? bis || von : von || bis));
      setPhase(pickEnd ? 'end' : 'start');
      setAnchor(pickEnd ? von : '');
      setHover('');
      setOpen(true);
    },
    [disabled, open, phase, von, bis],
  );

  const closeCalendar = useCallback(() => {
    setOpen(false);
    setPhase('start');
    setHover('');
  }, []);

  // Außenklick + Escape (kein modaler Backdrop: Eingaben bleiben tippbar, solange der Kalender offen ist)
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent | MouseEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) closeCalendar();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeCalendar();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, closeCalendar]);

  useEffect(() => {
    if (disabled) closeCalendar();
  }, [disabled, closeCalendar]);

  const emit = (next: { von: string; bis: string }) => {
    if (next.von !== von || next.bis !== bis) onChange(next);
  };

  /** Text → Wert übernehmen. `final`: Blur/Enter (auch Teil-Formate wie 1.2.2027 und Fehleranzeige). */
  const commit = (field: Field, text: string) => {
    const trimmed = text.trim();
    if (trimmed === '') {
      setTextError((e) => (e === field ? null : e));
      emit(field === 'von' ? { von: '', bis } : { von, bis: '' });
      return;
    }
    const parsed = parseDate(trimmed);
    if (!parsed) {
      setTextError(field);
      return;
    }
    setTextError((e) => (e === field ? null : e));
    (field === 'von' ? setVonText : setBisText)(formatDe(parsed));
    emit(field === 'von' ? { von: parsed, bis } : { von, bis: parsed });
  };

  const handleTyping = (field: Field, text: string) => {
    (field === 'von' ? setVonText : setBisText)(text);
    const trimmed = text.trim();
    if (trimmed === '') {
      commit(field, text);
    } else if (trimmed.length >= 10) {
      commit(field, text); // vollständig getippt: sofort übernehmen bzw. Fehler zeigen
    } else {
      setTextError((e) => (e === field ? null : e));
    }
  };

  const keyHandler = (field: Field) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit(field, e.currentTarget.value);
    }
  };

  // ── Kalender-Zustand ─────────────────────────────────────────────────────────
  const effVon = phase === 'end' ? anchor : von;
  const effBis = bis;
  const today = useMemo(() => localIsoDate(), []);

  const cells = useMemo(() => {
    const lead = (new Date(Date.UTC(view.y, view.m, 1)).getUTCDay() + 6) % 7; // Montag zuerst
    const count = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
    const out: Array<string | null> = Array.from({ length: lead }, () => null);
    for (let d = 1; d <= count; d++) out.push(`${pad(view.y, 4)}-${pad(view.m + 1)}-${pad(d)}`);
    return out;
  }, [view]);

  let rangeLo = '';
  let rangeHi = '';
  if (phase === 'end' && anchor) {
    const other = hover || bis || anchor;
    [rangeLo, rangeHi] = anchor <= other ? [anchor, other] : [other, anchor];
  } else if (effVon && effBis && effVon <= effBis) {
    [rangeLo, rangeHi] = [effVon, effBis];
  }

  const shiftMonth = (delta: number) =>
    setView((v) => {
      const idx = v.y * 12 + v.m + delta;
      return { y: Math.floor(idx / 12), m: ((idx % 12) + 12) % 12 };
    });

  const pickDay = (iso: string) => {
    if (phase === 'start') {
      setAnchor(iso);
      setPhase('end');
      setHover('');
      setTextError(null);
      onChange({ von: iso, bis: '' });
      return;
    }
    const [lo, hi] = anchor <= iso ? [anchor, iso] : [iso, anchor];
    setTextError(null);
    onChange({ von: lo, bis: hi });
    closeCalendar();
  };

  const reset = () => {
    setTextError(null);
    setAnchor('');
    setPhase('start');
    setHover('');
    onChange({ von: '', bis: '' });
  };

  const rangeInverted = Boolean(von && bis && bis < von);
  const endInPast = disallowPastEnd && Boolean(bis) && bis < localIsoDate();
  const errorMsg = textError ? MSG_INVALID : rangeInverted ? MSG_ORDER : endInPast ? MSG_PAST_END : '';
  const bisInvalid = textError === 'bis' || (!textError && (rangeInverted || endInPast));

  const inputClass = cn(compact ? ui.inputSm : cn(ui.input, 'px-2 font-mono sm:text-[12px] tabular-nums lg:px-1.5 xl:px-3'), 'min-w-0');
  const vonId = idPrefix ? `${idPrefix}-von` : undefined;
  const bisId = idPrefix ? `${idPrefix}-bis` : undefined;

  return (
    <div ref={rootRef} className="relative" role="group" aria-label={label}>
      {label && <div className={cn(ui.label, 'mb-1.5')}>{label}</div>}
      <div className={cn('flex items-center', compact ? 'gap-1.5' : 'gap-2 lg:gap-1 xl:gap-2')}>
        <input
          id={vonId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          aria-label="Anfangsdatum"
          placeholder="TT.MM.JJJJ"
          value={vonText}
          disabled={disabled}
          aria-invalid={textError === 'von' || undefined}
          aria-describedby={errorMsg ? errorId : undefined}
          className={inputClass}
          onChange={(e) => handleTyping('von', e.target.value)}
          onFocus={() => openCalendar('von')}
          onClick={() => openCalendar('von')}
          onBlur={(e) => commit('von', e.target.value)}
          onKeyDown={keyHandler('von')}
        />
        <span aria-hidden className="text-zinc-500">
          –
        </span>
        <input
          id={bisId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          aria-label="Enddatum"
          placeholder="TT.MM.JJJJ"
          value={bisText}
          disabled={disabled}
          aria-invalid={bisInvalid || undefined}
          aria-describedby={errorMsg ? errorId : undefined}
          className={inputClass}
          onChange={(e) => handleTyping('bis', e.target.value)}
          onFocus={() => openCalendar('bis')}
          onClick={() => openCalendar('bis')}
          onBlur={(e) => commit('bis', e.target.value)}
          onKeyDown={keyHandler('bis')}
        />
        <button
          type="button"
          className={ui.icon}
          aria-label="Kalender öffnen"
          title="Kalender öffnen"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => (open ? closeCalendar() : openCalendar())}
        >
          <Calendar className="size-4" />
        </button>
      </div>

      {errorMsg && (
        <p id={errorId} role="alert" className="mt-1.5 text-[12px] text-red-400">
          {errorMsg}
        </p>
      )}

      {open && !disabled && (
        <div
          role="dialog"
          aria-label="Abspielzeitraum wählen"
          className={cn(
            'absolute top-full z-50 mt-2 w-[18.5rem] max-w-[calc(100vw-2rem)] rounded-md border border-white/10 bg-[#09090b] p-3 shadow-xl shadow-black/70',
            popoverAlign === 'end' ? 'right-0' : 'left-0',
          )}
        >
          <div className="mb-2 flex items-center justify-between">
            <button type="button" className={ui.icon} aria-label="Vorheriger Monat" onClick={() => shiftMonth(-1)}>
              <NavArrowLeft className="size-4" />
            </button>
            <div className="text-[13px] font-medium text-zinc-100" aria-live="polite">
              {MONTHS[view.m]} {view.y}
            </div>
            <button type="button" className={ui.icon} aria-label="Nächster Monat" onClick={() => shiftMonth(1)}>
              <NavArrowRight className="size-4" />
            </button>
          </div>

          <div className="mb-1 grid grid-cols-7 text-center text-[11px] text-zinc-500">
            {WEEKDAYS.map((w) => (
              <div key={w} className="py-1">
                {w}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-y-0.5" onMouseLeave={() => setHover('')}>
            {cells.map((iso, i) => {
              if (!iso) return <div key={`e${i}`} />;
              const isEdge = iso === effVon || iso === effBis;
              const inRange = rangeLo !== '' && iso >= rangeLo && iso <= rangeHi;
              return (
                <button
                  key={iso}
                  type="button"
                  aria-label={formatDe(iso)}
                  aria-pressed={isEdge}
                  aria-current={iso === today ? 'date' : undefined}
                  onMouseEnter={() => phase === 'end' && setHover(iso)}
                  onClick={() => pickDay(iso)}
                  className={cn(
                    'h-8 text-[12px] tabular-nums transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 rounded-md',
                    inRange ? 'bg-white/[0.10] text-white' : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white',
                    isEdge && 'bg-white text-black hover:bg-zinc-200 hover:text-black font-medium',
                    iso === today && !isEdge && 'border border-white/30',
                  )}
                >
                  {Number(iso.slice(8))}
                </button>
              );
            })}
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-2">
            <button type="button" className={ui.ghost} onClick={reset}>
              Zurücksetzen
            </button>
            <button type="button" className={ui.secondary} onClick={closeCalendar}>
              Schließen
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
