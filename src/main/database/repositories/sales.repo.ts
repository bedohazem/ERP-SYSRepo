import {
  assertEnabledPaymentMethod,
  assertPaymentMethodChange,
} from './payment-method-settings.repo';
import { isRegisteredCustomFinancialAccount } from './financial-accounts.repo';
import { getDb } from '../db';
import { discountPercent } from '../../../shared/sales-discount-limit';
import {
  appendOperationDateFilters,
  operationAccountingDateSql,
  type OperationDateBasis,
} from '../operation-date-sql';
import { createCashMovement, resolveCashAccount } from './cash.repo';
import { calculateActivePromotionsForSale } from './promotions.repo';
import {
  calculateSaleEarnedPoints,
  getSaleCurrentState,
} from './sales-current-state.repo';
import {
  getAttributableOpenCashShift,
  getCashShiftById,
  getOpenCashShift,
  resolveFinancialOperationShift,
} from './cash-shifts.repo';
import {
  issueStockAtAverageCost,
  issueStockForCostReversal,
  receiveStockAtCost,
} from '../inventory-cost';
import { roundCost, roundMoney, preciseSum } from '../../../shared/money';
import { isCashAccountKey } from '../../../shared/cash-accounts';
import { resolveFinancialBusinessDate } from '../financial-business-date';
import {
  getCustomerRefundFee,
  recordCustomerRefundFee,
  refundCustomerRefundFee,
  resolveCustomerRefundFee,
} from './customer-refund-fees.repo';
import { getOrCreateSalespersonForUser } from './salespeople.repo';
import {
  assertDiscountLimit,
  getUnitPriceReduction,
} from './sales-discount-limit.repo';
import { getRetainedOriginalNormalDiscount } from './sales-normal-discount.repo';

function splitCostValueAcrossWholeUnits(
  totalCostInput: number,
  quantityInput: number,
) {
  const totalCost = roundCost(totalCostInput);
  const quantity = Number(quantityInput);

  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new Error('عدد وحدات التكلفة غير صحيح');
  }

  const totalCents = Math.round(totalCost * 100);

  const baseCents = Math.floor(totalCents / quantity);

  const remainderCents = totalCents - baseCents * quantity;

  return Array.from(
    {
      length: quantity,
    },
    (_, index) => (baseCents + (index < remainderCents ? 1 : 0)) / 100,
  );
}

function buildRegularExchangeGroupId(saleItemId: number, unitIndex: number) {
  return `regular:${saleItemId}:${unitIndex}`;
}

export function ensureRegularSaleUnits(
  db: ReturnType<typeof getDb>,
  saleId: number,
) {
  const apply = () => {
    const items = db
      .prepare(
        `
        SELECT
          si.*,

          IFNULL(
            (
              SELECT
                SUM(sri.quantity)

              FROM sale_returns sr

              JOIN sale_return_items sri
                ON sri.return_id =
                  sr.id

              WHERE
                sr.original_sale_id =
                  si.sale_id

                AND sr.cancelled_at
                  IS NULL

                AND
                  sri.original_sale_item_id
                  = si.id
            ),
            0
          ) AS returned_quantity

        FROM sale_items si

        WHERE
          si.sale_id = ?

          AND
            si.promotion_group_id
            IS NULL

        ORDER BY si.id ASC
        `,
      )
      .all(saleId) as any[];

    const getExistingCount = db.prepare(
      `
        SELECT
          COUNT(*) AS count

        FROM sale_promotion_units

        WHERE
          sale_id = ?

          AND
            original_sale_item_id = ?

          AND
            promotion_group_id
            LIKE 'regular:%'
        `,
    );

    const insertUnit = db.prepare(
      `
        INSERT INTO sale_promotion_units (
          sale_id,
          original_sale_item_id,
          promotion_group_id,

          original_variant_id,
          current_variant_id,

          original_unit_price,
          current_unit_price,
          original_list_unit_price,
          current_list_unit_price,
          original_unit_cost,
          current_unit_cost,
          original_cost_value,
          current_cost_value,
          original_is_gift,
          current_is_gift,

          is_returned
        )

        VALUES (
          ?, ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          0, 0,
          ?
        )
        `,
    );

    for (const item of items) {
      const quantity = Number(item.quantity || 0);

      /*
       * الاستبدال هنا Piece-based.
       * أي كمية كسرية تفضل على مسار
       * المرتجع التقليدي ولا ننشئ لها Units.
       */
      if (quantity <= 0 || !Number.isInteger(quantity)) {
        continue;
      }

      const itemCostValue = roundCost(
        Number(item.cost_value ?? Number(item.unit_cost || 0) * quantity),
      );

      const unitCostValues = splitCostValueAcrossWholeUnits(
        itemCostValue,
        quantity,
      );

      const existing = getExistingCount.get(saleId, Number(item.id)) as {
        count: number;
      };

      const existingCount = Number(existing?.count || 0);

      if (existingCount > 0) {
        if (existingCount !== quantity) {
          throw new Error('بيانات وحدات الفاتورة غير مكتملة');
        }

        continue;
      }

      const returnedQuantity = Math.min(
        quantity,
        Math.max(0, Math.floor(Number(item.returned_quantity || 0))),
      );

      for (let index = 0; index < quantity; index += 1) {
        insertUnit.run(
          saleId,

          Number(item.id),

          buildRegularExchangeGroupId(Number(item.id), index + 1),

          Number(item.variant_id),
          Number(item.variant_id),

          Number(item.unit_price || 0),

          Number(item.unit_price || 0),
          Math.max(
            Number(item.unit_price || 0),
            Number(item.list_unit_price ?? item.unit_price ?? 0),
          ),

          Math.max(
            Number(item.unit_price || 0),
            Number(item.list_unit_price ?? item.unit_price ?? 0),
          ),
          Number(item.unit_cost || 0),

          Number(item.unit_cost || 0),
          unitCostValues[index],

          unitCostValues[index],
          index < returnedQuantity ? 1 : 0,
        );
      }
    }
  };

  if (db.inTransaction) {
    apply();
    return;
  }

  db.transaction(apply)();
}

export type CreateSaleLineInput = {
  variant_id: number;
  product_name: string;
  barcode: string;
  size: string;
  color: string;
  quantity: number;
  unit_price: number;
  list_unit_price?: number;
  is_gift?: boolean;
  promotion_group_id?: string | null;
};

type CreateSaleInput = {
  user_id: number;
  salesperson_id?: number | null;
  customer_id?: number | null;
  business_date?: string | null;
  promotion_id?: number | null;
  promotion_ids?: number[];
  sub_total: number;
  discount_value: number;
  grand_total: number;
  change_amount: number;
  payment_method: string;
  payments?: Array<{
    payment_method: string;
    amount: number;
  }>;
  notes?: string | null;

  loyalty_points_redeemed?: number;
  loyalty_discount_value?: number;
  paid?: number;
  remaining_amount?: number;
  payment_status?: string;
  credit_limit_override_approved_by?: number | null;
  discount_limit_override_approved_by?: number | null;
  items: Array<{
    variant_id: number;
    product_name: string;
    barcode?: string | null;
    size?: string | null;
    color?: string | null;
    quantity: number;
    unit_price: number;
    list_unit_price?: number;
  }>;
};

type SalespersonSnapshot = {
  id: number;
  name: string;
};

type CreateSaleInternalOptions = {
  forced_sale_id?: number | null;

  created_at?: string | null;

  invoice_user_id?: number | null;

  shift_id_override?: number | null;
  salesperson_snapshot?: SalespersonSnapshot | null;
  /*
   * يستخدم فقط أثناء تعديل
   * نفس الفاتورة حتى لا تتغير
   * Credit Terms التاريخية.
   */
  preserve_due_date?: boolean;

  due_date_override?: string | null;

  allowed_inactive_variant_ids?: ReadonlySet<number>;

  /** خصم وأسعار الفاتورة قبل تعديلها، سبق قبولهم وقت الحفظ الأول. */
  previous_discount_percent?: number;
  previous_unit_prices?: Map<number, number>;
};

export type UpdateSaleInvoiceInput = Omit<
  CreateSaleInput,
  'user_id' | 'business_date'
> & {
  sale_id: number;
  actor_id: number;
  reason?: string | null;
};

function getSetting(key: string, fallback: string) {
  const db = getDb();

  const row = db
    .prepare(`SELECT value FROM app_settings WHERE key = ? LIMIT 1`)
    .get(key) as { value: string } | undefined;

  return row?.value ?? fallback;
}

function getLoyaltySettingsForSale() {
  return {
    enabled: getSetting('loyalty_enabled', 'true') === 'true',

    earnAmount: Math.max(
      1,
      roundMoney(getSetting('loyalty_earn_amount', '100')),
    ),

    earnPoints: Math.max(
      1,
      Math.trunc(Number(getSetting('loyalty_earn_points', '1'))),
    ),

    pointValue: Math.max(1, roundMoney(getSetting('loyalty_point_value', '1'))),

    minRedeemPoints: Math.max(
      1,
      Math.trunc(Number(getSetting('loyalty_min_redeem_points', '1'))),
    ),
  };
}

function calculateSaleDueDate(
  db: ReturnType<typeof getDb>,
  businessDate: string,
  creditDays: number | null,
) {
  if (creditDays === null) {
    return null;
  }

  const days = Number(creditDays);

  if (!Number.isInteger(days) || days < 0) {
    throw new Error('مدة ائتمان العميل غير صحيحة');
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
    throw new Error('تعذر حساب تاريخ استحقاق فاتورة البيع');
  }

  return dueDate;
}

export type CreditLimitExceededDetails = {
  customer_id: number;

  credit_limit: number;

  current_debt: number;

  additional_debt: number;

  projected_debt: number;

  excess_amount: number;
};

export class CreditLimitExceededError extends Error {
  readonly code = 'CREDIT_LIMIT_EXCEEDED';

  readonly details: CreditLimitExceededDetails;

  constructor(details: CreditLimitExceededDetails) {
    super(
      `المديونية الجديدة ${roundMoney(
        details.projected_debt,
      )} ج.م ستتجاوز الحد الائتماني للعميل وهو ${roundMoney(
        details.credit_limit,
      )} ج.م`,
    );

    this.name = 'CreditLimitExceededError';

    this.details = details;
  }
}

function getCurrentBusinessDate(db: ReturnType<typeof getDb>) {
  const row = db
    .prepare(
      `
      SELECT erp_business_date(CURRENT_TIMESTAMP) AS business_date
      `,
    )
    .get() as {
    business_date: string;
  };

  return String(row?.business_date || '');
}

function isSalesAdmin(actorIdInput: number) {
  const actorId = Number(actorIdInput || 0);

  if (!Number.isInteger(actorId) || actorId <= 0) {
    return false;
  }

  const actor = getDb()
    .prepare(
      `
      SELECT
        role,
        is_active

      FROM users

      WHERE id = ?

      LIMIT 1
      `,
    )
    .get(actorId) as
    | {
        role: string;
        is_active: number;
      }
    | undefined;

  return actor?.role === 'admin' && Number(actor.is_active) === 1;
}

