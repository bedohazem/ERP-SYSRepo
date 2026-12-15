import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';

import {
  getCashSummary,
  listCashMovements,
} from '../../src/main/database/repositories/cash.repo';

import { openCashShift } from '../../src/main/database/repositories/cash-shifts.repo';

describe('cash register date basis', () => {
  beforeEach(() => {
    closeDb();
    vi.stubEnv('TZ', process.env.TZ || 'UTC');
    getDb();
    resetDatabaseData();
  }, 30_000);

  afterEach(() => {
    closeDb();
    vi.unstubAllEnvs();
  });

  function seedMovements() {
    const db = getDb();

    const shift = openCashShift({
      opening_counted_amount: 0,
      opened_by: 1,
    });

    db.prepare(
      `
      UPDATE cash_shifts
      SET
        opened_at = '2026-07-31 19:00:00',
        business_date = '2026-07-31'
      WHERE id = ?
    `,
    ).run(shift.id);

    const insert = db.prepare(`
      INSERT INTO cash_movements (
        type,
        direction,
        amount,
        payment_method,
        created_by,
        shift_id,
        business_date,
        created_at
      )
      VALUES (
        'deposit',
        'in',
        ?,
        'owner_cash',
        1,
        ?,
        ?,
        '2026-07-31 21:30:00'
      )
    `);

    insert.run(100, shift.id, '2026-07-31');
    insert.run(200, null, '2026-08-01');

    return shift.id;
  }

  const account = {
    payment_method: 'owner_cash',
    type: 'deposit',
  };

  const july = {
    ...account,
    date_from: '2026-07-31',
    date_to: '2026-07-31',
  };

  const august = {
    ...account,
    date_from: '2026-08-01',
    date_to: '2026-08-01',
  };

  it('separates execution date from accounting date', () => {
    const shiftId = seedMovements();

    expect(
      listCashMovements({
        ...august,
        date_basis: 'created',
      }).total,
    ).toBe(2);

    expect(
      listCashMovements({
        ...july,
        date_basis: 'created',
      }).total,
    ).toBe(0);

    const accounting = listCashMovements(july);

    expect(accounting.total).toBe(1);

    expect(accounting.rows[0]).toMatchObject({
      shift_id: shiftId,
      accounting_date: '2026-07-31',
    });
  });

  it('filters movements with and without a shift', () => {
    const shiftId = seedMovements();

    expect(
      listCashMovements({
        ...account,
        shift_id: shiftId,
      }).total,
    ).toBe(1);

    const noShift = listCashMovements({
      ...account,
      shift_id: 0,
    });

    expect(noShift.total).toBe(1);
    expect(noShift.rows[0]).toMatchObject({
      amount: 200,
      accounting_date: '2026-08-01',
    });
  });

  it('keeps the filtered summary consistent without changing account balance', () => {
    seedMovements();

    expect(getCashSummary(july).balance).toBe(100);

    expect(getCashSummary(august).balance).toBe(200);

    expect(
      getCashSummary({
        ...august,
        date_basis: 'created',
      }).balance,
    ).toBe(300);

    expect(getCashSummary(account).balance).toBe(300);
  });
});
