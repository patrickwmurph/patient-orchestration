/** D20-B business-day calendar and local wall-clock helpers. */
import { describe, expect, it } from 'vitest';
import {
  addBusinessDays, addLocalMs, businessDaysBetween, customPeriod, inPeriod, instantToLocal, isBusinessDay, isLocalMinute, median, monthPeriod, normalizeLocal, toLocal,
} from '../../src/lib/calendar';

describe('business-day calendar (Mon–Fri, [start, end))', () => {
  it('counts weekdays from the start date up to but excluding the end date', () => {
    expect(businessDaysBetween('2026-10-01', '2026-10-01')).toBe(0); // same day
    expect(businessDaysBetween('2026-10-01', '2026-10-02')).toBe(1); // Thu → Fri
    expect(businessDaysBetween('2026-10-02', '2026-10-05')).toBe(1); // Fri → Mon
    expect(businessDaysBetween('2026-10-03', '2026-10-05')).toBe(0); // Sat → Mon: weekend receipt starts Monday
    expect(businessDaysBetween('2026-09-20', '2026-10-01')).toBe(8); // Sun 9/20 → Thu 10/1
    expect(businessDaysBetween('2026-10-08', '2026-10-01')).toBe(-5); // negative when reversed
    expect(businessDaysBetween('2026-10-06T09:00', '2026-10-08T10:30')).toBe(2); // date-times use the date part
  });
  it('respects a configurable holiday list', () => {
    const cal = { holidays: ['2026-10-05'] };
    expect(isBusinessDay('2026-10-05')).toBe(true);
    expect(isBusinessDay('2026-10-05', cal)).toBe(false);
    expect(isBusinessDay('2026-10-03')).toBe(false);
    expect(businessDaysBetween('2026-10-02', '2026-10-07', cal)).toBe(2); // Fri, (Mon holiday), Tue
    expect(addBusinessDays('2026-10-02', 1, cal)).toBe('2026-10-06');
  });
  it('adds business days across weekends', () => {
    expect(addBusinessDays('2026-10-01', 1)).toBe('2026-10-02');
    expect(addBusinessDays('2026-10-02', 1)).toBe('2026-10-05');
    expect(addBusinessDays('2026-10-03', 1)).toBe('2026-10-05');
  });
});

describe('local wall-clock times and reporting periods', () => {
  it('validates and normalizes local times; converts instants to Northpoint local', () => {
    expect(isLocalMinute('2026-10-01T08:00')).toBe(true);
    expect(isLocalMinute('2026-02-30T08:00')).toBe(false);
    expect(normalizeLocal('2026-10-01T08:00')).toBe('2026-10-01T08:00:00.000');
    expect(addLocalMs('2026-10-01T23:59:59.999', 1)).toBe('2026-10-02T00:00:00.000');
    expect(instantToLocal('2026-10-01T12:00:00.000Z')).toBe('2026-10-01T08:00:00.000'); // EDT = UTC−4
    expect(instantToLocal('2026-12-01T12:00:00.000Z')).toBe('2026-12-01T07:00:00.000'); // EST = UTC−5
    expect(toLocal('2026-10-05T09:00')).toBe('2026-10-05T09:00:00.000');
    expect(toLocal('not a time')).toBeNull();
  });
  it('builds inclusive calendar-month and custom periods', () => {
    expect(monthPeriod('2026-10')).toEqual({ start: '2026-10-01', end: '2026-10-31', label: '2026-10' });
    expect(monthPeriod('2026-02').end).toBe('2026-02-28');
    expect(() => monthPeriod('2026-13')).toThrow();
    expect(() => customPeriod('2026-10-05', '2026-10-01')).toThrow();
    const p = monthPeriod('2026-10');
    expect(inPeriod('2026-10-31T23:59', p)).toBe(true);
    expect(inPeriod('2026-11-01T00:00', p)).toBe(false);
  });
  it('median: middle value, mean of the two middles, null when empty', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 8])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});