export function syncCustomerTotalSpent(customerIdInput: number) {
  const customerId = Number(customerIdInput || 0);

  if (!customerId) {
    return;
  }

  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT
        IFNULL(
          (
            SELECT SUM(s.grand_total)
            FROM sales s
            WHERE s.customer_id = ?
              AND IFNULL(s.type, 'sale') = 'sale'
              AND s.cancelled_at IS NULL
          ),
          0
        )
        -
        IFNULL(
          (
            SELECT SUM(sr.refund_amount)
            FROM sale_returns sr
            JOIN sales s
              ON s.id = sr.original_sale_id
            WHERE s.customer_id = ?
              AND sr.cancelled_at IS NULL
              AND s.cancelled_at IS NULL
              AND IFNULL(s.type, 'sale') = 'sale'
          ),
          0
        )
        +
        IFNULL(
          (
            SELECT SUM(se.difference_amount)
            FROM sale_exchanges se
            JOIN sales s
              ON s.id = se.original_sale_id
            WHERE s.customer_id = ?
              AND se.cancelled_at IS NULL
              AND s.cancelled_at IS NULL
              AND IFNULL(s.type, 'sale') = 'sale'
          ),
          0
        ) AS total_spent
      `,
    )
    .get(customerId, customerId, customerId) as
    | {
        total_spent: number;
      }
    | undefined;

  const totalSpent = Math.max(0, roundMoney(Number(row?.total_spent || 0)));

  db.prepare(
    `
    UPDATE customers
    SET
      total_spent = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
    `,
  ).run(totalSpent, customerId);
}

function resolveSaleSellerSnapshot(
  db: ReturnType<typeof getDb>,
  salespersonIdInput: number | null | undefined,
  fallbackUserIdInput: number,
): SalespersonSnapshot {
  /*
   * لو الكاشير اختار بائع
   * يدويًا نستخدم البائع المختار.
   */
  if (salespersonIdInput !== undefined && salespersonIdInput !== null) {
    const salespersonId = Number(salespersonIdInput);

    if (!Number.isInteger(salespersonId) || salespersonId <= 0) {
      throw new Error('البائع غير صحيح');
    }

    const salesperson = db
      .prepare(
        `
        SELECT
          id,
          name

        FROM salespeople

        WHERE
          id = ?

          AND is_active = 1

        LIMIT 1
        `,
      )
      .get(salespersonId) as
      | {
          id: number;
          name: string;
        }
      | undefined;

    if (!salesperson) {
      throw new Error('البائع غير موجود أو غير مفعل');
    }

    return {
      id: Number(salesperson.id),

      name: String(salesperson.name),
    };
  }

  /*
   * مفيش بائع مختار:
   * نربط الكاشير تلقائيًا
   * كسجل بائع.
   */
  const cashierSeller = getOrCreateSalespersonForUser(fallbackUserIdInput);

  return {
    id: Number(cashierSeller.id),

    name: String(cashierSeller.name),
  };
}

function createSaleInternal(
  input: CreateSaleInput,
  options: CreateSaleInternalOptions = {},
) {
  const db = getDb();

  if (!input.user_id) {
    throw new Error('User ID is required');
  }

  if (!input.items?.length) {
    throw new Error('Sale items are required');
  }

  const paymentMethod = String(input.payment_method || 'cash').trim() || 'cash';

  const requestedPayments = Array.isArray(input.payments)
    ? input.payments
        .map((payment) => ({
          payment_method:
            String(payment?.payment_method || '').trim() || 'cash',

          amount: roundMoney(Number(payment?.amount || 0)),
        }))
        .filter(
          (payment) => Number.isFinite(payment.amount) && payment.amount > 0,
        )
    : [];

  const financialShift = resolveFinancialOperationShift(
    input.user_id,

    requestedPayments.length > 0
      ? requestedPayments.map((payment) => payment.payment_method)
      : [paymentMethod],

    'لا يمكن تسجيل فاتورة بيع من درج المحل بدون شفت مفتوح',
  );

  /*
   * أي فاتورة جديدة أثناء وجود شفت مفتوح
   * تُنسب للشفت الحالي حتى لو أنشأها الأدمن
   * وكانت وسيلة الدفع لا تمس درج المحل.
   *
   * ده لا يجبر الأدمن على فتح شفت:
   * لو مفيش شفت مفتوح تظل العملية مسموحة
   * للحسابات غير النقدية كالمعتاد.
   *
   * أثناء تعديل فاتورة قديمة نحافظ على
   * ارتباطها التاريخي بالشفت كما هو.
   */
  const openShift =
    options.shift_id_override !== undefined
      ? options.shift_id_override
        ? getCashShiftById(options.shift_id_override)
        : null
      : (financialShift ?? getOpenCashShift());

  const loyalty = getLoyaltySettingsForSale();

  const requestedBusinessDate = String(input.business_date || '').trim();

  /*
   * أثناء تعديل نفس الفاتورة:
   * نحافظ على Business Date التاريخي.
   *
   * أما فاتورة جديدة:
   * لازم تمر على Clock/Shift resolver.
   */
  const businessDate =
    options.forced_sale_id && /^\d{4}-\d{2}-\d{2}$/.test(requestedBusinessDate)
      ? requestedBusinessDate
      : resolveFinancialBusinessDate(openShift?.id ?? null);
  const customerId = input.customer_id ? Number(input.customer_id) : null;
  const invoiceUserId = Number(options.invoice_user_id || input.user_id);
  const requestedRedeemPoints = Number(input.loyalty_points_redeemed || 0);

  const tx = db.transaction(() => {
    const salespersonSnapshot =
      options.salesperson_snapshot !== undefined
        ? options.salesperson_snapshot
        : resolveSaleSellerSnapshot(
            db,

            input.salesperson_id,

            Number(options.invoice_user_id ?? input.user_id),
          );
    const promotionResult = calculateActivePromotionsForSale(input.items);

    const expectedPromotionIds = Array.isArray(input.promotion_ids)
      ? Array.from(
          new Set(
            input.promotion_ids
              .map(Number)
              .filter((id) => Number.isFinite(id) && id > 0),
          ),
        ).sort((a, b) => a - b)
      : input.promotion_id
        ? [Number(input.promotion_id)]
        : [];

    const activePromotionIds = promotionResult.active_promotions
      .map((promotion: any) => Number(promotion.id))
      .sort((a: number, b: number) => a - b);

    if (
      JSON.stringify(expectedPromotionIds) !==
      JSON.stringify(activePromotionIds)
    ) {
      throw new Error('العروض الفعالة اتغيرت، افتح شاشة الدفع مرة أخرى');
    }

    /*
     * subTotal = القيمة الفعلية بعد
     * Product Price Discount.
     */
    const subTotal = roundMoney(
      input.items.reduce((total, item) => {
        const qty = Math.max(0, Number(item.quantity || 0));

        const price = Math.max(0, Number(item.unit_price || 0));

        return total + roundMoney(qty * price);
      }, 0),
    );

    /*
     * listSubTotal = إجمالي أسعار الكتالوج
     * قبل خانة "السعر بعد الخصم".
     */
    const listSubTotal = roundMoney(
      input.items.reduce((total, item) => {
        const qty = Math.max(0, Number(item.quantity || 0));

        const unitPrice = Math.max(0, Number(item.unit_price || 0));

        const listUnitPrice = Math.max(
          unitPrice,
          Number(item.list_unit_price ?? item.unit_price ?? 0),
        );

        return total + roundMoney(qty * listUnitPrice);
      }, 0),
    );

    const productDiscountValue = roundMoney(
      Math.max(0, listSubTotal - subTotal),
    );

    const promotionDiscount = roundMoney(
      Math.min(
        subTotal,

        Math.max(0, roundMoney(promotionResult.promotion_discount_value)),
      ),
    );

    const appliedPromotions = promotionResult.applied_promotions;

    const headerPromotionId =
      appliedPromotions.length === 1 ? Number(appliedPromotions[0].id) : null;

    const headerPromotionName =
      appliedPromotions.length > 0
        ? appliedPromotions
            .map((promotion: any) => String(promotion.name || ''))
            .filter(Boolean)
            .join(' + ')
        : null;

    const totalAfterPromotion = roundMoney(
      Math.max(0, subTotal - promotionDiscount),
    );

    const normalDiscount = roundMoney(
      Math.min(
        totalAfterPromotion,

        Math.max(0, roundMoney(input.discount_value)),
      ),
    );

    const totalAfterNormalDiscount = roundMoney(
      Math.max(0, totalAfterPromotion - normalDiscount),
    );

    const unitPriceReduction = getUnitPriceReduction(
      input.items,
      options.previous_unit_prices,
    );
    const discountLimitOverridden = assertDiscountLimit({
      isAdmin: isSalesAdmin(input.user_id),
      approvedBy: input.discount_limit_override_approved_by,
      base: totalAfterPromotion + unitPriceReduction,
      discount: normalDiscount + unitPriceReduction,
      previousPercent: options.previous_discount_percent,
    });

    let redeemPoints = 0;
    let loyaltyDiscountValue = 0;

    if (loyalty.enabled && customerId && requestedRedeemPoints > 0) {
      const customer = db
        .prepare(
          `
        SELECT points_balance
        FROM customers
        WHERE id = ?
        LIMIT 1
        `,
        )
        .get(customerId) as
        | {
            points_balance: number;
          }
        | undefined;

      if (!customer) {
        throw new Error('العميل غير موجود');
      }

      if (requestedRedeemPoints < loyalty.minRedeemPoints) {
        throw new Error(`أقل عدد نقاط للاستخدام هو ${loyalty.minRedeemPoints}`);
      }

      if (requestedRedeemPoints > Number(customer.points_balance || 0)) {
        throw new Error('رصيد نقاط العميل غير كافي');
      }

      const maxRedeemByTotal =
        loyalty.pointValue > 0
          ? Math.floor(totalAfterNormalDiscount / loyalty.pointValue)
          : 0;

      const cappedRedeemPoints = Math.min(
        requestedRedeemPoints,
        maxRedeemByTotal,
      );

      if (
        cappedRedeemPoints > 0 &&
        cappedRedeemPoints < loyalty.minRedeemPoints
      ) {
        throw new Error('قيمة الفاتورة لا تسمح باستخدام الحد الأدنى من النقاط');
      }

      redeemPoints = cappedRedeemPoints;

      loyaltyDiscountValue = roundMoney(redeemPoints * loyalty.pointValue);
    }

    const grandTotal = roundMoney(
      Math.max(0, totalAfterNormalDiscount - loyaltyDiscountValue),
    );

    const paymentTotals = new Map<string, number>();

    for (const payment of requestedPayments) {
      const account = resolveCashAccount(payment.payment_method);

      paymentTotals.set(
        account,
        roundMoney(
          Number(paymentTotals.get(account) || 0) + Number(payment.amount || 0),
        ),
      );
    }

    const salePayments =
      requestedPayments.length > 0
        ? Array.from(paymentTotals.entries()).map(
            ([payment_method, amount]) => ({
              payment_method,
              amount: roundMoney(amount),
            }),
          )
        : [];

    const splitPaidAmount = roundMoney(
      salePayments.reduce(
        (total, payment) => total + Number(payment.amount || 0),
        0,
      ),
    );

    if (splitPaidAmount > grandTotal + 0.01) {
      throw new Error('إجمالي مبالغ وسائل الدفع أكبر من إجمالي الفاتورة');
    }

    const paidAmount =
      requestedPayments.length > 0
        ? splitPaidAmount
        : roundMoney(
            Math.min(
              Math.max(roundMoney(input.paid ?? grandTotal), 0),

              grandTotal,
            ),
          );

    const effectivePayments =
      requestedPayments.length > 0
        ? salePayments
        : paidAmount > 0
          ? [
              {
                payment_method: resolveCashAccount(paymentMethod),
                amount: paidAmount,
              },
            ]
          : [];

    const remainingAmount = Math.max(0, roundMoney(grandTotal - paidAmount));

    const invoicePaymentMethod =
      requestedPayments.length > 0
        ? effectivePayments.length > 1
          ? 'split'
          : effectivePayments[0]?.payment_method || paymentMethod
        : paymentMethod;

    const paymentStatus =
      remainingAmount === 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid';

    if (remainingAmount > 0 && !customerId) {
      throw new Error('لا يمكن البيع آجل بدون اختيار عميل');
    }

    let customerBalanceBefore: number | null = null;

    let customerCreditLimit: number | null = null;

    let customerCreditDays: number | null = null;

    let dueDate: string | null = null;

    let creditLimitOverrideApprovedBy: number | null = null;

    if (customerId) {
      const customerCredit = db
        .prepare(
          `
          SELECT
            id,

            IFNULL(
              balance,
              0
            ) AS balance,

          credit_limit,
          credit_days

          FROM customers

          WHERE id = ?

          LIMIT 1
          `,
        )
        .get(customerId) as
        | {
            id: number;

            balance: number;

            credit_limit: number | null;

            credit_days: number | null;
          }
        | undefined;

      if (!customerCredit) {
        throw new Error('العميل غير موجود');
      }

      customerBalanceBefore = roundMoney(
        Math.max(
          0,

          Number(customerCredit.balance || 0),
        ),
      );

      customerCreditLimit =
        customerCredit.credit_limit == null
          ? null
          : roundMoney(
              Math.max(
                0,

                Number(customerCredit.credit_limit),
              ),
            );

      customerCreditDays =
        customerCredit.credit_days == null
          ? null
          : Number(customerCredit.credit_days);

      if (
        customerCreditDays !== null &&
        (!Number.isInteger(customerCreditDays) || customerCreditDays < 0)
      ) {
        throw new Error('مدة ائتمان العميل غير صحيحة');
      }

      const projectedDebt = roundMoney(customerBalanceBefore + remainingAmount);

      const creditExceeded =
        remainingAmount > 0 &&
        customerCreditLimit !== null &&
        projectedDebt > customerCreditLimit + 0.0001;

      if (creditExceeded) {
        /*
         * creditExceeded لا يمكن يكون true
         * إلا لو فيه Credit Limit فعلي.
         * نحوله هنا لـ number صريح عشان
         * TypeScript ما يفضلش شايفه nullable.
         */
        const exceededCreditLimit = Number(customerCreditLimit);

        const approvedBy = Number(input.credit_limit_override_approved_by || 0);

        if (!approvedBy) {
          throw new CreditLimitExceededError({
            customer_id: customerId,

            credit_limit: exceededCreditLimit,

            current_debt: customerBalanceBefore,

            additional_debt: remainingAmount,

            projected_debt: projectedDebt,

            excess_amount: roundMoney(projectedDebt - exceededCreditLimit),
          });
        }

        const approvingAdmin = db
          .prepare(
            `
        SELECT id

        FROM users

        WHERE
          id = ?

          AND role =
            'admin'

          AND is_active = 1

        LIMIT 1
        `,
          )
          .get(approvedBy);

        if (!approvingAdmin) {
          throw new Error('موافقة تجاوز الحد الائتماني غير صالحة');
        }

        creditLimitOverrideApprovedBy = approvedBy;
      }
    }

    if (customerId && options.preserve_due_date) {
      const preservedDueDate = String(options.due_date_override || '').trim();

      if (preservedDueDate && !/^\d{4}-\d{2}-\d{2}$/.test(preservedDueDate)) {
        throw new Error('تاريخ الاستحقاق المحفوظ غير صحيح');
      }

      dueDate = preservedDueDate || null;
    } else if (customerId && remainingAmount > 0) {
      dueDate = calculateSaleDueDate(db, businessDate, customerCreditDays);
    }

    const earnedPoints =
      loyalty.enabled && customerId
        ? Math.floor(grandTotal / loyalty.earnAmount) * loyalty.earnPoints
        : 0;

    const saleResult = db
      .prepare(
        `
        INSERT INTO sales (
          type,

          customer_id,
          user_id,

          salesperson_id,
          salesperson_name,

          business_date,
          shift_id,

          sub_total,
          list_sub_total,
          product_discount_value,
          discount_value,

          promotion_id,
          promotion_name,
          promotion_discount_value,

          grand_total,

          paid,
          remaining_amount,
          payment_status,

          change_amount,
          payment_method,

          notes,

          credit_limit_at_sale,

          customer_balance_before,

          credit_limit_override_approved_by,

          loyalty_points_earned,

          loyalty_points_redeemed,

          loyalty_discount_value
        )

        VALUES (
          'sale',

          ?, ?, ?, ?,

          ?, ?,

          ?, ?, ?, ?,

          ?, ?, ?,

          ?,

          ?, ?, ?,

          ?, ?,

          ?,

          ?,

          ?,

          ?,

          ?,

          ?,

          ?
        )
        `,
      )
      .run(
        customerId,

        input.user_id,

        salespersonSnapshot?.id ?? null,

        salespersonSnapshot?.name ?? null,

        businessDate,

        openShift?.id ?? null,

        subTotal,

        listSubTotal,

        productDiscountValue,

        normalDiscount,

        promotionDiscount > 0 ? headerPromotionId : null,

        promotionDiscount > 0 ? headerPromotionName : null,

        promotionDiscount,

        grandTotal,

        paidAmount,

        remainingAmount,

        paymentStatus,

        requestedPayments.length > 0 ? 0 : roundMoney(input.change_amount),

        invoicePaymentMethod,

        input.notes ?? null,

        customerCreditLimit,

        customerBalanceBefore,

        creditLimitOverrideApprovedBy,

        earnedPoints,

        redeemPoints,

        loyaltyDiscountValue,
      );

    let saleId = Number(saleResult.lastInsertRowid);

    const forcedSaleId = Number(options.forced_sale_id || 0);

    if (forcedSaleId > 0) {
      db.prepare(
        `
        UPDATE sales
        SET id = ?
        WHERE id = ?
        `,
      ).run(forcedSaleId, saleId);

      saleId = forcedSaleId;
    }

    db.prepare(
      `
      UPDATE sales

      SET due_date = ?

      WHERE id = ?
      `,
    ).run(dueDate, saleId);

    db.prepare(
      `
      UPDATE sales

      SET
        user_id = ?,
        created_at =
          COALESCE(
            ?,
            created_at
          )

      WHERE id = ?
      `,
    ).run(invoiceUserId, options.created_at ?? null, saleId);

    const insertSalePayment = db.prepare(
      `
      INSERT INTO sale_payments (
        sale_id,
        payment_method,
        amount
      )

      VALUES (?, ?, ?)
      `,
    );

    for (const payment of effectivePayments) {
      insertSalePayment.run(saleId, payment.payment_method, payment.amount);
    }

    db.prepare(
      `
      INSERT INTO sale_loyalty_snapshots (
        sale_id,
        enabled,
        earn_amount,
        earn_points,
        point_value,
        min_redeem_points,
        source
      )
      VALUES (?, ?, ?, ?, ?, ?, 'exact')
      `,
    ).run(
      saleId,

      loyalty.enabled ? 1 : 0,

      loyalty.earnAmount,

      loyalty.earnPoints,

      loyalty.pointValue,

      loyalty.minRedeemPoints,
    );

    const insertPromotionSnapshot = db.prepare(
      `
    INSERT INTO
      sale_promotion_snapshots (
        sale_id,
        promotion_id,
        promotion_name,
        promotion_type,
        promotion_value,
        buy_qty,
        free_qty,
        scope_type,
        category_id,
        product_ids_json
      )

    VALUES (
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?
    )
    `,
    );

    for (const promotionSnapshot of appliedPromotions) {
      const snapshotProductIds = Array.isArray(promotionSnapshot.product_ids)
        ? promotionSnapshot.product_ids
            .map(Number)
            .filter((id: number) => Number.isFinite(id) && id > 0)
        : [];

      insertPromotionSnapshot.run(
        saleId,

        Number(promotionSnapshot.id),

        String(promotionSnapshot.name || ''),

        String(promotionSnapshot.type || ''),

        Number(promotionSnapshot.value || 0),

        promotionSnapshot.buy_qty !== null &&
          promotionSnapshot.buy_qty !== undefined
          ? Number(promotionSnapshot.buy_qty)
          : null,

        promotionSnapshot.free_qty !== null &&
          promotionSnapshot.free_qty !== undefined
          ? Number(promotionSnapshot.free_qty)
          : null,

        String(promotionSnapshot.scope_type || 'all'),

        promotionSnapshot.category_id !== null &&
          promotionSnapshot.category_id !== undefined
          ? Number(promotionSnapshot.category_id)
          : null,

        JSON.stringify(snapshotProductIds),
      );
    }

    for (const payment of effectivePayments) {
      const paymentShift = resolveFinancialOperationShift(
        input.user_id,
        [payment.payment_method],
        'لا يمكن تسجيل فاتورة بيع من درج المحل بدون شفت مفتوح',
      );

      createCashMovement({
        type: 'sale',

        direction: 'in',

        amount: payment.amount,

        payment_method: payment.payment_method,

        reference_id: saleId,

        reference_type: 'sale',

        notes: `تحصيل فاتورة بيع رقم ${saleId}`,

        created_by: input.user_id,

        business_date: businessDate,

        shift_id: paymentShift?.id ?? openShift?.id ?? null,
      });
    }

    const insertItem = db.prepare(`
      INSERT INTO sale_items (
        sale_id,
        variant_id,
        product_name,
        barcode,
        size,
        color,
        quantity,
        unit_cost,
        cost_value,
        unit_price,
        list_unit_price,
        promotion_discount_value,
        line_total,
        is_gift,
        promotion_group_id
      )
      VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?
      )
    `);

    const insertPromotionUnit = db.prepare(`
      INSERT INTO sale_promotion_units (
        sale_id,
        original_sale_item_id,
        promotion_group_id,

        original_variant_id,
        current_variant_id,

        original_unit_price,
        current_unit_price,

        original_list_unit_price,
        current_list_unit_price,

        original_unit_cost,
        current_unit_cost,

        original_cost_value,
        current_cost_value,

        original_is_gift,
        current_is_gift,

        is_returned
      )
      VALUES (
        ?, ?, ?,
        ?, ?,
        ?, ?,
        ?, ?,
        ?, ?,
        ?, ?,
        ?, ?,
        0
      )
    `);

    const getCurrentStock = db.prepare(`
      SELECT IFNULL(SUM(
        CASE
          WHEN type = 'in' THEN quantity
          WHEN type = 'out' THEN -quantity
          ELSE 0
        END
      ), 0) AS stock
      FROM stock_movements
      WHERE variant_id = ?
    `);

    type BuyXGetYFragment = {
      quantity: number;
      is_gift: boolean;
      promotion_group_id: string | null;
    };

    const buyXGetYFragments = new Map<number, BuyXGetYFragment[]>();

    const buyXItemIndexes = new Set<number>();

    const addBuyXGetYFragment = (
      itemIndex: number,
      quantity: number,
      isGift: boolean,
      promotionGroupId: string | null,
    ) => {
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return;
      }

      const fragments = buyXGetYFragments.get(itemIndex) || [];

      const existing = fragments.find(
        (fragment) =>
          fragment.is_gift === isGift &&
          fragment.promotion_group_id === promotionGroupId,
      );

      if (existing) {
        existing.quantity += quantity;
      } else {
        fragments.push({
          quantity,

          is_gift: isGift,

          promotion_group_id: promotionGroupId,
        });
      }

      buyXGetYFragments.set(itemIndex, fragments);
    };

    for (const promotionCalculation of promotionResult.promotion_results) {
      const promotion = promotionCalculation.promotion;

      if (promotion?.type !== 'buy_x_get_y') {
        continue;
      }

      const promotionId = Number(promotion.id);

      const buyQty = Math.floor(Number(promotion.buy_qty || 0));

      const freeQty = Math.floor(Number(promotion.free_qty || 0));

      if (buyQty <= 0 || freeQty <= 0) {
        continue;
      }

      const eligibleIndexes = new Set<number>(
        promotionCalculation.eligible_item_indexes.map(Number),
      );

      const eligibleWholeQuantities = input.items.map((item, itemIndex) => {
        if (!eligibleIndexes.has(itemIndex)) {
          return 0;
        }

        buyXItemIndexes.add(itemIndex);

        return Math.floor(Math.max(0, Number(item.quantity || 0)));
      });

      const giftUnits: number[] = [];

      const paidUnits: number[] = [];

      input.items.forEach((_, itemIndex) => {
        const eligibleQty = Number(eligibleWholeQuantities[itemIndex] || 0);

        const giftQty = Math.min(
          eligibleQty,

          Math.max(
            0,

            Math.floor(
              Number(promotionCalculation.item_free_quantities[itemIndex] || 0),
            ),
          ),
        );

        const paidQty = eligibleQty - giftQty;

        for (let unit = 0; unit < giftQty; unit += 1) {
          giftUnits.push(itemIndex);
        }

        for (let unit = 0; unit < paidQty; unit += 1) {
          paidUnits.push(itemIndex);
        }
      });

      const bundleCount = Math.min(
        Math.floor(paidUnits.length / buyQty),

        Math.floor(giftUnits.length / freeQty),
      );

      let paidCursor = 0;
      let giftCursor = 0;

      for (let bundleIndex = 0; bundleIndex < bundleCount; bundleIndex += 1) {
        const promotionGroupId = `sale_${saleId}_promotion_${promotionId}_bundle_${
          bundleIndex + 1
        }`;

        for (let unit = 0; unit < buyQty; unit += 1) {
          const itemIndex = paidUnits[paidCursor];

          paidCursor += 1;

          addBuyXGetYFragment(itemIndex, 1, false, promotionGroupId);
        }

        for (let unit = 0; unit < freeQty; unit += 1) {
          const itemIndex = giftUnits[giftCursor];

          giftCursor += 1;

          addBuyXGetYFragment(itemIndex, 1, true, promotionGroupId);
        }
      }
    }

    const assignedQuantities = input.items.map(() => 0);

    for (const [itemIndex, fragments] of buyXGetYFragments.entries()) {
      assignedQuantities[itemIndex] = fragments.reduce(
        (total, fragment) => total + Number(fragment.quantity || 0),

        0,
      );
    }

    for (const itemIndex of buyXItemIndexes) {
      const item = input.items[itemIndex];

      const originalQty = Math.max(0, Number(item.quantity || 0));

      const standaloneQty = Math.max(
        0,

        originalQty - Number(assignedQuantities[itemIndex] || 0),
      );

      addBuyXGetYFragment(itemIndex, standaloneQty, false, null);
    }

    for (const [itemIndex, item] of input.items.entries()) {
      const qty = Number(item.quantity || 0);

      if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error(`كمية غير صحيحة للصنف ${item.product_name}`);
      }
      const rawPrice = Number(item.unit_price);

      if (!Number.isFinite(rawPrice) || rawPrice < 0) {
        throw new Error(`سعر بيع غير صحيح للصنف ${item.product_name}`);
      }

      const price = roundMoney(rawPrice);

      const rawListUnitPrice = Number(item.list_unit_price ?? item.unit_price);

      if (!Number.isFinite(rawListUnitPrice) || rawListUnitPrice < rawPrice) {
        throw new Error(`سعر ما قبل الخصم غير صحيح للصنف ${item.product_name}`);
      }

      const listUnitPrice = roundMoney(rawListUnitPrice);

      const lineTotal = roundMoney(qty * price);

      const productStatus = db
        .prepare(
          `
          SELECT
            v.is_active AS variant_active,
            p.is_active AS product_active,
            p.name AS product_name,
            v.barcode,
            v.size,
            v.color

          FROM product_variants v

          JOIN products p
            ON p.id = v.product_id

          WHERE v.id = ?

          LIMIT 1
          `,
        )
        .get(Number(item.variant_id)) as
        | {
            variant_active: number;
            product_active: number;
            product_name: string;
            barcode: string | null;
            size: string | null;
            color: string | null;
          }
        | undefined;

      if (!productStatus) {
        throw new Error(`الصنف "${item.product_name}" لم يعد موجودًا.`);
      }

      const isInactive =
        Number(productStatus.variant_active) !== 1 ||
        Number(productStatus.product_active) !== 1;

      if (
        isInactive &&
        !options.allowed_inactive_variant_ids?.has(Number(item.variant_id))
      ) {
        throw new Error(
          `الصنف "${productStatus.product_name}" غير نشط. راجع الفاتورة قبل الحفظ.`,
        );
      }

      const stockRow = getCurrentStock.get(item.variant_id) as {
        stock: number;
      };

      const availableStock = Number(stockRow?.stock || 0);

      if (qty > availableStock) {
        throw new Error(
          `المخزون غير كافي للصنف ${item.product_name}. المتاح: ${availableStock}`,
        );
      }

      const issuedCost = issueStockAtAverageCost(db, {
        variant_id: Number(item.variant_id),

        quantity: qty,

        reference_id: saleId,

        reference_type: 'sale',

        created_by: input.user_id,

        notes: `بيع فاتورة رقم ${saleId}`,
      });

      const saleUnitCost = roundCost(Number(issuedCost.unit_cost || 0));

      const saleCostValue = roundCost(Number(issuedCost.cost_value || 0));

      const itemPromotionDiscount = roundMoney(
        Math.max(0, Number(promotionResult.item_discounts[itemIndex] || 0)),
      );

      if (buyXItemIndexes.has(itemIndex)) {
        const fragments = buyXGetYFragments.get(itemIndex) || [];

        let allocatedCostQuantity = 0;

        let allocatedCostValue = 0;
        for (
          let fragmentIndex = 0;
          fragmentIndex < fragments.length;
          fragmentIndex += 1
        ) {
          const fragment = fragments[fragmentIndex];

          const fragmentQuantity = Number(fragment.quantity || 0);

          const nextAllocatedQuantity =
            allocatedCostQuantity + fragmentQuantity;

          const targetAllocatedCost =
            fragmentIndex === fragments.length - 1
              ? saleCostValue
              : roundCost((saleCostValue * nextAllocatedQuantity) / qty);

          const fragmentCostValue = roundCost(
            targetAllocatedCost - allocatedCostValue,
          );

          allocatedCostQuantity = nextAllocatedQuantity;

          allocatedCostValue = targetAllocatedCost;

          const fragmentLineTotal = roundMoney(
            Number(fragment.quantity) * price,
          );

          const itemResult = insertItem.run(
            saleId,
            item.variant_id,
            productStatus.product_name,
            productStatus.barcode,
            productStatus.size,
            productStatus.color,

            fragment.quantity,
            saleUnitCost,
            fragmentCostValue,
            price,
            listUnitPrice,
            fragment.is_gift ? fragmentLineTotal : 0,
            fragmentLineTotal,
            fragment.is_gift ? 1 : 0,
            fragment.promotion_group_id,
          );

          const saleItemId = Number(itemResult.lastInsertRowid);

          if (fragment.promotion_group_id) {
            const unitCount = Math.floor(Number(fragment.quantity || 0));

            const unitCostValues = splitCostValueAcrossWholeUnits(
              fragmentCostValue,
              unitCount,
            );

            for (let unitIndex = 0; unitIndex < unitCount; unitIndex += 1) {
              const unitCostValue = roundCost(
                Number(unitCostValues[unitIndex] || 0),
              );

              insertPromotionUnit.run(
                saleId,
                saleItemId,
                fragment.promotion_group_id,

                item.variant_id,
                item.variant_id,

                price,
                price,

                listUnitPrice,
                listUnitPrice,

                saleUnitCost,

                saleUnitCost,

                unitCostValue,

                unitCostValue,
                fragment.is_gift ? 1 : 0,

                fragment.is_gift ? 1 : 0,
              );
            }
          }
        }
      } else {
        insertItem.run(
          saleId,
          item.variant_id,
          productStatus.product_name,
          productStatus.barcode,
          productStatus.size,
          productStatus.color,

          qty,

          saleUnitCost,

          saleCostValue,

          price,

          listUnitPrice,

          itemPromotionDiscount,

          lineTotal,

          0,

          null,
        );
      }
    }

    if (customerId) {
      db.prepare(
        `
        UPDATE customers
        SET
          balance = IFNULL(balance, 0) + ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `,
      ).run(remainingAmount, customerId);

      syncCustomerTotalSpent(customerId);
    }

    if (customerId && loyalty.enabled) {
      db.prepare(
        `
    UPDATE customers
    SET
      points_balance =
        IFNULL(points_balance, 0) + ? - ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
    `,
      ).run(earnedPoints, redeemPoints, customerId);

      if (earnedPoints > 0) {
        db.prepare(
          `
      INSERT INTO loyalty_transactions (
        customer_id,
        sale_id,
        type,
        points,
        amount,
        notes
      )
      VALUES (?, ?, 'earn', ?, ?, ?)
      `,
        ).run(
          customerId,
          saleId,
          earnedPoints,
          grandTotal,
          `اكتساب نقاط من فاتورة رقم ${saleId}`,
        );
      }

      if (redeemPoints > 0) {
        db.prepare(
          `
      INSERT INTO loyalty_transactions (
        customer_id,
        sale_id,
        type,
        points,
        amount,
        notes
      )
      VALUES (?, ?, 'redeem', ?, ?, ?)
      `,
        ).run(
          customerId,
          saleId,
          -redeemPoints,
          loyaltyDiscountValue,
          `استخدام نقاط في فاتورة رقم ${saleId}`,
        );
      }
    }

    return {
      saleId,
      loyalty_points_earned: earnedPoints,
      loyalty_points_redeemed: redeemPoints,
      loyalty_discount_value: loyaltyDiscountValue,
      promotion_id: promotionDiscount > 0 ? headerPromotionId : null,

      promotion_name: promotionDiscount > 0 ? headerPromotionName : null,

      promotion_ids: appliedPromotions.map((promotion: any) =>
        Number(promotion.id),
      ),

      promotion_discount_value: promotionDiscount,
      grand_total: grandTotal,
      paid_amount: paidAmount,
      payments: effectivePayments,
      remaining_amount: remainingAmount,
      payment_status: paymentStatus,
      due_date: dueDate,
      credit_limit_at_sale: customerCreditLimit,

      customer_balance_before: customerBalanceBefore,

      credit_limit_override_approved_by: creditLimitOverrideApprovedBy,
      discount_limit_override_approved_by: discountLimitOverridden
        ? input.discount_limit_override_approved_by
        : null,
      shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}

export function createSale(input: CreateSaleInput) {
  return createSaleInternal(input);
}

export function getSaleReceipt(saleId: number) {
  const db = getDb();

  const sale = db
    .prepare(
      `
      SELECT
        s.*,

        c.name AS customer_name,
        c.phone AS customer_phone,

        u.name AS cashier_name,

        sp.user_id AS salesperson_user_id,

        COALESCE(
          NULLIF(
            TRIM(s.salesperson_name),
            ''
          ),
          sp.name
        ) AS salesperson_name
      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id
      LEFT JOIN users u ON u.id = s.user_id
      LEFT JOIN salespeople sp
       ON sp.id = s.salesperson_id
      WHERE s.id = ?
      LIMIT 1
    `,
    )
    .get(saleId);

  if (!sale) {
    throw new Error('الفاتورة غير موجودة');
  }

  const items = db
    .prepare(
      `
      SELECT
        si.id,
        si.sale_id,
        si.variant_id,
        si.product_name,
        si.barcode,
        si.size,
        si.color,
        si.quantity,
        si.unit_price,

        COALESCE(
          si.list_unit_price,
          si.unit_price
        ) AS list_unit_price,

        si.unit_cost,

        IFNULL(si.is_gift, 0)
          AS is_gift,

        si.promotion_group_id,

        IFNULL(
          si.promotion_discount_value,
          0
        ) AS promotion_discount_value,

        si.line_total,

        pv.product_id,

        p.category_id,

        c.name AS category_name,

        IFNULL(
          pv.buy_price,
          si.unit_cost
        ) AS buy_price,

        IFNULL(
          pv.min_stock,
          0
        ) AS min_stock,

        IFNULL(
          pv.is_active,
          1
        ) AS is_active,

        IFNULL(
          (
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

            WHERE
              sm.variant_id =
                si.variant_id
          ),
          0
        ) AS current_stock,

        IFNULL(
          (
            SELECT SUM(sri.quantity)

            FROM sale_returns sr

            JOIN sale_return_items sri
              ON sri.return_id = sr.id

            WHERE
              sr.original_sale_id =
                si.sale_id

              AND
                sr.cancelled_at
                IS NULL

              AND
                sri.original_sale_item_id =
                  si.id
          ),
          0
        ) AS returned_quantity

      FROM sale_items si

      LEFT JOIN product_variants pv
        ON pv.id = si.variant_id

      LEFT JOIN products p
        ON p.id = pv.product_id

      LEFT JOIN categories c
        ON c.id = p.category_id

      WHERE si.sale_id = ?

      ORDER BY si.id ASC
      `,
    )
    .all(saleId);

  const loyalty = db
    .prepare(
      `
      SELECT
        id,
        customer_id,
        sale_id,
        type,
        points,
        amount,
        notes,
        created_at
      FROM loyalty_transactions
      WHERE sale_id = ?
      ORDER BY id ASC
    `,
    )
    .all(saleId);

  const payments = db
    .prepare(
      `
      SELECT
        id,
        sale_id,
        payment_method,
        amount,
        created_at

      FROM sale_payments

      WHERE sale_id = ?
        AND payment_method <> 'split'
        AND amount > 0

      ORDER BY id ASC
      `,
    )
    .all(saleId);

  return {
    sale,
    items,
    payments,
    loyalty,
  };
}

export function getSaleAuditTrail(saleIdInput: number) {
  const db = getDb();

  const saleId = Number(saleIdInput || 0);

  if (!Number.isInteger(saleId) || saleId <= 0) {
    throw new Error('رقم فاتورة البيع غير صحيح');
  }

  const saleExists = db
    .prepare(
      `
      SELECT id
      FROM sales
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(saleId);

  if (!saleExists) {
    throw new Error('فاتورة البيع غير موجودة');
  }

  const rows = db
    .prepare(
      `
      SELECT
        al.id,
        al.action,
        al.entity_id,
        al.details,
        al.created_at,

        u.name AS user_name,
        u.username,

        approver.name AS approved_by_name,
        approver.username AS approved_by_username

      FROM activity_logs al

      LEFT JOIN users u
        ON u.id = al.user_id

      LEFT JOIN users approver
        ON approver.id = al.approved_by

      WHERE
        al.entity = 'sales'
        AND al.entity_id = ?
        AND al.action IN (
          'sale_created',
          'sale_updated',
          'sale_cancelled',
          'sale_credit_limit_overridden',
          'sale_discount_limit_overridden'
        )

      ORDER BY
        al.created_at ASC,
        al.id ASC
      `,
    )
    .all(saleId) as any[];

  return rows.map((row) => {
    let details: any = {};

    try {
      details = row.details ? JSON.parse(String(row.details)) : {};
    } catch {
      details = {
        raw: String(row.details || ''),
      };
    }

    return {
      id: Number(row.id),

      action: String(row.action || ''),

      entity_id: row.entity_id == null ? null : Number(row.entity_id),

      user_name: row.user_name || null,

      username: row.username || null,

      approved_by_name: row.approved_by_name || null,

      approved_by_username: row.approved_by_username || null,

      created_at: String(row.created_at || ''),

      details,
    };
  });
}

