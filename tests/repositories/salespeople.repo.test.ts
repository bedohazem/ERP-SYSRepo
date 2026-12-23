import { beforeEach, describe, expect, it } from 'vitest';

import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';

import {
  createSalesperson,
  getSalespersonById,
  listSalespeople,
  setSalespersonActive,
  updateSalesperson,
  getSalespeoplePerformance,
  setSalespersonMonthlyTarget,
} from '../../src/main/database/repositories/salespeople.repo';

describe('salespeople repository', () => {
  beforeEach(() => {
    closeDb();

    getDb();

    resetDatabaseData();
  }, 30_000); // ERP_CORRECTION_HARDENING_V15

  it('creates and lists active salespeople', () => {
    const first = createSalesperson('محمد');

    const second = createSalesperson('أحمد');

    expect(first.id).toBeGreaterThan(0);

    expect(second.id).toBeGreaterThan(0);

    const rows = listSalespeople({
      active_only: true,
    });

    expect(rows).toHaveLength(2);

    expect(rows.every((row) => row.is_active === 1)).toBe(true);
  });

  it('prevents duplicate names case insensitively', () => {
    createSalesperson('Seller One');

    expect(() => createSalesperson('seller one')).toThrow(
      'اسم البائع مستخدم بالفعل',
    );
  });

  it('updates salesperson name', () => {
    const salesperson = createSalesperson('محمد');

    const updated = updateSalesperson(salesperson.id, 'محمود');

    expect(updated.name).toBe('محمود');

    expect(getSalespersonById(salesperson.id)?.name).toBe('محمود');
  });

  it('deactivates salesperson without deleting history', () => {
    const salesperson = createSalesperson('أحمد');

    const updated = setSalespersonActive(salesperson.id, false);

    expect(updated.is_active).toBe(0);

    expect(
      listSalespeople({
        active_only: true,
      }),
    ).toHaveLength(0);

    expect(listSalespeople()).toHaveLength(1);
  });

  it('counts only active normal invoice discounts for each salesperson and month', () => {
    const db = getDb();

    const first = createSalesperson('Discount Seller One');
    const second = createSalesperson('Discount Seller Two');
    const empty = createSalesperson('Seller Without Sales');

    const insertSale = db.prepare(`
      INSERT INTO sales (
        type,
        user_id,
        salesperson_id,
        salesperson_name,
        business_date,
        sub_total,
        list_sub_total,
        product_discount_value,
        discount_value,
        promotion_discount_value,
        loyalty_discount_value,
        grand_total,
        paid,
        payment_method,
        cancelled_at
      )
      VALUES (
        'sale',
        1,
        ?, ?, ?,
        200,
        215,
        15,
        ?,
        10,
        5,
        ?, ?,
        'cash',
        ?
      )
    `);

    function addSale(
      seller: typeof first,
      date: string,
      discount: number,
      cancelledAt: string | null = null,
    ) {
      const total = 200 - discount - 10 - 5;

      return Number(
        insertSale.run(
          seller.id,
          seller.name,
          date,
          discount,
          total,
          total,
          cancelledAt,
        ).lastInsertRowid,
      );
    }

    const originalSaleId = addSale(first, '2026-10-05', 25);

    addSale(first, '2026-10-06', 10);
    addSale(first, '2026-10-07', 0);

    addSale(first, '2026-10-08', 60, '2026-10-08 12:00:00');

    addSale(first, '2026-11-01', 70);
    addSale(second, '2026-10-09', 45);

    db.prepare(
      `
      INSERT INTO sale_returns (
        original_sale_id,
        user_id,
        refund_amount,
        created_at
      )
      VALUES (?, 1, 40, '2026-10-10 12:00:00')
    `,
    ).run(originalSaleId);

    const october = getSalespeoplePerformance('2026-10');

    const firstRow = october.find((row) => row.id === first.id);
    const secondRow = october.find((row) => row.id === second.id);
    const emptyRow = october.find((row) => row.id === empty.id);

    expect(firstRow?.normal_discount_total).toBe(35);
    expect(firstRow?.sales_count).toBe(3);
    expect(firstRow?.sales_total).toBe(520);
    expect(firstRow?.returns_total).toBe(40);
    expect(firstRow?.net_sales).toBe(480);

    expect(secondRow?.normal_discount_total).toBe(45);
    expect(emptyRow?.normal_discount_total).toBe(0);

    const november = getSalespeoplePerformance('2026-11');

    expect(
      november.find((row) => row.id === first.id)?.normal_discount_total,
    ).toBe(70);
  });

  it('calculates monthly salesperson target from sales returns and exchanges', () => {
    const db = getDb();

    const salesperson = createSalesperson('Target Seller');

    setSalespersonMonthlyTarget({
      salesperson_id: salesperson.id,

      month: '2026-10',

      target_amount: 1000,
    });

    const saleResult = db
      .prepare(
        `
            INSERT INTO sales (
              type,
              user_id,
              salesperson_id,
              salesperson_name,
              business_date,
              sub_total,
              grand_total,
              paid,
              payment_method
            )

            VALUES (
              'sale',
              1,
              ?,
              ?,
              '2026-10-05',
              1000,
              1000,
              1000,
              'cash'
            )
            `,
      )
      .run(salesperson.id, salesperson.name);

    const saleId = Number(saleResult.lastInsertRowid);

    db.prepare(
      `
          INSERT INTO sale_returns (
            original_sale_id,
            user_id,
            refund_amount,
            created_at
          )

          VALUES (
            ?,
            1,
            200,
            '2026-10-10 12:00:00'
          )
          `,
    ).run(saleId);

    db.prepare(
      `
          INSERT INTO sale_exchanges (
            original_sale_id,
            user_id,
            promotion_group_id,
            difference_amount,
            business_date
          )

          VALUES (
            ?,
            1,
            'test-group',
            50,
            '2026-10-15'
          )
          `,
    ).run(saleId);

    const performance = getSalespeoplePerformance('2026-10');

    const row = performance.find((item) => item.id === salesperson.id);

    expect(row).toBeTruthy();

    expect(row?.target_amount).toBe(1000);

    expect(row?.sales_count).toBe(1);

    expect(row?.sales_total).toBe(1000);

    expect(row?.returns_total).toBe(200);

    expect(row?.exchange_adjustment).toBe(50);

    expect(row?.net_sales).toBe(850);

    expect(row?.achievement_percent).toBe(85);

    expect(row?.remaining_target).toBe(150);
  });
});
