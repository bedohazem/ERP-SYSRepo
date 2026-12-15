import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';

import { listActivityLogs } from '../../src/main/database/repositories/activity.repo';

import {
  openCashShift,
  getCashShiftDaySummary,
} from '../../src/main/database/repositories/cash-shifts.repo';

import {
  createSalesperson,
  getSalespeoplePerformance,
} from '../../src/main/database/repositories/salespeople.repo';

import { listSaleReturns } from '../../src/main/database/repositories/sales.repo';

describe('unified business time repository queries', () => {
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

  it('filters activity logs by the actual Cairo execution date', () => {
    const db = getDb();

    const insert = db.prepare(`
      INSERT INTO activity_logs (
        user_id,
        action,
        created_at
      )
      VALUES (1, 'time_query_test', ?)
    `);

    insert.run('2026-07-10 20:59:59');
    insert.run('2026-07-10 21:00:00');
    insert.run('2026-07-11 20:59:59');
    insert.run('2026-07-11 21:00:00');

    const result = listActivityLogs({
      action: 'time_query_test',
      date_from: '2026-07-11',
      date_to: '2026-07-11',
    });

    expect(result.total).toBe(2);
  });

  it('preserves the stored accounting date in shift summaries', () => {
    const shift = openCashShift({
      opening_counted_amount: 0,
      opened_by: 1,
    });

    getDb()
      .prepare(
        `
      UPDATE cash_shifts
      SET
        opened_at = '2026-07-31 21:30:00',
        business_date = '2026-07-31'
      WHERE id = ?
    `,
      )
      .run(shift.id);

    expect(
      getCashShiftDaySummary({
        business_date: '2026-07-31',
      }).shifts_count,
    ).toBe(1);

    expect(
      getCashShiftDaySummary({
        business_date: '2026-08-01',
      }).shifts_count,
    ).toBe(0);
  });

  it('attributes seller performance to the shift accounting month and no-shift sales to Cairo', () => {
    const db = getDb();

    const seller = createSalesperson('Time Query Seller');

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
      INSERT INTO sales (
        type,
        user_id,
        salesperson_id,
        salesperson_name,
        shift_id,
        business_date,
        created_at,
        sub_total,
        discount_value,
        grand_total,
        paid,
        payment_method
      )
      VALUES (
        'sale',
        1,
        ?, ?, ?, ?, ?,
        100,
        10,
        90,
        90,
        'cash'
      )
    `);

    insert.run(
      seller.id,
      seller.name,
      shift.id,
      '2026-07-31',
      '2026-07-31 21:30:00',
    );

    insert.run(
      seller.id,
      seller.name,
      null,
      '2026-08-01',
      '2026-07-31 21:30:00',
    );

    const july = getSalespeoplePerformance('2026-07').find(
      (row) => row.id === seller.id,
    );

    const august = getSalespeoplePerformance('2026-08').find(
      (row) => row.id === seller.id,
    );

    expect(july?.sales_count).toBe(1);
    expect(july?.net_sales).toBe(90);
    expect(july?.normal_discount_total).toBe(10);

    expect(august?.sales_count).toBe(1);
    expect(august?.net_sales).toBe(90);
    expect(august?.normal_discount_total).toBe(10);
  });

  it('uses Cairo for legacy sales without a stored accounting date', () => {
    const seller = createSalesperson('Legacy Time Seller');

    getDb()
      .prepare(
        `
      INSERT INTO sales (
        type,
        user_id,
        salesperson_id,
        salesperson_name,
        created_at,
        sub_total,
        grand_total,
        paid,
        payment_method
      )
      VALUES (
        'sale',
        1,
        ?, ?,
        '2026-07-31 21:30:00',
        100,
        100,
        100,
        'cash'
      )
    `,
      )
      .run(seller.id, seller.name);

    const july = getSalespeoplePerformance('2026-07').find(
      (row) => row.id === seller.id,
    );

    const august = getSalespeoplePerformance('2026-08').find(
      (row) => row.id === seller.id,
    );

    expect(july?.sales_count).toBe(0);
    expect(august?.sales_count).toBe(1);
  });

  it('preserves the return accounting date from the shift snapshot', () => {
    const db = getDb();

    const shift = openCashShift({
      opening_counted_amount: 0,
      opened_by: 1,
    });

    db.prepare(
      `
      UPDATE cash_shifts
      SET
        opened_at = '2026-07-31 21:30:00',
        business_date = '2026-07-31'
      WHERE id = ?
    `,
    ).run(shift.id);

    const sale = db
      .prepare(
        `
      INSERT INTO sales (
        type,
        user_id,
        shift_id,
        business_date,
        created_at,
        sub_total,
        grand_total,
        paid,
        payment_method
      )
      VALUES (
        'sale',
        1,
        ?,
        '2026-07-31',
        '2026-07-31 21:40:00',
        100,
        100,
        100,
        'cash'
      )
    `,
      )
      .run(shift.id);

    db.prepare(
      `
      INSERT INTO sale_returns (
        original_sale_id,
        user_id,
        shift_id,
        refund_amount,
        created_at
      )
      VALUES (
        ?, 1, ?, 50,
        '2026-07-31 22:00:00'
      )
    `,
    ).run(Number(sale.lastInsertRowid), shift.id);

    expect(
      listSaleReturns({
        date_from: '2026-07-31',
        date_to: '2026-07-31',
      }).total,
    ).toBe(1);

    expect(
      listSaleReturns({
        date_from: '2026-08-01',
        date_to: '2026-08-01',
      }).total,
    ).toBe(0);
  });
});
