import { beforeEach, describe, expect, it } from 'vitest';
import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';
import {
  createProduct,
  getVariantByBarcode,
} from '../../src/main/database/repositories/product.repo';
import {
  createSale,
  createSaleReturn,
  getSaleReceipt,
  cancelSaleReturn,
  listSales,
  listSaleReturns,
  updateSaleInvoice,
  cancelSaleInvoice,
} from '../../src/main/database/repositories/sales.repo';

import { getSaleCurrentState } from '../../src/main/database/repositories/sales-current-state.repo';
import {
  closeCashShift,
  getCashShiftDetails,
  getOpenCashShift,
  openCashShift,
} from '../../src/main/database/repositories/cash-shifts.repo';
import {
  createPromotion,
  togglePromotion,
} from '../../src/main/database/repositories/promotions.repo';
import { createCashMovement } from '../../src/main/database/repositories/cash.repo';
import {
  recordCustomerPayment,
  cancelCustomerPaymentBatch,
} from '../../src/main/database/repositories/customers.repo';
import { getCashierDashboardSummary } from '../../src/main/database/repositories/reports.repo';
import {
  getInventoryCostState,
  receiveStockAtCost,
} from '../../src/main/database/inventory-cost';
import {
  createSalesperson,
  setSalespersonActive,
  updateSalesperson,
  getSalespeoplePerformance,
} from '../../src/main/database/repositories/salespeople.repo';
import { createUser } from '../../src/main/database/repositories/user.repo';

import { updateSaleReturn } from '../../src/main/database/repositories/sales-corrections.repo';

import { getCashSummary } from '../../src/main/database/repositories/cash.repo';

import { previewSaleReturnCorrection } from '../../src/main/database/repositories/sales-correction-preview.repo';

type SaleVariantTestRow = {
  variant_id: number;
  product_id: number;
  product_name: string;
  barcode: string;
  size: string;
  color: string;
  sell_price: number;
  buy_price: number;
  stock: number;
  min_stock: number;
  is_active: number;
};

function seedProduct() {
  createProduct({
    name: 'Sales Test Product',
    category_id: null,
    image_path: null,
    description: null,
    variants: [
      {
        barcode: 'SALE001',
        size: 'M',
        color: 'Black',
        buy_price: 100,
        sell_price: 150,
        min_stock: 5,
        opening_qty: 10,
      },
    ],
  });

  const variant = getVariantByBarcode('SALE001') as
    SaleVariantTestRow | undefined;

  if (!variant) {
    throw new Error('Failed to seed test product variant');
  }

  return variant;
}

function getCashMovementCount() {
  const db = getDb();
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM cash_movements`)
    .get() as {
    count: number;
  };

  return row.count;
}

function getCashMovementTotal(direction: 'in' | 'out') {
  const db = getDb();
  const row = db
    .prepare(
      `
      SELECT IFNULL(SUM(amount), 0) AS total
      FROM cash_movements
      WHERE direction = ?
      `,
    )
    .get(direction) as { total: number };

  return row.total;
}

function createTestCustomer() {
  const db = getDb();

  const result = db
    .prepare(
      `
      INSERT INTO customers (name, phone, email, address, notes)
      VALUES (?, ?, ?, ?, ?)
      `,
    )
    .run('Test Customer', '01000000000', null, null, null);

  return Number(result.lastInsertRowid);
}

function getCustomerBalance(customerId: number) {
  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT balance
      FROM customers
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(customerId) as { balance: number };

  return Number(row.balance || 0);
}

function getCustomerPoints(customerId: number) {
  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT points_balance
      FROM customers
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(customerId) as { points_balance: number };

  return Number(row.points_balance || 0);
}

function getLoyaltyTransactionsCount(customerId: number) {
  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT COUNT(*) AS count
      FROM loyalty_transactions
      WHERE customer_id = ?
      `,
    )
    .get(customerId) as { count: number };

  return Number(row.count || 0);
}

function setCustomerPoints(customerId: number, points: number) {
  const db = getDb();

  db.prepare(
    `
    UPDATE customers
    SET points_balance = ?
    WHERE id = ?
    `,
  ).run(points, customerId);
}

function resetLoyaltySettingsForSalesTests() {
  const db = getDb();

  const update = db.prepare(`
    UPDATE app_settings
    SET value = ?
    WHERE key = ?
  `);

  update.run('true', 'loyalty_enabled');

  update.run('100', 'loyalty_earn_amount');

  update.run('1', 'loyalty_earn_points');

  update.run('1', 'loyalty_point_value');

  update.run('1', 'loyalty_min_redeem_points');
}

function getStockByBarcode(barcode: string) {
  const variant = getVariantByBarcode(barcode) as
    SaleVariantTestRow | undefined;

  if (!variant) {
    throw new Error(`Variant not found for barcode: ${barcode}`);
  }

  return Number(variant.stock || 0);
}

