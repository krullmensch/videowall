import { describe, expect, it } from 'vitest';
import {
  INVALID_ABSPIELWOCHENTAGE_ERROR,
  formatAbspielWochentage,
  formatAbspielzeitraum,
  formatGermanDate,
  isScheduledForDate,
  isValidIsoDate,
  isWithinAbspielzeitraum,
  isoWeekdayOf,
  localIsoDate,
  nextScheduledDate,
  normalizeAbspielDatum,
  normalizeAbspielWochentage,
  parseGermanOrIsoDate,
  validateAbspielzeitraum,
} from '../src/dateRange.js';

const INVALID = { ok: false, error: 'Ungültiges Datum (erwartet JJJJ-MM-TT).' };

describe('isValidIsoDate', () => {
  it('accepts real calendar dates', () => {
    for (const v of ['2026-01-01', '2026-12-31', '2027-01-15', '2026-04-30', '2026-02-28']) {
      expect(isValidIsoDate(v), v).toBe(true);
    }
  });

  it('handles leap years', () => {
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2000-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('1900-02-29')).toBe(false);
  });

  it('rejects impossible calendar dates', () => {
    for (const v of ['2026-02-30', '2026-02-31', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-00', '2026-01-32']) {
      expect(isValidIsoDate(v), v).toBe(false);
    }
  });

  it('rejects malformed strings', () => {
    for (const v of ['', '2026-1-1', '26-01-01', '2026/01/01', '01.01.2026', ' 2026-01-01', '2026-01-01 ', '2026-01-01T00:00:00Z', 'abcd-ef-gh']) {
      expect(isValidIsoDate(v), JSON.stringify(v)).toBe(false);
    }
  });

  it('does not map low years to 19xx', () => {
    expect(isValidIsoDate('0050-06-15')).toBe(true);
    expect(isValidIsoDate('0000-02-29')).toBe(true);
  });
});

describe('normalizeAbspielDatum', () => {
  it('maps null and blank strings to null', () => {
    expect(normalizeAbspielDatum(null)).toEqual({ ok: true, value: null });
    expect(normalizeAbspielDatum('')).toEqual({ ok: true, value: null });
    expect(normalizeAbspielDatum('   ')).toEqual({ ok: true, value: null });
  });

  it('keeps valid dates and trims them', () => {
    expect(normalizeAbspielDatum('2027-01-15')).toEqual({ ok: true, value: '2027-01-15' });
    expect(normalizeAbspielDatum('  2027-01-15 ')).toEqual({ ok: true, value: '2027-01-15' });
    expect(normalizeAbspielDatum('2028-02-29')).toEqual({ ok: true, value: '2028-02-29' });
  });

  it('rejects invalid dates and non-strings', () => {
    expect(normalizeAbspielDatum('2026-02-30')).toEqual(INVALID);
    expect(normalizeAbspielDatum('15.01.2027')).toEqual(INVALID);
    expect(normalizeAbspielDatum('morgen')).toEqual(INVALID);
    expect(normalizeAbspielDatum(20270115)).toEqual(INVALID);
    expect(normalizeAbspielDatum(undefined)).toEqual(INVALID);
    expect(normalizeAbspielDatum({})).toEqual(INVALID);
    expect(normalizeAbspielDatum(true)).toEqual(INVALID);
  });
});

describe('validateAbspielzeitraum', () => {
  it('accepts open and ordered ranges', () => {
    expect(validateAbspielzeitraum(null, null)).toEqual({ valid: true });
    expect(validateAbspielzeitraum('2027-01-15', null)).toEqual({ valid: true });
    expect(validateAbspielzeitraum(null, '2027-01-15')).toEqual({ valid: true });
    expect(validateAbspielzeitraum('2027-01-15', '2027-01-31')).toEqual({ valid: true });
  });

  it('accepts a single-day range', () => {
    expect(validateAbspielzeitraum('2027-01-15', '2027-01-15')).toEqual({ valid: true });
  });

  it('rejects an inverted range', () => {
    expect(validateAbspielzeitraum('2027-02-01', '2027-01-31')).toEqual({
      valid: false,
      error: 'Das Enddatum muss am oder nach dem Anfangsdatum liegen.',
    });
    expect(validateAbspielzeitraum('2028-01-01', '2027-12-31').valid).toBe(false);
  });
});

