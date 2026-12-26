import { describe, expect, it, vi } from 'vitest';

import {
  formatStoreDateTime,
  formatStoreTime,
  BUSINESS_TIME_ZONE,
  getStoreDateKey,
  getStoreTimeKey,
  parseStoredUtcTimestamp,
  getStoredTimestampBusinessDate,
  getCalendarDayDifference,
  isPreviousBusinessDate,
  getCalendarMonthRange,
  isValidBusinessDate,
} from '../../src/shared/business-time';

describe('previous shift business day warning', () => {
  it('warns after Cairo midnight in winter', () => {
    const before = getStoreDateKey(Date.parse('2026-12-11T21:59:59Z'));

    const after = getStoreDateKey(Date.parse('2026-12-11T22:00:00Z'));

    expect(isPreviousBusinessDate('2026-12-11', before)).toBe(false);

    expect(isPreviousBusinessDate('2026-12-11', after)).toBe(true);
  });

  it('warns after Cairo midnight in summer', () => {
    const before = getStoreDateKey(Date.parse('2026-07-31T20:59:59Z'));

    const after = getStoreDateKey(Date.parse('2026-07-31T21:00:00Z'));

    expect(isPreviousBusinessDate('2026-07-31', before)).toBe(false);

    expect(isPreviousBusinessDate('2026-07-31', after)).toBe(true);
  });

  it('handles year rollover and invalid dates', () => {
    expect(isPreviousBusinessDate('2026-12-31', '2027-01-01')).toBe(true);

    expect(isPreviousBusinessDate('2027-01-01', '2027-01-01')).toBe(false);

    expect(isPreviousBusinessDate('2027-01-02', '2027-01-01')).toBe(false);

    expect(isPreviousBusinessDate('2026-02-30', '2027-01-01')).toBe(false);

    expect(isPreviousBusinessDate(null, '2027-01-01')).toBe(false);
  });
});