describe('sales repository', () => {
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();

    resetLoyaltySettingsForSalesTests();
    openCashShift({
      opening_counted_amount: 0,
      opened_by: 1,
    });
  }, 30_000);

  it('stores salesperson separately from cashier and keeps historical salesperson name', () => {
    const variant = seedProduct();

    const salesperson = createSalesperson('Sales Person One');

    const result = createSale({
      user_id: 1,

      salesperson_id: salesperson.id,

      customer_id: null,

      sub_total: 150,

      discount_value: 0,

      grand_total: 150,

      change_amount: 0,

      payment_method: 'cash',

      paid: 150,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 1,

          unit_price: 150,
        },
      ],
    });

    updateSalesperson(salesperson.id, 'Sales Person Renamed');

    const receipt = getSaleReceipt(result.saleId) as any;

    expect(Number(receipt.sale.user_id)).toBe(1);

    expect(Number(receipt.sale.salesperson_id)).toBe(salesperson.id);

    expect(receipt.sale.salesperson_name).toBe('Sales Person One');

    const rows = listSales({
      search: 'Sales Person One',
    });

    expect(rows.rows.some((row: any) => Number(row.id) === result.saleId)).toBe(
      true,
    );
  });

  it('rejects inactive salesperson on a new sale', () => {
    const variant = seedProduct();

    const salesperson = createSalesperson('Inactive Seller');

    setSalespersonActive(salesperson.id, false);

    expect(() =>
      createSale({
        user_id: 1,

        salesperson_id: salesperson.id,

        customer_id: null,

        sub_total: 150,

        discount_value: 0,

        grand_total: 150,

        change_amount: 0,

        payment_method: 'cash',

        paid: 150,

        items: [
          {
            variant_id: variant.variant_id,

            product_name: variant.product_name,

            barcode: variant.barcode,

            size: variant.size,

            color: variant.color,

            quantity: 1,

            unit_price: 150,
          },
        ],
      }),
    ).toThrow('البائع غير موجود أو غير مفعل');
  });

  it('uses cashier as linked salesperson when no salesperson is selected', () => {
    const db = getDb();

    const variant = seedProduct();

    const cashier = db
      .prepare(
        `
        SELECT
          id,
          name

        FROM users

        WHERE id = 1
        `,
      )
      .get() as {
      id: number;
      name: string;
    };

    const result = createSale({
      user_id: cashier.id,

      customer_id: null,

      sub_total: 150,

      discount_value: 0,

      grand_total: 150,

      change_amount: 0,

      payment_method: 'cash',

      paid: 150,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 1,

          unit_price: 150,
        },
      ],
    });

    const receipt = getSaleReceipt(result.saleId) as any;

    const salespersonId = Number(receipt.sale.salesperson_id);

    expect(salespersonId).toBeGreaterThan(0);

    expect(receipt.sale.salesperson_name).toBe(cashier.name);

    expect(Number(receipt.sale.user_id)).toBe(cashier.id);

    const linkedSeller = db
      .prepare(
        `
        SELECT
          id,
          user_id,
          name

        FROM salespeople

        WHERE id = ?
        `,
      )
      .get(salespersonId) as {
      id: number;
      user_id: number;
      name: string;
    };

    expect(Number(linkedSeller.user_id)).toBe(cashier.id);

    expect(linkedSeller.name).toBe(cashier.name);

    const shift = db
      .prepare(
        `
        SELECT business_date

        FROM cash_shifts

        WHERE opened_by = ?

        ORDER BY id DESC

        LIMIT 1
        `,
      )
      .get(cashier.id) as {
      business_date: string;
    };

    const month = String(shift.business_date).slice(0, 7);

    const performance = getSalespeoplePerformance(month);

    const performanceRow = performance.find(
      (row) => Number(row.id) === salespersonId,
    );

    expect(performanceRow).toBeTruthy();

    expect(performanceRow?.sales_count).toBe(1);

    expect(performanceRow?.net_sales).toBe(150);
  });

  it('keeps legacy sales without salesperson compatible in receipt and invoice list', () => {
    const db = getDb();

    const variant = seedProduct();

    const cashier = db
      .prepare(
        `
      SELECT
        id,
        name

      FROM users

      WHERE id = 1

      LIMIT 1
      `,
      )
      .get() as {
      id: number;
      name: string;
    };

    const result = createSale({
      user_id: cashier.id,

      customer_id: null,

      sub_total: 150,

      discount_value: 0,

      grand_total: 150,

      change_amount: 0,

      payment_method: 'cash',

      paid: 150,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 1,

          unit_price: 150,
        },
      ],
    });

    /*
     * نحاكي فاتورة قديمة تم إنشاؤها
     * قبل إضافة نظام البائعين.
     */
    db.prepare(
      `
    UPDATE sales

    SET
      salesperson_id = NULL,
      salesperson_name = NULL

    WHERE id = ?
    `,
    ).run(result.saleId);

    const receipt = getSaleReceipt(result.saleId) as any;

    expect(receipt.sale.cashier_name).toBe(cashier.name);

    expect(receipt.sale.salesperson_id).toBeNull();

    expect(receipt.sale.salesperson_name).toBeNull();

    expect(receipt.sale.salesperson_user_id).toBeNull();

    const listed = listSales({
      search: `#${result.saleId}`,
    });

    const row = listed.rows.find(
      (item: any) => Number(item.id) === Number(result.saleId),
    );

    expect(row).toBeTruthy();

    expect(row?.cashier_name).toBe(cashier.name);

    expect(row?.salesperson_id).toBeNull();

    expect(row?.salesperson_name).toBeNull();

    expect(row?.salesperson_user_id).toBeNull();
  });

  it('snapshots moving weighted average cost into the sale and keeps remaining inventory value', () => {
    const variant = seedProduct();

    const db = getDb();

    receiveStockAtCost(db, {
      variant_id: variant.variant_id,

      quantity: 10,

      unit_cost: 200,

      created_by: 1,

      reference_id: null,

      reference_type: 'test_purchase',

      notes: 'Weighted average test',
    });

    const beforeSale = getInventoryCostState(db, variant.variant_id);

    expect(beforeSale.stock).toBe(20);

    expect(beforeSale.average_cost).toBe(150);

    expect(beforeSale.inventory_value).toBe(3000);

    const sale = createSale({
      user_id: 1,

      customer_id: null,

      sub_total: 1000,

      discount_value: 0,

      grand_total: 1000,

      change_amount: 0,

      payment_method: 'store_cash',

      paid: 1000,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 4,

          unit_price: 250,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    expect(Number(receipt.items[0].unit_cost)).toBe(150);

    const afterSale = getInventoryCostState(db, variant.variant_id);

    expect(afterSale.stock).toBe(16);

    expect(afterSale.average_cost).toBe(150);

    expect(afterSale.inventory_value).toBe(2400);
  });

  it('rejects missing user_id', () => {
    const variant = seedProduct();

    expect(() =>
      createSale({
        user_id: 0,
        customer_id: null,
        sub_total: 150,
        discount_value: 0,
        grand_total: 150,
        change_amount: 0,
        payment_method: 'cash',
        paid: 150,
        items: [
          {
            variant_id: variant.variant_id,
            product_name: variant.product_name,
            barcode: variant.barcode,
            size: variant.size,
            color: variant.color,
            quantity: 1,
            unit_price: 150,
          },
        ],
      }),
    ).toThrow('User ID is required');
  });

  it('rejects sale without items', () => {
    expect(() =>
      createSale({
        user_id: 1,
        customer_id: null,
        sub_total: 0,
        discount_value: 0,
        grand_total: 0,
        change_amount: 0,
        payment_method: 'cash',
        paid: 0,
        items: [],
      }),
    ).toThrow('Sale items are required');
  });

  it('requires an open shift and links the sale cash movement to it', () => {
    const db = getDb();

    db.prepare(
      `
    DELETE FROM cash_shifts
  `,
    ).run();

    const variant = seedProduct();

    expect(() =>
      createSale({
        user_id: 1,
        customer_id: null,
        sub_total: 150,
        discount_value: 0,
        grand_total: 150,
        change_amount: 0,
        payment_method: 'cash',
        paid: 150,
        items: [
          {
            variant_id: variant.variant_id,
            product_name: variant.product_name,
            barcode: variant.barcode,
            size: variant.size,
            color: variant.color,
            quantity: 1,
            unit_price: 150,
          },
        ],
      }),
    ).toThrow('لا يمكن تسجيل فاتورة بيع من درج المحل بدون شفت مفتوح');

    const shift = openCashShift({
      opening_counted_amount: 0,
      opened_by: 1,
    });

    const result = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 150,
      discount_value: 0,
      grand_total: 150,
      change_amount: 0,
      payment_method: 'cash',
      paid: 150,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    expect(result.shift_id).toBe(shift.id);

    const sale = db
      .prepare(
        `
      SELECT shift_id
      FROM sales
      WHERE id = ?
    `,
      )
      .get(result.saleId) as {
      shift_id: number;
    };

    expect(sale.shift_id).toBe(shift.id);

    const movement = db
      .prepare(
        `
      SELECT shift_id
      FROM cash_movements
      WHERE reference_type = 'sale'
        AND reference_id = ?
      LIMIT 1
    `,
      )
      .get(result.saleId) as {
      shift_id: number;
    };

    expect(movement.shift_id).toBe(shift.id);
  });

  it('allows admin sale to store safe without an open shift', () => {
    const db = getDb();

    /*
     * نحافظ على آخر شفت كمرجع
     * للتاريخ، لكن لا يوجد شفت
     * مفتوح وقت عملية الأدمن.
     */
    const currentShift = getOpenCashShift();

    expect(currentShift).toBeTruthy();

    closeCashShift({
      shift_id: Number(currentShift!.id),

      closing_counted_amount: 0,

      left_for_next_shift: 0,

      closed_by: 1,
    });

    expect(getOpenCashShift()).toBeNull();

    const variant = seedProduct();

    const result = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 150,
      discount_value: 0,
      grand_total: 150,
      change_amount: 0,
      payment_method: 'store_safe',
      paid: 150,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    expect(result.shift_id).toBeNull();

    const sale = db
      .prepare(
        `
      SELECT shift_id, payment_method
      FROM sales
      WHERE id = ?
      `,
      )
      .get(result.saleId) as any;

    expect(sale.shift_id).toBeNull();
    expect(sale.payment_method).toBe('store_safe');

    const movement = db
      .prepare(
        `
      SELECT shift_id, payment_method, amount, direction
      FROM cash_movements
      WHERE reference_type = 'sale'
        AND reference_id = ?
      LIMIT 1
      `,
      )
      .get(result.saleId) as any;

    expect(movement.shift_id).toBeNull();
    expect(movement.payment_method).toBe('store_safe');
    expect(movement.direction).toBe('in');
    expect(Number(movement.amount)).toBe(150);
  });

  it('allows admin sale return to store safe without an open shift', () => {
    const db = getDb();

    const currentShift = getOpenCashShift();

    expect(currentShift).toBeTruthy();

    closeCashShift({
      shift_id: Number(currentShift!.id),

      closing_counted_amount: 0,

      left_for_next_shift: 0,

      closed_by: 1,
    });

    expect(getOpenCashShift()).toBeNull();

    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,

      customer_id: null,

      sub_total: 300,

      discount_value: 0,

      grand_total: 300,

      change_amount: 0,

      payment_method: 'store_safe',

      paid: 300,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 2,

          unit_price: 150,
        },
      ],
    });

    expect(sale.shift_id).toBeNull();

    const receipt = getSaleReceipt(sale.saleId) as any;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,

      user_id: 1,

      refund_payment_method: 'store_safe',

      reason: 'Admin safe return',

      items: [
        {
          sale_item_id: receipt.items[0].id,

          variant_id: variant.variant_id,

          quantity: 1,
        },
      ],
    });

    expect(saleReturn.shift_id).toBeNull();

    expect(saleReturn.refundAmount).toBe(150);

    const returnRow = db
      .prepare(
        `
      SELECT
        shift_id,
        payment_method

      FROM sale_returns

      WHERE id = ?
      `,
      )
      .get(saleReturn.returnId) as any;

    expect(returnRow.shift_id).toBeNull();

    expect(returnRow.payment_method).toBe('store_safe');

    const movement = db
      .prepare(
        `
        SELECT
          shift_id,
          payment_method,
          direction,
          amount

        FROM cash_movements

        WHERE reference_type = 'sale_return'
          AND reference_id = ?

        LIMIT 1
        `,
      )
      .get(saleReturn.returnId) as any;

    expect(movement.shift_id).toBeNull();

    expect(movement.payment_method).toBe('store_safe');

    expect(movement.direction).toBe('out');

    expect(Number(movement.amount)).toBe(150);
  });

  it('rejects item quantity less than or equal zero', () => {
    const variant = seedProduct();

    expect(() =>
      createSale({
        user_id: 1,
        customer_id: null,
        sub_total: 0,
        discount_value: 0,
        grand_total: 0,
        change_amount: 0,
        payment_method: 'cash',
        paid: 0,
        items: [
          {
            variant_id: variant.variant_id,
            product_name: variant.product_name,
            barcode: variant.barcode,
            size: variant.size,
            color: variant.color,
            quantity: 0,
            unit_price: 150,
          },
        ],
      }),
    ).toThrow('كمية غير صحيحة');
  });

  it('rejects sale quantity greater than available stock', () => {
    const variant = seedProduct();

    expect(() =>
      createSale({
        user_id: 1,
        customer_id: null,
        sub_total: 1650,
        discount_value: 0,
        grand_total: 1650,
        change_amount: 0,
        payment_method: 'cash',
        paid: 1650,
        items: [
          {
            variant_id: variant.variant_id,
            product_name: variant.product_name,
            barcode: variant.barcode,
            size: variant.size,
            color: variant.color,
            quantity: 11,
            unit_price: 150,
          },
        ],
      }),
    ).toThrow('المخزون غير كافي');
  });

  it('creates a fully paid cash sale', () => {
    const variant = seedProduct();

    const result = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(result.saleId).toBeGreaterThan(0);
    expect(result.grand_total).toBe(300);
    expect(result.paid_amount).toBe(300);
    expect(result.remaining_amount).toBe(0);
    expect(result.payment_status).toBe('paid');

    const receipt = getSaleReceipt(result.saleId) as any;

    expect(receipt.sale.id).toBe(result.saleId);
    expect(receipt.items).toHaveLength(1);
    expect(receipt.items[0].quantity).toBe(2);
    expect(receipt.items[0].line_total).toBe(300);
  });

  it('decreases stock after sale', () => {
    const variant = seedProduct();

    createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    const updatedVariant = getVariantByBarcode('SALE001') as
      SaleVariantTestRow | undefined;

    expect(updatedVariant?.stock).toBe(8);
  });

  it('creates cash movement for paid sale amount', () => {
    const variant = seedProduct();

    expect(getCashMovementCount()).toBe(0);

    createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(getCashMovementCount()).toBe(1);
    expect(getCashMovementTotal('in')).toBe(300);
  });

  it('rejects credit sale without customer', () => {
    const variant = seedProduct();

    expect(() =>
      createSale({
        user_id: 1,
        customer_id: null,
        sub_total: 300,
        discount_value: 0,
        grand_total: 300,
        change_amount: 0,
        payment_method: 'cash',
        paid: 100,
        items: [
          {
            variant_id: variant.variant_id,
            product_name: variant.product_name,
            barcode: variant.barcode,
            size: variant.size,
            color: variant.color,
            quantity: 2,
            unit_price: 150,
          },
        ],
      }),
    ).toThrow('لا يمكن البيع آجل بدون اختيار عميل');
  });

  it('creates a partial sale with customer and increases customer balance', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    const result = createSale({
      user_id: 1,
      customer_id: customerId,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 100,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(result.saleId).toBeGreaterThan(0);
    expect(result.grand_total).toBe(300);
    expect(result.paid_amount).toBe(100);
    expect(result.remaining_amount).toBe(200);
    expect(result.payment_status).toBe('partial');

    expect(getCustomerBalance(customerId)).toBe(200);
    expect(getCashMovementTotal('in')).toBe(100);
  });

  it('caps paid amount to grand total when customer pays more than total', () => {
    const variant = seedProduct();

    const result = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 200,
      payment_method: 'cash',
      paid: 500,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(result.grand_total).toBe(300);
    expect(result.paid_amount).toBe(300);
    expect(result.remaining_amount).toBe(0);
    expect(result.payment_status).toBe('paid');

    expect(getCashMovementTotal('in')).toBe(300);

    const receipt = getSaleReceipt(result.saleId) as any;

    expect(receipt.sale.paid).toBe(300);
    expect(receipt.sale.change_amount).toBe(200);
  });

  it('calculates grand total from subtotal and discount value', () => {
    const variant = seedProduct();

    const result = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 50,
      grand_total: 9999,
      change_amount: 0,
      payment_method: 'cash',
      paid: 250,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(result.grand_total).toBe(250);
    expect(result.paid_amount).toBe(250);
    expect(result.remaining_amount).toBe(0);
    expect(result.payment_status).toBe('paid');

    const receipt = getSaleReceipt(result.saleId) as any;

    expect(receipt.sale.sub_total).toBe(300);
    expect(receipt.sale.discount_value).toBe(50);
    expect(receipt.sale.grand_total).toBe(250);
  });

  it('earns loyalty points for customer sale', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    const result = createSale({
      user_id: 1,
      customer_id: customerId,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(result.loyalty_points_earned).toBe(3);
    expect(result.loyalty_points_redeemed).toBe(0);
    expect(result.loyalty_discount_value).toBe(0);

    expect(getCustomerPoints(customerId)).toBe(3);
    expect(getLoyaltyTransactionsCount(customerId)).toBe(1);
  });

  it('redeems loyalty points and applies loyalty discount', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    setCustomerPoints(customerId, 10);

    const result = createSale({
      user_id: 1,
      customer_id: customerId,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 295,
      loyalty_points_redeemed: 5,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(result.loyalty_points_redeemed).toBe(5);
    expect(result.loyalty_discount_value).toBe(5);
    expect(result.grand_total).toBe(295);
    expect(result.paid_amount).toBe(295);
    expect(result.remaining_amount).toBe(0);
    expect(result.payment_status).toBe('paid');

    expect(result.loyalty_points_earned).toBe(2);
    expect(getCustomerPoints(customerId)).toBe(7);
    expect(getLoyaltyTransactionsCount(customerId)).toBe(2);

    const receipt = getSaleReceipt(result.saleId) as any;

    expect(receipt.sale.loyalty_points_redeemed).toBe(5);
    expect(receipt.sale.loyalty_discount_value).toBe(5);
    expect(receipt.sale.grand_total).toBe(295);
  });

  it('rejects redemption when invoice value would reduce redeemed points below the minimum', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    setCustomerPoints(customerId, 10);

    const db = getDb();

    const updateSetting = db.prepare(`
        UPDATE app_settings
        SET value = ?
        WHERE key = ?
      `);

    updateSetting.run('4', 'loyalty_min_redeem_points');

    updateSetting.run('100', 'loyalty_point_value');

    expect(() =>
      createSale({
        user_id: 1,
        customer_id: customerId,

        sub_total: 300,
        discount_value: 0,
        grand_total: 300,

        change_amount: 0,
        payment_method: 'cash',

        loyalty_points_redeemed: 4,

        items: [
          {
            variant_id: variant.variant_id,

            product_name: variant.product_name,

            barcode: variant.barcode,

            size: variant.size,

            color: variant.color,

            quantity: 2,
            unit_price: 150,
          },
        ],
      }),
    ).toThrow('قيمة الفاتورة لا تسمح باستخدام الحد الأدنى من النقاط');

    expect(getCustomerPoints(customerId)).toBe(10);
  });

  it('rejects redeeming more loyalty points than customer balance', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    setCustomerPoints(customerId, 3);

    expect(() =>
      createSale({
        user_id: 1,
        customer_id: customerId,
        sub_total: 300,
        discount_value: 0,
        grand_total: 300,
        change_amount: 0,
        payment_method: 'cash',
        paid: 300,
        loyalty_points_redeemed: 5,
        items: [
          {
            variant_id: variant.variant_id,
            product_name: variant.product_name,
            barcode: variant.barcode,
            size: variant.size,
            color: variant.color,
            quantity: 2,
            unit_price: 150,
          },
        ],
      }),
    ).toThrow('رصيد نقاط العميل غير كافي');

    expect(getCustomerPoints(customerId)).toBe(3);
  });

  it('rejects redeeming loyalty points for missing customer', () => {
    const variant = seedProduct();

    expect(() =>
      createSale({
        user_id: 1,
        customer_id: 999999,
        sub_total: 300,
        discount_value: 0,
        grand_total: 300,
        change_amount: 0,
        payment_method: 'cash',
        paid: 300,
        loyalty_points_redeemed: 1,
        items: [
          {
            variant_id: variant.variant_id,
            product_name: variant.product_name,
            barcode: variant.barcode,
            size: variant.size,
            color: variant.color,
            quantity: 2,
            unit_price: 150,
          },
        ],
      }),
    ).toThrow('العميل غير موجود');
  });

  it('creates a sale return for a fully paid sale and restores stock with cash refund', () => {
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(getStockByBarcode('SALE001')).toBe(8);
    expect(getCashMovementTotal('in')).toBe(300);

    const receipt = getSaleReceipt(sale.saleId) as any;
    const saleItemId = receipt.items[0].id;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'Customer returned one item',
      items: [
        {
          sale_item_id: saleItemId,
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(saleReturn.returnId).toBeGreaterThan(0);
    expect(saleReturn.return_value).toBe(150);
    expect(saleReturn.refundAmount).toBe(150);
    expect(saleReturn.debt_reduction_amount).toBe(0);

    expect(getStockByBarcode('SALE001')).toBe(9);
    expect(getCashMovementTotal('out')).toBe(150);
    const storeCashReturns = listSaleReturns({
      payment_method: 'store_cash',
    });

    expect(storeCashReturns.total).toBe(1);
    expect(Number(storeCashReturns.rows[0].id)).toBe(saleReturn.returnId);

    const bankReturns = listSaleReturns({
      payment_method: 'owner_bank',
    });

    expect(bankReturns.total).toBe(0);
  });

  it('atomically updates a sale return and changes its refund account', () => {
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    createCashMovement({
      type: 'deposit',
      direction: 'in',
      amount: 300,
      payment_method: 'owner_bank',
      created_by: 1,
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    const item = {
      sale_item_id: receipt.items[0].id,
      variant_id: variant.variant_id,
      quantity: 1,
    };

    const original = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      refund_payment_method: 'store_cash',
      items: [item],
    });

    const readSnapshot = () => ({
      returns: getDb().prepare('SELECT * FROM sale_returns ORDER BY id').all(),

      returnItems: getDb()
        .prepare('SELECT * FROM sale_return_items ORDER BY id')
        .all(),

      movements: getDb()
        .prepare('SELECT * FROM cash_movements ORDER BY id')
        .all(),

      inventory: getDb()
        .prepare('SELECT * FROM stock_movements ORDER BY id')
        .all(),

      stock: getStockByBarcode('SALE001'),

      current: getSaleCurrentState(sale.saleId),
    });

    const beforeFailure = readSnapshot();

    // Regression: missing actor must not mutate state
    expect(() =>
      updateSaleReturn({
        return_id: original.returnId,
        actor_id: 999999,
        edit_reason: 'Unauthorized correction attempt',
        refund_payment_method: 'owner_bank',
        items: [item],
      }),
    ).toThrow();

    expect(readSnapshot()).toEqual(beforeFailure);

    expect(() =>
      previewSaleReturnCorrection({
        return_id: original.returnId,
        actor_id: 999999,
        edit_reason: 'Unauthorized preview attempt',
        refund_payment_method: 'owner_bank',
        items: [item],
      }),
    ).toThrow();

    expect(readSnapshot()).toEqual(beforeFailure);

    expect(() =>
      updateSaleReturn({
        return_id: original.returnId,
        actor_id: 1,
        edit_reason: 'Invalid quantity',
        refund_payment_method: 'owner_bank',
        items: [
          {
            ...item,
            quantity: 3,
          },
        ],
      }),
    ).toThrow();

    expect(readSnapshot()).toEqual(beforeFailure);

    const updated = updateSaleReturn({
      return_id: original.returnId,
      actor_id: 1,
      edit_reason: 'Correct quantity and account',
      refund_payment_method: 'owner_bank',
      items: [
        {
          ...item,
          quantity: 2,
        },
      ],
    });

    expect(updated.edited).toBe(true);

    expect(updated.replaced_return_id).toBe(original.returnId);

    expect(updated.returnId).not.toBe(original.returnId);

    expect(updated.return_value).toBe(300);

    expect(updated.refundAmount).toBe(300);

    expect(updated.previous_cash_refund).toBe(150);

    expect(getStockByBarcode('SALE001')).toBe(10);

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(300);

    expect(
      getCashSummary({
        payment_method: 'owner_bank',
      }).balance,
    ).toBe(0);

    const originalRow = getDb()
      .prepare('SELECT * FROM sale_returns WHERE id = ?')
      .get(original.returnId) as any;

    expect(originalRow.cancelled_at).toBeTruthy();

    expect(originalRow.replacement_return_id).toBe(updated.returnId);

    const active = listSaleReturns({
      payment_method: 'owner_bank',
    });

    expect(
      active.rows.some(
        (row: any) => Number(row.id) === updated.returnId && !row.cancelled_at,
      ),
    ).toBe(true);

    const afterSuccess = readSnapshot();

    expect(() =>
      updateSaleReturn({
        return_id: original.returnId,
        actor_id: 1,
        edit_reason: 'Repeat old correction',
        items: [item],
      }),
    ).toThrow();

    expect(readSnapshot()).toEqual(afterSuccess);
  });

  it('reconciles customer debt when correcting a credit sale return', () => {
    const db = getDb();
    const variant = seedProduct();

    const customerId = Number(
      db
        .prepare(
          `
        INSERT INTO customers (
          name, phone, credit_limit, balance
        )
        VALUES (?, ?, ?, ?)
      `,
        )
        .run('Return Credit Correction Customer', '01098765432', 5000, 0)
        .lastInsertRowid,
    );

    const customerBalance = () => {
      const row = db
        .prepare('SELECT balance FROM customers WHERE id = ?')
        .get(customerId) as { balance: number };

      return Number(row.balance);
    };

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 0,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(customerBalance()).toBe(300);

    const receipt = getSaleReceipt(sale.saleId) as any;

    const item = {
      sale_item_id: receipt.items[0].id,
      variant_id: variant.variant_id,
      quantity: 1,
    };

    const original = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      refund_payment_method: 'store_cash',
      reason: 'Original partial credit return',
      items: [item],
    });

    expect(customerBalance()).toBe(150);

    const oldReturn = db
      .prepare('SELECT * FROM sale_returns WHERE id = ?')
      .get(original.returnId) as any;

    expect(Number(oldReturn.refund_amount)).toBe(150);
    expect(Number(oldReturn.debt_reduction_amount)).toBe(150);
    expect(Number(oldReturn.cash_refund_amount)).toBe(0);

    const cashBefore = getCashSummary({
      payment_method: 'store_cash',
    }).balance;

    const snapshot = () => ({
      customer: db
        .prepare('SELECT * FROM customers WHERE id = ?')
        .get(customerId),
      sale: db.prepare('SELECT * FROM sales WHERE id = ?').get(sale.saleId),
      returns: db.prepare('SELECT * FROM sale_returns ORDER BY id').all(),
      cash: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
      stock: db.prepare('SELECT * FROM stock_movements ORDER BY id').all(),
    });

    const beforePreview = snapshot();

    const input = {
      return_id: original.returnId,
      actor_id: 1,
      edit_reason: 'Return both unpaid items',
      refund_payment_method: 'store_cash',
      items: [
        {
          ...item,
          quantity: 2,
        },
      ],
    };

    // 1. Preview the financial change without saving.
    const preview = previewSaleReturnCorrection(input);

    expect(preview.previous.value).toBe(150);
    expect(preview.proposed.value).toBe(300);

    expect(preview.proposed.debt_reduction).toBe(300);
    expect(preview.proposed.cash_refund).toBe(0);

    expect(preview.customer).toBeTruthy();
    expect(preview.customer!.balance_before).toBe(150);
    expect(preview.customer!.balance_after).toBe(0);
    expect(preview.customer!.balance_delta).toBe(-150);

    expect(snapshot()).toEqual(beforePreview);

    // 2. Save the correction using the real engine.
    const updated = updateSaleReturn(input);

    expect(updated.edited).toBe(true);
    expect(updated.returnId).not.toBe(original.returnId);

    const newReturn = db
      .prepare('SELECT * FROM sale_returns WHERE id = ?')
      .get(updated.returnId) as any;

    expect(Number(newReturn.refund_amount)).toBe(preview.proposed.value);

    expect(Number(newReturn.debt_reduction_amount)).toBe(
      preview.proposed.debt_reduction,
    );

    expect(Number(newReturn.cash_refund_amount)).toBe(
      preview.proposed.cash_refund,
    );

    // 3. Check the actual customer and cash balances.
    expect(customerBalance()).toBe(preview.customer!.balance_after);

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(cashBefore);

    // 4. Verify old and replacement operation linkage.
    const previous = db
      .prepare(
        'SELECT cancelled_at, replacement_return_id FROM sale_returns WHERE id = ?',
      )
      .get(original.returnId) as any;

    expect(previous.cancelled_at).toBeTruthy();
    expect(Number(previous.replacement_return_id)).toBe(updated.returnId);

    const active = db
      .prepare(
        `
      SELECT
        COUNT(*) AS count,
        COALESCE(SUM(refund_amount), 0) AS amount,
        COALESCE(SUM(debt_reduction_amount), 0) AS debt
      FROM sale_returns
      WHERE original_sale_id = ?
        AND cancelled_at IS NULL
    `,
      )
      .get(sale.saleId) as any;

    expect(Number(active.count)).toBe(1);
    expect(Number(active.amount)).toBe(300);
    expect(Number(active.debt)).toBe(300);
    // RETURN_COST_PROFIT_REGRESSION
    const costOfSale = db
      .prepare(
        `
      SELECT COALESCE(SUM(
        COALESCE(cost_value, unit_cost * quantity, 0)
      ), 0) AS cost
      FROM sale_items WHERE sale_id = ?
    `,
      )
      .get(sale.saleId) as { cost: number };

    const costOfReturn = db
      .prepare(
        `
      SELECT COALESCE(SUM(
        COALESCE(cost_value, unit_cost * quantity, 0)
      ), 0) AS cost
      FROM sale_return_items WHERE return_id = ?
    `,
      )
      .get(updated.returnId) as { cost: number };

    const soldCost = Number(costOfSale.cost);
    const returnedCost = Number(costOfReturn.cost);

    // Returning every sold unit must reverse its full cost.
    expect(returnedCost).toBeCloseTo(soldCost, 2);

    const originalSaleAmount = db
      .prepare('SELECT grand_total FROM sales WHERE id = ?')
      .get(sale.saleId) as { grand_total: number };

    const remainingRevenue =
      Number(originalSaleAmount.grand_total) - Number(newReturn.refund_amount);

    const remainingCost = soldCost - returnedCost;

    expect(remainingRevenue).toBeCloseTo(0, 2);
    expect(remainingCost).toBeCloseTo(0, 2);
    expect(remainingRevenue - remainingCost).toBeCloseTo(0, 2);

    // Cancelled predecessor must not double-count returned cost.
    const activeReturnCost = db
      .prepare(
        `
      SELECT COALESCE(SUM(
        COALESCE(sri.cost_value, sri.unit_cost * sri.quantity, 0)
      ), 0) AS cost
      FROM sale_return_items sri
      JOIN sale_returns sr ON sr.id = sri.return_id
      WHERE sr.original_sale_id = ?
        AND sr.cancelled_at IS NULL
    `,
      )
      .get(sale.saleId) as { cost: number };

    expect(Number(activeReturnCost.cost)).toBeCloseTo(soldCost, 2);
  });
  it('previews a return account correction without changing any database rows', () => {
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    createCashMovement({
      type: 'deposit',
      direction: 'in',
      amount: 300,
      payment_method: 'owner_bank',
      created_by: 1,
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    const item = {
      sale_item_id: receipt.items[0].id,
      variant_id: variant.variant_id,
      quantity: 2,
    };

    const original = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      refund_payment_method: 'store_cash',
      items: [
        {
          ...item,
          quantity: 1,
        },
      ],
    });

    const db = getDb();

    function snapshot() {
      return {
        // ERP_CORRECTION_HARDENING_V15: return rollback checks.
        returnItems: db
          .prepare('SELECT * FROM sale_return_items ORDER BY id')
          .all(),
        promotionUnits: db
          .prepare('SELECT * FROM sale_promotion_units ORDER BY id')
          .all(),
        customers: db.prepare('SELECT * FROM customers ORDER BY id').all(),
        loyalty: db
          .prepare('SELECT * FROM loyalty_transactions ORDER BY id')
          .all(),
        audits: db.prepare('SELECT * FROM activity_logs ORDER BY id').all(),
        returns: db.prepare('SELECT * FROM sale_returns ORDER BY id').all(),

        cash: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),

        stockMovements: db
          .prepare('SELECT * FROM stock_movements ORDER BY id')
          .all(),

        stock: getStockByBarcode('SALE001'),
      };
    }

    const before = snapshot();

    const preview = previewSaleReturnCorrection({
      return_id: original.returnId,
      actor_id: 1,
      edit_reason: 'Preview corrected return',
      refund_payment_method: 'owner_bank',
      items: [item],
    });

    expect(preview.kind).toBe('return');
    expect(preview.previous.cash_refund).toBe(150);
    expect(preview.proposed.cash_refund).toBe(300);

    expect(
      preview.cash_accounts.find((account) => account.account === 'store_cash')
        ?.delta,
    ).toBe(150);

    expect(
      preview.cash_accounts.find((account) => account.account === 'owner_bank')
        ?.delta,
    ).toBe(-300);

    expect(
      preview.inventory.find((stock) => stock.variant_id === variant.variant_id)
        ?.delta,
    ).toBe(1);

    expect(snapshot()).toEqual(before);

    // PREVIEW_SAVE_PARITY_REGRESSION
    const applied = updateSaleReturn({
      return_id: original.returnId,
      actor_id: 1,
      edit_reason: 'Preview corrected return',
      refund_payment_method: 'owner_bank',
      items: [item],
    });

    expect(applied.refundAmount).toBe(preview.proposed.cash_refund);

    expect(applied.debt_reduction_amount).toBe(preview.proposed.debt_reduction);

    const stored = db
      .prepare(
        'SELECT payment_method, cash_refund_amount, debt_reduction_amount FROM sale_returns WHERE id = ?',
      )
      .get(applied.returnId) as any;

    expect(stored.payment_method).toBe(preview.proposed.payment_method);

    expect(Number(stored.cash_refund_amount)).toBe(
      preview.proposed.cash_refund,
    );

    expect(Number(stored.debt_reduction_amount || 0)).toBe(
      preview.proposed.debt_reduction,
    );

    for (const account of preview.cash_accounts) {
      const actual = getCashSummary({
        payment_method: account.account,
      }).balance;

      expect(actual).toBeCloseTo(account.after, 2);
    }

    const stockPreview = preview.inventory.find(
      (row) => row.variant_id === variant.variant_id,
    );

    expect(stockPreview).toBeTruthy();
    expect(getStockByBarcode('SALE001')).toBe(stockPreview!.after);
  });

  it('requires a new open shift for return and links refund to current shift', () => {
    const db = getDb();

    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    const originalShift = getOpenCashShift();

    expect(originalShift).toBeTruthy();

    closeCashShift({
      shift_id: originalShift!.id,
      closing_counted_amount: 300,
      left_for_next_shift: 300,
      closed_by: 1,
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    const saleItemId = receipt.items[0].id;

    expect(() =>
      createSaleReturn({
        original_sale_id: sale.saleId,
        user_id: 1,
        reason: 'Return without shift',
        items: [
          {
            sale_item_id: saleItemId,
            variant_id: variant.variant_id,
            quantity: 1,
          },
        ],
      }),
    ).toThrow('لا يمكن تسجيل مرتجع بيع بدون شفت مفتوح');

    const currentShift = openCashShift({
      opening_counted_amount: 300,
      opened_by: 1,
    });

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'Return in next shift',
      items: [
        {
          sale_item_id: saleItemId,
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(saleReturn.shift_id).toBe(currentShift.id);

    expect(saleReturn.shift_id).not.toBe(originalShift!.id);

    const returnRow = db
      .prepare(
        `
      SELECT shift_id
      FROM sale_returns
      WHERE id = ?
    `,
      )
      .get(saleReturn.returnId) as {
      shift_id: number;
    };

    expect(returnRow.shift_id).toBe(currentShift.id);

    const refundMovement = db
      .prepare(
        `
      SELECT shift_id
      FROM cash_movements
      WHERE reference_type = 'sale_return'
        AND reference_id = ?
        AND direction = 'out'
      LIMIT 1
    `,
      )
      .get(saleReturn.returnId) as {
      shift_id: number;
    };

    expect(refundMovement.shift_id).toBe(currentShift.id);
  });

  it('reduces customer debt before cash refund when returning from partial sale', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 100,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(sale.remaining_amount).toBe(200);
    expect(sale.payment_status).toBe('partial');
    expect(getCustomerBalance(customerId)).toBe(200);
    expect(getStockByBarcode('SALE001')).toBe(8);
    expect(getCashMovementTotal('in')).toBe(100);
    expect(getCashMovementTotal('out')).toBe(0);

    const receipt = getSaleReceipt(sale.saleId) as any;
    const saleItemId = receipt.items[0].id;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'Return from partial sale',
      items: [
        {
          sale_item_id: saleItemId,
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(saleReturn.return_value).toBe(150);
    expect(saleReturn.debt_reduction_amount).toBe(150);
    expect(saleReturn.refundAmount).toBe(0);

    expect(getCustomerBalance(customerId)).toBe(50);
    expect(getStockByBarcode('SALE001')).toBe(9);
    expect(getCashMovementTotal('out')).toBe(0);

    const updatedReceipt = getSaleReceipt(sale.saleId) as any;

    expect(updatedReceipt.sale.remaining_amount).toBe(50);
    expect(updatedReceipt.sale.payment_status).toBe('partial');
  });

  it('reduces full customer debt then refunds remaining cash on return', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 200,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(sale.remaining_amount).toBe(100);
    expect(sale.payment_status).toBe('partial');
    expect(getCustomerBalance(customerId)).toBe(100);
    expect(getCashMovementTotal('in')).toBe(200);
    expect(getCashMovementTotal('out')).toBe(0);

    const receipt = getSaleReceipt(sale.saleId) as any;
    const saleItemId = receipt.items[0].id;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'Return exceeds remaining debt',
      items: [
        {
          sale_item_id: saleItemId,
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(saleReturn.return_value).toBe(150);
    expect(saleReturn.debt_reduction_amount).toBe(100);
    expect(saleReturn.refundAmount).toBe(50);

    expect(getCustomerBalance(customerId)).toBe(0);
    expect(getStockByBarcode('SALE001')).toBe(9);
    expect(getCashMovementTotal('out')).toBe(50);

    const updatedReceipt = getSaleReceipt(sale.saleId) as any;

    expect(updatedReceipt.sale.remaining_amount).toBe(0);
    expect(updatedReceipt.sale.payment_status).toBe('paid');
  });

  it('rejects returning quantity greater than sold quantity', () => {
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;
    const saleItemId = receipt.items[0].id;

    expect(() =>
      createSaleReturn({
        original_sale_id: sale.saleId,
        user_id: 1,
        reason: 'Invalid return quantity',
        items: [
          {
            sale_item_id: saleItemId,
            variant_id: variant.variant_id,
            quantity: 3,
          },
        ],
      }),
    ).toThrow('الكمية المطلوبة أكبر من المتاح للمرتجع');

    expect(getStockByBarcode('SALE001')).toBe(8);
    expect(getCashMovementTotal('out')).toBe(0);
  });

  it('rejects returning more than remaining returnable quantity after previous return', () => {
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;
    const saleItemId = receipt.items[0].id;

    const firstReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'First return',
      items: [
        {
          sale_item_id: saleItemId,
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(firstReturn.return_value).toBe(150);
    expect(getStockByBarcode('SALE001')).toBe(9);
    expect(getCashMovementTotal('out')).toBe(150);

    expect(() =>
      createSaleReturn({
        original_sale_id: sale.saleId,
        user_id: 1,
        reason: 'Second invalid return',
        items: [
          {
            sale_item_id: saleItemId,
            variant_id: variant.variant_id,
            quantity: 2,
          },
        ],
      }),
    ).toThrow('الكمية المطلوبة أكبر من المتاح للمرتجع');

    expect(getStockByBarcode('SALE001')).toBe(9);
    expect(getCashMovementTotal('out')).toBe(150);
  });

  it('calculates sale return value proportionally when original sale has discount', () => {
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 60,
      grand_total: 9999,
      change_amount: 0,
      payment_method: 'cash',
      paid: 240,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(sale.grand_total).toBe(240);
    expect(getCashMovementTotal('in')).toBe(240);

    const receipt = getSaleReceipt(sale.saleId) as any;
    const saleItemId = receipt.items[0].id;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'Return with discount',
      items: [
        {
          sale_item_id: saleItemId,
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(saleReturn.return_value).toBe(120);
    expect(saleReturn.refundAmount).toBe(120);
    expect(saleReturn.debt_reduction_amount).toBe(0);

    expect(getCashMovementTotal('out')).toBe(120);
    expect(getStockByBarcode('SALE001')).toBe(9);
  });

  it('rounds returns to whole pounds while preserving the cumulative invoice value', () => {
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 1000,
      discount_value: 50,
      grand_total: 950,
      change_amount: 0,
      payment_method: 'cash',
      paid: 950,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 350,
        },
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 350,
        },
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 300,
        },
      ],
    });

    expect(sale.grand_total).toBe(950);

    const receipt = getSaleReceipt(sale.saleId) as any;

    const firstReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'First rounded return',
      items: [
        {
          sale_item_id: receipt.items[0].id,
          variant_id: receipt.items[0].variant_id,
          quantity: 1,
        },
      ],
    });

    expect(firstReturn.return_value).toBe(332);

    expect(firstReturn.refundAmount).toBe(332);

    const secondReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'Second rounded return',
      items: [
        {
          sale_item_id: receipt.items[1].id,
          variant_id: receipt.items[1].variant_id,
          quantity: 1,
        },
      ],
    });

    expect(secondReturn.return_value).toBe(333);

    expect(secondReturn.refundAmount).toBe(333);

    const thirdReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'Third rounded return',
      items: [
        {
          sale_item_id: receipt.items[2].id,
          variant_id: receipt.items[2].variant_id,
          quantity: 1,
        },
      ],
    });

    expect(thirdReturn.return_value).toBe(285);
    expect(thirdReturn.refundAmount).toBe(285);

    expect(getCashMovementTotal('out')).toBe(950);

    const rows = getDb()
      .prepare(
        `
      SELECT refund_amount
      FROM sale_returns
      WHERE original_sale_id = ?
        AND cancelled_at IS NULL
      ORDER BY id ASC
      `,
      )
      .all(sale.saleId) as Array<{
      refund_amount: number;
    }>;

    expect(rows.map((row) => Number(row.refund_amount))).toEqual([
      332, 333, 285,
    ]);

    expect(
      rows.every((row) => Number.isInteger(Number(row.refund_amount))),
    ).toBe(true);
  });

  it('preserves the whole-pound invoice value across small partial returns', () => {
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 4,
      discount_value: 3,
      grand_total: 1,
      change_amount: 0,
      payment_method: 'cash',
      paid: 1,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 2,
        },
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 1,
        },
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 1,
        },
      ],
    });

    expect(sale.grand_total).toBe(1);

    const receipt = getSaleReceipt(sale.saleId) as any;

    const firstReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      items: [
        {
          sale_item_id: receipt.items[0].id,
          variant_id: receipt.items[0].variant_id,
          quantity: 1,
        },
      ],
    });

    expect(firstReturn.return_value).toBe(0);

    const secondReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      items: [
        {
          sale_item_id: receipt.items[1].id,
          variant_id: receipt.items[1].variant_id,
          quantity: 1,
        },
      ],
    });

    expect(secondReturn.return_value).toBe(1);

    expect(getCashMovementTotal('out')).toBe(1);
  });

  it('restores lazily created units after cancelling a legacy return', () => {
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      paid: 300,
      change_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;
    const saleItemId = receipt.items[0].id;

    const returnOneUnit = () =>
      createSaleReturn({
        original_sale_id: sale.saleId,
        user_id: 1,
        items: [
          {
            sale_item_id: saleItemId,
            variant_id: variant.variant_id,
            quantity: 1,
          },
        ],
      });

    const oldReturn = returnOneUnit();

    // محاكاة مرتجع قديم قبل وجود Unit Snapshots.
    const db = getDb();

    db.prepare(
      `
      UPDATE sale_return_items
      SET promotion_unit_id = NULL
      WHERE return_id = ?
    `,
    ).run(oldReturn.returnId);

    db.prepare(
      `
      DELETE FROM sale_promotion_units
      WHERE sale_id = ?
    `,
    ).run(sale.saleId);

    // مرتجع جديد يجبر النظام على تجهيز الوحدات.
    const newReturn = returnOneUnit();

    const getUnitStates = () =>
      db
        .prepare(
          `
        SELECT id, is_returned
        FROM sale_promotion_units
        WHERE sale_id = ?
        ORDER BY id ASC
      `,
        )
        .all(sale.saleId) as Array<{
        id: number;
        is_returned: number;
      }>;

    /*
     * القديم والحديث نشطان معًا.
     * كل مرتجع لازم يحجز وحدة مستقلة.
     */
    const unitsWithBothReturns = getUnitStates();

    expect(unitsWithBothReturns).toHaveLength(2);
    expect(unitsWithBothReturns.map((unit) => unit.is_returned)).toEqual([
      1, 1,
    ]);

    /*
     * المرتجع الحديث لازم يكون مرتبطًا
     * بالوحدة الثانية تحديدًا.
     */
    const modernReturnItem = db
      .prepare(
        `
      SELECT promotion_unit_id
      FROM sale_return_items
      WHERE return_id = ?
      LIMIT 1
    `,
      )
      .get(newReturn.returnId) as {
      promotion_unit_id: number | null;
    };

    expect(Number(modernReturnItem.promotion_unit_id)).toBe(
      Number(unitsWithBothReturns[1].id),
    );

    /*
     * ممنوع إلغاء المرتجع القديم
     * قبل إلغاء المرتجع الأحدث.
     */
    expect(() =>
      cancelSaleReturn({
        return_id: oldReturn.returnId,
        actor_id: 1,
      }),
    ).toThrow('يجب إلغاء المرتجع الأحدث');

    expect(getUnitStates().map((unit) => unit.is_returned)).toEqual([1, 1]);

    /*
     * نلغي الحديث أولًا.
     * الوحدة القديمة تظل مرتجعة.
     */
    cancelSaleReturn({
      return_id: newReturn.returnId,
      actor_id: 1,
    });

    expect(getUnitStates().map((unit) => unit.is_returned)).toEqual([1, 0]);

    /*
     * نلغي القديم أخيرًا.
     * الوحدتان ترجعان متاحتين.
     */
    cancelSaleReturn({
      return_id: oldReturn.returnId,
      actor_id: 1,
    });

    const units = db
      .prepare(
        `
      SELECT is_returned
      FROM sale_promotion_units
      WHERE sale_id = ?
      ORDER BY id
    `,
      )
      .all(sale.saleId) as Array<{ is_returned: number }>;

    expect(units).toHaveLength(2);

    // القطعتان لازم ترجعان متاحتين بالكامل.
    expect(units.map((unit) => unit.is_returned)).toEqual([0, 0]);
  });

  it('rounds debt settlement to whole pounds and restores it on return cancellation', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,
      sub_total: 100.5,
      discount_value: 0,
      grand_total: 100.5,
      change_amount: 0,
      payment_method: 'cash',
      paid: 50,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 100.5,
        },
      ],
    });

    expect(sale.remaining_amount).toBe(51);

    const receipt = getSaleReceipt(sale.saleId) as any;

    createCashMovement({
      type: 'deposit',
      direction: 'in',
      amount: 1,
      payment_method: 'store_cash',
      notes: 'Cash buffer for return rounding',
      created_by: 1,
    });

    const result = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      items: [
        {
          sale_item_id: receipt.items[0].id,
          variant_id: receipt.items[0].variant_id,
          quantity: 1,
        },
      ],
    });

    expect(result.return_value).toBe(101);

    expect(result.debt_reduction_amount).toBe(51);

    expect(result.refundAmount).toBe(50);

    expect(getCashMovementTotal('out')).toBe(50);

    const afterReturn = getSaleReceipt(sale.saleId) as any;
    expect(afterReturn.sale.remaining_amount).toBe(0);

    cancelSaleReturn({
      return_id: result.returnId,
      actor_id: 1,
      reason: 'Verify fractional debt restoration',
    });

    const afterCancellation = getSaleReceipt(sale.saleId) as any;
    expect(afterCancellation.sale.remaining_amount).toBe(51);

    const customer = getDb()
      .prepare(
        `
        SELECT balance, total_spent
        FROM customers
        WHERE id = ?
      `,
      )
      .get(customerId) as {
      balance: number;
      total_spent: number;
    };

    expect(customer.balance).toBe(51);

    expect(customer.total_spent).toBe(101);
  });

  it('calculates sale return value proportionally when original sale has loyalty discount', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    setCustomerPoints(customerId, 10);

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,
      sub_total: 300,
      discount_value: 0,
      grand_total: 9999,
      change_amount: 0,
      payment_method: 'cash',
      paid: 294,
      loyalty_points_redeemed: 6,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(sale.grand_total).toBe(294);
    expect(sale.loyalty_points_redeemed).toBe(6);
    expect(sale.loyalty_discount_value).toBe(6);
    expect(getCashMovementTotal('in')).toBe(294);

    const receipt = getSaleReceipt(sale.saleId) as any;
    const saleItemId = receipt.items[0].id;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'Return with loyalty discount',
      items: [
        {
          sale_item_id: saleItemId,
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(saleReturn.return_value).toBe(147);
    expect(saleReturn.refundAmount).toBe(147);
    expect(saleReturn.debt_reduction_amount).toBe(0);

    expect(getCashMovementTotal('out')).toBe(147);
    expect(getStockByBarcode('SALE001')).toBe(9);
  });

  it('recalculates earned loyalty points from the remaining sale value after return', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(sale.loyalty_points_earned).toBe(3);
    expect(getCustomerPoints(customerId)).toBe(3);

    const receipt = getSaleReceipt(sale.saleId) as any;
    const saleItemId = receipt.items[0].id;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'Return should reverse points',
      items: [
        {
          sale_item_id: saleItemId,
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(saleReturn.return_value).toBe(150);

    /*
     * Original sale = 300
     * Earned points = 3
     *
     * After returning 150:
     * remaining sale value = 150
     *
     * Loyalty rule:
     * 1 point per 100
     *
     * New earned target = floor(150 / 100) = 1
     * Therefore reverse 3 - 1 = 2 points.
     */
    expect(saleReturn.loyalty_points_reversed).toBe(2);

    expect(getCustomerPoints(customerId)).toBe(1);
  });

  it('uses recorded loyalty points proportionally for legacy returns instead of estimated rules', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,

      sub_total: 300,
      discount_value: 0,
      grand_total: 300,

      change_amount: 0,
      payment_method: 'cash',
      paid: 300,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(sale.loyalty_points_earned).toBe(3);

    expect(getCustomerPoints(customerId)).toBe(3);

    const db = getDb();

    db.prepare(
      `
      UPDATE sale_loyalty_snapshots

      SET
        source =
          'legacy_estimated',

        earn_amount = 999,

        earn_points = 99

      WHERE sale_id = ?
      `,
    ).run(sale.saleId);

    const receipt = getSaleReceipt(sale.saleId) as any;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,

      user_id: 1,

      items: [
        {
          sale_item_id: Number(receipt.items[0].id),

          variant_id: Number(receipt.items[0].variant_id),

          quantity: 1,
        },
      ],
    });

    expect(saleReturn.return_value).toBe(150);

    /*
     * Legacy invoice:
     *
     * recorded earned points = 3
     * returned value = 150 / 300 = 50%
     *
     * We cannot know the historical
     * earning rule, so preserve recorded
     * data proportionally:
     *
     * floor(3 * 50%) = 1 point reversed.
     */
    expect(saleReturn.loyalty_points_reversed).toBe(1);

    expect(getCustomerPoints(customerId)).toBe(2);
  });

  it('filters sales by payment state', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    const createTestSale = (paid: number) =>
      createSale({
        user_id: 1,
        customer_id: customerId,

        sub_total: 150,
        discount_value: 0,
        grand_total: 150,

        change_amount: 0,
        payment_method: 'cash',

        paid,

        items: [
          {
            variant_id: variant.variant_id,

            product_name: variant.product_name,

            barcode: variant.barcode,

            size: variant.size,

            color: variant.color,

            quantity: 1,
            unit_price: 150,
          },
        ],
      });

    const paid = createTestSale(150);

    const partial = createTestSale(50);

    const unpaid = createTestSale(0);

    const paidResult = listSales({
      payment_filter: 'paid',
    }) as any;

    expect(paidResult.rows.map((row: any) => row.id)).toEqual([paid.saleId]);

    const unpaidResult = listSales({
      payment_filter: 'unpaid',
    }) as any;

    const unpaidIds = unpaidResult.rows.map((row: any) => row.id);

    expect(unpaidIds).toContain(partial.saleId);

    expect(unpaidIds).toContain(unpaid.saleId);

    expect(unpaidIds).not.toContain(paid.saleId);
  });

  it('applies active promotion and preserves discount on return', () => {
    const variant = seedProduct();

    const promotion = createPromotion({
      name: '25 Percent Sale',

      type: 'percent',

      value: 25,

      scope_type: 'all',

      actor_id: 1,
    });

    togglePromotion(promotion.promotionId, 1);

    const sale = createSale({
      user_id: 1,

      customer_id: null,

      promotion_id: promotion.promotionId,

      sub_total: 150,

      discount_value: 10,

      grand_total: 102.5,

      change_amount: 0,

      payment_method: 'cash',

      paid: 102.5,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 1,

          unit_price: 150,
        },
      ],
    });

    expect(sale.promotion_discount_value).toBe(38);

    expect(sale.grand_total).toBe(102);

    const receipt = getSaleReceipt(sale.saleId) as any;

    expect(receipt.sale.promotion_discount_value).toBe(38);

    expect(receipt.items[0].promotion_discount_value).toBe(38);

    createCashMovement({
      type: 'deposit',
      direction: 'in',
      amount: 1,
      payment_method: 'store_cash',
      notes: 'Test cash buffer for rounded return',
      created_by: 1,
    });

    const result = createSaleReturn({
      original_sale_id: sale.saleId,

      user_id: 1,

      items: [
        {
          sale_item_id: receipt.items[0].id,

          variant_id: variant.variant_id,

          quantity: 1,
        },
      ],
    });

    expect(result.return_value).toBe(102);

    expect(result.refundAmount).toBe(102);

    const db = getDb();

    const returnRow = db
      .prepare(
        `
          SELECT
            promotion_discount_value,
            refund_amount

          FROM sale_returns

          WHERE original_sale_id = ?
          LIMIT 1
          `,
      )
      .get(sale.saleId) as any;

    expect(Number(returnRow.promotion_discount_value)).toBe(38);

    expect(Number(returnRow.refund_amount)).toBe(102);
  });

  it('applies buy 2 get 1 promotion', () => {
    const variant = seedProduct();

    const promotion = createPromotion({
      name: 'Buy 2 Get 1',

      type: 'buy_x_get_y',

      value: 0,

      buy_qty: 2,

      free_qty: 1,

      scope_type: 'all',

      actor_id: 1,
    });

    togglePromotion(promotion.promotionId, 1);

    const sale = createSale({
      user_id: 1,

      customer_id: null,

      promotion_id: promotion.promotionId,

      sub_total: 450,

      discount_value: 0,

      grand_total: 300,

      change_amount: 0,

      payment_method: 'cash',

      paid: 300,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 3,

          unit_price: 150,
        },
      ],
    });

    expect(sale.promotion_discount_value).toBe(150);

    expect(sale.grand_total).toBe(300);

    const listedSales = listSales({
      search: `#${sale.saleId}`,
      limit: 50,
      offset: 0,
    });

    expect(listedSales.rows).toHaveLength(1);

    const listedSale = listedSales.rows[0] as any;

    expect(Number(listedSale.promotion_id)).toBe(promotion.promotionId);

    expect(listedSale.promotion_name).toBe('Buy 2 Get 1');

    expect(Number(listedSale.promotion_discount_value)).toBe(150);

    const receipt = getSaleReceipt(sale.saleId) as any;

    expect(receipt.items).toHaveLength(2);

    const giftItem = receipt.items.find(
      (item: any) => Number(item.promotion_discount_value || 0) > 0,
    );

    const paidItem = receipt.items.find(
      (item: any) => Number(item.promotion_discount_value || 0) === 0,
    );

    expect(giftItem).toBeTruthy();
    expect(paidItem).toBeTruthy();

    expect(Number(giftItem.quantity)).toBe(1);
    expect(Number(giftItem.promotion_discount_value)).toBe(150);

    expect(Number(paidItem.quantity)).toBe(2);
    expect(Number(paidItem.promotion_discount_value)).toBe(0);

    const returned = createSaleReturn({
      original_sale_id: sale.saleId,

      user_id: 1,

      items: [
        {
          sale_item_id: paidItem.id,

          variant_id: variant.variant_id,

          quantity: 2,
        },
        {
          sale_item_id: giftItem.id,

          variant_id: variant.variant_id,

          quantity: 1,
        },
      ],
    });

    expect(returned.return_value).toBe(300);
  });

  it('rejects partial return of a buy x get y bundle but allows the full bundle', () => {
    const variant = seedProduct();

    const promotion = createPromotion({
      name: 'Buy 2 Get 1 Return Bundle Test',
      type: 'buy_x_get_y',
      value: 0,
      buy_qty: 2,
      free_qty: 1,
      scope_type: 'all',
      category_id: null,
      product_ids: [],
      actor_id: 1,
    });

    togglePromotion(promotion.promotionId, 1);

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      promotion_id: promotion.promotionId,
      sub_total: 450,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 3,
          unit_price: 150,
        },
      ],
    });

    expect(sale.promotion_discount_value).toBe(150);
    expect(sale.grand_total).toBe(300);

    const db = getDb();

    const saleItems = db
      .prepare(
        `
      SELECT
        id,
        variant_id,
        quantity,
        promotion_discount_value,
        is_gift,
        promotion_group_id
      FROM sale_items
      WHERE sale_id = ?
      ORDER BY id ASC
      `,
      )
      .all(sale.saleId) as any[];

    expect(saleItems).toHaveLength(2);

    const paidItem = saleItems.find(
      (item: any) => Number(item.is_gift || 0) === 0,
    );

    const giftItem = saleItems.find(
      (item: any) => Number(item.is_gift || 0) === 1,
    );

    expect(paidItem).toBeTruthy();
    expect(giftItem).toBeTruthy();

    expect(Number(paidItem.quantity)).toBe(2);
    expect(Number(giftItem.quantity)).toBe(1);

    expect(paidItem.promotion_group_id).toBeTruthy();
    expect(giftItem.promotion_group_id).toBe(paidItem.promotion_group_id);

    expect(() =>
      createSaleReturn({
        original_sale_id: sale.saleId,
        user_id: 1,
        items: [
          {
            sale_item_id: paidItem.id,
            variant_id: paidItem.variant_id,
            quantity: 1,
          },
        ],
      }),
    ).toThrow('لا يمكن عمل مرتجع جزئي للعرض');

    expect(getStockByBarcode('SALE001')).toBe(7);

    const fullReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      items: [
        {
          sale_item_id: paidItem.id,
          variant_id: paidItem.variant_id,
          quantity: 2,
        },
        {
          sale_item_id: giftItem.id,
          variant_id: giftItem.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(fullReturn.return_value).toBe(300);
    expect(getStockByBarcode('SALE001')).toBe(10);
  });

  it('allows returning the standalone paid unit outside a buy 2 get 1 bundle', () => {
    const variant = seedProduct();

    const promotion = createPromotion({
      name: 'Buy 2 Get 1 With Standalone Unit',
      type: 'buy_x_get_y',
      value: 0,
      buy_qty: 2,
      free_qty: 1,
      scope_type: 'all',
      category_id: null,
      product_ids: [],
      actor_id: 1,
    });

    togglePromotion(promotion.promotionId, 1);

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      promotion_id: promotion.promotionId,
      sub_total: 600,
      discount_value: 0,
      grand_total: 450,
      change_amount: 0,
      payment_method: 'cash',
      paid: 450,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 4,
          unit_price: 150,
        },
      ],
    });

    expect(sale.promotion_discount_value).toBe(150);
    expect(sale.grand_total).toBe(450);

    const db = getDb();

    const saleItems = db
      .prepare(
        `
        SELECT
          id,
          variant_id,
          quantity,
          is_gift,
          promotion_group_id
        FROM sale_items
        WHERE sale_id = ?
        ORDER BY id ASC
        `,
      )
      .all(sale.saleId) as any[];

    const groupedItems = saleItems.filter(
      (item: any) => item.promotion_group_id,
    );

    const standaloneItems = saleItems.filter(
      (item: any) => !item.promotion_group_id,
    );

    expect(
      groupedItems.reduce(
        (total: number, item: any) => total + Number(item.quantity),
        0,
      ),
    ).toBe(3);

    expect(standaloneItems).toHaveLength(1);
    expect(Number(standaloneItems[0].quantity)).toBe(1);
    expect(Number(standaloneItems[0].is_gift || 0)).toBe(0);

    const returned = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      items: [
        {
          sale_item_id: standaloneItems[0].id,
          variant_id: standaloneItems[0].variant_id,
          quantity: 1,
        },
      ],
    });

    expect(returned.return_value).toBe(150);
    expect(getStockByBarcode('SALE001')).toBe(7);
  });

  it('creates independent groups for two buy 2 get 1 bundles', () => {
    const variant = seedProduct();

    const promotion = createPromotion({
      name: 'Two Buy 2 Get 1 Bundles',
      type: 'buy_x_get_y',
      value: 0,
      buy_qty: 2,
      free_qty: 1,
      scope_type: 'all',
      category_id: null,
      product_ids: [],
      actor_id: 1,
    });

    togglePromotion(promotion.promotionId, 1);

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      promotion_id: promotion.promotionId,
      sub_total: 900,
      discount_value: 0,
      grand_total: 600,
      change_amount: 0,
      payment_method: 'cash',
      paid: 600,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 6,
          unit_price: 150,
        },
      ],
    });

    expect(sale.promotion_discount_value).toBe(300);
    expect(sale.grand_total).toBe(600);

    const db = getDb();

    const saleItems = db
      .prepare(
        `
        SELECT
          id,
          variant_id,
          quantity,
          is_gift,
          promotion_group_id
        FROM sale_items
        WHERE sale_id = ?
          AND promotion_group_id IS NOT NULL
        ORDER BY id ASC
        `,
      )
      .all(sale.saleId) as any[];

    const groupIds = Array.from(
      new Set(saleItems.map((item: any) => String(item.promotion_group_id))),
    );

    expect(groupIds).toHaveLength(2);

    for (const groupId of groupIds) {
      const groupItems = saleItems.filter(
        (item: any) => item.promotion_group_id === groupId,
      );

      expect(
        groupItems.reduce(
          (total: number, item: any) => total + Number(item.quantity),
          0,
        ),
      ).toBe(3);

      expect(
        groupItems.reduce(
          (total: number, item: any) =>
            total +
            (Number(item.is_gift || 0) === 1 ? Number(item.quantity) : 0),
          0,
        ),
      ).toBe(1);
    }

    const firstGroupItems = saleItems.filter(
      (item: any) => item.promotion_group_id === groupIds[0],
    );

    const returned = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      items: firstGroupItems.map((item: any) => ({
        sale_item_id: Number(item.id),
        variant_id: Number(item.variant_id),
        quantity: Number(item.quantity),
      })),
    });

    expect(returned.return_value).toBe(300);
    expect(getStockByBarcode('SALE001')).toBe(7);
  });

  it('groups different priced items into the same buy 2 get 1 bundle and makes the cheapest item the gift', () => {
    createProduct({
      name: 'Mixed Promotion Product',
      category_id: null,
      image_path: null,
      description: null,
      variants: [
        {
          barcode: 'PROMO250',
          size: 'A',
          color: 'Black',
          buy_price: 100,
          sell_price: 250,
          min_stock: 1,
          opening_qty: 5,
        },
        {
          barcode: 'PROMO200',
          size: 'B',
          color: 'Black',
          buy_price: 90,
          sell_price: 200,
          min_stock: 1,
          opening_qty: 5,
        },
        {
          barcode: 'PROMO150',
          size: 'C',
          color: 'Black',
          buy_price: 80,
          sell_price: 150,
          min_stock: 1,
          opening_qty: 5,
        },
      ],
    });

    const variant250 = getVariantByBarcode('PROMO250') as SaleVariantTestRow;
    const variant200 = getVariantByBarcode('PROMO200') as SaleVariantTestRow;
    const variant150 = getVariantByBarcode('PROMO150') as SaleVariantTestRow;

    const promotion = createPromotion({
      name: 'Mixed Price Buy 2 Get 1',
      type: 'buy_x_get_y',
      value: 0,
      buy_qty: 2,
      free_qty: 1,
      scope_type: 'all',
      category_id: null,
      product_ids: [],
      actor_id: 1,
    });

    togglePromotion(promotion.promotionId, 1);

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      promotion_id: promotion.promotionId,
      sub_total: 600,
      discount_value: 0,
      grand_total: 450,
      change_amount: 0,
      payment_method: 'cash',
      paid: 450,
      items: [
        {
          variant_id: variant250.variant_id,
          product_name: variant250.product_name,
          barcode: variant250.barcode,
          size: variant250.size,
          color: variant250.color,
          quantity: 1,
          unit_price: 250,
        },
        {
          variant_id: variant200.variant_id,
          product_name: variant200.product_name,
          barcode: variant200.barcode,
          size: variant200.size,
          color: variant200.color,
          quantity: 1,
          unit_price: 200,
        },
        {
          variant_id: variant150.variant_id,
          product_name: variant150.product_name,
          barcode: variant150.barcode,
          size: variant150.size,
          color: variant150.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    expect(sale.promotion_discount_value).toBe(150);
    expect(sale.grand_total).toBe(450);

    const db = getDb();

    const saleItems = db
      .prepare(
        `
        SELECT
          id,
          variant_id,
          quantity,
          unit_price,
          promotion_discount_value,
          is_gift,
          promotion_group_id
        FROM sale_items
        WHERE sale_id = ?
        ORDER BY id ASC
        `,
      )
      .all(sale.saleId) as any[];

    expect(saleItems).toHaveLength(3);

    const groupIds = Array.from(
      new Set(saleItems.map((item: any) => String(item.promotion_group_id))),
    );

    expect(groupIds).toHaveLength(1);

    const giftItem = saleItems.find(
      (item: any) => Number(item.is_gift || 0) === 1,
    );

    expect(giftItem).toBeTruthy();
    expect(Number(giftItem.unit_price)).toBe(150);
    expect(Number(giftItem.promotion_discount_value)).toBe(150);

    const returned = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      items: saleItems.map((item: any) => ({
        sale_item_id: Number(item.id),
        variant_id: Number(item.variant_id),
        quantity: Number(item.quantity),
      })),
    });

    expect(returned.return_value).toBe(450);
  });

  it.each([2, 3])(
    'checks combined return quantities with %s units in stock',
    (remainingStock) => {
      const db = getDb();
      const variant = seedProduct();

      const promotion = createPromotion({
        name: 'Return cancellation stock check',
        type: 'buy_x_get_y',
        value: 0,
        buy_qty: 2,
        free_qty: 1,
        scope_type: 'all',
        actor_id: 1,
      });

      togglePromotion(promotion.promotionId, 1);

      function sell(
        quantity: number,
        total: number,
        promotionId: number | null = null,
      ) {
        return createSale({
          user_id: 1,
          customer_id: null,
          promotion_id: promotionId,
          sub_total: quantity * variant.sell_price,
          discount_value: 0,
          grand_total: total,
          paid: total,
          change_amount: 0,
          payment_method: 'cash',
          items: [
            {
              variant_id: variant.variant_id,
              product_name: variant.product_name,
              barcode: variant.barcode,
              size: variant.size,
              color: variant.color,
              quantity,
              unit_price: variant.sell_price,
            },
          ],
        });
      }

      const sale = sell(3, 300, promotion.promotionId);
      const receipt = getSaleReceipt(sale.saleId) as any;

      const returned = createSaleReturn({
        original_sale_id: sale.saleId,
        user_id: 1,
        refund_payment_method: 'store_cash',
        items: receipt.items.map((item: any) => ({
          sale_item_id: Number(item.id),
          variant_id: Number(item.variant_id),
          quantity: Number(item.quantity),
        })),
      });

      const returnedItems = db
        .prepare(
          'SELECT variant_id, quantity FROM sale_return_items WHERE return_id = ?',
        )
        .all(returned.returnId) as Array<{
        variant_id: number;
        quantity: number;
      }>;

      expect(returnedItems.length).toBeGreaterThan(1);
      expect(new Set(returnedItems.map((item) => item.variant_id)).size).toBe(
        1,
      );
      expect(returnedItems.reduce((sum, item) => sum + item.quantity, 0)).toBe(
        3,
      );

      togglePromotion(promotion.promotionId, 0);

      const soldLater = 10 - remainingStock;
      sell(soldLater, soldLater * variant.sell_price);

      expect(getStockByBarcode(variant.barcode)).toBe(remainingStock);

      const tables = [
        'sales',
        'sale_returns',
        'sale_promotion_units',
        'stock_movements',
        'cash_movements',
      ];

      const snapshot = () =>
        tables.map((table) =>
          db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
        );

      const before = snapshot();
      const cashInBefore = getCashMovementTotal('in');

      const cancel = () =>
        cancelSaleReturn({
          return_id: returned.returnId,
          actor_id: 1,
          reason: 'Stock regression test',
        });

      if (remainingStock === 2) {
        expect(cancel).toThrow('أقل من كمية المرتجع');
        expect(snapshot()).toEqual(before);
        expect(getStockByBarcode(variant.barcode)).toBe(2);
        return;
      }

      expect(cancel().ok).toBe(true);
      expect(getStockByBarcode(variant.barcode)).toBe(0);
      expect(getCashMovementTotal('in')).toBe(cashInBefore + 300);

      const returnRow = db
        .prepare('SELECT cancelled_at FROM sale_returns WHERE id = ?')
        .get(returned.returnId) as { cancelled_at: string | null };

      expect(returnRow.cancelled_at).not.toBeNull();
    },
  );

  it('requires cancelling newer returns before restoring loyalty points', () => {
    const db = getDb();
    const variant = seedProduct();
    const customerId = createTestCustomer();

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      paid: 300,
      change_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    function returnOne() {
      return createSaleReturn({
        original_sale_id: sale.saleId,
        user_id: 1,
        refund_payment_method: 'store_cash',
        items: [
          {
            sale_item_id: Number(receipt.items[0].id),
            variant_id: variant.variant_id,
            quantity: 1,
          },
        ],
      });
    }

    expect(getCustomerPoints(customerId)).toBe(3);

    const firstReturn = returnOne();
    expect(getCustomerPoints(customerId)).toBe(1);

    const secondReturn = returnOne();
    expect(getCustomerPoints(customerId)).toBe(0);

    // نفس التوقيت للتأكد أن ترتيب الإلغاء يعتمد على رقم المرتجع.
    db.prepare(
      `
      UPDATE sale_returns
      SET created_at = (
        SELECT created_at
        FROM sale_returns
        WHERE id = ?
      )
      WHERE id = ?
      `,
    ).run(firstReturn.returnId, secondReturn.returnId);

    const tables = [
      'customers',
      'sales',
      'sale_returns',
      'stock_movements',
      'cash_movements',
      'customer_payments',
      'loyalty_transactions',
    ];

    const snapshot = () =>
      tables.map((table) =>
        db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
      );

    const before = snapshot();

    expect(() =>
      cancelSaleReturn({
        return_id: firstReturn.returnId,
        actor_id: 1,
      }),
    ).toThrow('يجب إلغاء المرتجع الأحدث');

    expect(snapshot()).toEqual(before);

    expect(
      cancelSaleReturn({
        return_id: secondReturn.returnId,
        actor_id: 1,
      }).ok,
    ).toBe(true);

    expect(getCustomerPoints(customerId)).toBe(1);
    expect(getStockByBarcode(variant.barcode)).toBe(9);

    expect(
      cancelSaleReturn({
        return_id: firstReturn.returnId,
        actor_id: 1,
      }).ok,
    ).toBe(true);

    expect(getCustomerPoints(customerId)).toBe(3);
    expect(getStockByBarcode(variant.barcode)).toBe(8);
  });

  it('cancels a previous-shift sale in the current shift', () => {
    const db = getDb();

    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 150,
      discount_value: 0,
      grand_total: 150,
      change_amount: 0,
      payment_method: 'cash',
      paid: 150,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    const originalShift = getOpenCashShift();

    expect(originalShift).toBeTruthy();

    closeCashShift({
      shift_id: originalShift!.id,
      closing_counted_amount: 150,
      left_for_next_shift: 150,
      closed_by: 1,
    });

    expect(() =>
      cancelSaleInvoice({
        sale_id: sale.saleId,
        actor_id: 1,
        reason: 'Cancel without shift',
      }),
    ).toThrow('لا يمكن إلغاء فاتورة بيع بدون شفت مفتوح');

    const currentShift = openCashShift({
      opening_counted_amount: 150,
      opened_by: 1,
    });

    const cancelled = cancelSaleInvoice({
      sale_id: sale.saleId,
      actor_id: 1,
      reason: 'إلغاء في شفت جديد',
    });

    expect(cancelled.cancelled_shift_id).toBe(currentShift.id);

    const saleRow = db
      .prepare(
        `
      SELECT
        shift_id,
        cancelled_shift_id
      FROM sales
      WHERE id = ?
    `,
      )
      .get(sale.saleId) as {
      shift_id: number;
      cancelled_shift_id: number;
    };

    expect(saleRow.shift_id).toBe(originalShift!.id);

    expect(saleRow.cancelled_shift_id).toBe(currentShift.id);

    const refundMovement = db
      .prepare(
        `
      SELECT
        shift_id,
        direction
      FROM cash_movements
      WHERE reference_type =
        'sale_cancel'
        AND reference_id = ?
      LIMIT 1
    `,
      )
      .get(sale.saleId) as {
      shift_id: number;
      direction: string;
    };

    expect(refundMovement.shift_id).toBe(currentShift.id);

    expect(refundMovement.direction).toBe('out');
  });

  it('allows admin to cancel a previous-shift return in the current shift', () => {
    const db = getDb();

    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'Return in original shift',
      items: [
        {
          sale_item_id: receipt.items[0].id,
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(saleReturn.refundAmount).toBe(150);

    const originalShift = getOpenCashShift();

    expect(originalShift).toBeTruthy();

    closeCashShift({
      shift_id: originalShift!.id,
      closing_counted_amount: 150,
      left_for_next_shift: 150,
      closed_by: 1,
    });

    expect(() =>
      cancelSaleReturn({
        return_id: saleReturn.returnId,
        actor_id: 1,
        reason: 'Cancel return without shift',
      }),
    ).toThrow('لا يمكن إلغاء مرتجع بيع بدون شفت مفتوح');

    const currentShift = openCashShift({
      opening_counted_amount: 150,
      opened_by: 1,
    });

    const cancelled = cancelSaleReturn({
      return_id: saleReturn.returnId,
      actor_id: 1,
      reason: 'Admin cancellation in new shift',
    });

    expect(cancelled.cancelled_shift_id).toBe(currentShift.id);

    const returnRow = db
      .prepare(
        `
      SELECT
        shift_id,
        cancelled_shift_id,
        cancelled_at
      FROM sale_returns
      WHERE id = ?
      `,
      )
      .get(saleReturn.returnId) as any;

    expect(Number(returnRow.shift_id)).toBe(originalShift!.id);
    expect(Number(returnRow.cancelled_shift_id)).toBe(currentShift.id);
    expect(returnRow.cancelled_at).toBeTruthy();

    const movement = db
      .prepare(
        `
      SELECT
        shift_id,
        direction,
        amount
      FROM cash_movements
      WHERE reference_type = 'sale_return_cancel'
        AND reference_id = ?
      ORDER BY id DESC
      LIMIT 1
      `,
      )
      .get(saleReturn.returnId) as any;

    expect(Number(movement.shift_id)).toBe(currentShift.id);
    expect(movement.direction).toBe('in');
    expect(Number(movement.amount)).toBe(150);
  });

  it('filters invoice history by payment method', () => {
    const variant = seedProduct();

    const cashSale = createSale({
      user_id: 1,

      customer_id: null,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      change_amount: 0,

      payment_method: 'cash',

      paid: 150,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 1,

          unit_price: 150,
        },
      ],
    });

    const cardSale = createSale({
      user_id: 1,

      customer_id: null,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      change_amount: 0,

      payment_method: 'card',

      paid: 150,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 1,

          unit_price: 150,
        },
      ],
    });

    const cardResult = listSales({
      payment_method: 'card',
    });

    expect(cardResult.total).toBe(1);

    expect(cardResult.rows).toHaveLength(1);

    expect(Number(cardResult.rows[0].id)).toBe(cardSale.saleId);

    expect(cardResult.rows[0].payment_method).toBe('card');

    const cashResult = listSales({
      payment_method: 'cash',
    });

    expect(cashResult.total).toBe(1);

    expect(Number(cashResult.rows[0].id)).toBe(cashSale.saleId);

    const allResult = listSales();

    expect(allResult.total).toBe(2);
  });

  it('stores split payments and exposes them on receipt and payment filters', () => {
    const db = getDb();
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      paid: 150,
      change_amount: 0,
      payment_method: 'split',

      payments: [
        {
          payment_method: 'cash',
          amount: 50,
        },
        {
          payment_method: 'bank_transfer',
          amount: 100,
        },
      ],

      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    const saleRow = db
      .prepare(
        `
      SELECT
        payment_method,
        paid,
        remaining_amount,
        payment_status
      FROM sales
      WHERE id = ?
      `,
      )
      .get(sale.saleId) as any;

    expect(saleRow.payment_method).toBe('split');
    expect(Number(saleRow.paid)).toBe(150);
    expect(Number(saleRow.remaining_amount)).toBe(0);
    expect(saleRow.payment_status).toBe('paid');

    const rows = db
      .prepare(
        `
      SELECT payment_method, amount
      FROM sale_payments
      WHERE sale_id = ?
      ORDER BY id ASC
      `,
      )
      .all(sale.saleId) as any[];

    expect(rows).toHaveLength(2);

    const storedPayments = Object.fromEntries(
      rows.map((row) => [String(row.payment_method), Number(row.amount)]),
    );

    expect(storedPayments).toEqual({
      store_cash: 50,
      owner_bank: 100,
    });

    const receipt = getSaleReceipt(sale.saleId);

    expect(receipt.payments).toHaveLength(2);

    const receiptPayments = Object.fromEntries(
      receipt.payments.map((row: any) => [
        String(row.payment_method),
        Number(row.amount),
      ]),
    );

    expect(receiptPayments).toEqual({
      store_cash: 50,
      owner_bank: 100,
    });

    const cashFilter = listSales({
      payment_method: 'cash',
    });

    expect(cashFilter.total).toBe(1);
    expect(Number(cashFilter.rows[0].id)).toBe(sale.saleId);

    const bankFilter = listSales({
      payment_method: 'bank_transfer',
    });

    const splitFilter = listSales({
      payment_method: 'split',
    });

    expect(splitFilter.total).toBe(1);
    expect(Number(splitFilter.rows[0].id)).toBe(sale.saleId);

    const currentState = getSaleCurrentState(sale.saleId);

    expect(currentState.current_receipt.payments).toHaveLength(2);
    expect(currentState.original_receipt.payments).toHaveLength(2);

    const currentPayments = Object.fromEntries(
      currentState.current_receipt.payments.map((payment: any) => [
        String(payment.payment_method),
        Number(payment.amount),
      ]),
    );

    expect(currentPayments).toEqual({
      store_cash: 50,
      owner_bank: 100,
    });

    expect(bankFilter.total).toBe(1);
    expect(Number(bankFilter.rows[0].id)).toBe(sale.saleId);
  });

  it('uses only the drawer part of split payment for shift closing balance', () => {
    const db = getDb();
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      paid: 150,
      change_amount: 0,
      payment_method: 'split',

      payments: [
        {
          payment_method: 'cash',
          amount: 50,
        },
        {
          payment_method: 'bank_transfer',
          amount: 100,
        },
      ],

      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    const movements = db
      .prepare(
        `
      SELECT
        payment_method,
        direction,
        amount
      FROM cash_movements
      WHERE reference_type = 'sale'
        AND reference_id = ?
        AND cancelled_at IS NULL
      ORDER BY id ASC
      `,
      )
      .all(sale.saleId) as any[];

    expect(movements).toHaveLength(2);

    const drawerMovement = movements.find(
      (row) => row.payment_method === 'store_cash',
    );

    const bankMovement = movements.find(
      (row) => row.payment_method === 'owner_bank',
    );

    expect(drawerMovement).toBeTruthy();
    expect(drawerMovement.direction).toBe('in');
    expect(Number(drawerMovement.amount)).toBe(50);

    expect(bankMovement).toBeTruthy();
    expect(bankMovement.direction).toBe('in');
    expect(Number(bankMovement.amount)).toBe(100);

    const shift = getOpenCashShift();

    expect(shift).toBeTruthy();

    const closed = closeCashShift({
      shift_id: shift!.id,

      closing_counted_amount: 50,

      left_for_next_shift: 0,

      closed_by: 1,
    });

    expect(closed.expected_closing_amount).toBe(50);
    expect(closed.closing_counted_amount).toBe(50);
    expect(closed.closing_difference).toBe(0);
  });

  it('refunds every split payment to its original account when sale is cancelled', () => {
    const db = getDb();
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      paid: 150,
      change_amount: 0,
      payment_method: 'split',

      payments: [
        {
          payment_method: 'cash',
          amount: 50,
        },
        {
          payment_method: 'bank_transfer',
          amount: 100,
        },
      ],

      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    cancelSaleInvoice({
      sale_id: sale.saleId,
      actor_id: 1,
      reason: 'اختبار إلغاء فاتورة دفع متعدد',
    });

    const refunds = db
      .prepare(
        `
      SELECT
        payment_method,
        direction,
        amount
      FROM cash_movements
      WHERE reference_type = 'sale_cancel'
        AND reference_id = ?
        AND cancelled_at IS NULL
      ORDER BY id ASC
      `,
      )
      .all(sale.saleId) as any[];

    expect(refunds).toHaveLength(2);

    const cashRefund = refunds.find(
      (row) => row.payment_method === 'store_cash',
    );

    const bankRefund = refunds.find(
      (row) => row.payment_method === 'owner_bank',
    );

    expect(cashRefund).toBeTruthy();
    expect(cashRefund.direction).toBe('out');
    expect(Number(cashRefund.amount)).toBe(50);

    expect(bankRefund).toBeTruthy();
    expect(bankRefund.direction).toBe('out');
    expect(Number(bankRefund.amount)).toBe(100);

    const balances = db
      .prepare(
        `
      SELECT
        payment_method,

        SUM(
          CASE
            WHEN direction = 'in'
              THEN amount
            ELSE -amount
          END
        ) AS balance

      FROM cash_movements

      WHERE reference_id = ?
        AND reference_type IN (
          'sale',
          'sale_cancel'
        )

      GROUP BY payment_method
      `,
      )
      .all(sale.saleId) as any[];

    for (const row of balances) {
      expect(Number(row.balance)).toBe(0);
    }
  });

  it.each([false, true])(
    'allows admin to refund split sale from another account, closed shift: %s',
    (closeOriginalShift) => {
      const db = getDb();
      const variant = seedProduct();

      const sale = createSale({
        user_id: 1,
        customer_id: null,
        sub_total: 150,
        discount_value: 0,
        grand_total: 150,
        paid: 150,
        change_amount: 0,
        payment_method: 'split',
        payments: [
          {
            payment_method: 'cash',
            amount: 50,
          },
          {
            payment_method: 'bank_transfer',
            amount: 100,
          },
        ],
        items: [
          {
            variant_id: variant.variant_id,
            product_name: variant.product_name,
            barcode: variant.barcode,
            size: variant.size,
            color: variant.color,
            quantity: 1,
            unit_price: 150,
          },
        ],
      });

      const readPayments = () =>
        db
          .prepare('SELECT * FROM sale_payments WHERE sale_id = ? ORDER BY id')
          .all(sale.saleId);

      const originalPayments = readPayments();

      const readRefunds = () =>
        db
          .prepare(
            'SELECT payment_method, amount, direction FROM cash_movements WHERE reference_type = ? AND reference_id = ?',
          )
          .all('sale_cancel', sale.saleId);

      const originalShift = getOpenCashShift()!;

      const input = {
        sale_id: sale.saleId,
        actor_id: 1,
        reason: 'Refund from selected account',
        refund_payment_method: 'store_safe',
      };

      // Insufficient funds must not change invoice or stock.

      expect(() => cancelSaleInvoice(input)).toThrow();

      expect(getStockByBarcode('SALE001')).toBe(9);

      expect(readRefunds()).toEqual([]);

      expect(readPayments()).toEqual(originalPayments);

      createCashMovement({
        type: 'deposit',
        direction: 'in',
        amount: 150,
        payment_method: 'store_safe',
        reference_type: 'test_seed',
        created_by: 1,
      });

      if (closeOriginalShift) {
        closeCashShift({
          shift_id: originalShift.id,
          closing_counted_amount: 50,
          left_for_next_shift: 50,
          closed_by: 1,
        });

        expect(getOpenCashShift()).toBeNull();

        expect(() =>
          cancelSaleInvoice({
            sale_id: sale.saleId,
            actor_id: 1,
          }),
        ).toThrow();
      }

      const result = cancelSaleInvoice(input);

      expect(result.ok).toBe(true);

      expect(result.refunded_amount).toBe(150);

      expect(result.refund_payments).toEqual([
        {
          payment_method: 'store_safe',
          amount: 150,
        },
      ]);

      expect(readRefunds()).toEqual([
        {
          payment_method: 'store_safe',
          amount: 150,
          direction: 'out',
        },
      ]);

      expect(readPayments()).toEqual(originalPayments);

      expect(getStockByBarcode('SALE001')).toBe(10);

      expect(result.cancelled_shift_id).toBe(
        closeOriginalShift ? null : originalShift.id,
      );
    },
  );

  it('rejects unauthorized or invalid sale cancellation refund accounts', () => {
    const db = getDb();
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,
      sub_total: 150,
      discount_value: 0,
      grand_total: 150,
      paid: 150,
      change_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    db.prepare(
      "INSERT INTO users (name, username, password, role, is_active) VALUES (?, ?, ?, 'cashier', 1)",
    ).run('Refund Test Cashier', 'refund_test_cashier', 'test-password');

    const cashier = db
      .prepare('SELECT id FROM users WHERE username = ?')
      .get('refund_test_cashier') as { id: number };

    expect(() =>
      cancelSaleInvoice({
        sale_id: sale.saleId,
        actor_id: cashier.id,
        refund_payment_method: 'store_safe',
      }),
    ).toThrow();

    for (const invalid of ['unknown', 'split', 'cash', '']) {
      expect(() =>
        cancelSaleInvoice({
          sale_id: sale.saleId,
          actor_id: 1,
          refund_payment_method: invalid,
        }),
      ).toThrow();
    }

    expect(getStockByBarcode('SALE001')).toBe(9);

    expect(
      db
        .prepare('SELECT cancelled_at FROM sales WHERE id = ?')
        .get(sale.saleId),
    ).toEqual({ cancelled_at: null });

    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM cash_movements WHERE reference_type = 'sale_cancel' AND reference_id = ?",
        )
        .get(sale.saleId),
    ).toEqual({ count: 0 });
  });

  it('edits a sale while preserving invoice id and stock', () => {
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      change_amount: 0,
      payment_method: 'cash',
      paid: 150,

      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    expect(getStockByBarcode('SALE001')).toBe(9);

    const updated = updateSaleInvoice({
      sale_id: sale.saleId,
      actor_id: 1,

      customer_id: null,

      sub_total: 300,
      discount_value: 0,
      grand_total: 300,

      change_amount: 0,
      payment_method: 'cash',
      paid: 300,

      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(updated.saleId).toBe(sale.saleId);

    expect(getStockByBarcode('SALE001')).toBe(8);

    const receipt = getSaleReceipt(sale.saleId) as any;

    expect(receipt.sale.id).toBe(sale.saleId);

    expect(Number(receipt.sale.grand_total)).toBe(300);

    expect(receipt.items).toHaveLength(1);

    expect(Number(receipt.items[0].quantity)).toBe(2);
  });

  it('edits split payment without duplicating account balances', () => {
    const db = getDb();
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      change_amount: 0,
      payment_method: 'split',

      payments: [
        {
          payment_method: 'cash',
          amount: 50,
        },
        {
          payment_method: 'bank_transfer',
          amount: 100,
        },
      ],

      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    updateSaleInvoice({
      sale_id: sale.saleId,
      actor_id: 1,

      customer_id: null,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      change_amount: 0,
      payment_method: 'split',

      payments: [
        {
          payment_method: 'cash',
          amount: 100,
        },
        {
          payment_method: 'bank_transfer',
          amount: 50,
        },
      ],

      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId);

    expect(receipt.payments).toHaveLength(2);

    const payments = Object.fromEntries(
      receipt.payments.map((payment: any) => [
        payment.payment_method,
        Number(payment.amount),
      ]),
    );

    expect(payments).toEqual({
      store_cash: 100,
      owner_bank: 50,
    });

    const balances = db
      .prepare(
        `
      SELECT
        payment_method,

        SUM(
          CASE
            WHEN direction = 'in'
              THEN amount
            ELSE -amount
          END
        ) AS balance

      FROM cash_movements

      WHERE reference_id = ?

        AND reference_type IN (
          'sale',
          'sale_edit_reversal'
        )

      GROUP BY payment_method
      `,
      )
      .all(sale.saleId) as any[];

    const balanceMap = Object.fromEntries(
      balances.map((row) => [row.payment_method, Number(row.balance)]),
    );

    expect(balanceMap).toEqual({
      store_cash: 100,
      owner_bank: 50,
    });
  });

  it('prevents editing a sale that was created with a promotion', () => {
    const variant = seedProduct();

    const promotion = createPromotion({
      name: 'Edit Protection Offer',
      type: 'percent',
      value: 25,
      scope_type: 'all',
      actor_id: 1,
    });

    togglePromotion(promotion.promotionId, 1);

    const sale = createSale({
      user_id: 1,
      customer_id: null,

      promotion_id: promotion.promotionId,

      sub_total: 150,
      discount_value: 0,
      grand_total: 112.5,

      change_amount: 0,
      payment_method: 'cash',
      paid: 112.5,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,
          color: variant.color,

          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    expect(() =>
      updateSaleInvoice({
        sale_id: sale.saleId,
        actor_id: 1,

        customer_id: null,

        sub_total: 150,
        discount_value: 0,
        grand_total: 150,

        change_amount: 0,

        payment_method: 'cash',
        paid: 150,

        items: [
          {
            variant_id: variant.variant_id,

            product_name: variant.product_name,

            barcode: variant.barcode,

            size: variant.size,
            color: variant.color,

            quantity: 1,
            unit_price: 150,
          },
        ],
      }),
    ).toThrow('لا يمكن تعديل فاتورة تم إنشاؤها بعرض');
  });

  it('prevents a new active promotion from changing an old sale during edit', () => {
    const variant = seedProduct();

    const sale = createSale({
      user_id: 1,
      customer_id: null,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      change_amount: 0,
      payment_method: 'cash',
      paid: 150,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,
          color: variant.color,

          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    const promotion = createPromotion({
      name: 'New Offer After Sale',
      type: 'percent',
      value: 25,
      scope_type: 'all',
      actor_id: 1,
    });

    togglePromotion(promotion.promotionId, 1);

    expect(() =>
      updateSaleInvoice({
        sale_id: sale.saleId,
        actor_id: 1,

        customer_id: null,

        sub_total: 150,
        discount_value: 0,
        grand_total: 150,

        change_amount: 0,

        payment_method: 'cash',
        paid: 150,

        items: [
          {
            variant_id: variant.variant_id,

            product_name: variant.product_name,

            barcode: variant.barcode,

            size: variant.size,
            color: variant.color,

            quantity: 1,
            unit_price: 150,
          },
        ],
      }),
    ).toThrow('لا يمكن تعديل الفاتورة لأن هناك عرضًا نشطًا ينطبق على أصنافها');
  });

  it('recalculates customer debt correctly when editing a credit sale', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      paid: 50,
      change_amount: 0,
      payment_method: 'cash',

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,
          color: variant.color,

          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    expect(getCustomerBalance(customerId)).toBe(100);

    updateSaleInvoice({
      sale_id: sale.saleId,
      actor_id: 1,

      customer_id: customerId,

      sub_total: 300,
      discount_value: 0,
      grand_total: 300,

      paid: 100,
      change_amount: 0,
      payment_method: 'cash',

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,
          color: variant.color,

          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(getCustomerBalance(customerId)).toBe(200);

    const receipt = getSaleReceipt(sale.saleId) as any;

    expect(Number(receipt.sale.remaining_amount)).toBe(200);

    expect(receipt.sale.payment_status).toBe('partial');
  });

  it('prevents editing a sale that has customer payment history even after payment cancellation', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      paid: 50,
      change_amount: 0,
      payment_method: 'cash',

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,
          color: variant.color,

          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    const payment = recordCustomerPayment({
      customer_id: customerId,

      sale_id: sale.saleId,

      amount: 25,

      payment_method: 'cash',

      actor_id: 1,
    });

    cancelCustomerPaymentBatch({
      batch_id: payment.payment_batch_id,

      actor_id: 1,

      reason: 'اختبار إلغاء دفعة',
    });

    expect(() =>
      updateSaleInvoice({
        sale_id: sale.saleId,

        actor_id: 1,

        customer_id: customerId,

        sub_total: 300,
        discount_value: 0,
        grand_total: 300,

        paid: 100,

        change_amount: 0,

        payment_method: 'cash',

        items: [
          {
            variant_id: variant.variant_id,

            product_name: variant.product_name,

            barcode: variant.barcode,

            size: variant.size,

            color: variant.color,

            quantity: 2,

            unit_price: 150,
          },
        ],
      }),
    ).toThrow('لا يمكن تعديل فاتورة لها سجل دفعات عميل سابق');
  });

  it('reverses old loyalty effect and applies the edited sale loyalty values once', () => {
    const variant = seedProduct();
    const customerId = createTestCustomer();

    setCustomerPoints(customerId, 10);

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,

      sub_total: 200,
      discount_value: 0,
      grand_total: 195,

      paid: 195,

      change_amount: 0,

      payment_method: 'cash',

      loyalty_points_redeemed: 5,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,
          color: variant.color,

          quantity: 2,
          unit_price: 100,
        },
      ],
    });

    /*
     * البداية 10
     * -5 مستخدمة
     * +1 مكتسبة
     * = 6
     */
    expect(getCustomerPoints(customerId)).toBe(6);

    updateSaleInvoice({
      sale_id: sale.saleId,
      actor_id: 1,

      customer_id: customerId,

      sub_total: 200,
      discount_value: 0,
      grand_total: 198,

      paid: 198,

      change_amount: 0,

      payment_method: 'cash',

      loyalty_points_redeemed: 2,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,
          color: variant.color,

          quantity: 2,
          unit_price: 100,
        },
      ],
    });

    /*
     * نرجع أثر القديمة:
     * 6 - 1 + 5 = 10
     *
     * الجديدة:
     * 10 - 2 + 1 = 9
     */
    expect(getCustomerPoints(customerId)).toBe(9);

    expect(getLoyaltyTransactionsCount(customerId)).toBe(2);

    const receipt = getSaleReceipt(sale.saleId) as any;

    expect(Number(receipt.sale.loyalty_points_redeemed)).toBe(2);

    expect(Number(receipt.sale.loyalty_points_earned)).toBe(1);
  });

  it('blocks credit limit exceed and allows only a valid admin override', () => {
    const db = getDb();

    const variant = seedProduct();

    const customerId = createTestCustomer();

    db.prepare(
      `
      UPDATE customers

      SET
        credit_limit = 100,

        balance = 0

      WHERE id = ?
      `,
    ).run(customerId);

    const input = {
      user_id: 1,

      customer_id: customerId,

      promotion_ids: [],

      sub_total: 150,

      discount_value: 0,

      grand_total: 150,

      paid: 0,

      remaining_amount: 150,

      payment_status: 'unpaid',

      change_amount: 0,

      payment_method: 'cash',

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 1,

          unit_price: 150,
        },
      ],
    };

    expect(() => createSale(input)).toThrow('ستتجاوز الحد الائتماني');

    expect(getCustomerBalance(customerId)).toBe(0);

    const saleCount = db
      .prepare(
        `
        SELECT COUNT(*)
          AS count

        FROM sales
        `,
      )
      .get() as {
      count: number;
    };

    expect(saleCount.count).toBe(0);

    expect(() =>
      createSale({
        ...input,

        credit_limit_override_approved_by: 999999,
      }),
    ).toThrow('موافقة تجاوز الحد الائتماني غير صالحة');

    const result = createSale({
      ...input,

      /*
       * Seeded admin.
       */
      credit_limit_override_approved_by: 1,
    });

    expect(result.saleId).toBeGreaterThan(0);

    expect(result.credit_limit_at_sale).toBe(100);

    expect(result.customer_balance_before).toBe(0);

    expect(result.credit_limit_override_approved_by).toBe(1);

    expect(getCustomerBalance(customerId)).toBe(150);

    const sale = db
      .prepare(
        `
        SELECT
          credit_limit_at_sale,

          customer_balance_before,

          credit_limit_override_approved_by

        FROM sales

        WHERE id = ?
        `,
      )
      .get(result.saleId) as any;

    expect(Number(sale.credit_limit_at_sale)).toBe(100);

    expect(Number(sale.customer_balance_before)).toBe(0);

    expect(Number(sale.credit_limit_override_approved_by)).toBe(1);
  });

  it('snapshots customer credit terms into sale due date', () => {
    const db = getDb();

    const variant = seedProduct();

    const customerId = createTestCustomer();

    db.prepare(
      `
      UPDATE customers

      SET credit_days = 30

      WHERE id = ?
      `,
    ).run(customerId);

    const sale = createSale({
      user_id: 1,

      customer_id: customerId,

      sub_total: 150,

      discount_value: 0,

      grand_total: 150,

      change_amount: 0,

      payment_method: 'cash',

      paid: 0,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 1,

          unit_price: 150,
        },
      ],
    });

    const saved = db
      .prepare(
        `
        SELECT
          business_date,
          due_date

        FROM sales

        WHERE id = ?
        `,
      )
      .get(sale.saleId) as {
      business_date: string;
      due_date: string | null;
    };

    const expected = db
      .prepare(
        `
        SELECT
          date(
            ?,
            '+30 days'
          ) AS due_date
        `,
      )
      .get(saved.business_date) as {
      due_date: string;
    };

    expect(saved.due_date).toBe(expected.due_date);

    expect(sale.due_date).toBe(expected.due_date);

    /*
     * تغيير Terms العميل بعد
     * إنشاء الفاتورة لا يغير
     * الفاتورة القديمة.
     */
    db.prepare(
      `
      UPDATE customers

      SET credit_days = 5

      WHERE id = ?
      `,
    ).run(customerId);

    const edited = updateSaleInvoice({
      sale_id: sale.saleId,

      actor_id: 1,

      reason: 'Verify due date snapshot',

      customer_id: customerId,

      sub_total: 150,

      discount_value: 0,

      grand_total: 150,

      change_amount: 0,

      payment_method: 'cash',

      paid: 0,

      remaining_amount: 150,

      payment_status: 'unpaid',

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 1,

          unit_price: 150,
        },
      ],
    });

    expect(edited.due_date).toBe(expected.due_date);

    const afterEdit = db
      .prepare(
        `
        SELECT due_date

        FROM sales

        WHERE id = ?
        `,
      )
      .get(sale.saleId) as {
      due_date: string | null;
    };

    expect(afterEdit.due_date).toBe(expected.due_date);
  });

  it('keeps product discount as metadata and never subtracts it twice', () => {
    createProduct({
      name: 'Product Discount Regression',
      category_id: null,
      image_path: null,
      description: null,

      variants: [
        {
          barcode: 'PD-190-150',
          size: 'M',
          color: 'Black',
          buy_price: 100,

          sell_price: 190,
          discount_price: 150,

          min_stock: 1,
          opening_qty: 10,
        },
      ],
    });

    const variant = getVariantByBarcode('PD-190-150') as any;

    expect(Number(variant.original_sell_price)).toBe(190);
    expect(Number(variant.sell_price)).toBe(150);

    const sale = createSale({
      user_id: 1,

      customer_id: null,

      sub_total: 300,

      discount_value: 0,

      grand_total: 300,

      change_amount: 0,

      payment_method: 'store_cash',

      paid: 300,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 2,

          unit_price: 150,

          list_unit_price: 190,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    expect(Number(receipt.sale.sub_total)).toBe(300);

    expect(Number(receipt.sale.list_sub_total)).toBe(380);

    expect(Number(receipt.sale.product_discount_value)).toBe(80);

    /*
     * أهم Assertion:
     * خصم المنتج لا يتخصم مرة ثانية.
     */
    expect(Number(receipt.sale.grand_total)).toBe(300);

    expect(Number(receipt.items[0].unit_price)).toBe(150);

    expect(Number(receipt.items[0].list_unit_price)).toBe(190);

    expect(Number(receipt.items[0].line_total)).toBe(300);

    const listed = listSales({
      search: `#${sale.saleId}`,

      limit: 50,
      offset: 0,
    }) as any;

    expect(listed.rows).toHaveLength(1);

    expect(Number(listed.rows[0].list_sub_total)).toBe(380);

    expect(Number(listed.rows[0].product_discount_value)).toBe(80);

    expect(Number(listed.rows[0].grand_total)).toBe(300);
  });

  it('returns the correct product discount share on a partial return', () => {
    createProduct({
      name: 'Product Discount Return Regression',
      category_id: null,
      image_path: null,
      description: null,

      variants: [
        {
          barcode: 'PD-RETURN',

          size: 'L',
          color: 'Blue',

          buy_price: 100,

          sell_price: 190,
          discount_price: 150,

          min_stock: 1,
          opening_qty: 10,
        },
      ],
    });

    const variant = getVariantByBarcode('PD-RETURN') as any;

    const sale = createSale({
      user_id: 1,

      customer_id: null,

      sub_total: 300,

      discount_value: 0,

      grand_total: 300,

      change_amount: 0,

      payment_method: 'store_cash',

      paid: 300,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 2,

          unit_price: 150,

          list_unit_price: 190,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,

      user_id: 1,

      refund_payment_method: 'store_cash',

      items: [
        {
          sale_item_id: Number(receipt.items[0].id),

          variant_id: Number(variant.variant_id),

          quantity: 1,
        },
      ],
    });

    expect(Number(saleReturn.return_value)).toBe(150);

    const db = getDb();

    const returnRow = db
      .prepare(
        `
        SELECT
          sub_total,
          list_sub_total,
          product_discount_value,
          refund_amount

        FROM sale_returns

        WHERE id = ?
        `,
      )
      .get(saleReturn.returnId) as any;

    expect(Number(returnRow.sub_total)).toBe(150);

    expect(Number(returnRow.list_sub_total)).toBe(190);

    expect(Number(returnRow.product_discount_value)).toBe(40);

    expect(Number(returnRow.refund_amount)).toBe(150);

    const returnItem = db
      .prepare(
        `
        SELECT
          unit_price,
          list_unit_price,
          product_discount_value,
          line_total

        FROM sale_return_items

        WHERE return_id = ?

        LIMIT 1
        `,
      )
      .get(saleReturn.returnId) as any;

    expect(Number(returnItem.unit_price)).toBe(150);

    expect(Number(returnItem.list_unit_price)).toBe(190);

    expect(Number(returnItem.product_discount_value)).toBe(40);

    expect(Number(returnItem.line_total)).toBe(150);
  });

  it('filters returns by the shift opening business date across midnight', () => {
    const variant = seedProduct();

    const db = getDb();

    const shift = getOpenCashShift();

    expect(shift).toBeTruthy();

    db.prepare(
      `
      UPDATE cash_shifts

      SET
        opened_at = '2026-10-06 20:00:00',
        business_date = '2026-10-06'

      WHERE id = ?
      `,
    ).run(shift!.id);

    const sale = createSale({
      user_id: 1,

      customer_id: null,

      sub_total: 150,

      discount_value: 0,

      grand_total: 150,

      change_amount: 0,

      payment_method: 'store_cash',

      paid: 150,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 1,

          unit_price: 150,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,

      user_id: 1,

      refund_payment_method: 'store_cash',

      items: [
        {
          sale_item_id: Number(receipt.items[0].id),

          variant_id: Number(variant.variant_id),

          quantity: 1,
        },
      ],
    });

    /*
     * المرتجع حصل بعد منتصف الليل،
     * لكن تابع لشفت بدأ يوم 6.
     */
    db.prepare(
      `
      UPDATE sale_returns

      SET created_at = '2026-10-07 01:00:00'

      WHERE id = ?
      `,
    ).run(saleReturn.returnId);

    const shiftDay = listSaleReturns({
      date_from: '2026-10-06',
      date_to: '2026-10-06',
    });

    expect(shiftDay.total).toBe(1);

    expect(Number(shiftDay.rows[0].id)).toBe(saleReturn.returnId);

    const calendarDay = listSaleReturns({
      date_from: '2026-10-07',
      date_to: '2026-10-07',
    });

    expect(calendarDay.total).toBe(0);
  });

  it('restores the exact cent cost snapshot when cancelling a multi-unit sale', () => {
    const db = getDb();

    createProduct({
      name: 'Cent Sale Cancel Product',
      category_id: null,
      image_path: null,
      description: null,

      variants: [
        {
          barcode: 'SALE-CENT-CANCEL',
          size: 'M',
          color: 'Black',

          buy_price: 16.667,
          sell_price: 200,

          min_stock: 1,
          opening_qty: 0,
        },
      ],
    });

    const variant = getVariantByBarcode('SALE-CENT-CANCEL') as
      SaleVariantTestRow | undefined;

    if (!variant) {
      throw new Error('Failed to seed cent cancel product');
    }

    receiveStockAtCost(db, {
      variant_id: variant.variant_id,

      quantity: 12,

      unit_cost: 16.667,

      cost_value: 200,

      reference_type: 'test_purchase',

      created_by: 1,
    });

    const sale = createSale({
      user_id: 1,

      customer_id: null,

      sub_total: 1400,
      discount_value: 0,
      grand_total: 1400,

      change_amount: 0,

      payment_method: 'cash',

      paid: 1400,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 7,

          unit_price: 200,
        },
      ],
    });

    let state = getInventoryCostState(db, variant.variant_id);

    expect(state.stock).toBe(5);

    expect(state.inventory_value).toBe(83.33);

    const saleItem = db
      .prepare(
        `
        SELECT cost_value

        FROM sale_items

        WHERE sale_id = ?

        ORDER BY id ASC

        LIMIT 1
        `,
      )
      .get(sale.saleId) as {
      cost_value: number;
    };

    expect(Number(saleItem.cost_value)).toBe(116.67);

    cancelSaleInvoice({
      sale_id: sale.saleId,

      actor_id: 1,

      reason: 'Verify exact cent cost restoration',
    });

    state = getInventoryCostState(db, variant.variant_id);

    expect(state.stock).toBe(12);

    expect(state.inventory_value).toBe(200);
  });

  it('restores the exact old cost before recalculating an edited sale', () => {
    const db = getDb();

    createProduct({
      name: 'Cent Sale Edit Product',
      category_id: null,
      image_path: null,
      description: null,

      variants: [
        {
          barcode: 'SALE-CENT-EDIT',
          size: 'L',
          color: 'Blue',

          buy_price: 16.667,
          sell_price: 200,

          min_stock: 1,
          opening_qty: 0,
        },
      ],
    });

    const variant = getVariantByBarcode('SALE-CENT-EDIT') as
      SaleVariantTestRow | undefined;

    if (!variant) {
      throw new Error('Failed to seed cent edit product');
    }

    receiveStockAtCost(db, {
      variant_id: variant.variant_id,

      quantity: 12,

      unit_cost: 16.667,

      cost_value: 200,

      reference_type: 'test_purchase',

      created_by: 1,
    });

    const sale = createSale({
      user_id: 1,

      customer_id: null,

      sub_total: 1400,
      discount_value: 0,
      grand_total: 1400,

      change_amount: 0,

      payment_method: 'cash',

      paid: 1400,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 7,

          unit_price: 200,
        },
      ],
    });

    updateSaleInvoice({
      sale_id: sale.saleId,

      actor_id: 1,

      customer_id: null,

      sub_total: 1200,
      discount_value: 0,
      grand_total: 1200,

      change_amount: 0,

      payment_method: 'cash',

      paid: 1200,

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 6,

          unit_price: 200,
        },
      ],
    });

    const state = getInventoryCostState(db, variant.variant_id);

    expect(state.stock).toBe(6);

    /*
     * 12 قطعة = 200
     * بعد تعديل البيع إلى 6 قطع:
     * المتبقي = 100 بالضبط.
     */
    expect(state.inventory_value).toBe(100);

    const editedSaleItem = db
      .prepare(
        `
        SELECT
          quantity,
          cost_value

        FROM sale_items

        WHERE sale_id = ?

        ORDER BY id ASC

        LIMIT 1
        `,
      )
      .get(sale.saleId) as {
      quantity: number;
      cost_value: number;
    };

    expect(Number(editedSaleItem.quantity)).toBe(6);

    expect(Number(editedSaleItem.cost_value)).toBe(100);
  });

  it('attributes a no-cash cancellation of an unpaid previous-shift sale to the current shift', () => {
    const db = getDb();

    const variant = seedProduct();

    const customerId = createTestCustomer();

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      paid: 0,
      remaining_amount: 150,
      payment_status: 'unpaid',

      change_amount: 0,
      payment_method: 'owner_bank',

      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    const originalShift = getOpenCashShift();

    expect(originalShift).toBeTruthy();

    expect(sale.shift_id).toBe(originalShift!.id);

    closeCashShift({
      shift_id: originalShift!.id,
      closing_counted_amount: 0,
      left_for_next_shift: 0,
      closed_by: 1,
    });

    const currentShift = openCashShift({
      opening_counted_amount: 0,
      opened_by: 1,
    });

    const cancelled = cancelSaleInvoice({
      sale_id: sale.saleId,
      actor_id: 1,
      reason: 'Cancel unpaid sale in next shift',
    });

    expect(cancelled.refunded_amount).toBe(0);

    expect(cancelled.cancelled_shift_id).toBe(currentShift.id);

    const row = db
      .prepare(
        `
      SELECT
        shift_id,
        cancelled_shift_id
      FROM sales
      WHERE id = ?
      `,
      )
      .get(sale.saleId) as any;

    expect(Number(row.shift_id)).toBe(originalShift!.id);

    expect(Number(row.cancelled_shift_id)).toBe(currentShift.id);

    const refundMovement = db
      .prepare(
        `
      SELECT id
      FROM cash_movements
      WHERE reference_type = 'sale_cancel'
        AND reference_id = ?
      LIMIT 1
      `,
      )
      .get(sale.saleId);

    expect(refundMovement).toBeUndefined();
  });

  it('attributes debt-only return creation and cancellation to their actual shifts', () => {
    const db = getDb();

    const variant = seedProduct();

    const customerId = createTestCustomer();

    const sale = createSale({
      user_id: 1,
      customer_id: customerId,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      paid: 0,
      remaining_amount: 150,
      payment_status: 'unpaid',

      change_amount: 0,
      payment_method: 'owner_bank',

      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    const originalShift = getOpenCashShift();

    expect(originalShift).toBeTruthy();

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,

      refund_payment_method: 'owner_bank',

      reason: 'Debt-only return',

      items: [
        {
          sale_item_id: receipt.items[0].id,
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(saleReturn.refundAmount).toBe(0);

    expect(saleReturn.debt_reduction_amount).toBe(150);

    expect(saleReturn.shift_id).toBe(originalShift!.id);

    /*
     * صورة تاريخ الشفت الأول قبل إغلاقه.
     */
    const originalBefore = getCashShiftDetails(originalShift!.id);

    expect(originalBefore.sales_summary.net_sales).toBe(0);

    expect(originalBefore.operations_summary.returns_count).toBe(1);

    expect(originalBefore.operations_summary.returns_debt_reduction).toBe(150);

    const stockBeforeCancellation = getStockByBarcode(variant.barcode);

    closeCashShift({
      shift_id: originalShift!.id,
      closing_counted_amount: 0,
      left_for_next_shift: 0,
      closed_by: 1,
    });

    const cashier = createUser(
      'Debt Return Cashier',
      'debt_return_cashier',
      'Cashier1234',
      'cashier',
    );

    const currentShift = openCashShift({
      opening_counted_amount: 0,
      opened_by: cashier.id,
    });

    /*
     * الكاشير ممنوع يلغي مرتجع
     * تابع للشفت السابق.
     */
    expect(() =>
      cancelSaleReturn({
        return_id: saleReturn.returnId,
        actor_id: cashier.id,
        reason: 'Cashier cross-shift cancellation attempt',
      }),
    ).toThrow('لا يمكن إلغاء المرتجع إلا داخل نفس الشفت الذي تم فيه');

    expect(currentShift.id).not.toBe(originalShift!.id);

    const cancelled = cancelSaleReturn({
      return_id: saleReturn.returnId,
      actor_id: 1,
      reason: 'Admin debt-only cancellation in next shift',
    });

    expect(cancelled.cancelled_shift_id).toBe(currentShift.id);

    const row = db
      .prepare(
        `
      SELECT
        shift_id,
        cancelled_shift_id,
        cancelled_at
      FROM sale_returns
      WHERE id = ?
      `,
      )
      .get(saleReturn.returnId) as any;

    expect(Number(row.shift_id)).toBe(originalShift!.id);
    expect(Number(row.cancelled_shift_id)).toBe(currentShift.id);
    expect(row.cancelled_at).toBeTruthy();

    /*
     * مفيش رد نقدي أصلًا،
     * لذلك لا توجد Cash Movement للعكس.
     */
    const reverseMovement = db
      .prepare(
        `
      SELECT id
      FROM cash_movements
      WHERE reference_type = 'sale_return_cancel'
        AND reference_id = ?
      LIMIT 1
      `,
      )
      .get(saleReturn.returnId);

    expect(reverseMovement).toBeUndefined();

    /*
     * الشفت القديم لازم يحتفظ
     * بنفس الأرقام التاريخية.
     */
    const originalAfter = getCashShiftDetails(originalShift!.id);

    expect(originalAfter.sales_summary.net_sales).toBe(
      originalBefore.sales_summary.net_sales,
    );

    expect(originalAfter.operations_summary.returns_count).toBe(1);

    expect(originalAfter.operations_summary.returns_debt_reduction).toBe(150);

    expect(originalAfter.preview.expected_closing_amount).toBe(
      originalBefore.preview.expected_closing_amount,
    );

    /*
     * الشفت الجديد لازم يعرف إن فيه
     * إلغاء مرتجع قديم حصل أثناءه.
     */
    const currentDetails = getCashShiftDetails(currentShift.id);

    expect(currentDetails.operations_summary.cancelled_returns_count).toBe(1);

    /*
     * إلغاء المرتجع يعيد 150 جنيه
     * إلى صافي المبيعات، وليس الدرج.
     */
    expect(currentDetails.sales_summary.net_sales).toBe(150);

    /*
     * شاشة الكاشير لازم تطابق
     * صافي مبيعات تفاصيل الشفت.
     */
    const cashierDashboard = getCashierDashboardSummary({
      user_id: cashier.id,
    });

    expect(cashierDashboard.sales.net_sales).toBe(150);

    expect(cashierDashboard.sales.cancelled_returns_count).toBe(1);

    /*
     * مديونية العميل ترجع 150 جنيه.
     */
    const customer = db
      .prepare('SELECT balance FROM customers WHERE id = ?')
      .get(customerId) as { balance: number };

    expect(Number(customer.balance)).toBe(150);

    /*
     * المخزون يرجع لحالة ما بعد البيع.
     */
    expect(getStockByBarcode(variant.barcode)).toBe(
      stockBeforeCancellation - 1,
    );

    /*
     * لا توجد أي حركة نقدية على الشفت
     * بسبب إلغاء المرتجع الآجل.
     */
    const cashRows = db
      .prepare(
        `
        SELECT COUNT(*) AS count
        FROM cash_movements
        WHERE shift_id = ?
          AND reference_type = 'sale_return_cancel'
        `,
      )
      .get(currentShift.id) as { count: number };

    expect(Number(cashRows.count)).toBe(0);

    expect(cashierDashboard.sales.cross_shift_cancelled_returns_total).toBe(
      150,
    );

    expect(
      cashierDashboard.sales.cross_shift_cancelled_returns_debt_restored,
    ).toBe(150);

    expect(cashierDashboard.sales.paid_sales_total).toBe(0);

    expect(cashierDashboard.sales.outstanding_debt_total).toBe(0);
  });

  it('reconciles mixed cash and debt return cancellation across shifts', () => {
    const db = getDb();
    const variant = seedProduct();
    const customerId = createTestCustomer();
    const shift1 = getOpenCashShift()!;

    // بيع 450: تحصيل 300 ومديونية 150
    const sale = createSale({
      user_id: 1,
      customer_id: customerId,
      sub_total: 450,
      discount_value: 0,
      grand_total: 450,
      paid: 300,
      remaining_amount: 150,
      payment_status: 'partial',
      change_amount: 0,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 3,
          unit_price: 150,
        },
      ],
    });

    expect(getCustomerBalance(customerId)).toBe(150);

    const receipt = getSaleReceipt(sale.saleId) as any;

    // مرتجع قطعتين بقيمة 300
    const returned = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      refund_payment_method: 'store_cash',
      items: [
        {
          sale_item_id: Number(receipt.items[0].id),
          variant_id: variant.variant_id,
          quantity: 2,
        },
      ],
    });

    expect(returned.return_value).toBe(300);
    expect(returned.refundAmount).toBe(150);
    expect(returned.debt_reduction_amount).toBe(150);
    expect(returned.shift_id).toBe(shift1.id);

    expect(getCustomerBalance(customerId)).toBe(0);

    const originalBefore = getCashShiftDetails(shift1.id);

    expect(originalBefore.sales_summary.net_sales).toBe(150);
    expect(originalBefore.operations_summary.returns_total).toBe(300);
    expect(originalBefore.operations_summary.returns_cash_refund).toBe(150);
    expect(originalBefore.operations_summary.returns_debt_reduction).toBe(150);

    const stockAfterReturn = getStockByBarcode(variant.barcode);

    const closingAmount = Number(
      originalBefore.preview.expected_closing_amount,
    );

    closeCashShift({
      shift_id: shift1.id,
      closing_counted_amount: closingAmount,
      left_for_next_shift: closingAmount,
      closed_by: 1,
    });

    const cashier = createUser(
      'Mixed Return Cashier',
      'mixed_return_cashier',
      'Cashier1234',
      'cashier',
    );

    const shift2 = openCashShift({
      opening_counted_amount: closingAmount,
      opened_by: cashier.id,
    });

    const currentBefore = getCashShiftDetails(shift2.id);

    // لا يُسمح للكاشير بإلغاء مرتجع الشفت القديم
    expect(() =>
      cancelSaleReturn({
        return_id: returned.returnId,
        actor_id: cashier.id,
      }),
    ).toThrow('لا يمكن إلغاء المرتجع إلا داخل نفس الشفت الذي تم فيه');

    // الأدمن يلغي المرتجع داخل الشفت الجديد
    const cancelled = cancelSaleReturn({
      return_id: returned.returnId,
      actor_id: 1,
      reason: 'Mixed return cancellation across shifts',
    });

    expect(cancelled.ok).toBe(true);
    expect(cancelled.cancelled_shift_id).toBe(shift2.id);
    expect(cancelled.cash_restored).toBe(150);
    expect(cancelled.debt_restored).toBe(150);

    // الشفت القديم لا يتغير
    const originalAfter = getCashShiftDetails(shift1.id);

    expect(originalAfter.sales_summary.net_sales).toBe(
      originalBefore.sales_summary.net_sales,
    );

    expect(originalAfter.operations_summary.returns_total).toBe(300);
    expect(originalAfter.operations_summary.returns_cash_refund).toBe(150);
    expect(originalAfter.operations_summary.returns_debt_reduction).toBe(150);

    expect(originalAfter.preview.expected_closing_amount).toBe(
      originalBefore.preview.expected_closing_amount,
    );

    // الشفت الجديد يتحمل عكس المرتجع
    const currentAfter = getCashShiftDetails(shift2.id);

    expect(currentAfter.sales_summary.net_sales).toBe(300);
    expect(currentAfter.operations_summary.cancelled_returns_count).toBe(1);

    // حركة عكس نقدية واحدة فقط بقيمة 150
    const movements = db
      .prepare(
        `
    SELECT shift_id, direction, amount, payment_method
    FROM cash_movements
    WHERE reference_type = 'sale_return_cancel'
      AND reference_id = ?
      AND cancelled_at IS NULL
  `,
      )
      .all(returned.returnId) as Array<{
      shift_id: number | null;
      direction: string;
      amount: number;
      payment_method: string;
    }>;

    expect(movements).toHaveLength(1);
    expect(movements[0].shift_id).toBe(shift2.id);
    expect(movements[0].direction).toBe('in');
    expect(movements[0].amount).toBe(150);
    expect(movements[0].payment_method).toBe('store_cash');

    expect(currentAfter.preview.expected_closing_amount).toBe(
      Number(currentBefore.preview.expected_closing_amount) + 150,
    );

    // المديونية رجعت بدون حركة نقدية إضافية
    expect(getCustomerBalance(customerId)).toBe(150);

    const saleRow = db
      .prepare('SELECT remaining_amount FROM sales WHERE id = ?')
      .get(sale.saleId) as { remaining_amount: number };

    expect(Number(saleRow.remaining_amount)).toBe(150);

    // المخزون عاد لحالته بعد البيع
    expect(getStockByBarcode(variant.barcode)).toBe(stockAfterReturn - 2);

    // لوحة الكاشير متوافقة مع صافي الشفت الجديد
    const dashboard = getCashierDashboardSummary({
      user_id: cashier.id,
    });

    expect(dashboard.sales.net_sales).toBe(300);
    expect(dashboard.sales.cross_shift_cancelled_returns_total).toBe(300);
    expect(dashboard.sales.cross_shift_cancelled_returns_debt_restored).toBe(
      150,
    );

    // إجمالي صافي الشفتين يساوي البيع الأصلي
    expect(
      originalAfter.sales_summary.net_sales +
        currentAfter.sales_summary.net_sales,
    ).toBe(450);
  });

  it('allows admin debt-only return on store_cash without an open shift', () => {
    const db = getDb();

    const variant = seedProduct();
    const customerId = createTestCustomer();
    const shift = getOpenCashShift()!;

    // فاتورة آجل 150 جنيه بدون تحصيل نقدي.
    const sale = createSale({
      user_id: 1,
      customer_id: customerId,
      sub_total: 150,
      discount_value: 0,
      grand_total: 150,
      paid: 0,
      remaining_amount: 150,
      payment_status: 'unpaid',
      change_amount: 0,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    expect(getCustomerBalance(customerId)).toBe(150);

    const originalBefore = getCashShiftDetails(shift.id);

    // نقفل الشيفت بدون فتح شيفت جديد.
    closeCashShift({
      shift_id: shift.id,
      closing_counted_amount: 0,
      left_for_next_shift: 0,
      closed_by: 1,
    });

    expect(getOpenCashShift()).toBeNull();

    const movementsBefore = getCashMovementCount();

    // المرتجع يخفض المديونية فقط.
    // اختيار store_cash لا يعني وجود حركة نقدية.
    const returned = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      refund_payment_method: 'store_cash',
      reason: 'Debt-only return without shift',
      items: [
        {
          sale_item_id: Number(receipt.items[0].id),
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(returned.return_value).toBe(150);
    expect(returned.debt_reduction_amount).toBe(150);
    expect(returned.refundAmount).toBe(0);

    // العملية تمت خارج الشيفت.
    expect(returned.shift_id).toBeNull();

    // مديونية العميل اتخفضت.
    expect(getCustomerBalance(customerId)).toBe(0);

    // بدون أي حركة على حسابات النقدية.
    expect(getCashMovementCount()).toBe(movementsBefore);

    const cashRows = db
      .prepare(
        `
    SELECT COUNT(*) AS count
    FROM cash_movements
    WHERE reference_type = 'sale_return'
      AND reference_id = ?
  `,
      )
      .get(returned.returnId) as { count: number };

    expect(cashRows.count).toBe(0);

    // الشيفت القديم يفضل بتاريخه الأصلي.
    const originalAfter = getCashShiftDetails(shift.id);

    expect(originalAfter.sales_summary.net_sales).toBe(
      originalBefore.sales_summary.net_sales,
    );

    expect(originalAfter.preview.expected_closing_amount).toBe(
      originalBefore.preview.expected_closing_amount,
    );
  });

  it('allows admin to create a non-drawer return without an open shift', () => {
    const db = getDb();

    const variant = seedProduct();

    /*
     * المستخدم رقم 1 هو Admin الاختبارات.
     */
    const admin = db
      .prepare(
        `
      SELECT
        id,
        role
      FROM users
      WHERE id = 1
      LIMIT 1
      `,
      )
      .get() as {
      id: number;
      role: string;
    };

    expect(admin.role).toBe('admin');

    /*
     * ننشئ فاتورة مدفوعة من البنك
     * أثناء الشفت الأول.
     */
    const sale = createSale({
      user_id: admin.id,

      customer_id: null,

      sub_total: 150,
      discount_value: 0,
      grand_total: 150,

      paid: 150,
      remaining_amount: 0,
      payment_status: 'paid',

      change_amount: 0,

      payment_method: 'owner_bank',

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 1,

          unit_price: 150,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    const originalShift = getOpenCashShift();

    expect(originalShift).toBeTruthy();

    /*
     * نقفل الشفت ولا نفتح شفت جديد.
     */
    closeCashShift({
      shift_id: originalShift!.id,

      closing_counted_amount: 0,

      left_for_next_shift: 0,

      closed_by: admin.id,
    });

    expect(getOpenCashShift()).toBeNull();

    /*
     * الأدمن يعمل المرتجع من البنك.
     *
     * مفيش Store Cash،
     * لذلك لا يحتاج شفت.
     */
    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,

      user_id: admin.id,

      refund_payment_method: 'owner_bank',

      reason: 'Admin bank return without shift',

      items: [
        {
          sale_item_id: Number(receipt.items[0].id),

          variant_id: variant.variant_id,

          quantity: 1,
        },
      ],
    });

    expect(saleReturn.return_value).toBe(150);

    expect(saleReturn.refundAmount).toBe(150);

    /*
     * خارج أي شفت.
     */
    expect(saleReturn.shift_id).toBeNull();

    const returnRow = db
      .prepare(
        `
      SELECT
        shift_id,
        payment_method,
        refund_amount,
        cash_refund_amount
      FROM sale_returns
      WHERE id = ?
      `,
      )
      .get(saleReturn.returnId) as any;

    expect(returnRow.shift_id).toBeNull();

    expect(returnRow.payment_method).toBe('owner_bank');

    expect(Number(returnRow.refund_amount)).toBe(150);

    expect(Number(returnRow.cash_refund_amount)).toBe(150);

    /*
     * حركة البنك نفسها أيضًا خارج الشفت.
     */
    const refundMovement = db
      .prepare(
        `
      SELECT
        shift_id,
        payment_method,
        direction,
        amount
      FROM cash_movements
      WHERE reference_type = 'sale_return'
        AND reference_id = ?
      LIMIT 1
      `,
      )
      .get(saleReturn.returnId) as any;

    expect(refundMovement).toBeTruthy();

    expect(refundMovement.shift_id).toBeNull();

    expect(refundMovement.payment_method).toBe('owner_bank');

    expect(refundMovement.direction).toBe('out');

    expect(Number(refundMovement.amount)).toBe(150);
  });

  it('blocks cashier from cancelling a sale from a previous shift', () => {
    const db = getDb();

    const initialShift = getOpenCashShift()!;

    closeCashShift({
      shift_id: initialShift.id,
      closing_counted_amount: 0,
      left_for_next_shift: 0,
      closed_by: 1,
    });

    db.prepare(
      `
    INSERT OR IGNORE INTO users (
      id,
      name,
      username,
      password,
      role,
      is_active
    )
    VALUES (?, ?, ?, ?, 'cashier', 1)
    `,
    ).run(2, 'Sales Cashier', 'sales_cashier', 'test-password');

    const shift1 = openCashShift({
      opening_counted_amount: 0,
      opened_by: 2,
    });

    const variant = seedProduct();

    const sale = createSale({
      user_id: 2,
      customer_id: null,
      sub_total: 150,
      discount_value: 0,
      grand_total: 150,
      paid: 150,
      change_amount: 0,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    expect(sale.shift_id).toBe(shift1.id);

    closeCashShift({
      shift_id: shift1.id,
      closing_counted_amount: 150,
      left_for_next_shift: 150,
      closed_by: 2,
    });

    const shift2 = openCashShift({
      opening_counted_amount: 150,
      opened_by: 2,
    });

    expect(shift2.id).not.toBe(shift1.id);

    expect(() =>
      cancelSaleInvoice({
        sale_id: sale.saleId,
        actor_id: 2,
        reason: 'Cashier cross-shift cancellation',
      }),
    ).toThrow('لا يمكن إلغاء الفاتورة إلا داخل نفس الشفت الذي تم البيع فيه');

    const row = db
      .prepare(
        `
      SELECT
        cancelled_at,
        cancelled_shift_id
      FROM sales
      WHERE id = ?
      `,
      )
      .get(sale.saleId) as any;

    expect(row.cancelled_at).toBeNull();
    expect(row.cancelled_shift_id).toBeNull();
  });

  it('blocks cashier from cancelling a return from a previous shift', () => {
    const db = getDb();

    const initialShift = getOpenCashShift()!;

    closeCashShift({
      shift_id: initialShift.id,
      closing_counted_amount: 0,
      left_for_next_shift: 0,
      closed_by: 1,
    });

    db.prepare(
      `
    INSERT OR IGNORE INTO users (
      id,
      name,
      username,
      password,
      role,
      is_active
    )
    VALUES (?, ?, ?, ?, 'cashier', 1)
    `,
    ).run(2, 'Return Cashier', 'return_cashier', 'test-password');

    const shift1 = openCashShift({
      opening_counted_amount: 0,
      opened_by: 2,
    });

    const variant = seedProduct();

    const sale = createSale({
      user_id: 2,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      paid: 300,
      change_amount: 0,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    const receipt = getSaleReceipt(sale.saleId) as any;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 2,
      refund_payment_method: 'store_cash',
      items: [
        {
          sale_item_id: Number(receipt.items[0].id),
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expect(saleReturn.shift_id).toBe(shift1.id);

    closeCashShift({
      shift_id: shift1.id,
      closing_counted_amount: 150,
      left_for_next_shift: 150,
      closed_by: 2,
    });

    const shift2 = openCashShift({
      opening_counted_amount: 150,
      opened_by: 2,
    });

    expect(shift2.id).not.toBe(shift1.id);

    expect(() =>
      cancelSaleReturn({
        return_id: saleReturn.returnId,
        actor_id: 2,
        reason: 'Cashier cross-shift return cancellation',
      }),
    ).toThrow('لا يمكن إلغاء المرتجع إلا داخل نفس الشفت الذي تم فيه');

    const row = db
      .prepare(
        `
      SELECT
        cancelled_at,
        cancelled_shift_id
      FROM sale_returns
      WHERE id = ?
      `,
      )
      .get(saleReturn.returnId) as any;

    expect(row.cancelled_at).toBeNull();
    expect(row.cancelled_shift_id).toBeNull();
  });
});