describe('formatGermanDate', () => {
  it('converts ISO to DD.MM.YYYY', () => {
    expect(formatGermanDate('2027-01-15')).toBe('15.01.2027');
    expect(formatGermanDate('2026-12-01')).toBe('01.12.2026');
  });

  it('returns non-matching input unchanged', () => {
    expect(formatGermanDate('')).toBe('');
    expect(formatGermanDate('15.01.2027')).toBe('15.01.2027');
    expect(formatGermanDate('foo')).toBe('foo');
  });
});

describe('formatAbspielzeitraum', () => {
  it('formats closed, open-ended and open-start ranges', () => {
    expect(formatAbspielzeitraum('2027-01-15', '2027-01-31')).toBe('15.01.2027 – 31.01.2027');
    expect(formatAbspielzeitraum('2027-01-15', undefined)).toBe('ab 15.01.2027');
    expect(formatAbspielzeitraum(undefined, '2027-01-31')).toBe('bis 31.01.2027');
  });

  it('returns null when nothing is set', () => {
    expect(formatAbspielzeitraum()).toBeNull();
    expect(formatAbspielzeitraum(undefined, undefined)).toBeNull();
    expect(formatAbspielzeitraum('', '')).toBeNull();
  });
});

describe('parseGermanOrIsoDate', () => {
  it('parses German formats', () => {
    expect(parseGermanOrIsoDate('15.01.2027')).toBe('2027-01-15');
    expect(parseGermanOrIsoDate('5.1.2027')).toBe('2027-01-05');
    expect(parseGermanOrIsoDate('05.1.2027')).toBe('2027-01-05');
    expect(parseGermanOrIsoDate('1.12.2026')).toBe('2026-12-01');
    expect(parseGermanOrIsoDate('  15.01.2027  ')).toBe('2027-01-15');
  });

  it('parses ISO format', () => {
    expect(parseGermanOrIsoDate('2027-01-15')).toBe('2027-01-15');
    expect(parseGermanOrIsoDate('2028-02-29')).toBe('2028-02-29');
  });

  it('validates the calendar date', () => {
    expect(parseGermanOrIsoDate('30.02.2026')).toBeNull();
    expect(parseGermanOrIsoDate('29.02.2026')).toBeNull();
    expect(parseGermanOrIsoDate('29.02.2028')).toBe('2028-02-29');
    expect(parseGermanOrIsoDate('2026-02-30')).toBeNull();
    expect(parseGermanOrIsoDate('31.04.2026')).toBeNull();
    expect(parseGermanOrIsoDate('0.1.2026')).toBeNull();
    expect(parseGermanOrIsoDate('1.13.2026')).toBeNull();
  });

  it('rejects garbage', () => {
    for (const v of ['', 'foo', '15/01/2027', '15.01.27', '2027-1-5', '15-01-2027', '15.01.2027.', '1.2.3']) {
      expect(parseGermanOrIsoDate(v), JSON.stringify(v)).toBeNull();
    }
  });
});

describe('localIsoDate', () => {
  it('formats the local calendar day with zero padding', () => {
    expect(localIsoDate(new Date(2027, 0, 5, 12, 0))).toBe('2027-01-05');
    expect(localIsoDate(new Date(2026, 11, 31, 12, 0))).toBe('2026-12-31');
  });

  it('switches at local midnight, independent of UTC', () => {
    expect(localIsoDate(new Date(2027, 0, 14, 23, 59, 59, 999))).toBe('2027-01-14');
    expect(localIsoDate(new Date(2027, 0, 15, 0, 0, 0, 0))).toBe('2027-01-15');
  });

  it('defaults to now', () => {
    expect(isValidIsoDate(localIsoDate())).toBe(true);
  });
});

