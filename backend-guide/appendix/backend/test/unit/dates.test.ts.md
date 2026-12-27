# backend/test/unit/dates.test.ts

Copy this file to `project/backend/test/unit/dates.test.ts`. 102 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { addDays, addMonthsClamped, day, daysBetween, dueDates, formatDay, parseDay, startOfDay, today } from '../../src/lib/dates';

const iso = (ds: Date[]) => ds.map(formatDay);

describe('parseDay / formatDay', () => {
  it('round-trips', () => {
    expect(formatDay(parseDay('2026-12-13'))).toBe('2026-12-13');
    expect(parseDay('2026-12-13').getTime()).toBe(Date.UTC(2026, 11, 13));
  });

  it('rejects bad formats and impossible dates', () => {
    expect(() => parseDay('13/12/2026')).toThrow(RangeError);
    expect(() => parseDay('2026-02-30')).toThrow(RangeError);
    expect(() => parseDay('2026-13-01')).toThrow(RangeError);
  });
});

describe('today (Africa/Lagos)', () => {
  it('uses the Lagos date, not the UTC date', () => {
    // 23:30 UTC on 31 Dec is already 00:30 on 1 Jan in Lagos (UTC+1)
    expect(formatDay(today(new Date('2026-12-31T23:30:00Z')))).toBe('2027-01-01');
    expect(formatDay(today(new Date('2026-12-31T22:59:59Z')))).toBe('2026-12-31');
  });

  it('can use another time zone', () => {
    expect(formatDay(today(new Date('2026-12-31T23:30:00Z'), 'UTC'))).toBe('2026-12-31');
  });

  it('defaults to now', () => {
    expect(formatDay(today())).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('startOfDay / addDays / daysBetween', () => {
  it('drops the time', () => {
    expect(formatDay(startOfDay(new Date('2026-12-13T18:45:00Z')))).toBe('2026-12-13');
  });

  it('adds days across month and year ends', () => {
    expect(formatDay(addDays(day(2026, 12, 30), 3))).toBe('2027-01-02');
    expect(formatDay(addDays(day(2028, 2, 28), 1))).toBe('2028-02-29');
    expect(formatDay(addDays(day(2026, 1, 1), -1))).toBe('2025-12-31');
  });

  it('counts whole days', () => {
    expect(daysBetween(day(2026, 12, 1), day(2026, 12, 15))).toBe(14);
    expect(daysBetween(day(2026, 12, 15), day(2026, 12, 1))).toBe(-14);
    expect(daysBetween(new Date('2026-12-01T23:00:00Z'), new Date('2026-12-02T01:00:00Z'))).toBe(1);
  });
});

describe('addMonthsClamped', () => {
  it('keeps the day when it exists', () => {
    expect(formatDay(addMonthsClamped(day(2026, 12, 13), 1))).toBe('2027-01-13');
    expect(formatDay(addMonthsClamped(day(2026, 12, 13), 0))).toBe('2026-12-13');
  });

  it('clamps to the last day of shorter months', () => {
    expect(formatDay(addMonthsClamped(day(2027, 1, 31), 1))).toBe('2027-02-28');
    expect(formatDay(addMonthsClamped(day(2028, 1, 31), 1))).toBe('2028-02-29'); // leap year
    expect(formatDay(addMonthsClamped(day(2027, 3, 31), 1))).toBe('2027-04-30');
  });

  it('goes back to the 31st after a short month when counted from the start', () => {
    expect(formatDay(addMonthsClamped(day(2027, 1, 31), 2))).toBe('2027-03-31');
  });

  it('crosses years in both directions', () => {
    expect(formatDay(addMonthsClamped(day(2026, 11, 30), 14))).toBe('2028-01-30');
    expect(formatDay(addMonthsClamped(day(2026, 3, 31), -1))).toBe('2026-02-28');
    expect(formatDay(addMonthsClamped(day(2026, 1, 15), -13))).toBe('2024-12-15');
  });

  it('rejects fractional months', () => {
    expect(() => addMonthsClamped(day(2026, 1, 1), 1.5)).toThrow(RangeError);
  });
});

describe('dueDates', () => {
  it('starts today and steps monthly', () => {
    expect(iso(dueDates(day(2026, 12, 13), 3))).toEqual(['2026-12-13', '2027-01-13', '2027-02-13']);
  });

  it('handles a plan started on the 31st across February', () => {
    expect(iso(dueDates(day(2027, 1, 31), 4))).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  });

  it('handles 29 Feb starts', () => {
    expect(iso(dueDates(day(2028, 2, 29), 13)).at(-1)).toBe('2029-02-28');
  });

  it('ignores the time of the start date', () => {
    expect(iso(dueDates(new Date('2026-12-13T15:00:00Z'), 1))).toEqual(['2026-12-13']);
  });

  it('rejects bad tenures', () => {
    expect(() => dueDates(day(2026, 1, 1), 0)).toThrow(RangeError);
    expect(() => dueDates(day(2026, 1, 1), 2.5)).toThrow(RangeError);
  });
});
```
