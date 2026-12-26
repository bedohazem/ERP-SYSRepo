import { financialAccountInputValues } from '../database/repositories/financial-accounts.repo';
import { assertEnabledPaymentMethod } from '../database/repositories/payment-method-settings.repo';
import { getDb } from '../database/db';

import {
  updateSaleReturn,
  updateSaleExchange,
} from '../database/repositories/sales-corrections.repo';
import {
  previewSaleReturnCorrection,
  previewSaleExchangeCorrection,
} from '../database/repositories/sales-correction-preview.repo';
import { ipcMain } from 'electron';
import {
  getSaleAuditItems,
  getSaleAuditIdentity,
  getSaleAuditPayments,
  getReturnAuditItems,
  getReturnAuditPaymentMethod,
  getExchangeAuditItems,
} from '../database/repositories/financial-audit';
import { CASH_ACCOUNT_KEYS } from '../../shared/cash-accounts';
import { normalizeSupplierTransferFee } from '../../shared/supplier-transfer-fee';
import {
  logAction,
  runCriticalActionWithAudit,
  type ActionLogInput,
} from './activity-helper';
import { requireAuthenticatedUser, requirePermission } from '../auth-session';
import {
  createSale,
  getSaleReceipt,
  listSales,
  createSaleReturn,
  getSaleReturnHistory,
  cancelSaleInvoice,
  cancelSaleReturn,
  listSaleReturns,
  getSaleCancellationAccess,
  getSaleReturnCancellationAccess,
  getSaleEditAccess,
  updateSaleInvoice,
  CreditLimitExceededError,
  getSaleAuditTrail,
} from '../database/repositories/sales.repo';
import { DiscountLimitExceededError } from '../database/repositories/sales-discount-limit.repo';
import { getAttributableOpenCashShift } from '../database/repositories/cash-shifts.repo';
import {
  getVariantByBarcode,
  searchSaleVariants,
} from '../database/repositories/product.repo';
import {
  cancelSaleExchange,
  createSaleExchange,
  getSaleExchangeCancellationAccess,
  getSaleExchangeState,
  listSaleExchanges,
} from '../database/repositories/sales-exchange.repo';
import {
  requireAdmin,
  requireAdminApprovalForActor,
} from './permission-helper';
import {
  optionalBooleanValue,
  optionalEnumValue,
  optionalNonNegativeInteger,
  optionalNonNegativeNumber,
  optionalPositiveInteger,
  optionalStringValue,
  optionalTrimmedString,
  requireArrayInput,
  requireEnumValue,
  requireNonNegativeNumber,
  requireObjectInput,
  requirePositiveInteger,
  requirePositiveNumber,
  requireTrimmedString,
  optionalNonNegativeMoney,
  requireNonNegativeMoney,
  requirePositiveMoney,
  optionalDateOnly,
} from './input-validation';
import { getSaleCurrentState } from '../database/repositories/sales-current-state.repo';
import {
  createHeldSale,
  deleteHeldSale,
  getHeldSale,
  listHeldSales,
} from '../database/repositories/held-sales.repo';
import {
  createSalesperson,
  listSalespeople,
  setSalespersonActive,
  updateSalesperson,
  getSalespeoplePerformance,
  setSalespersonMonthlyTarget,
  getSalespersonAuditSnapshot,
  getSalespersonTargetAuditSnapshot,
} from '../database/repositories/salespeople.repo';
import { protectSalesCostData } from './sales-cost-protection';
import { getSalePrintHistory } from '../database/repositories/sale-print.repo';

const SALE_PAYMENT_METHOD_VALUES = [
  'cash',
  'card',
  'wallet',
  'bank',
  'bank_transfer',

  'store_cash',
  'store_safe',
  'owner_cash',
  'owner_bank',
  'owner_vodafone',
  'fawry_machine',

  'split',
] as const;

const SALE_PAYMENT_ENTRY_METHOD_VALUES = [
  'cash',
  'card',
  'wallet',
  'bank',
  'bank_transfer',

  'store_cash',
  'store_safe',
  'owner_cash',
  'owner_bank',
  'owner_vodafone',
  'fawry_machine',
] as const;

const SALE_PAYMENT_STATUS_VALUES = ['paid', 'partial', 'unpaid'] as const;
const SALE_LIST_PAYMENT_FILTER_VALUES = ['all', 'paid', 'unpaid'] as const;

const OPERATION_DATE_BASIS_VALUES = ['created', 'business'] as const;

const SALE_EXCHANGE_STATUS_VALUES = ['all', 'active', 'cancelled'] as const;
const HELD_SALE_DISCOUNT_TYPES = ['amount', 'percent'] as const;

const HELD_SALE_DELETE_MODES = ['resumed', 'discarded'] as const;

function optionalSaleDate(value: unknown): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (value === null || value === '') {
    return null;
  }

  if (typeof value !== 'string') {
    throw new Error('تاريخ البيع غير صحيح');
  }

  const date = value.trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('تاريخ البيع غير صحيح');
  }

  return date;
}

function normalizeSaleWriteInput(input: unknown) {
  const payload = requireObjectInput(input, 'بيانات فاتورة البيع');

  const rawItems = requireArrayInput(payload.items, 'أصناف فاتورة البيع', 500);

  if (rawItems.length === 0) {
    throw new Error('أصناف فاتورة البيع مطلوبة');
  }

  const items = rawItems.map((rawItem) => {
    const item = requireObjectInput(rawItem, 'بيانات صنف البيع');

    const unitPrice = requireNonNegativeMoney(item.unit_price, 'سعر صنف البيع');

    const listUnitPrice =
      optionalNonNegativeMoney(item.list_unit_price, 'سعر الصنف قبل الخصم') ??
      unitPrice;

    if (listUnitPrice < unitPrice) {
      throw new Error('سعر الصنف قبل الخصم لا يمكن أن يكون أقل من سعر البيع');
    }

    return {
      variant_id: requirePositiveInteger(item.variant_id, 'رقم صنف البيع'),

      product_name: requireTrimmedString(
        item.product_name,
        'اسم صنف البيع',
        300,
      ),

      barcode: optionalStringValue(item.barcode, 'باركود صنف البيع', 200),

      size: optionalStringValue(item.size, 'مقاس صنف البيع', 100),

      color: optionalStringValue(item.color, 'لون صنف البيع', 100),

      quantity: requirePositiveNumber(item.quantity, 'كمية صنف البيع'),

      unit_price: unitPrice,

      list_unit_price: listUnitPrice,
    };
  });

  const paymentMethod = requireEnumValue(
    payload.payment_method === undefined ||
      payload.payment_method === null ||
      payload.payment_method === ''
      ? 'cash'
      : payload.payment_method,

    financialAccountInputValues(SALE_PAYMENT_METHOD_VALUES),

    'طريقة دفع فاتورة البيع',
  );

  const payments =
    payload.payments === undefined || payload.payments === null
      ? undefined
      : requireArrayInput(payload.payments, 'وسائل دفع فاتورة البيع', 10).map(
          (rawPayment) => {
            const payment = requireObjectInput(
              rawPayment,
              'بيانات وسيلة الدفع',
            );

            return {
              payment_method: requireEnumValue(
                payment.payment_method,
                financialAccountInputValues(SALE_PAYMENT_ENTRY_METHOD_VALUES),
                'طريقة الدفع',
              ),

              amount: requirePositiveMoney(payment.amount, 'مبلغ وسيلة الدفع'),
            };
          },
        );

  if (paymentMethod === 'split' && (!payments || payments.length < 2)) {
    throw new Error('الدفع المتعدد يحتاج وسيلتي دفع على الأقل');
  }

  const promotionIds =
    payload.promotion_ids === undefined || payload.promotion_ids === null
      ? undefined
      : requireArrayInput(payload.promotion_ids, 'العروض', 100).map((id) =>
          requirePositiveInteger(id, 'رقم العرض'),
        );

  return {
    customer_id: optionalPositiveInteger(payload.customer_id, 'رقم العميل'),
    salesperson_id: optionalPositiveInteger(
      payload.salesperson_id,
      'رقم البائع',
    ),
    business_date: optionalSaleDate(payload.business_date),

    promotion_id: optionalPositiveInteger(payload.promotion_id, 'رقم العرض'),

    promotion_ids: promotionIds,

    sub_total:
      optionalNonNegativeMoney(
        payload.sub_total,
        'إجمالي الفاتورة قبل الخصم',
      ) ?? 0,

    discount_value:
      optionalNonNegativeMoney(payload.discount_value, 'قيمة الخصم') ?? 0,

    grand_total:
      optionalNonNegativeMoney(payload.grand_total, 'إجمالي فاتورة البيع') ?? 0,

    change_amount:
      optionalNonNegativeMoney(payload.change_amount, 'الباقي للعميل') ?? 0,

    payment_method: paymentMethod,

    payments,

    notes: optionalTrimmedString(payload.notes, 'ملاحظات فاتورة البيع', 2000),

    loyalty_points_redeemed: optionalNonNegativeInteger(
      payload.loyalty_points_redeemed,
      'نقاط الولاء المستخدمة',
    ),

    loyalty_discount_value: optionalNonNegativeMoney(
      payload.loyalty_discount_value,
      'خصم نقاط الولاء',
    ),

    paid: optionalNonNegativeMoney(payload.paid, 'المبلغ المدفوع'),

    remaining_amount: optionalNonNegativeMoney(
      payload.remaining_amount,
      'المبلغ المتبقي',
    ),

    payment_status: optionalEnumValue(
      payload.payment_status,
      SALE_PAYMENT_STATUS_VALUES,
      'حالة دفع الفاتورة',
    ),

    items,

    credit_limit_override_requested: optionalBooleanValue(
      payload.credit_limit_override_requested,
      'طلب تجاوز الحد الائتماني',
    ),

    discount_limit_override_requested: optionalBooleanValue(
      payload.discount_limit_override_requested,
      'طلب تجاوز حد الخصم',
    ),

    admin_username: optionalStringValue(
      payload.admin_username,
      'اسم مستخدم المدير',
      128,
    ),

    admin_password: optionalStringValue(
      payload.admin_password,
      'كلمة مرور المدير',
      256,
    ),
  };
}

