import { assertPaymentMethodChange } from './payment-method-settings.repo';
import { refundLinkedTransferFee } from './expense.repo';
import {
  applyTransferFeeCorrection,
  planTransferFeeCorrection,
} from './transfer-fee-corrections.repo';
import {
  recordSupplierTransferFee,
  getSupplierTransferFee,
  recordLinkedTransferFee,
  getLinkedTransferFee,
  resolveOutgoingTransferFee,
} from './supplier-transfer-fees.repo';
import { supplierTransferCashTotal } from '../../../shared/supplier-transfer-fee';
import { getDb } from '../db';
import {
  appendOperationDateFilters,
  operationAccountingDateSql,
  type OperationDateBasis,
} from '../operation-date-sql';
import { issueStockForCostReversal } from '../inventory-cost';
import { calculateInventoryCostReversal } from '../../../shared/inventory-reversal-financials';
import {
  calculatePurchaseReturnLineValue,
  calculatePurchaseReturnInvoiceSettlement,
} from '../../../shared/purchase-return-financials';
import {
  hasUnsafeStoredPurchaseDiscount,
  UNSAFE_LEGACY_PURCHASE_MESSAGE,
} from '../../../shared/purchase-legacy-guard';
import {
  calculatePurchaseFinancials,
  purchaseUnitPrice,
} from '../../../shared/purchase-financials';
import { getSupplierFinancialTraces } from './supplier-financial-trace.repo';
import {
  getSupplierAgingSummary,
  getSupplierDueSummary,
} from './suppliers.repo';
import { createCashMovement, resolveCashAccount } from './cash.repo';
import {
  roundFinancial,
  allocatePreciseTotalAcrossWeights,
  hasPositivePreciseAmount,
  normalizePreciseZero,
  PRECISE_MONEY_EPSILON,
  preservePrecision,
  resolveWholeMoneySettlement,
  roundMoney,
  truncateForDisplay,
  preciseAdd,
  preciseDivide,
  preciseMultiply,
  preciseSubtract,
  preciseSum,
  isEffectivelyZero,
  truncateMoney,
} from '../../../shared/money';
import {
  getOpenCashShift,
  resolveFinancialOperationShift,
  getAttributableOpenCashShift,
} from './cash-shifts.repo';
import { resolveFinancialBusinessDate } from '../financial-business-date';
import { getShiftBusinessDate } from '../shift-business-date';
import {
  getInventoryCostState,
  issueStockAtCost,
  receiveStockAtCost,
} from '../inventory-cost';
import {
  getSupplierAccountAvailableCredit,
  getSupplierAccountCreditAllocatedToPurchase,
  allocateSupplierAccountCreditToPurchase,
  releaseSupplierAccountCreditAllocations,
} from './supplier-account-credits.repo';

function getCurrentBusinessDate(db: ReturnType<typeof getDb>) {
  const row = db
    .prepare(
      `
      SELECT
        erp_business_date(CURRENT_TIMESTAMP)
          AS business_date
      `,
    )
    .get() as {
    business_date: string;
  };

  return String(row?.business_date || '');
}

function calculatePurchaseDueDate(
  db: ReturnType<typeof getDb>,
  businessDate: string,
  creditDays: number | null,
) {
  if (creditDays === null) {
    return null;
  }

  const days = Number(creditDays);

  if (!Number.isInteger(days) || days < 0) {
    throw new Error('مدة ائتمان المورد غير صحيحة');
  }

  const row = db
    .prepare(
      `
      SELECT
        date(
          ?,
          printf(
            '+%d days',
            ?
          )
        ) AS due_date
      `,
    )
    .get(businessDate, days) as
    | {
        due_date: string | null;
      }
    | undefined;

  const dueDate = String(row?.due_date || '').trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    throw new Error('تعذر حساب تاريخ استحقاق فاتورة الشراء');
  }

  return dueDate;
}

type PurchaseItemInput = {
  variant_id: number;
  quantity: number;
  unit_cost: number;
  supplier_price?: number | null;
  price_units?: number | null;
};

export type CreatePurchaseInput = {
  actor_id?: number | null;
  supplier_id: number;
  paid_amount?: number;
  transfer_fee?: number;
  sub_total?: number;
  overpayment_to_credit?: boolean;
  discount_type?: 'amount' | 'percent' | string;
  discount_input?: number;
  discount_value?: number;
  settle_full_balance?: boolean;
  payment_method?: string;
  notes?: string | null;
  items: PurchaseItemInput[];
};

export type CancelPurchaseInput = {
  purchase_id: number;
  reason?: string;
  refund_transfer_fee?: boolean;
  approved_by?: number | null;
  actor_id?: number | null;
};

export type CreatePurchaseReturnInput = {
  purchase_id: number;
  notes?: string | null;
  refund_payment_method?: string | null;

  /** حساب المرتجع قبل التعديل؛ يظل مقبولًا حتى لو تعطل. */
  previous_refund_account?: string | null;
  refund_mode?: 'cash' | 'credit' | string;
  cash_refund_amount?: number;
  settle_cash_refund?: boolean;
  actor_id?: number | null;
  items: Array<{
    purchase_item_id?: number;
    variant_id?: number;
    quantity: number;
  }>;
};

export type UpdatePurchaseInput = {
  purchase_id: number;
  actor_id: number;
  reason?: string | null;

  supplier_id: number;

  paid_amount?: number;
  settle_full_balance?: boolean;
  sub_total?: number;

  discount_type?: 'amount' | 'percent' | string;
  discount_input?: number;
  discount_value?: number;

  payment_method?: string;
  /** undefined = الرسوم الحالية ما لم يتغير المبلغ أو الحساب. */
  transfer_fee?: number;
  notes?: string | null;

  items: PurchaseItemInput[];
};

export type CancelPurchaseReturnInput = {
  return_id: number;
  reason?: string | null;
  /** true لو الفلوس رجعت للمورد بتحويل عليه رسوم. */
  charge_transfer_fee?: boolean;
  actor_id?: number | null;
};

export type UpdatePurchaseReturnInput = {
  return_id: number;
  reason?: string | null;
  actor_id?: number | null;

  notes?: string | null;

  refund_payment_method?: string | null;
  refund_mode?: 'cash' | 'credit' | string;
  cash_refund_amount?: number;

  settle_cash_refund?: boolean;
  items: Array<{
    purchase_item_id?: number;
    variant_id?: number;
    quantity: number;
  }>;
};

function getCurrentVariantStock(
  db: ReturnType<typeof getDb>,
  variantId: number,
) {
  const row = db
    .prepare(
      `
      SELECT
        IFNULL(SUM(
          CASE
            WHEN type = 'in' THEN quantity
            WHEN type = 'out' THEN -quantity
            ELSE 0
          END
        ), 0) AS stock
      FROM stock_movements
      WHERE variant_id = ?
    `,
    )
    .get(Number(variantId)) as { stock: number } | undefined;

  return Number(row?.stock || 0);
}

function getReturnedQuantityForPurchaseItem(
  db: ReturnType<typeof getDb>,
  purchaseItemId: number,
) {
  const row = db
    .prepare(
      `
      SELECT IFNULL(SUM(pri.quantity), 0) AS quantity
      FROM purchase_return_items pri
      JOIN purchase_returns pr ON pr.id = pri.return_id
      WHERE pri.purchase_item_id = ?
        AND pr.cancelled_at IS NULL
    `,
    )
    .get(Number(purchaseItemId)) as { quantity: number } | undefined;

  return Number(row?.quantity || 0);
}

function normalizePaymentStatus(
  totalAmount: number,
  paidAmount: number,
  remainingAmount: number,
) {
  const total = normalizePreciseZero(totalAmount);

  const paid = normalizePreciseZero(paidAmount);

  const remaining = normalizePreciseZero(remainingAmount);

  if (!hasPositivePreciseAmount(remaining)) {
    return 'paid';
  }

  if (hasPositivePreciseAmount(paid) && paid < total) {
    return 'partial';
  }

  return 'unpaid';
}

function samePreciseAmount(left: unknown, right: unknown): boolean {
  return isEffectivelyZero(preciseSubtract(left, right));
}

function exceedsPreciseAmount(left: unknown, right: unknown): boolean {
  return preciseSubtract(left, right) > PRECISE_MONEY_EPSILON;
}

function resolveStoredPurchaseInitialCashAmount(purchase: {
  total_amount?: number | null;
  exact_total_amount?: number | null;
  paid_amount?: number | null;
  rounding_adjustment?: number | null;
  supplier_credit_applied?: number | null;
}) {
  const paidAmount = preservePrecision(Number(purchase.paid_amount || 0));

  const supplierCreditApplied = preservePrecision(
    Number(purchase.supplier_credit_applied || 0),
  );

  /*
   * paid_amount محاسبي:
   * قد يحتوي كاش + رصيد دائن.
   *
   * المطلوب هنا هو الجزء الذي
   * تم تسويته عن طريق الدفع فقط.
   */
  const cashAccountingAmount = normalizePreciseZero(
    Math.max(0, preciseSubtract(paidAmount, supplierCreditApplied)),
  );

  if (!hasPositivePreciseAmount(cashAccountingAmount)) {
    return 0;
  }

  const totalAmount = preservePrecision(Number(purchase.total_amount || 0));

  const exactTotalAmount = preservePrecision(
    Number(purchase.exact_total_amount ?? purchase.total_amount ?? 0),
  );

  const roundingAdjustment = preservePrecision(
    Number(purchase.rounding_adjustment || 0),
  );

  const legacyRoundedInvoice =
    Math.abs(preciseSubtract(totalAmount, exactTotalAmount)) > 0.0001;

  if (legacyRoundedInvoice) {
    return cashAccountingAmount;
  }

  return normalizePreciseZero(
    Math.max(0, preciseAdd(cashAccountingAmount, roundingAdjustment)),
  );
}

const SUPPLIER_ACCOUNT_CREDIT_APPLIED_SQL = `
  IFNULL((
    SELECT SUM(saca.amount)
    FROM supplier_account_credit_allocations saca
    WHERE saca.purchase_id = pi.id
      AND saca.cancelled_at IS NULL
  ), 0)
`;

function getSupplierAvailableCredit(
  db: ReturnType<typeof getDb>,
  supplierId: number,
) {
  const rows = db
    .prepare(
      `
      SELECT
        pr.id,

        IFNULL(
          pr.credit_amount,
          0
        ) AS credit_amount,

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
        ) AS allocated_amount

      FROM purchase_returns pr

      WHERE
        pr.supplier_id = ?

        AND pr.cancelled_at
          IS NULL

        AND IFNULL(
          pr.credit_amount,
          0
        ) > ${PRECISE_MONEY_EPSILON}

      ORDER BY
        datetime(pr.created_at) ASC,
        pr.id ASC
      `,
    )
    .all(supplierId) as Array<{
    id: number;
    credit_amount: number;
    allocated_amount: number;
  }>;

  const returnCredit = preciseSum(
    rows.map((row) =>
      Math.max(
        0,
        preciseSubtract(
          Number(row.credit_amount || 0),
          Number(row.allocated_amount || 0),
        ),
      ),
    ),
  );

  const accountCredit = getSupplierAccountAvailableCredit(db, supplierId);

  return normalizePreciseZero(preciseAdd(returnCredit, accountCredit));
}

function allocateSupplierCreditToPurchase(
  db: ReturnType<typeof getDb>,
  input: {
    supplier_id: number;
    purchase_id: number;
    amount: number;
  },
) {
  let remaining = normalizePreciseZero(Number(input.amount || 0));

  if (!hasPositivePreciseAmount(remaining)) {
    return 0;
  }

  const rows = db
    .prepare(
      `
      SELECT
        pr.id,

        IFNULL(
          pr.credit_amount,
          0
        ) AS credit_amount,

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
        ) AS allocated_amount

      FROM purchase_returns pr

      WHERE
        pr.supplier_id = ?

        AND pr.cancelled_at
          IS NULL

        AND IFNULL(
          pr.credit_amount,
          0
        ) > ${PRECISE_MONEY_EPSILON}

      ORDER BY
        datetime(pr.created_at) ASC,
        pr.id ASC
      `,
    )
    .all(Number(input.supplier_id)) as any[];

  const insertAllocation = db.prepare(
    `
    INSERT INTO supplier_credit_allocations (
      supplier_id,
      return_id,
      purchase_id,
      amount
    )

    VALUES (?, ?, ?, ?)
    `,
  );

  let allocatedTotal = 0;

  for (const row of rows) {
    if (!hasPositivePreciseAmount(remaining)) {
      break;
    }

    const available = normalizePreciseZero(
      Math.max(
        0,
        preciseSubtract(
          Number(row.credit_amount || 0),
          Number(row.allocated_amount || 0),
        ),
      ),
    );

    if (!hasPositivePreciseAmount(available)) {
      continue;
    }

    const allocation = normalizePreciseZero(Math.min(remaining, available));

    insertAllocation.run(
      Number(input.supplier_id),
      Number(row.id),
      Number(input.purchase_id),
      allocation,
    );

    allocatedTotal = preciseAdd(allocatedTotal, allocation);

    remaining = normalizePreciseZero(preciseSubtract(remaining, allocation));
  }

  if (hasPositivePreciseAmount(remaining)) {
    const accountAllocated = allocateSupplierAccountCreditToPurchase(db, {
      supplier_id: input.supplier_id,
      purchase_id: input.purchase_id,
      amount: remaining,
    });

    allocatedTotal = preciseAdd(allocatedTotal, accountAllocated);

    remaining = normalizePreciseZero(
      preciseSubtract(remaining, accountAllocated),
    );
  }

  if (hasPositivePreciseAmount(remaining)) {
    throw new Error('تعذر توزيع كامل الرصيد الدائن للمورد');
  }

  return normalizePreciseZero(allocatedTotal);
}

export function applyAvailableSupplierCreditToOpenPurchases(
  db: ReturnType<typeof getDb>,
  supplierId: number,
) {
  let availableCredit = getSupplierAvailableCredit(db, supplierId);

  if (!hasPositivePreciseAmount(availableCredit)) {
    return 0;
  }

  const purchases = db
    .prepare(
      `
      SELECT
        id,
        total_amount,
        paid_amount,
        remaining_amount

      FROM purchase_invoices

      WHERE
        supplier_id = ?

        AND IFNULL(
          status,
          'active'
        ) != 'cancelled'

        AND remaining_amount >
            ${PRECISE_MONEY_EPSILON}

      ORDER BY
        id ASC
      `,
    )
    .all(supplierId) as any[];

  const updatePurchase = db.prepare(
    `
    UPDATE purchase_invoices

    SET
      paid_amount = ?,

      remaining_amount = ?,

      payment_status = ?

    WHERE id = ?
    `,
  );

  let totalAllocated = 0;

  for (const purchase of purchases) {
    if (!hasPositivePreciseAmount(availableCredit)) {
      break;
    }

    const purchaseRemaining = normalizePreciseZero(
      Number(purchase.remaining_amount || 0),
    );

    if (!hasPositivePreciseAmount(purchaseRemaining)) {
      continue;
    }

    const requestedAllocation = normalizePreciseZero(
      Math.min(purchaseRemaining, availableCredit),
    );

    if (!hasPositivePreciseAmount(requestedAllocation)) {
      continue;
    }

    const allocated = allocateSupplierCreditToPurchase(db, {
      supplier_id: supplierId,

      purchase_id: Number(purchase.id),

      amount: requestedAllocation,
    });

    if (!hasPositivePreciseAmount(allocated)) {
      continue;
    }

    const newPaid = normalizePreciseZero(
      preciseAdd(Number(purchase.paid_amount || 0), allocated),
    );

    const newRemaining = normalizePreciseZero(
      Math.max(0, preciseSubtract(purchaseRemaining, allocated)),
    );

    const newStatus = normalizePaymentStatus(
      Number(purchase.total_amount || 0),

      newPaid,

      newRemaining,
    );

    updatePurchase.run(
      newPaid,

      newRemaining,

      newStatus,

      Number(purchase.id),
    );

    totalAllocated = preciseAdd(totalAllocated, allocated);

    availableCredit = normalizePreciseZero(
      preciseSubtract(availableCredit, allocated),
    );
  }

  return normalizePreciseZero(totalAllocated);
}

function calculateSupplierNetBalance(
  db: ReturnType<typeof getDb>,
  supplierId: number,
) {
  const row = db
    .prepare(
      `
      SELECT
        IFNULL(
          SUM(
            CASE
              WHEN
                IFNULL(
                  status,
                  'active'
                ) != 'cancelled'

                AND remaining_amount >
                    ${PRECISE_MONEY_EPSILON}

              THEN remaining_amount

              ELSE 0
            END
          ),
          0
        ) AS open_debt

      FROM purchase_invoices

      WHERE supplier_id = ?
      `,
    )
    .get(supplierId) as {
    open_debt: number;
  };

  const openDebt = preservePrecision(Number(row?.open_debt || 0));

  const supplierCredit = getSupplierAvailableCredit(db, supplierId);

  return normalizePreciseZero(preciseSubtract(openDebt, supplierCredit));
}

export function rebuildSupplierBalance(
  db: ReturnType<typeof getDb>,
  supplierId: number,
) {
  const balance = calculateSupplierNetBalance(db, supplierId);

  db.prepare(
    `
    UPDATE suppliers

    SET
      balance = ?,

      updated_at =
        CURRENT_TIMESTAMP

    WHERE id = ?
    `,
  ).run(balance, supplierId);

  return balance;
}

function preparePurchaseItemInput(
  item: PurchaseItemInput,
  productName: string,
) {
  const quantity = Number(item.quantity || 0);

  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new Error(`كمية غير صحيحة للصنف ${productName}`);
  }

  /*
   * سعر الوحدة الخام كما أدخله المستخدم.
   *
   * ممنوع تقريب السعر هنا.
   */
  const supplierPrice = item.supplier_price ?? null;
  const priceUnits = item.price_units ?? null;
  if ((supplierPrice === null) !== (priceUnits === null)) {
    throw new Error('بيانات طريقة تسعير الشراء غير مكتملة');
  }
  if (
    supplierPrice !== null &&
    (!Number.isFinite(supplierPrice) || supplierPrice <= 0)
  ) {
    throw new Error('سعر المورد غير صحيح');
  }
  const unitCost =
    supplierPrice !== null && priceUnits !== null
      ? purchaseUnitPrice(supplierPrice, priceUnits)
      : Number(item.unit_cost);

  if (!Number.isFinite(unitCost) || unitCost <= 0) {
    throw new Error(`سعر شراء غير صحيح للصنف ${productName}`);
  }

  const rawLineTotal = preciseMultiply(quantity, unitCost);

  if (!Number.isFinite(rawLineTotal) || rawLineTotal <= 0) {
    throw new Error(`إجمالي شراء غير صحيح للصنف ${productName}`);
  }

  return {
    quantity,
    unitCost,
    supplierPrice,
    priceUnits,
  };
}

/*
 * التكلفة الفعلية للوحدة بعد أي خصم.
 *
 * purchase_items.unit_cost
 * = السعر الأصلي الذي أدخله المستخدم.
 *
 * purchase_items.line_total
 * = القيمة المحاسبية النهائية للبند.
 *
 * لذلك تكلفة المخزون الفعلية للوحدة
 * تشتق من:
 *
 * line_total ÷ quantity
 */
function getEffectivePurchaseUnitCost(item: {
  quantity?: number | null;
  line_total?: number | null;
  unit_cost?: number | null;
}) {
  const quantity = Number(item.quantity ?? 0);

  const hasLineTotal =
    item.line_total !== null && item.line_total !== undefined;

  if (hasLineTotal) {
    const lineTotal = Number(item.line_total);

    if (
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      !Number.isFinite(lineTotal) ||
      lineTotal < 0
    ) {
      throw new Error('تكلفة شراء الصنف غير صحيحة');
    }

    return preciseDivide(lineTotal, quantity);
  }

  const unitCost = Number(item.unit_cost ?? 0);

  if (!Number.isFinite(unitCost) || unitCost < 0) {
    throw new Error('تكلفة شراء الصنف غير صحيحة');
  }

  return unitCost;
}

function getPurchaseBuyPriceFromSnapshot(item: { unit_cost?: number | null }) {
  const unitCost = Number(item.unit_cost ?? 0);

  if (!Number.isFinite(unitCost) || unitCost < 0) {
    throw new Error('سعر شراء الصنف غير صحيح');
  }

  return preservePrecision(unitCost);
}

function pricePurchaseItems<
  T extends {
    variant: { id: number };
    quantity: number;
    unitCost: number;
    supplierPrice: number | null;
    priceUnits: number | null;
  },
>(items: T[], discountTypeInput: unknown, discountInputValue: unknown) {
  const discountType = discountTypeInput === 'percent' ? 'percent' : 'amount';

  const discountInput = Number(discountInputValue ?? 0);

  if (!Number.isFinite(discountInput) || discountInput < 0) {
    throw new Error(
      '\u0642\u064a\u0645\u0629 \u062e\u0635\u0645 \u0641\u0627\u062a\u0648\u0631\u0629 \u0627\u0644\u0634\u0631\u0627\u0621 \u063a\u064a\u0631 \u0635\u062d\u064a\u062d\u0629',
    );
  }

  if (discountType === 'percent' && discountInput > 100) {
    throw new Error(
      '\u0646\u0633\u0628\u0629 \u0627\u0644\u062e\u0635\u0645 \u0644\u0627 \u064a\u0645\u0643\u0646 \u0623\u0646 \u062a\u062a\u062c\u0627\u0648\u0632 100%',
    );
  }

  const financials = calculatePurchaseFinancials(
    items.map((item) => ({
      variantId: Number(item.variant.id),
      quantity: item.quantity,
      unitCost: item.unitCost,
      supplierPrice: item.supplierPrice,
      priceUnits: item.priceUnits,
    })),
    discountType,
    discountInput,
  );

  const preparedItems = items.map((item, index) => ({
    ...item,
    grossLineTotal: financials.lines[index].grossTotal,
    lineDiscount: financials.lines[index].discount,
    lineTotal: financials.lines[index].netTotal,
    effectiveUnitCost: financials.lines[index].effectiveUnitCost,
  }));

  return {
    subTotal: financials.subTotal,
    discountType,
    discountInput,
    discountValue: financials.discountValue,
    exactTotalAmount: financials.totalAmount,
    preparedItems,
  };
}

