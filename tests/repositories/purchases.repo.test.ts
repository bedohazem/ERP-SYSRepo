import { beforeEach, describe, expect, it } from 'vitest';
import { calculatePurchaseReturnLineValue } from '../../src/shared/purchase-return-financials';
import {
  closeDb,
  getDb,
  resetDatabaseData,
  repairLegacySupplierCreditAllocations,
} from '../../src/main/database/db';
import {
  createProduct,
  getVariantByBarcode,
  updateVariant,
} from '../../src/main/database/repositories/product.repo';
import {
  createPurchaseInvoice,
  getPurchaseInvoice,
  recordSupplierPayment,
  cancelPurchaseInvoice,
  cancelSupplierPaymentBatch,
  getSupplierPaymentBatchAccess,
  updateSupplierPaymentBatch,
  listPurchaseInvoices,
  getSupplierStatement,
  createPurchaseReturn,
  cancelPurchaseReturn,
  updatePurchaseReturn,
  updatePurchaseInvoice,
  getPurchaseReturn,
} from '../../src/main/database/repositories/purchases.repo';
import { issueStockAtCost } from '../../src/main/database/inventory-cost';
import {
  closeCashShift,
  getOpenCashShift,
  openCashShift,
} from '../../src/main/database/repositories/cash-shifts.repo';

import {
  createSale,
  createSaleReturn,
  cancelSaleReturn,
  getSaleReceipt,
} from '../../src/main/database/repositories/sales.repo';

import {
  createSaleExchange,
  cancelSaleExchange,
  getSaleExchangeState,
} from '../../src/main/database/repositories/sales-exchange.repo';
import { getReportsSummary } from '../../src/main/database/repositories/reports.repo';
import { calculatePurchasePaymentPreview } from '../../src/shared/purchase-payment-preview';
import {
  hasUnsafeStoredPurchaseDiscount,
  UNSAFE_LEGACY_PURCHASE_MESSAGE,
} from '../../src/shared/purchase-legacy-guard';