export function listSales(input?: {
  search?: string;

  payment_filter?: 'all' | 'paid' | 'unpaid';

  payment_method?: string | null;
  salesperson_id?: number | null;
  date_from?: string;
  date_to?: string;
  date_basis?: OperationDateBasis;
  shift_id?: number | null;

  limit?: number;
  offset?: number;

  actor_id?: number | null;
}) {
  const db = getDb();

  const search = input?.search?.trim() || '';
  const paymentFilter = input?.payment_filter ?? 'all';
  const paymentMethod = String(input?.payment_method || '').trim();
  const limit = Math.min(Math.max(Number(input?.limit || 50), 1), 200);
  const offset = Math.max(Number(input?.offset || 0), 0);
  const actorId = Number(input?.actor_id || 0);
  const salespersonId =
    input?.salesperson_id == null ? null : Number(input.salesperson_id);

  if (
    salespersonId !== null &&
    (!Number.isInteger(salespersonId) || salespersonId <= 0)
  ) {
    throw new Error('البائع غير صحيح');
  }
  const where: string[] = [`s.type = 'sale'`];
  const params: any[] = [];

  if (salespersonId !== null) {
    where.push(`s.salesperson_id = ?`);

    params.push(salespersonId);
  }

  const invoiceNumberMatch = search.match(/^#\s*(\d+)$/);

  if (invoiceNumberMatch) {
    where.push(`s.id = ?`);

    params.push(Number(invoiceNumberMatch[1]));
  } else if (search) {
    where.push(`
    (
      CAST(s.id AS TEXT) LIKE ?
      OR c.name LIKE ?
      OR c.phone LIKE ?
      OR u.name LIKE ?
      OR COALESCE(
        NULLIF(
          TRIM(s.salesperson_name),
          ''
        ),
        sp.name
      ) LIKE ?
    )
  `);

    const q = `%${search}%`;
    params.push(q, q, q, q, q);
  }

  if (paymentFilter === 'paid') {
    where.push(`
    (
      s.cancelled_at IS NULL
      AND ROUND(
        IFNULL(
          s.remaining_amount,
          0
        ),
        0
      ) <= 0
    )
  `);
  } else if (paymentFilter === 'unpaid') {
    where.push(`
    (
      s.cancelled_at IS NULL
      AND ROUND(
        IFNULL(
          s.remaining_amount,
          0
        ),
        0
      ) > 0
    )
  `);
  }

  if (paymentMethod === 'split') {
    where.push(`
    (
      SELECT COUNT(*)

      FROM sale_payments sp

      WHERE sp.sale_id = s.id
        AND sp.payment_method <> 'split'
        AND sp.amount > 0
    ) > 1
  `);
  } else if (paymentMethod) {
    const paymentAccount = resolveCashAccount(paymentMethod);

    where.push(`
      EXISTS (
        SELECT 1

        FROM sale_payments sp

        WHERE sp.sale_id = s.id
          AND sp.payment_method = ?
          AND sp.amount > 0
      )
    `);

    params.push(paymentAccount);
  }

  appendOperationDateFilters(where, params, 's', input);

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `
      SELECT
        s.id,
        s.customer_id,
        s.user_id,
        s.salesperson_id,
        s.business_date,
        ${operationAccountingDateSql('s')} AS accounting_date,
        s.shift_id,
        s.sub_total,

        COALESCE(
          s.list_sub_total,
          s.sub_total
        ) AS list_sub_total,

        IFNULL(
          s.product_discount_value,
          0
        ) AS product_discount_value,

        s.discount_value,

        s.promotion_id,
        s.promotion_name,
        s.promotion_discount_value,

        s.grand_total,
        s.paid,
        s.change_amount,
        s.remaining_amount,
        s.payment_status,
        s.payment_method,
        s.notes,
        s.loyalty_points_earned,
        s.loyalty_points_redeemed,
        s.loyalty_discount_value,
        s.created_at,
        s.cancelled_at,
        s.cancelled_by,
        s.cancel_reason,

        CASE
          WHEN s.user_id = ?
            AND datetime(s.created_at)
              BETWEEN datetime('now', '-24 hours')
              AND datetime('now')
          THEN 0
          ELSE 1
        END AS requires_admin_password,
        c.name AS customer_name,
        c.phone AS customer_phone,
        u.name AS cashier_name,

        sp.user_id AS salesperson_user_id,

        COALESCE(
          NULLIF(
            TRIM(s.salesperson_name),
            ''
          ),
          sp.name
        ) AS salesperson_name,

        COUNT(si.id) AS items_count,

        IFNULL(SUM(si.quantity), 0) AS total_quantity,

        IFNULL((
          SELECT SUM(sri.quantity)
          FROM sale_returns sr
          JOIN sale_return_items sri ON sri.return_id = sr.id
          WHERE sr.original_sale_id = s.id
           AND sr.cancelled_at IS NULL
        ), 0) AS returned_quantity,

        IFNULL((
          SELECT COUNT(*)
          FROM sale_returns sr
          WHERE sr.original_sale_id = s.id
            AND sr.cancelled_at IS NULL
        ), 0) AS return_count,

        IFNULL((
          SELECT COUNT(*)
          FROM sale_returns sr
          WHERE sr.original_sale_id = s.id
            AND sr.cancelled_at IS NOT NULL
        ), 0) AS cancelled_return_count,

        IFNULL((
          SELECT SUM(sr.refund_amount)
          FROM sale_returns sr
          WHERE sr.original_sale_id = s.id
            AND sr.cancelled_at IS NULL
        ), 0) AS total_return_amount,


        IFNULL((
          SELECT COUNT(*)

          FROM customer_payments cp

          WHERE cp.sale_id = s.id
        ), 0)
        +
        IFNULL((
          SELECT COUNT(*)

          FROM customer_payment_batches cpb

          WHERE cpb.sale_id = s.id
        ), 0)
          AS customer_payment_history_count,

        IFNULL(
          (
            SELECT COUNT(*)

            FROM activity_logs al

            WHERE
              al.entity = 'sales'

              AND al.entity_id = s.id

              AND al.action = 'sale_updated'
          ),
          0
        ) AS update_count,

        IFNULL((
          SELECT COUNT(*)
          FROM activity_logs print_log
          WHERE print_log.entity = 'sales'
            AND print_log.entity_id = s.id
            AND print_log.action = 'sale_printed'
        ), 0) AS print_count,

        IFNULL((
          SELECT COUNT(*)

          FROM sale_exchanges se

          WHERE
            se.original_sale_id =
              s.id

            AND
              se.cancelled_at
              IS NULL
        ), 0) AS exchange_count,

        IFNULL((
          SELECT COUNT(*)

          FROM sale_exchanges se

          WHERE
            se.original_sale_id =
              s.id

            AND
              se.cancelled_at
              IS NOT NULL
        ), 0)
          AS cancelled_exchange_count

      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id
      LEFT JOIN users u ON u.id = s.user_id
      LEFT JOIN salespeople sp
        ON sp.id = s.salesperson_id
      LEFT JOIN sale_items si ON si.sale_id = s.id
      ${whereSql}
      GROUP BY s.id
      ORDER BY s.id DESC
      LIMIT ?
      OFFSET ?
    `,
    )
    .all(actorId, ...params, limit, offset) as any[];

  const resolvedRows = rows.map((row: any) => {
    const originalSubTotal = Number(row.sub_total || 0);

    const originalGrandTotal = Number(row.grand_total || 0);

    /*
     * Sales with no active return or exchange
     * do not need the heavier current-state
     * resolver.
     */
    if (
      Number(row.exchange_count || 0) <= 0 &&
      Number(row.return_count || 0) <= 0
    ) {
      const totalReturnValue = Number(row.total_return_amount || 0);

      const currentNetTotal = Math.max(
        0,
        roundMoney(originalGrandTotal - totalReturnValue),
      );

      const currentPaidAmount = Math.max(
        0,
        roundMoney(currentNetTotal - Number(row.remaining_amount || 0)),
      );

      return {
        ...row,

        original_sub_total: originalSubTotal,

        original_grand_total: originalGrandTotal,

        total_discount_value: roundMoney(
          Number(row.product_discount_value || 0) +
            Number(row.discount_value || 0) +
            Number(row.promotion_discount_value || 0) +
            Number(row.loyalty_discount_value || 0),
        ),

        current_net_total: currentNetTotal,

        current_paid_amount: currentPaidAmount,

        exchange_difference_total: 0,
      };
    }

    const current = getSaleCurrentState(Number(row.id));

    const financials = current.financials;

    return {
      ...row,

      original_sub_total: originalSubTotal,

      original_list_sub_total: Number(row.list_sub_total ?? row.sub_total ?? 0),

      original_product_discount_value: Number(row.product_discount_value || 0),

      original_grand_total: originalGrandTotal,

      /*
       * سجل الفواتير يعرض الحالة الحالية
       * بعد آخر استبدال.
       */
      sub_total: financials.current_sub_total,

      list_sub_total: financials.current_list_sub_total,

      product_discount_value: financials.current_product_discount_value,

      discount_value: financials.current_normal_discount_value,

      promotion_discount_value: financials.current_promotion_discount_value,

      loyalty_discount_value: financials.current_loyalty_discount_value,

      loyalty_points_earned: Number(current.sale.loyalty_points_earned || 0),

      loyalty_points_redeemed: Number(
        current.sale.loyalty_points_redeemed || 0,
      ),

      grand_total: financials.current_grand_total,

      total_discount_value: financials.current_total_discount,

      exchange_discount_value: Number(
        financials.current_exchange_discount_value || 0,
      ),

      total_return_amount: financials.total_return_value,

      current_net_total: financials.net_grand_total,

      current_paid_amount: financials.net_paid_amount,

      exchange_count: financials.exchange_count,

      exchange_difference_total: financials.exchange_difference_total,
    };
  });

  const totalRow = db
    .prepare(
      `
      SELECT COUNT(*) AS total
      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id
      LEFT JOIN users u ON u.id = s.user_id

      LEFT JOIN salespeople sp
        ON sp.id = s.salesperson_id

      ${whereSql}
    `,
    )
    .get(...params) as { total: number };

  return {
    rows: resolvedRows,
    total: totalRow.total,
    limit,
    offset,
  };
}

