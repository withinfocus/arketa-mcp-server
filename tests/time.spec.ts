import { describe, it, expect } from '@jest/globals';
import {
  addDays,
  addMonths,
  comparisonRange,
  isValidTimeZone,
  isoLocal,
  localDayStart,
  localDate,
  localDateTime,
  localHour,
  localMidnightUtc,
  localWeekday,
  namedPeriod,
  periodKey,
  resolveRange,
  tzOffsetMs,
} from '../src/time.js';

const NY = 'America/New_York';
const HOUR = 3_600_000;

describe('Time helpers', () => {
  describe('timezone offsets', () => {
    it('should give standard and daylight offsets', () => {
      expect(tzOffsetMs(new Date('2026-01-15T12:00:00Z'), NY)).toBe(-5 * HOUR);
      expect(tzOffsetMs(new Date('2026-07-15T12:00:00Z'), NY)).toBe(-4 * HOUR);
      expect(tzOffsetMs(new Date('2026-07-15T12:00:00Z'), 'UTC')).toBe(0);
      expect(tzOffsetMs(new Date('2026-07-15T12:00:00Z'), 'Asia/Kolkata')).toBe(
        5.5 * HOUR,
      );
    });

    it('should find local midnight in UTC', () => {
      expect(localMidnightUtc('2026-01-15', NY).toISOString()).toBe(
        '2026-01-15T05:00:00.000Z',
      );
      expect(localMidnightUtc('2026-07-15', NY).toISOString()).toBe(
        '2026-07-15T04:00:00.000Z',
      );
      expect(
        localMidnightUtc('2026-07-15', 'Australia/Sydney').toISOString(),
      ).toBe('2026-07-14T14:00:00.000Z');
    });

    it('should handle the days clocks change', () => {
      // Spring forward (2026-03-08) and fall back (2026-11-01) in New York.
      expect(localMidnightUtc('2026-03-08', NY).toISOString()).toBe(
        '2026-03-08T05:00:00.000Z',
      );
      expect(localMidnightUtc('2026-03-09', NY).toISOString()).toBe(
        '2026-03-09T04:00:00.000Z',
      );
      expect(localMidnightUtc('2026-11-01', NY).toISOString()).toBe(
        '2026-11-01T04:00:00.000Z',
      );
      expect(localMidnightUtc('2026-11-02', NY).toISOString()).toBe(
        '2026-11-02T05:00:00.000Z',
      );
    });

    it('should reject a malformed day', () => {
      expect(() => localMidnightUtc('2026/01/01', NY)).toThrow(
        'Expected YYYY-MM-DD',
      );
      expect(() => addDays('nope', 1)).toThrow('Expected YYYY-MM-DD');
    });
  });

  describe('local formatting', () => {
    const late = new Date('2026-01-16T03:30:00Z'); // 22:30 on the 15th in NY

    it('should format in the studio timezone', () => {
      expect(localDate(late, NY)).toBe('2026-01-15');
      expect(localDate(late, 'UTC')).toBe('2026-01-16');
      expect(localDateTime(late, NY)).toBe('2026-01-15 22:30');
      expect(localWeekday(late, NY)).toBe('Thursday');
      expect(localHour(late, NY)).toBe(22);
      expect(localHour(new Date('2026-01-15T05:00:00Z'), NY)).toBe(0);
    });

    it('should write ISO times with the studio offset, as Arketa does', () => {
      expect(isoLocal(new Date('2026-11-01T14:00:00.000Z'), NY)).toBe(
        '2026-11-01T09:00:00-05:00',
      );
      // Daylight saving time.
      expect(isoLocal(new Date('2026-07-01T13:00:00Z'), NY)).toBe(
        '2026-07-01T09:00:00-04:00',
      );
      expect(isoLocal(late, NY)).toBe('2026-01-15T22:30:00-05:00');
      expect(isoLocal(late, 'UTC')).toBe('2026-01-16T03:30:00+00:00');
      expect(isoLocal(late, 'Asia/Kolkata')).toBe('2026-01-16T09:00:00+05:30');
      // The same instant either way.
      expect(new Date(isoLocal(late, NY)).getTime()).toBe(late.getTime());
    });

    it('should give the studio-local day at midnight with its offset', () => {
      expect(localDayStart(late, NY)).toBe('2026-01-15T00:00:00-05:00');
      expect(localDayStart(late, 'UTC')).toBe('2026-01-16T00:00:00+00:00');
      expect(localDayStart(new Date('2026-07-01T13:00:00Z'), NY)).toBe(
        '2026-07-01T00:00:00-04:00',
      );
    });

    it('should validate timezone names', () => {
      expect(isValidTimeZone(NY)).toBe(true);
      expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false);
    });
  });

  describe('day arithmetic', () => {
    it('should add days across months and years', () => {
      expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
      expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
      expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    });

    it('should add months, clamping to the last day', () => {
      expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
      expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
      expect(addMonths('2026-01-15', -12)).toBe('2025-01-15');
      expect(addMonths('2026-11-30', 3)).toBe('2027-02-28');
    });

    it('should key days by period', () => {
      expect(periodKey('2026-12-16', 'day')).toBe('2026-12-16');
      expect(periodKey('2026-12-16', 'month')).toBe('2026-12');
      // 2026-12-16 is a Wednesday; weeks start on Monday.
      expect(periodKey('2026-12-16', 'week')).toBe('2026-12-14');
      expect(periodKey('2026-12-14', 'week')).toBe('2026-12-14');
      expect(periodKey('2026-12-20', 'week')).toBe('2026-12-14');
    });
  });

  describe('resolveRange', () => {
    it('should cover whole local days with an inclusive end', () => {
      const range = resolveRange('2026-01-01', '2026-01-31', NY);
      expect(range.from.toISOString()).toBe('2026-01-01T05:00:00.000Z');
      expect(range.to.toISOString()).toBe('2026-02-01T05:00:00.000Z');
      expect(range.startDate).toBe('2026-01-01');
      expect(range.endDate).toBe('2026-01-31');
    });

    it('should allow a single day', () => {
      const range = resolveRange('2026-07-04', '2026-07-04', NY);
      expect(range.to.getTime() - range.from.getTime()).toBe(24 * HOUR);
    });

    it('should take ISO date-times as exact instants', () => {
      const range = resolveRange(
        '2026-01-01T12:00:00Z',
        '2026-01-02T12:00:00Z',
        NY,
      );
      expect(range.from.toISOString()).toBe('2026-01-01T12:00:00.000Z');
      expect(range.to.toISOString()).toBe('2026-01-02T12:00:00.000Z');
      expect(range.startDate).toBe('2026-01-01');
      expect(range.endDate).toBe('2026-01-02');
    });

    it('should reject a backwards range or a bad date', () => {
      expect(() => resolveRange('2026-02-01', '2026-01-31', NY)).toThrow(
        'endDate must be on or after startDate',
      );
      expect(() => resolveRange('2026-01-01', 'yesterday', NY)).toThrow(
        'Invalid date: yesterday',
      );
    });
  });

  describe('namedPeriod', () => {
    // 01:00 UTC on Dec 15 is still Dec 14 in New York.
    const now = new Date('2026-12-15T01:00:00Z');

    it.each([
      ['last_7_days', '2026-12-07', '2026-12-13'],
      ['last_30_days', '2026-11-14', '2026-12-13'],
      ['this_month', '2026-12-01', '2026-12-14'],
      ['last_month', '2026-11-01', '2026-11-30'],
      ['this_year', '2026-01-01', '2026-12-14'],
    ] as const)(
      'should resolve %s in the studio timezone',
      (period, start, end) => {
        const range = namedPeriod(period, NY, now);
        expect(range.startDate).toBe(start);
        expect(range.endDate).toBe(end);
      },
    );

    it('should use the timezone to pick today', () => {
      expect(namedPeriod('this_month', 'UTC', now).endDate).toBe('2026-12-15');
    });

    it('should default to the current time', () => {
      const range = namedPeriod('last_7_days', NY);
      expect(range.endDate).toBe(addDays(localDate(new Date(), NY), -1));
    });
  });

  describe('comparisonRange', () => {
    it('should compare a whole month with the month before', () => {
      const range = resolveRange('2026-03-01', '2026-03-31', NY);
      const previous = comparisonRange(range, 'previousPeriod', NY)!;
      expect(previous.startDate).toBe('2026-02-01');
      expect(previous.endDate).toBe('2026-02-28');
    });

    it('should compare other ranges with the same length before', () => {
      const range = resolveRange('2026-03-05', '2026-03-11', NY);
      const previous = comparisonRange(range, 'previousPeriod', NY)!;
      expect(previous.startDate).toBe('2026-02-26');
      expect(previous.endDate).toBe('2026-03-04');
    });

    it('should count days correctly across a DST change', () => {
      const range = resolveRange('2026-03-08', '2026-03-14', NY);
      const previous = comparisonRange(range, 'previousPeriod', NY)!;
      expect(previous.startDate).toBe('2026-03-01');
      expect(previous.endDate).toBe('2026-03-07');
    });

    it('should compare with the same dates last year', () => {
      const range = resolveRange('2026-02-01', '2026-02-28', NY);
      const previous = comparisonRange(range, 'sameLastYear', NY)!;
      expect(previous.startDate).toBe('2025-02-01');
      expect(previous.endDate).toBe('2025-02-28');
    });

    it('should return nothing for none', () => {
      const range = resolveRange('2026-02-01', '2026-02-28', NY);
      expect(comparisonRange(range, 'none', NY)).toBeUndefined();
    });
  });
});