function normalizeSaleUpdateInput(input: unknown) {
  const payload = requireObjectInput(input, 'بيانات تعديل فاتورة البيع');

  return {
    ...normalizeSaleWriteInput(payload),

    sale_id: requirePositiveInteger(payload.sale_id, 'رقم فاتورة البيع'),

    reason: requireTrimmedString(payload.reason, 'سبب تعديل فاتورة البيع', 500),
  };
}

function normalizeHeldSaleInput(input: unknown) {
  const payload = requireObjectInput(input, 'بيانات الفاتورة المعلقة');

  const rawItems = requireArrayInput(
    payload.items,
    'أصناف الفاتورة المعلقة',
    500,
  );

  if (rawItems.length === 0) {
    throw new Error('لا يمكن تعليق فاتورة فارغة');
  }

  const discountType =
    payload.discount_type === undefined ||
    payload.discount_type === null ||
    payload.discount_type === ''
      ? 'amount'
      : requireEnumValue(
          payload.discount_type,
          HELD_SALE_DISCOUNT_TYPES,
          'نوع خصم الفاتورة المعلقة',
        );

  const discountValue =
    discountType === 'amount'
      ? (optionalNonNegativeMoney(
          payload.discount_value,
          'قيمة خصم الفاتورة المعلقة',
        ) ?? 0)
      : (optionalNonNegativeNumber(
          payload.discount_value,
          'نسبة خصم الفاتورة المعلقة',
        ) ?? 0);

  if (discountType === 'percent' && discountValue > 100) {
    throw new Error('نسبة الخصم لا يمكن أن تتجاوز 100%');
  }

  return {
    customer_id: optionalPositiveInteger(payload.customer_id, 'رقم العميل'),

    salesperson_id: optionalPositiveInteger(
      payload.salesperson_id,
      'رقم البائع',
    ),

    title: optionalTrimmedString(payload.title, 'اسم الفاتورة المعلقة', 200),

    discount_type: discountType,

    discount_value: discountValue,

    notes: optionalTrimmedString(
      payload.notes,
      'ملاحظات الفاتورة المعلقة',
      2000,
    ),

    items: rawItems.map((rawItem) => {
      const item = requireObjectInput(rawItem, 'بيانات صنف الفاتورة المعلقة');

      return {
        variant_id: requirePositiveInteger(
          item.variant_id,
          'رقم صنف الفاتورة المعلقة',
        ),

        quantity: requirePositiveNumber(
          item.quantity,
          'كمية صنف الفاتورة المعلقة',
        ),
      };
    }),
  };
}

function normalizeHeldSaleDeleteInput(input: unknown) {
  const payload = requireObjectInput(input, 'بيانات حذف الفاتورة المعلقة');

  return {
    held_sale_id: requirePositiveInteger(
      payload.held_sale_id,
      'رقم الفاتورة المعلقة',
    ),

    mode: requireEnumValue(
      payload.mode,
      HELD_SALE_DELETE_MODES,
      'وضع حذف الفاتورة المعلقة',
    ),
  };
}

/** رسوم رد فلوس العميل: غير مرسلة = المحسوبة من إعدادات الحساب. */
function optionalTransferFee(value: unknown): number | undefined {
  return value === undefined || value === null
    ? undefined
    : normalizeSupplierTransferFee(value);
}

function normalizeSaleReturnInput(input: unknown) {
  const payload = requireObjectInput(input, 'بيانات مرتجع البيع');

  const rawItems = requireArrayInput(payload.items, 'أصناف مرتجع البيع', 500);

  if (rawItems.length === 0) {
    throw new Error('لا توجد أصناف للمرتجع');
  }

  return {
    original_sale_id: requirePositiveInteger(
      payload.original_sale_id,
      'رقم الفاتورة الأصلية',
    ),

    reason: optionalTrimmedString(payload.reason, 'سبب المرتجع', 500),

    refund_payment_method: optionalEnumValue(
      payload.refund_payment_method,
      financialAccountInputValues(SALE_PAYMENT_ENTRY_METHOD_VALUES),
      'طريقة رد قيمة المرتجع',
    ),

    transfer_fee: optionalTransferFee(payload.transfer_fee),

    items: rawItems.map((rawItem) => {
      const item = requireObjectInput(rawItem, 'بيانات صنف المرتجع');

      return {
        sale_item_id: requirePositiveInteger(
          item.sale_item_id,
          'رقم بند الفاتورة',
        ),

        variant_id: requirePositiveInteger(item.variant_id, 'رقم صنف المرتجع'),

        quantity: requirePositiveNumber(item.quantity, 'كمية المرتجع'),
      };
    }),
  };
}