export function createSaleReturn(input: {
  original_sale_id: number;
  user_id: number;
  reason?: string | null;
  refund_payment_method?: string | null;

  /** undefined = الرسوم المحسوبة من إعدادات الحساب. */
  transfer_fee?: number;

  /** حساب العملية قبل التعديل؛ يظل مقبولًا حتى لو تعطل. */
  previous_account?: string | null;
  items: Array<{
    sale_item_id: number;
    variant_id: number;
    quantity: number;
  }>;
}) {
  const db = getDb();

  const originalSaleId = Number(input.original_sale_id);
  const userId = Number(input.user_id);
  const reason = input.reason?.trim() || null;

  if (!originalSaleId) {
    throw new Error('رقم الفاتورة الأصلية مطلوب');
  }

  if (!userId) {
    throw new Error('المستخدم مطلوب');
  }

  if (!input.items?.length) {
    throw new Error('لا توجد أصناف للمرتجع');
  }

  const tx = db.transaction(() => {
    const originalSale = db
      .prepare(
        `
        SELECT *
        FROM sales
        WHERE id = ?
          AND IFNULL(type, 'sale') = 'sale'
        LIMIT 1
      `,
      )
      .get(originalSaleId) as any;

    if (!originalSale) {
      throw new Error('الفاتورة الأصلية غير موجودة');
    }
    if (originalSale.cancelled_at) {
      throw new Error('لا يمكن عمل مرتجع على فاتورة ملغاة');
    }

    /*
     * تجهيز وحدات الأصناف العادية قبل حساب المرتجع.
     *
     * نفس الدالة المستخدمة في الاستبدال،
     * وتعمل داخل Transaction الحالية.
     *
     * تكرار استدعائها لا ينشئ وحدات مكررة.
     */
    ensureRegularSaleUnits(db, originalSaleId);

    const rawRefundPaymentMethod =
      input.refund_payment_method?.trim() ||
      originalSale.payment_method ||
      'store_cash';
    const refundPaymentMethod = resolveCashAccount(rawRefundPaymentMethod);

    const getOriginalItem = db.prepare(`
      SELECT *
      FROM sale_items
      WHERE id = ?
        AND sale_id = ?
      LIMIT 1
    `);

    const getPromotionGroupItems = db.prepare(`
      SELECT *
      FROM sale_items
      WHERE sale_id = ?
        AND promotion_group_id = ?
    `);

    const getCurrentPromotionGroupUnits = db.prepare(`
        SELECT
          spu.*,

          pv.barcode AS current_barcode,
          pv.size AS current_size,
          pv.color AS current_color,
          COALESCE(
            spu.current_unit_cost,
            spu.original_unit_cost,
            0
          ) AS current_unit_cost,

          COALESCE(
            spu.current_cost_value,
            spu.original_cost_value,
            spu.current_unit_cost,
            spu.original_unit_cost,
            0
          ) AS current_cost_value,

          p.name AS current_product_name

        FROM sale_promotion_units spu

        JOIN product_variants pv
          ON pv.id =
            spu.current_variant_id

        JOIN products p
          ON p.id =
            pv.product_id

        WHERE spu.sale_id = ?
          AND spu.promotion_group_id = ?

        ORDER BY spu.id ASC
      `);

    const getCurrentRegularItemUnits = db.prepare(
      `
      SELECT
        spu.*,

        pv.barcode
          AS current_barcode,

        pv.size
          AS current_size,

        pv.color
          AS current_color,

        COALESCE(
          spu.current_unit_cost,
          spu.original_unit_cost,
          0
        ) AS current_unit_cost,

        COALESCE(
          spu.current_cost_value,
          spu.original_cost_value,
          spu.current_unit_cost,
          spu.original_unit_cost,
          0
        ) AS current_cost_value,

        p.name
          AS current_product_name

      FROM sale_promotion_units spu

      JOIN product_variants pv
        ON pv.id =
          spu.current_variant_id

      JOIN products p
        ON p.id =
          pv.product_id

      WHERE
        spu.sale_id = ?

        AND
          spu.original_sale_item_id = ?

        AND
          spu.promotion_group_id
          LIKE 'regular:%'

      ORDER BY spu.id ASC
      `,
    );

    const getAlreadyReturnedQty = db.prepare(`
      SELECT
        IFNULL(
          SUM(sri.quantity),
          0
        ) AS returned_qty,

        IFNULL(
          SUM(
            sri.promotion_discount_value
          ),
          0
        ) AS returned_promotion_discount

        ,

        IFNULL(
          SUM(
            COALESCE(
              sri.cost_value,
              sri.unit_cost * sri.quantity,
              0
            )
          ),
          0
        ) AS returned_cost_value

      FROM sale_returns sr

      JOIN sale_return_items sri
        ON sri.return_id = sr.id

      WHERE
        sr.original_sale_id = ?

        AND sr.cancelled_at
          IS NULL

        AND
          sri.original_sale_item_id
          = ?
    `);

    type PreparedReturnItem = {
      originalItem: any;

      promotionUnitId: number | null;

      variantId: number;
      productName: string;
      barcode: string | null;
      size: string | null;
      color: string | null;
      unitCost: number;
      costValue: number;
      quantity: number;
      unitPrice: number;
      listUnitPrice: number;
      lineTotal: number;
      productDiscount: number;
      promotionDiscount: number;
      exchangeDiscount: number;
    };

    let returnSubTotal = 0;
    let returnListSubTotal = 0;
    let returnProductDiscount = 0;
    let returnPromotionDiscount = 0;

    const preparedItems: PreparedReturnItem[] = [];

    const processedPromotionGroups = new Set<string>();

    const returnIds = new Set(
      input.items.map((item) => Number(item.sale_item_id)),
    );

    for (const item of input.items) {
      const originalItem = getOriginalItem.get(
        item.sale_item_id,
        originalSaleId,
      ) as any;

      if (!originalItem) {
        throw new Error('صنف المرتجع غير موجود في الفاتورة الأصلية');
      }

      const requestedQty = Number(item.quantity || 0);

      if (requestedQty <= 0) {
        continue;
      }

      const regularUnits = getCurrentRegularItemUnits.all(
        originalSaleId,
        Number(originalItem.id),
      ) as any[];

      if (regularUnits.length > 0) {
        if (!Number.isInteger(requestedQty)) {
          throw new Error(
            'كمية المرتجع للصنف المستبدل يجب أن تكون عددًا صحيحًا',
          );
        }

        const requestedVariantId = Number(item.variant_id || 0);

        const availableUnits = regularUnits.filter(
          (unit) =>
            Number(unit.is_returned || 0) === 0 &&
            Number(unit.current_variant_id) === requestedVariantId,
        );

        if (requestedQty > availableUnits.length) {
          throw new Error(
            `الكمية المطلوبة أكبر من المتاح للمرتجع للصنف: ${originalItem.product_name}`,
          );
        }

        const selectedUnits = availableUnits.slice(0, requestedQty);

        for (const unit of selectedUnits) {
          const unitPrice = Number(unit.current_unit_price || 0);

          const lineTotal = roundMoney(unitPrice);

          const listUnitPrice = Math.max(
            unitPrice,
            Number(
              unit.current_list_unit_price ??
                unit.current_unit_price ??
                unitPrice,
            ),
          );

          const productDiscount = roundMoney(
            Math.max(0, listUnitPrice - unitPrice),
          );

          /*
           * الفواتير القديمة قد لا تحتوي
           * على خصم محفوظ لكل وحدة.
           *
           * NULL = نستخدم خصم البيع الأصلي.
           * 0 = خصم محفوظ يساوي صفرًا.
           *
           * لذلك لا نورث خصم المنتج القديم
           * للبديل إذا كان له خصم مستقل.
           */
          const originalPromotionDiscountPerUnit =
            Number(originalItem.promotion_discount_value || 0) /
            Math.max(1, Number(originalItem.quantity || 1));

          const promotionDiscount = roundMoney(
            Math.max(
              0,
              Math.min(
                lineTotal,
                Number(
                  unit.current_promotion_discount_value ??
                    originalPromotionDiscountPerUnit,
                ),
              ),
            ),
          );

          returnSubTotal += lineTotal;
          returnListSubTotal += listUnitPrice;
          returnProductDiscount += productDiscount;
          returnPromotionDiscount += promotionDiscount;

          preparedItems.push({
            originalItem,

            promotionUnitId: Number(unit.id),

            variantId: Number(unit.current_variant_id),

            productName: String(
              unit.current_product_name || originalItem.product_name,
            ),

            barcode: unit.current_barcode ?? null,

            size: unit.current_size ?? null,

            color: unit.current_color ?? null,

            unitCost: Number(unit.current_unit_cost || 0),
            costValue: roundCost(
              Number(unit.current_cost_value ?? unit.current_unit_cost ?? 0),
            ),
            quantity: 1,

            unitPrice,

            listUnitPrice,

            lineTotal,

            productDiscount,
            promotionDiscount,
            exchangeDiscount: Math.max(
              0,
              Number(unit.current_exchange_discount_value || 0),
            ),
          });
        }

        continue;
      }

      if (originalItem.promotion_group_id) {
        const groupId = String(originalItem.promotion_group_id);

        const promotionItems = getPromotionGroupItems.all(
          originalSaleId,
          groupId,
        ) as any[];

        const missingPromotionItem = promotionItems.some(
          (promotionItem) => !returnIds.has(Number(promotionItem.id)),
        );

        if (missingPromotionItem) {
          throw new Error(
            'لا يمكن عمل مرتجع جزئي للعرض. يجب إرجاع العرض كاملًا أو استخدام الاستبدال.',
          );
        }

        if (requestedQty !== Number(originalItem.quantity || 0)) {
          throw new Error(
            'لا يمكن إرجاع كمية جزئية من عرض. يجب إرجاع العرض كاملًا.',
          );
        }

        if (processedPromotionGroups.has(groupId)) {
          continue;
        }

        const currentUnits = getCurrentPromotionGroupUnits.all(
          originalSaleId,
          groupId,
        ) as any[];

        /*
         * الفواتير الجديدة تستخدم Unit State.
         * لو مفيش Units فهي فاتورة legacy،
         * فنكمل بالمنطق القديم أسفل البلوك.
         */
        if (currentUnits.length > 0) {
          const expectedUnitCount = promotionItems.reduce(
            (total, promotionItem) =>
              total + Number(promotionItem.quantity || 0),
            0,
          );

          if (currentUnits.length !== expectedUnitCount) {
            throw new Error(
              'بيانات العرض المحفوظة غير مكتملة ولا يمكن عمل المرتجع',
            );
          }

          if (currentUnits.some((unit) => Number(unit.is_returned) === 1)) {
            throw new Error('العرض تم إرجاعه بالفعل');
          }

          processedPromotionGroups.add(groupId);

          for (const unit of currentUnits) {
            const unitOriginalItem = getOriginalItem.get(
              unit.original_sale_item_id,
              originalSaleId,
            ) as any;

            if (!unitOriginalItem) {
              throw new Error('تعذر ربط قطعة العرض بالفاتورة الأصلية');
            }

            const unitPrice = Number(unit.current_unit_price || 0);

            const lineTotal = roundMoney(unitPrice);

            const listUnitPrice = Math.max(
              unitPrice,
              Number(
                unit.current_list_unit_price ??
                  unit.current_unit_price ??
                  unitPrice,
              ),
            );

            const productDiscount = roundMoney(
              Math.max(0, listUnitPrice - unitPrice),
            );

            const promotionDiscount =
              Number(unit.current_is_gift || 0) === 1 ? lineTotal : 0;

            returnSubTotal += lineTotal;
            returnListSubTotal += listUnitPrice;
            returnProductDiscount += productDiscount;
            returnPromotionDiscount += promotionDiscount;

            preparedItems.push({
              originalItem: unitOriginalItem,

              promotionUnitId: Number(unit.id),

              variantId: Number(unit.current_variant_id),

              productName: String(
                unit.current_product_name || unitOriginalItem.product_name,
              ),

              barcode: unit.current_barcode ?? null,

              size: unit.current_size ?? null,

              color: unit.current_color ?? null,

              unitCost: Number(unit.current_unit_cost || 0),
              costValue: roundCost(
                Number(unit.current_cost_value ?? unit.current_unit_cost ?? 0),
              ),
              quantity: 1,
              unitPrice,

              listUnitPrice,

              lineTotal,

              productDiscount,

              promotionDiscount,
              exchangeDiscount: Math.max(
                0,
                Number(unit.current_exchange_discount_value || 0),
              ),
            });
          }

          continue;
        }
      }

      /*
       * المسار القديم:
       * صنف عادي أو فاتورة Promotion Legacy.
       */
      const alreadyReturned = getAlreadyReturnedQty.get(
        originalSaleId,
        originalItem.id,
      ) as {
        returned_qty: number;
        returned_promotion_discount: number;
        returned_cost_value: number;
      };

      const maxReturnable =
        Number(originalItem.quantity || 0) -
        Number(alreadyReturned?.returned_qty || 0);

      if (requestedQty > maxReturnable) {
        throw new Error(
          `الكمية المطلوبة أكبر من المتاح للمرتجع للصنف: ${originalItem.product_name}`,
        );
      }

      const unitPrice = Number(originalItem.unit_price || 0);

      const listUnitPrice = Math.max(
        unitPrice,
        Number(
          originalItem.list_unit_price ?? originalItem.unit_price ?? unitPrice,
        ),
      );

      const lineTotal = roundMoney(requestedQty * unitPrice);

      const listLineTotal = roundMoney(requestedQty * listUnitPrice);

      const productDiscount = roundMoney(
        Math.max(0, listLineTotal - lineTotal),
      );

      returnSubTotal += lineTotal;

      returnListSubTotal += listLineTotal;

      returnProductDiscount += productDiscount;

      const originalQty = Number(originalItem.quantity || 0);

      const originalItemPromotion = Math.max(
        0,
        Number(originalItem.promotion_discount_value || 0),
      );

      const cumulativeReturnedQty =
        Number(alreadyReturned?.returned_qty || 0) + requestedQty;

      const targetReturnedPromotion =
        originalQty > 0
          ? roundMoney(
              originalItemPromotion *
                Math.min(cumulativeReturnedQty / originalQty, 1),
            )
          : 0;

      const itemPromotionDiscount = Math.max(
        0,
        roundMoney(
          targetReturnedPromotion -
            Number(alreadyReturned?.returned_promotion_discount || 0),
        ),
      );

      returnPromotionDiscount += itemPromotionDiscount;

      const originalCostValue = roundCost(
        Number(
          originalItem.cost_value ??
            Number(originalItem.unit_cost || 0) *
              Number(originalItem.quantity || 0),
        ),
      );

      const alreadyReturnedCostValue = roundCost(
        Number(alreadyReturned?.returned_cost_value || 0),
      );

      const cumulativeCostValue =
        cumulativeReturnedQty >= originalQty - 0.000001
          ? originalCostValue
          : roundCost(
              (originalCostValue * cumulativeReturnedQty) / originalQty,
            );

      const returnedCostValue = roundCost(
        Math.max(0, cumulativeCostValue - alreadyReturnedCostValue),
      );

      preparedItems.push({
        originalItem,

        promotionUnitId: null,

        variantId: Number(originalItem.variant_id),

        productName: String(originalItem.product_name),

        barcode: originalItem.barcode ?? null,

        size: originalItem.size ?? null,

        color: originalItem.color ?? null,

        unitCost: Number(originalItem.unit_cost || 0),

        quantity: requestedQty,
        unitPrice,
        costValue: returnedCostValue,
        listUnitPrice,

        lineTotal,

        productDiscount,
        promotionDiscount: itemPromotionDiscount,
        exchangeDiscount: 0,
      });
    }

    returnSubTotal = roundMoney(returnSubTotal);

    returnListSubTotal = roundMoney(returnListSubTotal);

    returnProductDiscount = roundMoney(returnProductDiscount);

    returnPromotionDiscount = roundMoney(returnPromotionDiscount);

    const returnExchangeDiscount = roundMoney(
      preparedItems.reduce(
        (sum, item) => sum + Number(item.exchangeDiscount || 0),
        0,
      ),
    );

    if (preparedItems.length === 0) {
      throw new Error('لا توجد كميات صالحة للمرتجع');
    }

    /*
     * المرتجع يعتمد على الحالة الحالية
     * بعد كل الاستبدالات السابقة.
     */
    const currentStateBeforeReturn = getSaleCurrentState(originalSaleId);

    const currentInvoiceSubTotal = Number(
      currentStateBeforeReturn.financials.current_sub_total || 0,
    );

    const currentPromotionDiscount = Math.max(
      0,
      Number(
        currentStateBeforeReturn.financials.current_promotion_discount_value ||
          0,
      ),
    );

    const currentInvoiceAfterPromotion = Math.max(
      0,

      currentInvoiceSubTotal - currentPromotionDiscount,
    );

    const returnAfterPromotion = Math.max(
      0,

      returnSubTotal - returnPromotionDiscount,
    );

    const previousReturns = db
      .prepare(
        `
        SELECT
          IFNULL(
            SUM(
              sub_total -
              IFNULL(
                promotion_discount_value,
                0
              )
            ),
            0
          )
            AS returned_after_promotion,

          IFNULL(
            SUM(
              CASE
                WHEN
                  normal_discount_value
                    IS NOT NULL

                THEN
                  normal_discount_value

                ELSE MAX(
                  0,

                  sub_total -
                  refund_amount -
                  IFNULL(
                    loyalty_discount_value,
                    0
                  ) -
                  IFNULL(
                    promotion_discount_value,
                    0
                  )
                )
              END
            ),
            0
          )
            AS returned_normal_discount,

          IFNULL(
            SUM(
              loyalty_discount_value
            ),
            0
          )
            AS returned_loyalty_discount,

          IFNULL(SUM(exchange_discount_value), 0)
            AS returned_exchange_discount,

          IFNULL(
            SUM(
              refund_amount
            ),
            0
          )
            AS returned_value,

          IFNULL(
            SUM(
              loyalty_points_reversed
            ),
            0
          )
            AS reversed_points

        FROM sale_returns

        WHERE
          original_sale_id = ?

          AND cancelled_at
            IS NULL
        `,
      )
      .get(originalSaleId) as any;

    const currentNormalDiscount = Math.max(
      0,
      Number(
        currentStateBeforeReturn.financials.current_normal_discount_value || 0,
      ),
    );

    const cumulativeAfterPromotion =
      Number(previousReturns?.returned_after_promotion || 0) +
      returnAfterPromotion;

    const previousNormalDiscount = Math.max(
      0,
      Number(previousReturns?.returned_normal_discount || 0),
    );

    /*
     * الوحدات التي تم استبدالها فعليًا.
     *
     * نستخدم تاريخ الاستبدال، وليس مجرد
     * مقارنة Variant الحالي بالأصلي.
     *
     * بذلك لا يعود خصم القطعة القديمة
     * حتى لو تم استبدالها أكثر من مرة.
     */
    const exchangedRegularUnits = db
      .prepare(
        `
        SELECT DISTINCT
          sei.promotion_unit_id
        FROM sale_exchange_items sei

        JOIN sale_exchanges se
          ON se.id = sei.exchange_id

        JOIN sale_promotion_units spu
          ON spu.id = sei.promotion_unit_id

        WHERE se.original_sale_id = ?
          AND se.cancelled_at IS NULL
          AND spu.promotion_group_id LIKE 'regular:%'
      `,
      )
      .all(originalSaleId) as Array<{
      promotion_unit_id: number;
    }>;

    let targetNormalDiscount = 0;
    let saleDiscountPart = 0;

    /*
     * التوزيع الثابت ينطبق على أي مرتجع
     * له وحدات محفوظة، سواء كانت:
     *
     * - قطعة عادية
     * - قطعة ضمن عرض
     *
     * ولا يشترط حدوث استبدال سابق.
     *
     * الفواتير التي لا تحتوي على
     * وحدات محفوظة تظل على المسار القديم.
     */
    const hasUnitBasedReturn = preparedItems.some(
      (item) => item.promotionUnitId !== null,
    );

    if (exchangedRegularUnits.length === 0 && !hasUnitBasedReturn) {
      /*
       * لا توجد استبدالات عادية نشطة.
       * نحافظ على حساب المرتجعات الأصلي
       * والتقريب التراكمي كما هو.
       */
      targetNormalDiscount =
        currentInvoiceAfterPromotion > 0
          ? roundMoney(
              currentNormalDiscount *
                Math.min(
                  cumulativeAfterPromotion / currentInvoiceAfterPromotion,
                  1,
                ),
            )
          : 0;

      saleDiscountPart = Math.max(
        0,
        roundMoney(targetNormalDiscount - previousNormalDiscount),
      );
    } else {
      /*
       * بعد الاستبدال العادي:
       * نوزع الخصم بناءً على قيمة الأصناف
       * في الفاتورة الأصلية بعد عروضها،
       * وليس أسعار البدائل الحالية.
       */
      const exchangedUnitIds = new Set(
        exchangedRegularUnits.map((unit) => Number(unit.promotion_unit_id)),
      );

      const originalItems = db
        .prepare(
          `
          SELECT
            id,
            quantity,
            line_total,
            promotion_discount_value
          FROM sale_items
          WHERE sale_id = ?
        `,
        )
        .all(originalSaleId) as Array<{
        id: number;
        quantity: number;
        line_total: number;
        promotion_discount_value: number | null;
      }>;

      const originalWeights = new Map<number, number>();

      let originalEligibleTotal = 0;

      for (const item of originalItems) {
        const eligibleValue = Math.max(
          0,
          Number(item.line_total || 0) -
            Number(item.promotion_discount_value || 0),
        );

        const quantity = Math.max(1, Number(item.quantity || 1));

        originalEligibleTotal += eligibleValue;

        originalWeights.set(Number(item.id), eligibleValue / quantity);
      }

      type ReturnedDiscountUnit = {
        original_sale_item_id: number;
        promotion_unit_id: number | null;
        quantity: number;
      };

      const previousReturnedItems = db
        .prepare(
          `
          SELECT
            sri.original_sale_item_id,
            sri.promotion_unit_id,
            sri.quantity

          FROM sale_return_items sri

          JOIN sale_returns sr
            ON sr.id = sri.return_id

          WHERE sr.original_sale_id = ?
            AND sr.cancelled_at IS NULL
        `,
        )
        .all(originalSaleId) as ReturnedDiscountUnit[];

      const currentReturnedItems: ReturnedDiscountUnit[] = preparedItems.map(
        (item) => ({
          original_sale_item_id: Number(item.originalItem.id),
          promotion_unit_id: item.promotionUnitId,
          quantity: Number(item.quantity),
        }),
      );

      function getOriginalEligibleReturnedValue(
        items: ReturnedDiscountUnit[],
      ): number {
        return items.reduce((total, item) => {
          /*
           * القطعة البديلة لا ترث
           * الخصم الأصلي للقطعة المستبدلة.
           */
          if (
            item.promotion_unit_id != null &&
            exchangedUnitIds.has(Number(item.promotion_unit_id))
          ) {
            return total;
          }

          const originalUnitWeight = Number(
            originalWeights.get(Number(item.original_sale_item_id)) || 0,
          );

          return (
            total + originalUnitWeight * Math.max(0, Number(item.quantity || 0))
          );
        }, 0);
      }

      const cumulativeOriginalReturnedValue =
        getOriginalEligibleReturnedValue(previousReturnedItems) +
        getOriginalEligibleReturnedValue(currentReturnedItems);

      const originalDiscount = Math.max(
        0,
        Number(originalSale.discount_value || 0),
      );

      /*
       * عند وجود استبدال عادي، المرتجعات المرتبطة
       * بوحدات عادية تستخدم نفس توزيع الخصم الثابت
       * المستخدم في الاستبدال.
       *
       * مثال: خصم 1 جنيه على 3 قطع متساوية
       * يوزع 1 + 0 + 0، وليس 0 + 0 + 0.
       */
      const allReturnedItems = [
        ...previousReturnedItems,
        ...currentReturnedItems,
      ];

      /*
       * نستخدم نفس توزيع الخصم الثابت
       * للقطع العادية وقطع العروض.
       *
       * الفواتير القديمة التي لا تحتوي
       * على Unit Snapshots تظل على
       * مسار الحساب التراكمي السابق.
       */
      const originalUnitRows = db
        .prepare(
          `
          SELECT id
          FROM sale_promotion_units
          WHERE sale_id = ?
        `,
        )
        .all(originalSaleId) as Array<{ id: number }>;

      const originalUnitIds = new Set(
        originalUnitRows.map((unit) => Number(unit.id)),
      );

      const allReturnsHaveOriginalUnits =
        allReturnedItems.length > 0 &&
        allReturnedItems.every(
          (item) =>
            Number(item.quantity) === 1 &&
            item.promotion_unit_id != null &&
            originalUnitIds.has(Number(item.promotion_unit_id)),
        );

      const calculatedCumulativeDiscount = allReturnsHaveOriginalUnits
        ? Math.max(
            0,
            roundMoney(
              currentNormalDiscount -
                getRetainedOriginalNormalDiscount(
                  originalSaleId,
                  originalDiscount,
                  Array.from(
                    new Set(
                      allReturnedItems.map((item) =>
                        Number(item.promotion_unit_id),
                      ),
                    ),
                  ),
                ),
            ),
          )
        : originalEligibleTotal > 0
          ? roundMoney(
              originalDiscount *
                Math.min(
                  1,
                  cumulativeOriginalReturnedValue / originalEligibleTotal,
                ),
            )
          : 0;

      /*
       * لا نعيد توزيع خصومات مرتجعات
       * تمت تسويتها بالفعل.
       *
       * ولا نخصم أكثر من الخصم المتبقي
       * أو قيمة الأصناف الحالية.
       */
      const availableNormalDiscount = Math.max(
        0,
        roundMoney(currentNormalDiscount - previousNormalDiscount),
      );

      saleDiscountPart = Math.max(
        0,
        Math.min(
          availableNormalDiscount,
          Math.max(0, calculatedCumulativeDiscount - previousNormalDiscount),
          returnAfterPromotion,
        ),
      );

      targetNormalDiscount = roundMoney(
        previousNormalDiscount + saleDiscountPart,
      );
    }

    const invoiceBeforeLoyalty = Math.max(
      0,
      roundMoney(currentInvoiceAfterPromotion - currentNormalDiscount),
    );

    const currentLoyaltyDiscount = Math.max(
      0,
      Number(
        currentStateBeforeReturn.financials.current_loyalty_discount_value || 0,
      ),
    );

    /*
     * نحسب الإجمالي التراكمي الدقيق قبل خصم النقاط
     * من القيم الأصلية للمرتجعات، وليس من refund_amount
     * لأن refund_amount أصبح قيمة نقدية مقربة.
     */
    const cumulativeBeforeLoyalty = Math.max(
      0,
      roundMoney(cumulativeAfterPromotion - targetNormalDiscount),
    );

    const targetLoyaltyDiscount =
      invoiceBeforeLoyalty > 0
        ? roundMoney(
            currentLoyaltyDiscount *
              Math.min(cumulativeBeforeLoyalty / invoiceBeforeLoyalty, 1),
          )
        : 0;

    const loyaltyDiscountPart = Math.max(
      0,
      roundMoney(
        targetLoyaltyDiscount -
          Number(previousReturns?.returned_loyalty_discount || 0),
      ),
    );

    /*
     * القيمة الحقيقية التراكمية للمرتجعات قبل التقريب.
     */
    const cumulativeExactReturnValue = Math.max(
      0,
      roundMoney(
        cumulativeBeforeLoyalty -
          targetLoyaltyDiscount -
          Number(previousReturns?.returned_exchange_discount || 0) -
          returnExchangeDiscount,
      ),
    );

    /*
     * المرتجعات التي تم دفعها بالفعل.
     * هذه قيمة نقدية تاريخية ولا نعيد حسابها.
     */
    const previousReturnedValue = Math.max(
      0,
      Number(previousReturns?.returned_value || 0),
    );

    /*
     * نحسب ما يستحقه المرتجع الحالي بعد أخذ كل
     * المرتجعات السابقة في الاعتبار ثم نقرب مرة واحدة.
     *
     * مثال:
     * 332.50 -> 333
     * المرتجع التالي يصبح:
     * 665 - 333 = 332
     *
     * وبالتالي:
     * 333 + 332 + 285 = 950
     */
    const exactIncrementalReturnValue = roundMoney(
      cumulativeExactReturnValue - previousReturnedValue,
    );

    const returnValue = Math.max(0, Math.round(exactIncrementalReturnValue));

    /*
     * Exact snapshots can recalculate
     * loyalty using the actual historical
     * rule.
     *
     * Legacy snapshots cannot.
     * For legacy invoices we preserve the
     * recorded points proportionally.
     */
    const currentEarnedPoints = Math.max(
      0,
      Number(
        currentStateBeforeReturn.financials.current_loyalty_points_earned || 0,
      ),
    );

    const loyaltySnapshot = currentStateBeforeReturn.loyalty_snapshot;

    const loyaltySnapshotIsExact = Boolean(loyaltySnapshot?.is_exact);

    let loyaltyPointsToReverse = 0;

    if (loyaltySnapshotIsExact) {
      const earnAmount = Math.max(0, Number(loyaltySnapshot?.earn_amount || 0));

      const earnPoints = Math.max(0, Number(loyaltySnapshot?.earn_points || 0));

      const nextNetGrandTotal = Math.max(
        0,
        roundMoney(
          Number(currentStateBeforeReturn.financials.net_grand_total || 0) -
            returnValue,
        ),
      );

      const targetEarnedPointsAfterReturn =
        originalSale.customer_id &&
        loyaltySnapshot?.enabled &&
        earnAmount > 0 &&
        earnPoints > 0
          ? Math.floor(nextNetGrandTotal / earnAmount) * earnPoints
          : 0;

      loyaltyPointsToReverse = Math.max(
        0,
        Math.round(currentEarnedPoints - targetEarnedPointsAfterReturn),
      );
    } else {
      const originalEarnedPoints = Math.max(
        0,
        Number(originalSale.loyalty_points_earned || 0),
      );

      const alreadyReversedPoints = Math.max(
        0,
        Number(previousReturns?.reversed_points || 0),
      );

      const originalGrandTotal = Math.max(
        0,
        Number(originalSale.grand_total || 0),
      );

      const cumulativeReturnedValue = Math.max(
        0,
        Number(previousReturns?.returned_value || 0) + returnValue,
      );

      const cumulativeReturnRatio =
        originalGrandTotal > 0
          ? Math.min(cumulativeReturnedValue / originalGrandTotal, 1)
          : 0;

      const targetTotalReversedPoints = Math.floor(
        originalEarnedPoints * cumulativeReturnRatio,
      );

      loyaltyPointsToReverse = Math.max(
        0,
        Math.min(
          originalEarnedPoints - alreadyReversedPoints,

          targetTotalReversedPoints - alreadyReversedPoints,
        ),
      );
    }

    /*
     * لو العميل صرف النقاط بالفعل،
     * لا نسمح بإنشاء حالة سالبة
     * أو إسقاط النقاط بصمت.
     */
    if (originalSale.customer_id && loyaltyPointsToReverse > 0) {
      const customerPointsRow = db
        .prepare(
          `
          SELECT points_balance
          FROM customers
          WHERE id = ?
          LIMIT 1
          `,
        )
        .get(originalSale.customer_id) as any;

      if (
        Number(customerPointsRow?.points_balance || 0) < loyaltyPointsToReverse
      ) {
        throw new Error(
          'لا يمكن عمل المرتجع لأن نقاط الفاتورة تم استخدامها بالفعل',
        );
      }
    }

    const originalRemainingAmount = Math.max(
      0,
      roundMoney(Number(originalSale.remaining_amount || 0)),
    );

    const debtReductionAmount = originalSale.customer_id
      ? roundMoney(Math.min(returnValue, originalRemainingAmount))
      : 0;

    const cashRefundAmount = Math.max(
      0,
      roundMoney(returnValue - debtReductionAmount),
    );

    if (cashRefundAmount > 0) {
      assertPaymentMethodChange(refundPaymentMethod, [input.previous_account]);
    }

    const transferFee = resolveCustomerRefundFee({
      account: refundPaymentMethod,
      amount: cashRefundAmount,
      override: input.transfer_fee,
      isAdmin: isSalesAdmin(userId),
    });

    const financialShift = resolveFinancialOperationShift(
      userId,
      [refundPaymentMethod],
      'لا يمكن تسجيل مرتجع بيع بدون شفت مفتوح',
      cashRefundAmount > 0,
    );

    const openShift = financialShift ?? getAttributableOpenCashShift(userId);

    const returnBusinessDate = resolveFinancialBusinessDate(
      openShift?.id ?? null,
    );

    const returnResult = db
      .prepare(
        `
        INSERT INTO sale_returns (
          original_sale_id,
          customer_id,
          user_id,
          shift_id,

          sub_total,
          list_sub_total,
          product_discount_value,

          promotion_discount_value,
          normal_discount_value,
          loyalty_discount_value,
          refund_amount,
          debt_reduction_amount,
          cash_refund_amount,
          payment_method,
          reason,
          notes,
          loyalty_points_reversed
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      )
      .run(
        originalSaleId,
        originalSale.customer_id ?? null,
        userId,
        openShift?.id ?? null,
        returnSubTotal,
        returnListSubTotal,
        returnProductDiscount,
        returnPromotionDiscount,
        saleDiscountPart,
        loyaltyDiscountPart,
        returnValue,
        debtReductionAmount,
        cashRefundAmount,
        refundPaymentMethod,
        reason,
        `مرتجع من فاتورة رقم ${originalSaleId}`,
        loyaltyPointsToReverse,
      );

    const returnId = Number(returnResult.lastInsertRowid);

    db.prepare(
      'UPDATE sale_returns SET exchange_discount_value = ? WHERE id = ?',
    ).run(returnExchangeDiscount, returnId);

    if (cashRefundAmount > 0) {
      const refundMovement = createCashMovement({
        type: 'sale_return',
        direction: 'out',
        amount: cashRefundAmount,
        payment_method: refundPaymentMethod,
        reference_id: returnId,
        reference_type: 'sale_return',
        notes: `مرتجع RET-${String(returnId).padStart(5, '0')} من فاتورة رقم ${originalSaleId}`,
        created_by: userId,
        business_date: returnBusinessDate,
        shift_id: openShift?.id ?? null,
      });

      recordCustomerRefundFee({
        kind: 'sale_return',
        sourceId: returnId,
        movementId: Number(refundMovement.lastInsertRowid),
        amount: cashRefundAmount,
        fee: transferFee,
        account: refundPaymentMethod,
        actorId: userId,
        businessDate: returnBusinessDate,
        shiftId: openShift?.id ?? null,
      });
    }

    if (originalSale.customer_id && debtReductionAmount > 0) {
      const newSaleRemainingAmount = Math.max(
        0,
        roundMoney(originalRemainingAmount - debtReductionAmount),
      );

      const newSalePaymentStatus =
        newSaleRemainingAmount === 0
          ? 'paid'
          : Number(originalSale.paid || 0) > 0
            ? 'partial'
            : 'unpaid';

      db.prepare(
        `
        UPDATE sales
        SET
          remaining_amount = ?,
          payment_status = ?
        WHERE id = ?
      `,
      ).run(newSaleRemainingAmount, newSalePaymentStatus, originalSaleId);

      db.prepare(
        `
        UPDATE customers
        SET
          balance = MAX(IFNULL(balance, 0) - ?, 0),
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `,
      ).run(debtReductionAmount, originalSale.customer_id);

      db.prepare(
        `
        INSERT INTO customer_payments (
          customer_id,
          sale_id,
          amount,
          payment_method,
          notes
        )
        VALUES (?, ?, ?, ?, ?)
      `,
      ).run(
        originalSale.customer_id,
        originalSaleId,
        debtReductionAmount,
        refundPaymentMethod,
        `تسوية مديونية بسبب مرتجع RET-${String(returnId).padStart(5, '0')}`,
      );
    }

    const insertReturnItem = db.prepare(`
      INSERT INTO sale_return_items (
        return_id,
        original_sale_item_id,
        promotion_unit_id,
        variant_id,
        product_name,
        barcode,
        size,
        color,
        quantity,
        unit_cost,
        cost_value,
        unit_price,
        list_unit_price,

        product_discount_value,
        promotion_discount_value,

        line_total
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const markPromotionUnitReturned = db.prepare(`
        UPDATE sale_promotion_units
        SET
          is_returned = 1,
          updated_at =
            CURRENT_TIMESTAMP
        WHERE id = ?
          AND sale_id = ?
      `);

    for (const item of preparedItems) {
      const createdReturnItem = insertReturnItem.run(
        returnId,
        item.originalItem.id,
        item.promotionUnitId,
        item.variantId,
        item.productName,
        item.barcode,
        item.size,
        item.color,
        item.quantity,
        item.unitCost,
        item.costValue,
        item.unitPrice,
        item.listUnitPrice,
        item.productDiscount,
        item.promotionDiscount,
        item.lineTotal,
      );

      db.prepare(
        'UPDATE sale_return_items SET exchange_discount_value = ? WHERE id = ?',
      ).run(
        Number(item.exchangeDiscount || 0),
        Number(createdReturnItem.lastInsertRowid),
      );

      receiveStockAtCost(db, {
        variant_id: Number(item.variantId),

        quantity: Number(item.quantity),

        /*
         * أهم نقطة:
         * المرتجع يرجع بنفس Cost Snapshot
         * اللي خرج وقت البيع.
         */
        unit_cost: Number(item.unitCost || 0),
        cost_value: roundCost(Number(item.costValue || 0)),
        reference_id: returnId,

        reference_type: 'sale_return',
        created_by: userId,
        notes: `مرتجع RET-${String(returnId).padStart(5, '0')} من فاتورة رقم ${originalSaleId}`,
      });

      if (item.promotionUnitId) {
        markPromotionUnitReturned.run(item.promotionUnitId, originalSaleId);
      }
    }

    if (originalSale.customer_id) {
      syncCustomerTotalSpent(Number(originalSale.customer_id));
    }

    if (originalSale.customer_id && loyaltyPointsToReverse > 0) {
      db.prepare(
        `
    UPDATE customers
    SET
      points_balance = MAX(
        IFNULL(points_balance, 0) - ?,
        0
      ),
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
    `,
      ).run(loyaltyPointsToReverse, originalSale.customer_id);

      db.prepare(
        `
    INSERT INTO loyalty_transactions (
      customer_id,
      sale_id,
      type,
      points,
      amount,
      notes
    )
    VALUES (?, ?, 'adjust', ?, ?, ?)
    `,
      ).run(
        originalSale.customer_id,
        originalSaleId,
        -loyaltyPointsToReverse,
        returnValue,
        `خصم نقاط بسبب مرتجع RET-${String(returnId).padStart(5, '0')} من فاتورة رقم ${originalSaleId}`,
      );
    }

    return {
      returnId,
      returnCode: `RET-${String(returnId).padStart(5, '0')}`,
      returnSaleId: returnId,
      originalSaleId,
      refundAmount: cashRefundAmount,
      debt_reduction_amount: debtReductionAmount,
      return_value: returnValue,
      loyalty_points_reversed: loyaltyPointsToReverse,
      transfer_fee: transferFee,
      shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}

export function getSaleReturnHistory(originalSaleId: number) {
  const db = getDb();

  const returns = db
    .prepare(
      `
      SELECT
        sr.id,
        sr.original_sale_id,
        sr.customer_id,
        sr.user_id,
        sr.shift_id,
        sr.sub_total,
        sr.list_sub_total,
        sr.product_discount_value,
        sr.loyalty_discount_value,
        sr.refund_amount,
        sr.payment_method,
        sr.reason AS return_reason,
        sr.notes,
        sr.loyalty_points_reversed,
        sr.debt_reduction_amount,
        sr.cash_refund_amount,
        sr.cancelled_at,
        sr.cancelled_by,
        sr.cancel_reason,
        sr.created_at,
        c.name AS customer_name,
        u.name AS cashier_name,
        COUNT(sri.id) AS items_count,
        IFNULL(SUM(sri.quantity), 0) AS total_quantity
      FROM sale_returns sr
      LEFT JOIN customers c ON c.id = sr.customer_id
      LEFT JOIN users u ON u.id = sr.user_id
      LEFT JOIN sale_return_items sri ON sri.return_id = sr.id
      WHERE sr.original_sale_id = ?
      GROUP BY sr.id
      ORDER BY sr.id DESC
    `,
    )
    .all(originalSaleId) as any[];

  const getItems = db.prepare(`
    SELECT
      sri.id,
      sri.return_id,
      sri.original_sale_item_id,
      sri.variant_id,
      sri.product_name,
      sri.barcode,
      sri.size,
      sri.color,
      sri.quantity,
      sri.unit_price,
      sri.list_unit_price,
      sri.product_discount_value,
      sri.line_total,

      p.name AS current_product_name,
      pv.barcode AS current_barcode,
      pv.size AS current_size,
      pv.color AS current_color

    FROM sale_return_items sri

    LEFT JOIN product_variants pv
      ON pv.id = sri.variant_id

    LEFT JOIN products p
      ON p.id = pv.product_id

    WHERE sri.return_id = ?

    ORDER BY sri.id ASC
  `);

  return returns.map((item) => ({
    ...item,
    code: `RET-${String(item.id).padStart(5, '0')}`,
    grand_total: item.refund_amount,
    transfer_fee: getCustomerRefundFee('sale_return', Number(item.id)),
    items: getItems.all(item.id),
  }));
}

export function getSaleCancellationAccess(
  saleId: number,
  actorId?: number | null,
) {
  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT
        id,
        user_id,
        CASE
          WHEN user_id = ?
            AND datetime(created_at)
              BETWEEN datetime('now', '-24 hours')
              AND datetime('now')
          THEN 0
          ELSE 1
        END AS requires_admin_password
      FROM sales
      WHERE id = ?
        AND IFNULL(type, 'sale') = 'sale'
      LIMIT 1
      `,
    )
    .get(Number(actorId || 0), Number(saleId)) as
    | {
        id: number;
        user_id: number;
        requires_admin_password: number;
      }
    | undefined;

  if (!row) {
    throw new Error('فاتورة البيع غير موجودة');
  }

  return {
    sale_id: row.id,
    user_id: row.user_id,
    requires_admin_password: Number(row.requires_admin_password || 0) === 1,
  };
}

export function getSaleEditAccess(saleId: number, actorId?: number | null) {
  return getSaleCancellationAccess(saleId, actorId);
}

export function getSaleReturnCancellationAccess(
  returnId: number,
  actorId?: number | null,
) {
  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT
        id,
        user_id,
        CASE
          WHEN user_id = ?
            AND datetime(created_at)
              BETWEEN datetime('now', '-24 hours')
              AND datetime('now')
          THEN 0
          ELSE 1
        END AS requires_admin_password
      FROM sale_returns
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(Number(actorId || 0), Number(returnId)) as
    | {
        id: number;
        user_id: number;
        requires_admin_password: number;
      }
    | undefined;

  if (!row) {
    throw new Error('مرتجع البيع غير موجود');
  }

  return {
    return_id: row.id,
    user_id: row.user_id,
    requires_admin_password: Number(row.requires_admin_password || 0) === 1,
  };
}

export function updateSaleInvoice(input: UpdateSaleInvoiceInput) {
  const db = getDb();

  const saleId = Number(input.sale_id || 0);
  const actorId = Number(input.actor_id || 0);

  if (!saleId) {
    throw new Error('رقم فاتورة البيع غير صحيح');
  }

  if (!actorId) {
    throw new Error('المستخدم غير صحيح');
  }

  const tx = db.transaction(() => {
    const sale = db
      .prepare(
        `
        SELECT *
        FROM sales

        WHERE id = ?
          AND IFNULL(type, 'sale') = 'sale'

        LIMIT 1
        `,
      )
      .get(saleId) as any;

    if (!sale) {
      throw new Error('فاتورة البيع غير موجودة');
    }

    if (sale.cancelled_at) {
      throw new Error('لا يمكن تعديل فاتورة ملغاة');
    }

    if (
      Number(sale.promotion_id || 0) > 0 ||
      Number(sale.promotion_discount_value || 0) > 0
    ) {
      throw new Error('لا يمكن تعديل فاتورة تم إنشاؤها بعرض');
    }

    const editPromotionResult = calculateActivePromotionsForSale(input.items);

    const editPromotionDiscount = Math.max(
      0,
      Number(editPromotionResult.promotion_discount_value || 0),
    );

    if (editPromotionDiscount > 0) {
      throw new Error(
        'لا يمكن تعديل الفاتورة لأن هناك عرضًا نشطًا ينطبق على أصنافها',
      );
    }

    const neutralPromotionIds = editPromotionResult.active_promotions.map(
      (promotion: any) => Number(promotion.id),
    );

    /*
     * لا نعدل فاتورة دخل عليها مرتجع.
     */
    const returnsRow = db
      .prepare(
        `
        SELECT COUNT(*) AS count

        FROM sale_returns

        WHERE original_sale_id = ?
        `,
      )
      .get(saleId) as any;

    if (Number(returnsRow?.count || 0) > 0) {
      throw new Error(
        'لا يمكن تعديل فاتورة لها سجل مرتجعات سابق، حتى لو كان المرتجع ملغيًا',
      );
    }

    /*
     * ولا فاتورة عليها استبدال فعال.
     */
    const exchangesRow = db
      .prepare(
        `
        SELECT COUNT(*) AS count

        FROM sale_exchanges

        WHERE original_sale_id = ?
        `,
      )
      .get(saleId) as any;

    if (Number(exchangesRow?.count || 0) > 0) {
      throw new Error(
        'لا يمكن تعديل فاتورة لها سجل استبدالات سابق، حتى لو كان الاستبدال ملغيًا',
      );
    }

    /*
     * ولا لو العميل دفع عليها دفعة لاحقة.
     */
    const paymentHistoryRow = db
      .prepare(
        `
        SELECT
          (
            SELECT COUNT(*)

            FROM customer_payments cp

            WHERE cp.sale_id = ?
          )
          +
          (
            SELECT COUNT(*)

            FROM customer_payment_batches cpb

            WHERE cpb.sale_id = ?
          ) AS count
        `,
      )
      .get(saleId, saleId) as any;

    if (Number(paymentHistoryRow?.count || 0) > 0) {
      throw new Error(
        'لا يمكن تعديل فاتورة لها سجل دفعات عميل سابق، حتى لو كانت الدفعة ملغاة أو معدلة',
      );
    }

    const businessDate = String(
      sale.business_date || getCurrentBusinessDate(db),
    );

    /*
     * ممنوع تعديل يوم مالي تم تقفيله.
     */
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

    /*
     * لو الفاتورة مرتبطة بشفت:
     * لازم نفس الشفت يكون ما زال مفتوحًا.
     */
    const originalShiftId = Number(sale.shift_id || 0);

    if (originalShiftId > 0) {
      const currentShift = getOpenCashShift();

      if (!currentShift || Number(currentShift.id) !== originalShiftId) {
        throw new Error('لا يمكن تعديل فاتورة من شفت تم إغلاقه');
      }
    }

    const oldCustomerId = Number(sale.customer_id || 0);
    const requestedSalespersonId =
      input.salesperson_id === undefined
        ? sale.salesperson_id == null
          ? null
          : Number(sale.salesperson_id)
        : input.salesperson_id;

    let preservedSalespersonSnapshot: SalespersonSnapshot | undefined;

    if (
      requestedSalespersonId !== null &&
      Number(requestedSalespersonId) === Number(sale.salesperson_id || 0)
    ) {
      const storedName = String(sale.salesperson_name || '').trim();

      const currentSalesperson = storedName
        ? null
        : (db
            .prepare(
              `
            SELECT name

            FROM salespeople

            WHERE id = ?

            LIMIT 1
            `,
            )
            .get(requestedSalespersonId) as
            | {
                name: string;
              }
            | undefined);

      const resolvedName =
        storedName || String(currentSalesperson?.name || '').trim();

      if (!resolvedName) {
        throw new Error('تعذر تحديد البائع التاريخي للفاتورة');
      }

      preservedSalespersonSnapshot = {
        id: Number(requestedSalespersonId),

        name: resolvedName,
      };
    }
    const oldRemainingAmount = Math.max(0, Number(sale.remaining_amount || 0));

    const oldEarnedPoints = Math.max(
      0,
      Number(sale.loyalty_points_earned || 0),
    );

    const oldRedeemedPoints = Math.max(
      0,
      Number(sale.loyalty_points_redeemed || 0),
    );

    /*
     * لو نقاط الفاتورة اتصرفت بالفعل،
     * مينفعش نرجع الفاتورة للخلف.
     */
    if (oldCustomerId && oldEarnedPoints > 0) {
      const customer = db
        .prepare(
          `
          SELECT points_balance

          FROM customers

          WHERE id = ?

          LIMIT 1
          `,
        )
        .get(oldCustomerId) as any;

      const currentPoints = Number(customer?.points_balance || 0);

      if (currentPoints + oldRedeemedPoints < oldEarnedPoints) {
        throw new Error(
          'لا يمكن تعديل الفاتورة لأن نقاطها تم استخدامها بالفعل',
        );
      }
    }

    const oldItems = db
      .prepare(
        `
        SELECT
          variant_id,
          quantity,
          unit_price,
          unit_cost,
          cost_value

        FROM sale_items

        WHERE sale_id = ?
        `,
      )
      .all(saleId) as Array<{
      variant_id: number;
      quantity: number;
      unit_price: number;
      unit_cost: number;
      cost_value: number | null;
    }>;

    const originalVariantIds = new Set(
      oldItems.map((item) => Number(item.variant_id)),
    );

    const storedPayments = db

      .prepare(
        `
        SELECT
          payment_method,
          amount

        FROM sale_payments

        WHERE sale_id = ?
          AND payment_method <> 'split'
          AND amount > 0

        ORDER BY id ASC
        `,
      )
      .all(saleId) as Array<{
      payment_method: string;
      amount: number;
    }>;

    const oldPaidAmount = Math.max(0, Number(sale.paid || 0));

    const oldPayments =
      storedPayments.length > 0
        ? storedPayments
        : oldPaidAmount > 0
          ? [
              {
                payment_method: resolveCashAccount(
                  sale.payment_method || 'cash',
                ),

                amount: oldPaidAmount,
              },
            ]
          : [];

    const previousMethods = [
      sale.payment_method,
      ...oldPayments.map((payment) => payment.payment_method),
    ];

    for (const payment of input.payments?.length
      ? input.payments
      : [{ payment_method: input.payment_method }]) {
      if (payment.payment_method !== 'split') {
        assertPaymentMethodChange(payment.payment_method, previousMethods);
      }
    }

    for (const payment of oldPayments) {
      if (Number(payment.amount || 0) <= 0) {
        continue;
      }

      const reversalShift = resolveFinancialOperationShift(
        actorId,
        [payment.payment_method],
        'لا يمكن تعديل فاتورة تمس درج المحل بدون شفت مفتوح',
      );

      createCashMovement({
        type: 'sale',

        direction: 'out',

        amount: Number(payment.amount),

        payment_method: payment.payment_method,

        reference_id: saleId,

        reference_type: 'sale_edit_reversal',

        notes: `عكس تحصيل الفاتورة #${saleId} قبل التعديل`,

        created_by: actorId,

        business_date: businessDate,

        shift_id: reversalShift?.id ?? null,
      });
    }

    for (const item of oldItems) {
      receiveStockAtCost(db, {
        variant_id: Number(item.variant_id),

        quantity: Number(item.quantity || 0),

        unit_cost: Number(item.unit_cost || 0),

        cost_value: roundCost(
          Number(
            item.cost_value ??
              Number(item.unit_cost || 0) * Number(item.quantity || 0),
          ),
        ),

        reference_id: saleId,

        reference_type: 'sale_edit_reversal',
        created_by: actorId,
        notes: `إرجاع مخزون الفاتورة #${saleId} قبل التعديل`,
      });
    }

    if (oldCustomerId) {
      db.prepare(
        `
        UPDATE customers

        SET
          balance =
            MAX(
              IFNULL(balance, 0) - ?,
              0
            ),

          points_balance =
            MAX(
              IFNULL(points_balance, 0)
              - ?
              + ?,
              0
            ),

          updated_at =
            CURRENT_TIMESTAMP

        WHERE id = ?
        `,
      ).run(
        oldRemainingAmount,
        oldEarnedPoints,
        oldRedeemedPoints,
        oldCustomerId,
      );
    }

    db.prepare(
      `
      DELETE FROM loyalty_transactions
      WHERE sale_id = ?
      `,
    ).run(saleId);

    db.prepare(
      `
      DELETE FROM sales
      WHERE id = ?
      `,
    ).run(saleId);

    const nextCustomerId = Number(input.customer_id || 0);

    const preserveDueDate =
      oldRemainingAmount > 0 && oldCustomerId === nextCustomerId;

    const previousUnitPrices = new Map<number, number>();

    for (const item of oldItems) {
      const variantId = Number(item.variant_id);

      previousUnitPrices.set(
        variantId,
        Math.min(
          Number(item.unit_price || 0),
          previousUnitPrices.get(variantId) ?? Infinity,
        ),
      );
    }

    const nextSaleInput: CreateSaleInput = {
      user_id: actorId,
      salesperson_id: requestedSalespersonId,
      customer_id: input.customer_id ?? null,

      business_date: businessDate,

      promotion_id: null,

      promotion_ids: neutralPromotionIds,

      sub_total: input.sub_total,

      discount_value: input.discount_value,

      grand_total: input.grand_total,

      change_amount: input.change_amount,

      payment_method: input.payment_method,

      payments: input.payments,

      notes: input.notes ?? null,

      loyalty_points_redeemed: input.loyalty_points_redeemed,

      loyalty_discount_value: input.loyalty_discount_value,

      paid: input.paid,

      remaining_amount: input.remaining_amount,

      payment_status: input.payment_status,

      credit_limit_override_approved_by:
        input.credit_limit_override_approved_by ?? null,

      discount_limit_override_approved_by:
        input.discount_limit_override_approved_by ?? null,

      items: input.items,
    };

    const result = createSaleInternal(nextSaleInput, {
      forced_sale_id: saleId,
      allowed_inactive_variant_ids: originalVariantIds,

      shift_id_override: sale.shift_id == null ? null : Number(sale.shift_id),
      invoice_user_id: Number(sale.user_id || 0) || actorId,
      salesperson_snapshot: preservedSalespersonSnapshot,
      created_at: sale.created_at ?? null,

      preserve_due_date: preserveDueDate,

      due_date_override: sale.due_date ?? null,

      previous_discount_percent: discountPercent(
        Number(sale.discount_value || 0),
        Number(sale.sub_total || 0),
      ),
      previous_unit_prices: previousUnitPrices,
    });

    if (oldCustomerId && oldCustomerId !== nextCustomerId) {
      syncCustomerTotalSpent(oldCustomerId);
    }

    return {
      ...result,

      saleId,

      previous_customer_id: oldCustomerId || null,

      edited: true,
    };
  });

  return tx();
}

