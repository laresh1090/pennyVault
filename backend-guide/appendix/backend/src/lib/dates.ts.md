# backend/src/lib/dates.ts

Copy this file to `project/backend/src/lib/dates.ts`. 79 lines. Generated from the real code: do not edit here.

```ts
/*
 * Calendar dates for schedules. Pure functions.
 *
 * A "day" is a Date at 00:00 UTC that stands for a calendar date, which is exactly how Prisma
 * reads and writes `@db.Date` columns (Installment.dueDate, Plan.nextDueDate). "Today" is
 * worked out in the business time zone (Africa/Lagos) so a payment made at 00:30 in Lagos
 * counts for the Lagos date, not the UTC one.
 */

export const BUSINESS_TZ = 'Africa/Lagos';
const DAY_MS = 86_400_000;

/** Calendar day for `y`, `m` (1-12), `d`. */
export function day(y: number, m: number, d: number): Date {
  return new Date(Date.UTC(y, m - 1, d));
}

/** Parse `YYYY-MM-DD` into a calendar day. Throws on anything else, including impossible dates. */
export function parseDay(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) throw new RangeError(`Not a YYYY-MM-DD date: ${iso}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const out = day(y, mo, d);
  if (out.getUTCFullYear() !== y || out.getUTCMonth() !== mo - 1 || out.getUTCDate() !== d) {
    throw new RangeError(`Not a real date: ${iso}`);
  }
  return out;
}

/** `YYYY-MM-DD` for a calendar day. */
export function formatDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The calendar date it is right now in `tz` (default Africa/Lagos). */
export function today(now: Date = new Date(), tz: string = BUSINESS_TZ): Date {
  // en-CA formats as YYYY-MM-DD
  const iso = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return parseDay(iso);
}

/** Strip the time: the calendar day a Date falls on in UTC. */
export function startOfDay(d: Date): Date {
  return day(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function addDays(d: Date, n: number): Date {
  return new Date(startOfDay(d).getTime() + n * DAY_MS);
}

/** Whole days from `a` to `b` (negative if `b` is earlier). */
export function daysBetween(a: Date, b: Date): number {
  return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / DAY_MS);
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-12; day 0 of the next month = last day of this one
}

/**
 * Same day-of-month `n` months later, clamped to the month's last day:
 * 31 Jan + 1 = 28 Feb (29 in a leap year), 31 Jan + 2 = 31 Mar.
 * Always count from the ORIGINAL date (not the previous result) so the 31st comes back after February.
 */
export function addMonthsClamped(start: Date, n: number): Date {
  if (!Number.isInteger(n)) throw new RangeError(`months must be a whole number (got ${n})`);
  const total = start.getUTCFullYear() * 12 + start.getUTCMonth() + n;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return day(y, m, Math.min(start.getUTCDate(), daysInMonth(y, m)));
}

/** Due dates for a plan: installment 1 on `start`, installment k on `start` + (k-1) months. */
export function dueDates(start: Date, tenure: number): Date[] {
  if (!Number.isInteger(tenure) || tenure < 1) throw new RangeError(`tenure must be a whole number >= 1 (got ${tenure})`);
  const first = startOfDay(start);
  return Array.from({ length: tenure }, (_, i) => addMonthsClamped(first, i));
}
```
