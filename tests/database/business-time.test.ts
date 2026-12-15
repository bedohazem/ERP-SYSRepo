import { afterEach, describe, expect, it, vi } from 'vitest';

import { closeDb, getDb } from '../../src/main/database/db';

import { getStoredTimestampBusinessDate } from '../../src/shared/business-time';

function readBusinessDate(value: string | null) {
  return getDb().prepare('SELECT erp_business_date(?) AS day').get(value) as {
    day: string | null;
  };
}

describe('SQLite unified business time', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    closeDb();
  });

  it('uses Cairo calendar dates instead of host-local dates', () => {
    vi.stubEnv('TZ', process.env.TZ || 'UTC');

    expect(readBusinessDate('2026-07-10 21:30:00')).toEqual({
      day: '2026-07-11',
    });

    expect(readBusinessDate('2026-12-10 21:30:00')).toEqual({
      day: '2026-12-10',
    });
  });

  it('matches the shared time service during DST transitions', () => {
    for (const value of [
      '2026-04-23 21:59:59',
      '2026-04-23 22:00:00',
      '2026-10-29 20:59:59',
      '2026-10-29 21:00:00',
      '2026-10-29 22:00:00',
    ]) {
      expect(readBusinessDate(value).day).toBe(
        getStoredTimestampBusinessDate(value),
      );
    }
  });

  it('returns null for invalid or missing timestamps', () => {
    expect(readBusinessDate(null)).toEqual({ day: null });
    expect(readBusinessDate('invalid')).toEqual({ day: null });
    expect(readBusinessDate('2026-02-30 12:00:00')).toEqual({ day: null });
  });

  it('registers the SQL function again after reopening the database', () => {
    expect(readBusinessDate('2026-07-10 21:30:00')).toEqual({
      day: '2026-07-11',
    });

    closeDb();

    expect(readBusinessDate('2026-07-10 21:30:00')).toEqual({
      day: '2026-07-11',
    });
  });
});