export function cancelSaleInvoice(input: {
  sale_id: number;
  refund_payment_method?: string | null;

  /*
   * true لو الفلوس اتبعتت للعميل بتحويل عليه رسوم.
   * الإلغاء غالبًا لعملية اتسجلت بالغلط، فالافتراضي بدون رسوم.
   */
  charge_transfer_fee?: boolean;
  reason?: string | null;
  actor_id?: number | null;
}) {
  const db = getDb();

  const saleId = Number(input.sale_id);

  if (!saleId) {
    throw new Error('رقم فاتورة البيع غير صحيح');
  }

  const reason = input.reason?.trim() || 'إلغاء فاتورة بيع';
  const actorId = Number(input.actor_id || 0);

  const isAdmin = isSalesAdmin(actorId);

  const refundAccountOverride = input.refund_payment_method;

  if (refundAccountOverride != null) {
    if (!isAdmin) {
      throw new Error(
        '\u062a\u063a\u064a\u064a\u0631 \u062d\u0633\u0627\u0628 \u0631\u062f \u0627\u0644\u0645\u0628\u0644\u063a \u0645\u062a\u0627\u062d \u0644\u0644\u0645\u062f\u064a\u0631 \u0641\u0642\u0637',
      );
    }

    if (
      !isCashAccountKey(refundAccountOverride) &&
      !isRegisteredCustomFinancialAccount(refundAccountOverride)
    ) {
      throw new Error(
        '\u062d\u0633\u0627\u0628 \u0631\u062f \u0627\u0644\u0645\u0628\u0644\u063a \u063a\u064a\u0631 \u0635\u062d\u064a\u062d',
      );
    }

    assertEnabledPaymentMethod(refundAccountOverride);
  }
  const tx = db.transaction(() => {
    const sale = db
      .prepare(
        `
        SELECT *
        FROM sales
        WHERE id = ?
          AND IFNULL(type, 'sale') = 'sale'
        LIMIT 1
        `,
      )
      .get(saleId) as any;

    if (!sale) {
      throw new Error('فاتورة البيع غير موجودة');
    }

    if (sale.cancelled_at) {
      throw new Error('فاتورة البيع ملغاة بالفعل');
    }

    /*
     * الكاشير لا يلغي فاتورة
     * إلا داخل نفس الشفت الذي
     * تم البيع فيه.
     *
     * الأدمن له Override.
     */
    if (!isAdmin) {
      const saleShiftId = Number(sale.shift_id || 0);

      const currentShift = getOpenCashShift();

      if (
        saleShiftId <= 0 ||
        !currentShift ||
        Number(currentShift.id) !== saleShiftId
      ) {
        throw new Error(
          'لا يمكن إلغاء الفاتورة إلا داخل نفس الشفت الذي تم البيع فيه',
        );
      }
    }

    const returnsRow = db
      .prepare(
        `
        SELECT COUNT(*) AS count
        FROM sale_returns
        WHERE original_sale_id = ?
          AND cancelled_at IS NULL
        `,
      )
      .get(saleId) as any;

    if (Number(returnsRow?.count || 0) > 0) {
      throw new Error('لا يمكن إلغاء الفاتورة قبل إلغاء المرتجعات الخاصة بها');
    }

    const exchangesRow = db
      .prepare(
        `
        SELECT
          COUNT(*) AS count

        FROM sale_exchanges

        WHERE
          original_sale_id = ?

          AND
            cancelled_at
            IS NULL
        `,
      )
      .get(saleId) as {
      count: number;
    };

    if (Number(exchangesRow?.count || 0) > 0) {
      throw new Error('لا يمكن إلغاء الفاتورة بعد وجود عمليات استبدال عليها');
    }

    const laterPayments = db
      .prepare(
        `
        SELECT COUNT(*) AS count

        FROM customer_payments cp

        LEFT JOIN customer_payment_batches b
          ON b.id = cp.batch_id

        WHERE cp.sale_id = ?

          AND (
            cp.batch_id IS NULL
            OR b.cancelled_at IS NULL
          )
        `,
      )
      .get(saleId) as any;

    if (Number(laterPayments?.count || 0) > 0) {
      throw new Error(
        'لا يمكن إلغاء الفاتورة لأنها تحتوي على دفعات عميل لاحقة',
      );
    }

    const items = db
      .prepare(
        `
        SELECT *
        FROM sale_items
        WHERE sale_id = ?
        ORDER BY id ASC
        `,
      )
      .all(saleId) as any[];

    if (items.length === 0) {
      throw new Error('لا توجد أصناف داخل الفاتورة');
    }

    const customerId = Number(sale.customer_id || 0);

    const earnedPoints = Math.max(0, Number(sale.loyalty_points_earned || 0));

    const redeemedPoints = Math.max(
      0,
      Number(sale.loyalty_points_redeemed || 0),
    );

    if (customerId && earnedPoints > 0) {
      const customer = db
        .prepare(
          `
          SELECT points_balance
          FROM customers
          WHERE id = ?
          LIMIT 1
          `,
        )
        .get(customerId) as any;

      const currentPoints = Number(customer?.points_balance || 0);

      if (currentPoints + redeemedPoints < earnedPoints) {
        throw new Error(
          'لا يمكن إلغاء الفاتورة لأن نقاطها تم استخدامها بالفعل',
        );
      }
    }

    const paidAmount = Math.max(0, Number(sale.paid || 0));

    const storedPayments = db
      .prepare(
        `
        SELECT
          payment_method,
          amount

        FROM sale_payments

        WHERE sale_id = ?
          AND payment_method <> 'split'
          AND amount > 0

        ORDER BY id ASC
        `,
      )
      .all(saleId) as Array<{
      payment_method: string;
      amount: number;
    }>;

    const originalRefundPayments =
      storedPayments.length > 0
        ? storedPayments
        : paidAmount > 0
          ? [
              {
                payment_method: sale.payment_method || 'store_cash',

                amount: paidAmount,
              },
            ]
          : [];

    const originalRefundTotal = roundCost(
      preciseSum(originalRefundPayments.map((payment) => payment.amount)),
    );

    if (
      refundAccountOverride &&
      (originalRefundTotal <= 0 ||
        originalRefundTotal !== roundCost(paidAmount))
    ) {
      throw new Error(
        '\u0644\u0627 \u064a\u0645\u0643\u0646 \u062a\u063a\u064a\u064a\u0631 \u062d\u0633\u0627\u0628 \u0627\u0644\u0631\u062f \u0642\u0628\u0644 \u0627\u0644\u062a\u062d\u0642\u0642 \u0645\u0646 \u0642\u064a\u0645\u0629 \u0627\u0644\u0645\u062f\u0641\u0648\u0639',
      );
    }

    const refundPayments = refundAccountOverride
      ? [
          {
            payment_method: refundAccountOverride,
            amount: originalRefundTotal,
          },
        ]
      : originalRefundPayments;

    const refundAccounts = refundPayments
      .filter((payment) => Number(payment.amount || 0) > 0)
      .map((payment) => payment.payment_method);

    const financialShift =
      refundAccounts.length > 0
        ? resolveFinancialOperationShift(
            Number(input.actor_id || 0),
            refundAccounts,
            'لا يمكن إلغاء فاتورة بيع بدون شفت مفتوح',
          )
        : null;

    const openShift =
      financialShift ??
      getAttributableOpenCashShift(Number(input.actor_id || 0));

    const cancellationBusinessDate = resolveFinancialBusinessDate(
      openShift?.id ?? null,
    );

    const remainingAmount = Math.max(0, Number(sale.remaining_amount || 0));

    const grandTotal = Math.max(0, Number(sale.grand_total || 0));

    /*
     * رد المبلغ المدفوع للعميل الآن.
     * الحركة الأصلية تظل محفوظة.
     */
    let transferFeeTotal = 0;

    for (const payment of refundPayments) {
      if (Number(payment.amount || 0) <= 0) {
        continue;
      }

      const refundAccount = resolveCashAccount(payment.payment_method);

      const transferFee = resolveCustomerRefundFee({
        account: refundAccount,
        amount: Number(payment.amount),
        override: input.charge_transfer_fee === true ? undefined : 0,
        isAdmin,
      });

      const refundMovement = createCashMovement({
        type: 'sale',

        direction: 'out',

        amount: Number(payment.amount),

        payment_method: payment.payment_method,

        reference_id: saleId,

        reference_type: 'sale_cancel',

        notes: `رد قيمة فاتورة بيع ملغاة رقم ${saleId}`,

        created_by: input.actor_id ?? null,

        business_date: cancellationBusinessDate,

        shift_id: openShift?.id ?? null,
      });

      recordCustomerRefundFee({
        kind: 'sale_cancel',
        sourceId: saleId,
        movementId: Number(refundMovement.lastInsertRowid),
        amount: Number(payment.amount),
        fee: transferFee,
        account: refundAccount,
        actorId,
        businessDate: cancellationBusinessDate,
        shiftId: openShift?.id ?? null,
      });

      transferFeeTotal = preciseSum([transferFeeTotal, transferFee]);
    }

    for (const item of items) {
      receiveStockAtCost(db, {
        variant_id: Number(item.variant_id),

        quantity: Number(item.quantity || 0),

        unit_cost: Number(item.unit_cost || 0),
        cost_value: roundCost(
          Number(
            item.cost_value ??
              Number(item.unit_cost || 0) * Number(item.quantity || 0),
          ),
        ),
        reference_id: saleId,

        reference_type: 'sale_cancel',
        created_by: input.actor_id ?? null,
        notes: `إرجاع مخزون بسبب إلغاء فاتورة بيع رقم ${saleId}`,
      });
    }

    if (customerId) {
      db.prepare(
        `
        UPDATE customers
        SET
          balance = MAX(
            IFNULL(balance, 0) - ?,
            0
          ),
          points_balance = MAX(
            IFNULL(points_balance, 0)
            - ?
            + ?,
            0
          ),
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
        `,
      ).run(remainingAmount, earnedPoints, redeemedPoints, customerId);

      const pointsAdjustment = redeemedPoints - earnedPoints;

      if (pointsAdjustment !== 0) {
        db.prepare(
          `
          INSERT INTO loyalty_transactions (
            customer_id,
            sale_id,
            type,
            points,
            amount,
            notes
          )
          VALUES (?, ?, 'adjust', ?, ?, ?)
          `,
        ).run(
          customerId,
          saleId,
          pointsAdjustment,
          grandTotal,
          `عكس نقاط بسبب إلغاء فاتورة بيع رقم ${saleId}`,
        );
      }
    }

    db.prepare(
      `
      UPDATE sales
      SET
        cancelled_at = CURRENT_TIMESTAMP,
        cancelled_by = ?,
        cancelled_shift_id = ?,
        cancelled_outside_shift = ?,
        cancel_reason = ?,
        payment_status = 'cancelled',
        remaining_amount = 0
      WHERE id = ?
      `,
    ).run(
      input.actor_id ?? null,
      openShift?.id ?? null,
      openShift ? 0 : 1,
      reason,
      saleId,
    );

    if (customerId) {
      syncCustomerTotalSpent(customerId);
    }

    return {
      ok: true,
      sale_id: saleId,
      refunded_amount: paidAmount,

      refund_payments: refundPayments.map((payment) => ({
        payment_method: resolveCashAccount(payment.payment_method),
        amount: Number(payment.amount),
      })),
      transfer_fee: transferFeeTotal,
      removed_debt: remainingAmount,
      restored_items: items.length,
      cancelled_shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}

export function cancelSaleReturn(input: {
  return_id: number;

  /** true لو الرسوم رجعت أو التحويل ما اتبعتش أصلًا. */
  refund_transfer_fee?: boolean;
  reason?: string | null;
  actor_id?: number | null;
}) {
  const db = getDb();

  const returnId = Number(input.return_id);

  if (!returnId) {
    throw new Error('رقم المرتجع غير صحيح');
  }

  const reason = input.reason?.trim() || 'إلغاء مرتجع بيع';

  const returnCode = `RET-${String(returnId).padStart(5, '0')}`;

  const actorId = Number(input.actor_id || 0);

  const isAdmin = isSalesAdmin(actorId);

  const tx = db.transaction(() => {
    const saleReturn = db
      .prepare(
        `
        SELECT
          sr.*,
          s.grand_total AS sale_grand_total,
          s.paid AS sale_paid,
          s.remaining_amount AS sale_remaining,
          s.cancelled_at AS sale_cancelled_at
        FROM sale_returns sr
        JOIN sales s
          ON s.id = sr.original_sale_id
        WHERE sr.id = ?
        LIMIT 1
        `,
      )
      .get(returnId) as any;

    if (!saleReturn) {
      throw new Error('مرتجع البيع غير موجود');
    }

    if (saleReturn.cancelled_at) {
      throw new Error('مرتجع البيع ملغي بالفعل');
    }

    const returnShiftId = Number(saleReturn.shift_id || 0);

    /*
     * الكاشير فقط هو المقيد
     * بنفس شفت المرتجع.
     *
     * الأدمن يقدر يلغي مرتجع قديم،
     * والإلغاء نفسه يتبع الشفت الحالي
     * إن كان هناك شفت مفتوح.
     */
    if (!isAdmin) {
      const currentShift = getOpenCashShift();

      if (
        returnShiftId <= 0 ||
        !currentShift ||
        Number(currentShift.id) !== returnShiftId
      ) {
        throw new Error('لا يمكن إلغاء المرتجع إلا داخل نفس الشفت الذي تم فيه');
      }
    }

    if (saleReturn.sale_cancelled_at) {
      throw new Error('لا يمكن إلغاء المرتجع لأن الفاتورة الأصلية ملغاة');
    }

    const laterReturn = db
      .prepare(
        `
        SELECT id
        FROM sale_returns
        WHERE original_sale_id = ?
          AND id > ?
          AND cancelled_at IS NULL
        ORDER BY id DESC
        LIMIT 1
        `,
      )
      .get(Number(saleReturn.original_sale_id), returnId) as
      { id: number } | undefined;

    if (laterReturn) {
      const laterCode = `RET-${String(laterReturn.id).padStart(5, '0')}`;

      throw new Error(`يجب إلغاء المرتجع الأحدث ${laterCode} أولًا`);
    }

    /*
     * لازم نحافظ على ترتيب العمليات
     * عبر المرتجعات والاستبدالات معًا.
     *
     * نعتمد على stock_movements.id
     * بدل created_at لأن التوقيت قد يكون
     * متساويًا لنفس الثانية.
     */
    const returnMovement = db
      .prepare(
        `
    SELECT MAX(id) AS max_id

    FROM stock_movements

    WHERE reference_type = 'sale_return'
      AND reference_id = ?
    `,
      )
      .get(returnId) as
      | {
          max_id: number | null;
        }
      | undefined;

    const returnMovementId = Number(returnMovement?.max_id || 0);

    if (!returnMovementId) {
      throw new Error('تعذر التحقق من ترتيب عمليات المرتجع والاستبدال');
    }

    const laterExchange = db
      .prepare(
        `
        SELECT se.id

        FROM sale_exchanges se

        WHERE se.original_sale_id = ?
          AND se.cancelled_at IS NULL

          AND EXISTS (
            SELECT 1

            FROM stock_movements sm

            WHERE sm.reference_type = 'sale_exchange'
              AND sm.reference_id = se.id
              AND sm.id > ?
          )

        ORDER BY se.id DESC

        LIMIT 1
        `,
      )
      .get(Number(saleReturn.original_sale_id), returnMovementId) as
      | {
          id: number;
        }
      | undefined;

    if (laterExchange) {
      throw new Error('يجب إلغاء الاستبدال الأحدث أولًا');
    }

    const loyaltyBeforeCancellation = getSaleCurrentState(
      Number(saleReturn.original_sale_id),
    );

    const items = db
      .prepare(
        `
        SELECT *
        FROM sale_return_items
        WHERE return_id = ?
        ORDER BY id ASC
        `,
      )
      .all(returnId) as any[];

    if (items.length === 0) {
      throw new Error('لا توجد أصناف داخل المرتجع');
    }

    const getCurrentStock = db.prepare(`
      SELECT IFNULL(
        SUM(
          CASE
            WHEN type = 'in'
              THEN quantity
            WHEN type = 'out'
              THEN -quantity
            ELSE 0
          END
        ),
        0
      ) AS stock
      FROM stock_movements
      WHERE variant_id = ?
    `);

    const requiredByVariant = new Map<
      number,
      { quantity: number; productName: string }
    >();

    for (const item of items) {
      const variantId = Number(item.variant_id);
      const previous = requiredByVariant.get(variantId);

      requiredByVariant.set(variantId, {
        quantity: (previous?.quantity ?? 0) + Number(item.quantity || 0),
        productName: String(item.product_name || ''),
      });
    }

    for (const [variantId, required] of requiredByVariant) {
      const stockRow = getCurrentStock.get(variantId) as
        { stock: number } | undefined;

      const currentStock = Number(stockRow?.stock || 0);

      if (currentStock < required.quantity) {
        throw new Error(
          `لا يمكن إلغاء المرتجع لأن مخزون الصنف "${required.productName}" أقل من كمية المرتجع`,
        );
      }
    }

    const restorePromotionUnit = db.prepare(`
        UPDATE sale_promotion_units
        SET
          is_returned = 0,
          updated_at =
            CURRENT_TIMESTAMP
        WHERE id = ?
      `);

    for (const item of items) {
      if (Number(item.promotion_unit_id || 0) > 0) {
        restorePromotionUnit.run(Number(item.promotion_unit_id));
      }
    }

    const cashRow = db
      .prepare(
        `
        SELECT IFNULL(SUM(amount), 0) AS amount
        FROM cash_movements
        WHERE type = 'sale_return'
          AND direction = 'out'
          AND reference_type = 'sale_return'
          AND reference_id = ?
          AND cancelled_at IS NULL
        `,
      )
      .get(returnId) as any;

    const cashRefundAmount =
      saleReturn.cash_refund_amount !== null &&
      saleReturn.cash_refund_amount !== undefined
        ? Number(saleReturn.cash_refund_amount || 0)
        : Number(cashRow?.amount || 0);

    const refundAccount = resolveCashAccount(
      saleReturn.payment_method || 'store_cash',
    );

    const financialShift =
      cashRefundAmount > 0
        ? resolveFinancialOperationShift(
            Number(input.actor_id || 0),
            [refundAccount],
            'لا يمكن إلغاء مرتجع بيع بدون شفت مفتوح',
          )
        : null;

    const openShift =
      financialShift ??
      getAttributableOpenCashShift(Number(input.actor_id || 0));

    const cancellationBusinessDate = resolveFinancialBusinessDate(
      openShift?.id ?? null,
    );

    const settlementRow = db
      .prepare(
        `
        SELECT IFNULL(SUM(amount), 0) AS amount
        FROM customer_payments
        WHERE sale_id = ?
          AND notes LIKE ?
        `,
      )
      .get(
        Number(saleReturn.original_sale_id),
        `تسوية مديونية بسبب مرتجع ${returnCode}%`,
      ) as any;

    const debtReductionAmount =
      saleReturn.debt_reduction_amount !== null &&
      saleReturn.debt_reduction_amount !== undefined
        ? Number(saleReturn.debt_reduction_amount || 0)
        : Number(settlementRow?.amount || 0);

    /*
     * عكس رد الكاش:
     * الكاش يرجع للحساب.
     */
    if (cashRefundAmount > 0) {
      createCashMovement({
        type: 'sale_return',
        direction: 'in',
        amount: cashRefundAmount,
        payment_method: refundAccount,
        reference_id: returnId,
        reference_type: 'sale_return_cancel',
        notes: `عكس مرتجع بيع ملغي ${returnCode}`,
        created_by: input.actor_id ?? null,
        business_date: cancellationBusinessDate,
        shift_id: openShift?.id ?? null,
      });
    }

    const transferFeeRefunded =
      input.refund_transfer_fee === true &&
      refundCustomerRefundFee({
        kind: 'sale_return',
        sourceId: returnId,
        actorId,
        reason,
      });

    for (const item of items) {
      issueStockForCostReversal(db, {
        business_date: cancellationBusinessDate,

        variant_id: Number(item.variant_id),

        quantity: Number(item.quantity || 0),

        /*
         * إلغاء المرتجع يعكس نفس
         * القيمة التي دخل بها المرتجع.
         */
        unit_cost: Number(item.unit_cost || 0),
        cost_value: roundCost(
          Number(
            item.cost_value ??
              Number(item.unit_cost || 0) * Number(item.quantity || 0),
          ),
        ),
        reference_id: returnId,

        reference_type: 'sale_return_cancel',
        created_by: input.actor_id ?? null,
        notes: `عكس مخزون مرتجع بيع ملغي ${returnCode}`,
      });
    }

    const saleId = Number(saleReturn.original_sale_id);

    if (saleReturn.customer_id && debtReductionAmount > 0) {
      const maxRemaining = Math.max(
        0,
        Number(saleReturn.sale_grand_total || 0) -
          Number(saleReturn.sale_paid || 0),
      );

      const newRemaining = Math.min(
        maxRemaining,
        Math.max(
          0,
          Number(saleReturn.sale_remaining || 0) + debtReductionAmount,
        ),
      );

      const newStatus =
        newRemaining <= 0
          ? 'paid'
          : Number(saleReturn.sale_paid || 0) > 0
            ? 'partial'
            : 'unpaid';

      db.prepare(
        `
        UPDATE sales
        SET
          remaining_amount = ?,
          payment_status = ?
        WHERE id = ?
        `,
      ).run(newRemaining, newStatus, saleId);

      db.prepare(
        `
        UPDATE customers
        SET
          balance =
            IFNULL(balance, 0) + ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
        `,
      ).run(debtReductionAmount, Number(saleReturn.customer_id));

      /*
       * دي حركة داخلية أنشأها المرتجع نفسه،
       * مش دفعة حقيقية من العميل.
       */
      db.prepare(
        `
        DELETE FROM customer_payments
        WHERE sale_id = ?
          AND notes LIKE ?
        `,
      ).run(saleId, `تسوية مديونية بسبب مرتجع ${returnCode}%`);
    }

    const beforeEarned = Number(
      loyaltyBeforeCancellation.financials.current_loyalty_points_earned || 0,
    );

    const nextNetTotal = Math.max(
      0,
      roundMoney(
        loyaltyBeforeCancellation.financials.current_grand_total -
          loyaltyBeforeCancellation.financials.total_return_value +
          Number(saleReturn.refund_amount || 0),
      ),
    );

    const targetEarned = calculateSaleEarnedPoints(
      loyaltyBeforeCancellation,
      nextNetTotal,
      beforeEarned +
        Math.max(0, Number(saleReturn.loyalty_points_reversed || 0)),
    );

    const reversedPoints = Math.round(targetEarned - beforeEarned);

    if (saleReturn.customer_id && reversedPoints !== 0) {
      if (reversedPoints < 0) {
        const customer = db
          .prepare('SELECT points_balance FROM customers WHERE id = ? LIMIT 1')
          .get(Number(saleReturn.customer_id)) as
          { points_balance: number } | undefined;

        if (Number(customer?.points_balance || 0) + reversedPoints < 0) {
          throw new Error('رصيد نقاط العميل غير كافٍ لتسوية إلغاء المرتجع');
        }
      }

      db.prepare(
        `
        UPDATE customers
        SET
          points_balance = IFNULL(points_balance, 0) + ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `,
      ).run(reversedPoints, Number(saleReturn.customer_id));

      db.prepare(
        `
        INSERT INTO loyalty_transactions (
          customer_id,
          sale_id,
          type,
          points,
          amount,
          notes
        )
        VALUES (?, ?, 'adjust', ?, ?, ?)
      `,
      ).run(
        Number(saleReturn.customer_id),
        saleId,
        reversedPoints,
        Number(saleReturn.refund_amount || 0),
        `تسوية نقاط بسبب إلغاء المرتجع ${returnCode}`,
      );
    }

    db.prepare(
      `
      UPDATE sale_returns
      SET
        cancelled_at = CURRENT_TIMESTAMP,
        cancelled_by = ?,
        cancelled_shift_id = ?,
        cancelled_outside_shift = ?,
        cancel_reason = ?
      WHERE id = ?
      `,
    ).run(
      input.actor_id ?? null,
      openShift?.id ?? null,
      openShift ? 0 : 1,
      reason,
      returnId,
    );

    /*
     * توافق المرتجعات القديمة:
     *
     * بعض المرتجعات اتسجلت قبل وجود
     * Unit Snapshots، وبالتالي
     * promotion_unit_id = NULL.
     *
     * عند تجهيز الوحدات لاحقًا، النظام
     * يحجز أول N وحدات كمرتجعة.
     *
     * بعد إلغاء مرتجع قديم، نعيد مزامنة
     * هذه الوحدات مع المرتجعات القديمة
     * التي لا تزال نشطة.
     *
     * لا نعدل أي وحدة مرتبطة بمرتجع
     * حديث نشط، حفاظًا على الربط الدقيق.
     */

    const affectedLegacyItemIds = new Set(
      items
        .filter((item) => Number(item.promotion_unit_id || 0) === 0)
        .map((item) => Number(item.original_sale_item_id))
        .filter((id) => Number.isInteger(id) && id > 0),
    );

    if (affectedLegacyItemIds.size > 0) {
      const getRemainingLegacyQuantity = db.prepare(`
        SELECT
          COALESCE(SUM(sri.quantity), 0) AS quantity

        FROM sale_return_items sri

        JOIN sale_returns sr
          ON sr.id = sri.return_id

        WHERE sr.original_sale_id = ?
          AND sr.cancelled_at IS NULL
          AND sri.original_sale_item_id = ?
          AND (
            sri.promotion_unit_id IS NULL
            OR sri.promotion_unit_id = 0
          )
      `);

      const getAvailableSnapshotUnits = db.prepare(`
        SELECT spu.id

        FROM sale_promotion_units spu

        WHERE spu.sale_id = ?
          AND spu.original_sale_item_id = ?
          AND spu.promotion_group_id LIKE 'regular:%'

          AND NOT EXISTS (
            SELECT 1

            FROM sale_return_items sri

            JOIN sale_returns sr
              ON sr.id = sri.return_id

            WHERE sr.original_sale_id = spu.sale_id
              AND sr.cancelled_at IS NULL
              AND sri.promotion_unit_id = spu.id
          )

        ORDER BY spu.id ASC
      `);

      const updateLegacyUnit = db.prepare(`
        UPDATE sale_promotion_units

        SET
          is_returned = ?,
          updated_at = CURRENT_TIMESTAMP

        WHERE id = ?
          AND sale_id = ?
      `);

      for (const itemId of affectedLegacyItemIds) {
        const remaining = getRemainingLegacyQuantity.get(saleId, itemId) as {
          quantity: number;
        };

        const remainingQuantity = Number(remaining?.quantity || 0);

        const units = getAvailableSnapshotUnits.all(saleId, itemId) as Array<{
          id: number;
        }>;

        /*
         * فاتورة Legacy بدون وحدات:
         * مفيش Snapshot محتاج يتعدل.
         */
        if (units.length === 0 && remainingQuantity === 0) {
          continue;
        }

        if (
          !Number.isInteger(remainingQuantity) ||
          remainingQuantity < 0 ||
          remainingQuantity > units.length
        ) {
          throw new Error(
            'بيانات المرتجعات القديمة لا تتطابق مع وحدات الفاتورة',
          );
        }

        /*
         * أول N وحدات تظل مرتبطة
         * بالمرتجعات القديمة النشطة.
         *
         * باقي الوحدات ترجع متاحة.
         */
        for (let index = 0; index < units.length; index += 1) {
          updateLegacyUnit.run(
            index < remainingQuantity ? 1 : 0,
            units[index].id,
            saleId,
          );
        }
      }
    }

    if (saleReturn.customer_id) {
      syncCustomerTotalSpent(Number(saleReturn.customer_id));
    }

    return {
      ok: true,
      return_id: returnId,
      sale_id: saleId,
      cash_restored: cashRefundAmount,
      transfer_fee_refunded: transferFeeRefunded,
      debt_restored: debtReductionAmount,
      items_count: items.length,
      cancelled_shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}

export function listSaleReturns(input?: {
  search?: string;
  payment_method?: string | null;
  date_from?: string;
  date_to?: string;
  date_basis?: OperationDateBasis;
  shift_id?: number | null;
  limit?: number;
  offset?: number;
  actor_id?: number | null;
}) {
  const db = getDb();

  const search = input?.search?.trim() || '';
  const paymentMethod = String(input?.payment_method || '').trim();
  const limit = Math.min(Math.max(Number(input?.limit || 50), 1), 200);
  const offset = Math.max(Number(input?.offset || 0), 0);
  const actorId = Number(input?.actor_id || 0);

  const where: string[] = [];
  const params: any[] = [];

  const invoiceNumberMatch = search.match(/^#\s*(\d+)$/);

  const returnCodeMatch = search.match(/^RET-\s*(\d+)$/i);

  if (invoiceNumberMatch) {
    where.push('sr.original_sale_id = ?');

    params.push(Number(invoiceNumberMatch[1]));
  } else if (returnCodeMatch) {
    where.push('sr.id = ?');

    params.push(Number(returnCodeMatch[1]));
  } else if (search) {
    where.push(`
      (
        CAST(sr.id AS TEXT) LIKE ?
        OR CAST(sr.original_sale_id AS TEXT) LIKE ?
        OR c.name LIKE ?
        OR c.phone LIKE ?
        OR u.name LIKE ?
        OR IFNULL(sr.reason, '') LIKE ?
      )
    `);

    const q = `%${search}%`;
    params.push(q, q, q, q, q, q);
  }

  if (paymentMethod) {
    const paymentAccount = resolveCashAccount(paymentMethod);

    where.push(`
      IFNULL(sr.cash_refund_amount, 0) > 0
      AND sr.payment_method = ?
    `);

    params.push(paymentAccount);
  }

  appendOperationDateFilters(where, params, 'sr', input);

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `
      SELECT
        sr.id,
        sr.original_sale_id,
        sr.customer_id,
        sr.user_id,
        sr.shift_id,
        ${operationAccountingDateSql('sr')} AS accounting_date,
        sr.sub_total,
        sr.list_sub_total,
        sr.product_discount_value,
        sr.loyalty_discount_value,
        sr.refund_amount,
        sr.debt_reduction_amount,
        sr.cash_refund_amount,
        sr.payment_method,
        sr.reason,
        sr.notes,
        sr.cancelled_at,
        sr.cancelled_by,
        sr.cancel_reason,
        sr.cancelled_shift_id,
        sr.replacement_return_id,
        EXISTS (
          SELECT 1 FROM sale_returns previous
          WHERE previous.replacement_return_id = sr.id
        ) AS is_replacement,
        CASE
          WHEN sr.user_id = ?
            AND datetime(sr.created_at)
              BETWEEN datetime('now', '-24 hours')
              AND datetime('now')
          THEN 0
          ELSE 1
        END AS requires_admin_password,
        sr.loyalty_points_reversed,
        sr.created_at,
        c.name AS customer_name,
        c.phone AS customer_phone,
        u.name AS cashier_name,

        IFNULL((
          SELECT COUNT(*)
          FROM activity_logs print_log
          WHERE print_log.entity = 'sales'
            AND print_log.entity_id = sr.original_sale_id
            AND print_log.action = 'sale_printed'
        ), 0) AS print_count,

        COUNT(sri.id) AS items_count,
        IFNULL(SUM(sri.quantity), 0) AS total_quantity
      FROM sale_returns sr
      LEFT JOIN customers c ON c.id = sr.customer_id
      LEFT JOIN users u ON u.id = sr.user_id
      LEFT JOIN sale_return_items sri ON sri.return_id = sr.id
      ${whereSql}
      GROUP BY sr.id
      ORDER BY sr.id DESC
      LIMIT ?
      OFFSET ?
    `,
    )
    .all(actorId, ...params, limit, offset);

  const totalRow = db
    .prepare(
      `
      SELECT COUNT(*) AS total
      FROM sale_returns sr
      LEFT JOIN customers c ON c.id = sr.customer_id
      LEFT JOIN users u ON u.id = sr.user_id
      ${whereSql}
    `,
    )
    .get(...params) as { total: number };

  return {
    rows: (rows as any[]).map((row) => ({
      ...row,
      code: `RET-${String(row.id).padStart(5, '0')}`,
      transfer_fee: getCustomerRefundFee('sale_return', Number(row.id)),
    })),
    total: totalRow.total,
    limit,
    offset,
  };
}