describe('isWithinAbspielzeitraum', () => {
  it('treats unset ends as open', () => {
    for (const unset of [undefined, null, '']) {
      expect(isWithinAbspielzeitraum(unset, unset, '2027-01-15')).toBe(true);
      expect(isWithinAbspielzeitraum('2027-01-15', unset, '2030-01-01')).toBe(true);
      expect(isWithinAbspielzeitraum(unset, '2027-01-15', '2020-01-01')).toBe(true);
    }
  });

  it('includes both boundary days and excludes the days around them', () => {
    const inRange = (today: string) => isWithinAbspielzeitraum('2027-01-15', '2027-01-31', today);
    expect(inRange('2027-01-14')).toBe(false);
    expect(inRange('2027-01-15')).toBe(true);
    expect(inRange('2027-01-31')).toBe(true);
    expect(inRange('2027-02-01')).toBe(false);
  });

  it('uses the current local day by default', () => {
    expect(isWithinAbspielzeitraum(localIsoDate(), localIsoDate())).toBe(true);
    expect(isWithinAbspielzeitraum('9999-12-31')).toBe(false);
    expect(isWithinAbspielzeitraum(null, '2000-01-01')).toBe(false);
  });
});

describe('normalizeAbspielWochentage', () => {
  it('clears the restriction for null, an empty list and all seven days', () => {
    for (const v of [null, [], [1, 2, 3, 4, 5, 6, 7], [7, 6, 5, 4, 3, 2, 1, 1]]) {
      expect(normalizeAbspielWochentage(v), JSON.stringify(v)).toEqual({ ok: true, value: null });
    }
  });

  it('sorts and deduplicates without changing the input', () => {
    const input = [5, 1, 3, 1];
    expect(normalizeAbspielWochentage(input)).toEqual({ ok: true, value: [1, 3, 5] });
    expect(input).toEqual([5, 1, 3, 1]);
    expect(normalizeAbspielWochentage([7])).toEqual({ ok: true, value: [7] });
  });

  it('rejects everything that is not a list of ISO weekdays', () => {
    expect(INVALID_ABSPIELWOCHENTAGE_ERROR).toBe('Ungültige Wochentage (erwartet 1–7).');
    for (const v of [[0], [8], ['1'], [1.5], [1, null], [NaN], 'Mo', '', 1, true, {}, undefined]) {
      expect(normalizeAbspielWochentage(v), JSON.stringify(v)).toEqual({ ok: false, error: INVALID_ABSPIELWOCHENTAGE_ERROR });
    }
  });
});

