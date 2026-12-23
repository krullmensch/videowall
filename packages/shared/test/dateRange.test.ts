import { describe, expect, it } from 'vitest';
import {
  formatAbspielzeitraum,
  formatGermanDate,
  isValidIsoDate,
  isWithinAbspielzeitraum,
  localIsoDate,
  normalizeAbspielDatum,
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
