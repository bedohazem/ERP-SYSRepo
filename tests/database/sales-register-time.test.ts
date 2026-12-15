import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';

import { openCashShift } from '../../src/main/database/repositories/cash-shifts.repo';

import {
  listSales,
  listSaleReturns,
} from '../../src/main/database/repositories/sales.repo';

import { listSaleExchanges } from '../../src/main/database/repositories/sales-exchange.repo';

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

function seedSale(
  shiftId: number | null,
  businessDate: string,
  createdAt: string,
) {
  const result = getDb()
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
      'sale', 1, ?, ?, ?,
      100, 100, 100, 'cash'
    )
  `,
    )
    .run(shiftId, businessDate, createdAt);

  return Number(result.lastInsertRowid);
}

describe('sales register date basis', () => {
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

  const july = {
    date_from: '2026-07-31',
    date_to: '2026-07-31',
  };

  const august = {
    date_from: '2026-08-01',
    date_to: '2026-08-01',
  };

  it('separates sale execution date from the accounting date', () => {
    const shiftId = seedShift();

    const saleId = seedSale(shiftId, '2026-07-31', '2026-07-31 21:30:00');

    const actual = listSales({
      ...august,
      date_basis: 'created',
    });

    expect(actual.total).toBe(1);
    expect(actual.rows[0]).toMatchObject({
      id: saleId,
      shift_id: shiftId,
      accounting_date: '2026-07-31',
    });

    expect(
      listSales({
        ...july,
        date_basis: 'created',
      }).total,
    ).toBe(0);

    expect(
      listSales({
        ...july,
        date_basis: 'business',
      }).total,
    ).toBe(1);

    expect(
      listSales({
        ...august,
        date_basis: 'business',
      }).total,
    ).toBe(0);

    expect(listSales(july).total).toBe(1);
  });

  it('filters a specific shift and operations without a shift', () => {
    const shiftId = seedShift();

    seedSale(shiftId, '2026-07-31', '2026-07-31 21:30:00');

    const noShiftId = seedSale(null, '2026-08-01', '2026-07-31 21:40:00');

    expect(
      listSales({
        ...august,
        date_basis: 'created',
      }).total,
    ).toBe(2);

    expect(
      listSales({
        shift_id: shiftId,
      }).total,
    ).toBe(1);

    const noShift = listSales({
      shift_id: 0,
    });

    expect(noShift.total).toBe(1);
    expect(noShift.rows[0]).toMatchObject({
      id: noShiftId,
      accounting_date: '2026-08-01',
    });

    expect(
      listSales({
        shift_id: shiftId + 9999,
      }).total,
    ).toBe(0);
  });

  it('separates return execution and accounting dates', () => {
    const shiftId = seedShift();

    const saleId = seedSale(shiftId, '2026-07-31', '2026-07-31 19:30:00');

    const result = getDb()
      .prepare(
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
      )
      .run(saleId, shiftId);

    const actual = listSaleReturns({
      ...august,
      date_basis: 'created',
      shift_id: shiftId,
    });

    expect(actual.total).toBe(1);

    expect(actual.rows[0]).toMatchObject({
      id: Number(result.lastInsertRowid),
      accounting_date: '2026-07-31',
      shift_id: shiftId,
    });

    expect(listSaleReturns({ search: '#' + saleId }).total).toBe(1);

    expect(
      listSaleReturns({
        search: '# ' + saleId,
      }).total,
    ).toBe(1);

    expect(
      listSaleReturns({
        search: 'RET-' + String(result.lastInsertRowid).padStart(5, '0'),
      }).total,
    ).toBe(1);

    expect(
      listSaleReturns({
        search: '#' + (saleId + 99999),
      }).total,
    ).toBe(0);

    expect(listSaleReturns(july).total).toBe(1);
    expect(listSaleReturns(august).total).toBe(0);

    expect(
      listSaleReturns({
        shift_id: 0,
      }).total,
    ).toBe(0);
  });

  it('separates exchange execution and accounting dates', () => {
    const shiftId = seedShift();

    const saleId = seedSale(shiftId, '2026-07-31', '2026-07-31 19:30:00');

    const result = getDb()
      .prepare(
        `
      INSERT INTO sale_exchanges (
        original_sale_id,
        user_id,
        shift_id,
        promotion_group_id,
        difference_amount,
        business_date,
        created_at
      )
      VALUES (
        ?, 1, ?, 'time-test-group', 20,
        '2026-07-31',
        '2026-07-31 22:30:00'
      )
    `,
      )
      .run(saleId, shiftId);

    const actual = listSaleExchanges({
      ...august,
      date_basis: 'created',
      shift_id: shiftId,
    });

    expect(actual.total).toBe(1);

    expect(actual.rows[0]).toMatchObject({
      id: Number(result.lastInsertRowid),
      accounting_date: '2026-07-31',
      shift_id: shiftId,
    });

    expect(
      listSaleExchanges({
        search: '#' + saleId,
      }).total,
    ).toBe(1);

    expect(
      listSaleExchanges({
        search: '# ' + saleId,
      }).total,
    ).toBe(1);

    expect(
      listSaleExchanges({
        search: 'EXC-' + String(result.lastInsertRowid).padStart(5, '0'),
      }).total,
    ).toBe(1);

    expect(
      listSaleExchanges({
        search: '#' + (saleId + 99999),
      }).total,
    ).toBe(0);

    expect(listSaleExchanges(july).total).toBe(1);
    expect(listSaleExchanges(august).total).toBe(0);

    expect(
      listSaleExchanges({
        shift_id: 0,
      }).total,
    ).toBe(0);
  });
});
