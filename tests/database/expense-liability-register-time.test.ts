import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';

import {
  listExpenses,
  listExpensesPage,
} from '../../src/main/database/repositories/expense.repo';

import { getLiabilityStatement } from '../../src/main/database/repositories/liabilities.repo';

import { openCashShift } from '../../src/main/database/repositories/cash-shifts.repo';

describe('expense and liability register time', () => {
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

  function seedShift() {
    const shift = openCashShift({
      opening_counted_amount: 0,
      opened_by: 1,
    });

    getDb()
      .prepare(
        `
      UPDATE cash_shifts
      SET
        opened_at = '2026-07-31 19:00:00',
        business_date = '2026-07-31'
      WHERE id = ?
    `,
      )
      .run(shift.id);

    return shift.id;
  }

  function seedExpenses() {
    const shiftId = seedShift();

    const insert = getDb().prepare(`
      INSERT INTO expenses (
        title,
        amount,
        payment_method,
        created_by,
        shift_id,
        business_date,
        created_at
      )
      VALUES (
        'Time Test Expense',
        ?,
        'owner_cash',
        1,
        ?,
        ?,
        '2026-07-31 21:30:00'
      )
    `);

    insert.run(100, shiftId, '2026-07-31');
    insert.run(200, null, '2026-08-01');

    return shiftId;
  }

  const july = {
    date_from: '2026-07-31',
    date_to: '2026-07-31',
  };

  const august = {
    date_from: '2026-08-01',
    date_to: '2026-08-01',
  };

  it('separates execution dates and accounting dates', () => {
    seedExpenses();

    expect(
      listExpensesPage({
        ...august,
        date_basis: 'created',
      }).total,
    ).toBe(2);

    expect(
      listExpensesPage({
        ...july,
        date_basis: 'created',
      }).total,
    ).toBe(0);

    expect(listExpensesPage(july).total_amount).toBe(100);
    expect(listExpensesPage(august).total_amount).toBe(200);
  });

  it('uses matching time filters for expense list and print', () => {
    const shiftId = seedExpenses();

    const filters = {
      ...august,
      date_basis: 'created' as const,
      shift_id: shiftId,
    };

    const page = listExpensesPage(filters);
    const print = listExpenses(filters);

    expect(page.total).toBe(1);
    expect(page.total_amount).toBe(100);
    expect(print).toHaveLength(1);

    expect(print[0]).toMatchObject({
      shift_id: shiftId,
      accounting_date: '2026-07-31',
    });

    expect(
      listExpensesPage({
        shift_id: 0,
      }).total_amount,
    ).toBe(200);
  });

  it('does not include cancelled expenses in financial totals or printing', () => {
    seedExpenses();

    getDb()
      .prepare(
        `
      UPDATE expenses
      SET cancelled_at = CURRENT_TIMESTAMP
      WHERE amount = 100
    `,
      )
      .run();

    const filters = {
      ...august,
      date_basis: 'created' as const,
    };

    expect(listExpensesPage(filters).total).toBe(2);
    expect(listExpensesPage(filters).total_amount).toBe(200);
    expect(listExpenses(filters)).toHaveLength(1);
  });

  it('preserves liability payment accounting dates and balances', () => {
    const shiftId = seedShift();

    const db = getDb();

    const liability = db
      .prepare(
        `
      INSERT INTO store_liabilities (
        party_name,
        title,
        total_amount,
        paid_amount,
        remaining_amount,
        status
      )
      VALUES (
        'Time Test Party',
        'Time Test Liability',
        500,
        100,
        400,
        'open'
      )
    `,
      )
      .run();

    const liabilityId = Number(liability.lastInsertRowid);

    db.prepare(
      `
      INSERT INTO store_liability_payments (
        liability_id,
        amount,
        payment_method,
        created_by,
        shift_id,
        business_date,
        created_at
      )
      VALUES (
        ?, 100, 'owner_cash', 1, ?,
        '2026-07-31',
        '2026-07-31 21:30:00'
      )
    `,
    ).run(liabilityId, shiftId);

    const statement = getLiabilityStatement(liabilityId);

    expect(statement.payments).toHaveLength(1);

    expect(statement.payments[0]).toMatchObject({
      shift_id: shiftId,
      accounting_date: '2026-07-31',
    });

    expect(statement.liability).toMatchObject({
      total_amount: 500,
      paid_amount: 100,
      remaining_amount: 400,
    });
  });
});