function normalizeSaleExchangeInput(input: unknown) {
  const payload = requireObjectInput(input, 'بيانات استبدال البيع');

  const rawItems = requireArrayInput(payload.items, 'أصناف الاستبدال', 500);

  if (rawItems.length === 0) {
    throw new Error('لا توجد أصناف للاستبدال');
  }

  const exchangeDiscountType =
    payload.discount_type == null || payload.discount_type === ''
      ? 'amount'
      : requireEnumValue(
          payload.discount_type,
          HELD_SALE_DISCOUNT_TYPES,
          'نوع خصم الاستبدال',
        );
  const exchangeDiscountInput =
    exchangeDiscountType === 'percent'
      ? (optionalNonNegativeNumber(
          payload.discount_input,
          'نسبة خصم الاستبدال',
        ) ?? 0)
      : (optionalNonNegativeMoney(
          payload.discount_input,
          'قيمة خصم الاستبدال',
        ) ?? 0);
  if (exchangeDiscountType === 'percent' && exchangeDiscountInput > 100) {
    throw new Error('نسبة خصم الاستبدال لا يمكن أن تتجاوز 100%');
  }

  return {
    original_sale_id: requirePositiveInteger(
      payload.original_sale_id,
      'رقم الفاتورة الأصلية',
    ),

    payment_method: optionalEnumValue(
      payload.payment_method,
      financialAccountInputValues(SALE_PAYMENT_ENTRY_METHOD_VALUES),
      'طريقة دفع فرق الاستبدال',
    ),

    transfer_fee: optionalTransferFee(payload.transfer_fee),

    reason: optionalTrimmedString(payload.reason, 'سبب الاستبدال', 500),

    discount_type: exchangeDiscountType,
    discount_input: exchangeDiscountInput,

    discount_limit_override_requested: optionalBooleanValue(
      payload.discount_limit_override_requested,
      'طلب تجاوز حد الخصم',
    ),

    admin_username: optionalStringValue(
      payload.admin_username,
      'اسم مستخدم المدير',
      200,
    ),

    admin_password: optionalStringValue(
      payload.admin_password,
      'كلمة مرور المدير',
      256,
    ),

    items: rawItems.map((rawItem) => {
      const item = requireObjectInput(rawItem, 'بيانات صنف الاستبدال');

      return {
        promotion_unit_id: requirePositiveInteger(
          item.promotion_unit_id,
          'رقم قطعة الاستبدال',
        ),

        new_variant_id: requirePositiveInteger(
          item.new_variant_id,
          'رقم الصنف البديل',
        ),
      };
    }),
  };
}

function getReturnCorrectionInput(input: unknown) {
  const data = requireObjectInput(input, 'بيانات تعديل المرتجع');

  const returnId = requirePositiveInteger(data.return_id, 'رقم المرتجع');

  const existing = getDb()
    .prepare('SELECT original_sale_id FROM sale_returns WHERE id = ?')
    .get(returnId) as { original_sale_id: number } | undefined;

  if (!existing) {
    throw new Error('مرتجع البيع غير موجود');
  }

  const normalized = normalizeSaleReturnInput({
    ...data,
    original_sale_id: existing.original_sale_id,
  });

  return {
    return_id: returnId,
    edit_reason: requireTrimmedString(data.edit_reason, 'سبب التعديل', 500),
    reason: normalized.reason,
    refund_payment_method: normalized.refund_payment_method,
    transfer_fee: normalized.transfer_fee,
    items: normalized.items,
    admin_username: optionalStringValue(
      data.admin_username,
      'اسم مستخدم المدير',
      200,
    ),
    admin_password: optionalStringValue(
      data.admin_password,
      'كلمة مرور المدير',
      256,
    ),
  };
}

function getExchangeCorrectionInput(input: unknown) {
  const data = requireObjectInput(input, 'بيانات تعديل الاستبدال');

  const exchangeId = requirePositiveInteger(data.exchange_id, 'رقم الاستبدال');

  const existing = getDb()
    .prepare(
      'SELECT original_sale_id, discount_type, discount_input FROM sale_exchanges WHERE id = ?',
    )
    .get(exchangeId) as
    | {
        original_sale_id: number;
        discount_type: 'amount' | 'percent' | null;
        discount_input: number | null;
      }
    | undefined;

  if (!existing) {
    throw new Error('عملية الاستبدال غير موجودة');
  }

  const normalized = normalizeSaleExchangeInput({
    ...data,
    original_sale_id: existing.original_sale_id,
    discount_type: data.discount_type ?? existing.discount_type ?? 'amount',
    discount_input: data.discount_input ?? existing.discount_input ?? 0,
  });

  return {
    exchange_id: exchangeId,
    edit_reason: requireTrimmedString(data.edit_reason, 'سبب التعديل', 500),
    reason: normalized.reason,
    payment_method: normalized.payment_method,
    transfer_fee: normalized.transfer_fee,
    discount_type: normalized.discount_type,
    discount_input: normalized.discount_input,
    discount_limit_override_requested:
      normalized.discount_limit_override_requested,
    items: normalized.items,
    admin_username: optionalStringValue(
      data.admin_username,
      'اسم مستخدم المدير',
      200,
    ),
    admin_password: optionalStringValue(
      data.admin_password,
      'كلمة مرور المدير',
      256,
    ),
  };
}

function normalizeSaleCancellationInput(input: unknown) {
  const payload = requireObjectInput(input, 'بيانات إلغاء فاتورة البيع');

  return {
    sale_id: requirePositiveInteger(payload.sale_id, 'رقم فاتورة البيع'),

    reason: requireTrimmedString(payload.reason, 'سبب إلغاء فاتورة البيع', 500),

    refund_payment_method: optionalEnumValue(
      payload.refund_payment_method,
      financialAccountInputValues(CASH_ACCOUNT_KEYS),
      '\u062d\u0633\u0627\u0628 \u0631\u062f \u0627\u0644\u0645\u0628\u0644\u063a',
    ),

    charge_transfer_fee: optionalBooleanValue(
      payload.charge_transfer_fee,
      'تسجيل رسوم تحويل المبلغ المردود',
    ),

    admin_username: optionalStringValue(
      payload.admin_username,
      'اسم مستخدم المدير',
      128,
    ),

    admin_password: optionalStringValue(
      payload.admin_password,
      'كلمة مرور المدير',
      256,
    ),
  };
}

function normalizeSaleReturnCancellationInput(input: unknown) {
  const payload = requireObjectInput(input, 'بيانات إلغاء مرتجع البيع');

  return {
    return_id: requirePositiveInteger(payload.return_id, 'رقم مرتجع البيع'),

    reason: optionalTrimmedString(payload.reason, 'سبب إلغاء مرتجع البيع', 500),

    refund_transfer_fee: optionalBooleanValue(
      payload.refund_transfer_fee,
      'استرداد رسوم التحويل',
    ),

    admin_username: optionalStringValue(
      payload.admin_username,
      'اسم مستخدم المدير',
      128,
    ),

    admin_password: optionalStringValue(
      payload.admin_password,
      'كلمة مرور المدير',
      256,
    ),
  };
}

function normalizeSaleExchangeCancellationInput(input: unknown) {
  const payload = requireObjectInput(input, 'بيانات إلغاء الاستبدال');

  return {
    exchange_id: requirePositiveInteger(
      payload.exchange_id,
      'رقم عملية الاستبدال',
    ),

    reason: optionalTrimmedString(payload.reason, 'سبب إلغاء الاستبدال', 500),

    refund_transfer_fee: optionalBooleanValue(
      payload.refund_transfer_fee,
      'استرداد رسوم التحويل',
    ),

    charge_transfer_fee: optionalBooleanValue(
      payload.charge_transfer_fee,
      'تسجيل رسوم تحويل المبلغ المردود',
    ),

    admin_username: optionalStringValue(
      payload.admin_username,
      'اسم مستخدم المدير',
      128,
    ),

    admin_password: optionalStringValue(
      payload.admin_password,
      'كلمة مرور المدير',
      256,
    ),
  };
}