describe('unified business time', () => {
  it('uses the Cairo timezone independently of the host timezone', () => {
    expect(BUSINESS_TIME_ZONE).toBe('Africa/Cairo');

    const timestamp = Date.parse('2026-12-11T22:30:00Z');

    for (const timezone of ['UTC', 'America/New_York', 'Asia/Tokyo']) {
      vi.stubEnv('TZ', timezone);

      try {
        expect(getStoreDateKey(timestamp)).toBe('2026-12-12');
        expect(getStoreTimeKey(timestamp)).toBe('00:30:00');
      } finally {
        vi.unstubAllEnvs();
      }
    }
  });

  it('uses the correct winter offset', () => {
    const timestamp = Date.parse('2026-01-10T12:00:00Z');

    expect(getStoreTimeKey(timestamp)).toBe('14:00:00');
  });

  it('uses the correct summer offset', () => {
    const timestamp = Date.parse('2026-07-10T12:00:00Z');

    expect(getStoreTimeKey(timestamp)).toBe('15:00:00');
  });

  it('handles the spring transition without inventing a local hour', () => {
    const before = Date.parse('2026-04-23T21:59:59Z');
    const after = Date.parse('2026-04-23T22:00:00Z');

    expect(getStoreDateKey(before)).toBe('2026-04-23');
    expect(getStoreTimeKey(before)).toBe('23:59:59');

    expect(getStoreDateKey(after)).toBe('2026-04-24');
    expect(getStoreTimeKey(after)).toBe('01:00:00');

    expect(after - before).toBe(1000);
  });

  it('handles the autumn transition and repeated local hour', () => {
    const before = Date.parse('2026-10-29T20:59:59Z');
    const after = Date.parse('2026-10-29T21:00:00Z');

    expect(getStoreDateKey(before)).toBe('2026-10-29');
    expect(getStoreTimeKey(before)).toBe('23:59:59');

    expect(getStoreDateKey(after)).toBe('2026-10-29');
    expect(getStoreTimeKey(after)).toBe('23:00:00');

    expect(after - before).toBe(1000);

    const first = Date.parse('2026-10-29T20:30:00Z');
    const second = Date.parse('2026-10-29T21:30:00Z');

    expect(getStoreTimeKey(first)).toBe('23:30:00');
    expect(getStoreTimeKey(second)).toBe('23:30:00');

    expect(second - first).toBe(3_600_000);
  });

  it('parses SQLite timestamps as UTC and respects ISO offsets', () => {
    const expected = Date.parse('2026-07-10T12:00:00Z');

    expect(parseStoredUtcTimestamp('2026-07-10 12:00:00')).toBe(expected);

    expect(parseStoredUtcTimestamp('2026-07-10T12:00:00Z')).toBe(expected);

    expect(parseStoredUtcTimestamp('2026-07-10T15:00:00+03:00')).toBe(expected);

    expect(parseStoredUtcTimestamp('2026-07-10T12:00:00.125Z')).toBe(
      expected + 125,
    );
  });

  it('preserves stored date-only values', () => {
    expect(getStoredTimestampBusinessDate('2026-10-29')).toBe('2026-10-29');

    expect(parseStoredUtcTimestamp('2026-10-29')).toBeNull();
  });

  it('rejects invalid timestamps and calendar dates', () => {
    for (const value of [
      null,
      undefined,
      '',
      'invalid',
      '2026-02-30 12:00:00',
      '2026-13-01 12:00:00',
      '2026-10-29 25:00:00',
      '2026-10-29 12:60:00',
    ]) {
      expect(parseStoredUtcTimestamp(value)).toBeNull();
      expect(getStoredTimestampBusinessDate(value)).toBeNull();
    }

    expect(isValidBusinessDate('2026-02-29')).toBe(false);
    expect(isValidBusinessDate('2028-02-29')).toBe(true);
  });

  it('calculates calendar gaps across DST and year boundaries', () => {
    expect(getCalendarDayDifference('2026-04-23', '2026-04-24')).toBe(1);

    expect(getCalendarDayDifference('2026-10-29', '2026-10-30')).toBe(1);

    expect(getCalendarDayDifference('2026-12-31', '2027-01-01')).toBe(1);

    expect(getCalendarDayDifference('2027-01-01', '2026-12-31')).toBe(-1);

    expect(() =>
      getCalendarDayDifference('2026-02-30', '2026-03-01'),
    ).toThrow();
  });

  it('calculates the correct Cairo date from stored UTC timestamps', () => {
    expect(getStoredTimestampBusinessDate('2026-07-10 21:30:00')).toBe(
      '2026-07-11',
    );

    expect(getStoredTimestampBusinessDate('2026-12-10 21:30:00')).toBe(
      '2026-12-10',
    );
  });
});

it('calculates calendar month boundaries independently of DST', () => {
  expect(getCalendarMonthRange('2026-04')).toEqual({
    from: '2026-04-01',
    to: '2026-04-30',
  });

  expect(getCalendarMonthRange('2026-10')).toEqual({
    from: '2026-10-01',
    to: '2026-10-31',
  });

  expect(getCalendarMonthRange('2026-12')).toEqual({
    from: '2026-12-01',
    to: '2026-12-31',
  });

  expect(getCalendarMonthRange('2027-01')).toEqual({
    from: '2027-01-01',
    to: '2027-01-31',
  });

  expect(getCalendarMonthRange('2028-02')).toEqual({
    from: '2028-02-01',
    to: '2028-02-29',
  });

  expect(getCalendarMonthRange('2026-02')).toEqual({
    from: '2026-02-01',
    to: '2026-02-28',
  });

  expect(getCalendarMonthRange('2026-13')).toBeNull();
  expect(getCalendarMonthRange('invalid')).toBeNull();
  expect(getCalendarMonthRange('')).toBeNull();
});

it('displays 12-hour times with AM and PM', () => {
  const at = (utc: string) => Date.parse(`2026-12-26T${utc}Z`);

  // القاهرة شتاءً = UTC+2.
  expect(formatStoreTime(at('22:05:09'))).toBe('12:05 AM');
  expect(formatStoreTime(at('06:49:00'))).toBe('08:49 AM');
  expect(formatStoreTime(at('10:00:00'))).toBe('12:00 PM');
  expect(formatStoreTime(at('21:59:59'))).toBe('11:59 PM');
  // العلامة في الأول بتمنع قلب الترتيب جوه الجمل العربي.
  expect(formatStoreDateTime(at('19:28:00'))).toBe('\u200e26/12/2026 09:28 PM');
});