type PurchaseVariantTestRow = {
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

function seedStoreCashBalance() {
  const db = getDb();

  db.prepare(
    `
    INSERT INTO cash_movements (
      type,
      amount,
      direction,
      payment_method,
      reference_id,
      reference_type,
      notes,
      created_by
    )
    VALUES (?, ?, ?, ?, NULL, ?, ?, NULL)
    `,
  ).run(
    'deposit',
    1000000,
    'in',
    'store_cash',
    'test_seed',
    'Test opening cash balance',
  );
}

function seedPurchaseProduct(openingQty = 0) {
  createProduct({
    name: 'Purchase Test Product',
    category_id: null,
    image_path: null,
    description: null,
    variants: [
      {
        barcode: 'PURCHASE001',
        size: 'M',
        color: 'Black',
        buy_price: 100,
        sell_price: 150,
        min_stock: 5,
        opening_qty: openingQty,
      },
    ],
  });

  const variant = getVariantByBarcode('PURCHASE001') as
    PurchaseVariantTestRow | undefined;

  if (!variant) {
    throw new Error('Failed to seed purchase test product variant');
  }

  return variant;
}

function createTestSupplier() {
  const db = getDb();

  const result = db
    .prepare(
      `
      INSERT INTO suppliers (name, phone, email, address, notes)
      VALUES (?, ?, ?, ?, ?)
      `,
    )
    .run('Test Supplier', '01111111111', null, null, null);

  return Number(result.lastInsertRowid);
}

function getSupplierBalance(supplierId: number) {
  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT balance
      FROM suppliers
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(supplierId) as { balance: number };

  return Number(row.balance || 0);
}

function expectSupplierAccountingInvariant(supplierId: number) {
  const db = getDb();

  const state = db
    .prepare(
      `
      SELECT
        IFNULL(
          (
            SELECT SUM(
              CASE
                WHEN
                  IFNULL(
                    pi.status,
                    'active'
                  ) != 'cancelled'

                  AND IFNULL(
                    pi.remaining_amount,
                    0
                  ) > 0.000000001

                THEN pi.remaining_amount

                ELSE 0
              END
            )

            FROM purchase_invoices pi

            WHERE pi.supplier_id = ?
          ),
          0
        ) AS open_debt,

        IFNULL(
          (
            SELECT SUM(
              MAX(
                0,

                IFNULL(
                  pr.credit_amount,
                  0
                )

                -

                IFNULL(
                  (
                    SELECT SUM(
                      sca.amount
                    )

                    FROM supplier_credit_allocations sca

                    WHERE
                      sca.return_id = pr.id

                      AND sca.cancelled_at
                        IS NULL
                  ),
                  0
                )
              )
            )

            FROM purchase_returns pr

            WHERE
              pr.supplier_id = ?

              AND pr.cancelled_at
                IS NULL
          ),
          0
        ) AS available_credit
      `,
    )
    .get(supplierId, supplierId) as {
    open_debt: number;
    available_credit: number;
  };

  const openDebt = Number(state.open_debt || 0);

  const accountCredit = db
    .prepare(
      `
      SELECT
        IFNULL(
          SUM(
            MAX(
              0,
              c.amount - IFNULL(
                (
                  SELECT SUM(a.amount)
                  FROM supplier_account_credit_allocations a
                  WHERE a.credit_id = c.id
                    AND a.cancelled_at IS NULL
                ),
                0
              )
            )
          ),
          0
        ) AS available_credit
      FROM supplier_account_credits c
      WHERE c.supplier_id = ?
        AND c.cancelled_at IS NULL
      `,
    )
    .get(supplierId) as {
    available_credit: number;
  };

  const availableCredit =
    Number(state.available_credit || 0) +
    Number(accountCredit.available_credit || 0);

  const expectedBalance = openDebt - availableCredit;

  expect(getSupplierBalance(supplierId)).toBeCloseTo(expectedBalance, 8);

  /*
   * سياسة النظام:
   * طالما فيه Credit متاح
   * ودين مفتوح، لازم تحصل
   * المقاصة فورًا.
   */
  expect(
    Math.min(Math.max(0, openDebt), Math.max(0, availableCredit)),
  ).toBeCloseTo(0, 8);

  /*
   * ممنوع استخدام Credit
   * أكبر من قيمة المرتجع.
   */
  const overAllocated = db
    .prepare(
      `
      SELECT COUNT(*) AS count

      FROM (
        SELECT
          pr.id,

          IFNULL(
            pr.credit_amount,
            0
          ) AS credit_amount,

          IFNULL(
            SUM(
              CASE
                WHEN sca.cancelled_at
                  IS NULL

                THEN sca.amount

                ELSE 0
              END
            ),
            0
          ) AS allocated_amount

        FROM purchase_returns pr

        LEFT JOIN
          supplier_credit_allocations sca
          ON sca.return_id = pr.id

        WHERE
          pr.supplier_id = ?

          AND pr.cancelled_at
            IS NULL

        GROUP BY pr.id

        HAVING
          allocated_amount >
          credit_amount + 0.000000001
      )
      `,
    )
    .get(supplierId) as {
    count: number;
  };

  expect(Number(overAllocated.count || 0)).toBe(0);

  /*
   * ممنوع Allocation فعالة
   * يكون مصدرها مرتجع ملغي
   * أو هدفها فاتورة ملغاة.
   */
  const invalidAllocations = db
    .prepare(
      `
      SELECT COUNT(*) AS count

      FROM supplier_credit_allocations sca

      JOIN purchase_returns pr
        ON pr.id = sca.return_id

      JOIN purchase_invoices pi
        ON pi.id = sca.purchase_id

      WHERE
        sca.supplier_id = ?

        AND sca.cancelled_at
          IS NULL

        AND (
          pr.cancelled_at
            IS NOT NULL

          OR IFNULL(
            pi.status,
            'active'
          ) = 'cancelled'
        )
      `,
    )
    .get(supplierId) as {
    count: number;
  };

  expect(Number(invalidAllocations.count || 0)).toBe(0);

  const overAllocatedAccountCredits = db
    .prepare(
      `
      SELECT COUNT(*) AS count
      FROM (
        SELECT c.id
        FROM supplier_account_credits c
        LEFT JOIN supplier_account_credit_allocations a
          ON a.credit_id = c.id
          AND a.cancelled_at IS NULL
        WHERE c.supplier_id = ?
          AND c.cancelled_at IS NULL
        GROUP BY c.id
        HAVING IFNULL(SUM(a.amount), 0)
          > c.amount + 0.000000001
      )
      `,
    )
    .get(supplierId) as { count: number };

  expect(Number(overAllocatedAccountCredits.count || 0)).toBe(0);

  const invalidAccountAllocations = db
    .prepare(
      `
      SELECT COUNT(*) AS count
      FROM supplier_account_credit_allocations a
      JOIN supplier_account_credits c
        ON c.id = a.credit_id
      JOIN purchase_invoices pi
        ON pi.id = a.purchase_id
      WHERE c.supplier_id = ?
        AND a.cancelled_at IS NULL
        AND (
          c.cancelled_at IS NOT NULL
          OR IFNULL(pi.status, 'active') = 'cancelled'
          OR pi.supplier_id != c.supplier_id
        )
      `,
    )
    .get(supplierId) as { count: number };

  expect(Number(invalidAccountAllocations.count || 0)).toBe(0);

  /*
   * معادلة كل فاتورة فعالة:
   *
   * المسدد
   * + المتبقي
   * + الجزء الذي خفضه المرتجع
   * = إجمالي الفاتورة.
   */
  const invoices = db
    .prepare(
      `
      SELECT
        pi.id,
        pi.total_amount,
        pi.paid_amount,
        pi.remaining_amount,

        IFNULL(
          (
            SELECT SUM(
              pr.debt_reduction_amount
            )

            FROM purchase_returns pr

            WHERE
              pr.purchase_id = pi.id

              AND pr.cancelled_at
                IS NULL
          ),
          0
        ) AS returned_debt

      FROM purchase_invoices pi

      WHERE
        pi.supplier_id = ?

        AND IFNULL(
          pi.status,
          'active'
        ) != 'cancelled'
      `,
    )
    .all(supplierId) as any[];

  for (const invoice of invoices) {
    expect(
      Number(invoice.paid_amount || 0) +
        Number(invoice.remaining_amount || 0) +
        Number(invoice.returned_debt || 0),
    ).toBeCloseTo(Number(invoice.total_amount || 0), 8);
  }
}

function getSupplierTotalPurchased(supplierId: number) {
  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT total_purchased
      FROM suppliers
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(supplierId) as { total_purchased: number };

  return Number(row.total_purchased || 0);
}

function getVariantCostState(barcode: string) {
  const db = getDb();

  return db
    .prepare(
      `
      SELECT
        pv.buy_price,
        pv.average_cost,
        pv.inventory_value,

        IFNULL(
          SUM(
            CASE
              WHEN sm.type = 'in'
                THEN sm.quantity

              WHEN sm.type = 'out'
                THEN -sm.quantity

              ELSE 0
            END
          ),
          0
        ) AS stock

      FROM product_variants pv

      LEFT JOIN stock_movements sm
        ON sm.variant_id =
           pv.id

      WHERE pv.barcode = ?

      GROUP BY pv.id

      LIMIT 1
      `,
    )
    .get(barcode) as {
    buy_price: number;
    average_cost: number;
    inventory_value: number;
    stock: number;
  };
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

  return Number(row.total || 0);
}

function getStockByBarcode(barcode: string) {
  const variant = getVariantByBarcode(barcode) as
    PurchaseVariantTestRow | undefined;

  if (!variant) {
    throw new Error(`Variant not found for barcode: ${barcode}`);
  }

  return Number(variant.stock || 0);
}

function getSupplierPaymentsCount(supplierId: number) {
  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT COUNT(*) AS count
      FROM supplier_payments
      WHERE supplier_id = ?
      `,
    )
    .get(supplierId) as { count: number };

  return Number(row.count || 0);
}

describe('purchases repository', () => {
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
    openCashShift({
      opening_counted_amount: 0,
      opened_by: 1,
    });
    seedStoreCashBalance();
  }, 30_000);

  it('persists supplier pricing and reconciles stock, payable, and edits', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();
    const items = [
      {
        variant_id: variant.variant_id,
        quantity: 22,
        unit_cost: 1870 / 12,
        supplier_price: 1870,
        price_units: 12,
      },
    ];
    const input = {
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      discount_type: 'percent',
      discount_input: 25,
      items,
    };
    const result = createPurchaseInvoice(input);
    expect(result.total_amount).toBe(2571.25);
    const saved = getPurchaseInvoice(result.purchaseId) as any;
    expect(saved.items[0].supplier_price).toBe(1870);
    expect(saved.items[0].price_units).toBe(12);
    expect(Number(saved.items[0].unit_cost)).toBeCloseTo(1870 / 12, 10);
    expect(hasUnsafeStoredPurchaseDiscount(saved.purchase, saved.items)).toBe(
      false,
    );
    expect(getSupplierBalance(supplierId)).toBe(2571.25);
    expect(Number(getVariantCostState('PURCHASE001').inventory_value)).toBe(
      2571.25,
    );
    updatePurchaseInvoice({
      ...input,
      purchase_id: result.purchaseId,
      reason: 'Pricing persistence',
    });
    expect(getSupplierBalance(supplierId)).toBe(2571.25);
    expect(Number(getVariantCostState('PURCHASE001').inventory_value)).toBe(
      2571.25,
    );
    expect(getPurchaseInvoice(result.purchaseId).items[0].supplier_price).toBe(
      1870,
    );
    cancelPurchaseInvoice({
      purchase_id: result.purchaseId,
      actor_id: 1,
      reason: 'Pricing cancellation',
    });
    expect(getSupplierBalance(supplierId)).toBe(0);
    expect(Number(getVariantCostState('PURCHASE001').inventory_value)).toBe(0);
  });

  it('preserves purchase payable cents without settlement', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 45.5,
        },
      ],
    });

    expect(purchase.exact_total_amount).toBe(45.5);
    expect(purchase.total_amount).toBe(45.5);
    expect(purchase.rounding_adjustment).toBe(0);
    expect(purchase.remaining_amount).toBe(45.5);

    expect(getSupplierBalance(supplierId)).toBe(45.5);

    const state = getVariantCostState('PURCHASE001');

    expect(Number(state.buy_price)).toBe(45.5);
    expect(Number(state.average_cost)).toBe(45.5);
    expect(Number(state.inventory_value)).toBe(45.5);
  });

  it('preserves purchase payable below half a pound', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 45.49,
        },
      ],
    });

    expect(purchase.exact_total_amount).toBe(45.49);
    expect(purchase.total_amount).toBe(45.49);
    expect(purchase.rounding_adjustment).toBe(0);
    expect(purchase.remaining_amount).toBe(45.49);

    expect(getSupplierBalance(supplierId)).toBe(45.49);

    const state = getVariantCostState('PURCHASE001');

    expect(Number(state.inventory_value)).toBe(45.49);
  });

  it('preserves fractional purchase cost in inventory valuation', () => {
    createProduct({
      name: 'Fractional Cost Product',

      category_id: null,

      image_path: null,

      description: null,

      variants: [
        {
          barcode: 'PURCHASE-FRACTIONAL-COST',

          size: 'M',

          color: 'Black',

          buy_price: 20.5,

          sell_price: 100,

          min_stock: 1,

          opening_qty: 3,
        },
      ],
    });

    const state = getVariantCostState('PURCHASE-FRACTIONAL-COST');

    expect(Number(state.buy_price)).toBe(20.5);

    expect(Number(state.average_cost)).toBe(20.5);

    expect(Number(state.inventory_value)).toBe(61.5);

    expect(Number(state.stock)).toBe(3);
  });

  it('rejects missing supplier_id', () => {
    const variant = seedPurchaseProduct();

    expect(() =>
      createPurchaseInvoice({
        supplier_id: 0,
        paid_amount: 0,
        actor_id: 1,
        items: [
          {
            variant_id: variant.variant_id,
            quantity: 1,
            unit_cost: 100,
          },
        ],
      }),
    ).toThrow('اختار المورد');
  });

  it('rejects purchase without items', () => {
    const supplierId = createTestSupplier();

    expect(() =>
      createPurchaseInvoice({
        supplier_id: supplierId,
        paid_amount: 0,
        items: [],
      }),
    ).toThrow('لا توجد أصناف في فاتورة الشراء');
  });

  it('rejects missing supplier', () => {
    const variant = seedPurchaseProduct();

    expect(() =>
      createPurchaseInvoice({
        supplier_id: 999999,
        paid_amount: 0,
        items: [
          {
            variant_id: variant.variant_id,
            quantity: 1,
            unit_cost: 100,
          },
        ],
      }),
    ).toThrow('المورد غير موجود');
  });

  it('rejects invalid item quantity', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    expect(() =>
      createPurchaseInvoice({
        supplier_id: supplierId,
        paid_amount: 0,
        items: [
          {
            variant_id: variant.variant_id,
            quantity: 0,
            unit_cost: 100,
          },
        ],
      }),
    ).toThrow('كمية غير صحيحة');
  });

  it('rejects invalid unit cost', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    expect(() =>
      createPurchaseInvoice({
        supplier_id: supplierId,
        paid_amount: 0,
        items: [
          {
            variant_id: variant.variant_id,
            quantity: 1,
            unit_cost: 0,
          },
        ],
      }),
    ).toThrow('سعر شراء غير صحيح');
  });

  it('creates a fully paid purchase and increases stock', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    expect(getStockByBarcode('PURCHASE001')).toBe(0);

    const result = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 500,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    expect(result.purchaseId).toBeGreaterThan(0);
    expect(result.total_amount).toBe(500);
    expect(result.paid_amount).toBe(500);
    expect(result.remaining_amount).toBe(0);
    expect(result.payment_status).toBe('paid');

    expect(getStockByBarcode('PURCHASE001')).toBe(5);
    expect(getSupplierBalance(supplierId)).toBe(0);
    expect(getSupplierTotalPurchased(supplierId)).toBe(500);
    expect(getCashMovementTotal('out')).toBe(500);

    const invoice = getPurchaseInvoice(result.purchaseId) as any;

    expect(invoice.purchase.id).toBe(result.purchaseId);
    expect(invoice.items).toHaveLength(1);
    expect(invoice.items[0].quantity).toBe(5);
    expect(invoice.items[0].unit_cost).toBe(100);
    expect(invoice.items[0].line_total).toBe(500);
    expect(invoice.payments).toHaveLength(1);
    expect(invoice.payments[0].amount).toBe(500);
  });

  it('records whole-pound cash separately from exact purchase settlement', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const result = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,

      paid_amount: 2101,
      settle_full_balance: true,

      payment_method: 'cash',

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 2100.69,
        },
      ],
    });

    expect(result.exact_total_amount).toBe(2100.69);

    /*
     * أصل الفاتورة لا يتقرب.
     */
    expect(result.total_amount).toBe(2100.69);

    /*
     * الكاش 2101
     * المحاسبي 2100.69
     */
    expect(result.rounding_adjustment).toBe(0.31);

    expect(result.paid_amount).toBe(2100.69);
    expect(result.remaining_amount).toBe(0);

    const invoice = getPurchaseInvoice(result.purchaseId) as any;

    expect(invoice.items[0].unit_cost).toBe(2100.69);
    expect(invoice.items[0].line_total).toBe(2100.69);

    expect(Number(invoice.purchase.total_amount)).toBe(2100.69);
    expect(Number(invoice.purchase.exact_total_amount)).toBe(2100.69);
    expect(Number(invoice.purchase.rounding_adjustment)).toBe(0.31);

    expect(getSupplierTotalPurchased(supplierId)).toBe(2100.69);

    /*
     * الخارج الحقيقي من الحساب.
     */
    expect(getCashMovementTotal('out')).toBe(2101);
  });

  it('preserves exact supplier debt across partial purchase returns', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 2,
          unit_cost: 22.75,
        },
      ],
    });

    expect(purchase.exact_total_amount).toBe(45.5);
    expect(purchase.total_amount).toBe(45.5);
    expect(purchase.rounding_adjustment).toBe(0);

    expect(getSupplierBalance(supplierId)).toBe(45.5);

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const purchaseItemId = Number(invoice.items[0].id);

    const firstReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,
      actor_id: 1,
      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: purchaseItemId,
          quantity: 1,
        },
      ],
    });

    expect(firstReturn.exact_total_amount).toBe(22.75);
    expect(firstReturn.total_amount).toBe(22.75);
    expect(firstReturn.rounding_adjustment).toBe(0);
    expect(firstReturn.debt_reduction_amount).toBe(22.75);

    expect(getSupplierBalance(supplierId)).toBe(22.75);

    let currentInvoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(currentInvoice.purchase.remaining_amount)).toBe(22.75);

    const secondReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,
      actor_id: 1,
      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: purchaseItemId,
          quantity: 1,
        },
      ],
    });

    expect(secondReturn.exact_total_amount).toBe(22.75);
    expect(secondReturn.total_amount).toBe(22.75);
    expect(secondReturn.rounding_adjustment).toBe(0);

    expect(getSupplierBalance(supplierId)).toBe(0);

    currentInvoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(currentInvoice.purchase.remaining_amount)).toBe(0);

    const state = getVariantCostState('PURCHASE001');

    expect(Number(state.stock)).toBe(0);
    expect(Number(state.inventory_value)).toBe(0);
  });

  it('preserves discounted invoice cents through payment and settlement cancellation', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 50,
      payment_method: 'store_cash',
      discount_type: 'percent',
      discount_input: 10,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 3,
          unit_cost: 20.01,
        },
      ],
    });

    expect(purchase.total_amount).toBe(54.02);
    expect(purchase.cash_amount).toBe(50);
    expect(purchase.paid_amount).toBe(50);
    expect(purchase.remaining_amount).toBe(4.02);
    expect(purchase.rounding_adjustment).toBe(0);

    expect(getSupplierBalance(supplierId)).toBe(4.02);

    expect(Number(getVariantCostState('PURCHASE001').inventory_value)).toBe(
      54.02,
    );

    const settlement = recordSupplierPayment({
      supplier_id: supplierId,
      purchase_id: purchase.purchaseId,
      actor_id: 1,
      amount: 4,
      payment_method: 'store_cash',
      settle_full_balance: true,
    });

    expect(settlement.cash_amount).toBe(4);
    expect(settlement.paid_amount).toBe(4.02);
    expect(settlement.rounding_adjustment).toBe(-0.02);

    expect(getSupplierBalance(supplierId)).toBe(0);

    let invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.total_amount)).toBe(54.02);
    expect(Number(invoice.purchase.paid_amount)).toBe(54.02);
    expect(Number(invoice.purchase.remaining_amount)).toBe(0);

    expect(Number(getVariantCostState('PURCHASE001').inventory_value)).toBe(
      54.02,
    );

    const cancelled = cancelSupplierPaymentBatch({
      batch_id: settlement.payment_batch_id,
      actor_id: 1,
      reason: 'Cancel precise settlement',
    });

    expect(cancelled.success).toBe(true);
    expect(cancelled.cancelled_cash_amount).toBe(4);

    invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.total_amount)).toBe(54.02);
    expect(Number(invoice.purchase.paid_amount)).toBe(50);
    expect(Number(invoice.purchase.remaining_amount)).toBe(4.02);

    expect(getSupplierBalance(supplierId)).toBe(4.02);

    expect(Number(getVariantCostState('PURCHASE001').inventory_value)).toBe(
      54.02,
    );

    expect(Number(getVariantCostState('PURCHASE001').buy_price)).toBe(20.01);
  });

  it('preserves precise overpayment credit across purchase creation and cancellation', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const first = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 55,
      payment_method: 'store_cash',
      overpayment_to_credit: true,
      discount_type: 'percent',
      discount_input: 10,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 3,
          unit_cost: 20.01,
        },
      ],
    });

    expect(first.total_amount).toBe(54.02);
    expect(first.paid_amount).toBe(54.02);
    expect(first.cash_amount).toBe(55);
    expect(first.remaining_amount).toBe(0);
    expect(first.rounding_adjustment).toBe(0);

    expect(getSupplierBalance(supplierId)).toBeCloseTo(-0.98, 8);

    const firstInvoice = getPurchaseInvoice(first.purchaseId) as any;

    expect(firstInvoice.original_cash_out).toBe(55);

    expect(firstInvoice.purchase_overpayment_credit).toBeCloseTo(0.98, 8);

    expect(Number(getVariantCostState('PURCHASE001').inventory_value)).toBe(
      54.02,
    );

    const second = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 3,
          unit_cost: 20.01,
        },
      ],
    });

    expect(second.total_amount).toBe(60.03);
    expect(second.cash_amount).toBe(0);
    expect(second.supplier_credit_applied).toBeCloseTo(0.98, 8);
    expect(second.paid_amount).toBeCloseTo(0.98, 8);
    expect(second.remaining_amount).toBeCloseTo(59.05, 8);

    expect(getSupplierBalance(supplierId)).toBeCloseTo(59.05, 8);

    expect(Number(getVariantCostState('PURCHASE001').inventory_value)).toBe(
      114.05,
    );

    expect(getCashMovementTotal('out')).toBe(55);

    expect(() =>
      cancelPurchaseInvoice({
        purchase_id: first.purchaseId,
        actor_id: 1,
        reason: 'Credit already consumed',
      }),
    ).toThrow();

    cancelPurchaseInvoice({
      purchase_id: second.purchaseId,
      actor_id: 1,
      reason: 'Release precise supplier credit',
    });

    expect(getSupplierBalance(supplierId)).toBeCloseTo(-0.98, 8);

    expect(Number(getVariantCostState('PURCHASE001').inventory_value)).toBe(
      54.02,
    );

    const cancelled = cancelPurchaseInvoice({
      purchase_id: first.purchaseId,
      actor_id: 1,
      reason: 'Cancel original precise purchase',
    });

    expect(cancelled.reversed_cash).toBe(55);
    expect(getSupplierBalance(supplierId)).toBe(0);

    const finalStock = getVariantCostState('PURCHASE001');

    expect(Number(finalStock.stock)).toBe(0);
    expect(Number(finalStock.inventory_value)).toBe(0);

    expect(getCashMovementTotal('out')).toBe(55);
    expect(getCashMovementTotal('in')).toBe(1000055);
  });

  it.each([
    {
      total: 1000,
      cash: 0,
      credit: 200,
      full: false,
      applied: 200,
      paid: 200,
      remaining: 800,
      extra: 0,
      adjustment: 0,
    },
    {
      total: 1000,
      cash: 500,
      credit: 200,
      full: false,
      applied: 200,
      paid: 700,
      remaining: 300,
      extra: 0,
      adjustment: 0,
    },
    {
      total: 1000,
      cash: 900,
      credit: 200,
      full: false,
      applied: 100,
      paid: 1000,
      remaining: 0,
      extra: 0,
      adjustment: 0,
    },
    {
      total: 1000,
      cash: 1000,
      credit: 200,
      full: false,
      applied: 0,
      paid: 1000,
      remaining: 0,
      extra: 0,
      adjustment: 0,
    },
    {
      total: 1000,
      cash: 1100,
      credit: 200,
      full: false,
      applied: 0,
      paid: 1000,
      remaining: 0,
      extra: 100,
      adjustment: 0,
    },
    {
      total: 54.02,
      cash: 50,
      credit: 0.98,
      full: false,
      applied: 0.98,
      paid: 50.98,
      remaining: 3.04,
      extra: 0,
      adjustment: 0,
    },
    {
      total: 54.02,
      cash: 54,
      credit: 200,
      full: true,
      applied: 0,
      paid: 54.02,
      remaining: 0,
      extra: 0,
      adjustment: -0.02,
    },
    {
      total: 981.75,
      cash: 982,
      credit: 200,
      full: true,
      applied: 0,
      paid: 981.75,
      remaining: 0,
      extra: 0,
      adjustment: 0.25,
    },
    {
      total: 0.4,
      cash: 0,
      credit: 0,
      full: true,
      applied: 0,
      paid: 0.4,
      remaining: 0,
      extra: 0,
      adjustment: -0.4,
    },
    {
      total: 1000,
      cash: 0,
      credit: 0,
      full: false,
      applied: 0,
      paid: 0,
      remaining: 1000,
      extra: 0,
      adjustment: 0,
    },
  ])(
    'matches payment preview with saved invoice: $total / $cash / $credit / $full',
    (scenario) => {
      const supplierId = createTestSupplier();
      const variant = seedPurchaseProduct();

      if (scenario.credit > 0) {
        createPurchaseInvoice({
          supplier_id: supplierId,
          actor_id: 1,
          paid_amount: 1000,
          payment_method: 'store_cash',
          overpayment_to_credit: true,
          items: [
            {
              variant_id: variant.variant_id,
              quantity: 1,
              unit_cost: 1000 - scenario.credit,
            },
          ],
        });
      }

      const statement = getSupplierStatement(supplierId, 1) as any;

      const availableCredit = Number(statement.summary.aging.supplier_credit);

      expect(availableCredit).toBeCloseTo(scenario.credit, 8);

      const preview = calculatePurchasePaymentPreview({
        totalAmount: scenario.total,
        paidAmount: scenario.cash,
        availableCredit,
        settleFullInvoice: scenario.full,
      });

      expect(preview.valid).toBe(true);
      expect(preview.paymentPreviewReady).toBe(true);

      expect(preview.cashPaidAmount).toBe(scenario.cash);
      expect(preview.supplierCreditApplied).toBeCloseTo(scenario.applied, 8);

      expect(preview.paid).toBeCloseTo(scenario.paid, 8);

      expect(preview.remaining).toBeCloseTo(scenario.remaining, 8);

      expect(preview.purchaseOverpayment).toBeCloseTo(scenario.extra, 8);

      expect(preview.roundingAdjustment).toBeCloseTo(scenario.adjustment, 8);

      const saved = createPurchaseInvoice({
        supplier_id: supplierId,
        actor_id: 1,
        paid_amount: preview.cashPaidAmount,
        payment_method: 'store_cash',
        settle_full_balance: scenario.full,
        overpayment_to_credit: preview.purchaseOverpayment > 0,
        items: [
          {
            variant_id: variant.variant_id,
            quantity: 1,
            unit_cost: scenario.total,
          },
        ],
      });

      expect(saved.total_amount).toBeCloseTo(scenario.total, 8);

      expect(saved.cash_amount).toBe(preview.cashPaidAmount);

      expect(saved.supplier_credit_applied).toBeCloseTo(
        preview.supplierCreditApplied,
        8,
      );

      expect(saved.paid_amount).toBeCloseTo(preview.paid, 8);

      expect(saved.remaining_amount).toBeCloseTo(preview.remaining, 8);

      expect(saved.rounding_adjustment).toBeCloseTo(
        preview.roundingAdjustment,
        8,
      );

      const invoice = getPurchaseInvoice(saved.purchaseId) as any;

      expect(Number(invoice.purchase.paid_amount)).toBeCloseTo(preview.paid, 8);

      expect(Number(invoice.purchase.remaining_amount)).toBeCloseTo(
        preview.remaining,
        8,
      );

      expect(Number(invoice.purchase_overpayment_credit || 0)).toBeCloseTo(
        preview.purchaseOverpayment,
        8,
      );

      expectSupplierAccountingInvariant(supplierId);
    },
  );

  it('matches edit payment preview with final credit allocation', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const target = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 500,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 500,
      payment_method: 'store_cash',
      overpayment_to_credit: true,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 2,
          unit_cost: 100,
        },
      ],
    });

    const statement = getSupplierStatement(supplierId, 1) as any;

    const preview = calculatePurchasePaymentPreview({
      totalAmount: 900,
      paidAmount: 500,
      availableCredit: Number(statement.summary.aging.supplier_credit),
      earlierDebt: 0,
      isEditing: true,
    });

    expect(preview.supplierCreditApplied).toBe(300);
    expect(preview.paid).toBe(800);
    expect(preview.remaining).toBe(100);

    const updated = updatePurchaseInvoice({
      purchase_id: target.purchaseId,
      actor_id: 1,
      reason: 'Verify payment preview during edit',
      supplier_id: supplierId,
      paid_amount: preview.cashPaidAmount,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 9,
          unit_cost: 100,
        },
      ],
    });

    expect(updated.supplier_credit_applied).toBe(preview.supplierCreditApplied);

    expect(updated.paid_amount).toBe(preview.paid);
    expect(updated.remaining_amount).toBe(preview.remaining);
    expect(updated.cash_amount).toBe(preview.cashPaidAmount);

    expectSupplierAccountingInvariant(supplierId);
  });

  it('respects earlier invoice debt in edit preview', () => {
    const preview = calculatePurchasePaymentPreview({
      totalAmount: 1000,
      paidAmount: 500,
      availableCredit: 300,
      earlierDebt: 200,
      isEditing: true,
    });

    expect(preview.supplierCreditApplied).toBe(100);
    expect(preview.paid).toBe(600);
    expect(preview.remaining).toBe(400);
  });

  it('does not present unknown supplier credit as confirmed zero', () => {
    const preview = calculatePurchasePaymentPreview({
      totalAmount: 1000,
      paidAmount: 500,
      availableCredit: null,
    });

    expect(preview.creditPreviewReady).toBe(false);
    expect(preview.paymentPreviewReady).toBe(false);
  });

  it('allows full cash settlement without a credit snapshot', () => {
    const preview = calculatePurchasePaymentPreview({
      totalAmount: 981.75,
      paidAmount: 0,
      availableCredit: null,
      settleFullInvoice: true,
    });

    expect(preview.paymentPreviewReady).toBe(true);
    expect(preview.cashPaidAmount).toBe(982);
    expect(preview.remaining).toBe(0);
    expect(preview.roundingAdjustment).toBe(0.25);
  });

  it('rejects unsupported overpayment previews', () => {
    expect(
      calculatePurchasePaymentPreview({
        totalAmount: 100,
        paidAmount: 200,
        availableCredit: 0,
        isEditing: true,
      }).valid,
    ).toBe(false);

    expect(
      calculatePurchasePaymentPreview({
        totalAmount: 0,
        paidAmount: 100,
        availableCredit: 0,
      }).valid,
    ).toBe(false);
  });

  it('keeps supplier cents open until full settlement is explicit', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 45.5,
        },
      ],
    });

    expect(purchase.total_amount).toBe(45.5);
    expect(getSupplierBalance(supplierId)).toBe(45.5);

    /*
     * دفع 45 فقط:
     * الـ50 قرش تظل مديونية.
     */
    const partialPayment = recordSupplierPayment({
      supplier_id: supplierId,
      purchase_id: purchase.purchaseId,

      amount: 45,

      payment_method: 'store_cash',
      actor_id: 1,
    });

    expect(partialPayment.paid_amount).toBe(45);
    expect(partialPayment.cash_amount).toBe(45);
    expect(partialPayment.rounding_adjustment).toBe(0);

    expect(partialPayment.allocations[0].amount).toBe(45);

    expect(getSupplierBalance(supplierId)).toBe(0.5);

    let invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.paid_amount)).toBe(45);
    expect(Number(invoice.purchase.remaining_amount)).toBe(0.5);
    expect(invoice.purchase.payment_status).toBe('partial');

    /*
     * الآن نختار صراحة تسوية
     * آخر 50 قرش بجنيه كامل.
     */
    const finalSettlement = recordSupplierPayment({
      supplier_id: supplierId,
      purchase_id: purchase.purchaseId,

      amount: 1,

      settle_full_balance: true,

      payment_method: 'store_cash',
      actor_id: 1,
    });

    expect(finalSettlement.paid_amount).toBe(0.5);
    expect(finalSettlement.cash_amount).toBe(1);
    expect(finalSettlement.rounding_adjustment).toBe(0.5);

    expect(finalSettlement.allocations[0].amount).toBe(0.5);

    expect(getSupplierBalance(supplierId)).toBe(0);

    invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.paid_amount)).toBe(45.5);
    expect(Number(invoice.purchase.remaining_amount)).toBe(0);
    expect(invoice.purchase.payment_status).toBe('paid');
  });

  it('restores fractional purchase rounding correctly when cancelling a purchase return', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 2,

          unit_cost: 22.75,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;
    const restoredInvoice = getPurchaseInvoice(purchase.purchaseId) as any;
    const purchaseReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(invoice.items[0].id),

          quantity: 1,
        },
      ],
    });

    expect(purchaseReturn.exact_total_amount).toBe(22.75);

    expect(purchaseReturn.total_amount).toBe(22.75);

    expect(purchaseReturn.rounding_adjustment).toBe(0);

    expect(getSupplierBalance(supplierId)).toBe(22.75);

    cancelPurchaseReturn({
      return_id: purchaseReturn.return_id,

      reason: 'Undo fractional return',

      actor_id: 1,
    });

    expect(getSupplierBalance(supplierId)).toBe(45.5);

    expect(getSupplierTotalPurchased(supplierId)).toBe(45.5);

    expect(Number(restoredInvoice.purchase.remaining_amount)).toBe(45.5);

    expect(Number(restoredInvoice.items[0].returned_quantity)).toBe(0);

    const state = getVariantCostState('PURCHASE001');

    expect(Number(state.stock)).toBe(2);

    expect(Number(state.inventory_value)).toBe(45.5);
  });

  it('recalculates settlement safely when updating a fractional purchase return', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 3,

          unit_cost: 15.5,
        },
      ],
    });

    /*
     * 3 × 15.5 = 46.5
     * والمستحق يظل 46.5
     */
    expect(purchase.total_amount).toBe(46.5);

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const purchaseItemId = Number(invoice.items[0].id);

    const firstReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: purchaseItemId,

          quantity: 1,
        },
      ],
    });

    /*
     * قبل المرتجع = 47
     * المتبقي الدقيق = 31
     * المستحق الجديد = 31
     *
     * إذن تسوية المرتجع = 16
     */
    expect(firstReturn.exact_total_amount).toBe(15.5);

    expect(firstReturn.total_amount).toBe(15.5);

    expect(firstReturn.rounding_adjustment).toBe(0);

    const updated = updatePurchaseReturn({
      return_id: firstReturn.return_id,

      actor_id: 1,

      reason: 'Correct fractional return quantity',

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: purchaseItemId,

          quantity: 2,
        },
      ],
    });

    expect(updated.edited).toBe(true);

    /*
     * المرتجع الجديد:
     * 2 × 15.5 = 31
     *
     * المتبقي:
     * 15.5 → مستحق 16
     *
     * 47 - 16 = 31
     */
    expect(updated.exact_total_amount).toBe(31);

    expect(updated.total_amount).toBe(31);

    expect(getSupplierBalance(supplierId)).toBe(15.5);

    const currentInvoice = getPurchaseInvoice(purchase.purchaseId) as any;
    expect(Number(currentInvoice.purchase.remaining_amount)).toBe(15.5);

    expect(Number(currentInvoice.items[0].returned_quantity)).toBe(2);

    const state = getVariantCostState('PURCHASE001');

    expect(Number(state.stock)).toBe(1);

    expect(Number(state.inventory_value)).toBe(15.5);
  });

  it('preserves fractional previous buy price through purchase edit and cancellation', () => {
    const supplierId = createTestSupplier();

    createProduct({
      name: 'Fractional Previous Cost',

      category_id: null,

      image_path: null,

      description: null,

      variants: [
        {
          barcode: 'FRACTIONAL-PREVIOUS-COST',

          size: 'M',

          color: 'Black',

          buy_price: 20.5,

          sell_price: 100,

          min_stock: 1,

          opening_qty: 0,
        },
      ],
    });

    const variant = getVariantByBarcode(
      'FRACTIONAL-PREVIOUS-COST',
    ) as PurchaseVariantTestRow;

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 30.25,
        },
      ],
    });

    expect(
      (
        getVariantByBarcode(
          'FRACTIONAL-PREVIOUS-COST',
        ) as PurchaseVariantTestRow
      ).buy_price,
    ).toBe(30.25);

    updatePurchaseInvoice({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      reason: 'Correct fractional cost',

      supplier_id: supplierId,

      sub_total: 31.75,

      discount_type: 'amount',

      discount_input: 0,

      discount_value: 0,

      paid_amount: 0,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 31.75,
        },
      ],
    });

    expect(
      (
        getVariantByBarcode(
          'FRACTIONAL-PREVIOUS-COST',
        ) as PurchaseVariantTestRow
      ).buy_price,
    ).toBe(31.75);

    cancelPurchaseInvoice({
      purchase_id: purchase.purchaseId,

      reason: 'Cancel corrected purchase',

      actor_id: 1,
    });

    expect(
      (
        getVariantByBarcode(
          'FRACTIONAL-PREVIOUS-COST',
        ) as PurchaseVariantTestRow
      ).buy_price,
    ).toBe(20.5);
  });

  it('preserves supplier credit and reverses actual settled cash when cancelling a purchase', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    /*
     * فاتورة أولى مدفوعة بالكامل.
     */
    const firstPurchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,

      paid_amount: 100,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 100,
        },
      ],
    });

    const firstInvoice = getPurchaseInvoice(firstPurchase.purchaseId) as any;

    /*
     * رجعنا البضاعة كرَصيد عند المورد.
     * بما إن الفاتورة مدفوعة:
     * المورد بقى مديون لينا 100.
     */
    createPurchaseReturn({
      purchase_id: firstPurchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(firstInvoice.items[0].id),

          quantity: 1,
        },
      ],
    });

    expect(getSupplierBalance(supplierId)).toBe(-100);

    /*
     * فاتورة جديدة:
     * القيمة المحاسبية = 981.75
     * الكاش الحقيقي = 982
     */
    const settledPurchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 982,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 981.75,
        },
      ],
    });

    expect(settledPurchase.total_amount).toBe(981.75);

    expect(settledPurchase.paid_amount).toBe(981.75);

    expect(settledPurchase.rounding_adjustment).toBe(0.25);

    /*
     * الفاتورة مدفوعة،
     * لذلك رصيد المورد الدائن القديم
     * يظل كما هو.
     */
    expect(getSupplierBalance(supplierId)).toBe(-100);

    const cancelled = cancelPurchaseInvoice({
      purchase_id: settledPurchase.purchaseId,

      reason: 'Test settled purchase cancellation',

      actor_id: 1,
    });

    /*
     * المحاسبي = 981.75
     * الكاش المرتجع فعليًا = 982
     */
    expect(cancelled.reversed_paid).toBe(981.75);

    expect(cancelled.reversed_cash).toBe(982);

    /*
     * ممنوع إلغاء رصيد المورد السالب.
     */
    expect(cancelled.supplier_balance).toBe(-100);

    expect(getSupplierBalance(supplierId)).toBe(-100);

    const reverseMovement = getDb()
      .prepare(
        `
      SELECT *
      FROM cash_movements

      WHERE
        reference_type =
          'purchase_cancel'

        AND reference_id = ?

      ORDER BY id DESC

      LIMIT 1
      `,
      )
      .get(settledPurchase.purchaseId) as any;

    expect(reverseMovement.direction).toBe('in');

    expect(Number(reverseMovement.amount)).toBe(982);

    expect(getSupplierTotalPurchased(supplierId)).toBe(0);
  });

  it('does not double count legacy purchase rounding when cancelling an invoice', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    /*
     * ننشئ فاتورة مدفوعة 444
     * ثم نحول سجلها لشكل النظام القديم:
     *
     * exact = 443.75
     * total = 444
     * paid = 444
     * adjustment = +0.25
     *
     * في النظام القديم paid نفسه
     * كان يمثل الكاش الحقيقي.
     */
    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 444,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 444,
        },
      ],
    });

    getDb()
      .prepare(
        `
      UPDATE purchase_invoices

      SET
        total_amount = 444,
        exact_total_amount = 443.75,
        rounding_adjustment = 0.25,
        paid_amount = 444,
        remaining_amount = 0,
        payment_status = 'paid'

      WHERE id = ?
      `,
      )
      .run(purchase.purchaseId);

    const cancelled = cancelPurchaseInvoice({
      purchase_id: purchase.purchaseId,

      reason: 'Legacy rounding cancellation test',

      actor_id: 1,
    });

    /*
     * ممنوع:
     * 444 + 0.25 = 444.25
     *
     * الصحيح:
     * الكاش القديم كان 444 بالفعل.
     */
    expect(cancelled.reversed_paid).toBe(444);

    expect(cancelled.reversed_cash).toBe(444);

    const reverseMovement = getDb()
      .prepare(
        `
      SELECT *
      FROM cash_movements

      WHERE
        reference_type = 'purchase_cancel'
        AND reference_id = ?

      ORDER BY id DESC

      LIMIT 1
      `,
      )
      .get(purchase.purchaseId) as any;

    expect(reverseMovement.direction).toBe('in');

    expect(Number(reverseMovement.amount)).toBe(444);
  });

  it('persists explicit full settlement intent even when rounding adjustment is zero', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    /*
     * هنا مفيش فرق قروش:
     *
     * الفاتورة = 100
     * الكاش = 100
     * فرق التسوية = 0
     *
     * ومع ذلك المستخدم اختار
     * "تسوية كامل الفاتورة" صراحة.
     */
    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 100,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 100,
        },
      ],
    });

    expect(purchase.total_amount).toBe(100);

    expect(purchase.paid_amount).toBe(100);

    expect(purchase.remaining_amount).toBe(0);

    expect(purchase.rounding_adjustment).toBe(0);

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    /*
     * المهم:
     * النية محفوظة صراحة،
     * ومش بنستنتجها من فرق التقريب.
     */
    expect(Number(invoice.purchase.settle_full_balance)).toBe(1);

    expect(Number(invoice.purchase.rounding_adjustment)).toBe(0);

    expect(Number(invoice.purchase.remaining_amount)).toBe(0);

    expect(invoice.purchase.payment_status).toBe('paid');
  });

  it('settles a sub-half-pound purchase with zero cash and no zero-value cash movement', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    /*
     * 0.40 لأقرب جنيه = 0.
     *
     * المستخدم اختار التسوية صراحة،
     * لذلك:
     *
     * محاسبيًا نقفل 0.40
     * كاش فعلي = 0
     * فرق التسوية = -0.40
     */
    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 0.4,
        },
      ],
    });

    expect(purchase.total_amount).toBe(0.4);

    expect(purchase.paid_amount).toBe(0.4);

    expect(purchase.remaining_amount).toBe(0);

    expect(purchase.rounding_adjustment).toBe(-0.4);

    expect(getSupplierBalance(supplierId)).toBe(0);

    /*
     * فيه قيد محاسبي على المورد.
     */
    expect(getSupplierPaymentsCount(supplierId)).toBe(1);

    /*
     * لكن مفيش كاش خرج فعليًا.
     */
    const cashMovementCount = getDb()
      .prepare(
        `
      SELECT COUNT(*) AS count

      FROM cash_movements

      WHERE
        reference_type =
          'purchase_invoice'

        AND reference_id = ?
      `,
      )
      .get(purchase.purchaseId) as {
      count: number;
    };

    expect(Number(cashMovementCount.count)).toBe(0);

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.settle_full_balance)).toBe(1);

    expect(Number(invoice.purchase.remaining_amount)).toBe(0);
  });

  it('supports zero-cash full settlement when editing a sub-half-pound purchase', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    /*
     * نبدأ الفاتورة غير مدفوعة.
     */
    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 0.4,
        },
      ],
    });

    expect(getSupplierBalance(supplierId)).toBe(0.4);

    expect(getSupplierPaymentsCount(supplierId)).toBe(0);

    /*
     * أثناء التعديل نختار
     * تسوية كامل الفاتورة.
     *
     * أقرب جنيه لـ0.40 = صفر.
     */
    const edited = updatePurchaseInvoice({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      reason: 'Settle small purchase',

      supplier_id: supplierId,

      sub_total: 0.4,

      discount_type: 'amount',

      discount_input: 0,

      discount_value: 0,

      paid_amount: 0,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 0.4,
        },
      ],
    });

    expect(edited.total_amount).toBe(0.4);

    expect(edited.paid_amount).toBe(0.4);

    expect(edited.remaining_amount).toBe(0);

    expect(edited.rounding_adjustment).toBe(-0.4);

    expect(getSupplierBalance(supplierId)).toBe(0);

    expect(getSupplierPaymentsCount(supplierId)).toBe(1);

    const cashMovementCount = getDb()
      .prepare(
        `
      SELECT COUNT(*) AS count

      FROM cash_movements

      WHERE
        reference_type =
          'purchase_invoice'

        AND reference_id = ?
      `,
      )
      .get(purchase.purchaseId) as {
      count: number;
    };

    /*
     * ممنوع إنشاء حركة كاش بقيمة صفر.
     */
    expect(Number(cashMovementCount.count)).toBe(0);

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.settle_full_balance)).toBe(1);

    expect(Number(invoice.purchase.rounding_adjustment)).toBe(-0.4);

    expect(invoice.purchase.payment_status).toBe('paid');
  });

  it('rebuilds supplier balance from open debt and credits when creating a purchase', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    /*
     * فاتورة مدفوعة بالكامل.
     */
    const paidPurchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 100,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 100,
        },
      ],
    });

    const invoice = getPurchaseInvoice(paidPurchase.purchaseId) as any;

    /*
     * رجعنا الـ100 كرَصيد دائن.
     *
     * المورد دلوقتي مديون لينا 100.
     */
    createPurchaseReturn({
      purchase_id: paidPurchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(invoice.items[0].id),

          quantity: 1,
        },
      ],
    });

    expect(getSupplierBalance(supplierId)).toBe(-100);

    /*
     * نحاكي balance قديم/فاسد
     * متبقي من منطق سابق.
     */
    getDb()
      .prepare(
        `
      UPDATE suppliers

      SET balance = 999

      WHERE id = ?
      `,
      )
      .run(supplierId);

    /*
     * فاتورة جديدة آجل = 500.
     *
     * الصحيح:
     * 500 مديونية
     * - 100 رصيد دائن
     * = 400 صافي مستحق.
     */
    const newPurchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    expect(newPurchase.total_amount).toBe(500);

    expect(newPurchase.paid_amount).toBe(100);

    expect(newPurchase.remaining_amount).toBe(400);

    /*
     * ممنوع يبقى 1499
     * بسبب الرصيد المخزن الفاسد.
     */
    expect(getSupplierBalance(supplierId)).toBe(400);

    expect(getSupplierTotalPurchased(supplierId)).toBe(500);
  });

  it('consumes supplier credit when paying a later invoice and closes the invoice correctly', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    /*
     * فاتورة أولى مدفوعة بالكامل = 1000
     */
    const paidPurchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 1000,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 10,

          unit_cost: 100,
        },
      ],
    });

    const paidInvoice = getPurchaseInvoice(paidPurchase.purchaseId) as any;

    /*
     * نرجع الفاتورة بالكامل كرَصيد دائن.
     *
     * المورد أصبح مديونًا لنا بـ1000.
     */
    const purchaseReturn = createPurchaseReturn({
      purchase_id: paidPurchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(paidInvoice.items[0].id),

          quantity: 10,
        },
      ],
    });

    expect(purchaseReturn.credit_amount).toBe(1000);

    expect(getSupplierBalance(supplierId)).toBe(-1000);

    /*
     * فاتورة جديدة آجل = 2000.
     *
     * صافي المطلوب دفعه فعليًا للمورد = 1000
     * لأن لنا عنده رصيد دائن 1000.
     */
    const newPurchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 20,

          unit_cost: 100,
        },
      ],
    });

    expect(newPurchase.total_amount).toBe(2000);

    expect(newPurchase.paid_amount).toBe(1000);

    expect(newPurchase.remaining_amount).toBe(1000);

    expect(getSupplierBalance(supplierId)).toBe(1000);

    /*
     * ندفع فقط صافي المستحق = 1000.
     *
     * الصحيح بعد الدفع:
     *
     * 1000 رصيد دائن
     * +
     * 1000 كاش
     * =
     * تسوية كامل فاتورة الـ2000.
     */
    recordSupplierPayment({
      supplier_id: supplierId,

      purchase_id: newPurchase.purchaseId,

      amount: 1000,

      settle_full_balance: true,

      payment_method: 'store_cash',

      actor_id: 1,

      notes: 'Settle invoice using supplier credit plus cash',
    });

    const settledInvoice = getPurchaseInvoice(newPurchase.purchaseId) as any;

    expect(settledInvoice.purchase.supplier_credit_applied).toBe(1000);

    expect(
      Number(settledInvoice.purchase.paid_amount) -
        Number(settledInvoice.purchase.supplier_credit_applied),
    ).toBe(1000);

    expect(settledInvoice.credit_allocations).toHaveLength(1);

    expect(settledInvoice.credit_allocations[0].return_id).toBe(
      purchaseReturn.return_id,
    );

    expect(Number(settledInvoice.credit_allocations[0].amount)).toBe(1000);

    expect(settledInvoice.credit_allocations[0].cancelled_at).toBeNull();

    const listedPurchase = listPurchaseInvoices({
      search: `#${newPurchase.purchaseId}`,
    });

    expect(
      Number((listedPurchase.rows[0] as any).supplier_credit_applied),
    ).toBe(1000);

    expect(settledInvoice.purchase.paid_amount).toBe(2000);

    expect(settledInvoice.purchase.remaining_amount).toBe(0);

    expect(settledInvoice.purchase.payment_status).toBe('paid');

    expect(getSupplierBalance(supplierId)).toBe(0);
  });

  it('restores consumed supplier credit when cancelling the benefiting purchase', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const firstPurchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 100,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 100,
        },
      ],
    });

    const firstInvoice = getPurchaseInvoice(firstPurchase.purchaseId) as any;

    const purchaseReturn = createPurchaseReturn({
      purchase_id: firstPurchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(firstInvoice.items[0].id),

          quantity: 1,
        },
      ],
    });

    expect(getSupplierBalance(supplierId)).toBe(-100);

    const secondPurchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    expect(secondPurchase.paid_amount).toBe(100);

    expect(secondPurchase.remaining_amount).toBe(400);

    expect(secondPurchase.supplier_credit_applied).toBe(100);

    expect(getSupplierBalance(supplierId)).toBe(400);

    const cancelled = cancelPurchaseInvoice({
      purchase_id: secondPurchase.purchaseId,

      actor_id: 1,

      reason: 'Cancel credit consuming purchase',
    });

    expect(cancelled.reversed_cash).toBe(0);

    expect(cancelled.reversed_supplier_credit).toBe(100);

    expect(cancelled.supplier_balance).toBe(-100);

    expect(getSupplierBalance(supplierId)).toBe(-100);

    const allocation = getDb()
      .prepare(
        `
      SELECT *

      FROM supplier_credit_allocations

      WHERE
        return_id = ?

        AND purchase_id = ?

      LIMIT 1
      `,
      )
      .get(purchaseReturn.return_id, secondPurchase.purchaseId) as any;

    expect(Number(allocation.amount)).toBe(100);

    expect(allocation.cancelled_at).toBeTruthy();
  });

  it('blocks cancelling supplier return while its credit is consumed by another purchase', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const firstPurchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 100,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 100,
        },
      ],
    });

    const firstInvoice = getPurchaseInvoice(firstPurchase.purchaseId) as any;

    const purchaseReturn = createPurchaseReturn({
      purchase_id: firstPurchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(firstInvoice.items[0].id),

          quantity: 1,
        },
      ],
    });

    createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 2,

          unit_cost: 100,
        },
      ],
    });

    expect(() =>
      cancelPurchaseReturn({
        return_id: purchaseReturn.return_id,

        actor_id: 1,

        reason: 'Should be blocked',
      }),
    ).toThrow(
      'لا يمكن إلغاء أو تعديل مرتجع الشراء لأن رصيده الدائن مستخدم في فاتورة شراء أخرى',
    );
  });

  it('keeps unused supplier credit when credit exceeds the new purchase', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const paidPurchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 1500,
      settle_full_balance: true,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 15,
          unit_cost: 100,
        },
      ],
    });

    const paidInvoice = getPurchaseInvoice(paidPurchase.purchaseId) as any;

    createPurchaseReturn({
      purchase_id: paidPurchase.purchaseId,
      actor_id: 1,
      refund_mode: 'credit',
      items: [
        {
          purchase_item_id: Number(paidInvoice.items[0].id),
          quantity: 15,
        },
      ],
    });

    expect(getSupplierBalance(supplierId)).toBe(-1500);

    const firstNewPurchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 10,
          unit_cost: 100,
        },
      ],
    });

    expect(firstNewPurchase.paid_amount).toBe(1000);
    expect(firstNewPurchase.remaining_amount).toBe(0);
    expect(firstNewPurchase.supplier_credit_applied).toBe(1000);

    /*
     * لسه لينا 500 عند المورد.
     */
    expect(getSupplierBalance(supplierId)).toBe(-500);

    const secondNewPurchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    expect(secondNewPurchase.paid_amount).toBe(500);
    expect(secondNewPurchase.remaining_amount).toBe(0);
    expect(secondNewPurchase.supplier_credit_applied).toBe(500);

    expect(getSupplierBalance(supplierId)).toBe(0);
  });

  it('applies newly created supplier credit to an already open purchase', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    /*
     * فاتورة قديمة مفتوحة 500.
     */
    const openPurchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    expect(openPurchase.remaining_amount).toBe(500);

    /*
     * فاتورة أخرى مدفوعة 1000.
     */
    const paidPurchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 1000,
      settle_full_balance: true,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 10,
          unit_cost: 100,
        },
      ],
    });

    const paidInvoice = getPurchaseInvoice(paidPurchase.purchaseId) as any;

    /*
     * رجعنا منها 300 كرَصيد دائن.
     *
     * المفروض الرصيد يتطبق فورًا
     * على الفاتورة المفتوحة القديمة.
     */
    const purchaseReturn = createPurchaseReturn({
      purchase_id: paidPurchase.purchaseId,
      actor_id: 1,
      refund_mode: 'credit',
      items: [
        {
          purchase_item_id: Number(paidInvoice.items[0].id),
          quantity: 3,
        },
      ],
    });

    expect(purchaseReturn.credit_amount).toBe(300);

    const updatedOpenPurchase = getPurchaseInvoice(
      openPurchase.purchaseId,
    ) as any;

    expect(updatedOpenPurchase.purchase.paid_amount).toBe(300);
    expect(updatedOpenPurchase.purchase.remaining_amount).toBe(200);
    expect(updatedOpenPurchase.purchase.payment_status).toBe('partial');

    expect(updatedOpenPurchase.purchase.supplier_credit_applied).toBe(300);

    expect(updatedOpenPurchase.credit_allocations).toHaveLength(1);

    expect(updatedOpenPurchase.credit_allocations[0].return_id).toBe(
      purchaseReturn.return_id,
    );

    expect(Number(updatedOpenPurchase.credit_allocations[0].amount)).toBe(300);

    expect(getSupplierBalance(supplierId)).toBe(200);
  });

  it('keeps unpaid return cents as supplier credit when cash refund is not settled', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 1013,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 12,

          unit_cost: 84.375,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const purchaseReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'cash',

      cash_refund_amount: 84,

      settle_cash_refund: false,

      refund_payment_method: 'store_cash',

      items: [
        {
          purchase_item_id: Number(invoice.items[0].id),

          quantity: 1,
        },
      ],
    });

    expect(purchaseReturn.total_amount).toBe(84.38);

    expect(purchaseReturn.cash_refund_amount).toBe(84);

    expect(purchaseReturn.credit_amount).toBe(0.38);

    expect(purchaseReturn.rounding_adjustment).toBe(0);

    expect(getSupplierBalance(supplierId)).toBe(-0.38);

    const movement = getDb()
      .prepare(
        `
      SELECT amount

      FROM cash_movements

      WHERE
        reference_type =
          'purchase_return'

        AND reference_id = ?

      ORDER BY id DESC

      LIMIT 1
      `,
      )
      .get(purchaseReturn.return_id) as {
      amount: number;
    };

    expect(Number(movement.amount)).toBe(84);

    const statement = getSupplierStatement(supplierId, 1) as any;

    expect(statement.summary.aging.total).toBe(0);

    expect(statement.summary.aging.supplier_credit).toBe(0.38);

    expect(statement.summary.aging.net_total).toBe(-0.38);

    expect(statement.summary.balance).toBe(-0.38);

    const returnEntry = statement.entries.find(
      (entry: any) => Number(entry.return_id) === purchaseReturn.return_id,
    );

    expect(Number(returnEntry.credit)).toBe(0.38);

    expect(Number(returnEntry.cash_amount)).toBe(84);

    const cancelled = cancelPurchaseReturn({
      return_id: purchaseReturn.return_id,

      reason: 'Undo partial cash return',

      actor_id: 1,
    });

    expect(cancelled.reversed_cash).toBe(84);

    expect(getSupplierBalance(supplierId)).toBe(0);
  });

  it('keeps supplier statement payments and returns at cent precision', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 46,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 45.5,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(invoice.items[0].id),

          quantity: 1,
        },
      ],
    });

    const statement = getSupplierStatement(supplierId, 1) as any;

    expect(statement.summary.total_paid).toBe(45.5);

    expect(statement.summary.total_returns).toBe(45.5);
  });

  it('does not infer settlement rounding from legacy fractional purchase details', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 443.75,
        },
      ],
    });

    getDb()
      .prepare(
        `
      UPDATE purchase_invoices

      SET
        total_amount = 443.75,

        exact_total_amount =
          443.75,

        rounding_adjustment = 0

      WHERE id = ?
      `,
      )
      .run(purchase.purchaseId);

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.effective_exact_total_amount)).toBe(443.75);

    expect(Number(invoice.purchase.effective_rounding_adjustment)).toBe(0);

    expect(Number(invoice.purchase.settlement_total_amount)).toBe(443.75);
  });

  it('creates a partial purchase and increases supplier balance', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const result = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 200,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    expect(result.total_amount).toBe(500);
    expect(result.paid_amount).toBe(200);
    expect(result.remaining_amount).toBe(300);
    expect(result.payment_status).toBe('partial');

    expect(getStockByBarcode('PURCHASE001')).toBe(5);
    expect(getSupplierBalance(supplierId)).toBe(300);
    expect(getSupplierTotalPurchased(supplierId)).toBe(500);
    expect(getCashMovementTotal('out')).toBe(200);
  });

  it('creates an unpaid purchase and does not create cash movement', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const result = createPurchaseInvoice({
      supplier_id: supplierId,
      paid_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    expect(result.total_amount).toBe(500);
    expect(result.paid_amount).toBe(0);
    expect(result.remaining_amount).toBe(500);
    expect(result.payment_status).toBe('unpaid');

    expect(getStockByBarcode('PURCHASE001')).toBe(5);
    expect(getSupplierBalance(supplierId)).toBe(500);
    expect(getCashMovementTotal('out')).toBe(0);
  });

  it('rejects purchase overpayment without explicit settlement', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    expect(() =>
      createPurchaseInvoice({
        supplier_id: supplierId,

        actor_id: 1,

        paid_amount: 700,

        payment_method: 'cash',

        items: [
          {
            variant_id: variant.variant_id,

            quantity: 5,

            unit_cost: 100,
          },
        ],
      }),
    ).toThrow('المبلغ المدفوع أكبر من المستحق');

    /*
     * العملية كلها Transaction:
     * لا فاتورة ولا مخزون ولا كاش.
     */
    expect(getStockByBarcode('PURCHASE001')).toBe(0);

    expect(getSupplierBalance(supplierId)).toBe(0);

    expect(getCashMovementTotal('out')).toBe(0);
  });

  it('keeps last purchase price separately and calculates moving weighted average cost', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct(10);

    expect(getVariantCostState('PURCHASE001')).toMatchObject({
      buy_price: 100,
      average_cost: 100,
      inventory_value: 1000,
    });

    createPurchaseInvoice({
      supplier_id: supplierId,

      paid_amount: 0,

      actor_id: 1,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 10,

          unit_cost: 200,
        },
      ],
    });

    const costState = getVariantCostState('PURCHASE001');

    /*
     * 10 × 100
     * +
     * 10 × 200
     * =
     * 3000 / 20
     * =
     * 150
     */
    expect(Number(costState.buy_price)).toBe(200);

    expect(Number(costState.average_cost)).toBe(150);

    expect(Number(costState.inventory_value)).toBe(3000);
  });

  it('restores variant buy price after cancelling the latest purchase', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    expect(variant.buy_price).toBe(100);

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 2,
          unit_cost: 130,
        },
      ],
    });

    const afterPurchase = getVariantByBarcode(
      'PURCHASE001',
    ) as PurchaseVariantTestRow;

    expect(afterPurchase.buy_price).toBe(130);

    cancelPurchaseInvoice({
      purchase_id: purchase.purchaseId,
      reason: 'Test purchase cancellation',
      actor_id: 1,
    });

    const afterCancellation = getVariantByBarcode(
      'PURCHASE001',
    ) as PurchaseVariantTestRow;

    expect(afterCancellation.buy_price).toBe(100);
  });

  it('keeps the latest active purchase cost when cancelling an older purchase', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const firstPurchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 2,
          unit_cost: 130,
        },
      ],
    });

    const secondPurchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 2,
          unit_cost: 160,
        },
      ],
    });

    expect(
      (getVariantByBarcode('PURCHASE001') as PurchaseVariantTestRow).buy_price,
    ).toBe(160);

    cancelPurchaseInvoice({
      purchase_id: firstPurchase.purchaseId,
      reason: 'Cancel older purchase',
      actor_id: 1,
    });

    expect(
      (getVariantByBarcode('PURCHASE001') as PurchaseVariantTestRow).buy_price,
    ).toBe(160);

    cancelPurchaseInvoice({
      purchase_id: secondPurchase.purchaseId,
      reason: 'Cancel latest purchase',
      actor_id: 1,
    });

    expect(
      (getVariantByBarcode('PURCHASE001') as PurchaseVariantTestRow).buy_price,
    ).toBe(100);
  });

  it('records supplier payment and reduces supplier balance', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      paid_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    expect(purchase.total_amount).toBe(500);
    expect(purchase.remaining_amount).toBe(500);
    expect(getSupplierBalance(supplierId)).toBe(500);
    expect(getCashMovementTotal('out')).toBe(0);
    expect(getSupplierPaymentsCount(supplierId)).toBe(0);

    const payment = recordSupplierPayment({
      supplier_id: supplierId,
      purchase_id: purchase.purchaseId,
      amount: 200,
      payment_method: 'cash',
      actor_id: 1,
      notes: 'Partial supplier payment',
    });

    expect(payment.ok).toBe(true);

    expect(getSupplierBalance(supplierId)).toBe(300);
    expect(getCashMovementTotal('out')).toBe(200);
    expect(getSupplierPaymentsCount(supplierId)).toBe(1);

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(invoice.payments).toHaveLength(1);
    expect(invoice.payments[0].amount).toBe(200);
  });

  it('cancels latest supplier payment and restores supplier debt', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      paid_amount: 0,
      payment_method: 'cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    const payment = recordSupplierPayment({
      supplier_id: supplierId,

      purchase_id: purchase.purchaseId,

      amount: 200,

      payment_method: 'cash',

      actor_id: 1,
    });

    const access = getSupplierPaymentBatchAccess(payment.payment_batch_id, 1);

    expect(access.requires_admin_password).toBe(false);

    const result = cancelSupplierPaymentBatch({
      batch_id: payment.payment_batch_id,

      reason: 'Wrong amount',

      actor_id: 1,
    });

    expect(result.success).toBe(true);

    expect(result.cancelled_amount).toBe(200);

    expect(getSupplierBalance(supplierId)).toBe(500);

    const statement = getSupplierStatement(supplierId, 1) as any;

    expect(statement.summary.total_paid).toBe(0);

    const cancelledEntries = statement.entries.filter(
      (entry: any) =>
        Number(entry.batch_id) === Number(payment.payment_batch_id),
    );

    expect(cancelledEntries).toHaveLength(1);

    expect(cancelledEntries[0].credit).toBe(0);

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;
    expect(invoice.payments).toHaveLength(1);

    expect(invoice.payments[0].batch_cancelled_at).toBeTruthy();

    expect(invoice.payments[0].batch_cancel_reason).toBe('Wrong amount');

    expect(invoice.purchase.paid_amount).toBe(0);

    expect(invoice.purchase.remaining_amount).toBe(500);

    expect(invoice.purchase.payment_status).toBe('unpaid');

    const db = getDb();

    const batch = db
      .prepare(
        `
      SELECT *
      FROM supplier_payment_batches
      WHERE id = ?
      `,
      )
      .get(payment.payment_batch_id) as any;

    expect(batch.cancelled_at).toBeTruthy();

    const movement = db
      .prepare(
        `
      SELECT *

      FROM cash_movements

      WHERE type =
        'supplier_payment'

        AND reference_type =
          'supplier_payment'

        AND reference_id = ?

      LIMIT 1
      `,
      )
      .get(payment.payment_batch_id) as any;

    expect(movement.cancelled_at).toBeNull();

    const reverseMovement = db
      .prepare(
        `
        SELECT *
        FROM cash_movements

        WHERE reference_type =
          'supplier_payment_cancel'

          AND reference_id = ?

        ORDER BY id DESC
        LIMIT 1
        `,
      )
      .get(payment.payment_batch_id) as any;

    expect(reverseMovement).toBeTruthy();
    expect(reverseMovement.direction).toBe('in');
    expect(Number(reverseMovement.amount)).toBe(200);
  });

  it('updates latest supplier payment and replaces its financial effects', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      paid_amount: 0,

      payment_method: 'cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    const payment = recordSupplierPayment({
      supplier_id: supplierId,

      purchase_id: purchase.purchaseId,

      amount: 200,

      payment_method: 'cash',

      actor_id: 1,
    });

    expect(getSupplierBalance(supplierId)).toBe(300);

    const result = updateSupplierPaymentBatch({
      batch_id: payment.payment_batch_id,

      amount: 75,

      payment_method: 'cash',

      notes: 'Corrected supplier payment',

      actor_id: 1,
    });

    expect(result.success).toBe(true);

    expect(result.old_amount).toBe(200);

    expect(result.new_amount).toBe(75);

    expect(result.batch_id).not.toBe(payment.payment_batch_id);

    expect(getSupplierBalance(supplierId)).toBe(425);

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(invoice.purchase.paid_amount).toBe(75);

    expect(invoice.purchase.remaining_amount).toBe(425);

    expect(invoice.purchase.payment_status).toBe('partial');

    const db = getDb();

    const oldBatch = db
      .prepare(
        `
      SELECT *

      FROM supplier_payment_batches

      WHERE id = ?
      `,
      )
      .get(payment.payment_batch_id) as any;

    expect(oldBatch.cancelled_at).toBeTruthy();

    expect(Number(oldBatch.replacement_batch_id)).toBe(result.batch_id);

    const newBatch = db
      .prepare(
        `
      SELECT *

      FROM supplier_payment_batches

      WHERE id = ?
      `,
      )
      .get(result.batch_id) as any;

    expect(Number(newBatch.amount)).toBe(75);

    expect(newBatch.cancelled_at).toBeNull();

    expect(newBatch.created_at).toBe(oldBatch.created_at);

    expect(Number(newBatch.created_by)).toBe(Number(oldBatch.created_by));

    const oldCashMovement = db
      .prepare(
        `
      SELECT *

      FROM cash_movements

      WHERE reference_type =
        'supplier_payment'

        AND reference_id = ?

      LIMIT 1
      `,
      )
      .get(payment.payment_batch_id) as any;

    expect(oldCashMovement.cancelled_at).toBeNull();

    const reverseMovement = db
      .prepare(
        `
        SELECT *
        FROM cash_movements

        WHERE reference_type =
          'supplier_payment_update_reverse'

          AND reference_id = ?

        ORDER BY id DESC
        LIMIT 1
        `,
      )
      .get(payment.payment_batch_id) as any;

    expect(reverseMovement).toBeTruthy();
    expect(reverseMovement.direction).toBe('in');
    expect(Number(reverseMovement.amount)).toBe(200);

    const newCashMovement = db
      .prepare(
        `
      SELECT *

      FROM cash_movements

      WHERE reference_type =
        'supplier_payment'

        AND reference_id = ?

      LIMIT 1
      `,
      )
      .get(result.batch_id) as any;

    expect(newCashMovement.cancelled_at).toBeNull();

    expect(Number(newCashMovement.amount)).toBe(75);
  });

  it('blocks cancelling older supplier payment when a newer active payment exists', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    const firstPayment = recordSupplierPayment({
      supplier_id: supplierId,

      purchase_id: purchase.purchaseId,

      amount: 100,

      payment_method: 'cash',

      actor_id: 1,
    });

    recordSupplierPayment({
      supplier_id: supplierId,

      purchase_id: purchase.purchaseId,

      amount: 100,

      payment_method: 'cash',

      actor_id: 1,
    });

    expect(() =>
      cancelSupplierPaymentBatch({
        batch_id: firstPayment.payment_batch_id,

        reason: 'Old payment',

        actor_id: 1,
      }),
    ).toThrow('لا يمكن تعديل أو إلغاء الدفعة لوجود دفعة أحدث للمورد');
  });

  it('blocks supplier payment mutation when a newer invoice-time payment exists', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const firstPurchase = createPurchaseInvoice({
      supplier_id: supplierId,
      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    const manualPayment = recordSupplierPayment({
      supplier_id: supplierId,

      purchase_id: firstPurchase.purchaseId,

      amount: 100,

      payment_method: 'cash',

      actor_id: 1,
    });

    createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 50,

      payment_method: 'cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 100,
        },
      ],
    });

    expect(() =>
      cancelSupplierPaymentBatch({
        batch_id: manualPayment.payment_batch_id,

        reason: 'Old payment',

        actor_id: 1,
      }),
    ).toThrow('لا يمكن تعديل أو إلغاء الدفعة لوجود دفعة أحدث للمورد');
  });

  it('blocks purchase cancellation when legacy manual supplier payment exists', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      paid_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    const db = getDb();

    db.prepare(
      `
    INSERT INTO supplier_payments (
      supplier_id,
      purchase_id,
      amount,
      payment_method,
      notes
    )
    VALUES (?, ?, ?, ?, ?)
    `,
    ).run(
      supplierId,
      purchase.purchaseId,
      100,
      'cash',
      'Legacy manual supplier payment',
    );

    expect(() =>
      cancelPurchaseInvoice({
        purchase_id: purchase.purchaseId,
        reason: 'Cancel test',
        actor_id: 1,
      }),
    ).toThrow('لا يمكن إلغاء فاتورة الشراء لأنها تحتوي على دفعة مورد لاحقة');
  });

  it('records full supplier payment and clears supplier balance', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      paid_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    expect(getSupplierBalance(supplierId)).toBe(500);

    const payment = recordSupplierPayment({
      supplier_id: supplierId,
      purchase_id: purchase.purchaseId,
      amount: 500,
      payment_method: 'cash',
      actor_id: 1,
      notes: 'Full supplier payment',
    });

    expect(payment.ok).toBe(true);

    expect(getSupplierBalance(supplierId)).toBe(0);
    expect(getCashMovementTotal('out')).toBe(500);
    expect(getSupplierPaymentsCount(supplierId)).toBe(1);
  });

  it('rejects supplier payment with invalid amount', () => {
    const supplierId = createTestSupplier();

    expect(() =>
      recordSupplierPayment({
        supplier_id: supplierId,
        amount: 0,
        payment_method: 'cash',
        actor_id: 1,
      }),
    ).toThrow();
  });

  it('rejects supplier payment for missing supplier', () => {
    expect(() =>
      recordSupplierPayment({
        supplier_id: 999999,
        amount: 100,
        payment_method: 'cash',
        actor_id: 1,
      }),
    ).toThrow('المورد غير موجود');
  });

  it('rejects supplier payment greater than supplier balance', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    createPurchaseInvoice({
      supplier_id: supplierId,
      paid_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    expect(getSupplierBalance(supplierId)).toBe(500);

    expect(() =>
      recordSupplierPayment({
        supplier_id: supplierId,
        amount: 700,
        payment_method: 'cash',
        actor_id: 1,
      }),
    ).toThrow('قيمة الدفع أكبر من المديونية المحددة');

    expect(getSupplierBalance(supplierId)).toBe(500);
    expect(getCashMovementTotal('out')).toBe(0);
  });

  it('returns supplier statement with purchases and payments', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 100,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    recordSupplierPayment({
      supplier_id: supplierId,
      purchase_id: purchase.purchaseId,
      actor_id: 1,
      amount: 200,
      payment_method: 'cash',
      notes: 'Second payment',
    });

    const statement = getSupplierStatement(supplierId) as any;

    expect(statement.supplier.id).toBe(supplierId);
    expect(statement.purchases.length).toBeGreaterThanOrEqual(1);
    expect(statement.payments.length).toBeGreaterThanOrEqual(2);
    expect(getSupplierBalance(supplierId)).toBe(200);
  });

  it('filters purchase invoices by payment state', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const paid = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 100,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 100,
        },
      ],
    });

    const partial = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 50,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 100,
        },
      ],
    });

    const unpaid = createPurchaseInvoice({
      supplier_id: supplierId,
      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 100,
        },
      ],
    });

    const paidResult = listPurchaseInvoices({
      payment_filter: 'paid',
    }) as any;

    expect(paidResult.rows.map((row: any) => row.id)).toEqual([
      paid.purchaseId,
    ]);

    const unpaidResult = listPurchaseInvoices({
      payment_filter: 'unpaid',
    }) as any;

    const unpaidIds = unpaidResult.rows.map((row: any) => row.id);

    expect(unpaidIds).toContain(partial.purchaseId);

    expect(unpaidIds).toContain(unpaid.purchaseId);

    expect(unpaidIds).not.toContain(paid.purchaseId);
  });

  it('keeps purchase and supplier cash history immutable across shifts', () => {
    const db = getDb();

    /*
     * جهز درج بـ1000 عن طريق
     * إغلاق الشفت الحالي وفتح واحد
     * بالجرد الفعلي.
     */
    const firstOpen = getOpenCashShift()!;

    closeCashShift({
      shift_id: firstOpen.id,
      closing_counted_amount: 0,
      left_for_next_shift: 0,
      closed_by: 1,
    });

    const shift1 = openCashShift({
      opening_counted_amount: 1000,
      opened_by: 1,
    });

    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      actor_id: 1,

      supplier_id: supplierId,

      paid_amount: 200,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 2,

          unit_cost: 150,
        },
      ],
    });

    expect(purchase.shift_id).toBe(shift1.id);

    const purchaseMovement = db
      .prepare(
        `
      SELECT *
      FROM cash_movements
      WHERE reference_type =
        'purchase_invoice'
        AND reference_id = ?
      LIMIT 1
    `,
      )
      .get(purchase.purchaseId) as any;

    expect(Number(purchaseMovement.shift_id)).toBe(shift1.id);

    closeCashShift({
      shift_id: shift1.id,
      closing_counted_amount: 800,
      left_for_next_shift: 800,
      closed_by: 1,
    });

    const shift2 = openCashShift({
      opening_counted_amount: 800,
      opened_by: 1,
    });

    const cancelled = cancelPurchaseInvoice({
      purchase_id: purchase.purchaseId,

      reason: 'إلغاء في شفت جديد',

      actor_id: 1,
    });

    expect(cancelled.cancelled_shift_id).toBe(shift2.id);

    const cancelledPurchaseRow = db
      .prepare(
        `
    SELECT
      cancelled_by,
      cancelled_shift_id,
      cancel_reason

    FROM purchase_invoices

    WHERE id = ?
    `,
      )
      .get(purchase.purchaseId) as any;

    expect(Number(cancelledPurchaseRow.cancelled_by)).toBe(1);

    expect(Number(cancelledPurchaseRow.cancelled_shift_id)).toBe(shift2.id);

    expect(cancelledPurchaseRow.cancel_reason).toBe('إلغاء في شفت جديد');

    /*
     * حركة الدفع الأصلية لا تلغى.
     */
    const originalAfterCancel = db
      .prepare(
        `
      SELECT
        cancelled_at,
        shift_id
      FROM cash_movements
      WHERE id = ?
    `,
      )
      .get(purchaseMovement.id) as any;

    expect(originalAfterCancel.cancelled_at).toBeNull();

    expect(Number(originalAfterCancel.shift_id)).toBe(shift1.id);

    const reverse = db
      .prepare(
        `
      SELECT *
      FROM cash_movements
      WHERE reference_type =
        'purchase_cancel'
        AND reference_id = ?
      ORDER BY id DESC
      LIMIT 1
    `,
      )
      .get(purchase.purchaseId) as any;

    expect(reverse.direction).toBe('in');

    expect(Number(reverse.amount)).toBe(200);

    expect(Number(reverse.shift_id)).toBe(shift2.id);
  });

  it('updates purchase invoice in place and preserves its creation identity', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      paid_amount: 0,

      actor_id: 1,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 2,

          unit_cost: 100,
        },
      ],
    });

    const before = getPurchaseInvoice(purchase.purchaseId) as any;

    const result = updatePurchaseInvoice({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      reason: 'Correct purchase invoice',

      supplier_id: supplierId,

      sub_total: 360,

      discount_type: 'amount',

      discount_input: 0,

      discount_value: 0,

      paid_amount: 60,

      payment_method: 'store_cash',

      notes: 'Corrected purchase',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 3,

          unit_cost: 120,
        },
      ],
    });

    expect(result.ok).toBe(true);

    expect(result.purchase_id).toBe(purchase.purchaseId);

    const after = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(after.purchase.id).toBe(before.purchase.id);

    expect(after.purchase.created_at).toBe(before.purchase.created_at);

    expect(Number(after.purchase.total_amount)).toBe(360);

    expect(Number(after.purchase.paid_amount)).toBe(60);

    expect(Number(after.purchase.remaining_amount)).toBe(300);

    expect(after.purchase.payment_status).toBe('partial');

    expect(after.items).toHaveLength(1);

    expect(Number(after.items[0].quantity)).toBe(3);

    expect(Number(after.items[0].unit_cost)).toBe(120);

    expect(getStockByBarcode('PURCHASE001')).toBe(3);

    expect(getSupplierTotalPurchased(supplierId)).toBe(360);

    expect(getSupplierBalance(supplierId)).toBe(300);

    expect(
      (getVariantByBarcode('PURCHASE001') as PurchaseVariantTestRow).buy_price,
    ).toBe(120);

    const editedCostState = getVariantCostState('PURCHASE001');

    expect(Number(editedCostState.average_cost)).toBe(120);

    expect(Number(editedCostState.inventory_value)).toBe(360);
  });

  it('recalculates weighted average when correcting a purchase cost', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct(10);

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 10,

          unit_cost: 200,
        },
      ],
    });

    expect(getVariantCostState('PURCHASE001')).toMatchObject({
      buy_price: 200,
      average_cost: 150,
      inventory_value: 3000,
    });

    updatePurchaseInvoice({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      reason: 'Correct purchase cost',

      supplier_id: supplierId,

      sub_total: 2200,

      discount_type: 'amount',

      discount_input: 0,

      discount_value: 0,

      paid_amount: 0,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 10,

          unit_cost: 220,
        },
      ],
    });

    const costState = getVariantCostState('PURCHASE001');

    expect(Number(costState.buy_price)).toBe(220);

    expect(Number(costState.average_cost)).toBe(160);

    expect(Number(costState.inventory_value)).toBe(3200);
  });

  it('removes purchase returns at their purchase cost and restores the same value on cancellation', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct(10);

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 10,

          unit_cost: 200,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const purchaseReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(invoice.items[0].id),

          quantity: 2,
        },
      ],
    });

    let state = getVariantCostState('PURCHASE001');

    /*
     * قبل المرتجع:
     * 10×100 + 10×200 = 3000
     *
     * رجعنا للمورد:
     * 2×200 = 400
     */
    expect(Number(state.stock)).toBe(18);

    expect(Number(state.inventory_value)).toBe(2600);

    expect(Number(state.average_cost)).toBe(144.44);

    cancelPurchaseReturn({
      return_id: purchaseReturn.return_id,

      reason: 'Undo return',

      actor_id: 1,
    });

    state = getVariantCostState('PURCHASE001');

    expect(Number(state.stock)).toBe(20);

    expect(Number(state.inventory_value)).toBe(3000);

    expect(Number(state.average_cost)).toBe(150);
  });

  it('corrects a purchase after part of its stock was sold without changing historical sale cost', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 10,

          unit_cost: 100,
        },
      ],
    });

    /*
     * نحاكي إن 5 قطع خرجت
     * بالفعل بتكلفتها التاريخية.
     */
    const db = getDb();

    db.prepare(
      `
    INSERT INTO stock_movements (
      variant_id,
      type,
      quantity,
      unit_cost,
      cost_value,
      reference_id,
      reference_type,
      notes
    )

    VALUES (
      ?,
      'out',
      5,
      100,
      500,
      NULL,
      'test_sale_snapshot',
      'Test historical sale'
    )
    `,
    ).run(variant.variant_id);

    db.prepare(
      `
    UPDATE product_variants

    SET
      average_cost = 100,
      inventory_value = 500

    WHERE id = ?
    `,
    ).run(variant.variant_id);

    updatePurchaseInvoice({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      reason: 'Correct historical purchase price',

      supplier_id: supplierId,

      sub_total: 1200,

      discount_type: 'amount',

      discount_input: 0,

      discount_value: 0,

      paid_amount: 0,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 10,

          unit_cost: 120,
        },
      ],
    });

    const state = getVariantCostState('PURCHASE001');

    /*
     * إجمالي تكلفة الشراء الصحيحة = 1200
     * COGS التاريخي المثبت = 500
     *
     * إذن قيمة المخزون الباقي = 700
     * وعدده = 5
     *
     * المتوسط الحالي = 140
     */
    expect(Number(state.stock)).toBe(5);

    expect(Number(state.inventory_value)).toBe(700);

    expect(Number(state.average_cost)).toBe(140);

    expect(Number(state.buy_price)).toBe(120);
  });

  it('blocks purchase edit after supplier payment history exists', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      paid_amount: 0,

      actor_id: 1,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    recordSupplierPayment({
      supplier_id: supplierId,

      purchase_id: purchase.purchaseId,

      amount: 100,

      payment_method: 'store_cash',

      actor_id: 1,
    });

    expect(() =>
      updatePurchaseInvoice({
        purchase_id: purchase.purchaseId,

        actor_id: 1,

        reason: 'Should fail',

        supplier_id: supplierId,

        sub_total: 500,

        discount_type: 'amount',

        discount_input: 0,

        discount_value: 0,

        paid_amount: 0,

        payment_method: 'store_cash',

        items: [
          {
            variant_id: variant.variant_id,

            quantity: 5,

            unit_cost: 100,
          },
        ],
      }),
    ).toThrow('سجل دفعات مورد لاحقة');
  });

  it('cancels purchase return and restores stock supplier debt and invoice state', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      paid_amount: 0,

      actor_id: 1,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    const purchaseReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(
            (getPurchaseInvoice(purchase.purchaseId) as any).items[0].id,
          ),

          quantity: 2,
        },
      ],
    });

    expect(getStockByBarcode('PURCHASE001')).toBe(3);

    expect(getSupplierBalance(supplierId)).toBe(300);

    const cancelled = cancelPurchaseReturn({
      return_id: purchaseReturn.return_id,

      reason: 'Wrong purchase return',

      actor_id: 1,
    });

    expect(cancelled.ok).toBe(true);

    expect(getStockByBarcode('PURCHASE001')).toBe(5);

    expect(getSupplierBalance(supplierId)).toBe(500);

    expect(getSupplierTotalPurchased(supplierId)).toBe(500);

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.remaining_amount)).toBe(500);

    expect(invoice.purchase.payment_status).toBe('unpaid');

    expect(Number(invoice.items[0].returned_quantity)).toBe(0);

    expect(Number(invoice.items[0].returnable_quantity)).toBe(5);

    const oldReturn = getPurchaseReturn(purchaseReturn.return_id) as any;

    expect(oldReturn.return.cancelled_at).toBeTruthy();
  });

  it('requires LIFO cancellation for purchase returns', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      paid_amount: 0,

      actor_id: 1,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const purchaseItemId = Number(invoice.items[0].id);

    const firstReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: purchaseItemId,

          quantity: 1,
        },
      ],
    });

    const secondReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: purchaseItemId,

          quantity: 1,
        },
      ],
    });

    expect(() =>
      cancelPurchaseReturn({
        return_id: firstReturn.return_id,

        actor_id: 1,
      }),
    ).toThrow('آخر مرتجع شراء فعال');

    expect(() =>
      cancelPurchaseReturn({
        return_id: secondReturn.return_id,

        actor_id: 1,
      }),
    ).not.toThrow();
  });

  it('updates latest purchase return by cancelling it and creating a replacement', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      paid_amount: 0,

      actor_id: 1,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const purchaseItemId = Number(invoice.items[0].id);

    const firstReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: purchaseItemId,

          quantity: 1,
        },
      ],
    });

    const updated = updatePurchaseReturn({
      return_id: firstReturn.return_id,

      actor_id: 1,

      reason: 'Correct quantity',

      refund_mode: 'credit',

      notes: 'Corrected return',

      items: [
        {
          purchase_item_id: purchaseItemId,

          quantity: 2,
        },
      ],
    });

    expect(updated.edited).toBe(true);

    expect(updated.return_id).not.toBe(firstReturn.return_id);

    const oldReturn = getPurchaseReturn(firstReturn.return_id) as any;

    expect(oldReturn.return.cancelled_at).toBeTruthy();

    expect(Number(oldReturn.return.replacement_return_id)).toBe(
      updated.return_id,
    );

    const currentInvoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(currentInvoice.items[0].returned_quantity)).toBe(2);

    expect(Number(currentInvoice.items[0].returnable_quantity)).toBe(3);

    expect(getStockByBarcode('PURCHASE001')).toBe(3);

    expect(getSupplierBalance(supplierId)).toBe(300);
  });

  it('blocks purchase edit even when its return history was cancelled', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      paid_amount: 0,

      actor_id: 1,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 2,

          unit_cost: 100,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const purchaseReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(invoice.items[0].id),

          quantity: 1,
        },
      ],
    });

    cancelPurchaseReturn({
      return_id: purchaseReturn.return_id,

      actor_id: 1,
    });

    expect(() =>
      updatePurchaseInvoice({
        purchase_id: purchase.purchaseId,

        actor_id: 1,

        reason: 'Should remain blocked',

        supplier_id: supplierId,

        sub_total: 200,

        discount_type: 'amount',

        discount_input: 0,

        discount_value: 0,

        paid_amount: 0,

        payment_method: 'store_cash',

        items: [
          {
            variant_id: variant.variant_id,

            quantity: 2,

            unit_cost: 100,
          },
        ],
      }),
    ).toThrow('سجل مرتجعات شراء سابق');
  });

  it('rejects duplicate variants in a purchase invoice', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    expect(() =>
      createPurchaseInvoice({
        supplier_id: supplierId,

        paid_amount: 0,

        actor_id: 1,

        items: [
          {
            variant_id: variant.variant_id,

            quantity: 1,

            unit_cost: 100,
          },
          {
            variant_id: variant.variant_id,

            quantity: 1,

            unit_cost: 100,
          },
        ],
      }),
    ).toThrow('صنف مكرر');
  });

  it('rejects duplicate variants when editing a purchase invoice and keeps original state', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      paid_amount: 0,

      actor_id: 1,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 2,

          unit_cost: 100,
        },
      ],
    });

    const before = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(getStockByBarcode('PURCHASE001')).toBe(2);

    expect(getSupplierBalance(supplierId)).toBe(200);

    expect(() =>
      updatePurchaseInvoice({
        purchase_id: purchase.purchaseId,

        actor_id: 1,

        reason: 'Reject duplicate purchase lines',

        supplier_id: supplierId,

        sub_total: 300,

        discount_type: 'amount',

        discount_input: 0,

        discount_value: 0,

        paid_amount: 0,

        payment_method: 'store_cash',

        notes: 'Should not be saved',

        items: [
          {
            variant_id: variant.variant_id,

            quantity: 1,

            unit_cost: 150,
          },
          {
            variant_id: variant.variant_id,

            quantity: 1,

            unit_cost: 150,
          },
        ],
      }),
    ).toThrow('يوجد صنف مكرر أو غير صحيح داخل الفاتورة');

    const after = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(after.purchase.id).toBe(before.purchase.id);

    expect(after.purchase.created_at).toBe(before.purchase.created_at);

    expect(Number(after.purchase.total_amount)).toBe(200);

    expect(Number(after.purchase.paid_amount)).toBe(0);

    expect(Number(after.purchase.remaining_amount)).toBe(200);

    expect(after.purchase.payment_status).toBe('unpaid');

    expect(after.items).toHaveLength(1);

    expect(Number(after.items[0].quantity)).toBe(2);

    expect(Number(after.items[0].unit_cost)).toBe(100);

    expect(getStockByBarcode('PURCHASE001')).toBe(2);

    expect(getSupplierBalance(supplierId)).toBe(200);

    expect(getSupplierTotalPurchased(supplierId)).toBe(200);

    const costState = getVariantCostState('PURCHASE001');

    expect(Number(costState.buy_price)).toBe(100);

    expect(Number(costState.average_cost)).toBe(100);

    expect(Number(costState.inventory_value)).toBe(200);
  });

  it('rejects duplicate lines in the same purchase return', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      paid_amount: 0,

      actor_id: 1,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const itemId = Number(invoice.items[0].id);

    expect(() =>
      createPurchaseReturn({
        purchase_id: purchase.purchaseId,

        actor_id: 1,

        refund_mode: 'credit',

        items: [
          {
            purchase_item_id: itemId,

            quantity: 4,
          },
          {
            purchase_item_id: itemId,

            quantity: 4,
          },
        ],
      }),
    ).toThrow('مكرر');

    expect(getStockByBarcode('PURCHASE001')).toBe(5);
  });

  it('includes supplier aging in the statement', () => {
    const db = getDb();

    const supplierId = createTestSupplier();

    const insertPurchase = db.prepare(
      `
        INSERT INTO purchase_invoices (
          supplier_id,

          total_amount,

          remaining_amount,

          payment_status,

          business_date
        )

        VALUES (
          ?,
          ?,
          ?,
          'unpaid',
          date(
            'now',
            'localtime',
            ?
          )
        )
        `,
    );

    insertPurchase.run(supplierId, 150, 150, '-5 days');

    insertPurchase.run(supplierId, 250, 250, '-45 days');

    insertPurchase.run(supplierId, 350, 350, '-75 days');

    insertPurchase.run(supplierId, 450, 450, '-120 days');

    db.prepare(
      `
      UPDATE suppliers

      SET balance = 1200

      WHERE id = ?
      `,
    ).run(supplierId);

    const statement = getSupplierStatement(supplierId, 1) as any;

    expect(statement.summary.aging).toEqual({
      days_0_30: 150,

      days_31_60: 250,

      days_61_90: 350,

      days_90_plus: 450,

      total: 1200,
      supplier_credit: 0,

      net_total: 1200,
    });

    expect(statement.summary.balance).toBe(1200);
  });

  it('snapshots supplier credit terms into purchase due date', () => {
    const db = getDb();

    const variant = seedPurchaseProduct();

    const supplierId = createTestSupplier();

    db.prepare(
      `
      UPDATE suppliers

      SET credit_days = 45

      WHERE id = ?
      `,
    ).run(supplierId);

    const purchase = createPurchaseInvoice({
      actor_id: 1,

      supplier_id: supplierId,

      paid_amount: 0,

      payment_method: 'cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 100,
        },
      ],
    });

    const saved = db
      .prepare(
        `
        SELECT
          business_date,
          due_date

        FROM purchase_invoices

        WHERE id = ?
        `,
      )
      .get(purchase.purchaseId) as {
      business_date: string;
      due_date: string | null;
    };

    const expected = db
      .prepare(
        `
        SELECT
          date(
            ?,
            '+45 days'
          ) AS due_date
        `,
      )
      .get(saved.business_date) as {
      due_date: string;
    };

    expect(purchase.due_date).toBe(expected.due_date);

    expect(saved.due_date).toBe(expected.due_date);

    db.prepare(
      `
      UPDATE suppliers

      SET credit_days = 10

      WHERE id = ?
      `,
    ).run(supplierId);

    const edited = updatePurchaseInvoice({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      reason: 'Verify due date snapshot',

      supplier_id: supplierId,

      paid_amount: 0,

      sub_total: 100,

      discount_type: 'amount',

      discount_input: 0,

      discount_value: 0,

      payment_method: 'cash',

      notes: null,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 1,

          unit_cost: 100,
        },
      ],
    });

    expect(edited.due_date).toBe(expected.due_date);

    const afterEdit = db
      .prepare(
        `
        SELECT due_date

        FROM purchase_invoices

        WHERE id = ?
        `,
      )
      .get(purchase.purchaseId) as {
      due_date: string | null;
    };

    expect(afterEdit.due_date).toBe(expected.due_date);
  });

  it('includes supplier due summary in statement', () => {
    const db = getDb();

    const supplierId = createTestSupplier();

    db.prepare(
      `
      INSERT INTO purchase_invoices (
        supplier_id,
        total_amount,
        remaining_amount,
        payment_status,
        business_date,
        due_date
      )

      VALUES (
        ?,
        250,
        250,
        'unpaid',
        date(
          'now',
          'localtime'
        ),
        date(
          'now',
          'localtime',
          '-2 days'
        )
      )
      `,
    ).run(supplierId);

    db.prepare(
      `
      UPDATE suppliers

      SET balance = 250

      WHERE id = ?
      `,
    ).run(supplierId);

    const statement = getSupplierStatement(supplierId, 1) as any;

    expect(statement.summary.due.overdue).toBe(250);

    expect(statement.summary.due.total_open).toBe(250);
  });

  it('keeps entered unit cost as the purchase snapshot while inventory uses the discounted cost', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      sub_total: 675,

      discount_type: 'percent',

      discount_input: 25,

      discount_value: 1,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 8,

          unit_cost: 84.375,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.sub_total)).toBe(675);

    expect(Number(invoice.purchase.exact_total_amount)).toBe(506.25);

    expect(Number(invoice.purchase.total_amount)).toBe(506.25);
    expect(Number(invoice.purchase.discount_input)).toBe(25);

    expect(Number(invoice.purchase.discount_value)).toBe(168.75);
    /*
     * السعر الأصلي لا يتغير بسبب الخصم.
     */
    expect(Number(invoice.items[0].unit_cost)).toBe(84.375);

    /*
     * القيمة الفعلية للبند بعد الخصم.
     */
    expect(Number(invoice.items[0].line_total)).toBe(506.25);

    const state = getVariantCostState('PURCHASE001');

    expect(Number(state.stock)).toBe(8);

    expect(Number(state.inventory_value)).toBe(506.25);

    expect(Number(state.average_cost)).toBe(63.28);

    /*
     * سعر الشراء المعروض يظل
     * السعر الذي أدخله المستخدم.
     */
    expect(Number(state.buy_price)).toBe(84.375);

    expect(getSupplierBalance(supplierId)).toBe(506.25);
  });

  it.each([
    {
      type: 'percent',
      input: 15,
      discount: 1480.2,
      subtotal: 9868,
      total: 8387.8,
      unitCost: 8387.8,
      unsafe: true,
    },
    {
      type: 'amount',
      input: 540,
      discount: 540,
      subtotal: 9510,
      total: 8970,
      unitCost: 8970,
      unsafe: true,
    },
    {
      type: 'percent',
      input: 10,
      discount: 100,
      subtotal: 1000,
      total: 900,
      unitCost: 1000,
      unsafe: false,
    },
    {
      type: 'amount',
      input: 50,
      discount: 50,
      subtotal: 1000,
      total: 950,
      unitCost: 1000,
      unsafe: false,
    },
    {
      type: 'amount',
      input: 0,
      discount: 0,
      subtotal: 24710.54,
      total: 24710.54,
      unitCost: 24710.6145,
      unsafe: false,
    },
  ])(
    'checks stored purchase discount compatibility: $type / $total',
    (scenario) => {
      expect(
        hasUnsafeStoredPurchaseDiscount(
          {
            sub_total: scenario.subtotal,
            total_amount: scenario.total,
            discount_type: scenario.type,
            discount_input: scenario.input,
            discount_value: scenario.discount,
          },
          [
            {
              variant_id: 1,
              quantity: 1,
              unit_cost: scenario.unitCost,
            },
          ],
        ),
      ).toBe(scenario.unsafe);
    },
  );

  it('blocks legacy double-discount edits without changing financial data', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      discount_type: 'percent',
      discount_input: 10,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 2,
          unit_cost: 100,
        },
      ],
    });

    expect(purchase.total_amount).toBe(180);

    // Simulate legacy storage of already-discounted unit cost.
    getDb()
      .prepare('UPDATE purchase_items SET unit_cost = ? WHERE purchase_id = ?')
      .run(90, purchase.purchaseId);

    const before = getPurchaseInvoice(purchase.purchaseId) as any;

    const inventoryBefore = getVariantCostState('PURCHASE001');

    const supplierBalanceBefore = getSupplierBalance(supplierId);

    const totalPurchasedBefore = getSupplierTotalPurchased(supplierId);

    expect(() =>
      updatePurchaseInvoice({
        purchase_id: purchase.purchaseId,
        actor_id: 1,
        reason: 'Attempt to edit legacy discounted purchase',
        supplier_id: supplierId,
        paid_amount: 0,
        discount_type: 'percent',
        discount_input: 10,
        items: [
          {
            variant_id: variant.variant_id,
            quantity: 2,
            unit_cost: 90,
          },
        ],
      }),
    ).toThrow(UNSAFE_LEGACY_PURCHASE_MESSAGE);

    const after = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(after.purchase).toEqual(before.purchase);
    expect(after.items).toEqual(before.items);

    expect(getVariantCostState('PURCHASE001')).toEqual(inventoryBefore);

    expect(getSupplierBalance(supplierId)).toBe(supplierBalanceBefore);

    expect(getSupplierTotalPurchased(supplierId)).toBe(totalPurchasedBefore);

    expectSupplierAccountingInvariant(supplierId);
  });

  it('recalculates purchase discount server-side when editing an invoice', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 8,

          unit_cost: 84.375,
        },
      ],
    });

    updatePurchaseInvoice({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      reason: 'Correct purchase discount',

      supplier_id: supplierId,

      discount_type: 'percent',

      discount_input: 25,

      /*
       * قيمة مزورة عمدًا.
       * الـBackend يجب ألا يعتمد عليها.
       */
      discount_value: 1,

      paid_amount: 0,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 8,

          unit_cost: 84.375,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.sub_total)).toBe(675);

    expect(Number(invoice.purchase.discount_input)).toBe(25);

    expect(Number(invoice.purchase.discount_value)).toBe(168.75);

    expect(Number(invoice.purchase.total_amount)).toBe(506.25);

    expect(Number(invoice.items[0].unit_cost)).toBe(84.375);

    expect(Number(invoice.items[0].line_total)).toBe(506.25);

    const state = getVariantCostState('PURCHASE001');

    expect(Number(state.inventory_value)).toBe(506.25);
  });

  function sellPrecisionTestPiece(
    variant: PurchaseVariantTestRow,
    price: number,
  ) {
    return createSale({
      user_id: 1,
      customer_id: null,
      sub_total: price,
      discount_value: 0,
      grand_total: price,
      change_amount: 0,
      payment_method: 'cash',
      paid: price,
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 1,
          unit_price: price,
        },
      ],
    });
  }

  function changePrecisionTestBuyPrice(
    variant: PurchaseVariantTestRow,
    price: number,
  ) {
    updateVariant({
      id: variant.variant_id,
      barcode: variant.barcode,
      size: variant.size,
      color: variant.color,
      buy_price: price,
      sell_price: variant.sell_price,
      min_stock: variant.min_stock,
      is_active: variant.is_active,
    });
  }

  function getPrecisionTestSales(variantId: number) {
    return getDb()
      .prepare(
        'SELECT cost_value, line_total FROM sale_items WHERE variant_id = ? ORDER BY id',
      )
      .all(variantId) as Array<{
      cost_value: number;
      line_total: number;
    }>;
  }

  it.each([
    { sourcePrice: 200, adjustment: 500 },
    { sourcePrice: 100, adjustment: -500 },
  ])(
    'reconciles mixed inventory purchase returns: $sourcePrice',
    (scenario) => {
      const supplierId = createTestSupplier();
      const variant = seedPurchaseProduct();

      const purchaseAt = (unitCost: number) =>
        createPurchaseInvoice({
          supplier_id: supplierId,
          actor_id: 1,
          paid_amount: 0,
          items: [
            {
              variant_id: variant.variant_id,
              quantity: 10,
              unit_cost: unitCost,
            },
          ],
        });

      const first = purchaseAt(200);
      const second = purchaseAt(100);

      expect(getVariantCostState('PURCHASE001').inventory_value).toBe(3000);

      for (let i = 0; i < 10; i += 1) {
        sellPrecisionTestPiece(variant, 250);
      }

      const before = getVariantCostState('PURCHASE001');

      expect(before.stock).toBe(10);
      expect(before.inventory_value).toBe(1500);
      expect(before.average_cost).toBe(150);

      const historicalSales = getPrecisionTestSales(variant.variant_id);

      const profitBefore = getReportsSummary().summary.final_net_profit;

      const source = scenario.sourcePrice === 200 ? first : second;

      const details = getPurchaseInvoice(source.purchaseId) as any;

      const createReturn = () =>
        createPurchaseReturn({
          purchase_id: source.purchaseId,
          actor_id: 1,
          refund_mode: 'credit',
          items: [
            {
              purchase_item_id: Number(details.items[0].id),
              quantity: 10,
            },
          ],
        });

      const result = createReturn();

      expect(result.total_amount).toBe(scenario.sourcePrice * 10);

      expect(result.inventory_cost).toBe(1500);

      expect(result.cost_adjustment).toBe(scenario.adjustment);

      const stored = getPurchaseReturn(result.return_id) as any;

      expect(stored.items[0].line_total).toBe(scenario.sourcePrice * 10);

      expect(stored.items[0].inventory_cost).toBe(1500);

      const empty = getVariantCostState('PURCHASE001');

      expect(empty.stock).toBe(0);
      expect(empty.inventory_value).toBe(0);

      expect(getSupplierBalance(supplierId)).toBe(3000 - result.total_amount);

      expect(getReportsSummary().summary.final_net_profit).toBeCloseTo(
        profitBefore + scenario.adjustment,
        8,
      );

      expectSupplierAccountingInvariant(supplierId);

      cancelPurchaseReturn({
        return_id: result.return_id,
        actor_id: 1,
        reason: 'Restore actual mixed inventory cost',
      });

      const restored = getVariantCostState('PURCHASE001');

      expect(restored.stock).toBe(10);
      expect(restored.inventory_value).toBe(1500);
      expect(restored.average_cost).toBe(150);

      expect(getSupplierBalance(supplierId)).toBe(3000);

      expect(getReportsSummary().summary.final_net_profit).toBeCloseTo(
        profitBefore,
        8,
      );

      expect(getPrecisionTestSales(variant.variant_id)).toEqual(
        historicalSales,
      );

      const replacement = createReturn();

      expect(replacement.inventory_cost).toBe(1500);

      expect(replacement.cost_adjustment).toBe(scenario.adjustment);

      expectSupplierAccountingInvariant(supplierId);
    },
  );

  it('reconciles the full mixed-cost financial lifecycle without changing historical sale costs', () => {
    const db = getDb();
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const purchaseAt = (
      variantId: number,
      quantity: number,
      unitCost: number,
    ) =>
      createPurchaseInvoice({
        supplier_id: supplierId,
        actor_id: 1,
        paid_amount: 0,
        items: [
          {
            variant_id: variantId,
            quantity,
            unit_cost: unitCost,
          },
        ],
      });

    const stock = () => getVariantCostState('PURCHASE001');

    const expectStock = (quantity: number, value: number) => {
      expect(stock().stock).toBe(quantity);
      expect(stock().inventory_value).toBe(value);
      expect(stock().average_cost).toBe(
        quantity > 0 ? Number((value / quantity).toFixed(2)) : 0,
      );
    };

    const expectProfit = (profit: number) => {
      expect(getReportsSummary().summary.final_net_profit).toBeCloseTo(
        profit,
        8,
      );
    };

    const adjustment = (referenceType: string, referenceId: number) =>
      Number(
        (
          db
            .prepare(
              'SELECT ROUND(IFNULL(SUM(reversal_cost_adjustment), 0), 2) AS value FROM stock_movements WHERE reference_type = ? AND reference_id = ?',
            )
            .get(referenceType, referenceId) as { value: number }
        ).value,
      );

    // A: Purchase and sell using weighted-average cost.

    const first = purchaseAt(variant.variant_id, 10, 200);

    const second = purchaseAt(variant.variant_id, 10, 100);

    expectStock(20, 3000);

    const originalSales = [];

    for (let i = 0; i < 10; i += 1) {
      originalSales.push(sellPrecisionTestPiece(variant, 250));
    }

    expectStock(10, 1500);
    expectProfit(1000);

    const originalSnapshots = getPrecisionTestSales(variant.variant_id);

    // B: Mixed-cost supplier return and reversal.

    const details = getPurchaseInvoice(second.purchaseId) as any;

    const supplierReturn = createPurchaseReturn({
      purchase_id: second.purchaseId,
      actor_id: 1,
      refund_mode: 'credit',
      items: [
        {
          purchase_item_id: Number(details.items[0].id),
          quantity: 10,
        },
      ],
    });

    expect(supplierReturn.total_amount).toBe(1000);
    expect(supplierReturn.inventory_cost).toBe(1500);
    expect(supplierReturn.cost_adjustment).toBe(-500);

    expectStock(0, 0);
    expectProfit(500);

    cancelPurchaseReturn({
      return_id: supplierReturn.return_id,
      actor_id: 1,
      reason: 'Undo mixed-cost purchase return',
    });

    expectStock(10, 1500);
    expectProfit(1000);

    // C: Edit purchase after part of its stock was sold.

    updatePurchaseInvoice({
      purchase_id: first.purchaseId,
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      reason: 'Correct mixed historical purchase cost',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 10,
          unit_cost: 10,
        },
      ],
    });

    expectStock(10, 800);

    expect(adjustment('purchase_edit_reversal', first.purchaseId)).toBe(1200);

    expectProfit(2200);

    // D: Cancel the corrected purchase.

    cancelPurchaseInvoice({
      purchase_id: first.purchaseId,
      actor_id: 1,
      reason: 'Cancel corrected mixed purchase',
    });

    expectStock(0, 0);

    expect(adjustment('purchase_cancel', first.purchaseId)).toBe(-700);

    expectProfit(1500);
    expect(getSupplierBalance(supplierId)).toBe(1000);

    // E: Sale return, sell returned item, buy cheaper stock,
    // and cancel the original sale return.

    const sale = originalSales[0];

    const receipt = getSaleReceipt(sale.saleId) as any;

    const saleReturn = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: 1,
      reason: 'Return historical item',
      items: [
        {
          sale_item_id: Number(receipt.items[0].id),
          variant_id: variant.variant_id,
          quantity: 1,
        },
      ],
    });

    expectStock(1, 150);

    sellPrecisionTestPiece(variant, 250);

    expectStock(0, 0);

    purchaseAt(variant.variant_id, 1, 40);

    cancelSaleReturn({
      return_id: saleReturn.returnId,
      actor_id: 1,
      reason: 'Cancel return against cheaper inventory',
    });

    expectStock(0, 0);

    expect(adjustment('sale_return_cancel', saleReturn.returnId)).toBe(110);

    expectProfit(1710);

    // F: Exchange another original sale.

    createProduct({
      name: 'Lifecycle Replacement Product',
      category_id: null,
      variants: [
        {
          barcode: 'LIFECYCLE-REPLACEMENT',
          size: 'L',
          color: 'Blue',
          buy_price: 70,
          sell_price: 300,
          min_stock: 0,
          opening_qty: 0,
        },
      ],
    });

    const replacement = getVariantByBarcode('LIFECYCLE-REPLACEMENT')!;

    const replacementPurchase = purchaseAt(replacement.variant_id, 1, 70);

    const exchangeSale = originalSales[1];

    const exchangeState = getSaleExchangeState(exchangeSale.saleId);

    const group = exchangeState.groups.find(
      (item: any) => item.group_kind === 'regular',
    );

    if (!group) {
      throw new Error('Regular exchange group missing');
    }

    const exchangeResult = createSaleExchange({
      original_sale_id: exchangeSale.saleId,
      user_id: 1,
      payment_method: 'store_cash',
      reason: 'Mixed-cost lifecycle exchange',
      items: [
        {
          promotion_unit_id: Number(group.units[0].id),
          new_variant_id: replacement.variant_id,
        },
      ],
    });

    expectStock(1, 150);

    sellPrecisionTestPiece(variant, 250);

    expectStock(0, 0);

    purchaseAt(variant.variant_id, 1, 20);

    cancelSaleExchange({
      exchange_id: exchangeResult.exchangeId,
      actor_id: 1,
      reason: 'Cancel mixed-cost exchange',
    });

    expectStock(0, 0);

    expect(adjustment('sale_exchange_cancel', exchangeResult.exchangeId)).toBe(
      130,
    );

    expect(getVariantByBarcode('LIFECYCLE-REPLACEMENT')?.stock).toBe(1);

    expectProfit(1940);

    cancelPurchaseInvoice({
      purchase_id: replacementPurchase.purchaseId,
      actor_id: 1,
      reason: 'Close complete lifecycle',
    });

    // G: Independent end-to-end reconciliation.

    expect(getVariantByBarcode('LIFECYCLE-REPLACEMENT')?.stock).toBe(0);

    expectStock(0, 0);

    const report = getReportsSummary();

    expect(report.summary.net_sales).toBeCloseTo(3000, 8);

    expect(report.summary.purchase_return_cost_adjustment).toBeCloseTo(0, 8);

    expect(report.summary.inventory_reversal_cost_adjustment).toBeCloseTo(
      740,
      8,
    );

    expect(report.summary.final_net_profit).toBeCloseTo(3000 - 1060, 8);

    expect(getSupplierBalance(supplierId)).toBe(1060);

    expect(getSupplierTotalPurchased(supplierId)).toBe(1060);

    expectSupplierAccountingInvariant(supplierId);

    expect(
      getPrecisionTestSales(variant.variant_id).slice(
        0,
        originalSnapshots.length,
      ),
    ).toEqual(originalSnapshots);

    const invalidInventory = db
      .prepare(
        'SELECT COUNT(*) AS count FROM product_variants WHERE inventory_value < -0.000000001 OR average_cost < -0.000000001',
      )
      .get() as { count: number };

    expect(invalidInventory.count).toBe(0);

    const undatedAdjustments = db
      .prepare(
        'SELECT COUNT(*) AS count FROM stock_movements WHERE reversal_cost_adjustment <> 0 AND reversal_business_date IS NULL',
      )
      .get() as { count: number };

    expect(undatedAdjustments.count).toBe(0);

    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({
      integrity_check: 'ok',
    });
  });

  it('preserves total profit across individual sales of precise purchases', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 6,
          unit_cost: 935 / 6,
        },
      ],
    });

    expect(purchase.total_amount).toBe(935);

    expect(getVariantCostState('PURCHASE001').inventory_value).toBe(935);

    sellPrecisionTestPiece(variant, 200);

    const before = getVariantCostState('PURCHASE001');

    expect(before.stock).toBe(5);

    changePrecisionTestBuyPrice(variant, 180);

    const after = getVariantCostState('PURCHASE001');

    expect(after.buy_price).toBe(180);
    expect(after.stock).toBe(before.stock);
    expect(after.average_cost).toBe(before.average_cost);
    expect(after.inventory_value).toBe(before.inventory_value);

    for (let i = 0; i < 5; i += 1) {
      sellPrecisionTestPiece(variant, 200);
    }

    const sales = getPrecisionTestSales(variant.variant_id);

    expect(sales).toHaveLength(6);

    const costCents = sales.reduce(
      (total, sale) => total + Math.round(Number(sale.cost_value) * 100),
      0,
    );

    const revenueCents = sales.reduce(
      (total, sale) => total + Math.round(Number(sale.line_total) * 100),
      0,
    );

    expect(costCents).toBe(93500);
    expect(revenueCents).toBe(120000);
    expect(revenueCents - costCents).toBe(26500);

    const final = getVariantCostState('PURCHASE001');

    expect(final.stock).toBe(0);
    expect(final.inventory_value).toBe(0);
    expect(final.average_cost).toBe(0);
    expect(final.buy_price).toBe(180);

    expect(getSupplierBalance(supplierId)).toBe(935);
  });

  it('keeps opening stock costs independent of manual buy price changes', () => {
    const variant = seedPurchaseProduct(10);

    const initial = getVariantCostState('PURCHASE001');

    expect(initial.stock).toBe(10);
    expect(initial.inventory_value).toBe(1000);
    expect(initial.average_cost).toBe(100);

    sellPrecisionTestPiece(variant, 200);

    changePrecisionTestBuyPrice(variant, 150);

    const updated = getVariantCostState('PURCHASE001');

    expect(updated.buy_price).toBe(150);
    expect(updated.average_cost).toBe(100);
    expect(updated.inventory_value).toBe(900);
    expect(updated.stock).toBe(9);

    for (let i = 0; i < 9; i += 1) {
      sellPrecisionTestPiece(variant, 200);
    }

    const sales = getPrecisionTestSales(variant.variant_id);

    expect(sales).toHaveLength(10);

    for (const sale of sales) {
      expect(Number(sale.cost_value)).toBe(100);
      expect(Number(sale.line_total)).toBe(200);
    }

    const final = getVariantCostState('PURCHASE001');

    expect(final.stock).toBe(0);
    expect(final.inventory_value).toBe(0);
    expect(final.average_cost).toBe(0);
    expect(final.buy_price).toBe(150);
  });

  it('uses discounted acquisition cost instead of the reference purchase price for profit', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      discount_type: 'amount',
      discount_input: 50,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 1000,
        },
      ],
    });

    const initial = getVariantCostState('PURCHASE001');

    expect(initial.buy_price).toBe(1000);
    expect(initial.inventory_value).toBe(950);
    expect(initial.average_cost).toBe(950);

    changePrecisionTestBuyPrice(variant, 1200);

    sellPrecisionTestPiece(variant, 1500);

    const sales = getPrecisionTestSales(variant.variant_id);

    expect(sales).toHaveLength(1);
    expect(Number(sales[0].cost_value)).toBe(950);
    expect(Number(sales[0].line_total)).toBe(1500);

    expect(Number(sales[0].line_total) - Number(sales[0].cost_value)).toBe(550);

    expect(getVariantCostState('PURCHASE001').buy_price).toBe(1200);

    expect(getVariantCostState('PURCHASE001').inventory_value).toBe(0);

    expect(getSupplierBalance(supplierId)).toBe(950);
  });

  it.each(['cash', 'credit'] as const)(
    'supports zero-value purchase return lifecycle using %s',
    (refundMode) => {
      const supplierId = createTestSupplier();
      const variant = seedPurchaseProduct();

      const cashMovementCount = () =>
        Number(
          (
            getDb()
              .prepare('SELECT COUNT(*) AS count FROM cash_movements')
              .get() as { count: number }
          ).count,
        );

      const purchase = createPurchaseInvoice({
        supplier_id: supplierId,
        actor_id: 1,
        paid_amount: 0,
        discount_type: 'percent',
        discount_input: 100,
        items: [
          {
            variant_id: variant.variant_id,
            quantity: 5,
            unit_cost: 100,
          },
        ],
      });

      expect(purchase.total_amount).toBe(0);

      const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

      const purchaseItemId = Number(invoice.items[0].id);
      const cashBefore = cashMovementCount();

      const expectState = (quantity: number) => {
        const stock = getVariantCostState('PURCHASE001');

        expect(stock.stock).toBe(quantity);
        expect(stock.inventory_value).toBe(0);
        expect(stock.average_cost).toBe(0);

        expect(getSupplierBalance(supplierId)).toBe(0);
        expect(getSupplierTotalPurchased(supplierId)).toBe(0);
        expect(cashMovementCount()).toBe(cashBefore);

        expectSupplierAccountingInvariant(supplierId);
      };

      const createReturn = (quantity: number) =>
        createPurchaseReturn({
          purchase_id: purchase.purchaseId,
          actor_id: 1,
          refund_mode: refundMode,
          cash_refund_amount: 0,
          settle_cash_refund: refundMode === 'cash',
          items: [
            {
              purchase_item_id: purchaseItemId,
              quantity,
            },
          ],
        });

      expectState(5);

      const first = createReturn(2);

      expect(first.total_amount).toBe(0);
      expect(first.debt_reduction_amount).toBe(0);
      expect(first.cash_refund_amount).toBe(0);
      expect(first.credit_amount).toBe(0);
      expect(first.rounding_adjustment).toBe(0);
      expect(first.settle_cash_refund).toBe(false);

      expectState(3);

      const edited = updatePurchaseReturn({
        return_id: first.return_id,
        actor_id: 1,
        reason: 'Correct free-item return quantity',
        refund_mode: refundMode,
        cash_refund_amount: 0,
        items: [
          {
            purchase_item_id: purchaseItemId,
            quantity: 3,
          },
        ],
      });

      expect(edited.total_amount).toBe(0);
      expect(edited.replaced_return_id).toBe(first.return_id);

      expectState(2);

      cancelPurchaseReturn({
        return_id: edited.return_id,
        actor_id: 1,
        reason: 'Cancel free-item return',
      });

      expectState(5);

      const fullReturn = createReturn(5);

      expect(fullReturn.total_amount).toBe(0);

      expectState(0);

      cancelPurchaseReturn({
        return_id: fullReturn.return_id,
        actor_id: 1,
        reason: 'Restore all free items',
      });

      expectState(5);

      expect(() =>
        createPurchaseReturn({
          purchase_id: purchase.purchaseId,
          actor_id: 1,
          refund_mode: 'cash',
          cash_refund_amount: 1,
          items: [
            {
              purchase_item_id: purchaseItemId,
              quantity: 1,
            },
          ],
        }),
      ).toThrow();

      expectState(5);
    },
  );

  it('returns the full discounted purchase value without losing cents', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      discount_type: 'percent',
      discount_input: 10,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 3,
          unit_cost: 20.01,
        },
      ],
    });

    expect(purchase.total_amount).toBe(54.02);

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const purchaseItemId = Number(invoice.items[0].id);

    const createReturn = () =>
      createPurchaseReturn({
        purchase_id: purchase.purchaseId,
        actor_id: 1,
        refund_mode: 'credit',
        items: [
          {
            purchase_item_id: purchaseItemId,
            quantity: 1,
          },
        ],
      });

    const first = createReturn();
    const second = createReturn();

    const beforeFinal = getVariantCostState('PURCHASE001');
    const debtBeforeFinal = getSupplierBalance(supplierId);

    const third = createReturn();

    const returnedCents = [first, second, third].reduce(
      (total, result) => total + Math.round(result.total_amount * 100),
      0,
    );

    expect(returnedCents).toBe(5402);

    const empty = getVariantCostState('PURCHASE001');

    expect(empty.stock).toBe(0);
    expect(empty.inventory_value).toBe(0);
    expect(getSupplierBalance(supplierId)).toBe(0);
    expect(getSupplierTotalPurchased(supplierId)).toBe(0);

    const cancelled = cancelPurchaseReturn({
      return_id: third.return_id,
      actor_id: 1,
      reason: 'Restore precise returned cost',
    });

    expect(cancelled.ok).toBe(true);

    const restored = getVariantCostState('PURCHASE001');

    expect(restored.stock).toBe(1);
    expect(restored.inventory_value).toBe(beforeFinal.inventory_value);

    expect(getSupplierBalance(supplierId)).toBe(debtBeforeFinal);

    const replacement = createReturn();

    expect(replacement.total_amount).toBe(third.total_amount);

    const final = getVariantCostState('PURCHASE001');

    expect(final.stock).toBe(0);
    expect(final.inventory_value).toBe(0);
    expect(getSupplierBalance(supplierId)).toBe(0);
    expect(getSupplierTotalPurchased(supplierId)).toBe(0);
  });

  it.each([
    { total: 1012.5, quantity: 12, parts: [7, 5] },
    { total: 54.02, quantity: 3, parts: [1, 1, 1] },
    { total: 935, quantity: 6, parts: [1, 1, 1, 1, 1, 1] },
    { total: 100.01, quantity: 3, parts: [2, 1] },
    { total: 0.01, quantity: 3, parts: [1, 1, 1] },
    { total: 0, quantity: 5, parts: [2, 3] },
  ])(
    'matches purchase return preview and backend for $total / $quantity',
    (scenario) => {
      const supplierId = createTestSupplier();
      const variant = seedPurchaseProduct();

      const purchase = createPurchaseInvoice({
        supplier_id: supplierId,
        actor_id: 1,
        paid_amount: 0,
        discount_type: 'percent',
        discount_input: scenario.total === 0 ? 100 : 0,
        items: [
          {
            variant_id: variant.variant_id,
            quantity: scenario.quantity,
            unit_cost:
              scenario.total === 0 ? 100 : scenario.total / scenario.quantity,
          },
        ],
      });

      expect(purchase.total_amount).toBe(scenario.total);

      const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

      const itemId = Number(invoice.items[0].id);

      let returnedQuantity = 0;
      let returnedCents = 0;

      for (const quantity of scenario.parts) {
        const preview = calculatePurchaseReturnLineValue({
          originalLineTotal: scenario.total,
          originalQuantity: scenario.quantity,
          alreadyReturnedQuantity: returnedQuantity,
          alreadyReturnedValue: returnedCents / 100,
          requestedQuantity: quantity,
        });

        const result = createPurchaseReturn({
          purchase_id: purchase.purchaseId,
          actor_id: 1,
          refund_mode: 'credit',
          items: [
            {
              purchase_item_id: itemId,
              quantity,
            },
          ],
        });

        expect(result.total_amount).toBe(preview);

        returnedQuantity += quantity;
        returnedCents += Math.round(preview * 100);

        const stock = getVariantCostState('PURCHASE001');

        expect(stock.stock).toBe(scenario.quantity - returnedQuantity);

        expect(stock.inventory_value).toBe(
          (Math.round(scenario.total * 100) - returnedCents) / 100,
        );

        expectSupplierAccountingInvariant(supplierId);
      }

      expect(returnedCents).toBe(Math.round(scenario.total * 100));

      expect(getSupplierBalance(supplierId)).toBe(0);
      expect(getSupplierTotalPurchased(supplierId)).toBe(0);
    },
  );

  it('allocates precise purchase returns cumulatively without losing cents', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 12,

          unit_cost: 84.375,
        },
      ],
    });

    expect(purchase.exact_total_amount).toBe(1012.5);

    expect(purchase.total_amount).toBe(1012.5);

    let invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const purchaseItemId = Number(invoice.items[0].id);

    expect(Number(invoice.items[0].line_total)).toBe(1012.5);

    let state = getVariantCostState('PURCHASE001');

    expect(Number(state.stock)).toBe(12);

    expect(Number(state.inventory_value)).toBe(1012.5);

    const firstReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: purchaseItemId,

          quantity: 7,
        },
      ],
    });

    expect(firstReturn.exact_total_amount).toBe(590.63);

    expect(firstReturn.total_amount).toBe(590.63);

    expect(firstReturn.rounding_adjustment).toBe(0);

    state = getVariantCostState('PURCHASE001');

    expect(Number(state.stock)).toBe(5);

    expect(Number(state.inventory_value)).toBe(421.87);

    const secondReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: purchaseItemId,

          quantity: 4,
        },
      ],
    });

    expect(secondReturn.exact_total_amount).toBe(337.5);

    expect(secondReturn.total_amount).toBe(337.5);

    expect(secondReturn.rounding_adjustment).toBe(0);

    state = getVariantCostState('PURCHASE001');

    expect(Number(state.stock)).toBe(1);

    expect(Number(state.inventory_value)).toBe(84.37);

    const finalReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: purchaseItemId,

          quantity: 1,
        },
      ],
    });

    expect(finalReturn.exact_total_amount).toBe(84.37);

    expect(finalReturn.total_amount).toBe(84.37);

    expect(finalReturn.rounding_adjustment).toBe(0);

    expect(
      firstReturn.exact_total_amount +
        secondReturn.exact_total_amount +
        finalReturn.exact_total_amount,
    ).toBe(1012.5);

    state = getVariantCostState('PURCHASE001');

    expect(Number(state.stock)).toBe(0);

    expect(Number(state.inventory_value)).toBe(0);

    expect(getSupplierBalance(supplierId)).toBe(0);

    expect(getSupplierTotalPurchased(supplierId)).toBe(0);

    invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.remaining_amount)).toBe(0);

    expect(Number(invoice.items[0].returned_quantity)).toBe(12);
  });

  it('rounds supplier cash refund independently and restores exact inventory value on cancellation', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 1013,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 12,

          unit_cost: 84.375,
        },
      ],
    });

    expect(purchase.exact_total_amount).toBe(1012.5);

    expect(purchase.total_amount).toBe(1012.5);

    expect(purchase.remaining_amount).toBe(0);

    expect(getSupplierBalance(supplierId)).toBe(0);

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const purchaseItemId = Number(invoice.items[0].id);

    const purchaseReturn = createPurchaseReturn({
      purchase_id: purchase.purchaseId,

      actor_id: 1,

      refund_mode: 'cash',

      refund_payment_method: 'store_cash',
      cash_refund_amount: 84,

      settle_cash_refund: true,
      items: [
        {
          purchase_item_id: purchaseItemId,

          quantity: 1,
        },
      ],
    });

    expect(purchaseReturn.exact_total_amount).toBe(84.38);

    expect(purchaseReturn.total_amount).toBe(84.38);

    expect(purchaseReturn.rounding_adjustment).toBe(-0.38);

    expect(purchaseReturn.cash_refund_amount).toBe(84);

    expect(purchaseReturn.debt_reduction_amount).toBe(0);

    let state = getVariantCostState('PURCHASE001');

    expect(Number(state.stock)).toBe(11);

    expect(Number(state.inventory_value)).toBe(928.12);

    cancelPurchaseReturn({
      return_id: purchaseReturn.return_id,

      reason: 'Restore exact purchase return cost',

      actor_id: 1,
    });

    state = getVariantCostState('PURCHASE001');

    expect(Number(state.stock)).toBe(12);

    expect(Number(state.inventory_value)).toBe(1012.5);

    expect(getSupplierBalance(supplierId)).toBe(0);

    const restoredInvoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(restoredInvoice.items[0].returned_quantity)).toBe(0);

    expect(Number(restoredInvoice.purchase.remaining_amount)).toBe(0);
  });

  it('truncates purchase line totals to cents while preserving the entered unit cost', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 7,

          unit_cost: 84.375,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.sub_total)).toBe(590.62);

    expect(Number(invoice.purchase.exact_total_amount)).toBe(590.62);

    expect(Number(invoice.purchase.total_amount)).toBe(590.62);

    expect(Number(invoice.items[0].unit_cost)).toBe(84.375);

    expect(Number(invoice.items[0].line_total)).toBe(590.62);

    const state = getVariantCostState('PURCHASE001');

    expect(Number(state.stock)).toBe(7);

    expect(Number(state.inventory_value)).toBe(590.62);

    /*
     * سعر المورد كما أدخله المستخدم.
     */
    expect(Number(state.buy_price)).toBe(84.375);

    expect(Number(state.average_cost)).toBe(84.37);
  });

  it('calculates purchase invoice totals from full precision line amounts', () => {
    const supplierId = createTestSupplier();

    const first = seedPurchaseProduct();

    createProduct({
      name: 'Second Precision Product',

      category_id: null,

      image_path: null,

      description: null,

      variants: [
        {
          barcode: 'PURCHASE002',

          size: 'L',

          color: 'Blue',

          buy_price: 10,

          sell_price: 20,

          min_stock: 5,

          opening_qty: 0,
        },
      ],
    });

    const second = getVariantByBarcode('PURCHASE002') as
      PurchaseVariantTestRow | undefined;

    if (!second) {
      throw new Error('Failed to seed second precision variant');
    }

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: first.variant_id,

          quantity: 3,

          unit_cost: 10.005,
        },

        {
          variant_id: second.variant_id,

          quantity: 3,

          unit_cost: 10.005,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.purchase.sub_total)).toBe(60.03);

    expect(Number(invoice.purchase.total_amount)).toBe(60.03);

    expect(Number(invoice.items[0].unit_cost)).toBe(10.005);

    expect(Number(invoice.items[1].unit_cost)).toBe(10.005);

    const allocatedLines = invoice.items.reduce(
      (sum: number, item: any) => sum + Number(item.line_total || 0),

      0,
    );

    expect(allocatedLines).toBe(60.03);

    expect(getSupplierBalance(supplierId)).toBe(60.03);

    expect(Number(invoice.purchase.remaining_amount)).toBe(60.03);

    expect(Number(getVariantCostState('PURCHASE001').inventory_value)).toBe(
      30.02,
    );

    expect(Number(getVariantCostState('PURCHASE002').inventory_value)).toBe(
      30.01,
    );

    updatePurchaseInvoice({
      purchase_id: purchase.purchaseId,
      actor_id: 1,
      reason: 'Apply precise percentage discount',
      supplier_id: supplierId,
      discount_type: 'percent',
      discount_input: 10,
      discount_value: 999,
      paid_amount: 0,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: first.variant_id,
          quantity: 3,
          unit_cost: 10.005,
        },
        {
          variant_id: second.variant_id,
          quantity: 3,
          unit_cost: 10.005,
        },
      ],
    });

    const edited = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(edited.purchase.sub_total)).toBe(60.03);
    expect(Number(edited.purchase.discount_input)).toBe(10);
    expect(Number(edited.purchase.discount_value)).toBe(6.01);
    expect(Number(edited.purchase.total_amount)).toBe(54.02);
    expect(Number(edited.purchase.remaining_amount)).toBe(54.02);

    expect(edited.items.map((item: any) => Number(item.unit_cost))).toEqual([
      10.005, 10.005,
    ]);

    expect(edited.items.map((item: any) => Number(item.line_total))).toEqual([
      27.01, 27.01,
    ]);

    expect(Number(getVariantCostState('PURCHASE001').inventory_value)).toBe(
      27.01,
    );

    expect(Number(getVariantCostState('PURCHASE002').inventory_value)).toBe(
      27.01,
    );

    expect(getSupplierBalance(supplierId)).toBe(54.02);
  });

  it('repairs legacy supplier credit bug without creating fake cash or payments', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    /*
     * نعمل رصيد دائن 1000.
     */
    const paidPurchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,

      paid_amount: 1000,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 10,
          unit_cost: 100,
        },
      ],
    });

    const paidInvoice = getPurchaseInvoice(paidPurchase.purchaseId) as any;

    createPurchaseReturn({
      purchase_id: paidPurchase.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(paidInvoice.items[0].id),

          quantity: 10,
        },
      ],
    });

    /*
     * فاتورة 2000:
     * النظام الجديد هيقفلها
     * 1000 دفع + 1000 رصيد.
     */
    const newPurchase = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 1000,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 20,

          unit_cost: 100,
        },
      ],
    });

    const db = getDb();

    /*
     * نرجع البيانات يدويًا للشكل
     * القديم المكسور الذي كان موجودًا:
     *
     * paid = 1000
     * remaining = 1000
     * والرصيد الدائن لم يتم استهلاكه.
     */
    db.prepare(
      `
    DELETE FROM supplier_credit_allocations

    WHERE purchase_id = ?
    `,
    ).run(newPurchase.purchaseId);

    db.prepare(
      `
    UPDATE purchase_invoices

    SET
      paid_amount = 1000,

      remaining_amount = 1000,

      payment_status = 'partial'

    WHERE id = ?
    `,
    ).run(newPurchase.purchaseId);

    db.prepare(
      `
    UPDATE suppliers

    SET balance = 0

    WHERE id = ?
    `,
    ).run(supplierId);

    const paymentCountBefore = db
      .prepare(
        `
      SELECT COUNT(*) AS count

      FROM supplier_payments

      WHERE purchase_id = ?
      `,
      )
      .get(newPurchase.purchaseId) as {
      count: number;
    };

    const cashCountBefore = db
      .prepare(
        `
      SELECT COUNT(*) AS count

      FROM cash_movements

      WHERE
        reference_id = ?

        AND reference_type =
          'purchase_invoice'
      `,
      )
      .get(newPurchase.purchaseId) as {
      count: number;
    };

    /*
     * نفس الإصلاح الذي ستشغله
     * Migration 33 على بيانات العميل.
     */
    const repaired = repairLegacySupplierCreditAllocations(db);

    expect(repaired.repaired_purchases).toBeGreaterThanOrEqual(1);

    expect(repaired.allocated_amount).toBeGreaterThanOrEqual(1000);

    const repairedInvoice = getPurchaseInvoice(newPurchase.purchaseId) as any;

    expect(repairedInvoice.purchase.paid_amount).toBe(2000);

    expect(repairedInvoice.purchase.remaining_amount).toBe(0);

    expect(repairedInvoice.purchase.payment_status).toBe('paid');

    expect(repairedInvoice.purchase.supplier_credit_applied).toBe(1000);

    expect(getSupplierBalance(supplierId)).toBe(0);

    /*
     * ممنوع Migration تعمل دفعة وهمية.
     */
    const paymentCountAfter = db
      .prepare(
        `
      SELECT COUNT(*) AS count

      FROM supplier_payments

      WHERE purchase_id = ?
      `,
      )
      .get(newPurchase.purchaseId) as {
      count: number;
    };

    expect(paymentCountAfter.count).toBe(paymentCountBefore.count);

    /*
     * وممنوع تعمل حركة خزنة وهمية.
     */
    const cashCountAfter = db
      .prepare(
        `
      SELECT COUNT(*) AS count

      FROM cash_movements

      WHERE
        reference_id = ?

        AND reference_type =
          'purchase_invoice'
      `,
      )
      .get(newPurchase.purchaseId) as {
      count: number;
    };

    expect(cashCountAfter.count).toBe(cashCountBefore.count);

    /*
     * الإصلاح لازم يكون Idempotent.
     *
     * تشغيله مرة ثانية ممنوع
     * يستهلك Credit مرة ثانية.
     */
    const secondRepair = repairLegacySupplierCreditAllocations(db);

    expect(secondRepair.allocated_amount).toBeCloseTo(0, 8);

    const afterSecondRepair = getPurchaseInvoice(newPurchase.purchaseId) as any;

    expect(afterSecondRepair.purchase.paid_amount).toBeCloseTo(2000, 8);

    expect(afterSecondRepair.purchase.remaining_amount).toBeCloseTo(0, 8);

    const activeAllocations = db
      .prepare(
        `
        SELECT COUNT(*) AS count

        FROM supplier_credit_allocations

        WHERE
          purchase_id = ?

          AND cancelled_at
            IS NULL
        `,
      )
      .get(newPurchase.purchaseId) as {
      count: number;
    };

    expect(activeAllocations.count).toBe(1);

    expectSupplierAccountingInvariant(supplierId);
  });

  it('applies available supplier credit after increasing an existing purchase invoice', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    /*
     * فاتورة الهدف مدفوعة 500.
     */
    const target = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 500,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    /*
     * نعمل Credit = 300
     * والمورد مفيش عليه دين حاليًا.
     */
    const source = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 300,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 3,

          unit_cost: 100,
        },
      ],
    });

    const sourceInvoice = getPurchaseInvoice(source.purchaseId) as any;

    createPurchaseReturn({
      purchase_id: source.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(sourceInvoice.items[0].id),

          quantity: 3,
        },
      ],
    });

    expect(getSupplierBalance(supplierId)).toBe(-300);

    /*
     * نكبر فاتورة الهدف
     * من 500 إلى 800
     * مع الاحتفاظ بالكاش 500.
     *
     * الـ300 Credit لازم تقفل الباقي.
     */
    updatePurchaseInvoice({
      purchase_id: target.purchaseId,

      actor_id: 1,

      reason: 'Increase invoice with existing supplier credit',

      supplier_id: supplierId,

      sub_total: 800,

      discount_type: 'amount',

      discount_input: 0,

      discount_value: 0,

      paid_amount: 500,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 8,

          unit_cost: 100,
        },
      ],
    });

    const updated = getPurchaseInvoice(target.purchaseId) as any;

    expect(updated.purchase.paid_amount).toBe(800);

    expect(updated.purchase.remaining_amount).toBe(0);

    expect(updated.purchase.payment_status).toBe('paid');

    expect(updated.purchase.supplier_credit_applied).toBe(300);

    /*
     * Supplier payment نفسها
     * تفضل 500 فقط.
     * الـ300 ليست كاش.
     */
    expect(updated.payments).toHaveLength(1);

    expect(Number(updated.payments[0].amount)).toBe(500);

    expectSupplierAccountingInvariant(supplierId);
  });

  it('reallocates restored supplier credit when cancelling a benefiting purchase', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const source = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 500,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    const sourceInvoice = getPurchaseInvoice(source.purchaseId) as any;

    createPurchaseReturn({
      purchase_id: source.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(sourceInvoice.items[0].id),

          quantity: 5,
        },
      ],
    });

    /*
     * أول فاتورة تستهلك 300.
     */
    const first = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 3,

          unit_cost: 100,
        },
      ],
    });

    /*
     * الثانية تستهلك باقي الـ200،
     * ويتبقى عليها 200.
     */
    const second = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 4,

          unit_cost: 100,
        },
      ],
    });

    let secondInvoice = getPurchaseInvoice(second.purchaseId) as any;

    expect(secondInvoice.purchase.paid_amount).toBe(200);

    expect(secondInvoice.purchase.remaining_amount).toBe(200);

    /*
     * إلغاء الأولى يحرر 300 Credit.
     * لازم 200 منهم يروحوا فورًا
     * للفاتورة الثانية.
     */
    cancelPurchaseInvoice({
      purchase_id: first.purchaseId,

      actor_id: 1,

      reason: 'Test credit reallocation',
    });

    secondInvoice = getPurchaseInvoice(second.purchaseId) as any;

    expect(secondInvoice.purchase.paid_amount).toBe(400);

    expect(secondInvoice.purchase.remaining_amount).toBe(0);

    expect(secondInvoice.purchase.supplier_credit_applied).toBe(400);

    /*
     * Credit الأصلي 500
     * بعد إقفال فاتورة 400
     * يفضل لينا 100.
     */
    expect(getSupplierBalance(supplierId)).toBe(-100);

    expectSupplierAccountingInvariant(supplierId);
  });

  it('reapplies later supplier credit when cancelling a supplier payment', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    /*
     * مصدر Credit يتعمل الأول
     * لكن المرتجع نفسه بعد الدفعة.
     */
    const source = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 300,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 3,

          unit_cost: 100,
        },
      ],
    });

    const target = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    const payment = recordSupplierPayment({
      supplier_id: supplierId,

      purchase_id: target.purchaseId,

      amount: 500,

      payment_method: 'store_cash',

      actor_id: 1,
    });

    const sourceInvoice = getPurchaseInvoice(source.purchaseId) as any;

    /*
     * دلوقتي ظهر Credit = 300
     * بعد ما فاتورة الهدف اتقفلت.
     */
    createPurchaseReturn({
      purchase_id: source.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(sourceInvoice.items[0].id),

          quantity: 3,
        },
      ],
    });

    expect(getSupplierBalance(supplierId)).toBe(-300);

    cancelSupplierPaymentBatch({
      batch_id: payment.payment_batch_id,

      actor_id: 1,

      reason: 'Cancel payment after supplier credit',
    });

    const reopened = getPurchaseInvoice(target.purchaseId) as any;

    /*
     * رجع الدين 500،
     * فالـ300 Credit لازم يدخل فورًا.
     */
    expect(reopened.purchase.paid_amount).toBe(300);

    expect(reopened.purchase.remaining_amount).toBe(200);

    expect(reopened.purchase.supplier_credit_applied).toBe(300);

    expect(getSupplierBalance(supplierId)).toBe(200);

    expectSupplierAccountingInvariant(supplierId);
  });

  it('reapplies later supplier credit before replacing a supplier payment', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    const source = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 300,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 3,

          unit_cost: 100,
        },
      ],
    });

    const target = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    const originalPayment = recordSupplierPayment({
      supplier_id: supplierId,

      purchase_id: target.purchaseId,

      amount: 500,

      payment_method: 'store_cash',

      actor_id: 1,
    });

    const sourceInvoice = getPurchaseInvoice(source.purchaseId) as any;

    createPurchaseReturn({
      purchase_id: source.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(sourceInvoice.items[0].id),

          quantity: 3,
        },
      ],
    });

    const updatedPayment = updateSupplierPaymentBatch({
      batch_id: originalPayment.payment_batch_id,

      amount: 200,

      settle_full_balance: true,

      payment_method: 'store_cash',

      actor_id: 1,

      notes: 'Replace payment after credit',
    });

    expect(updatedPayment.new_cash_amount).toBe(200);

    const invoice = getPurchaseInvoice(target.purchaseId) as any;

    /*
     * 300 Credit + 200 دفعة جديدة.
     */
    expect(invoice.purchase.paid_amount).toBe(500);

    expect(invoice.purchase.remaining_amount).toBe(0);

    expect(invoice.purchase.payment_status).toBe('paid');

    expect(invoice.purchase.supplier_credit_applied).toBe(300);

    expect(getSupplierBalance(supplierId)).toBe(0);

    expectSupplierAccountingInvariant(supplierId);
  });

  it('applies other available supplier credit when cancelling a debt reducing return', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    /*
     * فاتورة عليها دين 500.
     */
    const target = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 5,

          unit_cost: 100,
        },
      ],
    });

    const targetInvoice = getPurchaseInvoice(target.purchaseId) as any;

    /*
     * مرتجع يخفض الدين كله.
     */
    const debtReturn = createPurchaseReturn({
      purchase_id: target.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(targetInvoice.items[0].id),

          quantity: 5,
        },
      ],
    });

    expect(getSupplierBalance(supplierId)).toBe(0);

    /*
     * Credit منفصل 300.
     */
    const source = createPurchaseInvoice({
      supplier_id: supplierId,

      actor_id: 1,

      paid_amount: 300,

      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,

          quantity: 3,

          unit_cost: 100,
        },
      ],
    });

    const sourceInvoice = getPurchaseInvoice(source.purchaseId) as any;

    createPurchaseReturn({
      purchase_id: source.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(sourceInvoice.items[0].id),

          quantity: 3,
        },
      ],
    });

    expect(getSupplierBalance(supplierId)).toBe(-300);

    /*
     * إلغاء المرتجع الأول
     * يرجع دين 500.
     *
     * الـ300 Credit الآخر
     * لازم يخصم فورًا.
     */
    cancelPurchaseReturn({
      return_id: debtReturn.return_id,

      actor_id: 1,

      reason: 'Restore debt with another available credit',
    });

    const restored = getPurchaseInvoice(target.purchaseId) as any;

    expect(restored.purchase.paid_amount).toBe(300);

    expect(restored.purchase.remaining_amount).toBe(200);

    expect(restored.purchase.supplier_credit_applied).toBe(300);

    expect(getSupplierBalance(supplierId)).toBe(200);

    expectSupplierAccountingInvariant(supplierId);
  });

  it('survives fractional supplier credit reallocation across payment cancellation and purchase cancellation', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    /*
     * Credit مصدره 400.12
     */
    const source = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,

      paid_amount: 400,
      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 4,
          unit_cost: 100.03,
        },
      ],
    });

    expect(source.total_amount).toBeCloseTo(400.12, 8);
    expect(source.paid_amount).toBeCloseTo(400.12, 8);

    const sourceInvoice = getPurchaseInvoice(source.purchaseId) as any;

    const sourceReturn = createPurchaseReturn({
      purchase_id: source.purchaseId,
      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(sourceInvoice.items[0].id),
          quantity: 4,
        },
      ],
    });

    expect(sourceReturn.credit_amount).toBeCloseTo(400.12, 8);

    /*
     * الأولى 250.07:
     * تتقفل بالكامل من Credit.
     */
    const first = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 250.07,
        },
      ],
    });

    expect(first.paid_amount).toBeCloseTo(250.07, 8);
    expect(first.remaining_amount).toBeCloseTo(0, 8);

    /*
     * باقي Credit = 150.05
     *
     * فاتورة 300.08
     * يتبقى عليها 150.03
     */
    const second = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 300.08,
        },
      ],
    });

    expect(second.paid_amount).toBeCloseTo(150.05, 8);
    expect(second.remaining_amount).toBeCloseTo(150.03, 8);

    expect(getSupplierBalance(supplierId)).toBeCloseTo(150.03, 8);

    expectSupplierAccountingInvariant(supplierId);

    /*
     * نسدد الـ150.03 بكاش فعلي 150
     * كتسوية صريحة.
     */
    const payment = recordSupplierPayment({
      supplier_id: supplierId,

      amount: 150,

      settle_full_balance: true,

      payment_method: 'store_cash',

      actor_id: 1,
    });

    expect(payment.paid_amount).toBeCloseTo(150.03, 8);
    expect(payment.cash_amount).toBe(150);
    expect(payment.rounding_adjustment).toBeCloseTo(-0.03, 8);

    expect(getSupplierBalance(supplierId)).toBeCloseTo(0, 8);

    expectSupplierAccountingInvariant(supplierId);

    /*
     * نلغي الدفعة.
     *
     * ترجع المديونية 150.03.
     */
    cancelSupplierPaymentBatch({
      batch_id: payment.payment_batch_id,

      actor_id: 1,

      reason: 'Stress cancel fractional supplier payment',
    });

    let secondState = getPurchaseInvoice(second.purchaseId) as any;

    expect(secondState.purchase.remaining_amount).toBeCloseTo(150.03, 8);

    expect(getSupplierBalance(supplierId)).toBeCloseTo(150.03, 8);

    expectSupplierAccountingInvariant(supplierId);

    /*
     * نلغي الفاتورة الأولى.
     *
     * Credit 250.07 يتحرر.
     *
     * منه 150.03 يقفل الثانية،
     * ويتبقى Credit = 100.04.
     */
    cancelPurchaseInvoice({
      purchase_id: first.purchaseId,

      actor_id: 1,

      reason: 'Stress release supplier credit',
    });

    secondState = getPurchaseInvoice(second.purchaseId) as any;

    expect(secondState.purchase.paid_amount).toBeCloseTo(300.08, 8);

    expect(secondState.purchase.remaining_amount).toBeCloseTo(0, 8);

    expect(secondState.purchase.payment_status).toBe('paid');

    expect(getSupplierBalance(supplierId)).toBeCloseTo(-100.04, 8);

    expectSupplierAccountingInvariant(supplierId);

    /*
     * فاتورة جديدة 100.04
     * تستهلك آخر Credit بالقرش.
     */
    const finalPurchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 100.04,
        },
      ],
    });

    expect(finalPurchase.paid_amount).toBeCloseTo(100.04, 8);
    expect(finalPurchase.remaining_amount).toBeCloseTo(0, 8);
    expect(finalPurchase.supplier_credit_applied).toBeCloseTo(100.04, 8);

    expect(getSupplierBalance(supplierId)).toBeCloseTo(0, 8);

    expectSupplierAccountingInvariant(supplierId);
  });

  it('keeps multi invoice supplier payment accounting exact through update and cancellation', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const first = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 100.15,
        },
      ],
    });

    const second = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 200.25,
        },
      ],
    });

    const third = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 300.35,
        },
      ],
    });

    /*
     * نصنع Credit = 150.20.
     */
    const creditSource = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,

      paid_amount: 150,
      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 150.2,
        },
      ],
    });

    const creditSourceInvoice = getPurchaseInvoice(
      creditSource.purchaseId,
    ) as any;

    createPurchaseReturn({
      purchase_id: creditSource.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(creditSourceInvoice.items[0].id),

          quantity: 1,
        },
      ],
    });

    /*
     * Credit:
     *
     * #1 = 100.15 مقفولة
     * #2 = 50.05 مسدد من Credit
     *
     * Remaining:
     * #2 = 150.20
     * #3 = 300.35
     *
     * Net = 450.55
     */
    let firstState = getPurchaseInvoice(first.purchaseId) as any;
    let secondState = getPurchaseInvoice(second.purchaseId) as any;
    let thirdState = getPurchaseInvoice(third.purchaseId) as any;

    expect(firstState.purchase.remaining_amount).toBeCloseTo(0, 8);

    expect(secondState.purchase.paid_amount).toBeCloseTo(50.05, 8);
    expect(secondState.purchase.remaining_amount).toBeCloseTo(150.2, 8);

    expect(thirdState.purchase.remaining_amount).toBeCloseTo(300.35, 8);

    expect(getSupplierBalance(supplierId)).toBeCloseTo(450.55, 8);

    expectSupplierAccountingInvariant(supplierId);

    /*
     * Full settlement:
     * accounting = 450.55
     * cash = 451
     * rounding = +0.45
     */
    const payment = recordSupplierPayment({
      supplier_id: supplierId,

      amount: 451,

      settle_full_balance: true,

      payment_method: 'store_cash',

      actor_id: 1,

      notes: 'Stress multi invoice payment',
    });

    expect(payment.paid_amount).toBeCloseTo(450.55, 8);
    expect(payment.cash_amount).toBe(451);
    expect(payment.rounding_adjustment).toBeCloseTo(0.45, 8);

    expect(payment.allocations).toHaveLength(2);

    expect(payment.allocations[0]).toMatchObject({
      purchase_id: second.purchaseId,
    });

    expect(payment.allocations[0].amount).toBeCloseTo(150.2, 8);

    expect(payment.allocations[1]).toMatchObject({
      purchase_id: third.purchaseId,
    });

    expect(payment.allocations[1].amount).toBeCloseTo(300.35, 8);

    expect(getSupplierBalance(supplierId)).toBeCloseTo(0, 8);

    expectSupplierAccountingInvariant(supplierId);

    /*
     * نعدل الدفعة من Full 450.55
     * إلى Partial = 300.
     */
    const replacement = updateSupplierPaymentBatch({
      batch_id: payment.payment_batch_id,

      amount: 300,

      settle_full_balance: false,

      payment_method: 'store_cash',

      actor_id: 1,

      notes: 'Stress reduce general supplier payment',
    });

    expect(replacement.old_amount).toBeCloseTo(450.55, 8);
    expect(replacement.old_cash_amount).toBe(451);

    expect(replacement.new_amount).toBeCloseTo(300, 8);
    expect(replacement.new_cash_amount).toBe(300);

    secondState = getPurchaseInvoice(second.purchaseId) as any;
    thirdState = getPurchaseInvoice(third.purchaseId) as any;

    /*
     * الـ300 تتوزع FIFO:
     *
     * #2 = 150.20
     * #3 = 149.80
     */
    expect(secondState.purchase.remaining_amount).toBeCloseTo(0, 8);

    expect(thirdState.purchase.paid_amount).toBeCloseTo(149.8, 8);

    expect(thirdState.purchase.remaining_amount).toBeCloseTo(150.55, 8);

    expect(getSupplierBalance(supplierId)).toBeCloseTo(150.55, 8);

    expectSupplierAccountingInvariant(supplierId);

    /*
     * نلغي الدفعة المعدلة.
     */
    cancelSupplierPaymentBatch({
      batch_id: replacement.batch_id,

      actor_id: 1,

      reason: 'Stress cancel replacement payment',
    });

    secondState = getPurchaseInvoice(second.purchaseId) as any;
    thirdState = getPurchaseInvoice(third.purchaseId) as any;

    expect(secondState.purchase.paid_amount).toBeCloseTo(50.05, 8);
    expect(secondState.purchase.remaining_amount).toBeCloseTo(150.2, 8);

    expect(thirdState.purchase.paid_amount).toBeCloseTo(0, 8);
    expect(thirdState.purchase.remaining_amount).toBeCloseTo(300.35, 8);

    expect(getSupplierBalance(supplierId)).toBeCloseTo(450.55, 8);

    expectSupplierAccountingInvariant(supplierId);

    /*
     * ونقفل الحساب مرة ثانية للتأكد
     * إن Cycle التعديل والإلغاء
     * ما بوظش أي State.
     */
    recordSupplierPayment({
      supplier_id: supplierId,

      amount: 451,

      settle_full_balance: true,

      payment_method: 'store_cash',

      actor_id: 1,
    });

    expect(getSupplierBalance(supplierId)).toBeCloseTo(0, 8);

    expectSupplierAccountingInvariant(supplierId);
  });

  it('keeps supplier return credit lifecycle safe across update consume release and cancellation', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const source = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,

      paid_amount: 500,
      settle_full_balance: true,

      payment_method: 'store_cash',

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 5,
          unit_cost: 100,
        },
      ],
    });

    const sourceInvoice = getPurchaseInvoice(source.purchaseId) as any;

    /*
     * Credit أولي = 200.
     */
    const originalReturn = createPurchaseReturn({
      purchase_id: source.purchaseId,

      actor_id: 1,

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(sourceInvoice.items[0].id),
          quantity: 2,
        },
      ],
    });

    expect(originalReturn.credit_amount).toBe(200);
    expect(getSupplierBalance(supplierId)).toBe(-200);

    expectSupplierAccountingInvariant(supplierId);

    /*
     * نعدل المرتجع إلى 300.
     *
     * القديم يتلغي،
     * والجديد يتعمل بدل منه.
     */
    const updatedReturn = updatePurchaseReturn({
      return_id: originalReturn.return_id,

      actor_id: 1,

      reason: 'Stress increase supplier credit return',

      refund_mode: 'credit',

      items: [
        {
          purchase_item_id: Number(sourceInvoice.items[0].id),
          quantity: 3,
        },
      ],
    });

    expect(updatedReturn.credit_amount).toBe(300);

    expect(updatedReturn.replaced_return_id).toBe(originalReturn.return_id);

    expect(getSupplierBalance(supplierId)).toBe(-300);

    expectSupplierAccountingInvariant(supplierId);

    /*
     * فاتورة 250 تستهلك جزءًا من Credit.
     */
    const target = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,

      paid_amount: 0,

      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 250,
        },
      ],
    });

    expect(target.paid_amount).toBe(250);
    expect(target.remaining_amount).toBe(0);
    expect(target.supplier_credit_applied).toBe(250);

    expect(getSupplierBalance(supplierId)).toBe(-50);

    expectSupplierAccountingInvariant(supplierId);

    /*
     * طالما Credit المرتجع مستخدم:
     * ممنوع تعديله.
     */
    expect(() =>
      updatePurchaseReturn({
        return_id: updatedReturn.return_id,

        actor_id: 1,

        reason: 'Must be blocked while credit is consumed',

        refund_mode: 'credit',

        items: [
          {
            purchase_item_id: Number(sourceInvoice.items[0].id),
            quantity: 1,
          },
        ],
      }),
    ).toThrow('لا يمكن إلغاء أو تعديل مرتجع الشراء لأن رصيده الدائن مستخدم');

    expectSupplierAccountingInvariant(supplierId);

    /*
     * نلغي الفاتورة المستفيدة.
     * الـ250 يتحرر ويرجع Credit.
     */
    cancelPurchaseInvoice({
      purchase_id: target.purchaseId,

      actor_id: 1,

      reason: 'Release consumed supplier credit',
    });

    expect(getSupplierBalance(supplierId)).toBe(-300);

    expectSupplierAccountingInvariant(supplierId);

    /*
     * الآن المرتجع نفسه يمكن إلغاؤه.
     */
    cancelPurchaseReturn({
      return_id: updatedReturn.return_id,

      actor_id: 1,

      reason: 'Cancel released supplier credit return',
    });

    expect(getSupplierBalance(supplierId)).toBeCloseTo(0, 8);

    expectSupplierAccountingInvariant(supplierId);
  });

  it('excludes sold pieces from supplier return availability', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 15,
          unit_cost: 100,
        },
      ],
    });

    const original = getPurchaseInvoice(purchase.purchaseId) as any;
    const itemId = Number(original.items[0].id);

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
    });

    createPurchaseReturn({
      purchase_id: purchase.purchaseId,
      actor_id: 1,
      refund_mode: 'credit',
      items: [
        {
          purchase_item_id: itemId,
          quantity: 4,
        },
      ],
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(invoice.items[0].stock)).toBe(10);
    expect(Number(invoice.items[0].returned_quantity)).toBe(4);
    expect(Number(invoice.items[0].returnable_quantity)).toBe(10);

    expect(() =>
      createPurchaseReturn({
        purchase_id: purchase.purchaseId,
        actor_id: 1,
        refund_mode: 'credit',
        items: [
          {
            purchase_item_id: itemId,
            quantity: 11,
          },
        ],
      }),
    ).toThrow('المخزون الحالي غير كافٍ');

    expect(getStockByBarcode('PURCHASE001')).toBe(10);
  });

  it('limits available purchase return quantity to actual stock after sales', () => {
    const supplierId = createTestSupplier();

    const variant = seedPurchaseProduct();

    // اشترينا 35 قطعة.
    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      paid_amount: 0,
      actor_id: 1,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 35,
          unit_cost: 100,
        },
      ],
    });

    const originalInvoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const purchaseItemId = Number(originalInvoice.items[0].id);

    expect(Number(originalInvoice.items[0].returnable_quantity)).toBe(35);

    // رجعنا قطعة واحدة للمورد.
    createPurchaseReturn({
      purchase_id: purchase.purchaseId,
      actor_id: 1,
      refund_mode: 'credit',
      items: [
        {
          purchase_item_id: purchaseItemId,
          quantity: 1,
        },
      ],
    });

    expect(getStockByBarcode('PURCHASE001')).toBe(34);

    // خرجت 3 قطع بسبب بيع فعلي.
    issueStockAtCost(getDb(), {
      variant_id: variant.variant_id,
      quantity: 3,
      unit_cost: 100,
      cost_value: 300,
      reference_type: 'test_sale',
      created_by: 1,
    });

    const invoice = getPurchaseInvoice(purchase.purchaseId) as any;

    const item = invoice.items[0];

    expect(Number(item.quantity)).toBe(35);
    expect(Number(item.returned_quantity)).toBe(1);
    expect(Number(item.stock)).toBe(31);

    // المطلوب: 31 وليس 34.
    expect(Number(item.returnable_quantity)).toBe(31);

    // محاولة مرتجع 32 قطعة لازم تترفض.
    expect(() =>
      createPurchaseReturn({
        purchase_id: purchase.purchaseId,
        actor_id: 1,
        refund_mode: 'credit',
        items: [
          {
            purchase_item_id: purchaseItemId,
            quantity: 32,
          },
        ],
      }),
    ).toThrow('المخزون الحالي غير كافٍ');

    // الـ31 قطعة المتاحة يمكن إرجاعها بالكامل.
    createPurchaseReturn({
      purchase_id: purchase.purchaseId,
      actor_id: 1,
      refund_mode: 'credit',
      items: [
        {
          purchase_item_id: purchaseItemId,
          quantity: 31,
        },
      ],
    });

    expect(getStockByBarcode('PURCHASE001')).toBe(0);

    const finalInvoice = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(Number(finalInvoice.items[0].returnable_quantity)).toBe(0);

    // باقي 3 قطع تم بيعها، وليس إرجاعها.
    expect(Number(finalInvoice.items[0].returned_quantity)).toBe(32);
  });

  it('keeps the exact purchase overpayment as credit without rounding profit', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 100,
      payment_method: 'store_cash',
      overpayment_to_credit: true,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 80.62,
        },
      ],
    });

    expect(purchase.cash_amount).toBe(100);
    expect(purchase.paid_amount).toBeCloseTo(80.62, 8);
    expect(purchase.remaining_amount).toBe(0);
    expect(purchase.rounding_adjustment).toBe(0);
    expect(getSupplierBalance(supplierId)).toBeCloseTo(-19.38, 8);

    const credit = getDb()
      .prepare(
        `
      SELECT amount
      FROM supplier_account_credits
      WHERE source_type = 'purchase_overpayment'
        AND source_id = ?
    `,
      )
      .get(purchase.purchaseId) as { amount: number };

    expect(credit.amount).toBeCloseTo(19.38, 8);

    const cash = getDb()
      .prepare(
        `
      SELECT amount
      FROM cash_movements
      WHERE reference_type = 'purchase_invoice'
        AND reference_id = ?
        AND direction = 'out'
    `,
      )
      .get(purchase.purchaseId) as { amount: number };

    expect(cash.amount).toBe(100);
  });

  it('records, cancels and protects supplier payment overpayment', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 80.62,
        },
      ],
    });

    const payment = recordSupplierPayment({
      supplier_id: supplierId,
      actor_id: 1,
      amount: 100,
      payment_method: 'store_cash',
      overpayment_to_credit: true,
    });

    expect(payment.paid_amount).toBeCloseTo(80.62, 8);
    expect(payment.cash_amount).toBe(100);
    expect(payment.rounding_adjustment).toBe(0);
    expect(payment.overpayment_credit).toBeCloseTo(19.38, 8);
    expect(payment.remaining_overpayment_credit).toBeCloseTo(19.38, 8);
    expect(getSupplierBalance(supplierId)).toBeCloseTo(-19.38, 8);

    expect(() =>
      updateSupplierPaymentBatch({
        batch_id: payment.payment_batch_id,
        actor_id: 1,
        amount: 90,
        payment_method: 'store_cash',
      }),
    ).toThrow('لا يمكن تعديل دفعة نتج عنها رصيد');

    const cancelled = cancelSupplierPaymentBatch({
      batch_id: payment.payment_batch_id,
      actor_id: 1,
      reason: 'إلغاء دفعة اختبارية',
    });

    expect(cancelled.success).toBe(true);
    expect(cancelled.cancelled_cash_amount).toBe(100);
    expect(getSupplierBalance(supplierId)).toBeCloseTo(80.62, 8);

    const credit = getDb()
      .prepare(
        `
      SELECT cancelled_at
      FROM supplier_account_credits
      WHERE source_type = 'payment_overpayment'
        AND source_id = ?
    `,
      )
      .get(payment.payment_batch_id) as {
      cancelled_at: string | null;
    };

    expect(credit.cancelled_at).not.toBeNull();
  });

  it('uses purchase overpayment in a later invoice and protects its source', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    // فاتورة 80.62، دفعنا 100.
    const first = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 100,
      payment_method: 'store_cash',
      overpayment_to_credit: true,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 80.62,
        },
      ],
    });

    const details = getPurchaseInvoice(first.purchaseId) as any;

    expect(details.original_cash_out).toBeCloseTo(100, 8);
    expect(details.purchase_overpayment_credit).toBeCloseTo(19.38, 8);

    expect(first.rounding_adjustment).toBe(0);
    expect(getSupplierBalance(supplierId)).toBeCloseTo(-19.38, 8);

    const inventoryBefore = getVariantCostState('PURCHASE001');

    expect(inventoryBefore.inventory_value).toBeCloseTo(80.62, 8);

    // فاتورة ثانية بـ30 تستخدم الرصيد السابق.
    const second = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 30,
        },
      ],
    });

    expect(second.supplier_credit_applied).toBeCloseTo(19.38, 8);
    expect(second.paid_amount).toBeCloseTo(19.38, 8);
    expect(second.remaining_amount).toBeCloseTo(10.62, 8);

    expect(getSupplierBalance(supplierId)).toBeCloseTo(10.62, 8);
    expect(getCashMovementTotal('out')).toBe(100);

    // ممنوع إلغاء مصدر رصيد تم استخدامه.
    expect(() =>
      cancelPurchaseInvoice({
        purchase_id: first.purchaseId,
        actor_id: 1,
        reason: 'Test used overpayment',
      }),
    ).toThrow('زيادة الدفع الناتجة عنها استُخدمت');

    expect(getSupplierBalance(supplierId)).toBeCloseTo(10.62, 8);
    expect(getCashMovementTotal('in')).toBe(1000000);

    // إلغاء الفاتورة المستفيدة يعيد الرصيد.
    cancelPurchaseInvoice({
      purchase_id: second.purchaseId,
      actor_id: 1,
      reason: 'Release supplier credit',
    });

    expect(getSupplierBalance(supplierId)).toBeCloseTo(-19.38, 8);

    // أصبح إلغاء المصدر آمنًا.
    const cancelled = cancelPurchaseInvoice({
      purchase_id: first.purchaseId,
      actor_id: 1,
      reason: 'Cancel original overpayment',
    });

    expect(cancelled.reversed_cash).toBeCloseTo(100, 8);
    expect(getSupplierBalance(supplierId)).toBeCloseTo(0, 8);

    // الخزنة خرج منها 100 ورجع لها 100 فقط.
    expect(getCashMovementTotal('out')).toBe(100);
    expect(getCashMovementTotal('in')).toBe(1000100);

    const credit = getDb()
      .prepare(
        `
      SELECT cancelled_at
      FROM supplier_account_credits
      WHERE source_type = 'purchase_overpayment'
        AND source_id = ?
    `,
      )
      .get(first.purchaseId) as {
      cancelled_at: string | null;
    };

    expect(credit.cancelled_at).not.toBeNull();
  });

  it('protects payment overpayment used by a later purchase', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    // مديونية 80.62.
    createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 80.62,
        },
      ],
    });

    // دفعنا 100، أصبح لنا 19.38.
    const payment = recordSupplierPayment({
      supplier_id: supplierId,
      actor_id: 1,
      amount: 100,
      payment_method: 'store_cash',
      overpayment_to_credit: true,
    });

    const second = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 30,
        },
      ],
    });

    expect(second.supplier_credit_applied).toBeCloseTo(19.38, 8);
    expect(second.remaining_amount).toBeCloseTo(10.62, 8);
    expect(getCashMovementTotal('out')).toBe(100);

    // الرصيد مستخدم: لا يمكن إلغاء الدفعة.
    expect(() =>
      cancelSupplierPaymentBatch({
        batch_id: payment.payment_batch_id,
        actor_id: 1,
        reason: 'Used overpayment',
      }),
    ).toThrow('رصيد زيادة الدفع استُخدم');

    expect(getSupplierBalance(supplierId)).toBeCloseTo(10.62, 8);
    expect(getCashMovementTotal('in')).toBe(1000000);

    // نلغي الفاتورة المستفيدة أولًا.
    cancelPurchaseInvoice({
      purchase_id: second.purchaseId,
      actor_id: 1,
      reason: 'Release payment credit',
    });

    expect(getSupplierBalance(supplierId)).toBeCloseTo(-19.38, 8);

    // الآن يمكن إلغاء الدفعة.
    const cancelled = cancelSupplierPaymentBatch({
      batch_id: payment.payment_batch_id,
      actor_id: 1,
      reason: 'Cancel unused overpayment',
    });

    expect(cancelled.success).toBe(true);
    expect(cancelled.cancelled_cash_amount).toBe(100);

    // تعود المديونية الأصلية.
    expect(getSupplierBalance(supplierId)).toBeCloseTo(80.62, 8);

    // لا يوجد صرف أو رد نقدي مكرر.
    expect(getCashMovementTotal('out')).toBe(100);
    expect(getCashMovementTotal('in')).toBe(1000100);
  });

  it('rejects overpayment on a zero-value purchase without creating phantom credit', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    expect(() =>
      createPurchaseInvoice({
        supplier_id: supplierId,
        actor_id: 1,
        paid_amount: 100,
        payment_method: 'store_cash',
        overpayment_to_credit: true,
        discount_type: 'percent',
        discount_input: 100,
        items: [
          {
            variant_id: variant.variant_id,
            quantity: 1,
            unit_cost: 100,
          },
        ],
      }),
    ).toThrow('لا يمكن ترحيل زيادة الدفع على فاتورة قيمتها صفر');

    const db = getDb();

    const credits = db
      .prepare(
        `
      SELECT COUNT(*) AS count
      FROM supplier_account_credits
      WHERE supplier_id = ?
    `,
      )
      .get(supplierId) as { count: number };

    const purchases = db
      .prepare(
        `
      SELECT COUNT(*) AS count
      FROM purchase_invoices
      WHERE supplier_id = ?
    `,
      )
      .get(supplierId) as { count: number };

    expect(credits.count).toBe(0);
    expect(purchases.count).toBe(0);
    expect(getSupplierBalance(supplierId)).toBe(0);
    expect(getCashMovementTotal('out')).toBe(0);
  });

  it('shows credit allocations without double counting supplier balance', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 100,
      payment_method: 'store_cash',
      overpayment_to_credit: true,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 80.62,
        },
      ],
    });

    const second = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 0,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 30,
        },
      ],
    });

    const invoice = getPurchaseInvoice(second.purchaseId) as any;

    expect(invoice.account_credit_allocations).toHaveLength(1);
    expect(invoice.account_credit_allocations[0].amount).toBeCloseTo(19.38, 8);

    const statement = getSupplierStatement(supplierId, 1);

    const usage = statement.entries.find(
      (entry) =>
        entry.type === 'supplier_credit_usage' &&
        entry.purchase_id === second.purchaseId,
    );

    expect(usage).toBeDefined();
    expect(usage?.debit).toBe(0);
    expect(usage?.credit).toBe(0);

    const statementNet = statement.entries.reduce(
      (sum, entry) =>
        sum + Number(entry.debit || 0) - Number(entry.credit || 0),
      0,
    );

    expect(statementNet).toBeCloseTo(10.62, 8);
    expect(getSupplierBalance(supplierId)).toBeCloseTo(10.62, 8);
    expect(getCashMovementTotal('out')).toBe(100);
  });

  it('shows net invoice cash after edits and cancellation without double counting', () => {
    const supplierId = createTestSupplier();
    const variant = seedPurchaseProduct();

    const purchase = createPurchaseInvoice({
      supplier_id: supplierId,
      actor_id: 1,
      paid_amount: 100,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 100,
        },
      ],
    });

    expect(
      (getPurchaseInvoice(purchase.purchaseId) as any).original_cash_out,
    ).toBe(100);

    updatePurchaseInvoice({
      purchase_id: purchase.purchaseId,
      actor_id: 1,
      reason: 'تصحيح الدفعة النقدية',
      supplier_id: supplierId,
      sub_total: 100,
      discount_type: 'amount',
      discount_input: 0,
      discount_value: 0,
      paid_amount: 20,
      payment_method: 'store_cash',
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 1,
          unit_cost: 100,
        },
      ],
    });

    const afterEdit = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(afterEdit.original_cash_out).toBeCloseTo(20, 8);
    expect(afterEdit.purchase.paid_amount).toBeCloseTo(20, 8);
    expect(afterEdit.purchase.remaining_amount).toBeCloseTo(80, 8);
    expect(getSupplierBalance(supplierId)).toBeCloseTo(80, 8);

    cancelPurchaseInvoice({
      purchase_id: purchase.purchaseId,
      actor_id: 1,
      reason: 'إلغاء فاتورة اختبارية',
    });

    const afterCancel = getPurchaseInvoice(purchase.purchaseId) as any;

    expect(afterCancel.original_cash_out).toBeCloseTo(0, 8);
    expect(getSupplierBalance(supplierId)).toBeCloseTo(0, 8);
  });
});
