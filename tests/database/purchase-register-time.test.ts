import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';

import { openCashShift } from '../../src/main/database/repositories/cash-shifts.repo';

import {
  listPurchaseInvoices,
  listPurchaseReturns,
} from '../../src/main/database/repositories/purchases.repo';

describe('purchase register time policy', () => {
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

  function seedData() {
    const db = getDb();

    const supplier = db
      .prepare(
        `
      INSERT INTO suppliers (name)
      VALUES ('Purchase Time Test Supplier')
    `,
      )
      .run();

    const supplierId = Number(supplier.lastInsertRowid);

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
      INSERT INTO purchase_invoices (
        id,
        supplier_id,
        shift_id,
        business_date,
        created_at,
        sub_total,
        total_amount,
        remaining_amount,
        payment_status,
        status
      )
      VALUES (
        ?, ?, ?, ?,
        '2026-07-31 21:30:00',
        100, 100, 100,
        'unpaid', 'active'
      )
    `);

    insert.run(405, supplierId, shift.id, '2026-07-31');

    insert.run(1405, supplierId, null, '2026-08-01');

    const insertReturn = db.prepare(`
      INSERT INTO purchase_returns (
        id,
        purchase_id,
        supplier_id,
        shift_id,
        business_date,
        total_amount,
        created_at,
        created_by
      )
      VALUES (
        ?, ?, ?, ?, ?,
        25,
        '2026-07-31 22:00:00',
        1
      )
    `);

    insertReturn.run(25, 405, supplierId, shift.id, '2026-07-31');

    insertReturn.run(405, 1405, supplierId, null, '2026-08-01');

    return shift.id;
  }

  it('separates purchase execution and accounting dates', () => {
    const shiftId = seedData();

    expect(
      listPurchaseInvoices({
        ...august,
        date_basis: 'created',
      }).total,
    ).toBe(2);

    expect(
      listPurchaseInvoices({
        ...july,
        date_basis: 'created',
      }).total,
    ).toBe(0);

    expect(listPurchaseInvoices(july).total).toBe(1);
    expect(listPurchaseInvoices(august).total).toBe(1);

    expect(
      listPurchaseInvoices({
        shift_id: shiftId,
      }).rows[0],
    ).toMatchObject({
      id: 405,
      shift_id: shiftId,
      accounting_date: '2026-07-31',
    });

    expect(
      listPurchaseInvoices({
        shift_id: 0,
      }).rows[0],
    ).toMatchObject({
      id: 1405,
      accounting_date: '2026-08-01',
    });
  });

  it('separates purchase return execution and accounting dates', () => {
    const shiftId = seedData();

    expect(
      listPurchaseReturns({
        ...august,
        date_basis: 'created',
      }).total,
    ).toBe(2);

    expect(
      listPurchaseReturns({
        ...july,
        date_basis: 'created',
      }).total,
    ).toBe(0);

    expect(listPurchaseReturns(july).total).toBe(1);
    expect(listPurchaseReturns(august).total).toBe(1);

    expect(
      listPurchaseReturns({
        shift_id: shiftId,
      }).rows[0],
    ).toMatchObject({
      id: 25,
      shift_id: shiftId,
      accounting_date: '2026-07-31',
    });

    expect(
      listPurchaseReturns({
        shift_id: 0,
      }).rows[0],
    ).toMatchObject({
      id: 405,
      accounting_date: '2026-08-01',
    });
  });

  it('searches exact original purchase numbers and return codes', () => {
    seedData();

    const purchase = listPurchaseInvoices({
      search: '#405',
    });

    expect(purchase.total).toBe(1);
    expect(purchase.rows[0]).toMatchObject({ id: 405 });

    const returns = listPurchaseReturns({
      search: '#405',
    });

    expect(returns.total).toBe(1);
    expect(returns.rows[0]).toMatchObject({
      id: 25,
      purchase_id: 405,
    });

    const byCode = listPurchaseReturns({
      search: 'PR-00405',
    });

    expect(byCode.total).toBe(1);
    expect(byCode.rows[0]).toMatchObject({
      id: 405,
      purchase_id: 1405,
    });

    expect(
      listPurchaseReturns({
        search: '#99999',
      }).total,
    ).toBe(0);
  });
});
