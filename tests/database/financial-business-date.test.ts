import { beforeEach, describe, expect, it } from 'vitest';

import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';

import { openCashShift } from '../../src/main/database/repositories/cash-shifts.repo';

import { resolveFinancialBusinessDate } from '../../src/main/database/financial-business-date';

import { getLocalBusinessDate } from '../../src/main/database/system-clock-guard';

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);

  value.setUTCDate(value.getUTCDate() + days);

  return value.toISOString().slice(0, 10);
}

describe('financial business date', () => {
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
  }, 30_000);

  it('uses the current date for an allowed no-shift operation before the first shift', () => {
    expect(resolveFinancialBusinessDate(null)).toBe(getLocalBusinessDate());
  });

  it('uses the current date when it matches the latest shift date', () => {
    openCashShift({
      opening_counted_amount: 0,

      opened_by: 1,
    });

    expect(resolveFinancialBusinessDate(null)).toBe(getLocalBusinessDate());
  });

  it('allows the day immediately after the latest shift', () => {
    const db = getDb();

    const shift = openCashShift({
      opening_counted_amount: 0,

      opened_by: 1,
    });

    const currentDate = getLocalBusinessDate();

    const yesterday = addDays(currentDate, -1);

    db.prepare(
      `
          UPDATE cash_shifts

          SET business_date = ?

          WHERE id = ?
          `,
    ).run(yesterday, shift.id);

    expect(resolveFinancialBusinessDate(null)).toBe(currentDate);
  });

  it('blocks a date older than the latest shift', () => {
    const db = getDb();

    const shift = openCashShift({
      opening_counted_amount: 0,

      opened_by: 1,
    });

    const tomorrow = addDays(getLocalBusinessDate(), 1);

    db.prepare(
      `
          UPDATE cash_shifts

          SET business_date = ?

          WHERE id = ?
          `,
    ).run(tomorrow, shift.id);

    expect(() => resolveFinancialBusinessDate(null)).toThrow('أقدم من آخر شفت');
  });

  it('blocks a forward jump greater than one day', () => {
    const db = getDb();

    const shift = openCashShift({
      opening_counted_amount: 0,

      opened_by: 1,
    });

    const oldDate = addDays(getLocalBusinessDate(), -3);

    db.prepare(
      `
          UPDATE cash_shifts

          SET business_date = ?

          WHERE id = ?
          `,
    ).run(oldDate, shift.id);

    expect(() => resolveFinancialBusinessDate(null)).toThrow(
      'افتح شفتًا جديدًا أولًا لتأكيد التاريخ',
    );
  });

  it('uses the closing day of a multi-day shift for no-shift continuity', () => {
    const db = getDb();

    const shift = openCashShift({
      opening_counted_amount: 0,
      opened_by: 1,
    });

    const currentDate = getLocalBusinessDate();

    const oldBusinessDate = addDays(currentDate, -3);

    db.prepare(
      `
      UPDATE cash_shifts
      SET
        business_date = ?,
        status = 'closed',
        closed_at = CURRENT_TIMESTAMP,
        closed_by = 1
      WHERE id = ?
    `,
    ).run(oldBusinessDate, shift.id);

    expect(resolveFinancialBusinessDate(null)).toBe(currentDate);

    expect(resolveFinancialBusinessDate(shift.id)).toBe(oldBusinessDate);
  });

  it('always uses the shift snapshot for a shift-bound operation', () => {
    const shift = openCashShift({
      opening_counted_amount: 0,

      opened_by: 1,
    });

    expect(resolveFinancialBusinessDate(shift.id)).toBe(shift.business_date);
  });
});
