/** Hilfsfunktionen für Abspielzeitraum (`abspielVon` / `abspielBis`) und Wochentage (`abspielWochentage`) eines Beitrags. */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const GERMAN_DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;

export const INVALID_ABSPIELDATUM_ERROR = 'Ungültiges Datum (erwartet JJJJ-MM-TT).';
export const INVALID_ABSPIELZEITRAUM_ERROR = 'Das Enddatum muss am oder nach dem Anfangsdatum liegen.';
export const INVALID_ABSPIELWOCHENTAGE_ERROR = 'Ungültige Wochentage (erwartet 1–7).';

/** Index 0 = Monday, i.e. ISO weekday minus one. */
const WOCHENTAG_KURZ = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

function isRealCalendarDate(y: number, m: number, d: number): boolean {
  const date = new Date(0);
  // Date.UTC maps years 0..99 to 1900..1999; setUTCFullYear keeps the literal year.
  date.setUTCFullYear(y, m - 1, d);
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** True for `YYYY-MM-DD` strings that denote a real calendar date (rejects e.g. `2026-02-30`). */
export function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  return isRealCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

export type NormalizeAbspielDatumResult = { ok: true; value: string | null } | { ok: false; error: string };

/**
 * Normalize a client-supplied date field: `null` / blank string clears the value, a valid
 * `YYYY-MM-DD` string is kept (trimmed). Callers should only normalize fields that are `!== undefined`.
 */
export function normalizeAbspielDatum(value: unknown): NormalizeAbspielDatumResult {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, error: INVALID_ABSPIELDATUM_ERROR };
  const trimmed = value.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (!isValidIsoDate(trimmed)) return { ok: false, error: INVALID_ABSPIELDATUM_ERROR };
  return { ok: true, value: trimmed };
}

export type ValidateAbspielzeitraumResult = { valid: true } | { valid: false; error: string };

/** The end date must not lie before the start date; open ranges (a `null` side) are always valid. */
export function validateAbspielzeitraum(von: string | null, bis: string | null): ValidateAbspielzeitraumResult {
  if (von !== null && bis !== null && von > bis) return { valid: false, error: INVALID_ABSPIELZEITRAUM_ERROR };
  return { valid: true };
}

/** `YYYY-MM-DD` -> `DD.MM.YYYY`; input that does not match is returned unchanged. */
export function formatGermanDate(iso: string): string {
  const match = ISO_DATE.exec(iso);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : iso;
}

/** Human readable range: `15.01.2027 – 31.01.2027`, `ab 15.01.2027`, `bis 31.01.2027`, or `null` when unset. */
export function formatAbspielzeitraum(von?: string, bis?: string): string | null {
  if (von && bis) return `${formatGermanDate(von)} – ${formatGermanDate(bis)}`;
  if (von) return `ab ${formatGermanDate(von)}`;
  if (bis) return `bis ${formatGermanDate(bis)}`;
  return null;
}

/** Parse `DD.MM.YYYY`, `D.M.YYYY` or `YYYY-MM-DD` into a validated `YYYY-MM-DD` string, else `null`. */
export function parseGermanOrIsoDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (ISO_DATE.test(trimmed)) return isValidIsoDate(trimmed) ? trimmed : null;
  const match = GERMAN_DATE.exec(trimmed);
  if (!match) return null;
  const d = Number(match[1]);
  const m = Number(match[2]);
  const y = Number(match[3]);
  if (!isRealCalendarDate(y, m, d)) return null;
  return `${match[3]}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Local calendar day of `date` as `YYYY-MM-DD` (not UTC, so the day changes at local midnight). */
export function localIsoDate(date: Date = new Date()): string {
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Whether `todayIso` lies inside the optional play range; both ends are inclusive, an unset end is open. */
export function isWithinAbspielzeitraum(
  von?: string | null,
  bis?: string | null,
  todayIso: string = localIsoDate(),
): boolean {
  return (!von || todayIso >= von) && (!bis || todayIso <= bis);
}

export type NormalizeAbspielWochentageResult = { ok: true; value: number[] | null } | { ok: false; error: string };

const sortedUnique = (days: readonly number[]): number[] => [...new Set(days)].sort((a, b) => a - b);

/**
 * Normalize a client-supplied weekday list to ascending, unique ISO weekdays. `null`, `[]` and all seven days
 * mean "no restriction" (`null`). Callers should only normalize fields that are `!== undefined`.
 */
export function normalizeAbspielWochentage(value: unknown): NormalizeAbspielWochentageResult {
  if (value === null) return { ok: true, value: null };
  if (!Array.isArray(value) || !value.every((day) => Number.isInteger(day) && day >= 1 && day <= 7)) {
    return { ok: false, error: INVALID_ABSPIELWOCHENTAGE_ERROR };
  }
  const days = sortedUnique(value as number[]);
  return { ok: true, value: days.length === 0 || days.length === 7 ? null : days };
}

/** `isoDate` plus `days` as a UTC date; UTC has no DST, so days are never skipped, repeated or shifted. */
function utcDate(isoDate: string, days = 0): Date {
  const match = ISO_DATE.exec(isoDate);
  if (!match) return new Date(NaN);
  const date = new Date(0);
  date.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days);
  return date;
}

/** ISO weekday of a `YYYY-MM-DD` date: 1 (Monday) to 7 (Sunday), `NaN` for malformed input. */
export function isoWeekdayOf(isoDate: string): number {
  const day = utcDate(isoDate).getUTCDay();
  return day === 0 ? 7 : day;
}

/** Whether a contribution plays on `isoDate`: inside its play range and, if restricted, on one of its weekdays. */
export function isScheduledForDate(
  von?: string | null,
  bis?: string | null,
  wochentage?: readonly number[] | null,
  isoDate: string = localIsoDate(),
): boolean {
  return isWithinAbspielzeitraum(von, bis, isoDate)
    && (!wochentage || wochentage.length === 0 || wochentage.includes(isoWeekdayOf(isoDate)));
}

/** Short weekday text: `Mo–Fr` for one unbroken run, otherwise `Mo, Mi, Fr`; `null` when unrestricted. */
export function formatAbspielWochentage(wochentage?: readonly number[] | null): string | null {
  if (!wochentage || wochentage.length === 0) return null;
  const days = sortedUnique(wochentage);
  const first = days[0];
  const last = days[days.length - 1];
  const label = (day: number): string => WOCHENTAG_KURZ[day - 1];
  if (days.length > 1 && last - first === days.length - 1) return `${label(first)}–${label(last)}`;
  return days.map(label).join(', ');
}

/** First day on which the contribution plays within the seven days after `afterIsoDate` (exclusive), else `null`. */
export function nextScheduledDate(
  von?: string | null,
  bis?: string | null,
  wochentage?: readonly number[] | null,
  afterIsoDate: string = localIsoDate(),
): string | null {
  if (!isValidIsoDate(afterIsoDate)) return null;
  for (let days = 1; days <= 7; days += 1) {
    const iso = utcDate(afterIsoDate, days).toISOString().slice(0, 10);
    if (isScheduledForDate(von, bis, wochentage, iso)) return iso;
  }
  return null;
}