export function createPurchaseInvoice(input: CreatePurchaseInput) {
  const db = getDb();

  const supplierId = Number(input.supplier_id);

  const rawPaidAmountInput = Number(input.paid_amount ?? 0);

  if (!Number.isFinite(rawPaidAmountInput) || rawPaidAmountInput < 0) {
    throw new Error('المبلغ المدفوع غير صحيح');
  }

  const cashAmountInput = roundMoney(rawPaidAmountInput);

  const actorId = Number(input.actor_id || 0);

  const paymentMethod = resolveCashAccount(input.payment_method || 'cash');
  const transferFee = resolveOutgoingTransferFee(
    paymentMethod,
    cashAmountInput,
    input.transfer_fee,
  );

  const openShift =
    cashAmountInput > 0
      ? resolveFinancialOperationShift(
          actorId,
          [paymentMethod],
          'لا يمكن دفع فاتورة شراء من درج المحل بدون شفت مفتوح',
        )
      : null;

  const businessDate = resolveFinancialBusinessDate(openShift?.id ?? null);

  if (!supplierId) {
    throw new Error('اختار المورد');
  }

  if (!input.items?.length) {
    throw new Error('لا توجد أصناف في فاتورة الشراء');
  }

  const tx = db.transaction(() => {
    const supplier = db
      .prepare(`SELECT * FROM suppliers WHERE id = ? AND is_active = 1 LIMIT 1`)
      .get(supplierId) as any;

    if (!supplier) {
      throw new Error('المورد غير موجود');
    }

    const getVariant = db.prepare(`
      SELECT
        v.id,
        v.barcode,
        v.size,
        v.color,
        v.buy_price,
        v.is_active AS variant_active,
        p.is_active AS product_active,
        p.name AS product_name
      FROM product_variants v
      JOIN products p ON p.id = v.product_id
      WHERE v.id = ?
      LIMIT 1
    `);

    const seenVariantIds = new Set<number>();

    const basePreparedItems = input.items.map((item) => {
      const variantId = Number(item.variant_id);

      if (!variantId || seenVariantIds.has(variantId)) {
        throw new Error('يوجد صنف مكرر أو غير صحيح داخل فاتورة الشراء');
      }

      seenVariantIds.add(variantId);

      const variant = getVariant.get(variantId) as any;

      if (!variant) {
        throw new Error('الصنف غير موجود');
      }

      if (
        Number(variant.variant_active) !== 1 ||
        Number(variant.product_active) !== 1
      ) {
        throw new Error(
          `الصنف "${variant.product_name}" غير نشط. فعّل المنتج والصنف قبل إضافته إلى فاتورة شراء جديدة.`,
        );
      }

      const pricing = preparePurchaseItemInput(item, variant.product_name);

      return {
        variant,

        ...pricing,
      };
    });

    const {
      subTotal,
      discountType,
      discountInput,
      discountValue,
      exactTotalAmount,
      preparedItems,
    } = pricePurchaseItems(
      basePreparedItems,
      input.discount_type,
      input.discount_input,
    );

    const totalAmount = exactTotalAmount;

    const settleFullBalance = Boolean(input.settle_full_balance);

    const availableSupplierCredit = getSupplierAvailableCredit(db, supplierId);

    /*
     * الأولوية المحاسبية:
     *
     * 1. نحترم الكاش الذي أدخله المستخدم.
     * 2. الرصيد الدائن يكمل الجزء المتبقي فقط.
     *
     * مثال:
     * فاتورة 981.75
     * رصيد دائن 100
     * المستخدم دفع 982 كتسوية كاملة
     * => لا نستخدم الرصيد الدائن.
     *
     * مثال:
     * فاتورة 2000
     * رصيد دائن 1000
     * المستخدم دفع 1000
     * => نستخدم 1000 من الرصيد
     *    وتغلق الفاتورة بالكامل.
     */

    let supplierCreditApplied = 0;

    let cashAccountingAmount = 0;

    let paidAmount = 0;

    let remainingAmount = totalAmount;

    let roundingAdjustment = 0;

    /*
     * الكاش الحقيقي الخارج.
     */
    const cashPaidAmount = cashAmountInput;

    const overpaymentToCredit = Boolean(input.overpayment_to_credit);

    const supplierOverpayment = overpaymentToCredit
      ? normalizePreciseZero(preciseSubtract(cashPaidAmount, totalAmount))
      : 0;

    if (overpaymentToCredit && !hasPositivePreciseAmount(totalAmount)) {
      throw new Error(
        'لا يمكن ترحيل زيادة الدفع على فاتورة قيمتها صفر؛ استخدم دفعة مقدمة للمورد',
      );
    }

    if (
      overpaymentToCredit &&
      (settleFullBalance || !hasPositivePreciseAmount(supplierOverpayment))
    ) {
      throw new Error('قيمة زيادة دفع المورد غير صحيحة');
    }

    if (hasPositivePreciseAmount(supplierOverpayment)) {
      // قيمة الفاتورة تظل كما هي.
      // الزائد عن مبلغ التسوية النقدية يُرحّل لرصيد المورد.
      cashAccountingAmount = totalAmount;
      supplierCreditApplied = 0;
      paidAmount = totalAmount;
      remainingAmount = 0;
      roundingAdjustment = 0;
    } else if (settleFullBalance) {
      /*
       * أولًا:
       * هل الكاش المدخل وحده
       * يكفي لتسوية كامل الفاتورة؟
       *
       * لو نعم، نحافظ على الرصيد
       * الدائن كما هو.
       */
      const noCreditSettlement = resolveWholeMoneySettlement(
        cashPaidAmount,
        totalAmount,
      );

      const noCreditZeroSettlement =
        cashPaidAmount === 0 && roundMoney(totalAmount) === 0;

      if (noCreditSettlement.isFullSettlement || noCreditZeroSettlement) {
        supplierCreditApplied = 0;

        cashAccountingAmount = totalAmount;

        paidAmount = totalAmount;

        remainingAmount = 0;

        roundingAdjustment = preciseSubtract(
          cashPaidAmount,
          cashAccountingAmount,
        );
      } else {
        /*
         * الكاش وحده لا يغلق الفاتورة.
         *
         * نحاول استخدام أكبر قدر متاح
         * من رصيد المورد الدائن.
         */
        const maxSupplierCredit = normalizePreciseZero(
          Math.min(totalAmount, availableSupplierCredit),
        );

        const targetAfterMaxCredit = normalizePreciseZero(
          Math.max(0, preciseSubtract(totalAmount, maxSupplierCredit)),
        );

        const maxCreditSettlement = resolveWholeMoneySettlement(
          cashPaidAmount,
          targetAfterMaxCredit,
        );

        const maxCreditZeroSettlement =
          cashPaidAmount === 0 && roundMoney(targetAfterMaxCredit) === 0;

        if (maxCreditSettlement.isFullSettlement || maxCreditZeroSettlement) {
          /*
           * أكبر رصيد دائن متاح
           * + الكاش
           * يغلق الفاتورة.
           */
          supplierCreditApplied = maxSupplierCredit;

          cashAccountingAmount = targetAfterMaxCredit;
        } else {
          /*
           * قد لا نحتاج كل الرصيد الدائن.
           *
           * مثال:
           * فاتورة = 1000
           * الرصيد الدائن = 700
           * المستخدم دفع = 500
           *
           * نستخدم 500 فقط من الرصيد.
           */
          const requiredSupplierCredit = normalizePreciseZero(
            Math.max(0, preciseSubtract(totalAmount, cashPaidAmount)),
          );

          if (exceedsPreciseAmount(requiredSupplierCredit, maxSupplierCredit)) {
            throw new Error(
              `لتسوية كامل الفاتورة لا يكفي المبلغ المدفوع مع الرصيد الدائن المتاح`,
            );
          }

          const targetAfterRequiredCredit = normalizePreciseZero(
            Math.max(0, preciseSubtract(totalAmount, requiredSupplierCredit)),
          );

          const requiredCreditSettlement = resolveWholeMoneySettlement(
            cashPaidAmount,
            targetAfterRequiredCredit,
          );

          const requiredCreditZeroSettlement =
            cashPaidAmount === 0 && roundMoney(targetAfterRequiredCredit) === 0;

          if (
            !requiredCreditSettlement.isFullSettlement &&
            !requiredCreditZeroSettlement
          ) {
            throw new Error(
              'قيمة الدفع لا تطابق تسوية كامل الفاتورة بعد احتساب الرصيد الدائن',
            );
          }

          supplierCreditApplied = requiredSupplierCredit;

          cashAccountingAmount = targetAfterRequiredCredit;
        }

        paidAmount = totalAmount;

        remainingAmount = 0;

        roundingAdjustment = preciseSubtract(
          cashPaidAmount,
          cashAccountingAmount,
        );
      }
    } else {
      /*
       * دفعة عادية وليست تسوية كاملة.
       *
       * الكاش أولًا.
       */
      if (exceedsPreciseAmount(cashPaidAmount, totalAmount)) {
        throw new Error(
          'المبلغ المدفوع أكبر من المستحق؛ فعّل تسوية كامل الفاتورة إذا كنت تريد إقفال فرق القروش',
        );
      }

      cashAccountingAmount = preservePrecision(
        Math.min(cashPaidAmount, totalAmount),
      );

      const remainingAfterCash = normalizePreciseZero(
        Math.max(0, preciseSubtract(totalAmount, cashAccountingAmount)),
      );

      /*
       * الرصيد الدائن يغطي ما تبقى
       * بعد الدفعة الفعلية فقط.
       */
      supplierCreditApplied = normalizePreciseZero(
        Math.min(remainingAfterCash, availableSupplierCredit),
      );

      paidAmount = normalizePreciseZero(
        preciseAdd(cashAccountingAmount, supplierCreditApplied),
      );

      remainingAmount = normalizePreciseZero(
        Math.max(0, preciseSubtract(totalAmount, paidAmount)),
      );

      roundingAdjustment = 0;
    }

    const paymentStatus = normalizePaymentStatus(
      totalAmount,
      paidAmount,
      remainingAmount,
    );

    const dueDate = hasPositivePreciseAmount(remainingAmount)
      ? calculatePurchaseDueDate(
          db,
          businessDate,
          supplier.credit_days == null ? null : Number(supplier.credit_days),
        )
      : null;

    const purchaseResult = db
      .prepare(
        `
        INSERT INTO purchase_invoices (
          supplier_id,

          total_amount,
          exact_total_amount,
          rounding_adjustment,
          settle_full_balance,

          sub_total,
          discount_type,
          discount_input,
          discount_value,

          paid_amount,
          remaining_amount,
          payment_status,

          payment_method,
          notes,

          status,
          business_date,
          shift_id
        )

        VALUES (
          ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?,
          'active',
          ?, ?
        )
        `,
      )
      .run(
        supplierId,

        totalAmount,
        exactTotalAmount,
        roundingAdjustment,
        settleFullBalance ? 1 : 0,

        subTotal,
        discountType,
        discountInput,
        discountValue,

        paidAmount,
        remainingAmount,
        paymentStatus,

        paymentMethod,
        input.notes?.trim() || null,

        businessDate,
        openShift?.id ?? null,
      );

    const purchaseId = Number(purchaseResult.lastInsertRowid);

    if (hasPositivePreciseAmount(supplierOverpayment)) {
      db.prepare(
        `
        INSERT INTO supplier_account_credits (
          supplier_id,
          source_type,
          source_id,
          amount,
          payment_method,
          notes,
          created_by,
          business_date,
          shift_id
        )
        VALUES (
          ?,
          'purchase_overpayment',
          ?, ?, ?, ?, ?, ?, ?
        )
      `,
      ).run(
        supplierId,
        purchaseId,
        supplierOverpayment,
        paymentMethod,
        `زيادة دفع على فاتورة شراء #${purchaseId}`,
        actorId > 0 ? actorId : null,
        businessDate,
        openShift?.id ?? null,
      );
    }

    const allocatedSupplierCredit = allocateSupplierCreditToPurchase(db, {
      supplier_id: supplierId,

      purchase_id: purchaseId,

      amount: supplierCreditApplied,
    });

    if (!samePreciseAmount(allocatedSupplierCredit, supplierCreditApplied)) {
      throw new Error('قيمة الرصيد الدائن الموزعة غير متطابقة');
    }

    db.prepare(
      `
      UPDATE purchase_invoices

      SET due_date = ?

      WHERE id = ?
      `,
    ).run(dueDate, purchaseId);

    const insertItem = db.prepare(`
      INSERT INTO purchase_items (
        purchase_id,
        variant_id,
        product_name,
        barcode,
        size,
        color,
        quantity,
        unit_cost,
        previous_buy_price,
        line_total,
        supplier_price,
        price_units
      )
      VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?
      )
    `);

    const updateVariantCost = db.prepare(`
      UPDATE product_variants
      SET buy_price = ?
      WHERE id = ?
    `);

    for (const item of preparedItems) {
      insertItem.run(
        purchaseId,
        item.variant.id,
        item.variant.product_name,
        item.variant.barcode ?? null,
        item.variant.size ?? null,
        item.variant.color ?? null,
        item.quantity,

        /*
         * نحفظ السعر الأصلي كما أدخله المستخدم.
         */
        item.unitCost,

        Number(item.variant.buy_price || 0),
        item.lineTotal,
        item.supplierPrice,
        item.priceUnits,
      );

      receiveStockAtCost(db, {
        variant_id: Number(item.variant.id),

        quantity: item.quantity,

        unit_cost: item.effectiveUnitCost,
        cost_value: item.lineTotal,
        created_by: actorId || null,
        reference_id: purchaseId,

        reference_type: 'purchase',

        notes: `دخول مخزون من فاتورة شراء رقم ${purchaseId}`,
      });

      updateVariantCost.run(item.unitCost, item.variant.id);
    }

    db.prepare(
      `
      UPDATE suppliers

      SET
        total_purchased =
            ROUND(IFNULL(
              total_purchased,
              0
            ) + ?, 2),
 
        updated_at =
          CURRENT_TIMESTAMP

      WHERE id = ?
      `,
    ).run(totalAmount, supplierId);

    if (hasPositivePreciseAmount(supplierOverpayment)) {
      applyAvailableSupplierCreditToOpenPurchases(db, supplierId);
    }

    rebuildSupplierBalance(db, supplierId);

    if (hasPositivePreciseAmount(cashAccountingAmount)) {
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
        purchaseId,
        cashAccountingAmount,
        paymentMethod,
        `دفعة عند إنشاء فاتورة شراء رقم ${purchaseId}`,
      );

      /*
       * حركة مالية فعلية تسجل فقط
       * لو خرج كاش حقيقي.
       */
      if (cashPaidAmount > 0) {
        createCashMovement({
          type: 'supplier_payment',
          direction: 'out',

          amount: cashPaidAmount,

          payment_method: paymentMethod,

          reference_id: purchaseId,
          reference_type: 'purchase_invoice',

          notes: `دفع فاتورة شراء رقم ${purchaseId}`,

          created_by: actorId,
          business_date: businessDate,
          shift_id: openShift?.id ?? null,
        });
      }
    }

    const transferFeeExpenseId = recordLinkedTransferFee({
      source: 'purchase',
      sourceId: purchaseId,
      supplierId,
      cashAmount: cashPaidAmount,
      fee: transferFee,
      account: paymentMethod,
      actorId,
      businessDate,
      shiftId: openShift?.id ?? null,
    });
    return {
      purchaseId,
      transfer_fee: transferFee,
      transfer_fee_expense_id: transferFeeExpenseId,
      total_cash_out: supplierTransferCashTotal(cashPaidAmount, transferFee),
      total_amount: totalAmount,
      exact_total_amount: exactTotalAmount,
      rounding_adjustment: roundingAdjustment,
      paid_amount: paidAmount,
      cash_amount: cashPaidAmount,
      supplier_credit_applied: supplierCreditApplied,
      settle_full_balance: settleFullBalance,
      remaining_amount: remainingAmount,
      payment_status: paymentStatus,
      due_date: dueDate,
      shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}

function getPreviousBuyPriceForPurchaseEdit(
  db: ReturnType<typeof getDb>,
  variantIdInput: number,
  purchaseIdInput: number,
  oldPreviousBuyPrice?: number | null,
) {
  const variantId = Number(variantIdInput);
  const purchaseId = Number(purchaseIdInput);

  if (oldPreviousBuyPrice !== null && oldPreviousBuyPrice !== undefined) {
    const oldValue = Number(oldPreviousBuyPrice);

    if (Number.isFinite(oldValue) && oldValue >= 0) {
      return oldValue;
    }
  }

  const previousActivePurchase = db
    .prepare(
      `
      SELECT
        pii.quantity,
        pii.unit_cost,
        pii.line_total,
        pi.discount_value

      FROM purchase_items pii

      JOIN purchase_invoices pi
        ON pi.id = pii.purchase_id

      WHERE
        pii.variant_id = ?
        AND pii.purchase_id < ?

        AND IFNULL(
          pi.status,
          'active'
        ) <> 'cancelled'

      ORDER BY
        pii.purchase_id DESC,
        pii.id DESC

      LIMIT 1
      `,
    )
    .get(variantId, purchaseId) as
    | {
        quantity: number;
        unit_cost: number;
        line_total: number;
        discount_value: number;
      }
    | undefined;

  if (previousActivePurchase) {
    return getPurchaseBuyPriceFromSnapshot(previousActivePurchase);
  }

  /*
   * لو الصنف بيتضاف لفاتورة قديمة
   * ويوجد شراء أحدث منه، Snapshot
   * أول فاتورة أحدث يعبر عن السعر
   * الذي كان موجودًا قبلها.
   */
  const nextPurchaseSnapshot = db
    .prepare(
      `
      SELECT
        pii.previous_buy_price

      FROM purchase_items pii

      WHERE
        pii.variant_id = ?
        AND pii.purchase_id > ?
        AND pii.previous_buy_price IS NOT NULL

      ORDER BY
        pii.purchase_id ASC,
        pii.id ASC

      LIMIT 1
      `,
    )
    .get(variantId, purchaseId) as
    | {
        previous_buy_price: number;
      }
    | undefined;

  if (nextPurchaseSnapshot) {
    const value = Number(nextPurchaseSnapshot.previous_buy_price);

    if (Number.isFinite(value) && value >= 0) {
      return value;
    }
  }

  const variant = db
    .prepare(
      `
      SELECT buy_price

      FROM product_variants

      WHERE id = ?

      LIMIT 1
      `,
    )
    .get(variantId) as
    | {
        buy_price: number;
      }
    | undefined;

  const value = Number(variant?.buy_price);

  if (!Number.isFinite(value) || value < 0) {
    throw new Error('تعذر تحديد سعر الشراء السابق للصنف');
  }

  return value;
}

function recalculateVariantBuyPrice(
  db: ReturnType<typeof getDb>,
  variantIdInput: number,
  fallbackPreviousBuyPrice?: number | null,
) {
  const variantId = Number(variantIdInput);

  if (!variantId) {
    throw new Error('رقم الصنف غير صحيح');
  }

  const latestActivePurchase = db
    .prepare(
      `
      SELECT
        pii.quantity,
        pii.unit_cost,
        pii.line_total,
        pi.discount_value

      FROM purchase_items pii

      JOIN purchase_invoices pi
        ON pi.id = pii.purchase_id

      WHERE pii.variant_id = ?

        AND IFNULL(
          pi.status,
          'active'
        ) <> 'cancelled'

      ORDER BY
        pi.id DESC,
        pii.id DESC

      LIMIT 1
      `,
    )
    .get(variantId) as
    | {
        quantity: number;
        unit_cost: number;
        line_total: number;
        discount_value: number;
      }
    | undefined;

  let nextBuyPrice: number | null = null;

  if (latestActivePurchase) {
    nextBuyPrice = getPurchaseBuyPriceFromSnapshot(latestActivePurchase);
  } else if (
    fallbackPreviousBuyPrice !== null &&
    fallbackPreviousBuyPrice !== undefined &&
    Number.isFinite(Number(fallbackPreviousBuyPrice))
  ) {
    nextBuyPrice = Number(fallbackPreviousBuyPrice);
  } else {
    const firstPurchase = db
      .prepare(
        `
        SELECT
          previous_buy_price

        FROM purchase_items

        WHERE variant_id = ?

        ORDER BY
          purchase_id ASC,
          id ASC

        LIMIT 1
        `,
      )
      .get(variantId) as
      | {
          previous_buy_price: number | null;
        }
      | undefined;

    if (
      firstPurchase?.previous_buy_price === null ||
      firstPurchase?.previous_buy_price === undefined
    ) {
      throw new Error(
        'تعذر استرجاع سعر الشراء السابق لهذا الصنف لأن الفاتورة قديمة ولا تحتوي على سجل للتكلفة السابقة',
      );
    }

    nextBuyPrice = Number(firstPurchase.previous_buy_price);
  }

  if (!Number.isFinite(nextBuyPrice) || Number(nextBuyPrice) < 0) {
    throw new Error('سعر الشراء السابق للصنف غير صحيح');
  }

  db.prepare(
    `
    UPDATE product_variants

    SET buy_price = ?

    WHERE id = ?
    `,
  ).run(Number(nextBuyPrice), variantId);
}

export function updatePurchaseInvoice(input: UpdatePurchaseInput) {
  const db = getDb();

  const purchaseId = Number(input.purchase_id || 0);

  const actorId = Number(input.actor_id || 0);

  const reason = String(input.reason || '').trim();

  if (!purchaseId) {
    throw new Error('رقم فاتورة الشراء غير صحيح');
  }

  if (!actorId) {
    throw new Error('المستخدم غير صحيح');
  }

  if (!reason) {
    throw new Error('اكتب سبب تعديل فاتورة الشراء');
  }

  if (!input.items?.length) {
    throw new Error('لا توجد أصناف في فاتورة الشراء');
  }

  const tx = db.transaction(() => {
    const purchase = db
      .prepare(
        `
        SELECT
          pi.*,

          IFNULL(
            pi.status,
            'active'
          ) AS safe_status

        FROM purchase_invoices pi

        WHERE pi.id = ?

        LIMIT 1
        `,
      )
      .get(purchaseId) as any;

    if (!purchase) {
      throw new Error('فاتورة الشراء غير موجودة');
    }

    if (purchase.safe_status === 'cancelled') {
      throw new Error('لا يمكن تعديل فاتورة شراء ملغاة');
    }

    if (purchase.safe_status === 'opening_balance') {
      throw new Error('الرصيد الافتتاحي لا يتم تعديله كفاتورة شراء');
    }

    const existingOverpayment = db
      .prepare(
        `
      SELECT id
      FROM supplier_account_credits
      WHERE source_type = 'purchase_overpayment'
        AND source_id = ?
        AND cancelled_at IS NULL
      LIMIT 1
    `,
      )
      .get(purchaseId);

    if (existingOverpayment) {
      throw new Error(
        'لا يمكن تعديل فاتورة نتج عنها رصيد زيادة دفع؛ يلزم معالجة الرصيد المرتبط بها أولًا',
      );
    }

    const activeSupplierCreditAllocation = db
      .prepare(
        `
        SELECT
          IFNULL(
            SUM(amount),
            0
          ) AS amount

        FROM supplier_credit_allocations

        WHERE
          purchase_id = ?

          AND cancelled_at
            IS NULL
        `,
      )
      .get(purchaseId) as {
      amount: number;
    };

    if (
      hasPositivePreciseAmount(
        Number(activeSupplierCreditAllocation?.amount || 0),
      ) ||
      hasPositivePreciseAmount(
        getSupplierAccountCreditAllocatedToPurchase(db, purchaseId),
      )
    ) {
      throw new Error(
        'لا يمكن تعديل فاتورة شراء تم استخدام رصيد دائن للمورد عليها؛ ألغِ الفاتورة وأنشئها من جديد',
      );
    }

    /*
     * أي تاريخ مرتجعات يمنع تعديل
     * أصل الفاتورة، حتى لو المرتجع
     * تم إلغاؤه لاحقًا.
     */
    const returnHistory = db
      .prepare(
        `
        SELECT COUNT(*) AS count

        FROM purchase_returns

        WHERE purchase_id = ?
        `,
      )
      .get(purchaseId) as {
      count: number;
    };

    if (Number(returnHistory?.count || 0) > 0) {
      throw new Error('لا يمكن تعديل فاتورة لها سجل مرتجعات شراء سابق');
    }

    /*
     * دفعة وقت إنشاء الفاتورة نفسها
     * مسموح بتعديلها مع الفاتورة.
     *
     * أي دفعة لاحقة أو Batch تاريخي
     * يمنع تعديل أصل الفاتورة.
     */
    const laterPayments = db
      .prepare(
        `
        SELECT COUNT(*) AS count

        FROM supplier_payments sp

        WHERE
          sp.purchase_id = ?

          AND NOT (
            sp.batch_id IS NULL

            AND IFNULL(
              sp.notes,
              ''
            ) LIKE ?
          )
        `,
      )
      .get(purchaseId, `دفعة عند إنشاء فاتورة شراء رقم ${purchaseId}%`) as {
      count: number;
    };

    if (Number(laterPayments?.count || 0) > 0) {
      throw new Error(
        'لا يمكن تعديل فاتورة الشراء لأنها تحتوي على سجل دفعات مورد لاحقة',
      );
    }

    const businessDateRow = db
      .prepare(
        `
        SELECT
          COALESCE(
            NULLIF(?, ''),
            erp_business_date(?),
            erp_business_date(CURRENT_TIMESTAMP)
          ) AS business_date
        `,
      )
      .get(purchase.business_date, purchase.created_at) as {
      business_date: string;
    };

    const businessDate = String(
      businessDateRow?.business_date || getCurrentBusinessDate(db),
    );

    const closedDay = db
      .prepare(
        `
        SELECT id

        FROM cash_day_closings

        WHERE business_date = ?

        LIMIT 1
        `,
      )
      .get(businessDate);

    if (closedDay) {
      throw new Error(
        `لا يمكن تعديل الفاتورة لأن يوم ${businessDate} تم تقفيله`,
      );
    }

    const originalShiftId = Number(purchase.shift_id || 0);

    if (originalShiftId > 0) {
      const currentShift = getOpenCashShift();

      if (!currentShift || Number(currentShift.id) !== originalShiftId) {
        throw new Error('لا يمكن تعديل فاتورة شراء من شفت تم إغلاقه');
      }
    }

    const oldSupplierId = Number(purchase.supplier_id);

    const nextSupplierId = Number(input.supplier_id);

    if (!nextSupplierId) {
      throw new Error('اختار المورد');
    }

    const nextSupplier = db
      .prepare(
        `
        SELECT *

        FROM suppliers

        WHERE id = ?

        LIMIT 1
        `,
      )
      .get(nextSupplierId) as any;

    if (!nextSupplier) {
      throw new Error('المورد غير موجود');
    }

    if (
      nextSupplierId !== oldSupplierId &&
      Number(nextSupplier.is_active) !== 1
    ) {
      throw new Error('لا يمكن نقل الفاتورة إلى مورد غير مفعل');
    }

    const oldItems = db
      .prepare(
        `
        SELECT *

        FROM purchase_items

        WHERE purchase_id = ?

        ORDER BY id ASC
        `,
      )
      .all(purchaseId) as any[];

    if (oldItems.length === 0) {
      throw new Error('لا توجد أصناف داخل فاتورة الشراء');
    }

    if (hasUnsafeStoredPurchaseDiscount(purchase, oldItems)) {
      throw new Error(UNSAFE_LEGACY_PURCHASE_MESSAGE);
    }

    const oldItemByVariant = new Map<number, any>();

    const oldItemsByVariant = new Map<number, any[]>();

    for (const item of oldItems) {
      const variantId = Number(item.variant_id);

      if (!oldItemByVariant.has(variantId)) {
        oldItemByVariant.set(variantId, item);
      }

      const variantItems = oldItemsByVariant.get(variantId) ?? [];

      variantItems.push(item);

      oldItemsByVariant.set(variantId, variantItems);
    }

    const seenVariants = new Set<number>();

    const getVariant = db.prepare(
      `
      SELECT
        v.id,
        v.barcode,
        v.size,
        v.color,
        v.buy_price,

        v.is_active AS variant_active,
        p.is_active AS product_active,
        p.name AS product_name

      FROM product_variants v

      JOIN products p
        ON p.id = v.product_id

      WHERE v.id = ?

      LIMIT 1
      `,
    );

    const basePreparedItems = input.items.map((rawItem) => {
      const variantId = Number(rawItem.variant_id);

      if (!variantId || seenVariants.has(variantId)) {
        throw new Error('يوجد صنف مكرر أو غير صحيح داخل الفاتورة');
      }

      seenVariants.add(variantId);

      const variant = getVariant.get(variantId) as any;

      if (!variant) {
        throw new Error('الصنف غير موجود');
      }

      const oldItem = oldItemByVariant.get(variantId);

      if (
        !oldItem &&
        (Number(variant.variant_active) !== 1 ||
          Number(variant.product_active) !== 1)
      ) {
        throw new Error(
          `لا يمكن إضافة الصنف "${variant.product_name}" لأنه غير نشط.`,
        );
      }

      const pricing = preparePurchaseItemInput(rawItem, variant.product_name);

      return {
        variant,

        ...pricing,

        previousBuyPrice: getPreviousBuyPriceForPurchaseEdit(
          db,
          variantId,
          purchaseId,
          oldItem?.previous_buy_price,
        ),
      };
    });

    const {
      subTotal,
      discountType,
      discountInput,
      discountValue,
      exactTotalAmount,
      preparedItems,
    } = pricePurchaseItems(
      basePreparedItems,
      input.discount_type,
      input.discount_input,
    );

    const totalAmount = preservePrecision(exactTotalAmount);

    const rawPaidAmount = Number(input.paid_amount || 0);

    if (!Number.isFinite(rawPaidAmount) || rawPaidAmount < 0) {
      throw new Error('المبلغ المدفوع غير صحيح');
    }

    /*
     * أي دفع فعلي عندنا
     * بالجنيه الصحيح.
     */
    const cashPaidAmount = roundMoney(rawPaidAmount);

    const settleFullBalance = Boolean(input.settle_full_balance);

    let paidAmount = 0;

    let remainingAmount = totalAmount;

    let roundingAdjustment = 0;

    if (settleFullBalance) {
      const settlement = resolveWholeMoneySettlement(
        cashPaidAmount,
        totalAmount,
      );

      const zeroCashSettlement =
        cashPaidAmount === 0 && roundMoney(totalAmount) === 0;

      if (!settlement.isFullSettlement && !zeroCashSettlement) {
        throw new Error(
          `لتسوية كامل الفاتورة يجب أن يكون المبلغ المدفوع ${roundMoney(
            totalAmount,
          )} ج.م`,
        );
      }

      paidAmount = totalAmount;

      remainingAmount = 0;

      roundingAdjustment = preciseSubtract(cashPaidAmount, totalAmount);
    } else {
      if (exceedsPreciseAmount(cashPaidAmount, totalAmount)) {
        throw new Error(
          'المبلغ المدفوع أكبر من المستحق؛ فعّل تسوية كامل الفاتورة إذا كنت تريد إقفال فرق القروش',
        );
      }

      paidAmount = preservePrecision(Math.min(cashPaidAmount, totalAmount));

      remainingAmount = normalizePreciseZero(
        Math.max(0, preciseSubtract(totalAmount, paidAmount)),
      );

      roundingAdjustment = 0;
    }

    const paymentStatus = normalizePaymentStatus(
      totalAmount,
      paidAmount,
      remainingAmount,
    );

    const oldPaidAmount = preservePrecision(Number(purchase.paid_amount || 0));

    const oldRemainingAmount = normalizePreciseZero(
      Number(purchase.remaining_amount || 0),
    );

    const oldCashAmount = resolveStoredPurchaseInitialCashAmount(purchase);

    const preserveDueDate =
      hasPositivePreciseAmount(oldRemainingAmount) &&
      oldSupplierId === nextSupplierId;

    let dueDate: string | null = null;

    if (preserveDueDate) {
      const storedDueDate = String(purchase.due_date || '').trim();

      if (storedDueDate && !/^\d{4}-\d{2}-\d{2}$/.test(storedDueDate)) {
        throw new Error('تاريخ استحقاق فاتورة الشراء المحفوظ غير صحيح');
      }

      dueDate = storedDueDate || null;
    } else if (hasPositivePreciseAmount(remainingAmount)) {
      dueDate = calculatePurchaseDueDate(
        db,
        businessDate,
        nextSupplier.credit_days == null
          ? null
          : Number(nextSupplier.credit_days),
      );
    }

    const oldTotalAmount = preservePrecision(
      Number(purchase.total_amount || 0),
    );

    const oldPaymentMethod = resolveCashAccount(
      purchase.payment_method || 'cash',
    );

    const newPaymentMethod = resolveCashAccount(
      input.payment_method || purchase.payment_method || 'cash',
    );

    assertPaymentMethodChange(newPaymentMethod, [oldPaymentMethod]);

    const feePlan = planTransferFeeCorrection({
      source: 'purchase',
      sourceId: purchaseId,
      previousAccount: oldPaymentMethod,
      previousAmount: oldCashAmount,
      account: newPaymentMethod,
      amount: cashPaidAmount,
      override: input.transfer_fee,
    });

    const oldFinancialShift =
      oldCashAmount > 0
        ? resolveFinancialOperationShift(
            actorId,
            [oldPaymentMethod],
            'لا يمكن تعديل فاتورة شراء تمس درج المحل بدون شفت مفتوح',
          )
        : null;

    const newFinancialShift =
      cashPaidAmount > 0
        ? resolveFinancialOperationShift(
            actorId,
            [newPaymentMethod],
            'لا يمكن تعديل فاتورة شراء تمس درج المحل بدون شفت مفتوح',
          )
        : null;

    const nextShiftId =
      originalShiftId > 0 ? originalShiftId : (newFinancialShift?.id ?? null);

    const oldInitialPayment = db
      .prepare(
        `
        SELECT
          id,
          created_at

        FROM supplier_payments

        WHERE
          purchase_id = ?
          AND batch_id IS NULL

          AND IFNULL(
            notes,
            ''
          ) LIKE ?

        ORDER BY id ASC

        LIMIT 1
        `,
      )
      .get(purchaseId, `دفعة عند إنشاء فاتورة شراء رقم ${purchaseId}%`) as
      | {
          id: number;
          created_at: string;
        }
      | undefined;

    const oldQuantityByVariant = new Map<number, number>();

    const oldFallbackByVariant = new Map<number, number | null>();

    for (const item of oldItems) {
      const variantId = Number(item.variant_id);

      oldQuantityByVariant.set(
        variantId,

        Number(oldQuantityByVariant.get(variantId) || 0) +
          Number(item.quantity || 0),
      );

      if (!oldFallbackByVariant.has(variantId)) {
        oldFallbackByVariant.set(variantId, item.previous_buy_price ?? null);
      }
    }

    const newQuantityByVariant = new Map<number, number>();

    for (const item of preparedItems) {
      newQuantityByVariant.set(Number(item.variant.id), Number(item.quantity));
    }

    const affectedVariantIds = Array.from(
      new Set([...oldQuantityByVariant.keys(), ...newQuantityByVariant.keys()]),
    );

    const preparedItemByVariant = new Map<
      number,
      (typeof preparedItems)[number]
    >();

    for (const item of preparedItems) {
      preparedItemByVariant.set(Number(item.variant.id), item);
    }

    /*
     * عكس دفعة إنشاء الفاتورة القديمة.
     * الحركة الأصلية تظل محفوظة.
     */
    if (oldCashAmount > 0) {
      createCashMovement({
        type: 'supplier_payment',

        direction: 'in',

        amount: oldCashAmount,

        payment_method: oldPaymentMethod,

        reference_id: purchaseId,

        reference_type: 'purchase_edit_reversal',

        notes: `عكس دفعة فاتورة شراء #${purchaseId} قبل التعديل`,

        created_by: actorId,

        business_date: businessDate,

        shift_id: oldFinancialShift?.id ?? null,
      });
    }

    /*
     * نصحح أثر المخزون كعملية عكس + تطبيق.
     *
     * المبيعات السابقة تظل محتفظة
     * بـ Cost Snapshot الخاص بها.
     */
    for (const variantId of affectedVariantIds) {
      const oldVariantItems = oldItemsByVariant.get(variantId) ?? [];

      const newItem = preparedItemByVariant.get(variantId);

      const oldQuantity = oldVariantItems.reduce(
        (sum, item) => sum + Number(item.quantity || 0),
        0,
      );

      const oldCostValue = preciseSum(
        oldVariantItems.map((item) => Number(item.line_total || 0)),
      );

      const newQuantity = Number(newItem?.quantity || 0);

      const newUnitCost = Number(newItem?.effectiveUnitCost || 0);

      const newCostValue = preservePrecision(Number(newItem?.lineTotal || 0));

      const sameQuantity = Math.abs(oldQuantity - newQuantity) <= 0.0001;

      const sameCostValue = samePreciseAmount(oldCostValue, newCostValue);

      if (
        oldVariantItems.length > 0 &&
        newItem &&
        sameQuantity &&
        sameCostValue
      ) {
        continue;
      }

      /*
       * ندخل الصورة الجديدة الأول
       * ثم نعكس كل السطور القديمة.
       *
       * مهم للفواتير القديمة التي
       * كان ممكن تحتوي نفس الصنف
       * في أكثر من سطر.
       */
      if (newItem) {
        receiveStockAtCost(db, {
          variant_id: variantId,

          quantity: newQuantity,

          unit_cost: newUnitCost,
          cost_value: newCostValue,
          created_by: actorId || null,
          reference_id: purchaseId,

          reference_type: 'purchase_edit',

          notes: `تطبيق تكلفة الصنف بعد تعديل فاتورة شراء #${purchaseId}`,
        });
      }

      for (const oldItem of oldVariantItems) {
        issueStockForCostReversal(db, {
          business_date: resolveFinancialBusinessDate(
            (
              newFinancialShift ??
              oldFinancialShift ??
              getAttributableOpenCashShift(actorId)
            )?.id ?? null,
          ),

          variant_id: variantId,

          quantity: Number(oldItem.quantity || 0),

          unit_cost: getEffectivePurchaseUnitCost(oldItem),
          cost_value: Number(oldItem.line_total || 0),
          created_by: actorId || null,
          reference_id: purchaseId,

          reference_type: 'purchase_edit_reversal',

          notes: `عكس تكلفة الصنف قبل تعديل فاتورة شراء #${purchaseId}`,
        });
      }
    }
    /*
     * نشيل الأثر المالي القديم
     * من المورد القديم.
     */
    db.prepare(
      `
      UPDATE suppliers

      SET
        total_purchased =
          ROUND(MAX(
              IFNULL(
                total_purchased,
                0
              ) - ?,
            0
          ), 2),

        updated_at =
          CURRENT_TIMESTAMP

      WHERE id = ?
      `,
    ).run(oldTotalAmount, oldSupplierId);

    db.prepare(
      `
      DELETE FROM supplier_payments

      WHERE
        purchase_id = ?
        AND batch_id IS NULL

        AND IFNULL(
          notes,
          ''
        ) LIKE ?
      `,
    ).run(purchaseId, `دفعة عند إنشاء فاتورة شراء رقم ${purchaseId}%`);

    db.prepare(
      `
      DELETE FROM purchase_items

      WHERE purchase_id = ?
      `,
    ).run(purchaseId);

    db.prepare(
      `
      UPDATE purchase_invoices

      SET
        supplier_id = ?,

        total_amount = ?,

        exact_total_amount = ?,

        rounding_adjustment = ?,
        settle_full_balance = ?,
        sub_total = ?,

        discount_type = ?,
        discount_input = ?,
        discount_value = ?,

        paid_amount = ?,
        remaining_amount = ?,
        payment_status = ?,

        payment_method = ?,
        notes = ?,

        business_date = ?,
        shift_id = ?

      WHERE id = ?
      `,
    ).run(
      nextSupplierId,

      totalAmount,
      exactTotalAmount,
      roundingAdjustment,
      settleFullBalance ? 1 : 0,
      subTotal,

      discountType,
      discountInput,
      discountValue,

      paidAmount,
      remainingAmount,
      paymentStatus,

      newPaymentMethod,
      input.notes?.trim() || null,

      businessDate,
      nextShiftId,

      purchaseId,
    );

    db.prepare(
      `
      UPDATE purchase_invoices

      SET due_date = ?

      WHERE id = ?
      `,
    ).run(dueDate, purchaseId);

    const insertItem = db.prepare(
      `
        INSERT INTO purchase_items (
          purchase_id,
          variant_id,

          product_name,
          barcode,
          size,
          color,

          quantity,
          unit_cost,
          previous_buy_price,

          line_total,
          supplier_price,
          price_units
        )

        VALUES (
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?
        )
        `,
    );

    for (const item of preparedItems) {
      insertItem.run(
        purchaseId,

        Number(item.variant.id),

        item.variant.product_name,
        item.variant.barcode ?? null,
        item.variant.size ?? null,
        item.variant.color ?? null,

        item.quantity,
        item.unitCost,
        item.previousBuyPrice,

        item.lineTotal,
        item.supplierPrice,
        item.priceUnits,
      );
    }

    /*
     * تطبيق الفاتورة الجديدة
     * على المورد المختار.
     */
    db.prepare(
      `
      UPDATE suppliers

      SET
        total_purchased =

            ROUND(IFNULL(
              total_purchased,
              0
            ) + ?, 2),

        updated_at =
          CURRENT_TIMESTAMP

      WHERE id = ?
      `,
    ).run(totalAmount, nextSupplierId);

    /*
     * تعديل الفاتورة قد يفتح مديونية جديدة
     * بينما المورد عنده رصيد دائن متاح.
     *
     * لازم المقاصة تحصل قبل تثبيت
     * صافي رصيد المورد.
     */
    const supplierCreditAllocated = applyAvailableSupplierCreditToOpenPurchases(
      db,
      nextSupplierId,
    );

    if (oldSupplierId !== nextSupplierId) {
      rebuildSupplierBalance(db, oldSupplierId);
    }

    const supplierBalance = rebuildSupplierBalance(db, nextSupplierId);

    if (paidAmount > 0) {
      db.prepare(
        `
        INSERT INTO supplier_payments (
          supplier_id,
          purchase_id,
          amount,
          payment_method,
          notes,
          created_at
        )

        VALUES (
          ?, ?, ?, ?, ?,
          COALESCE(
            ?,
            CURRENT_TIMESTAMP
          )
        )
        `,
      ).run(
        nextSupplierId,
        purchaseId,
        paidAmount,
        newPaymentMethod,

        `دفعة عند إنشاء فاتورة شراء رقم ${purchaseId}`,

        oldInitialPayment?.created_at ?? purchase.created_at ?? null,
      );
      if (cashPaidAmount > 0) {
        createCashMovement({
          type: 'supplier_payment',

          direction: 'out',

          amount: cashPaidAmount,

          payment_method: newPaymentMethod,

          reference_id: purchaseId,

          reference_type: 'purchase_invoice',

          notes: `دفع فاتورة شراء رقم ${purchaseId} بعد التعديل`,

          created_by: actorId,

          business_date: businessDate,

          shift_id: newFinancialShift?.id ?? null,
        });
      }
    }

    applyTransferFeeCorrection(feePlan, {
      newSourceId: purchaseId,
      supplierId: nextSupplierId,
      actorId,
      businessDate,
      shiftId: newFinancialShift?.id ?? null,
    });

    /*
     * Last Purchase Cost
     * يتحدد بعد الصورة الجديدة
     * للفواتير.
     */
    for (const variantId of affectedVariantIds) {
      recalculateVariantBuyPrice(
        db,

        variantId,

        oldFallbackByVariant.get(variantId),
      );
    }

    const finalPurchaseState = db
      .prepare(
        `
        SELECT
          pi.paid_amount,
          pi.remaining_amount,
          pi.payment_status,

          (
            IFNULL((
              SELECT SUM(sca.amount)
              FROM supplier_credit_allocations sca
              WHERE sca.purchase_id = pi.id
                AND sca.cancelled_at IS NULL
            ), 0)

            +

            IFNULL((
              SELECT SUM(saca.amount)
              FROM supplier_account_credit_allocations saca
              WHERE saca.purchase_id = pi.id
                AND saca.cancelled_at IS NULL
            ), 0)
          ) AS supplier_credit_applied

        FROM purchase_invoices pi

        WHERE pi.id = ?
        LIMIT 1
      `,
      )
      .get(purchaseId) as {
      paid_amount: number;
      remaining_amount: number;
      payment_status: string;
      supplier_credit_applied: number;
    };

    return {
      ok: true,

      purchase_id: purchaseId,

      supplier_id: nextSupplierId,

      previous_supplier_id: oldSupplierId,

      total_amount: totalAmount,
      exact_total_amount: exactTotalAmount,

      rounding_adjustment: roundingAdjustment,
      paid_amount: preservePrecision(finalPurchaseState.paid_amount),

      cash_amount: cashPaidAmount,

      transfer_fee: feePlan.fee,

      settle_full_balance: settleFullBalance,
      remaining_amount: preservePrecision(finalPurchaseState.remaining_amount),

      payment_status: finalPurchaseState.payment_status,

      supplier_credit_applied: preservePrecision(
        finalPurchaseState.supplier_credit_applied,
      ),

      supplier_credit_allocated: supplierCreditAllocated,
      due_date: dueDate,
      items_count: preparedItems.length,

      shift_id: nextShiftId,

      edited: true,
    };
  });

  return tx();
}

export function cancelPurchaseInvoice(input: CancelPurchaseInput) {
  const db = getDb();
  const purchaseId = Number(input.purchase_id);
  const actorId = Number(input.actor_id || 0);
  if (!purchaseId) {
    throw new Error('رقم فاتورة الشراء غير صحيح');
  }

  const tx = db.transaction(() => {
    const purchase = db
      .prepare(
        `
        SELECT
          pi.*,

          IFNULL(
            (
              SELECT SUM(
                sca.amount
              )

              FROM supplier_credit_allocations sca

              WHERE
                sca.purchase_id = pi.id

                AND sca.cancelled_at
                  IS NULL
            ),
            0
          ) + ${SUPPLIER_ACCOUNT_CREDIT_APPLIED_SQL}
            AS supplier_credit_applied,

          IFNULL(
            pi.status,
            'active'
          ) AS safe_status

        FROM purchase_invoices pi

        WHERE pi.id = ?

        LIMIT 1
      `,
      )
      .get(purchaseId) as any;

    if (!purchase) {
      throw new Error('فاتورة الشراء غير موجودة');
    }

    if (purchase.safe_status === 'cancelled') {
      throw new Error('فاتورة الشراء ملغاة بالفعل');
    }

    if (purchase.safe_status === 'opening_balance') {
      throw new Error('الرصيد الافتتاحي لا يتم إلغاؤه كفاتورة شراء');
    }

    const overpaymentRow = db
      .prepare(
        `
      SELECT
        c.id,
        c.amount,
        IFNULL((
          SELECT SUM(a.amount)
          FROM supplier_account_credit_allocations a
          WHERE a.credit_id = c.id
            AND a.cancelled_at IS NULL
        ), 0) AS allocated_amount
      FROM supplier_account_credits c
      WHERE c.source_type = 'purchase_overpayment'
        AND c.source_id = ?
        AND c.cancelled_at IS NULL
      LIMIT 1
    `,
      )
      .get(purchaseId) as
      | {
          id: number;
          amount: number;
          allocated_amount: number;
        }
      | undefined;

    if (
      overpaymentRow &&
      hasPositivePreciseAmount(overpaymentRow.allocated_amount)
    ) {
      throw new Error(
        'لا يمكن إلغاء الفاتورة لأن زيادة الدفع الناتجة عنها استُخدمت في فاتورة أخرى',
      );
    }

    const returnsCountRow = db
      .prepare(
        `
        SELECT COUNT(*) AS count
        FROM purchase_returns
        WHERE purchase_id = ?
          AND cancelled_at IS NULL
      `,
      )
      .get(purchaseId) as { count: number };

    if (Number(returnsCountRow?.count || 0) > 0) {
      throw new Error('لا يمكن إلغاء فاتورة تم عمل مرتجع عليها');
    }

    const laterPaymentRow = db
      .prepare(
        `
        SELECT COUNT(*) AS count

        FROM supplier_payments sp

        LEFT JOIN supplier_payment_batches b
          ON b.id = sp.batch_id

        WHERE sp.purchase_id = ?

          AND (
            (
              sp.batch_id IS NOT NULL
              AND b.cancelled_at IS NULL
            )

            OR (
              sp.batch_id IS NULL
              AND IFNULL(sp.notes, '') NOT LIKE
                'دفعة عند إنشاء فاتورة شراء رقم %'
            )
          )
        `,
      )
      .get(purchaseId) as {
      count: number;
    };

    if (Number(laterPaymentRow?.count || 0) > 0) {
      throw new Error(
        'لا يمكن إلغاء فاتورة الشراء لأنها تحتوي على دفعة مورد لاحقة',
      );
    }

    const items = db
      .prepare(
        `
        SELECT *
        FROM purchase_items
        WHERE purchase_id = ?
        ORDER BY id ASC
      `,
      )
      .all(purchaseId) as any[];

    if (items.length === 0) {
      throw new Error('لا توجد أصناف داخل فاتورة الشراء');
    }

    for (const item of items) {
      const currentStock = getCurrentVariantStock(db, Number(item.variant_id));
      const quantity = Number(item.quantity || 0);

      if (currentStock < quantity) {
        throw new Error(
          `لا يمكن إلغاء الفاتورة لأن مخزون الصنف "${item.product_name}" أقل من كمية الفاتورة`,
        );
      }
    }

    const totalAmount = preservePrecision(Number(purchase.total_amount || 0));

    const paidAmount = preservePrecision(Number(purchase.paid_amount || 0));

    const cashPaidAmount = normalizePreciseZero(
      preciseAdd(
        resolveStoredPurchaseInitialCashAmount(purchase),
        Number(overpaymentRow?.amount || 0),
      ),
    );

    const paymentMethod = resolveCashAccount(purchase.payment_method || 'cash');

    const openShift =
      cashPaidAmount > 0
        ? resolveFinancialOperationShift(
            actorId,
            [paymentMethod],
            'لا يمكن إلغاء فاتورة شراء وإرجاع كاش للدرج بدون شفت مفتوح',
          )
        : null;

    const cancellationBusinessDate = resolveFinancialBusinessDate(
      openShift?.id ?? null,
    );

    for (const item of items) {
      issueStockForCostReversal(db, {
        business_date: cancellationBusinessDate,
        variant_id: Number(item.variant_id),

        quantity: Number(item.quantity || 0),

        unit_cost: getEffectivePurchaseUnitCost(item),
        cost_value: Number(item.line_total || 0),
        created_by: actorId || null,
        reference_id: purchaseId,

        reference_type: 'purchase_cancel',

        notes: `خروج مخزون بسبب إلغاء فاتورة شراء رقم ${purchaseId}`,
      });
    }

    const remainingAmount = preservePrecision(
      Number(purchase.remaining_amount || 0),
    );

    db.prepare(
      `
      UPDATE purchase_invoices
      SET
        status = 'cancelled',
        cancelled_at = CURRENT_TIMESTAMP,
        cancelled_by = ?,
        cancelled_shift_id = ?,
        cancel_reason = ?,
        payment_status = 'cancelled',
        remaining_amount = 0
      WHERE id = ?
    `,
    ).run(
      actorId,
      openShift?.id ?? null,
      input.reason?.trim() || null,
      purchaseId,
    );

    const affectedVariantIds = Array.from(
      new Set(items.map((item) => Number(item.variant_id))),
    );

    for (const variantId of affectedVariantIds) {
      recalculateVariantBuyPrice(db, variantId);
    }

    db.prepare(
      `
      UPDATE suppliers

      SET
        total_purchased =
          ROUND(MAX(
              IFNULL(
                total_purchased,
                0
              ) - ?,
            0
          ), 2),

        updated_at =
          CURRENT_TIMESTAMP

      WHERE id = ?
      `,
    ).run(totalAmount, Number(purchase.supplier_id));

    const reversedSupplierCredit = preservePrecision(
      Number(purchase.supplier_credit_applied || 0),
    );

    /*
     * إلغاء الفاتورة يفك أي مقاصة
     * تمت عليها ويرجع الرصيد الدائن
     * للمرتجع الأصلي.
     */
    db.prepare(
      `
      UPDATE supplier_credit_allocations

      SET
        cancelled_at =
          CURRENT_TIMESTAMP,

        cancelled_by = ?,

        cancel_reason = ?

      WHERE
        purchase_id = ?

        AND cancelled_at
          IS NULL
      `,
    ).run(
      actorId,

      `إلغاء فاتورة شراء رقم ${purchaseId}`,

      purchaseId,
    );

    releaseSupplierAccountCreditAllocations(db, purchaseId);

    if (overpaymentRow) {
      db.prepare(
        `
        UPDATE supplier_account_credits
        SET
          cancelled_at = CURRENT_TIMESTAMP,
          cancelled_by = ?,
          cancel_reason = ?
        WHERE id = ?
          AND cancelled_at IS NULL
      `,
      ).run(
        actorId > 0 ? actorId : null,
        `إلغاء فاتورة شراء #${purchaseId}`,
        overpaymentRow.id,
      );
    }
    /*
     * إلغاء الفاتورة حرر Credit
     * كان مستخدم عليها.
     *
     * لو فيه فواتير أخرى مفتوحة
     * لنفس المورد، نعيد استخدامه
     * فورًا قبل حساب الرصيد النهائي.
     */
    const reallocatedSupplierCredit =
      applyAvailableSupplierCreditToOpenPurchases(
        db,
        Number(purchase.supplier_id),
      );

    const supplierBalance = rebuildSupplierBalance(
      db,
      Number(purchase.supplier_id),
    );

    if (cashPaidAmount > 0) {
      createCashMovement({
        type: 'supplier_payment',
        direction: 'in',

        amount: cashPaidAmount,

        payment_method: paymentMethod,

        reference_id: purchaseId,

        reference_type: 'purchase_cancel',

        notes: `عكس دفعة فاتورة شراء ملغاة رقم ${purchaseId}`,

        created_by: actorId,

        business_date: cancellationBusinessDate,

        shift_id: openShift?.id ?? null,
      });
    }

    const transferFeeRefunded =
      input.refund_transfer_fee === true &&
      refundLinkedTransferFee({
        fee_expense_id: getLinkedTransferFee('purchase', purchaseId)?.id,
        actor_id: actorId,
        can_manage_all: true,
        approved_by: input.approved_by,
        reason: input.reason,
      });

    return {
      ok: true,
      purchase_id: purchaseId,
      supplier_id: Number(purchase.supplier_id),
      transfer_fee_refunded: transferFeeRefunded,
      reversed_total: totalAmount,
      reversed_paid: paidAmount,
      reversed_cash: cashPaidAmount,
      reversed_supplier_credit: reversedSupplierCredit,
      supplier_balance: supplierBalance,
      reallocated_supplier_credit: reallocatedSupplierCredit,
      reversed_remaining: remainingAmount,
      items_count: items.length,
      cancelled_shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}

export function createPurchaseReturn(input: CreatePurchaseReturnInput) {
  const db = getDb();
  const purchaseId = Number(input.purchase_id);

  if (!purchaseId) {
    throw new Error('رقم فاتورة الشراء غير صحيح');
  }

  if (!input.items?.length) {
    throw new Error('لا توجد أصناف في المرتجع');
  }

  const tx = db.transaction(() => {
    const purchase = db
      .prepare(
        `
        SELECT
          pi.*,
          IFNULL(pi.status, 'active') AS safe_status
        FROM purchase_invoices pi
        WHERE pi.id = ?
        LIMIT 1
      `,
      )
      .get(purchaseId) as any;

    if (!purchase) {
      throw new Error('فاتورة الشراء غير موجودة');
    }

    if (purchase.safe_status === 'cancelled') {
      throw new Error('لا يمكن عمل مرتجع على فاتورة ملغاة');
    }

    if (purchase.safe_status === 'opening_balance') {
      throw new Error('لا يمكن عمل مرتجع على رصيد افتتاحي');
    }

    const seenPurchaseItemIds = new Set<number>();
    const preparedItems = input.items.map((rawItem) => {
      const quantity = Number(rawItem.quantity || 0);

      if (!Number.isFinite(quantity) || quantity <= 0) {
        throw new Error('كمية المرتجع غير صحيحة');
      }

      let purchaseItem: any;

      if (rawItem.purchase_item_id) {
        purchaseItem = db
          .prepare(
            `
            SELECT *
            FROM purchase_items
            WHERE id = ?
              AND purchase_id = ?
            LIMIT 1
          `,
          )
          .get(Number(rawItem.purchase_item_id), purchaseId);
      } else if (rawItem.variant_id) {
        purchaseItem = db
          .prepare(
            `
            SELECT *
            FROM purchase_items
            WHERE variant_id = ?
              AND purchase_id = ?
            LIMIT 1
          `,
          )
          .get(Number(rawItem.variant_id), purchaseId);
      }

      if (!purchaseItem) {
        throw new Error('الصنف غير موجود داخل فاتورة الشراء');
      }

      const purchaseItemId = Number(purchaseItem.id);

      if (seenPurchaseItemIds.has(purchaseItemId)) {
        throw new Error(
          `الصنف "${purchaseItem.product_name}" مكرر داخل المرتجع`,
        );
      }

      seenPurchaseItemIds.add(purchaseItemId);

      const alreadyReturned = getReturnedQuantityForPurchaseItem(
        db,
        Number(purchaseItem.id),
      );

      const originalQuantity = Number(purchaseItem.quantity || 0);
      const availableToReturn = Math.max(0, originalQuantity - alreadyReturned);

      if (quantity > availableToReturn) {
        throw new Error(
          `كمية المرتجع للصنف "${purchaseItem.product_name}" أكبر من الكمية المتاحة للمرتجع`,
        );
      }

      const currentStock = getCurrentVariantStock(
        db,
        Number(purchaseItem.variant_id),
      );

      if (currentStock < quantity) {
        throw new Error(
          `لا يمكن عمل مرتجع للصنف "${purchaseItem.product_name}" لأن المخزون الحالي غير كافٍ`,
        );
      }

      if (!Number.isFinite(originalQuantity) || originalQuantity <= 0) {
        throw new Error(
          `كمية الشراء الأصلية للصنف "${purchaseItem.product_name}" غير صحيحة`,
        );
      }

      const originalLineTotal =
        purchaseItem.line_total == null
          ? truncateMoney(
              preciseMultiply(
                originalQuantity,
                Number(purchaseItem.unit_cost || 0),
              ),
            )
          : truncateMoney(purchaseItem.line_total);

      const previousReturnedValueRow = db
        .prepare(
          `
          SELECT
            IFNULL(
              SUM(pri.line_total),
              0
            ) AS returned_value
          FROM purchase_return_items pri
          JOIN purchase_returns pr
            ON pr.id = pri.return_id
          WHERE
            pri.purchase_item_id = ?
            AND pr.cancelled_at IS NULL
        `,
        )
        .get(purchaseItemId) as
        | {
            returned_value: number;
          }
        | undefined;

      const lineTotal = calculatePurchaseReturnLineValue({
        originalLineTotal,
        originalQuantity,
        alreadyReturnedQuantity: alreadyReturned,
        alreadyReturnedValue: Number(
          previousReturnedValueRow?.returned_value || 0,
        ),
        requestedQuantity: quantity,
      });

      const unitCost = roundFinancial(preciseDivide(lineTotal, quantity));

      return {
        purchaseItem,

        quantity,

        unitCost,

        lineTotal,
      };
    });

    const requestedCost = preciseSum(
      preparedItems.map((item) => Number(item.lineTotal || 0)),
    );

    if (!Number.isFinite(requestedCost) || requestedCost < 0) {
      throw new Error('قيمة المرتجع غير صحيحة');
    }

    /*
     * القيمة الدقيقة الأصلية
     * للفاتورة قبل التقريب.
     */
    const originalExactTotal = preservePrecision(
      Number(purchase.exact_total_amount || purchase.total_amount || 0),
    );

    /*
     * نحسب قيمة المرتجعات
     * الفعالة السابقة بدقتها،
     * وليس بقيمة التسوية المقربة.
     */
    const previousReturnsRow = db
      .prepare(
        `
        SELECT
          IFNULL(
            SUM(
              COALESCE(
                exact_total_amount,
                total_amount,
                0
              )
            ),
            0
          ) AS exact_returned

        FROM purchase_returns

        WHERE
          purchase_id = ?

          AND cancelled_at
            IS NULL
        `,
      )
      .get(purchaseId) as
      | {
          exact_returned: number;
        }
      | undefined;

    const previousExactReturned = preservePrecision(
      previousReturnsRow?.exact_returned || 0,
    );

    const invoiceDetails = getPurchaseInvoice(purchaseId);

    const requestedByItem = new Map(
      preparedItems.map((item) => [
        Number(item.purchaseItem.id),
        item.quantity,
      ]),
    );

    const settlementInput = {
      invoiceTotal: originalExactTotal,

      previouslyReturnedFinancial: previousExactReturned,

      requestedCost,

      items: invoiceDetails.items.map((item) => ({
        quantity: Number(item.quantity || 0),

        lineTotal:
          item.line_total == null
            ? preciseMultiply(
                Number(item.quantity || 0),
                Number(item.unit_cost || 0),
              )
            : Number(item.line_total),

        returnedQuantity: Number(item.returned_quantity || 0),

        returnedValue: Number(item.returned_value || 0),

        requestedQuantity: requestedByItem.get(Number(item.id)) || 0,
      })),
    };

    let settlement: ReturnType<typeof calculatePurchaseReturnInvoiceSettlement>;

    try {
      settlement = calculatePurchaseReturnInvoiceSettlement(settlementInput);
    } catch {
      throw new Error('فرق قيمة الفاتورة يحتاج مراجعة محاسبية قبل حفظ المرتجع');
    }

    const exactReturnAmount = settlement.financialAmount;

    const totalAmount = exactReturnAmount;

    const oldRemaining = normalizePreciseZero(
      Number(purchase.remaining_amount || 0),
    );

    const debtReductionAmount = normalizePreciseZero(
      Math.min(totalAmount, oldRemaining),
    );

    const refundableAmount = normalizePreciseZero(
      Math.max(0, preciseSubtract(totalAmount, debtReductionAmount)),
    );

    const refundMode = input.refund_mode === 'credit' ? 'credit' : 'cash';

    if (
      exactReturnAmount === 0 &&
      Number(input.cash_refund_amount ?? 0) !== 0
    ) {
      throw new Error('لا يمكن استلام مبلغ نقدي لمرتجع قيمته صفر');
    }

    const settleCashRefund =
      exactReturnAmount > 0 &&
      refundMode === 'cash' &&
      Boolean(input.settle_cash_refund);

    let cashRefundAmount = 0;

    let creditAmount = 0;

    let roundingAdjustment = 0;

    if (refundMode === 'credit') {
      /*
       * لا يوجد كاش.
       * كامل الجزء المستحق لنا
       * يظل رصيدًا دائنًا.
       */
      creditAmount = refundableAmount;
    } else if (refundableAmount > 0) {
      /*
       * بدون تسوية صريحة:
       * الافتراضي هو أكبر جنيه صحيح
       * لا يتجاوز حقنا المحاسبي.
       *
       * مثال:
       * 155.83 -> نستلم 155
       * ويتبقى 0.83 رصيد دائن.
       */
      const defaultCashRefund = Math.floor(refundableAmount + 0.000001);

      const rawCashRefund = Number(
        input.cash_refund_amount ?? defaultCashRefund,
      );

      if (!Number.isFinite(rawCashRefund) || rawCashRefund < 0) {
        throw new Error('المبلغ المستلم من المورد غير صحيح');
      }

      /*
       * أي حركة مالية فعلية مع المورد
       * تكون بالجنيه الصحيح.
       */
      cashRefundAmount = roundMoney(rawCashRefund);

      if (settleCashRefund) {
        const expectedCash = roundMoney(refundableAmount);

        if (Math.abs(cashRefundAmount - expectedCash) > 0.001) {
          throw new Error(
            `لتسوية كامل رد المورد يجب أن يكون المبلغ النقدي ${expectedCash} ج.م`,
          );
        }

        /*
         * التسوية الصريحة:
         * نقفل الحق المحاسبي بالكامل.
         */
        creditAmount = 0;

        roundingAdjustment = preciseSubtract(
          cashRefundAmount,
          refundableAmount,
        );
      } else {
        /*
         * بدون تسوية:
         * ممنوع نستلم أكثر من
         * المستحق المحاسبي.
         */
        if (exceedsPreciseAmount(cashRefundAmount, refundableAmount)) {
          throw new Error(
            'المبلغ المستلم أكبر من المستحق؛ فعّل تسوية كامل رد المورد إذا كنت تريد تقريب المبلغ',
          );
        }

        creditAmount = normalizePreciseZero(
          Math.max(0, preciseSubtract(refundableAmount, cashRefundAmount)),
        );

        roundingAdjustment = 0;
      }
    }

    const refundPaymentMethod =
      input.refund_payment_method?.trim() ||
      purchase.payment_method ||
      'store_cash';

    const actorId = Number(input.actor_id || 0);

    const resolvedRefundAccount = resolveCashAccount(refundPaymentMethod);

    const financialShift = resolveFinancialOperationShift(
      actorId,

      [resolvedRefundAccount],

      'لا يمكن استلام كاش مرتجع شراء في درج المحل بدون شفت مفتوح',

      refundMode === 'cash' && cashRefundAmount > 0,
    );

    const openShift = financialShift ?? getAttributableOpenCashShift(actorId);

    const businessDate = resolveFinancialBusinessDate(openShift?.id ?? null);

    const returnResult = db
      .prepare(
        `
        INSERT INTO purchase_returns (
          purchase_id,
          supplier_id,

          total_amount,
          exact_total_amount,
          rounding_adjustment,

          debt_reduction_amount,

          cash_refund_amount,

          credit_amount,

          settle_cash_refund,

          refund_payment_method,

          refund_mode,

          notes,

          created_by,

          business_date,

          shift_id
        )

        VALUES (
          ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?
        )
        `,
      )
      .run(
        purchaseId,

        Number(purchase.supplier_id),

        totalAmount,

        exactReturnAmount,

        roundingAdjustment,

        debtReductionAmount,

        cashRefundAmount,

        creditAmount,

        settleCashRefund ? 1 : 0,

        refundMode === 'cash' ? refundPaymentMethod : null,

        refundMode,

        input.notes?.trim() || null,

        input.actor_id ?? null,

        businessDate,

        openShift?.id ?? null,
      );

    const returnId = Number(returnResult.lastInsertRowid);

    let actualInventoryCost = 0;

    const insertReturnItem = db.prepare(`
      INSERT INTO purchase_return_items (
        return_id,
        purchase_item_id,
        variant_id,
        product_name,
        barcode,
        size,
        color,
        quantity,
        unit_cost,
        line_total
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const orderedReturnItems = [...preparedItems].sort(
      (a, b) => Number(a.purchaseItem.id) - Number(b.purchaseItem.id),
    );

    for (const item of orderedReturnItems) {
      const state = getInventoryCostState(
        db,
        Number(item.purchaseItem.variant_id),
      );

      const reversal = calculateInventoryCostReversal({
        stock: state.stock,
        inventoryValue: state.inventory_value,
        quantity: item.quantity,
        requestedCost: item.lineTotal,
      });

      const returnItemResult = insertReturnItem.run(
        returnId,
        Number(item.purchaseItem.id),
        Number(item.purchaseItem.variant_id),
        item.purchaseItem.product_name,
        item.purchaseItem.barcode ?? null,
        item.purchaseItem.size ?? null,
        item.purchaseItem.color ?? null,
        item.quantity,
        item.unitCost,
        item.lineTotal,
      );

      db.prepare(
        'UPDATE purchase_return_items SET inventory_cost = ? WHERE id = ?',
      ).run(reversal.actualCost, Number(returnItemResult.lastInsertRowid));

      const issued = issueStockAtCost(db, {
        variant_id: Number(item.purchaseItem.variant_id),

        quantity: item.quantity,

        unit_cost: item.unitCost,

        /*
         * line_total هو قيمة التكلفة الحقيقية
         * للكمية المرتجعة، وليس
         * quantity × unit_cost المقرب.
         */
        cost_value: reversal.actualCost,

        created_by: actorId || null,

        reference_id: returnId,

        reference_type: 'purchase_return',

        notes: 'Purchase return #' + returnId,
      });

      actualInventoryCost = preciseAdd(actualInventoryCost, issued.cost_value);
    }

    const actualCostAdjustment = preciseSubtract(
      totalAmount,
      actualInventoryCost,
    );

    db.prepare(
      'UPDATE purchase_returns SET cost_adjustment = ? WHERE id = ?',
    ).run(actualCostAdjustment, returnId);

    const oldPaid = preservePrecision(Number(purchase.paid_amount || 0));

    const oldTotal = preservePrecision(Number(purchase.total_amount || 0));

    const newRemaining = normalizePreciseZero(
      Math.max(0, preciseSubtract(oldRemaining, debtReductionAmount)),
    );

    const newPaymentStatus = normalizePaymentStatus(
      oldTotal,

      oldPaid,

      newRemaining,
    );

    db.prepare(
      `
      UPDATE purchase_invoices
      SET
        remaining_amount = ?,
        payment_status = ?
      WHERE id = ?
    `,
    ).run(newRemaining, newPaymentStatus, purchaseId);

    /*
     * أي رصيد دائن متاح للمورد
     * يتم استخدامه فورًا في تسوية
     * أقدم فواتيره المفتوحة.
     *
     * لا توجد هنا أي حركة كاش.
     * دي مقاصة محاسبية فقط.
     */
    const supplierCreditAllocated = applyAvailableSupplierCreditToOpenPurchases(
      db,
      Number(purchase.supplier_id),
    );

    /*
     * صافي المشتريات ينخفض
     * بقيمة المرتجع الدقيقة.
     */
    db.prepare(
      `
      UPDATE suppliers

      SET
        total_purchased =
          ROUND(MAX(

              IFNULL(
                total_purchased,
                0
              ) - ?,
            0
          ), 2),

        updated_at =
          CURRENT_TIMESTAMP

      WHERE id = ?
      `,
    ).run(
      totalAmount,

      Number(purchase.supplier_id),
    );

    /*
     * الرصيد نفسه لا نحسبه يدويًا.
     *
     * = ديون الفواتير المفتوحة
     * - الرصيد الدائن الناتج
     *   عن المرتجعات.
     */
    const supplierBalance = rebuildSupplierBalance(
      db,

      Number(purchase.supplier_id),
    );

    if (refundMode === 'cash' && cashRefundAmount > 0) {
      assertPaymentMethodChange(resolvedRefundAccount, [
        input.previous_refund_account,
      ]);

      createCashMovement({
        type: 'purchase_return',
        direction: 'in',

        amount: cashRefundAmount,

        payment_method: resolvedRefundAccount,

        reference_id: returnId,

        reference_type: 'purchase_return',

        notes: `استلام فرق مرتجع شراء رقم ${returnId} من فاتورة ${purchaseId}`,

        created_by: actorId,

        business_date: businessDate,

        shift_id: openShift?.id ?? null,
      });
    }

    return {
      ok: true,

      return_id: returnId,

      purchase_id: purchaseId,

      supplier_id: Number(purchase.supplier_id),

      /*
       * قيمة المرتجع المحاسبية.
       */
      total_amount: totalAmount,

      exact_total_amount: exactReturnAmount,

      inventory_cost: actualInventoryCost,

      cost_adjustment: actualCostAdjustment,

      /*
       * cash - قيمة الحق
       * الذي تم تسويته نقديًا.
       */
      rounding_adjustment: roundingAdjustment,

      /*
       * الذي خفض الدين القديم.
       */
      debt_reduction_amount: debtReductionAmount,

      /*
       * الكاش الحقيقي الداخل.
       */
      cash_refund_amount: cashRefundAmount,

      /*
       * حق متبقٍ لنا عند المورد.
       */
      credit_amount: creditAmount,
      supplier_credit_allocated: supplierCreditAllocated,

      settle_cash_refund: settleCashRefund,

      supplier_balance: supplierBalance,

      refund_mode: refundMode,

      refund_payment_method: refundMode === 'cash' ? refundPaymentMethod : null,

      items_count: preparedItems.length,

      shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}

function getPurchaseReturnMutationContext(returnIdInput: number) {
  const db = getDb();

  const returnId = Number(returnIdInput || 0);

  if (!returnId) {
    throw new Error('رقم مرتجع الشراء غير صحيح');
  }

  const purchaseReturn = db
    .prepare(
      `
      SELECT
        pr.*,

        pi.total_amount
          AS purchase_total_amount,

        pi.paid_amount
          AS purchase_paid_amount,

        pi.remaining_amount
          AS purchase_remaining_amount,

        IFNULL(
          pi.status,
          'active'
        ) AS purchase_status,

        pi.payment_method
          AS purchase_payment_method

      FROM purchase_returns pr

      JOIN purchase_invoices pi
        ON pi.id =
           pr.purchase_id

      WHERE pr.id = ?

      LIMIT 1
      `,
    )
    .get(returnId) as any;

  if (!purchaseReturn) {
    throw new Error('مرتجع الشراء غير موجود');
  }

  if (purchaseReturn.cancelled_at) {
    throw new Error('مرتجع الشراء ملغي بالفعل');
  }

  if (purchaseReturn.purchase_status === 'cancelled') {
    throw new Error(
      'لا يمكن تعديل أو إلغاء المرتجع لأن فاتورة الشراء الأصلية ملغاة',
    );
  }

  /*
   * الرصيد الدائن الافتتاحي الناتج
   * عن Selective Restore قيد تقني،
   * وليس مرتجع شراء تشغيلي.
   */
  if (purchaseReturn.purchase_status === 'opening_balance') {
    throw new Error('لا يمكن تعديل أو إلغاء الرصيد الدائن الافتتاحي للمورد');
  }

  const latestActiveReturn = db
    .prepare(
      `
      SELECT id

      FROM purchase_returns

      WHERE
        purchase_id = ?
        AND cancelled_at IS NULL

      ORDER BY id DESC

      LIMIT 1
      `,
    )
    .get(Number(purchaseReturn.purchase_id)) as
    | {
        id: number;
      }
    | undefined;

  if (Number(latestActiveReturn?.id || 0) !== returnId) {
    throw new Error(
      'يجب تعديل أو إلغاء آخر مرتجع شراء فعال على الفاتورة أولًا',
    );
  }

  const activeCreditAllocation = db
    .prepare(
      `
      SELECT
        IFNULL(
          SUM(amount),
          0
        ) AS amount

      FROM supplier_credit_allocations

      WHERE
        return_id = ?

        AND cancelled_at
          IS NULL
      `,
    )
    .get(returnId) as {
    amount: number;
  };

  if (hasPositivePreciseAmount(Number(activeCreditAllocation?.amount || 0))) {
    throw new Error(
      'لا يمكن إلغاء أو تعديل مرتجع الشراء لأن رصيده الدائن مستخدم في فاتورة شراء أخرى؛ ألغِ الفاتورة المستفيدة أولًا',
    );
  }

  const items = db
    .prepare(
      `
      SELECT *

      FROM purchase_return_items

      WHERE return_id = ?

      ORDER BY id ASC
      `,
    )
    .all(returnId) as any[];

  if (items.length === 0) {
    throw new Error('لا توجد أصناف داخل مرتجع الشراء');
  }

  return {
    db,
    purchaseReturn,
    items,
  };
}

export function cancelPurchaseReturn(input: CancelPurchaseReturnInput) {
  const returnId = Number(input.return_id || 0);

  const actorId = Number(input.actor_id || 0);

  if (!actorId) {
    throw new Error('المستخدم غير صحيح');
  }

  const { db, purchaseReturn, items } =
    getPurchaseReturnMutationContext(returnId);

  /*
   * القيمة المحاسبية للمرتجع
   * تظل بالقروش.
   */
  const totalAmount = preservePrecision(
    Number(
      purchaseReturn.exact_total_amount ?? purchaseReturn.total_amount ?? 0,
    ),
  );

  const debtReductionAmount = preservePrecision(
    Number(purchaseReturn.debt_reduction_amount || 0),
  );

  const cashRefundAmount = preservePrecision(
    Number(purchaseReturn.cash_refund_amount || 0),
  );

  const creditAmount = preservePrecision(
    Number(purchaseReturn.credit_amount || 0),
  );

  const roundingAdjustment = preservePrecision(
    Number(purchaseReturn.rounding_adjustment || 0),
  );

  const refundMode =
    purchaseReturn.refund_mode === 'credit' ? 'credit' : 'cash';

  const refundAccount = resolveCashAccount(
    purchaseReturn.refund_payment_method ||
      purchaseReturn.purchase_payment_method ||
      'store_cash',
  );

  const financialShift = resolveFinancialOperationShift(
    actorId,

    [refundAccount],

    'لا يمكن إلغاء مرتجع شراء يؤثر على درج المحل بدون شفت مفتوح',

    cashRefundAmount > 0,
  );

  const openShift = financialShift ?? getAttributableOpenCashShift(actorId);

  const cancellationBusinessDate = resolveFinancialBusinessDate(
    openShift?.id ?? null,
  );

  const reason = String(input.reason || '').trim() || 'إلغاء مرتجع شراء';

  const transferFee =
    input.charge_transfer_fee === true && cashRefundAmount > 0
      ? resolveOutgoingTransferFee(refundAccount, cashRefundAmount)
      : 0;

  const tx = db.transaction(() => {
    /*
     * المرتجع أخرج بضاعة.
     * الإلغاء يعيد نفس الكمية
     * ونفس قيمة التكلفة التاريخية.
     */
    for (const item of items) {
      receiveStockAtCost(db, {
        variant_id: Number(item.variant_id),

        quantity: Number(item.quantity || 0),

        unit_cost: preservePrecision(Number(item.unit_cost || 0)),

        cost_value: preservePrecision(
          Number(item.inventory_cost ?? item.line_total ?? 0),
        ),

        created_by: actorId,

        reference_id: returnId,

        reference_type: 'purchase_return_cancel',

        notes: `عكس مخزون مرتجع شراء ملغي #${returnId}`,
      });
    }

    /*
     * لو استلمنا كاش من المورد
     * وقت المرتجع، نرجع له
     * نفس الكاش الحقيقي فقط.
     */
    if (cashRefundAmount > 0) {
      const refundMovement = createCashMovement({
        type: 'purchase_return',

        direction: 'out',

        amount: cashRefundAmount,

        payment_method: refundAccount,

        reference_id: returnId,

        reference_type: 'purchase_return_cancel',

        notes: `عكس مرتجع شراء ملغي #${returnId}`,

        created_by: actorId,

        business_date: cancellationBusinessDate,

        shift_id: openShift?.id ?? null,
      });

      recordLinkedTransferFee({
        source: 'purchase_return',
        sourceId: Number(refundMovement.lastInsertRowid),
        reference: `#${returnId}`,
        supplierId: Number(purchaseReturn.supplier_id),
        cashAmount: cashRefundAmount,
        fee: transferFee,
        account: refundAccount,
        actorId,
        businessDate: cancellationBusinessDate,
        shiftId: openShift?.id ?? null,
      });
    }

    /*
     * نعيد الجزء الذي كان
     * قد خفّض مديونية الفاتورة.
     */
    const purchaseTotal = preservePrecision(
      Number(purchaseReturn.purchase_total_amount || 0),
    );

    const purchasePaid = preservePrecision(
      Number(purchaseReturn.purchase_paid_amount || 0),
    );

    const currentRemaining = preservePrecision(
      Number(purchaseReturn.purchase_remaining_amount || 0),
    );

    const maxRemaining = normalizePreciseZero(
      Math.max(0, preciseSubtract(purchaseTotal, purchasePaid)),
    );

    const newRemaining = normalizePreciseZero(
      Math.min(maxRemaining, preciseAdd(currentRemaining, debtReductionAmount)),
    );

    const newPaymentStatus = normalizePaymentStatus(
      purchaseTotal,

      purchasePaid,

      newRemaining,
    );

    db.prepare(
      `
        UPDATE purchase_invoices

        SET
          remaining_amount = ?,

          payment_status = ?

        WHERE id = ?
        `,
    ).run(
      newRemaining,

      newPaymentStatus,

      Number(purchaseReturn.purchase_id),
    );

    /*
     * أولًا نعلّم المرتجع ملغي.
     *
     * مهم جدًا:
     * rebuildSupplierBalance
     * بعدها لن يحسب الرصيد
     * الدائن الخاص بهذا المرتجع.
     */
    db.prepare(
      `
        UPDATE purchase_returns

        SET
          cancelled_at =
            CURRENT_TIMESTAMP,

          cancelled_by = ?,

          cancelled_shift_id = ?,

          cancelled_outside_shift = ?,

          cancel_reason = ?

        WHERE id = ?
        `,
    ).run(
      actorId,

      openShift?.id ?? null,

      openShift ? 0 : 1,

      reason,

      returnId,
    );

    /*
     * إجمالي مشتريات المورد
     * يرجع بالقيمة الدقيقة.
     */
    db.prepare(
      `
        UPDATE suppliers

        SET
          total_purchased =
              ROUND(IFNULL(
                total_purchased,
                0
              ) + ?, 2),

          updated_at =
            CURRENT_TIMESTAMP

        WHERE id = ?
        `,
    ).run(
      totalAmount,

      Number(purchaseReturn.supplier_id),
    );

    /*
     * إلغاء المرتجع قد يعيد جزءًا
     * من الدين على الفاتورة الأصلية.
     *
     * لو المورد عنده Credit آخر
     * متاح، نطبقه فورًا على الدين
     * المستعاد قبل حساب الرصيد.
     */
    const reappliedSupplierCredit = applyAvailableSupplierCreditToOpenPurchases(
      db,
      Number(purchaseReturn.supplier_id),
    );

    /*
     * إعادة بناء الرصيد بعد
     * إلغاء المرتجع:
     *
     * ديون الفواتير
     * -
     * الأرصدة الدائنة النشطة.
     */
    const supplierBalance = rebuildSupplierBalance(
      db,

      Number(purchaseReturn.supplier_id),
    );

    return {
      ok: true,

      return_id: returnId,

      purchase_id: Number(purchaseReturn.purchase_id),

      supplier_id: Number(purchaseReturn.supplier_id),

      restored_total: totalAmount,

      restored_debt: debtReductionAmount,

      /*
       * الرصيد الدائن الذي
       * تم إلغاؤه.
       */
      reversed_credit: creditAmount,

      /*
       * الكاش الحقيقي الذي
       * خرج عند الإلغاء.
       */
      reversed_cash: cashRefundAmount,
      transfer_fee: transferFee,

      /*
       * فرق التسوية الذي لم
       * يعد فعالًا بعد الإلغاء.
       */
      reversed_rounding_adjustment: roundingAdjustment,

      supplier_balance: supplierBalance,

      items_count: items.length,

      cancelled_shift_id: openShift?.id ?? null,
      reapplied_supplier_credit: reappliedSupplierCredit,
    };
  });

  return tx();
}

export function updatePurchaseReturn(input: UpdatePurchaseReturnInput) {
  const db = getDb();

  const returnId = Number(input.return_id || 0);

  const actorId = Number(input.actor_id || 0);

  const reason = String(input.reason || '').trim();

  if (!returnId) {
    throw new Error('رقم مرتجع الشراء غير صحيح');
  }

  if (!actorId) {
    throw new Error('المستخدم غير صحيح');
  }

  if (!reason) {
    throw new Error('اكتب سبب تعديل مرتجع الشراء');
  }

  if (!input.items?.length) {
    throw new Error('لا توجد أصناف في المرتجع المعدل');
  }

  const existing = getPurchaseReturn(returnId) as any;

  if (existing.return?.cancelled_at) {
    throw new Error('مرتجع الشراء ملغي بالفعل');
  }

  const purchaseId = Number(existing.return?.purchase_id || 0);

  const tx = db.transaction(() => {
    const cancelled = cancelPurchaseReturn({
      return_id: returnId,

      reason: `تم تعديل مرتجع الشراء: ${reason}`,

      actor_id: actorId,
    });

    const created = createPurchaseReturn({
      purchase_id: purchaseId,

      notes: input.notes ?? null,

      refund_payment_method: input.refund_payment_method,

      previous_refund_account: existing.return?.refund_payment_method,

      refund_mode: input.refund_mode,

      cash_refund_amount: input.cash_refund_amount,

      settle_cash_refund: input.settle_cash_refund,

      actor_id: actorId,

      items: input.items,
    });

    db.prepare(
      `
      UPDATE purchase_returns

      SET replacement_return_id = ?

      WHERE id = ?
      `,
    ).run(created.return_id, returnId);

    return {
      ...created,

      replaced_return_id: returnId,

      cancellation_shift_id: cancelled.cancelled_shift_id ?? null,

      edited: true,
    };
  });

  return tx();
}

export function listPurchaseInvoices(input?: {
  search?: string;
  payment_filter?: 'all' | 'paid' | 'unpaid';
  date_from?: string;
  date_to?: string;
  date_basis?: OperationDateBasis;
  shift_id?: number | null;
  limit?: number;
  offset?: number;
}) {
  const db = getDb();

  const search = input?.search?.trim() || '';
  const paymentFilter = input?.payment_filter ?? 'all';
  const limit = Math.min(Math.max(Number(input?.limit || 100), 1), 300);
  const offset = Math.max(Number(input?.offset || 0), 0);

  const where: string[] = [
    `
    IFNULL(
      pi.status,
      'active'
    ) <> 'opening_balance'
    `,
  ];
  const params: any[] = [];

  appendOperationDateFilters(where, params, 'pi', input);
  const invoiceNumberMatch = search.match(/^#\s*(\d+)$/);

  if (invoiceNumberMatch) {
    where.push(`pi.id = ?`);

    params.push(Number(invoiceNumberMatch[1]));
  } else if (search) {
    where.push(`
    (
      CAST(pi.id AS TEXT) LIKE ?
      OR s.name LIKE ?
      OR IFNULL(s.phone, '') LIKE ?
    )
  `);

    const q = `%${search}%`;
    params.push(q, q, q);
  }

  if (paymentFilter === 'paid') {
    where.push(`
    (
      IFNULL(pi.status, 'active') <> 'cancelled'

      AND IFNULL(
        pi.remaining_amount,
        0
      ) <= ${PRECISE_MONEY_EPSILON}
    )
  `);
  } else if (paymentFilter === 'unpaid') {
    where.push(`
    (
      IFNULL(pi.status, 'active') <> 'cancelled'

      AND IFNULL(
        pi.remaining_amount,
        0
      ) > ${PRECISE_MONEY_EPSILON}
    )
  `);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `
      SELECT
        pi.*,
        ${operationAccountingDateSql('pi')} AS accounting_date,

        IFNULL(
          (
            SELECT SUM(
              sca.amount
            )

            FROM supplier_credit_allocations sca

            WHERE
              sca.purchase_id = pi.id

              AND sca.cancelled_at
                IS NULL
          ),
          0
        ) + ${SUPPLIER_ACCOUNT_CREDIT_APPLIED_SQL} 
         AS supplier_credit_applied,

        COALESCE(
          NULLIF(
            pi.exact_total_amount,
            0
          ),
          pi.total_amount,
          0
        ) AS effective_exact_total_amount,

            IFNULL(
              pi.rounding_adjustment,
              0
          ) AS effective_rounding_adjustment,

          COALESCE(
            NULLIF(
              pi.exact_total_amount,
              0
            ),
            pi.total_amount,
            0
        ) AS settlement_total_amount,

        IFNULL(
          pi.status,
          'active'
        ) AS status,

        s.name AS supplier_name,
        s.phone AS supplier_phone,
        COUNT(pii.id) AS items_count,
        IFNULL((
          SELECT SUM(pr.total_amount)
          FROM purchase_returns pr
          WHERE pr.purchase_id = pi.id
            AND pr.cancelled_at IS NULL
        ), 0) AS returned_amount
      FROM purchase_invoices pi
      JOIN suppliers s ON s.id = pi.supplier_id
      LEFT JOIN purchase_items pii ON pii.purchase_id = pi.id
      ${whereSql}
      GROUP BY pi.id
      ORDER BY pi.id DESC
      LIMIT ?
      OFFSET ?
    `,
    )
    .all(...params, limit, offset);

  const totalRow = db
    .prepare(
      `
      SELECT COUNT(*) AS total
      FROM purchase_invoices pi
      JOIN suppliers s ON s.id = pi.supplier_id
      ${whereSql}
    `,
    )
    .get(...params) as { total: number };

  return {
    rows,
    total: Number(totalRow?.total || 0),
    limit,
    offset,
  };
}

export function listPurchaseReturns(input?: {
  search?: string;
  date_from?: string;
  date_to?: string;
  date_basis?: OperationDateBasis;
  shift_id?: number | null;
  limit?: number;
  offset?: number;
}) {
  const db = getDb();

  const search = input?.search?.trim() || '';
  const limit = Math.min(Math.max(Number(input?.limit || 100), 1), 300);
  const offset = Math.max(Number(input?.offset || 0), 0);

  const where: string[] = [
    `
    IFNULL(
      pi.status,
      'active'
    ) <> 'opening_balance'
    `,
  ];

  const params: any[] = [];

  appendOperationDateFilters(where, params, 'pr', input);

  const invoiceNumberMatch = search.match(/^#\s*(\d+)$/);

  const returnCodeMatch = search.match(/^PR-\s*(\d+)$/i);

  if (invoiceNumberMatch) {
    where.push('pr.purchase_id = ?');

    params.push(Number(invoiceNumberMatch[1]));
  } else if (returnCodeMatch) {
    where.push('pr.id = ?');

    params.push(Number(returnCodeMatch[1]));
  } else if (search) {
    where.push(`
      (
        CAST(pr.id AS TEXT) LIKE ?
        OR CAST(pr.purchase_id AS TEXT) LIKE ?
        OR s.name LIKE ?
        OR IFNULL(s.phone, '') LIKE ?
      )
    `);

    const q = `%${search}%`;
    params.push(q, q, q, q);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `
      SELECT
        pr.*,
        ${operationAccountingDateSql('pr')} AS accounting_date,
        s.name AS supplier_name,
        s.phone AS supplier_phone,
        COUNT(pri.id) AS items_count,

        CASE
          WHEN
            pr.cancelled_at IS NULL

            AND pr.id = (
              SELECT latest_return.id

              FROM purchase_returns latest_return

              WHERE
                latest_return.purchase_id = pr.purchase_id
                AND latest_return.cancelled_at IS NULL

              ORDER BY latest_return.id DESC

              LIMIT 1
            )

          THEN 1
          ELSE 0
        END AS is_latest_active_return
      FROM purchase_returns pr

      JOIN suppliers s
        ON s.id = pr.supplier_id

      JOIN purchase_invoices pi
        ON pi.id = pr.purchase_id

      LEFT JOIN purchase_return_items pri
        ON pri.return_id = pr.id
      ${whereSql}
      GROUP BY pr.id
      ORDER BY pr.id DESC
      LIMIT ?
      OFFSET ?
    `,
    )
    .all(...params, limit, offset);

  const totalRow = db
    .prepare(
      `
      SELECT COUNT(*) AS total
      FROM purchase_returns pr

      JOIN suppliers s
        ON s.id = pr.supplier_id

      JOIN purchase_invoices pi
        ON pi.id = pr.purchase_id

      ${whereSql}
    `,
    )
    .get(...params) as { total: number };

  return {
    rows,
    total: Number(totalRow?.total || 0),
    limit,
    offset,
  };
}

export function getPurchaseInvoice(purchaseId: number) {
  const db = getDb();

  const purchase = db
    .prepare(
      `
      SELECT
        pi.*,

        IFNULL(
          (
            SELECT SUM(
              sca.amount
            )

            FROM supplier_credit_allocations sca

            WHERE
              sca.purchase_id = pi.id

              AND sca.cancelled_at
                IS NULL
          ),
          0
        ) + ${SUPPLIER_ACCOUNT_CREDIT_APPLIED_SQL}
         AS supplier_credit_applied,

        COALESCE(
          NULLIF(
            pi.exact_total_amount,
            0
          ),
          pi.total_amount,
          0
        ) AS effective_exact_total_amount,

            IFNULL(
              pi.rounding_adjustment,
              0
          ) AS effective_rounding_adjustment,

          COALESCE(
            NULLIF(
              pi.exact_total_amount,
              0
            ),
            pi.total_amount,
            0
        ) AS settlement_total_amount,

        IFNULL(
          pi.status,
          'active'
        ) AS status,
        s.name AS supplier_name,
        s.phone AS supplier_phone,
        IFNULL((
          SELECT SUM(pr.total_amount)
          FROM purchase_returns pr
          WHERE pr.purchase_id = pi.id
            AND pr.cancelled_at IS NULL
        ), 0) AS returned_amount
      FROM purchase_invoices pi
      JOIN suppliers s ON s.id = pi.supplier_id
      WHERE pi.id = ?
      LIMIT 1
    `,
    )
    .get(Number(purchaseId));

  if (!purchase) {
    throw new Error('فاتورة الشراء غير موجودة');
  }

  const items = db
    .prepare(
      `
      SELECT
        pii.*,
        p.name AS current_product_name,
        pv.barcode AS current_barcode,
        pv.size AS current_size,
        pv.color AS current_color,
        pv.buy_price AS current_buy_price,
        pv.inventory_value AS current_inventory_value,
        pv.sell_price AS sell_price,
        pv.discount_price AS discount_price,


        IFNULL((
          SELECT SUM(
            CASE
              WHEN sm.type = 'in'
              THEN sm.quantity

              WHEN sm.type = 'out'
              THEN -sm.quantity

              ELSE 0
            END
          )

          FROM stock_movements sm

          WHERE sm.variant_id = pii.variant_id
        ), 0) AS stock,
        IFNULL((
          SELECT SUM(pri.quantity)
          FROM purchase_return_items pri
          JOIN purchase_returns pr ON pr.id = pri.return_id
          WHERE pri.purchase_item_id = pii.id
            AND pr.cancelled_at IS NULL
        ), 0) AS returned_quantity,

        IFNULL((
          SELECT SUM(pri.line_total)

          FROM purchase_return_items pri

          JOIN purchase_returns pr
            ON pr.id = pri.return_id

          WHERE pri.purchase_item_id = pii.id
            AND pr.cancelled_at IS NULL
        ), 0) AS returned_value,

        MAX(
          pii.quantity - IFNULL((
            SELECT SUM(pri.quantity)
            FROM purchase_return_items pri
            JOIN purchase_returns pr ON pr.id = pri.return_id
            WHERE pri.purchase_item_id = pii.id
              AND pr.cancelled_at IS NULL
          ), 0),
          0
        ) AS returnable_quantity
      FROM purchase_items pii
      LEFT JOIN product_variants pv
        ON pv.id = pii.variant_id
      LEFT JOIN products p
        ON p.id = pv.product_id
      WHERE pii.purchase_id = ?

      ORDER BY pii.id ASC
    `,
    )
    .all(Number(purchaseId)) as Array<{
    stock: number;
    returnable_quantity: number;
    [key: string]: unknown;
  }>;

  /*
   * المتاح للمرتجع لا يمكن يتجاوز:
   *
   * 1. الكمية المتبقية من فاتورة الشراء.
   * 2. المخزون الفعلي الموجود حاليًا.
   *
   * الكمية المباعة أو الخارجة من المخزون
   * لا تعتبر متاحة للرجوع إلى المورد.
   */
  for (const item of items) {
    const invoiceRemaining = Math.max(0, Number(item.returnable_quantity || 0));

    const actualStock = Math.max(0, Number(item.stock || 0));

    item.returnable_quantity = Math.min(invoiceRemaining, actualStock);
  }

  const payments = db
    .prepare(
      `
      SELECT
        sp.*,

        b.cancelled_at AS batch_cancelled_at,
        b.cancel_reason AS batch_cancel_reason,
        b.replacement_batch_id

      FROM supplier_payments sp

      LEFT JOIN supplier_payment_batches b
        ON b.id = sp.batch_id

      WHERE sp.purchase_id = ?

      ORDER BY sp.id ASC
    `,
    )
    .all(Number(purchaseId));

  const returns = db
    .prepare(
      `
      SELECT *
      FROM purchase_returns
      WHERE purchase_id = ?
      ORDER BY id DESC
    `,
    )
    .all(Number(purchaseId));

  const creditAllocations = db
    .prepare(
      `
      SELECT
        sca.*,

        pr.purchase_id
          AS source_purchase_id,

        pr.created_at
          AS return_created_at

      FROM supplier_credit_allocations sca

      JOIN purchase_returns pr
        ON pr.id = sca.return_id

      WHERE sca.purchase_id = ?

      ORDER BY
        sca.id ASC
    `,
    )
    .all(Number(purchaseId));

  const accountCreditAllocations = db
    .prepare(
      `
      SELECT
        a.id,
        a.credit_id,
        a.purchase_id,
        a.amount,
        a.created_at,
        a.cancelled_at,
        c.source_type,
        c.source_id,
        c.payment_method,
        c.notes AS source_notes
      FROM supplier_account_credit_allocations a
      JOIN supplier_account_credits c
        ON c.id = a.credit_id
      WHERE a.purchase_id = ?
      ORDER BY a.id ASC
    `,
    )
    .all(Number(purchaseId));

  const originalCashRow = db
    .prepare(
      `
      SELECT IFNULL(SUM(
        CASE
          WHEN reference_type = 'purchase_invoice'
            AND direction = 'out'
          THEN amount

          WHEN reference_type IN (
            'purchase_edit_reversal',
            'purchase_cancel'
          ) AND direction = 'in'
          THEN -amount

          ELSE 0
        END
      ), 0) AS amount
      FROM cash_movements
      WHERE reference_id = ?
        AND reference_type IN (
          'purchase_invoice',
          'purchase_edit_reversal',
          'purchase_cancel'
        )
        AND cancelled_at IS NULL
    `,
    )
    .get(Number(purchaseId)) as { amount: number };

  const purchaseOverpaymentRow = db
    .prepare(
      `
      SELECT amount
      FROM supplier_account_credits
      WHERE source_type = 'purchase_overpayment'
        AND source_id = ?
      ORDER BY id DESC
      LIMIT 1
    `,
    )
    .get(Number(purchaseId)) as { amount: number } | undefined;

  return {
    purchase,
    transfer_fee: getLinkedTransferFee('purchase', purchaseId) ?? null,
    items,
    payments,
    returns,
    credit_allocations: creditAllocations,
    account_credit_allocations: accountCreditAllocations,
    original_cash_out: Number(originalCashRow.amount || 0),
    purchase_overpayment_credit: Number(purchaseOverpaymentRow?.amount || 0),
  };
}

export function getPurchaseReturn(returnId: number) {
  const db = getDb();

  const purchaseReturn = db
    .prepare(
      `
      SELECT
        pr.*,
        s.name AS supplier_name,
        s.phone AS supplier_phone,
        pi.id AS purchase_number,
        pi.created_at AS purchase_created_at
      FROM purchase_returns pr
      JOIN suppliers s ON s.id = pr.supplier_id
      JOIN purchase_invoices pi ON pi.id = pr.purchase_id
      WHERE pr.id = ?
      LIMIT 1
    `,
    )
    .get(Number(returnId));

  if (!purchaseReturn) {
    throw new Error('مرتجع الشراء غير موجود');
  }

  const items = db
    .prepare(
      `
      SELECT
        pri.*,

        p.name AS current_product_name,
        pv.barcode AS current_barcode,
        pv.size AS current_size,
        pv.color AS current_color

      FROM purchase_return_items pri

      LEFT JOIN product_variants pv
        ON pv.id = pri.variant_id

      LEFT JOIN products p
        ON p.id = pv.product_id

      WHERE pri.return_id = ?

      ORDER BY pri.id ASC
      `,
    )
    .all(Number(returnId));

  return {
    return: purchaseReturn,
    items,
  };
}

export function recordSupplierPayment(input: {
  supplier_id: number;

  purchase_id?: number | null;
  overpayment_to_credit?: boolean;

  /*
   * الكاش الحقيقي الخارج.
   */
  amount: number;
  transfer_fee?: number;

  /*
   * true =
   * المستخدم اختار صراحة
   * تسوية كامل الرصيد.
   */
  settle_full_balance?: boolean;

  payment_method?: string;

  notes?: string | null;

  actor_id?: number | null;
}) {
  const db = getDb();

  const supplierId = Number(input.supplier_id);

  const purchaseId = input.purchase_id ? Number(input.purchase_id) : null;

  const rawCashAmount = Number(input.amount ?? 0);

  if (!Number.isFinite(rawCashAmount) || rawCashAmount < 0) {
    throw new Error('مبلغ الدفعة غير صحيح');
  }

  const cashAmount = roundMoney(rawCashAmount);

  const settleFullBalance = Boolean(input.settle_full_balance);
  const overpaymentToCredit = Boolean(input.overpayment_to_credit);

  if (overpaymentToCredit && settleFullBalance) {
    throw new Error('لا يمكن الجمع بين تسوية التقريب وترحيل زيادة الدفع');
  }
  /*
   * صفر مسموح فقط في تسوية
   * رصيد أقل من نصف جنيه.
   */
  if (!settleFullBalance && cashAmount <= 0) {
    throw new Error('مبلغ الدفعة غير صحيح');
  }

  const actorId = Number(input.actor_id || 0);

  const paymentMethod = resolveCashAccount(input.payment_method || 'cash');
  const transferFee = resolveOutgoingTransferFee(
    paymentMethod,
    cashAmount,
    input.transfer_fee,
  );
  const totalCashOut = supplierTransferCashTotal(cashAmount, transferFee);

  const openShift =
    cashAmount > 0
      ? resolveFinancialOperationShift(
          actorId,

          [paymentMethod],

          'لا يمكن تسجيل دفعة مورد من درج المحل بدون شفت مفتوح',
        )
      : null;

  if (!supplierId) {
    throw new Error('Supplier ID is required');
  }

  const tx = db.transaction(() => {
    const supplier = db
      .prepare(
        `
        SELECT *

        FROM suppliers

        WHERE id = ?
          AND is_active = 1

        LIMIT 1
        `,
      )
      .get(supplierId) as any;

    if (!supplier) {
      throw new Error('المورد غير موجود');
    }

    /*
     * مصدر حقيقة مديونية المورد:
     * الفواتير المفتوحة نفسها،
     * وليس suppliers.balance
     * لأنه قد يحتوي بيانات قديمة
     * من سياسة التقريب السابقة.
     */
    const openPurchases = db
      .prepare(
        `
        SELECT *

        FROM purchase_invoices

        WHERE supplier_id = ?

          AND remaining_amount > ${PRECISE_MONEY_EPSILON}

          AND IFNULL(
            status,
            'active'
          ) != 'cancelled'

        ORDER BY id ASC
        `,
      )
      .all(supplierId) as any[];

    if (openPurchases.length === 0) {
      throw new Error('لا توجد مديونية مفتوحة على المورد');
    }

    let targetPurchases = openPurchases;

    if (purchaseId) {
      const purchase = openPurchases.find(
        (row) => Number(row.id) === purchaseId,
      );

      if (!purchase) {
        throw new Error('فاتورة الشراء غير موجودة أو مدفوعة بالكامل');
      }

      targetPurchases = [purchase];
    }

    const targetInvoiceOutstanding = preciseSum(
      targetPurchases.map((purchase) => Number(purchase.remaining_amount || 0)),
    );

    const supplierNetPayable = normalizePreciseZero(
      Math.max(0, calculateSupplierNetBalance(db, supplierId)),
    );

    const targetOutstanding = normalizePreciseZero(
      Math.min(targetInvoiceOutstanding, supplierNetPayable),
    );

    if (!hasPositivePreciseAmount(targetOutstanding)) {
      throw new Error('لا يوجد صافي مستحق للمورد بعد احتساب الرصيد الدائن');
    }

    let accountingAmount = 0;

    let roundingAdjustment = 0;
    let overpaymentCredit = 0;
    if (overpaymentToCredit) {
      overpaymentCredit = normalizePreciseZero(
        preciseSubtract(cashAmount, targetOutstanding),
      );

      if (!hasPositivePreciseAmount(overpaymentCredit)) {
        throw new Error('لا توجد زيادة دفع يمكن ترحيلها');
      }

      accountingAmount = targetOutstanding;
      roundingAdjustment = 0;
    } else if (settleFullBalance) {
      const settlement = resolveWholeMoneySettlement(
        cashAmount,
        targetOutstanding,
      );

      /*
       * رصيد أقل من 0.50:
       * أقرب جنيه = صفر.
       * نسمح بإقفاله كتسوية صريحة.
       */
      const zeroCashSettlement =
        cashAmount === 0 && roundMoney(targetOutstanding) === 0;

      if (!settlement.isFullSettlement && !zeroCashSettlement) {
        throw new Error(
          `لتسوية كامل الرصيد يجب أن يكون المبلغ النقدي ${roundMoney(
            targetOutstanding,
          )} ج.م`,
        );
      }

      accountingAmount = targetOutstanding;
      roundingAdjustment = preciseSubtract(cashAmount, accountingAmount);
    } else {
      if (exceedsPreciseAmount(cashAmount, targetOutstanding)) {
        throw new Error('قيمة الدفع أكبر من المديونية المحددة');
      }

      accountingAmount = preservePrecision(cashAmount);
    }

    if (!hasPositivePreciseAmount(accountingAmount)) {
      throw new Error('قيمة التسوية المحاسبية غير صحيحة');
    }

    const businessDate = resolveFinancialBusinessDate(openShift?.id ?? null);

    const batchResult = db
      .prepare(
        `
        INSERT INTO supplier_payment_batches (
          supplier_id,

          purchase_id,

          amount,

          cash_amount,

          rounding_adjustment,

          settle_full_balance,

          payment_method,

          notes,

          created_by,

          business_date,

          shift_id
        )

        VALUES (
          ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?
        )
        `,
      )
      .run(
        supplierId,

        purchaseId,

        accountingAmount,

        cashAmount,

        roundingAdjustment,

        settleFullBalance ? 1 : 0,

        paymentMethod,

        input.notes?.trim() || null,

        input.actor_id ?? null,

        businessDate,

        openShift?.id ?? null,
      );

    const paymentBatchId = Number(batchResult.lastInsertRowid);

    if (hasPositivePreciseAmount(overpaymentCredit)) {
      db.prepare(
        `
        INSERT INTO supplier_account_credits (
          supplier_id,
          source_type,
          source_id,
          amount,
          payment_method,
          notes,
          created_by,
          business_date,
          shift_id
        )
        VALUES (
          ?, 'payment_overpayment',
          ?, ?, ?, ?, ?, ?, ?
        )
      `,
      ).run(
        supplierId,
        paymentBatchId,
        overpaymentCredit,
        paymentMethod,
        `زيادة دفع في دفعة المورد #${paymentBatchId}`,
        actorId > 0 ? actorId : null,
        businessDate,
        openShift?.id ?? null,
      );
    }

    const insertPayment = db.prepare(
      `
        INSERT INTO supplier_payments (
          supplier_id,

          purchase_id,

          batch_id,

          amount,

          payment_method,

          notes
        )

        VALUES (
          ?, ?, ?, ?, ?, ?
        )
        `,
    );

    const updatePurchase = db.prepare(
      `
        UPDATE purchase_invoices

        SET
          paid_amount = ?,

          remaining_amount = ?,

          payment_status = ?

        WHERE id = ?
        `,
    );

    let remainingPayment = accountingAmount;

    let totalPaid = 0;

    const allocations: Array<{
      purchase_id: number | null;
      amount: number;
    }> = [];

    for (const purchase of targetPurchases) {
      if (!hasPositivePreciseAmount(remainingPayment)) {
        break;
      }

      const purchaseRemaining = normalizePreciseZero(
        Number(purchase.remaining_amount || 0),
      );

      if (!hasPositivePreciseAmount(purchaseRemaining)) {
        continue;
      }

      const payNow = normalizePreciseZero(
        Math.min(remainingPayment, purchaseRemaining),
      );

      if (!hasPositivePreciseAmount(payNow)) {
        continue;
      }

      const newPaid = normalizePreciseZero(
        preciseAdd(Number(purchase.paid_amount || 0), payNow),
      );

      const newRemaining = normalizePreciseZero(
        Math.max(0, preciseSubtract(purchaseRemaining, payNow)),
      );

      const newStatus = normalizePaymentStatus(
        Number(purchase.total_amount || 0),

        newPaid,

        newRemaining,
      );

      updatePurchase.run(
        newPaid,

        newRemaining,

        newStatus,

        Number(purchase.id),
      );

      insertPayment.run(
        supplierId,

        Number(purchase.id),

        paymentBatchId,

        payNow,

        paymentMethod,

        input.notes?.trim() ||
          (purchaseId
            ? `دفعة على فاتورة شراء رقم ${purchase.id}`
            : `دفعة عامة موزعة على فاتورة شراء رقم ${purchase.id}`),
      );

      totalPaid = preciseAdd(totalPaid, payNow);

      remainingPayment = normalizePreciseZero(
        preciseSubtract(remainingPayment, payNow),
      );

      allocations.push({
        purchase_id: Number(purchase.id),

        amount: payNow,
      });
    }

    if (hasPositivePreciseAmount(remainingPayment)) {
      throw new Error('تعذر توزيع كامل قيمة الدفعة على فواتير المورد');
    }

    if (!samePreciseAmount(totalPaid, accountingAmount)) {
      throw new Error('قيمة توزيعات دفعة المورد غير متطابقة');
    }

    if (hasPositivePreciseAmount(overpaymentCredit)) {
      applyAvailableSupplierCreditToOpenPurchases(db, supplierId);
    }

    const overpaymentAvailability = db
      .prepare(
        `
      SELECT
        MAX(
          0,
          c.amount - IFNULL((
            SELECT SUM(a.amount)
            FROM supplier_account_credit_allocations a
            WHERE a.credit_id = c.id
              AND a.cancelled_at IS NULL
          ), 0)
        ) AS remaining
      FROM supplier_account_credits c
      WHERE c.source_type = 'payment_overpayment'
        AND c.source_id = ?
        AND c.cancelled_at IS NULL
    `,
      )
      .get(paymentBatchId) as { remaining: number } | undefined;

    const remainingOverpaymentCredit = normalizePreciseZero(
      Number(overpaymentAvailability?.remaining || 0),
    );

    const supplierBalance = rebuildSupplierBalance(db, supplierId);

    db.prepare(
      `
      UPDATE suppliers

      SET
        balance = ?,

        updated_at =
          CURRENT_TIMESTAMP

      WHERE id = ?
      `,
    ).run(
      supplierBalance,

      supplierId,
    );

    /*
     * الخزنة تتأثر بالكاش الحقيقي فقط.
     */
    if (cashAmount > 0) {
      createCashMovement({
        type: 'supplier_payment',

        direction: 'out',

        amount: cashAmount,

        payment_method: paymentMethod,

        reference_id: paymentBatchId,

        reference_type: 'supplier_payment',

        notes: input.notes?.trim() || 'دفعة للمورد',

        created_by: input.actor_id ?? null,

        business_date: businessDate,

        shift_id: openShift?.id ?? null,
      });
    }

    const transferFeeExpenseId = recordSupplierTransferFee({
      batchId: paymentBatchId,
      supplierId,
      cashAmount,
      fee: transferFee,
      account: paymentMethod,
      actorId,
      businessDate,
      shiftId: openShift?.id ?? null,
    });

    return {
      ok: true,
      transfer_fee: transferFee,
      transfer_fee_expense_id: transferFeeExpenseId,
      total_cash_out: totalCashOut,

      supplier_id: supplierId,

      payment_batch_id: paymentBatchId,

      /*
       * المسدد من الدين.
       */
      paid_amount: totalPaid,

      /*
       * الخارج الحقيقي
       * من الحساب المالي.
       */
      cash_amount: cashAmount,

      /*
       * موجب = دفعنا زيادة
       * سالب = دفعنا أقل.
       */
      rounding_adjustment: roundingAdjustment,

      settle_full_balance: settleFullBalance,

      remaining_supplier_balance: supplierBalance,

      allocations,
      overpayment_credit: overpaymentCredit,
      remaining_overpayment_credit: remainingOverpaymentCredit,

      shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}

function getSupplierPaymentBatchMutationContext(batchId: number) {
  const db = getDb();

  if (!batchId) {
    throw new Error('رقم دفعة المورد غير صحيح');
  }

  const batch = db
    .prepare(
      `
      SELECT
        b.*,

        COALESCE(
          NULLIF(b.business_date, ''),
          erp_business_date(b.created_at)
        ) AS accounting_date

      FROM supplier_payment_batches b

      WHERE b.id = ?

      LIMIT 1
      `,
    )
    .get(batchId) as any;

  if (!batch) {
    throw new Error('دفعة المورد غير موجودة');
  }

  if (batch.cancelled_at) {
    throw new Error('دفعة المورد ملغاة بالفعل');
  }

  const latestBatch = db
    .prepare(
      `
      SELECT id

      FROM supplier_payment_batches

      WHERE supplier_id = ?
        AND cancelled_at IS NULL

      ORDER BY
        datetime(created_at) DESC,
        id DESC

      LIMIT 1
      `,
    )
    .get(Number(batch.supplier_id)) as
    | {
        id: number;
      }
    | undefined;

  if (Number(latestBatch?.id || 0) !== batchId) {
    throw new Error('لا يمكن تعديل أو إلغاء الدفعة لوجود دفعة أحدث للمورد');
  }

  const allocations = db
    .prepare(
      `
      SELECT
        sp.id,
        sp.purchase_id,
        sp.amount,

        pi.total_amount,
        pi.paid_amount,
        pi.remaining_amount,
        IFNULL(
          pi.status,
          'active'
        ) AS purchase_status

      FROM supplier_payments sp

      JOIN purchase_invoices pi
        ON pi.id = sp.purchase_id

      WHERE sp.batch_id = ?

      ORDER BY sp.id ASC
      `,
    )
    .all(batchId) as any[];

  if (allocations.length === 0) {
    throw new Error('لا توجد توزيعات مرتبطة بدفعة المورد');
  }

  const latestAllocationId = Math.max(
    ...allocations.map((allocation) => Number(allocation.id || 0)),
  );

  const newerPayment = db
    .prepare(
      `
    SELECT sp.id

    FROM supplier_payments sp

    LEFT JOIN supplier_payment_batches b
      ON b.id = sp.batch_id

    WHERE sp.supplier_id = ?

      AND sp.id > ?

      AND (
        sp.batch_id IS NULL
        OR b.cancelled_at IS NULL
      )

    LIMIT 1
    `,
    )
    .get(Number(batch.supplier_id), latestAllocationId);

  if (newerPayment) {
    throw new Error('لا يمكن تعديل أو إلغاء الدفعة لوجود دفعة أحدث للمورد');
  }

  if (
    allocations.some((allocation) => allocation.purchase_status === 'cancelled')
  ) {
    throw new Error(
      'لا يمكن تعديل أو إلغاء الدفعة لأن إحدى فواتير الشراء المرتبطة بها ملغاة',
    );
  }

  const laterReturn = db
    .prepare(
      `
      SELECT pr.id

      FROM purchase_returns pr

      WHERE pr.purchase_id IN (
        SELECT purchase_id

        FROM supplier_payments

        WHERE batch_id = ?
      )

        AND datetime(pr.created_at) >=
            datetime(?)

      LIMIT 1
      `,
    )
    .get(batchId, batch.created_at);

  if (laterReturn) {
    throw new Error(
      'لا يمكن تعديل أو إلغاء الدفعة لوجود مرتجع شراء أحدث مرتبط بها',
    );
  }

  const allocationTotal = preciseSum(
    allocations.map((allocation) => Number(allocation.amount || 0)),
  );

  const batchAmount = preservePrecision(Number(batch.amount || 0));

  if (Math.abs(allocationTotal - batchAmount) > 0.001) {
    throw new Error('بيانات دفعة المورد غير متطابقة');
  }

  const batchCashAmount = preservePrecision(
    Number(batch.cash_amount ?? batch.amount ?? 0),
  );

  const overpaymentCredit = db
    .prepare(
      `
      SELECT
        c.id,
        c.amount,
        IFNULL((
          SELECT SUM(a.amount)
          FROM supplier_account_credit_allocations a
          WHERE a.credit_id = c.id
            AND a.cancelled_at IS NULL
        ), 0) AS allocated_amount
      FROM supplier_account_credits c
      WHERE c.source_type = 'payment_overpayment'
        AND c.source_id = ?
        AND c.cancelled_at IS NULL
      LIMIT 1
  `,
    )
    .get(batchId) as
    | {
        id: number;
        amount: number;
        allocated_amount: number;
      }
    | undefined;

  const expectedRoundingAdjustment = preciseSubtract(
    preciseSubtract(batchCashAmount, batchAmount),
    Number(overpaymentCredit?.amount || 0),
  );

  const batchRoundingAdjustment =
    batch.rounding_adjustment == null
      ? expectedRoundingAdjustment
      : preservePrecision(Number(batch.rounding_adjustment));

  if (Math.abs(batchRoundingAdjustment - expectedRoundingAdjustment) > 0.001) {
    throw new Error('فرق تسوية دفعة المورد غير متطابق');
  }

  const cashMovement = db
    .prepare(
      `
      SELECT *

      FROM cash_movements

      WHERE type =
        'supplier_payment'

        AND direction = 'out'

        AND reference_type =
          'supplier_payment'

        AND reference_id = ?

      ORDER BY id DESC

      LIMIT 1
      `,
    )
    .get(batchId) as any;

  if (batchCashAmount > 0) {
    if (!cashMovement) {
      throw new Error('حركة حساب الدفع الخاصة بدفعة المورد غير موجودة');
    }

    if (cashMovement.cancelled_at) {
      throw new Error('حركة حساب الدفع الخاصة بالدفعة ملغاة بالفعل');
    }

    if (
      Math.abs(
        preciseSubtract(
          preservePrecision(Number(cashMovement.amount || 0)),
          batchCashAmount,
        ),
      ) > 0.001
    ) {
      throw new Error(
        'قيمة حركة حساب الدفع لا تطابق الكاش الفعلي لدفعة المورد',
      );
    }
  } else if (
    cashMovement &&
    Math.abs(Number(cashMovement.amount || 0)) > 0.001
  ) {
    throw new Error(
      'دفعة المورد المسواة بدون كاش مرتبطة بحركة مالية غير صحيحة',
    );
  }

  return {
    db,

    batch,

    allocations,

    /*
     * الدين المحاسبي الذي تم إقفاله.
     */
    allocationTotal,
    overpaymentCredit,
    /*
     * الكاش الذي خرج بالفعل.
     */
    batchCashAmount,

    /*
     * cash - accounting.
     */
    batchRoundingAdjustment,

    cashMovement,
  };
}

export function getSupplierPaymentBatchAccess(
  batchId: number,
  actorId?: number | null,
) {
  const context = getSupplierPaymentBatchMutationContext(Number(batchId));

  const batch = context.batch;

  const row = context.db
    .prepare(
      `
      SELECT
        CASE
          WHEN ? = ?
            AND datetime(?)
              BETWEEN datetime(
                'now',
                '-24 hours'
              )
              AND datetime('now')
          THEN 0

          ELSE 1
        END AS requires_admin_password
      `,
    )
    .get(
      Number(batch.created_by || 0),
      Number(actorId || 0),
      batch.created_at,
    ) as {
    requires_admin_password: number;
  };

  return {
    batch_id: Number(batch.id),

    supplier_id: Number(batch.supplier_id),

    created_by: batch.created_by == null ? null : Number(batch.created_by),

    requires_admin_password: Number(row.requires_admin_password || 0) === 1,
  };
}

export function cancelSupplierPaymentBatch(input: {
  batch_id: number;

  refund_transfer_fee?: boolean;

  approved_by?: number | null;

  reason?: string | null;

  actor_id?: number | null;
}) {
  const batchId = Number(input.batch_id || 0);

  const context = getSupplierPaymentBatchMutationContext(batchId);

  const {
    db,

    batch,

    allocations,

    allocationTotal,

    batchCashAmount,

    batchRoundingAdjustment,

    cashMovement,
  } = context;

  if (
    context.overpaymentCredit &&
    hasPositivePreciseAmount(context.overpaymentCredit.allocated_amount)
  ) {
    throw new Error(
      'لا يمكن إلغاء الدفعة لأن رصيد زيادة الدفع استُخدم في فواتير أخرى',
    );
  }

  const actorId = Number(input.actor_id || 0);

  const paymentMethod = resolveCashAccount(
    cashMovement?.payment_method || batch.payment_method || 'cash',
  );

  /*
   * لو التسوية تمت بدون خروج كاش
   * أصلًا، مفيش داعي نطلب شفت.
   */
  const openShift =
    batchCashAmount > 0
      ? resolveFinancialOperationShift(
          actorId,

          [paymentMethod],

          'لا يمكن إلغاء دفعة مورد تؤثر على درج المحل بدون شفت مفتوح',
        )
      : null;

  const cancellationBusinessDate = resolveFinancialBusinessDate(
    openShift?.id ?? null,
  );

  const reason = String(input.reason || '').trim() || 'إلغاء دفعة مورد';

  const tx = db.transaction(() => {
    /*
     * نرجع المبلغ المحاسبي
     * لكل فاتورة بالقرش.
     */
    for (const allocation of allocations) {
      const amount = preservePrecision(Number(allocation.amount || 0));

      const nextPaid = normalizePreciseZero(
        Math.max(
          0,
          preciseSubtract(Number(allocation.paid_amount || 0), amount),
        ),
      );

      const nextRemaining = normalizePreciseZero(
        Math.min(
          Number(allocation.total_amount || 0),

          Math.max(
            0,
            preciseAdd(Number(allocation.remaining_amount || 0), amount),
          ),
        ),
      );

      const nextStatus = normalizePaymentStatus(
        Number(allocation.total_amount || 0),

        nextPaid,

        nextRemaining,
      );

      db.prepare(
        `
          UPDATE purchase_invoices

          SET
            paid_amount = ?,

            remaining_amount = ?,

            payment_status = ?

          WHERE id = ?
          `,
      ).run(
        nextPaid,

        nextRemaining,

        nextStatus,

        Number(allocation.purchase_id),
      );
    }

    if (context.overpaymentCredit) {
      db.prepare(
        `
        UPDATE supplier_account_credits
        SET
          cancelled_at = CURRENT_TIMESTAMP,
          cancelled_by = ?,
          cancel_reason = ?
        WHERE id = ?
          AND cancelled_at IS NULL
      `,
      ).run(actorId > 0 ? actorId : null, reason, context.overpaymentCredit.id);
    }

    /*
     * إلغاء الدفعة أعاد دينًا للفواتير.
     *
     * لو ظهر للمورد Credit بعد تسجيل
     * الدفعة الأصلية، نستهلكه الآن
     * قبل تثبيت المديونية الجديدة.
     */
    const reappliedSupplierCredit = applyAvailableSupplierCreditToOpenPurchases(
      db,
      Number(batch.supplier_id),
    );

    const supplierBalance = rebuildSupplierBalance(
      db,
      Number(batch.supplier_id),
    );

    db.prepare(
      `
        UPDATE supplier_payment_batches

        SET
          cancelled_at =
            CURRENT_TIMESTAMP,

          cancelled_by = ?,

          cancelled_shift_id = ?,

          cancel_reason = ?

        WHERE id = ?
        `,
    ).run(
      actorId,

      openShift?.id ?? null,

      reason,

      batchId,
    );

    /*
     * نعكس الكاش الحقيقي فقط.
     *
     * مثال:
     * الدين المقفول = 100.15
     * الكاش = 100
     *
     * نرجع للخزنة 100 فقط.
     */
    if (batchCashAmount > 0) {
      createCashMovement({
        type: 'supplier_payment',

        direction: 'in',

        amount: batchCashAmount,

        payment_method: paymentMethod,

        reference_id: batchId,

        reference_type: 'supplier_payment_cancel',

        notes: `عكس دفعة مورد ملغاة #${batchId}`,

        created_by: actorId,

        business_date: cancellationBusinessDate,

        shift_id: openShift?.id ?? null,
      });
    }

    const transferFeeRefunded =
      input.refund_transfer_fee === true &&
      refundLinkedTransferFee({
        fee_expense_id: getSupplierTransferFee(batchId)?.id,
        actor_id: actorId,
        can_manage_all: true,
        approved_by: input.approved_by,
        reason,
      });

    return {
      success: true,

      batch_id: batchId,

      supplier_id: Number(batch.supplier_id),

      transfer_fee_refunded: transferFeeRefunded,

      /*
       * الدين الذي أعيد.
       */
      cancelled_amount: allocationTotal,

      /*
       * الكاش الذي عاد للحساب.
       */
      cancelled_cash_amount: batchCashAmount,

      /*
       * فرق التسوية الذي تم إلغاؤه.
       */
      cancelled_rounding_adjustment: batchRoundingAdjustment,

      remaining_supplier_balance: supplierBalance,

      cancelled_shift_id: openShift?.id ?? null,

      allocations: allocations.map((allocation) => ({
        purchase_id: Number(allocation.purchase_id),

        amount: preservePrecision(Number(allocation.amount || 0)),
        reapplied_supplier_credit: reappliedSupplierCredit,
      })),
    };
  });

  return tx();
}

export function updateSupplierPaymentBatch(input: {
  batch_id: number;

  /*
   * الكاش الحقيقي الجديد.
   */
  amount: number;

  settle_full_balance?: boolean;

  payment_method?: string;

  /** undefined = الرسوم الحالية ما لم يتغير المبلغ أو الحساب. */
  transfer_fee?: number;

  notes?: string | null;

  actor_id?: number | null;
}) {
  const batchId = Number(input.batch_id || 0);

  if (!batchId) {
    throw new Error('رقم دفعة المورد غير صحيح');
  }

  const rawCashAmount = Number(input.amount ?? 0);

  if (!Number.isFinite(rawCashAmount) || rawCashAmount < 0) {
    throw new Error('مبلغ الدفعة المعدل غير صحيح');
  }

  const cashAmount = roundMoney(rawCashAmount);

  const settleFullBalance = Boolean(input.settle_full_balance);

  if (!settleFullBalance && cashAmount <= 0) {
    throw new Error('مبلغ الدفعة المعدل غير صحيح');
  }

  const context = getSupplierPaymentBatchMutationContext(batchId);

  if (context.overpaymentCredit) {
    throw new Error(
      'لا يمكن تعديل دفعة نتج عنها رصيد زيادة دفع؛ ألغِ الدفعة أولًا إذا كان الرصيد غير مستخدم',
    );
  }

  const {
    db,

    batch,

    allocations,

    allocationTotal: oldAccountingAmount,

    batchCashAmount: oldCashAmount,

    cashMovement,
  } = context;

  const supplierId = Number(batch.supplier_id);

  const specificPurchaseId = Number(batch.purchase_id || 0);

  const oldPaymentMethod = resolveCashAccount(
    cashMovement?.payment_method || batch.payment_method || 'cash',
  );

  const newPaymentMethod = resolveCashAccount(
    input.payment_method || batch.payment_method || 'cash',
  );

  assertPaymentMethodChange(newPaymentMethod, [oldPaymentMethod]);

  const feePlan = planTransferFeeCorrection({
    source: 'batch',
    sourceId: batchId,
    previousAccount: oldPaymentMethod,
    previousAmount: oldCashAmount,
    account: newPaymentMethod,
    amount: cashAmount,
    override: input.transfer_fee,
  });

  const actorId = Number(input.actor_id || 0);

  /*
   * نحتاج شفت فقط لو فيه
   * كاش قديم سيتم عكسه
   * أو كاش جديد سيتم دفعه.
   */
  const openShift =
    oldCashAmount > 0 || cashAmount > 0
      ? resolveFinancialOperationShift(
          actorId,

          Array.from(new Set([oldPaymentMethod, newPaymentMethod])),

          'لا يمكن تعديل دفعة مورد تؤثر على درج المحل بدون شفت مفتوح',
        )
      : null;

  const correctionBusinessDate = resolveFinancialBusinessDate(
    openShift?.id ?? null,
  );

  const newNotes =
    input.notes === undefined
      ? (batch.notes ?? null)
      : input.notes?.trim() || null;

  const tx = db.transaction(() => {
    for (const allocation of allocations) {
      const amount = preservePrecision(Number(allocation.amount || 0));

      const nextPaid = normalizePreciseZero(
        Math.max(
          0,
          preciseSubtract(Number(allocation.paid_amount || 0), amount),
        ),
      );

      const nextRemaining = normalizePreciseZero(
        Math.min(
          Number(allocation.total_amount || 0),

          Math.max(
            0,
            preciseAdd(Number(allocation.remaining_amount || 0), amount),
          ),
        ),
      );

      const nextStatus = normalizePaymentStatus(
        Number(allocation.total_amount || 0),

        nextPaid,

        nextRemaining,
      );

      db.prepare(
        `
          UPDATE purchase_invoices

          SET
            paid_amount = ?,

            remaining_amount = ?,

            payment_status = ?

          WHERE id = ?
          `,
      ).run(
        nextPaid,

        nextRemaining,

        nextStatus,

        Number(allocation.purchase_id),
      );
    }

    /*
     * عكس الدفعة القديمة قد يفتح دينًا
     * بينما يوجد Credit أحدث للمورد.
     *
     * الرصيد الدائن له الأولوية
     * في المقاصة قبل حساب قيمة
     * الدفعة البديلة المطلوبة.
     */
    const reappliedSupplierCredit = applyAvailableSupplierCreditToOpenPurchases(
      db,
      supplierId,
    );

    /*
     * بعد عكس القديمة،
     * نحدد الفواتير التي يمكن
     * أن تستقبل الدفعة الجديدة.
     */
    let targetPurchases = db
      .prepare(
        `
            SELECT *

            FROM purchase_invoices

            WHERE supplier_id = ?

              AND remaining_amount > ${PRECISE_MONEY_EPSILON}

              AND IFNULL(
                status,
                'active'
              ) != 'cancelled'

            ORDER BY id ASC
            `,
      )
      .all(supplierId) as any[];

    if (specificPurchaseId) {
      const targetPurchase = targetPurchases.find(
        (purchase) => Number(purchase.id) === specificPurchaseId,
      );

      if (!targetPurchase) {
        throw new Error('فاتورة الشراء المرتبطة بالدفعة غير موجودة');
      }

      targetPurchases = [targetPurchase];
    }

    const targetInvoiceOutstanding = preciseSum(
      targetPurchases.map((purchase) => Number(purchase.remaining_amount || 0)),
    );

    const supplierNetPayable = preservePrecision(
      Math.max(
        0,

        calculateSupplierNetBalance(db, supplierId),
      ),
    );

    const targetOutstanding = normalizePreciseZero(
      Math.min(targetInvoiceOutstanding, supplierNetPayable),
    );

    if (!hasPositivePreciseAmount(targetOutstanding)) {
      throw new Error('لا يوجد صافي مستحق للمورد بعد احتساب الرصيد الدائن');
    }

    let accountingAmount = 0;

    let roundingAdjustment = 0;

    if (settleFullBalance) {
      const settlement = resolveWholeMoneySettlement(
        cashAmount,
        targetOutstanding,
      );

      const zeroCashSettlement =
        cashAmount === 0 && roundMoney(targetOutstanding) === 0;

      if (!settlement.isFullSettlement && !zeroCashSettlement) {
        throw new Error(
          `لتسوية كامل الرصيد يجب أن يكون المبلغ النقدي ${roundMoney(
            targetOutstanding,
          )} ج.م`,
        );
      }

      accountingAmount = targetOutstanding;

      roundingAdjustment = preciseSubtract(cashAmount, accountingAmount);
    } else {
      if (exceedsPreciseAmount(cashAmount, targetOutstanding)) {
        throw new Error(
          `مبلغ الدفعة المعدل أكبر من المديونية المتاحة وهي ${truncateForDisplay(
            targetOutstanding,
          )} ج.م`,
        );
      }

      accountingAmount = preservePrecision(cashAmount);
    }

    if (!hasPositivePreciseAmount(accountingAmount)) {
      throw new Error('قيمة التسوية المحاسبية غير صحيحة');
    }

    /*
     * إنشاء Batch جديد بدل تعديل
     * القديم حفاظًا على Audit Trail.
     */
    const newBatchResult = db
      .prepare(
        `
            INSERT INTO supplier_payment_batches (
              supplier_id,

              purchase_id,

              amount,

              cash_amount,

              rounding_adjustment,

              settle_full_balance,

              payment_method,

              notes,

              created_by,

              business_date,

              shift_id,

              created_at
            )

            VALUES (
              ?, ?,
              ?, ?, ?, ?,
              ?, ?, ?, ?, ?, ?
            )
            `,
      )
      .run(
        supplierId,

        batch.purchase_id ?? null,

        accountingAmount,

        cashAmount,

        roundingAdjustment,

        settleFullBalance ? 1 : 0,

        newPaymentMethod,

        newNotes,

        batch.created_by ?? null,

        correctionBusinessDate,

        openShift?.id ?? null,

        batch.created_at,
      );

    const newBatchId = Number(newBatchResult.lastInsertRowid);

    /*
     * القديمة أصبحت مستبدلة.
     */
    db.prepare(
      `
        UPDATE supplier_payment_batches

        SET
          cancelled_at =
            CURRENT_TIMESTAMP,

          cancelled_by = ?,

          cancelled_shift_id = ?,

          cancel_reason =
            'تم تعديل دفعة المورد',

          replacement_batch_id = ?

        WHERE id = ?
        `,
    ).run(
      actorId,

      openShift?.id ?? null,

      newBatchId,

      batchId,
    );

    /*
     * نعكس الكاش الحقيقي
     * للدفعة القديمة فقط.
     */
    if (oldCashAmount > 0) {
      createCashMovement({
        type: 'supplier_payment',

        direction: 'in',

        amount: oldCashAmount,

        payment_method: oldPaymentMethod,

        reference_id: batchId,

        reference_type: 'supplier_payment_update_reverse',

        notes: `عكس دفعة مورد قديمة بسبب التعديل #${batchId}`,

        created_by: actorId,

        business_date: correctionBusinessDate,

        shift_id: openShift?.id ?? null,
      });
    }

    const insertPayment = db.prepare(
      `
          INSERT INTO supplier_payments (
            supplier_id,

            purchase_id,

            batch_id,

            amount,

            payment_method,

            notes
          )

          VALUES (
            ?, ?, ?, ?, ?, ?
          )
          `,
    );

    const updatePurchase = db.prepare(
      `
          UPDATE purchase_invoices

          SET
            paid_amount = ?,

            remaining_amount = ?,

            payment_status = ?

          WHERE id = ?
          `,
    );

    let remainingPayment = accountingAmount;

    let totalPaid = 0;

    const newAllocations: Array<{
      purchase_id: number;

      amount: number;
    }> = [];

    for (const purchase of targetPurchases) {
      if (!hasPositivePreciseAmount(remainingPayment)) {
        break;
      }

      const purchaseRemaining = normalizePreciseZero(
        Number(purchase.remaining_amount || 0),
      );

      if (!hasPositivePreciseAmount(purchaseRemaining)) {
        continue;
      }

      const payNow = normalizePreciseZero(
        Math.min(remainingPayment, purchaseRemaining),
      );

      if (!hasPositivePreciseAmount(payNow)) {
        continue;
      }

      const newPaid = normalizePreciseZero(
        preciseAdd(Number(purchase.paid_amount || 0), payNow),
      );

      const newRemaining = normalizePreciseZero(
        Math.max(0, preciseSubtract(purchaseRemaining, payNow)),
      );

      const newStatus = normalizePaymentStatus(
        Number(purchase.total_amount || 0),

        newPaid,

        newRemaining,
      );

      updatePurchase.run(
        newPaid,

        newRemaining,

        newStatus,

        Number(purchase.id),
      );

      insertPayment.run(
        supplierId,

        Number(purchase.id),

        newBatchId,

        payNow,

        newPaymentMethod,

        newNotes ||
          (specificPurchaseId
            ? `دفعة مورد معدلة على فاتورة شراء رقم ${purchase.id}`
            : `دفعة مورد معدلة موزعة على فاتورة شراء رقم ${purchase.id}`),
      );

      totalPaid = preciseAdd(totalPaid, payNow);

      remainingPayment = normalizePreciseZero(
        preciseSubtract(remainingPayment, payNow),
      );

      newAllocations.push({
        purchase_id: Number(purchase.id),

        amount: payNow,
      });
    }

    if (hasPositivePreciseAmount(remainingPayment)) {
      throw new Error('تعذر توزيع كامل مبلغ الدفعة المعدلة');
    }

    if (!samePreciseAmount(totalPaid, accountingAmount)) {
      throw new Error('قيمة توزيعات دفعة المورد المعدلة غير متطابقة');
    }

    const supplierBalance = rebuildSupplierBalance(db, supplierId);

    db.prepare(
      `
        UPDATE suppliers

        SET
          balance = ?,

          updated_at =
            CURRENT_TIMESTAMP

        WHERE id = ?
        `,
    ).run(
      supplierBalance,

      supplierId,
    );

    /*
     * تسجيل الكاش الجديد
     * الفعلي فقط.
     */
    if (cashAmount > 0) {
      createCashMovement({
        type: 'supplier_payment',

        direction: 'out',

        amount: cashAmount,

        payment_method: newPaymentMethod,

        reference_id: newBatchId,

        reference_type: 'supplier_payment',

        notes: newNotes || 'دفعة مورد معدلة',

        created_by: actorId,

        business_date: correctionBusinessDate,

        shift_id: openShift?.id ?? null,
      });
    }

    applyTransferFeeCorrection(feePlan, {
      newSourceId: newBatchId,
      supplierId,
      actorId,
      businessDate: correctionBusinessDate,
      shiftId: openShift?.id ?? null,
    });

    return {
      success: true,

      replaced_batch_id: batchId,

      batch_id: newBatchId,

      supplier_id: supplierId,

      /*
       * قيم محاسبية.
       */
      old_amount: oldAccountingAmount,

      new_amount: totalPaid,

      /*
       * الكاش الحقيقي.
       */
      old_cash_amount: oldCashAmount,

      new_cash_amount: cashAmount,

      old_transfer_fee: feePlan.previousAmount,

      new_transfer_fee: feePlan.fee,

      new_rounding_adjustment: roundingAdjustment,

      settle_full_balance: settleFullBalance,

      remaining_supplier_balance: supplierBalance,

      payment_method: newPaymentMethod,

      allocations: newAllocations,

      shift_id: openShift?.id ?? null,
      reapplied_supplier_credit: reappliedSupplierCredit,
    };
  });

  return tx();
}

export function getSupplierStatement(
  supplierId: number,
  actorId?: number | null,
) {
  const db = getDb();
  const id = Number(supplierId);

  if (!id) {
    throw new Error('Supplier ID is required');
  }

  const supplier = db
    .prepare(
      `
      SELECT *

      FROM suppliers

      WHERE id = ?

      LIMIT 1
      `,
    )
    .get(id) as any;

  if (!supplier) {
    throw new Error('المورد غير موجود');
  }

  const purchases = db
    .prepare(
      `
    SELECT
      pi.*,

      CASE
        WHEN
          IFNULL(
            pi.status,
            'active'
          ) = 'opening_balance'

          AND EXISTS (
            SELECT 1

            FROM purchase_returns pr

            WHERE
              pr.purchase_id = pi.id

              AND pr.cancelled_at
                IS NULL

              AND IFNULL(
                pr.credit_amount,
                0
              ) > ${PRECISE_MONEY_EPSILON}

              AND NOT EXISTS (
                SELECT 1

                FROM purchase_return_items pri

                WHERE
                  pri.return_id = pr.id
              )
          )

        THEN 1

        ELSE 0
      END AS is_opening_credit_source

    FROM purchase_invoices pi

    WHERE
      pi.supplier_id = ?

    AND (
      IFNULL(pi.status, 'active') != 'cancelled'
      OR pi.payment_method = 'opening_balance'
    )

    ORDER BY
      pi.created_at DESC,
      pi.id DESC
    `,
    )
    .all(id) as any[];

  const payments = db
    .prepare(
      `
      SELECT
        sp.*,

        b.purchase_id
          AS batch_purchase_id,

        b.amount
          AS batch_amount,

        b.cash_amount
          AS batch_cash_amount,

        b.rounding_adjustment
          AS batch_rounding_adjustment,

        b.settle_full_balance
          AS batch_settle_full_balance,

        b.payment_method
          AS batch_payment_method,

        b.notes
          AS batch_notes,

        b.created_by
          AS batch_created_by,

        b.created_at
          AS batch_created_at,

        b.cancelled_at
          AS batch_cancelled_at,

        b.cancelled_by
          AS batch_cancelled_by,

        b.cancel_reason
          AS batch_cancel_reason,

        b.replacement_batch_id,

        CASE
          WHEN b.id IS NULL
          THEN 0

          WHEN b.created_by = ?

            AND datetime(
              b.created_at
            )
            BETWEEN datetime(
              'now',
              '-24 hours'
            )
            AND datetime('now')

          THEN 0

          ELSE 1
        END
          AS batch_requires_admin_password,

        CASE
          WHEN b.id IS NOT NULL
            AND b.cancelled_at IS NULL

            AND NOT EXISTS (
              SELECT 1

              FROM supplier_payments newer

              LEFT JOIN
                supplier_payment_batches
                newer_batch
                ON newer_batch.id =
                   newer.batch_id

              WHERE newer.supplier_id =
                    sp.supplier_id

                AND newer.id > (
                  SELECT IFNULL(
                    MAX(current_sp.id),
                    0
                  )

                  FROM supplier_payments
                    current_sp

                  WHERE
                    current_sp.batch_id =
                    b.id
                )

                AND (
                  newer.batch_id IS NULL

                  OR
                  newer_batch.cancelled_at
                    IS NULL
                )
            )

            AND NOT EXISTS (
              SELECT 1

              FROM purchase_returns newer_return

              WHERE newer_return.purchase_id IN (
                SELECT current_payment.purchase_id

                FROM supplier_payments current_payment

                WHERE current_payment.batch_id = b.id
              )

                AND datetime(newer_return.created_at) >=
                    datetime(b.created_at)
            )

          THEN 1

          ELSE 0
        END
          AS batch_is_latest_mutable

      FROM supplier_payments sp

      LEFT JOIN
        supplier_payment_batches b
        ON b.id = sp.batch_id

      LEFT JOIN
        purchase_invoices pi
        ON pi.id = sp.purchase_id

      WHERE sp.supplier_id = ?

        AND (
          sp.purchase_id IS NULL

          OR IFNULL(
            pi.status,
            'active'
          ) != 'cancelled'
        )

      ORDER BY
        sp.created_at DESC,
        sp.id DESC
      `,
    )
    .all(Number(actorId || 0), id) as any[];

  const returns = db
    .prepare(
      `
      SELECT
        pr.*,

        IFNULL(
          pi.status,
          'active'
        ) AS purchase_status

      FROM purchase_returns pr

      JOIN purchase_invoices pi
        ON pi.id = pr.purchase_id

      WHERE pr.supplier_id = ?

      ORDER BY
        pr.created_at DESC,
        pr.id DESC
      `,
    )
    .all(id) as any[];

  const accountCredits = db
    .prepare(
      `
    SELECT
      c.*,
      creator.name AS created_by_name
    FROM supplier_account_credits c
    LEFT JOIN users creator ON creator.id = c.created_by
    WHERE c.supplier_id = ?
    ORDER BY created_at DESC, id DESC
  `,
    )
    .all(id) as Array<{
    id: number;
    source_type: string;
    payment_method: string | null;
    amount: number;
    notes: string | null;
    created_at: string;
    created_by_name: string | null;
    cancelled_at: string | null;
  }>;

  const accountCreditEntries = accountCredits.map((item) => ({
    id: `supplier-account-credit-${item.id}`,
    type: 'supplier_account_credit',
    account_credit_id: item.id,
    transfer_fee: getLinkedTransferFee('advance', item.id) ?? null,
    source_type: item.source_type,
    source_amount: item.amount,
    purchase_id: null,
    title:
      item.source_type === 'opening_credit'
        ? 'رصيد افتتاحي لصالحنا'
        : item.source_type === 'advance_payment'
          ? 'دفعة مقدمة للمورد'
          : 'رصيد ناتج عن زيادة الدفع',
    debit: 0,
    credit: item.cancelled_at ? 0 : item.amount,
    payment_method: item.payment_method ?? null,
    notes: item.notes,
    cancelled_at: item.cancelled_at,
    created_at: item.created_at,
    created_by_name: item.created_by_name,
  }));

  const batchPayments = new Map<number, any[]>();

  const standalonePayments: any[] = [];

  for (const payment of payments) {
    const batchId = Number(payment.batch_id || 0);

    if (!batchId) {
      standalonePayments.push(payment);

      continue;
    }

    const current = batchPayments.get(batchId) || [];

    current.push(payment);

    batchPayments.set(batchId, current);
  }

  const batchPaymentEntries = Array.from(batchPayments.entries()).map(
    ([batchId, rows]) => {
      const first = rows[0];

      const cancelled = Boolean(first.batch_cancelled_at);

      const replaced = Boolean(first.replacement_batch_id);

      const batchPurchaseId = Number(first.batch_purchase_id || 0);

      const allocations = rows.map((row) => ({
        purchase_id: Number(row.purchase_id),

        amount: preservePrecision(row.amount),
      }));

      const totalAmount =
        first.batch_amount != null
          ? preservePrecision(Number(first.batch_amount))
          : preciseSum(allocations.map((item) => item.amount));

      const cashAmount = preservePrecision(
        Number(first.batch_cash_amount ?? totalAmount),
      );

      const roundingAdjustment =
        first.batch_rounding_adjustment != null
          ? preservePrecision(Number(first.batch_rounding_adjustment))
          : preciseSubtract(cashAmount, totalAmount);

      const allocationsText = allocations
        .map((item) => `#${item.purchase_id}: ${item.amount} ج.م`)
        .join('، ');

      return {
        id: `payment-batch-${batchId}`,

        type: 'payment',

        title: replaced
          ? 'دفعة مورد - تم تعديلها'
          : cancelled
            ? 'دفعة مورد - ملغاة'
            : batchPurchaseId
              ? `دفعة مورد على فاتورة #${batchPurchaseId}`
              : 'دفعة مورد',

        debit: 0,

        credit: cancelled ? 0 : totalAmount,
        /*
         * credit =
         * مقدار الدين المحاسبي المسدد.
         */
        cash_amount: cashAmount,
        transfer_fee: getSupplierTransferFee(batchId) ?? null,

        rounding_adjustment: roundingAdjustment,

        settle_full_balance: Boolean(first.batch_settle_full_balance),
        purchase_id: batchPurchaseId || null,

        batch_id: batchId,

        batch_created_by:
          first.batch_created_by == null
            ? null
            : Number(first.batch_created_by),

        requires_admin_password: Boolean(first.batch_requires_admin_password),

        is_latest_mutable_batch: Boolean(first.batch_is_latest_mutable),

        replacement_batch_id: first.replacement_batch_id ?? null,

        allocations,

        allocations_text: allocationsText,

        payment_method: first.batch_payment_method || first.payment_method,

        notes: cancelled
          ? first.batch_cancel_reason || 'دفعة ملغاة'
          : first.batch_notes || first.notes,

        cancelled_at: first.batch_cancelled_at ?? null,

        created_at: first.batch_created_at || first.created_at,
      };
    },
  );

  const standalonePaymentEntries = standalonePayments.map((payment) => {
    const initialPayment = String(payment.notes || '').startsWith(
      'دفعة عند إنشاء فاتورة شراء رقم ',
    );

    return {
      id: `payment-${payment.id}`,

      type: 'payment',

      title: initialPayment
        ? payment.purchase_id
          ? `دفعة وقت إنشاء فاتورة #${payment.purchase_id}`
          : 'دفعة وقت إنشاء فاتورة'
        : payment.purchase_id
          ? `دفعة على فاتورة #${payment.purchase_id}`
          : 'دفعة مورد',

      debit: 0,

      credit: Number(payment.amount || 0),

      purchase_id: payment.purchase_id,

      batch_id: null,

      payment_method: payment.payment_method,

      notes: payment.notes,

      cancelled_at: null,

      created_at: payment.created_at,
    };
  });

  const paymentEntries = [...batchPaymentEntries, ...standalonePaymentEntries];

  const creditUsageRows = db
    .prepare(
      `
    SELECT
      'return' AS source_kind,
      a.id,
      a.purchase_id,
      a.amount,
      a.created_at,
      a.cancelled_at,
      'purchase_return' AS source_type,
      a.return_id AS source_id
    FROM supplier_credit_allocations a
    WHERE a.supplier_id = ?

    UNION ALL

    SELECT
      'account' AS source_kind,
      a.id,
      a.purchase_id,
      a.amount,
      a.created_at,
      a.cancelled_at,
      c.source_type,
      COALESCE(c.source_id, c.id) AS source_id
    FROM supplier_account_credit_allocations a
    JOIN supplier_account_credits c
      ON c.id = a.credit_id
    WHERE c.supplier_id = ?
  `,
    )
    .all(id, id) as Array<{
    source_kind: string;
    id: number;
    purchase_id: number;
    amount: number;
    created_at: string | null;
    cancelled_at: string | null;
    source_type: string;
    source_id: number;
  }>;

  const creditUsageEntries = creditUsageRows.map((usage) => {
    const sourceLabel =
      usage.source_type === 'opening_credit'
        ? 'رصيد افتتاحي'
        : usage.source_type === 'advance_payment'
          ? 'دفعة مقدمة'
          : usage.source_type === 'purchase_overpayment'
            ? 'زيادة دفع فاتورة'
            : usage.source_type === 'payment_overpayment'
              ? 'زيادة دفعة مورد'
              : 'مرتجع شراء';

    return {
      id: `supplier-credit-use-${usage.source_kind}-${usage.id}`,
      type: 'supplier_credit_usage',
      title: usage.cancelled_at
        ? `تسوية رصيد معكوسة - فاتورة #${usage.purchase_id}`
        : `استخدام رصيد دائن في فاتورة #${usage.purchase_id}`,
      debit: 0,
      credit: 0,
      purchase_id: usage.purchase_id,
      applied_amount: usage.amount,
      payment_method: null,
      notes: `القيمة: ${usage.amount} ج.م - المصدر: ${sourceLabel} #${usage.source_id}`,
      cancelled_at: usage.cancelled_at,
      created_at: String(usage.created_at ?? ''),
    };
  });

  const correctionRows = db
    .prepare(
      `
    SELECT
      al.id,
      al.action,
      al.details,
      al.created_at,
      COALESCE(u.name, u.username, 'غير محدد') AS actor_name
    FROM activity_logs al
    LEFT JOIN users u ON u.id = al.user_id
    WHERE al.action IN (
      'supplier_opening_balance_created',
      'supplier_opening_balance_updated',
      'supplier_opening_balance_cancelled',
      'supplier_advance_created',
      'supplier_advance_updated',
      'supplier_advance_cancelled'
    )
    AND (
      (
        al.entity = 'suppliers'
        AND al.entity_id = ?
        AND al.action = 'supplier_opening_balance_created'
      )
      OR (
        al.entity = 'purchase_invoices'
        AND al.entity_id IN (
          SELECT id FROM purchase_invoices
          WHERE supplier_id = ?
            AND payment_method = 'opening_balance'
        )
      )
      OR (
        al.entity = 'supplier_account_credits'
        AND al.entity_id IN (
          SELECT id FROM supplier_account_credits
          WHERE supplier_id = ?
        )
      )
    )
    ORDER BY al.id DESC
  `,
    )
    .all(id, id, id) as Array<{
    id: number;
    action: string;
    details: string | null;
    created_at: string;
    actor_name: string;
  }>;

  const correctionEntries = correctionRows.map((row) => {
    let info: Record<string, unknown> = {};

    try {
      const parsed = JSON.parse(row.details || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        info = parsed as Record<string, unknown>;
      }
    } catch {
      // Legacy audit details may not be JSON.
    }

    const actionTitles: Record<string, string> = {
      supplier_opening_balance_created: 'تسجيل رصيد افتتاحي',
      supplier_opening_balance_updated: 'تعديل رصيد افتتاحي',
      supplier_opening_balance_cancelled: 'إلغاء رصيد افتتاحي',
      supplier_advance_created: 'تسجيل دفعة مقدمة',
      supplier_advance_updated: 'تصحيح دفعة مقدمة',
      supplier_advance_cancelled: 'إلغاء دفعة مقدمة',
    };

    const oldAmount = info.old_amount ?? info.cancelled_amount;
    const newAmount = info.new_amount ?? info.amount;

    const details = [
      `بواسطة: ${row.actor_name}`,
      oldAmount != null ? `القيمة السابقة: ${oldAmount} ج.م` : null,
      newAmount != null ? `القيمة الجديدة: ${newAmount} ج.م` : null,
      info.reason ? `السبب: ${String(info.reason)}` : null,
    ].filter(Boolean);

    return {
      id: `supplier-correction-audit-${row.id}`,
      type: 'supplier_correction_audit',
      title: actionTitles[row.action] || 'تصحيح مالي للمورد',
      debit: 0,
      credit: 0,
      purchase_id: null,
      payment_method: null,
      notes: details.join(' — '),
      created_at: row.created_at,
    };
  });

  const entries = [
    ...correctionEntries,
    ...creditUsageEntries,
    ...accountCreditEntries,
    ...purchases
      .filter(
        (purchase) => Number(purchase.is_opening_credit_source || 0) !== 1,
      )
      .map((purchase) => ({
        id: `purchase-${purchase.id}`,

        type: 'purchase',

        opening_balance_id:
          purchase.payment_method === 'opening_balance'
            ? Number(purchase.id)
            : null,

        opening_balance_direction:
          purchase.payment_method === 'opening_balance' ? 'payable' : null,

        opening_original_amount:
          purchase.payment_method === 'opening_balance'
            ? Number(purchase.total_amount)
            : null,

        cancelled_at:
          purchase.payment_method === 'opening_balance'
            ? (purchase.cancelled_at ?? null)
            : null,

        title:
          purchase.payment_method === 'opening_balance'
            ? purchase.status === 'cancelled'
              ? `رصيد افتتاحي مستحق #${purchase.id} - ملغي`
              : `رصيد افتتاحي مستحق #${purchase.id}`
            : `فاتورة شراء #${purchase.id}`,

        debit:
          purchase.payment_method === 'opening_balance' &&
          purchase.status === 'cancelled'
            ? 0
            : Number(purchase.total_amount || 0),

        credit: 0,

        purchase_id: purchase.id,

        payment_status: purchase.payment_status,
        due_date: purchase.due_date ?? null,
        notes: purchase.notes,

        created_at: purchase.created_at,
      })),

    ...returns.map((purchaseReturn) => {
      const cancelled = Boolean(purchaseReturn.cancelled_at);

      const replaced = Boolean(purchaseReturn.replacement_return_id);
      const openingSupplierCredit =
        purchaseReturn.purchase_status === 'opening_balance';

      const supplierAccountCredit = preciseAdd(
        Number(purchaseReturn.debt_reduction_amount || 0),
        Number(purchaseReturn.credit_amount || 0),
      );

      return {
        id: `purchase-return-${purchaseReturn.id}`,

        type: openingSupplierCredit
          ? 'opening_supplier_credit'
          : 'purchase_return',

        title: openingSupplierCredit
          ? 'رصيد دائن افتتاحي للمورد'
          : replaced
            ? `مرتجع شراء #${purchaseReturn.id} - تم تعديله`
            : cancelled
              ? `مرتجع شراء #${purchaseReturn.id} - ملغي`
              : `مرتجع شراء #${purchaseReturn.id} على فاتورة #${purchaseReturn.purchase_id}`,

        debit: 0,

        credit: cancelled ? 0 : supplierAccountCredit,

        purchase_id: purchaseReturn.purchase_id,

        return_id: purchaseReturn.id,
        cash_amount: cancelled
          ? 0
          : preservePrecision(Number(purchaseReturn.cash_refund_amount || 0)),

        rounding_adjustment: cancelled
          ? 0
          : preservePrecision(Number(purchaseReturn.rounding_adjustment || 0)),

        settle_cash_refund: Boolean(purchaseReturn.settle_cash_refund),

        payment_method: purchaseReturn.refund_payment_method || null,
        replacement_return_id: purchaseReturn.replacement_return_id ?? null,

        cancelled_at: purchaseReturn.cancelled_at ?? null,

        notes: cancelled
          ? purchaseReturn.cancel_reason ||
            purchaseReturn.notes ||
            'مرتجع شراء ملغي'
          : purchaseReturn.notes,

        created_at: purchaseReturn.created_at,
      };
    }),

    ...paymentEntries,
  ].sort((a, b) => {
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });

  const totalPaid = preciseSum(
    payments
      .filter((payment) => !(payment.batch_id && payment.batch_cancelled_at))
      .map((payment) => Number(payment.amount || 0)),
  );

  const aging = getSupplierAgingSummary(id);

  const due = getSupplierDueSummary(id);

  return {
    supplier,
    purchases,
    payments,
    returns,
    entries,
    account_credits: accountCredits,
    financial_traces: getSupplierFinancialTraces(id),
    summary: {
      total_purchased: Number(supplier.total_purchased || 0),

      total_paid: totalPaid,

      total_returns: preciseSum(
        returns
          .filter(
            (purchaseReturn) =>
              !purchaseReturn.cancelled_at &&
              purchaseReturn.purchase_status !== 'opening_balance',
          )
          .map((purchaseReturn) => Number(purchaseReturn.total_amount || 0)),
      ),

      balance: Number(supplier.balance || 0),

      open_purchases: purchases.filter(
        (purchase) => Number(purchase.remaining_amount || 0) > 0,
      ).length,

      aging,
      due,
    },
  };
}