function discountLimitFailure(error: DiscountLimitExceededError) {
  return {
    success: false as const,
    code: error.code,
    message: error.message,
    discount_limit: error.details,
  };
}

/** موافقة المدير على خصم أكبر من حد الكاشير؛ المدير نفسه بدون حد. */
function resolveDiscountLimitApproval(
  actor: { id: number; role: string },
  input: {
    discount_limit_override_requested?: boolean;
    admin_username?: string | null;
    admin_password?: string | null;
  },
): number | null {
  if (!input.discount_limit_override_requested || actor.role === 'admin') {
    return null;
  }

  return requireAdminApprovalForActor(
    actor,
    input.admin_username,
    input.admin_password,
  ).id;
}

export function registerSalesIpc(): void {
  ipcMain.handle(
    'sales:search-variants',
    (
      event,
      payload:
        | string
        | {
            query?: string;
            categoryId?: number | string | null;
            limit?: number;
          },
    ) => {
      const actor = requirePermission(event, 'sales.use');

      const result = searchSaleVariants(
        typeof payload === 'string'
          ? (payload ?? '')
          : (payload ?? { query: '' }),
      );

      return protectSalesCostData(actor, result);
    },
  );

  ipcMain.handle('sales:get-variant-by-barcode', (event, barcode: string) => {
    const actor = requirePermission(event, 'sales.use');

    const result = getVariantByBarcode(barcode ?? '');

    return protectSalesCostData(actor, result);
  });

  ipcMain.handle('salespeople:list-active', (event) => {
    requirePermission(event, 'sales.use');

    return listSalespeople({
      active_only: true,
    });
  });

  ipcMain.handle('salespeople:list', (event) => {
    const actor = requireAuthenticatedUser(event);

    requireAdmin(actor.id);

    return listSalespeople();
  });

  ipcMain.handle('salespeople:create', (event, input) => {
    const actor = requireAuthenticatedUser(event);

    requireAdmin(actor.id);

    const payload = requireObjectInput(input, 'بيانات البائع');

    const name = requireTrimmedString(payload.name, 'اسم البائع', 120);

    return runCriticalActionWithAudit(
      () => createSalesperson(name),
      (salesperson) => ({
        actor_id: actor.id,
        action: 'salesperson_created',
        entity: 'salespeople',
        entity_id: salesperson.id,
        details: getSalespersonAuditSnapshot(salesperson.id),
      }),
    );
  });

  ipcMain.handle('salespeople:update', (event, input) => {
    const actor = requireAuthenticatedUser(event);

    requireAdmin(actor.id);

    const payload = requireObjectInput(input, 'بيانات البائع');

    const salespersonId = requirePositiveInteger(payload.id, 'رقم البائع');

    const name = requireTrimmedString(payload.name, 'اسم البائع', 120);

    let before: ReturnType<typeof getSalespersonAuditSnapshot> | null = null;

    return runCriticalActionWithAudit(
      () => {
        before = getSalespersonAuditSnapshot(salespersonId);

        return updateSalesperson(salespersonId, name);
      },
      (salesperson) => ({
        actor_id: actor.id,
        action: 'salesperson_updated',
        entity: 'salespeople',
        entity_id: salesperson.id,
        details: {
          name: salesperson.name,
          before,
          after: getSalespersonAuditSnapshot(salesperson.id),
        },
      }),
    );
  });

  ipcMain.handle('salespeople:set-active', (event, input) => {
    const actor = requireAuthenticatedUser(event);

    requireAdmin(actor.id);

    const payload = requireObjectInput(input, 'بيانات حالة البائع');

    const salespersonId = requirePositiveInteger(payload.id, 'رقم البائع');

    const isActive = optionalBooleanValue(payload.is_active, 'حالة البائع');

    if (isActive === undefined) {
      throw new Error('حالة البائع مطلوبة');
    }

    let before: ReturnType<typeof getSalespersonAuditSnapshot> | null = null;

    return runCriticalActionWithAudit(
      () => {
        before = getSalespersonAuditSnapshot(salespersonId);

        return setSalespersonActive(salespersonId, isActive);
      },
      (salesperson) => ({
        actor_id: actor.id,
        action: isActive ? 'salesperson_activated' : 'salesperson_deactivated',
        entity: 'salespeople',
        entity_id: salesperson.id,
        details: {
          name: salesperson.name,
          is_active: salesperson.is_active,
          before,
          after: getSalespersonAuditSnapshot(salesperson.id),
        },
      }),
    );
  });

  ipcMain.handle('salespeople:performance', (event, input) => {
    const actor = requireAuthenticatedUser(event);

    requireAdmin(actor.id);

    const payload = requireObjectInput(input, 'فلتر أداء البائعين');

    const month = requireTrimmedString(payload.month, 'الشهر', 7);

    return getSalespeoplePerformance(month);
  });

  ipcMain.handle('salespeople:set-target', (event, input) => {
    const actor = requireAuthenticatedUser(event);

    requireAdmin(actor.id);

    const payload = requireObjectInput(input, 'بيانات تارجت البائع');

    const targetInput = {
      salesperson_id: requirePositiveInteger(
        payload.salesperson_id,
        'رقم البائع',
      ),

      month: requireTrimmedString(payload.month, 'الشهر', 7),

      target_amount: requireNonNegativeMoney(
        payload.target_amount,
        'قيمة التارجت',
      ),
    };

    let before: ReturnType<typeof getSalespersonTargetAuditSnapshot> | null =
      null;

    return runCriticalActionWithAudit(
      () => {
        before = getSalespersonTargetAuditSnapshot(
          targetInput.salesperson_id,
          targetInput.month,
        );

        return setSalespersonMonthlyTarget(targetInput);
      },
      (result) => ({
        actor_id: actor.id,
        action: 'salesperson_target_updated',
        entity: 'salespeople',
        entity_id: result.salesperson_id,
        details: {
          month: result.month,
          target_amount: result.target_amount,
          before,
          after: getSalespersonTargetAuditSnapshot(
            result.salesperson_id,
            result.month,
          ),
        },
      }),
    );
  });

  ipcMain.handle('sales:create', (event, input) => {
    const actor = requirePermission(event, 'sales.use');

    input = normalizeSaleWriteInput(input);
    if (input.payment_method !== 'split')
      assertEnabledPaymentMethod(input.payment_method);
    for (const payment of input.payments ?? [])
      assertEnabledPaymentMethod(payment.payment_method);

    const discountApprovedBy = resolveDiscountLimitApproval(actor, input);

    const runCreate = (approvedBy: number | null) =>
      createSale({
        ...input,

        user_id: actor.id,

        /*
         * لا نثق أبدًا في ID
         * جاي من الـRenderer.
         */
        credit_limit_override_approved_by: approvedBy,
        discount_limit_override_approved_by: discountApprovedBy,
      });

    const buildAudit = (
      result: ReturnType<typeof createSale>,
    ): ActionLogInput[] => {
      const logs: ActionLogInput[] = [];

      if (result.discount_limit_override_approved_by) {
        logs.push({
          actor_id: actor.id,
          approved_by: result.discount_limit_override_approved_by,
          action: 'sale_discount_limit_overridden',
          entity: 'sales',
          entity_id: result.saleId,
          details: {
            discount_value: input.discount_value,
            grand_total: result.grand_total,
          },
        });
      }

      if (result.credit_limit_override_approved_by) {
        logs.push({
          actor_id: actor.id,

          approved_by: result.credit_limit_override_approved_by,

          action: 'sale_credit_limit_overridden',

          entity: 'sales',

          entity_id: result.saleId,

          details: {
            customer_id: input?.customer_id ?? null,

            credit_limit: result.credit_limit_at_sale,

            customer_balance_before: result.customer_balance_before,

            additional_debt: result.remaining_amount,

            projected_debt:
              Number(result.customer_balance_before || 0) +
              Number(result.remaining_amount || 0),

            approved_by: result.credit_limit_override_approved_by,
          },
        });
      }

      logs.push({
        actor_id: actor.id,

        action: 'sale_created',

        entity: 'sales',

        entity_id: result.saleId,

        details: {
          items: getSaleAuditItems(result.saleId),
          remaining_amount: result.remaining_amount,
          payment_status: result.payment_status,
          due_date: result.due_date,
          loyalty_points_earned: result.loyalty_points_earned,
          loyalty_points_redeemed: result.loyalty_points_redeemed,
          loyalty_discount_value: result.loyalty_discount_value,
          promotion_discount_value: result.promotion_discount_value,
          promotion_name: result.promotion_name,
          ...getSaleAuditIdentity(result.saleId),
          grand_total: result.grand_total ?? input?.grand_total,

          paid: result.paid_amount,

          payment_method: input?.payment_method,

          items_count: input?.items?.length || 0,

          shift_id: result.shift_id,

          payments: getSaleAuditPayments(result.saleId),

          credit_limit_override_approved_by:
            result.credit_limit_override_approved_by ?? null,
        },
      });

      return logs;
    };

    const runCreateWithAudit = (approvedBy: number | null) =>
      runCriticalActionWithAudit(() => runCreate(approvedBy), buildAudit);

    let result: ReturnType<typeof createSale>;

    try {
      result = runCreateWithAudit(null);
    } catch (error) {
      if (error instanceof DiscountLimitExceededError) {
        return discountLimitFailure(error);
      }

      if (!(error instanceof CreditLimitExceededError)) {
        throw error;
      }

      if (!input?.credit_limit_override_requested) {
        return {
          success: false,

          code: error.code,

          message: error.message,

          credit: error.details,
        };
      }

      const approval = requireAdminApprovalForActor(
        actor,

        input?.admin_username,

        input?.admin_password,
      );

      result = runCreateWithAudit(approval.id);
    }

    return {
      success: true,

      ...result,
    };
  });

  ipcMain.handle('sales:hold', (event, input) => {
    const actor = requirePermission(event, 'sales.use');

    input = normalizeHeldSaleInput(input);

    const result = createHeldSale({
      ...input,

      user_id: actor.id,
    });

    logAction({
      actor_id: actor.id,

      action: 'sale_held',

      entity: 'held_sales',

      entity_id: result.heldSaleId,

      details: {
        customer_id: input?.customer_id ?? null,

        title: input?.title || null,

        items_count: input?.items?.length || 0,
      },
    });

    return result;
  });

  ipcMain.handle('sales:list-held', (event) => {
    const actor = requirePermission(event, 'sales.use');

    return listHeldSales({
      actor_id: actor.id,

      is_admin: actor.role === 'admin',
    });
  });

  ipcMain.handle('sales:get-held', (event, heldSaleId: number) => {
    const actor = requirePermission(event, 'sales.use');

    const result = getHeldSale({
      held_sale_id: requirePositiveInteger(heldSaleId, 'رقم الفاتورة المعلقة'),

      actor_id: actor.id,

      is_admin: actor.role === 'admin',
    });

    return protectSalesCostData(actor, result);
  });

  ipcMain.handle('sales:delete-held', (event, input) => {
    const actor = requirePermission(event, 'sales.use');
    input = normalizeHeldSaleDeleteInput(input);
    const mode = input?.mode === 'resumed' ? 'resumed' : 'discarded';

    const result = deleteHeldSale({
      held_sale_id: Number(input?.held_sale_id),

      actor_id: actor.id,

      is_admin: actor.role === 'admin',
    });

    logAction({
      actor_id: actor.id,

      action: mode === 'resumed' ? 'sale_hold_resumed' : 'sale_hold_discarded',

      entity: 'held_sales',

      entity_id: result.held_sale_id,

      details: {
        title: result.title,

        customer_id: result.customer_id ?? null,
      },
    });

    return result;
  });

  ipcMain.handle('sales:update', (event, input) => {
    const actor = requirePermission(event, 'sales.history');

    const actorId = actor.id;

    let approvedBy: number | null = null;

    try {
      input = normalizeSaleUpdateInput(input);

      const saleId = input.sale_id;

      const access = getSaleEditAccess(saleId, actorId);

      if (Number(access.user_id || 0) !== Number(actorId || 0)) {
        requireAdmin(actorId);
      }

      /*
       * Approval الخاص
       * بتعديل الفاتورة نفسه.
       */
      if (access.requires_admin_password) {
        const approval = requireAdminApprovalForActor(
          actor,

          input?.admin_username,

          input?.admin_password,
        );

        approvedBy = approval.id;
      }

      let creditOverrideApprovedBy: number | null = null;

      /*
       * لو الواجهة رجعت بعد
       * CREDIT_LIMIT_EXCEEDED
       * وتطلب Override.
       */
      if (input?.credit_limit_override_requested) {
        if (approvedBy) {
          creditOverrideApprovedBy = approvedBy;
        } else {
          const approval = requireAdminApprovalForActor(
            actor,

            input?.admin_username,

            input?.admin_password,
          );

          approvedBy = approval.id;

          creditOverrideApprovedBy = approval.id;
        }
      }

      const discountApprovedBy =
        approvedBy ?? resolveDiscountLimitApproval(actor, input);

      approvedBy ??= discountApprovedBy;

      const before = getSaleReceipt(saleId);

      const criticalResult = runCriticalActionWithAudit(
        () => {
          const result = updateSaleInvoice({
            ...input,

            sale_id: saleId,

            actor_id: actorId,

            /*
             * Renderer لا يحدد
             * Approved ID بنفسه.
             */
            credit_limit_override_approved_by: creditOverrideApprovedBy,
            discount_limit_override_approved_by: discountApprovedBy,
          });

          const after = getSaleReceipt(saleId);

          return {
            result,
            after,
          };
        },

        ({ result, after }) => {
          const logs: ActionLogInput[] = [];

          if (result.discount_limit_override_approved_by) {
            logs.push({
              actor_id: actorId,
              approved_by: result.discount_limit_override_approved_by,
              action: 'sale_discount_limit_overridden',
              entity: 'sales',
              entity_id: saleId,
              details: {
                edited: true,
                discount_value: input.discount_value,
                grand_total: result.grand_total,
              },
            });
          }

          if (result.credit_limit_override_approved_by) {
            logs.push({
              actor_id: actorId,

              approved_by: result.credit_limit_override_approved_by,

              action: 'sale_credit_limit_overridden',

              entity: 'sales',

              entity_id: saleId,

              details: {
                edited: true,

                customer_id: input?.customer_id ?? null,

                credit_limit: result.credit_limit_at_sale,

                customer_balance_before: result.customer_balance_before,

                additional_debt: result.remaining_amount,

                approved_by: result.credit_limit_override_approved_by,
              },
            });
          }

          logs.push({
            actor_id: actorId,

            approved_by: approvedBy,

            action: 'sale_updated',

            entity: 'sales',

            entity_id: saleId,

            details: {
              reason: input?.reason || null,

              before: {
                sale: before.sale,

                items: before.items,

                payments: before.payments,
              },

              after: {
                sale: after.sale,

                items: after.items,

                payments: after.payments,
              },
            },
          });

          return logs;
        },
      );

      return {
        success: true,

        ...criticalResult.result,
      };
    } catch (error) {
      if (error instanceof DiscountLimitExceededError) {
        return discountLimitFailure(error);
      }

      if (error instanceof CreditLimitExceededError) {
        return {
          success: false,

          code: error.code,

          message: error.message,

          credit: error.details,
        };
      }

      return {
        success: false,

        message:
          error instanceof Error ? error.message : 'تعذر تعديل فاتورة البيع',
      };
    }
  });

  ipcMain.handle('sales:get-receipt', (event, saleId: number) => {
    const actor = requirePermission(event, 'sales.history');

    const result = getSaleReceipt(
      requirePositiveInteger(saleId, 'رقم فاتورة البيع'),
    );

    return protectSalesCostData(actor, result);
  });

  ipcMain.handle('sales:print-history', (event, saleId: unknown) => {
    requirePermission(event, 'sales.history');

    return getSalePrintHistory(
      requirePositiveInteger(saleId, 'رقم فاتورة البيع'),
    );
  });

  ipcMain.handle('sales:audit-trail', (event, saleId) => {
    const actor = requirePermission(event, 'sales.history');

    const result = getSaleAuditTrail(
      requirePositiveInteger(saleId, 'رقم فاتورة البيع'),
    );

    return protectSalesCostData(actor, result);
  });

  ipcMain.handle('sales:current-state', (event, saleId: number) => {
    const actor = requirePermission(event, 'sales.history');

    const result = getSaleCurrentState(
      requirePositiveInteger(saleId, 'رقم فاتورة البيع'),
    );

    return protectSalesCostData(actor, result);
  });

  ipcMain.handle('sales:return-history', (event, saleId: number) => {
    requirePermission(event, 'sales.history');

    return getSaleReturnHistory(
      requirePositiveInteger(saleId, 'رقم فاتورة البيع'),
    );
  });

  ipcMain.handle('sales:exchange-state', (event, saleId: number) => {
    const actor = requirePermission(event, 'sales.history');

    const result = getSaleExchangeState(
      requirePositiveInteger(saleId, 'رقم فاتورة البيع'),
    );

    return protectSalesCostData(actor, result);
  });

  ipcMain.handle('sales:exchange', (event, input) => {
    const actor = requirePermission(event, 'sales.exchanges');

    input = normalizeSaleExchangeInput(input);

    if (actor.role !== 'admin' && input.payment_method === 'store_safe') {
      throw new Error('الخزنة الآمنة متاحة لمدير النظام فقط');
    }

    const actorId = actor.id;

    const discountApprovedBy = resolveDiscountLimitApproval(actor, input);

    const runExchange = () =>
      runCriticalActionWithAudit(
        () =>
          createSaleExchange({
            ...input,

            user_id: actorId,

            discount_limit_override_approved_by: discountApprovedBy,
          }),

        (result) => ({
          actor_id: actorId,

          approved_by: result.discount_limit_override_approved_by,

          action: 'sale_exchange_created',

          entity: 'sale_exchanges',

          entity_id: result.exchangeId,

          details: {
            items: getExchangeAuditItems(result.exchangeId),
            discount_type: result.discount_type,
            discount_input: result.discount_input,
            loyalty_earned_points_adjustment:
              result.loyalty_earned_points_adjustment,
            loyalty_redeemed_points_adjustment:
              result.loyalty_redeemed_points_adjustment,
            loyalty_balance_adjustment: result.loyalty_balance_adjustment,
            exchange_code: result.exchangeCode,

            original_sale_id: result.original_sale_id,

            promotion_group_id: result.promotion_group_id,

            old_group_total: result.old_group_total,

            new_group_total: result.new_group_total,

            exchange_discount_value: result.exchange_discount_value,
            exchange_discount_delta: result.exchange_discount_delta,
            difference_amount: result.difference_amount,

            amount_to_collect: result.amount_to_collect,

            amount_to_refund: result.amount_to_refund,

            transfer_fee: result.transfer_fee,

            debt_reduction_amount: result.debt_reduction_amount,

            payment_method: result.payment_method,

            shift_id: result.shift_id,

            items_count: input.items?.length || 0,
          },
        }),
      );

    try {
      return runExchange();
    } catch (error) {
      if (error instanceof DiscountLimitExceededError) {
        return discountLimitFailure(error);
      }

      throw error;
    }
  });

  ipcMain.handle('sales:list-exchanges', (event, input) => {
    const actor = requirePermission(event, 'sales.history');

    const payload = requireObjectInput(input ?? {}, 'فلتر عمليات الاستبدال');

    const rawPaymentMethod = payload.payment_method;

    const paymentMethod =
      rawPaymentMethod === undefined ||
      rawPaymentMethod === null ||
      rawPaymentMethod === '' ||
      rawPaymentMethod === 'all'
        ? null
        : requireEnumValue(
            rawPaymentMethod,
            financialAccountInputValues(SALE_PAYMENT_ENTRY_METHOD_VALUES),
            'طريقة دفع الاستبدال',
          );

    const result = listSaleExchanges({
      search:
        optionalTrimmedString(payload.search, 'بحث عمليات الاستبدال', 500) ??
        '',

      date_from:
        optionalDateOnly(payload.date_from, 'تاريخ البداية') ?? undefined,

      date_to: optionalDateOnly(payload.date_to, 'تاريخ النهاية') ?? undefined,

      date_basis:
        optionalEnumValue(
          payload.date_basis,
          OPERATION_DATE_BASIS_VALUES,
          'أساس التاريخ',
        ) ?? 'business',

      shift_id:
        optionalNonNegativeInteger(payload.shift_id, 'رقم الشفت') ?? undefined,

      status:
        optionalEnumValue(
          payload.status,
          SALE_EXCHANGE_STATUS_VALUES,
          'حالة عملية الاستبدال',
        ) ?? 'all',

      payment_method: paymentMethod,

      actor_id: actor.id,

      limit: optionalPositiveInteger(payload.limit, 'عدد النتائج') ?? undefined,

      offset:
        optionalNonNegativeInteger(payload.offset, 'بداية النتائج') ??
        undefined,
    });

    return protectSalesCostData(actor, result);
  });

  ipcMain.handle(
    'sales:preview-exchange-update',
    (event, rawInput: unknown) => {
      const actor = requirePermission(event, 'sales.exchanges');

      const input = getExchangeCorrectionInput(rawInput);

      const access = getSaleExchangeCancellationAccess(
        input.exchange_id,
        actor.id,
      );

      if (Number(access.user_id || 0) !== actor.id) {
        requireAdmin(actor.id);
      }

      const preview = previewSaleExchangeCorrection({
        exchange_id: input.exchange_id,
        actor_id: actor.id,
        edit_reason: input.edit_reason,
        reason: input.reason,
        payment_method: input.payment_method,
        transfer_fee: input.transfer_fee,
        discount_type: input.discount_type,
        discount_input: input.discount_input,
        // المعاينة لا تُحفظ؛ موافقة المدير تُطلب عند تأكيد التعديل.
        discount_limit_override_approved_by: actor.id,
        items: input.items,
      });
      // ERP_CORRECTION_PREVIEW_REDACT_BALANCES_V9
      if (actor.role !== 'admin') {
        return {
          ...preview,
          cash_accounts: preview.cash_accounts.map(({ account, delta }) => ({
            account,
            delta,
          })),
        };
      }
      return preview;
    },
  );

  ipcMain.handle('sales:update-exchange', (event, rawInput) => {
    const actor = requirePermission(event, 'sales.exchanges');

    try {
      const input = getExchangeCorrectionInput(rawInput);

      const access = getSaleExchangeCancellationAccess(
        input.exchange_id,
        actor.id,
      );

      if (Number(access.user_id) !== actor.id) {
        requireAdmin(actor.id);
      }

      const approvedBy = access.requires_admin_password
        ? requireAdminApprovalForActor(
            actor,
            input.admin_username,
            input.admin_password,
          ).id
        : resolveDiscountLimitApproval(actor, input);

      const result = runCriticalActionWithAudit(
        () => {
          const beforeItems = getExchangeAuditItems(input.exchange_id);

          const updated = updateSaleExchange({
            ...input,
            actor_id: actor.id,
            discount_limit_override_approved_by: approvedBy,
          });

          return {
            ...updated,
            beforeItems,
          };
        },
        (updated) => ({
          actor_id: actor.id,
          approved_by: approvedBy,
          action: 'sale_exchange_updated',
          entity: 'sale_exchanges',
          entity_id: updated.exchangeId,
          details: {
            reason: input.edit_reason,
            original_sale_id: updated.original_sale_id,
            previous_id: input.exchange_id,
            replacement_id: updated.exchangeId,
            previous_account: updated.previous_payment_method,
            new_account: updated.payment_method,
            previous_collection: updated.previous_cash_collection,
            new_collection: updated.amount_to_collect,
            previous_refund: updated.previous_cash_refund,
            new_refund: updated.amount_to_refund,
            transfer_fee: updated.transfer_fee,
            previous_debt: updated.previous_debt_reduction,
            new_debt: updated.debt_reduction_amount,
            discount_type: updated.discount_type,
            discount_input: updated.discount_input,
            before_items: updated.beforeItems,
            after_items: getExchangeAuditItems(updated.exchangeId),
            shift_id: updated.shift_id,
          },
        }),
      );

      return { ...result, success: true };
    } catch (error) {
      if (error instanceof DiscountLimitExceededError) {
        return discountLimitFailure(error);
      }

      return {
        success: false,
        message:
          error instanceof Error ? error.message : 'تعذر تعديل الاستبدال',
      };
    }
  });

  ipcMain.handle('sales:cancel-exchange', (event, input) => {
    const actor = requirePermission(event, 'sales.exchanges');

    const actorId = actor.id;

    let approvedBy: number | null = null;

    try {
      input = normalizeSaleExchangeCancellationInput(input);
      const access = getSaleExchangeCancellationAccess(
        input.exchange_id,

        actorId,
      );

      if (Number(access.user_id || 0) !== Number(actorId || 0)) {
        requireAdmin(actorId);
      }

      if (actor.role !== 'admin') {
        const currentShift = getAttributableOpenCashShift(actorId);

        if (
          !currentShift ||
          Number(access.shift_id || 0) !== Number(currentShift.id)
        ) {
          throw new Error(
            'لا يمكن إلغاء الاستبدال إلا داخل نفس الشفت الذي تم فيه',
          );
        }
      }

      if (access.requires_admin_password) {
        const approval = requireAdminApprovalForActor(
          actor,

          input?.admin_username,

          input?.admin_password,
        );

        approvedBy = approval.id;
      }

      const result = runCriticalActionWithAudit(
        () =>
          cancelSaleExchange({
            exchange_id: input.exchange_id,

            refund_transfer_fee: input.refund_transfer_fee,

            charge_transfer_fee: input.charge_transfer_fee,

            reason: input.reason,

            actor_id: actorId,
          }),

        (result) => ({
          actor_id: actorId,

          approved_by: approvedBy,

          action: 'sale_exchange_cancelled',

          entity: 'sale_exchanges',

          entity_id: input.exchange_id,

          details: {
            exchange_code: result.exchange_code,
            restored_items: result.restored_items,
            reason: input?.reason,

            sale_id: result.sale_id,

            cash_refunded: result.cash_refunded,

            cash_collected: result.cash_collected,

            transfer_fee_refunded: result.transfer_fee_refunded,

            transfer_fee: result.transfer_fee,

            debt_restored: result.debt_restored,

            loyalty_balance_reversed: result.loyalty_balance_reversed,

            shift_id: result.cancelled_shift_id,
          },
        }),
      );

      return {
        success: true,

        ...result,
      };
    } catch (error) {
      return {
        success: false,

        message:
          error instanceof Error ? error.message : 'تعذر إلغاء عملية الاستبدال',
      };
    }
  });

  ipcMain.handle('sales:list', (event, input) => {
    const actor = requirePermission(event, 'sales.history');

    const payload = requireObjectInput(input ?? {}, 'فلتر فواتير البيع');

    const rawPaymentMethod = payload.payment_method;

    const paymentMethod =
      rawPaymentMethod === undefined ||
      rawPaymentMethod === null ||
      rawPaymentMethod === '' ||
      rawPaymentMethod === 'all'
        ? null
        : requireEnumValue(
            rawPaymentMethod,
            financialAccountInputValues(SALE_PAYMENT_METHOD_VALUES),
            'طريقة دفع فاتورة البيع',
          );

    return listSales({
      search:
        optionalTrimmedString(payload.search, 'بحث فواتير البيع', 500) ?? '',

      payment_filter:
        optionalEnumValue(
          payload.payment_filter,
          SALE_LIST_PAYMENT_FILTER_VALUES,
          'حالة دفع فاتورة البيع',
        ) ?? 'all',

      payment_method: paymentMethod,
      salesperson_id:
        optionalPositiveInteger(payload.salesperson_id, 'رقم البائع') ??
        undefined,
      date_from:
        optionalDateOnly(payload.date_from, 'تاريخ البداية') ?? undefined,

      date_to: optionalDateOnly(payload.date_to, 'تاريخ النهاية') ?? undefined,

      date_basis:
        optionalEnumValue(
          payload.date_basis,
          OPERATION_DATE_BASIS_VALUES,
          'أساس التاريخ',
        ) ?? 'business',

      shift_id:
        optionalNonNegativeInteger(payload.shift_id, 'رقم الشفت') ?? undefined,

      limit: optionalPositiveInteger(payload.limit, 'عدد النتائج') ?? undefined,

      offset:
        optionalNonNegativeInteger(payload.offset, 'بداية النتائج') ??
        undefined,

      /*
       * Actor ID لا نثق به من Renderer.
       */
      actor_id: actor.id,
    });
  });

  ipcMain.handle('sales:list-returns', (event, input) => {
    const actor = requirePermission(event, 'sales.history');

    const payload = requireObjectInput(input ?? {}, 'فلتر مرتجعات البيع');

    const rawPaymentMethod = payload.payment_method;

    const paymentMethod =
      rawPaymentMethod === undefined ||
      rawPaymentMethod === null ||
      rawPaymentMethod === '' ||
      rawPaymentMethod === 'all'
        ? null
        : requireEnumValue(
            rawPaymentMethod,
            financialAccountInputValues(SALE_PAYMENT_ENTRY_METHOD_VALUES),
            'حساب رد المرتجع',
          );

    return listSaleReturns({
      search:
        optionalTrimmedString(payload.search, 'بحث مرتجعات البيع', 500) ?? '',

      payment_method: paymentMethod,

      date_from:
        optionalDateOnly(payload.date_from, 'تاريخ البداية') ?? undefined,

      date_to: optionalDateOnly(payload.date_to, 'تاريخ النهاية') ?? undefined,

      date_basis:
        optionalEnumValue(
          payload.date_basis,
          OPERATION_DATE_BASIS_VALUES,
          'أساس التاريخ',
        ) ?? 'business',

      shift_id:
        optionalNonNegativeInteger(payload.shift_id, 'رقم الشفت') ?? undefined,

      limit: optionalPositiveInteger(payload.limit, 'عدد النتائج') ?? undefined,

      offset:
        optionalNonNegativeInteger(payload.offset, 'بداية النتائج') ??
        undefined,

      actor_id: actor.id,
    });
  });

  ipcMain.handle('sales:return', (event, input) => {
    const actor = requirePermission(event, 'sales.returns');

    input = normalizeSaleReturnInput(input);

    if (
      actor.role !== 'admin' &&
      input.refund_payment_method === 'store_safe'
    ) {
      throw new Error('الخزنة الآمنة متاحة لمدير النظام فقط');
    }

    const actorId = actor.id;

    const result = runCriticalActionWithAudit(
      () =>
        createSaleReturn({
          ...input,

          user_id: actorId,
        }) as any,

      (result) => ({
        actor_id: actorId,

        action: 'sale_return_created',

        entity: 'sale_returns',

        entity_id: result.returnId ?? result.returnSaleId,

        details: {
          return_value: result.return_value,
          debt_reduction_amount: result.debt_reduction_amount,
          loyalty_points_reversed: result.loyalty_points_reversed,
          payment_method: getReturnAuditPaymentMethod(
            result.returnId ?? result.returnSaleId,
          ),
          items: getReturnAuditItems(result.returnId ?? result.returnSaleId),
          return_code: result.returnCode,

          original_sale_id: result.originalSaleId,

          refund_amount: result.refundAmount,

          transfer_fee: result.transfer_fee,

          reason: input.reason,

          items_count: input.items?.length || 0,

          shift_id: result.shift_id,
        },
      }),
    );

    return result;
  });

  ipcMain.handle('sales:cancel', (event, input) => {
    const actor = requirePermission(event, 'sales.history');

    const actorId = actor.id;

    let approvedBy: number | null = null;

    try {
      input = normalizeSaleCancellationInput(input);
      const access = getSaleCancellationAccess(input.sale_id, actorId);

      if (Number(access.user_id || 0) !== Number(actorId || 0)) {
        requireAdmin(actorId);
      }

      if (input.refund_payment_method) {
        requireAdmin(actorId);
      }

      // إلغاء الكاشير لفاتورته يحتاج موافقة مدير دائمًا، حتى لو لسه متسجلة.
      if (
        actor.role !== 'admin' ||
        access.requires_admin_password ||
        input.refund_payment_method
      ) {
        const approval = requireAdminApprovalForActor(
          actor,

          input?.admin_username,

          input?.admin_password,
        );

        approvedBy = approval.id;
      }

      const result = runCriticalActionWithAudit(
        () =>
          cancelSaleInvoice({
            sale_id: input.sale_id,

            reason: input.reason,

            refund_payment_method: input.refund_payment_method,

            charge_transfer_fee: input.charge_transfer_fee,

            actor_id: actorId,
          }),

        (result) => ({
          actor_id: actorId,

          approved_by: approvedBy,

          action: 'sale_cancelled',

          entity: 'sales',

          entity_id: input.sale_id,

          details: {
            restored_items: result.restored_items,
            reason: input?.reason,

            refunded_amount: result.refunded_amount,

            refund_payment_method: input.refund_payment_method ?? null,

            refund_payments: result.refund_payments,

            transfer_fee: result.transfer_fee,

            removed_debt: result.removed_debt,

            shift_id: result.cancelled_shift_id,
          },
        }),
      );

      return {
        success: true,

        ...result,
      };
    } catch (error) {
      return {
        success: false,
        message:
          error instanceof Error ? error.message : 'تعذر إلغاء فاتورة البيع',
      };
    }
  });

  ipcMain.handle('sales:preview-return-update', (event, rawInput: unknown) => {
    const actor = requirePermission(event, 'sales.returns');

    const input = getReturnCorrectionInput(rawInput);

    const access = getSaleReturnCancellationAccess(input.return_id, actor.id);

    if (Number(access.user_id || 0) !== actor.id) {
      requireAdmin(actor.id);
    }

    const preview = previewSaleReturnCorrection({
      return_id: input.return_id,
      actor_id: actor.id,
      edit_reason: input.edit_reason,
      reason: input.reason,
      refund_payment_method: input.refund_payment_method,
      transfer_fee: input.transfer_fee,
      items: input.items,
    });
    // ERP_CORRECTION_PREVIEW_REDACT_BALANCES_V9
    if (actor.role !== 'admin') {
      return {
        ...preview,
        cash_accounts: preview.cash_accounts.map(({ account, delta }) => ({
          account,
          delta,
        })),
      };
    }
    return preview;
  });

  ipcMain.handle('sales:update-return', (event, rawInput) => {
    const actor = requirePermission(event, 'sales.returns');

    try {
      const input = getReturnCorrectionInput(rawInput);

      const access = getSaleReturnCancellationAccess(input.return_id, actor.id);

      if (Number(access.user_id) !== actor.id) {
        requireAdmin(actor.id);
      }

      const approvedBy = access.requires_admin_password
        ? requireAdminApprovalForActor(
            actor,
            input.admin_username,
            input.admin_password,
          ).id
        : null;

      const result = runCriticalActionWithAudit(
        () => {
          const beforeItems = getReturnAuditItems(input.return_id);

          const updated = updateSaleReturn({
            ...input,
            actor_id: actor.id,
          });

          return {
            ...updated,
            beforeItems,
          };
        },
        (updated) => ({
          actor_id: actor.id,
          approved_by: approvedBy,
          action: 'sale_return_updated',
          entity: 'sale_returns',
          entity_id: updated.returnId,
          details: {
            reason: input.edit_reason,
            original_sale_id: updated.originalSaleId,
            previous_id: input.return_id,
            replacement_id: updated.returnId,
            previous_account: updated.previous_payment_method,
            new_account: updated.payment_method,
            previous_cash_refund: updated.previous_cash_refund,
            new_cash_refund: updated.refundAmount,
            transfer_fee: updated.transfer_fee,
            previous_debt: updated.previous_debt_reduction,
            new_debt: updated.debt_reduction_amount,
            before_items: updated.beforeItems,
            after_items: getReturnAuditItems(updated.returnId),
            shift_id: updated.shift_id,
          },
        }),
      );

      return { ...result, success: true };
    } catch (error) {
      return {
        success: false,
        message: error instanceof Error ? error.message : 'تعذر تعديل المرتجع',
      };
    }
  });

  ipcMain.handle('sales:cancel-return', (event, input) => {
    const actor = requirePermission(event, 'sales.returns');

    const actorId = actor.id;

    let approvedBy: number | null = null;

    try {
      input = normalizeSaleReturnCancellationInput(input);
      const access = getSaleReturnCancellationAccess(input.return_id, actorId);

      if (Number(access.user_id || 0) !== Number(actorId || 0)) {
        requireAdmin(actorId);
      }

      if (access.requires_admin_password) {
        const approval = requireAdminApprovalForActor(
          actor,

          input?.admin_username,

          input?.admin_password,
        );

        approvedBy = approval.id;
      }

      const result = runCriticalActionWithAudit(
        () =>
          cancelSaleReturn({
            return_id: input.return_id,

            refund_transfer_fee: input.refund_transfer_fee,

            reason: input.reason,

            actor_id: actorId,
          }),

        (result) => ({
          actor_id: actorId,

          approved_by: approvedBy,

          action: 'sale_return_cancelled',

          entity: 'sale_returns',

          entity_id: input.return_id,

          details: {
            items_count: result.items_count,
            reason: input?.reason,

            sale_id: result.sale_id,

            cash_restored: result.cash_restored,

            transfer_fee_refunded: result.transfer_fee_refunded,

            debt_restored: result.debt_restored,

            shift_id: result.cancelled_shift_id,
          },
        }),
      );

      return {
        success: true,

        ...result,
      };
    } catch (error) {
      return {
        success: false,
        message:
          error instanceof Error ? error.message : 'تعذر إلغاء مرتجع البيع',
      };
    }
  });
}