describe('isoWeekdayOf', () => {
  it('returns 1 (Monday) to 7 (Sunday)', () => {
    const week = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'];
    expect(week.map(isoWeekdayOf)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(isoWeekdayOf('2026-12-26')).toBe(6);
    expect(isoWeekdayOf('2028-02-29')).toBe(2);
  });

  it('does not shift on or around DST transition days', () => {
    expect(['2026-03-28', '2026-03-29', '2026-03-30'].map(isoWeekdayOf)).toEqual([6, 7, 1]);
    expect(['2026-10-24', '2026-10-25', '2026-10-26'].map(isoWeekdayOf)).toEqual([6, 7, 1]);
  });

  it('is independent of the local timezone', () => {
    const previous = process.env.TZ;
    try {
      for (const tz of ['Europe/Berlin', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
        process.env.TZ = tz;
        expect(isoWeekdayOf('2026-03-29'), tz).toBe(7);
        expect(isoWeekdayOf('2026-10-25'), tz).toBe(7);
      }
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it('returns NaN for malformed input', () => {
    expect(isoWeekdayOf('28.12.2026')).toBeNaN();
  });
});

describe('isScheduledForDate', () => {
  it('only checks the range without a weekday restriction', () => {
    for (const days of [null, undefined, []]) {
      expect(isScheduledForDate('2026-12-01', '2026-12-31', days, '2026-12-30')).toBe(true);
      expect(isScheduledForDate('2026-12-01', '2026-12-31', days, '2027-01-01')).toBe(false);
      expect(isScheduledForDate(null, undefined, days, '2026-12-30')).toBe(true);
    }
  });

  it('requires range and weekday to match', () => {
    expect(isScheduledForDate('2026-12-01', '2026-12-31', [1], '2026-12-28')).toBe(true);
    expect(isScheduledForDate('2026-12-01', '2026-12-31', [1], '2026-12-30')).toBe(false);
    expect(isScheduledForDate('2026-12-01', '2026-12-31', [1], '2027-01-04')).toBe(false);
    expect(isScheduledForDate('2026-12-29', null, [1], '2026-12-28')).toBe(false);
  });

  it('works with weekdays alone and on DST transition days', () => {
    expect(isScheduledForDate(null, null, [1, 3], '2026-12-30')).toBe(true);
    for (const sunday of ['2026-03-29', '2026-10-25']) {
      expect(isScheduledForDate(null, null, [7], sunday)).toBe(true);
      expect(isScheduledForDate(null, null, [1, 6], sunday)).toBe(false);
    }
  });

  it('defaults to the local calendar day', () => {
    const today = isoWeekdayOf(localIsoDate());
    expect(isScheduledForDate(null, null, [today])).toBe(true);
    expect(isScheduledForDate(null, null, [(today % 7) + 1])).toBe(false);
  });
});

describe('formatAbspielWochentage', () => {
  it('shortens one unbroken run and lists everything else', () => {
    expect(formatAbspielWochentage([1, 2, 3, 4, 5])).toBe('Mo–Fr');
    expect(formatAbspielWochentage([6, 7])).toBe('Sa–So');
    expect(formatAbspielWochentage([1, 3, 5])).toBe('Mo, Mi, Fr');
    expect(formatAbspielWochentage([1, 2, 3, 6])).toBe('Mo, Di, Mi, Sa');
    expect(formatAbspielWochentage([4])).toBe('Do');
    expect(formatAbspielWochentage([5, 1, 3])).toBe('Mo, Mi, Fr');
  });

  it('returns null without a restriction', () => {
    for (const v of [null, undefined, []]) expect(formatAbspielWochentage(v)).toBeNull();
  });
});

describe('nextScheduledDate', () => {
  it('finds the next matching weekday strictly after the given day', () => {
    expect(nextScheduledDate(null, null, [1, 5], '2026-12-30')).toBe('2027-01-01');
    expect(nextScheduledDate(null, null, [1], '2026-12-28')).toBe('2027-01-04');
    expect(nextScheduledDate(null, null, null, '2026-12-31')).toBe('2027-01-01');
  });

  it('respects both ends of the range', () => {
    expect(nextScheduledDate('2027-01-02', null, [5, 6], '2026-12-30')).toBe('2027-01-02');
    expect(nextScheduledDate(null, '2027-01-04', [1], '2026-12-30')).toBe('2027-01-04');
    expect(nextScheduledDate(null, '2027-01-03', [1], '2026-12-30')).toBeNull();
    expect(nextScheduledDate(null, '2026-12-01', [1], '2026-12-30')).toBeNull();
  });

  it('looks at most seven days ahead', () => {
    expect(nextScheduledDate('2027-01-06', null, null, '2026-12-30')).toBe('2027-01-06');
    expect(nextScheduledDate('2027-01-07', null, null, '2026-12-30')).toBeNull();
  });

  it('steps over DST transitions without skipping or repeating a day', () => {
    expect(nextScheduledDate(null, null, [7], '2026-03-28')).toBe('2026-03-29');
    expect(nextScheduledDate(null, null, [1], '2026-03-29')).toBe('2026-03-30');
    expect(nextScheduledDate(null, null, [7], '2026-10-24')).toBe('2026-10-25');
    expect(nextScheduledDate(null, null, [1], '2026-10-25')).toBe('2026-10-26');
  });
});
