/**
 * Studio-timezone date handling. The Reporting MCP interprets bare
 * `YYYY-MM-DD` values as days in the studio's timezone with an inclusive end
 * day; the Partner API wants UTC instants. These helpers convert between the
 * two without a date library.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Offset of `tz` from UTC at `date`, in milliseconds (east positive). */
export function tzOffsetMs(date: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The UTC instant of local midnight starting `ymd` in `tz`. */
export function localMidnightUtc(ymd: string, tz: string): Date {
  const match = YMD.exec(ymd);
  if (!match) throw new Error(`Expected YYYY-MM-DD, got ${ymd}`);
  const guess = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  );
  const first = guess - tzOffsetMs(new Date(guess), tz);
  // Recheck once: the offset can differ across a DST change on that day.
  const second = guess - tzOffsetMs(new Date(first), tz);
  return new Date(second);
}

/** The calendar day (`YYYY-MM-DD`) of `date` in `tz`. */
export function localDate(date: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/** `YYYY-MM-DD HH:mm` in `tz`, for display. */
export function localDateTime(date: Date, tz: string): string {
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
  return `${localDate(date, tz)} ${time}`;
}

/**
 * ISO 8601 in `tz` with its UTC offset, as Arketa's reports write times
 * (`2026-11-01T09:00:00-05:00`). Seconds are kept; milliseconds dropped.
 */
export function isoLocal(date: Date, tz: string): string {
  const offsetMin = Math.round(tzOffsetMs(date, tz) / 60_000);
  const local = new Date(date.getTime() + offsetMin * 60_000);
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${local.toISOString().slice(0, 19)}${sign}${hh}:${mm}`;
}

/** English weekday name of `date` in `tz`. */
/** The studio-local day of `date`, at midnight, with its UTC offset. */
export function localDayStart(date: Date, tz: string): string {
  return isoLocal(localMidnightUtc(localDate(date, tz), tz), tz);
}

export function localWeekday(date: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'long',
  }).format(date);
}

/** Local hour (0-23) of `date` in `tz`. */
export function localHour(date: Date, tz: string): number {
  return Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(date),
  );
}

export function addDays(ymd: string, days: number): string {
  const match = YMD.exec(ymd);
  if (!match) throw new Error(`Expected YYYY-MM-DD, got ${ymd}`);
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) +
      days * DAY_MS,
  );
  return date.toISOString().slice(0, 10);
}

export function addMonths(ymd: string, months: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** A half-open UTC range `[from, to)` plus the local days it covers. */
export interface DateRange {
  from: Date;
  to: Date;
  /** First local day, inclusive. */
  startDate: string;
  /** Last local day, inclusive. */
  endDate: string;
}

/**
 * Resolves Reporting-MCP-style dates. `YYYY-MM-DD` is a studio-local day and
 * `endDate` is inclusive (the whole day). ISO date-times are taken as exact
 * instants.
 */
export function resolveRange(
  startDate: string,
  endDate: string,
  tz: string,
): DateRange {
  const from = YMD.test(startDate)
    ? localMidnightUtc(startDate, tz)
    : parseInstant(startDate);
  const to = YMD.test(endDate)
    ? localMidnightUtc(addDays(endDate, 1), tz)
    : parseInstant(endDate);
  if (!(to > from)) {
    throw new Error('endDate must be on or after startDate');
  }
  return {
    from,
    to,
    startDate: localDate(from, tz),
    endDate: localDate(new Date(to.getTime() - 1), tz),
  };
}

function parseInstant(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid date: ${value}. Use YYYY-MM-DD or ISO 8601.`);
  }
  return date;
}

export type NamedPeriod =
  'last_7_days' | 'last_30_days' | 'this_month' | 'last_month' | 'this_year';

/** Named periods as the Reporting MCP defines them, in the studio timezone. */
export function namedPeriod(
  period: NamedPeriod,
  tz: string,
  now: Date = new Date(),
): DateRange {
  const today = localDate(now, tz);
  const monthStart = `${today.slice(0, 7)}-01`;
  switch (period) {
    case 'last_7_days':
      return resolveRange(addDays(today, -7), addDays(today, -1), tz);
    case 'last_30_days':
      return resolveRange(addDays(today, -30), addDays(today, -1), tz);
    case 'this_month':
      return resolveRange(monthStart, today, tz);
    case 'last_month': {
      const lastMonthStart = addMonths(monthStart, -1);
      return resolveRange(lastMonthStart, addDays(monthStart, -1), tz);
    }
    case 'this_year':
      return resolveRange(`${today.slice(0, 4)}-01-01`, today, tz);
  }
}

export type CompareTo = 'previousPeriod' | 'sameLastYear' | 'none';

/** The comparison range for a period, or undefined for `none`. */
export function comparisonRange(
  range: DateRange,
  compareTo: CompareTo,
  tz: string,
): DateRange | undefined {
  if (compareTo === 'none') return undefined;
  if (compareTo === 'sameLastYear') {
    return resolveRange(
      addMonths(range.startDate, -12),
      addMonths(range.endDate, -12),
      tz,
    );
  }
  // A whole calendar month compares to the whole month before.
  const isWholeMonth =
    range.startDate.endsWith('-01') &&
    addDays(range.endDate, 1).endsWith('-01') &&
    range.startDate.slice(0, 7) === range.endDate.slice(0, 7);
  if (isWholeMonth) {
    const start = addMonths(range.startDate, -1);
    return resolveRange(start, addDays(range.startDate, -1), tz);
  }
  const days =
    Math.round(
      (localMidnightUtc(addDays(range.endDate, 1), tz).getTime() -
        localMidnightUtc(range.startDate, tz).getTime()) /
        DAY_MS,
    ) || 1;
  return resolveRange(
    addDays(range.startDate, -days),
    addDays(range.startDate, -1),
    tz,
  );
}

/** Start of the period (`day`, ISO `week` from Monday, or `month`) holding `ymd`. */
export function periodKey(
  ymd: string,
  groupBy: 'day' | 'week' | 'month',
): string {
  if (groupBy === 'day') return ymd;
  if (groupBy === 'month') return ymd.slice(0, 7);
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const weekday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return addDays(ymd, -weekday);
}
