import { financialAccountInputValues } from '../database/repositories/financial-accounts.repo';
import { normalizeSupplierTransferFee } from '../../shared/supplier-transfer-fee';
import { assertEnabledPaymentMethod } from '../database/repositories/payment-method-settings.repo';
import { ipcMain } from 'electron';
import {
  getPurchaseAuditItems,
  getSupplierPaymentAuditSnapshot,
  getPurchaseAuditPayments,
  getPurchaseReturnAuditItems,
} from '../database/repositories/financial-audit';
import { runCriticalActionWithAudit } from './activity-helper';
import { requireAuthenticatedAdmin, requirePermission } from '../auth-session';
import {
  createPurchaseInvoice,
  getPurchaseInvoice,
  listPurchaseInvoices,
  recordSupplierPayment,
  getSupplierStatement,
  cancelPurchaseInvoice,
  createPurchaseReturn,
  listPurchaseReturns,
  cancelSupplierPaymentBatch,
  getSupplierPaymentBatchAccess,
  updateSupplierPaymentBatch,
  getPurchaseReturn,
  updatePurchaseInvoice,
  cancelPurchaseReturn,
  updatePurchaseReturn,
} from '../database/repositories/purchases.repo';
import {
  optionalEnumValue,
  optionalNonNegativeMoney,
  optionalNonNegativeNumber,
  optionalPositiveInteger,
  optionalStringValue,
  optionalTrimmedString,
  requireArrayInput,
  requireEnumValue,
  requireObjectInput,
  requirePositiveInteger,
  requirePositiveMoney,
  requireTrimmedString,
  optionalNonNegativeInteger,
  requirePositiveNumber,
  optionalBooleanValue,
  optionalDateOnly,
} from './input-validation';
import { requireAdminPassword } from './permission-helper';

import {
  cancelPurchaseOrder,
  createPurchaseOrder,
  getPurchaseOrder,
  getSmartReorderSuggestions,
  listPurchaseOrders,
  markPurchaseOrderOrdered,
  receivePurchaseOrder,
  updatePurchaseOrder,
} from '../database/repositories/purchase-orders.repo';

const PURCHASE_PAYMENT_METHODS = [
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

const PURCHASE_DISCOUNT_TYPES = ['amount', 'percent'] as const;

const PURCHASE_RETURN_MODES = ['cash', 'credit'] as const;
const PURCHASE_PAYMENT_FILTERS = ['all', 'paid', 'unpaid'] as const;

const OPERATION_DATE_BASIS_VALUES = ['created', 'business'] as const;

const PURCHASE_ORDER_STATUSES = [
  'all',
  'draft',
  'ordered',
  'received',
  'cancelled',
] as const;

function normalizePurchaseItems(value: unknown) {
  const rawItems = requireArrayInput(value, 'أصناف فاتورة الشراء', 500);

  if (rawItems.length === 0) {
    throw new Error('لا توجد أصناف في فاتورة الشراء');
  }

  return rawItems.map((rawItem) => {
    const item = requireObjectInput(rawItem, 'بيانات صنف الشراء');

    return {
      variant_id: requirePositiveInteger(item.variant_id, 'رقم صنف الشراء'),

      quantity: requirePositiveNumber(item.quantity, 'كمية صنف الشراء'),

      unit_cost: requirePositiveNumber(item.unit_cost, 'سعر شراء الصنف'),
      supplier_price:
        item.supplier_price == null
          ? undefined
          : requirePositiveNumber(item.supplier_price, 'سعر المورد'),
      price_units:
        item.price_units == null
          ? undefined
          : requirePositiveInteger(
              item.price_units,
              'عدد القطع في وحدة التسعير',
            ),
    };
  });
}

function normalizePurchaseDiscount(payload: Record<string, unknown>) {
  const discountType =
    optionalEnumValue(
      payload.discount_type,
      PURCHASE_DISCOUNT_TYPES,
      'نوع خصم فاتورة الشراء',
    ) ?? 'amount';

  const discountInput = optionalNonNegativeNumber(
    payload.discount_input,
    discountType === 'percent'
      ? 'نسبة خصم فاتورة الشراء'
      : 'قيمة خصم فاتورة الشراء',
  );

  if (discountType === 'percent' && Number(discountInput ?? 0) > 100) {
    throw new Error('نسبة الخصم لا يمكن أن تتجاوز 100%');
  }

  return {
    discount_type: discountType,

    discount_input: discountInput,

    discount_value: optionalNonNegativeNumber(
      payload.discount_value,
      'قيمة خصم فاتورة الشراء',
    ),

    sub_total: optionalNonNegativeNumber(
      payload.sub_total,
      'إجمالي فاتورة الشراء قبل الخصم',
    ),
  };
}

function normalizePurchaseWriteInput(input: unknown) {
  const payload = requireObjectInput(input, 'بيانات فاتورة الشراء');

  return {
    supplier_id: requirePositiveInteger(payload.supplier_id, 'رقم المورد'),

    paid_amount: optionalNonNegativeMoney(
      payload.paid_amount,
      'المبلغ المدفوع',
    ),

    settle_full_balance:
      optionalBooleanValue(
        payload.settle_full_balance,
        'تسوية كامل فاتورة الشراء',
      ) ?? false,

    payment_method: requireEnumValue(
      payload.payment_method ?? 'cash',
      financialAccountInputValues(PURCHASE_PAYMENT_METHODS),
      'طريقة دفع فاتورة الشراء',
    ),
    overpayment_to_credit:
      optionalBooleanValue(
        payload.overpayment_to_credit,
        'ترحيل زيادة دفع المورد',
      ) ?? false,
    notes: optionalTrimmedString(payload.notes, 'ملاحظات فاتورة الشراء', 2000),

    items: normalizePurchaseItems(payload.items),

    ...normalizePurchaseDiscount(payload),
  };
}

function normalizePurchaseReturnInput(input: unknown) {
  const payload = requireObjectInput(input, 'بيانات مرتجع الشراء');

  const rawItems = requireArrayInput(payload.items, 'أصناف مرتجع الشراء', 500);

  if (rawItems.length === 0) {
    throw new Error('لا توجد أصناف في المرتجع');
  }

  const items = rawItems.map((rawItem) => {
    const item = requireObjectInput(rawItem, 'بيانات صنف مرتجع الشراء');

    const purchaseItemId = optionalPositiveInteger(
      item.purchase_item_id,
      'رقم بند فاتورة الشراء',
    );

    const variantId = optionalPositiveInteger(
      item.variant_id,
      'رقم صنف مرتجع الشراء',
    );

    if (!purchaseItemId && !variantId) {
      throw new Error('صنف مرتجع الشراء غير صحيح');
    }

    return {
      purchase_item_id: purchaseItemId,

      variant_id: variantId,

      quantity: requirePositiveNumber(item.quantity, 'كمية مرتجع الشراء'),
    };
  });

  return {
    purchase_id: requirePositiveInteger(
      payload.purchase_id,
      'رقم فاتورة الشراء',
    ),

    refund_mode:
      optionalEnumValue(
        payload.refund_mode,
        PURCHASE_RETURN_MODES,
        'طريقة تسوية مرتجع الشراء',
      ) ?? 'cash',

    refund_payment_method: optionalEnumValue(
      payload.refund_payment_method,
      financialAccountInputValues(PURCHASE_PAYMENT_METHODS),
      'حساب رد مرتجع الشراء',
    ),

    cash_refund_amount: optionalNonNegativeNumber(
      payload.cash_refund_amount,
      'المبلغ المستلم من المورد',
    ),

    settle_cash_refund:
      optionalBooleanValue(
        payload.settle_cash_refund,
        'تسوية كامل رد المورد',
      ) ?? false,

    notes: optionalTrimmedString(payload.notes, 'ملاحظات مرتجع الشراء', 2000),

    items,
  };
}

function normalizePurchaseOrderItems(value: unknown) {
  const rawItems = requireArrayInput(value, 'أصناف أمر الشراء', 500);

  if (rawItems.length === 0) {
    throw new Error('أضف صنفًا واحدًا على الأقل لأمر الشراء');
  }

  return rawItems.map((rawItem) => {
    const item = requireObjectInput(rawItem, 'بيانات صنف أمر الشراء');

    return {
      variant_id: requirePositiveInteger(item.variant_id, 'رقم صنف أمر الشراء'),

      quantity: requirePositiveNumber(item.quantity, 'كمية أمر الشراء'),

      unit_cost:
        optionalNonNegativeNumber(item.unit_cost, 'تكلفة صنف أمر الشراء') ??
        undefined,
    };
  });
}

function normalizeReorderCategory(value: unknown) {
  if (
    value === undefined ||
    value === null ||
    value === '' ||
    value === 'all'
  ) {
    return 'all';
  }

  return requirePositiveInteger(value, 'رقم التصنيف');
}

function normalizeReorderTargetDays(value: unknown) {
  if (value === undefined || value === null || value === '') {
    return 30;
  }

  const targetDays = requirePositiveInteger(value, 'عدد أيام تغطية الطلب');

  if (targetDays < 7 || targetDays > 90) {
    throw new Error('عدد أيام تغطية الطلب يجب أن يكون بين 7 و90 يومًا');
  }

  return targetDays;
}

export function registerPurchasesIpc(): void {
  ipcMain.handle('purchases:create', (event, input) => {
    const actor = requirePermission(event, 'purchases.manage');

    const actorId = actor.id;

    const rawTransferFee = requireObjectInput(
      input,
      'بيانات فاتورة الشراء',
    ).transfer_fee;
    input = normalizePurchaseWriteInput(input);
    assertEnabledPaymentMethod(input.payment_method);

    if (actor.role !== 'admin' && input.payment_method === 'store_safe') {
      throw new Error('الخزنة الآمنة متاحة لمدير النظام فقط');
    }

    const result = runCriticalActionWithAudit(
      () =>
        createPurchaseInvoice({
          ...input,
          transfer_fee:
            rawTransferFee === undefined
              ? undefined
              : normalizeSupplierTransferFee(rawTransferFee),
          actor_id: actorId,
        }),

      (result) => ({
        actor_id: actorId,

        action: 'purchase_created',

        entity: 'purchase_invoices',

        entity_id: result.purchaseId,

        details: {
          items: getPurchaseAuditItems(result.purchaseId),
          payments: getPurchaseAuditPayments(result.purchaseId),
          supplier_id: input.supplier_id,

          total_amount: result.total_amount,

          exact_total_amount: result.exact_total_amount,

          cash_amount: result.cash_amount,
          transfer_fee: result.transfer_fee,
          transfer_fee_expense_id: result.transfer_fee_expense_id,
          total_cash_out: result.total_cash_out,

          rounding_adjustment: result.rounding_adjustment,

          settle_full_balance: result.settle_full_balance,

          paid_amount: result.paid_amount,

          remaining_amount: result.remaining_amount,

          payment_status: result.payment_status,

          items_count: input.items?.length || 0,

          shift_id: result.shift_id,
        },
      }),
    );

    return result;
  });

  ipcMain.handle('purchases:update', (event, input) => {
    const actorId = requireAuthenticatedAdmin(event);

    const payload = requireObjectInput(input, 'بيانات تعديل فاتورة الشراء');

    const adminPassword = optionalStringValue(
      payload.admin_password,
      'كلمة مرور المدير',
      256,
    );

    const approval = requireAdminPassword(actorId, adminPassword);

    const purchaseId = requirePositiveInteger(
      payload.purchase_id,
      'رقم فاتورة الشراء',
    );

    input = {
      ...normalizePurchaseWriteInput(payload),

      transfer_fee:
        payload.transfer_fee === undefined
          ? undefined
          : normalizeSupplierTransferFee(payload.transfer_fee),

      purchase_id: purchaseId,

      reason: optionalTrimmedString(
        payload.reason,
        'سبب تعديل فاتورة الشراء',
        500,
      ),
    };

    const before = getPurchaseInvoice(purchaseId);

    const criticalResult = runCriticalActionWithAudit(
      () => {
        const result = updatePurchaseInvoice({
          ...input,

          purchase_id: purchaseId,

          actor_id: actorId,
        });

        const after = getPurchaseInvoice(purchaseId);

        return {
          result,
          after,
        };
      },

      ({ after }) => ({
        actor_id: actorId,

        approved_by: approval.id,

        action: 'purchase_updated',

        entity: 'purchase_invoices',

        entity_id: purchaseId,

        details: {
          reason: input?.reason || null,

          before: {
            purchase: before.purchase,

            items: before.items,

            payments: before.payments,

            transfer_fee: before.transfer_fee,
          },

          after: {
            purchase: after.purchase,

            items: after.items,

            payments: after.payments,

            transfer_fee: after.transfer_fee,
          },
        },
      }),
    );

    return criticalResult.result;
  });

  ipcMain.handle('purchases:list', (event, input?: unknown) => {
    requirePermission(event, 'purchases.manage');

    const payload = requireObjectInput(input ?? {}, 'فلتر فواتير الشراء');

    return listPurchaseInvoices({
      search:
        optionalTrimmedString(payload.search, 'بحث فواتير الشراء', 500) ??
        undefined,

      payment_filter:
        optionalEnumValue(
          payload.payment_filter,
          PURCHASE_PAYMENT_FILTERS,
          'حالة سداد فاتورة الشراء',
        ) ?? 'all',

      date_from:
        optionalDateOnly(payload.date_from, 'تاريخ بداية فواتير الشراء') ??
        undefined,

      date_to:
        optionalDateOnly(payload.date_to, 'تاريخ نهاية فواتير الشراء') ??
        undefined,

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
    });
  });

  ipcMain.handle('purchases:get-by-id', (event, purchaseId: number) => {
    requirePermission(event, 'purchases.manage');

    return getPurchaseInvoice(
      requirePositiveInteger(purchaseId, 'رقم فاتورة الشراء'),
    );
  });

  ipcMain.handle('purchases:cancel', (event, input) => {
    const actorId = requireAuthenticatedAdmin(event);

    const payload = requireObjectInput(input, 'بيانات إلغاء فاتورة الشراء');

    const adminPassword = optionalStringValue(
      payload.admin_password,
      'كلمة مرور المدير',
      256,
    );
    const approval = requireAdminPassword(
      actorId,

      adminPassword,
    );

    const purchaseId = requirePositiveInteger(
      payload.purchase_id,
      'رقم فاتورة الشراء',
    );

    const reason = optionalTrimmedString(
      payload.reason,
      'سبب إلغاء فاتورة الشراء',
      500,
    );

    const result = runCriticalActionWithAudit(
      () =>
        cancelPurchaseInvoice({
          purchase_id: purchaseId,

          reason: reason || '',

          refund_transfer_fee: optionalBooleanValue(
            payload.refund_transfer_fee,
            'استرداد رسوم التحويل',
          ),

          approved_by: approval.id,

          actor_id: actorId,
        }),

      (result) => ({
        actor_id: actorId,

        approved_by: approval.id,

        action: 'purchase_cancelled',

        entity: 'purchase_invoices',

        entity_id: purchaseId,

        details: {
          purchase_id: purchaseId,

          reason: reason || '',

          transfer_fee_refunded: result.transfer_fee_refunded,

          reversed_total: result.reversed_total,

          reversed_paid: result.reversed_paid,
          reversed_cash: result.reversed_cash,

          supplier_balance: result.supplier_balance,
          reversed_remaining: result.reversed_remaining,

          items_count: result.items_count,

          shift_id: result.cancelled_shift_id,
        },
      }),
    );

    return result;
  });

  ipcMain.handle('purchases:returns:create', (event, input) => {
    const actor = requirePermission(event, 'purchases.manage');

    const actorId = actor.id;

    input = normalizePurchaseReturnInput(input);

    if (
      actor.role !== 'admin' &&
      input.refund_payment_method === 'store_safe'
    ) {
      throw new Error('الخزنة الآمنة متاحة لمدير النظام فقط');
    }

    const purchaseId = input.purchase_id;

    const result = runCriticalActionWithAudit(
      () =>
        createPurchaseReturn({
          ...input,

          purchase_id: purchaseId,

          actor_id: actorId,
        }),

      (result) => ({
        actor_id: actorId,

        action: 'purchase_return_created',

        entity: 'purchase_returns',

        entity_id: result.return_id,

        details: {
          items: getPurchaseReturnAuditItems(result.return_id),
          purchase_id: purchaseId,

          supplier_id: result.supplier_id,

          total_amount: result.total_amount,

          exact_total_amount: result.exact_total_amount,

          debt_reduction_amount: result.debt_reduction_amount,

          cash_refund_amount: result.cash_refund_amount,

          credit_amount: result.credit_amount,

          rounding_adjustment: result.rounding_adjustment,

          settle_cash_refund: result.settle_cash_refund,

          refund_mode: result.refund_mode,
          items_count: input?.items?.length || 0,

          notes: input?.notes || '',

          shift_id: result.shift_id,
        },
      }),
    );

    return result;
  });

  ipcMain.handle('purchases:returns:cancel', (event, input) => {
    const actorId = requireAuthenticatedAdmin(event);
    const payload = requireObjectInput(input, 'بيانات إلغاء مرتجع الشراء');

    const adminPassword = optionalStringValue(
      payload.admin_password,
      'كلمة مرور المدير',
      256,
    );

    const returnId = requirePositiveInteger(
      payload.return_id,
      'رقم مرتجع الشراء',
    );

    const reason = optionalTrimmedString(
      payload.reason,
      'سبب إلغاء مرتجع الشراء',
      500,
    );
    const chargeTransferFee = optionalBooleanValue(
      payload.charge_transfer_fee,
      'تسجيل رسوم تحويل المبلغ المرجع للمورد',
    );
    const approval = requireAdminPassword(actorId, adminPassword);

    const before = getPurchaseReturn(returnId);

    const result = runCriticalActionWithAudit(
      () =>
        cancelPurchaseReturn({
          return_id: returnId,

          reason: reason,

          charge_transfer_fee: chargeTransferFee,

          actor_id: actorId,
        }),

      (result) => ({
        actor_id: actorId,

        approved_by: approval.id,

        action: 'purchase_return_cancelled',

        entity: 'purchase_returns',

        entity_id: returnId,

        details: {
          reason: reason || null,

          purchase_id: result.purchase_id,

          restored_total: result.restored_total,

          restored_debt: result.restored_debt,

          reversed_cash: result.reversed_cash,
          transfer_fee: result.transfer_fee,
          reversed_credit: result.reversed_credit,

          reversed_rounding_adjustment: result.reversed_rounding_adjustment,

          supplier_balance: result.supplier_balance,
          items_count: result.items_count,

          cancelled_shift_id: result.cancelled_shift_id,

          before,
        },
      }),
    );

    return result;
  });

  ipcMain.handle('purchases:returns:update', (event, input) => {
    const actorId = requireAuthenticatedAdmin(event);

    const payload = requireObjectInput(input, 'بيانات تعديل مرتجع الشراء');

    const adminPassword = optionalStringValue(
      payload.admin_password,
      'كلمة مرور المدير',
      256,
    );

    const returnId = requirePositiveInteger(
      payload.return_id,
      'رقم مرتجع الشراء',
    );

    const rawItems = requireArrayInput(
      payload.items,
      'أصناف مرتجع الشراء',
      500,
    );

    if (rawItems.length === 0) {
      throw new Error('لا توجد أصناف في المرتجع');
    }

    const items = rawItems.map((rawItem) => {
      const item = requireObjectInput(rawItem, 'بيانات صنف مرتجع الشراء');

      const purchaseItemId = optionalPositiveInteger(
        item.purchase_item_id,
        'رقم بند فاتورة الشراء',
      );

      const variantId = optionalPositiveInteger(
        item.variant_id,
        'رقم صنف مرتجع الشراء',
      );

      if (!purchaseItemId && !variantId) {
        throw new Error('صنف مرتجع الشراء غير صحيح');
      }

      return {
        purchase_item_id: purchaseItemId,

        variant_id: variantId,

        quantity: requirePositiveNumber(item.quantity, 'كمية مرتجع الشراء'),
      };
    });

    input = {
      return_id: returnId,

      reason: optionalTrimmedString(
        payload.reason,
        'سبب تعديل مرتجع الشراء',
        500,
      ),

      notes: optionalTrimmedString(payload.notes, 'ملاحظات مرتجع الشراء', 2000),

      refund_mode:
        optionalEnumValue(
          payload.refund_mode,
          PURCHASE_RETURN_MODES,
          'طريقة تسوية مرتجع الشراء',
        ) ?? 'cash',

      refund_payment_method: optionalEnumValue(
        payload.refund_payment_method,
        financialAccountInputValues(PURCHASE_PAYMENT_METHODS),
        'حساب رد مرتجع الشراء',
      ),

      cash_refund_amount: optionalNonNegativeNumber(
        payload.cash_refund_amount,
        'المبلغ المستلم من المورد',
      ),

      settle_cash_refund:
        optionalBooleanValue(
          payload.settle_cash_refund,
          'تسوية كامل رد المورد',
        ) ?? false,

      items,
    };

    const approval = requireAdminPassword(actorId, adminPassword);

    const before = getPurchaseReturn(returnId);

    const criticalResult = runCriticalActionWithAudit(
      () => {
        const result = updatePurchaseReturn({
          ...input,

          return_id: returnId,

          actor_id: actorId,
        });

        const after = getPurchaseReturn(result.return_id);

        return {
          result,
          after,
        };
      },

      ({ result, after }) => ({
        actor_id: actorId,

        approved_by: approval.id,

        action: 'purchase_return_updated',

        entity: 'purchase_returns',

        entity_id: returnId,

        details: {
          reason: input?.reason || null,

          replacement_return_id: result.return_id,

          before,

          after,
        },
      }),
    );

    return criticalResult.result;
  });

  ipcMain.handle('purchases:returns:list', (event, input?: unknown) => {
    requirePermission(event, 'purchases.manage');

    const payload = requireObjectInput(input ?? {}, 'فلتر مرتجعات الشراء');

    return listPurchaseReturns({
      search:
        optionalTrimmedString(payload.search, 'بحث مرتجعات الشراء', 500) ??
        undefined,

      date_from:
        optionalDateOnly(payload.date_from, 'تاريخ بداية مرتجعات الشراء') ??
        undefined,

      date_to:
        optionalDateOnly(payload.date_to, 'تاريخ نهاية مرتجعات الشراء') ??
        undefined,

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
    });
  });

  ipcMain.handle('purchases:returns:get-by-id', (event, returnId: number) => {
    requirePermission(event, 'purchases.manage');

    return getPurchaseReturn(
      requirePositiveInteger(returnId, 'رقم مرتجع الشراء'),
    );
  });

  ipcMain.handle('suppliers:record-payment', (event, input) => {
    const actor = requirePermission(event, 'purchases.manage');

    const actorId = actor.id;

    const payload = requireObjectInput(input, 'بيانات دفعة المورد');
    const settleFullBalance =
      optionalBooleanValue(
        payload.settle_full_balance,
        'تسوية كامل رصيد المورد',
      ) ?? false;
    const paymentMethod = requireEnumValue(
      payload.payment_method ?? 'cash',
      financialAccountInputValues(PURCHASE_PAYMENT_METHODS),
      'طريقة دفع المورد',
    );

    assertEnabledPaymentMethod(paymentMethod);
    if (actor.role !== 'admin' && paymentMethod === 'store_safe') {
      throw new Error('الخزنة الآمنة متاحة لمدير النظام فقط');
    }

    input = {
      supplier_id: requirePositiveInteger(payload.supplier_id, 'رقم المورد'),

      purchase_id: optionalPositiveInteger(
        payload.purchase_id,
        'رقم فاتورة الشراء',
      ),

      amount: settleFullBalance
        ? (optionalNonNegativeMoney(payload.amount, 'مبلغ دفعة المورد') ?? 0)
        : requirePositiveMoney(payload.amount, 'مبلغ دفعة المورد'),

      settle_full_balance: settleFullBalance,

      overpayment_to_credit:
        optionalBooleanValue(
          payload.overpayment_to_credit,
          'ترحيل زيادة دفع المورد',
        ) ?? false,

      payment_method: paymentMethod,
      transfer_fee:
        payload.transfer_fee === undefined
          ? undefined
          : normalizeSupplierTransferFee(payload.transfer_fee),

      notes: optionalTrimmedString(payload.notes, 'ملاحظات دفعة المورد', 1000),
    };

    const result = runCriticalActionWithAudit(
      () =>
        recordSupplierPayment({
          ...input,

          actor_id: actorId,
        }),

      (result) => ({
        actor_id: actorId,

        action: 'supplier_payment_recorded',

        entity: 'supplier_payment_batches',

        entity_id: result.payment_batch_id,

        details: {
          payment: getSupplierPaymentAuditSnapshot(result.payment_batch_id),
          payment_method: input.payment_method,
          remaining_supplier_balance: result.remaining_supplier_balance,
          supplier_id: result.supplier_id,

          amount: result.paid_amount,
          cash_amount: result.cash_amount,
          transfer_fee: result.transfer_fee,
          transfer_fee_expense_id: result.transfer_fee_expense_id,
          total_cash_out: result.total_cash_out,

          rounding_adjustment: result.rounding_adjustment,

          settle_full_balance: result.settle_full_balance,
          allocations: result.allocations,
          overpayment_credit: result.overpayment_credit,
          remaining_overpayment_credit: result.remaining_overpayment_credit,
          shift_id: result.shift_id,
        },
      }),
    );

    return result;
  });

  ipcMain.handle('suppliers:cancel-payment', (event, input) => {
    try {
      const actorId = requireAuthenticatedAdmin(event);

      const payload = requireObjectInput(input, 'بيانات دفعة المورد');

      const batchId = requirePositiveInteger(
        payload.batch_id,
        'رقم دفعة المورد',
      );

      const reason = optionalTrimmedString(
        payload.reason,
        'سبب إلغاء دفعة المورد',
        500,
      );

      const adminPassword = optionalStringValue(
        payload.admin_password,
        'كلمة مرور المدير',
        256,
      );

      const access = getSupplierPaymentBatchAccess(batchId, actorId);

      let approvedBy: number | null = null;

      if (access.requires_admin_password) {
        approvedBy = requireAdminPassword(
          actorId,

          adminPassword,
        ).id;
      }

      let before: ReturnType<typeof getSupplierPaymentAuditSnapshot> | null =
        null;

      const result = runCriticalActionWithAudit(
        () => {
          before = getSupplierPaymentAuditSnapshot(batchId);
          return cancelSupplierPaymentBatch({
            batch_id: batchId,

            refund_transfer_fee: optionalBooleanValue(
              payload.refund_transfer_fee,
              'استرداد رسوم التحويل',
            ),

            approved_by: approvedBy,

            reason,

            actor_id: actorId,
          });
        },

        (result) => ({
          actor_id: actorId,

          approved_by: approvedBy,

          action: 'supplier_payment_cancelled',

          entity: 'supplier_payment_batches',

          entity_id: batchId,

          details: {
            before,
            after: getSupplierPaymentAuditSnapshot(batchId),
            transfer_fee_refunded: result.transfer_fee_refunded,
            cancelled_cash_amount: result.cancelled_cash_amount,
            cancelled_rounding_adjustment: result.cancelled_rounding_adjustment,
            remaining_supplier_balance: result.remaining_supplier_balance,
            supplier_id: result.supplier_id,

            amount: result.cancelled_amount,

            reason,

            shift_id: result.cancelled_shift_id,
          },
        }),
      );

      return result;
    } catch (error) {
      return {
        success: false,

        message:
          error instanceof Error ? error.message : 'تعذر إلغاء دفعة المورد',
      };
    }
  });

  ipcMain.handle('suppliers:update-payment', (event, input) => {
    try {
      const actorId = requireAuthenticatedAdmin(event);

      const payload = requireObjectInput(input, 'بيانات دفعة المورد');
      const settleFullBalance =
        optionalBooleanValue(
          payload.settle_full_balance,
          'تسوية كامل رصيد المورد',
        ) ?? false;
      const batchId = requirePositiveInteger(
        payload.batch_id,
        'رقم دفعة المورد',
      );

      const reason = requireTrimmedString(
        payload.reason,
        'سبب تعديل دفعة المورد',
        500,
      );

      const adminPassword = optionalStringValue(
        payload.admin_password,
        'كلمة مرور المدير',
        256,
      );

      const access = getSupplierPaymentBatchAccess(batchId, actorId);

      let approvedBy: number | null = null;

      if (access.requires_admin_password) {
        approvedBy = requireAdminPassword(
          actorId,

          adminPassword,
        ).id;
      }

      let before: ReturnType<typeof getSupplierPaymentAuditSnapshot> | null =
        null;

      const result = runCriticalActionWithAudit(
        () => {
          before = getSupplierPaymentAuditSnapshot(batchId);
          return updateSupplierPaymentBatch({
            batch_id: batchId,

            amount: settleFullBalance
              ? (optionalNonNegativeMoney(payload.amount, 'مبلغ دفعة المورد') ??
                0)
              : requirePositiveMoney(payload.amount, 'مبلغ دفعة المورد'),

            settle_full_balance: settleFullBalance,

            payment_method: requireEnumValue(
              payload.payment_method,
              financialAccountInputValues(PURCHASE_PAYMENT_METHODS),
              'طريقة دفع المورد',
            ),

            transfer_fee:
              payload.transfer_fee === undefined
                ? undefined
                : normalizeSupplierTransferFee(payload.transfer_fee),

            notes: optionalTrimmedString(
              payload.notes,
              'ملاحظات دفعة المورد',
              1000,
            ),

            actor_id: actorId,
          });
        },

        (result) => ({
          actor_id: actorId,

          approved_by: approvedBy,

          action: 'supplier_payment_updated',

          entity: 'supplier_payment_batches',

          entity_id: batchId,

          details: {
            before,
            after: getSupplierPaymentAuditSnapshot(result.batch_id),
            remaining_supplier_balance: result.remaining_supplier_balance,
            reapplied_supplier_credit: result.reapplied_supplier_credit,
            supplier_id: result.supplier_id,
            reason,

            replacement_batch_id: result.batch_id,

            old_amount: result.old_amount,

            new_amount: result.new_amount,
            old_cash_amount: result.old_cash_amount,

            new_cash_amount: result.new_cash_amount,

            old_transfer_fee: result.old_transfer_fee,

            new_transfer_fee: result.new_transfer_fee,

            rounding_adjustment: result.new_rounding_adjustment,

            settle_full_balance: result.settle_full_balance,
            payment_method: result.payment_method,

            shift_id: result.shift_id,
          },
        }),
      );

      return result;
    } catch (error) {
      return {
        success: false,

        message:
          error instanceof Error ? error.message : 'تعذر تعديل دفعة المورد',
      };
    }
  });

  ipcMain.handle('suppliers:statement', (event, supplierId: number) => {
    const actorId = requirePermission(event, 'purchases.manage').id;

    return getSupplierStatement(
      requirePositiveInteger(supplierId, 'رقم المورد'),
      actorId,
    );
  });

  ipcMain.handle('purchases:reorder-suggestions', (event, input?: unknown) => {
    requirePermission(event, 'purchases.manage');

    const payload = requireObjectInput(
      input ?? {},
      'فلتر اقتراحات إعادة الطلب',
    );

    return getSmartReorderSuggestions({
      categoryId: normalizeReorderCategory(payload.categoryId),

      targetDays: normalizeReorderTargetDays(payload.targetDays),
    });
  });

  ipcMain.handle('purchases:orders:list', (event, input?: unknown) => {
    requirePermission(event, 'purchases.manage');

    const payload = requireObjectInput(input ?? {}, 'فلتر أوامر الشراء');

    const status =
      optionalEnumValue(
        payload.status,
        PURCHASE_ORDER_STATUSES,
        'حالة أمر الشراء',
      ) ?? 'all';

    const supplierId = optionalPositiveInteger(
      payload.supplier_id,
      'رقم المورد',
    );

    return listPurchaseOrders({
      status,

      supplier_id: supplierId ?? undefined,

      limit:
        optionalPositiveInteger(payload.limit, 'عدد أوامر الشراء') ?? undefined,

      offset:
        optionalNonNegativeInteger(payload.offset, 'بداية أوامر الشراء') ??
        undefined,
    });
  });

  ipcMain.handle('purchases:orders:get', (event, purchaseOrderId: number) => {
    requirePermission(event, 'purchases.manage');

    return getPurchaseOrder(
      requirePositiveInteger(purchaseOrderId, 'رقم أمر الشراء'),
    );
  });

  ipcMain.handle('purchases:orders:create', (event, input) => {
    const actorId = requirePermission(event, 'purchases.manage').id;

    const payload = requireObjectInput(input, 'بيانات أمر الشراء');

    input = {
      supplier_id: requirePositiveInteger(payload.supplier_id, 'رقم المورد'),

      notes: optionalTrimmedString(payload.notes, 'ملاحظات أمر الشراء', 2000),

      items: normalizePurchaseOrderItems(payload.items),
    };

    return runCriticalActionWithAudit(
      () =>
        createPurchaseOrder({
          ...input,

          actor_id: actorId,
        }),

      (result) => ({
        actor_id: actorId,

        action: 'purchase_order_created',

        entity: 'purchase_orders',

        entity_id: result.purchase_order_id,

        details: {
          ...getPurchaseOrder(result.purchase_order_id),
          supplier_id: input.supplier_id,

          items_count: result.items_count,

          total_amount: result.total_amount,
        },
      }),
    );
  });

  ipcMain.handle('purchases:orders:update', (event, input) => {
    const actorId = requirePermission(event, 'purchases.manage').id;

    const payload = requireObjectInput(input, 'بيانات تعديل أمر الشراء');

    const orderId = requirePositiveInteger(
      payload.purchase_order_id,
      'رقم أمر الشراء',
    );

    input = {
      purchase_order_id: orderId,

      supplier_id: requirePositiveInteger(payload.supplier_id, 'رقم المورد'),

      notes: optionalTrimmedString(payload.notes, 'ملاحظات أمر الشراء', 2000),

      items: normalizePurchaseOrderItems(payload.items),
    };

    let before: ReturnType<typeof getPurchaseOrder> | null = null;

    return runCriticalActionWithAudit(
      () => {
        before = getPurchaseOrder(orderId);
        return updatePurchaseOrder(input);
      },

      (result) => ({
        actor_id: actorId,

        action: 'purchase_order_updated',

        entity: 'purchase_orders',

        entity_id: orderId,

        details: {
          before,
          after: getPurchaseOrder(orderId),
          supplier_id: result.order.supplier_id,

          items_count: result.order.items_count,

          total_amount: result.order.total_amount,
        },
      }),
    );
  });

  ipcMain.handle('purchases:orders:mark-ordered', (event, input) => {
    const actorId = requirePermission(event, 'purchases.manage').id;

    const payload = requireObjectInput(input, 'بيانات اعتماد أمر الشراء');

    const orderId = requirePositiveInteger(
      payload.purchase_order_id,
      'رقم أمر الشراء',
    );

    let before: ReturnType<typeof getPurchaseOrder> | null = null;

    return runCriticalActionWithAudit(
      () => {
        before = getPurchaseOrder(orderId);
        return markPurchaseOrderOrdered({
          purchase_order_id: orderId,

          actor_id: actorId,
        });
      },

      () => ({
        actor_id: actorId,

        action: 'purchase_order_ordered',

        entity: 'purchase_orders',

        entity_id: orderId,

        details: {
          before,
          after: getPurchaseOrder(orderId),
        },
      }),
    );
  });

  ipcMain.handle('purchases:orders:cancel', (event, input) => {
    const actorId = requirePermission(event, 'purchases.manage').id;

    const payload = requireObjectInput(input, 'بيانات إلغاء أمر الشراء');

    const orderId = requirePositiveInteger(
      payload.purchase_order_id,
      'رقم أمر الشراء',
    );

    const reason = optionalTrimmedString(
      payload.reason,
      'سبب إلغاء أمر الشراء',
      500,
    );

    let before: ReturnType<typeof getPurchaseOrder> | null = null;

    return runCriticalActionWithAudit(
      () => {
        before = getPurchaseOrder(orderId);
        return cancelPurchaseOrder({
          purchase_order_id: orderId,

          reason: reason,

          actor_id: actorId,
        });
      },

      (result) => ({
        actor_id: actorId,

        action: 'purchase_order_cancelled',

        entity: 'purchase_orders',

        entity_id: orderId,

        details: {
          before,
          after: getPurchaseOrder(orderId),
          reason: reason,
        },
      }),
    );
  });

  ipcMain.handle('purchases:orders:receive', (event, input) => {
    const actor = requirePermission(event, 'purchases.manage');

    const actorId = actor.id;

    const payload = requireObjectInput(input, 'بيانات استلام أمر الشراء');

    const orderId = requirePositiveInteger(
      payload.purchase_order_id,
      'رقم أمر الشراء',
    );

    const paymentMethod = requireEnumValue(
      payload.payment_method ?? 'cash',
      financialAccountInputValues(PURCHASE_PAYMENT_METHODS),
      'طريقة دفع أمر الشراء',
    );

    assertEnabledPaymentMethod(paymentMethod);
    if (actor.role !== 'admin' && paymentMethod === 'store_safe') {
      throw new Error('الخزنة الآمنة متاحة لمدير النظام فقط');
    }

    const discount = normalizePurchaseDiscount(payload);

    input = {
      purchase_order_id: orderId,

      paid_amount: optionalNonNegativeMoney(
        payload.paid_amount,
        'المبلغ المدفوع',
      ),

      settle_full_balance:
        optionalBooleanValue(
          payload.settle_full_balance,
          'تسوية كامل فاتورة الشراء',
        ) ?? false,

      payment_method: paymentMethod,
      transfer_fee:
        payload.transfer_fee === undefined
          ? undefined
          : normalizeSupplierTransferFee(payload.transfer_fee),

      notes: optionalTrimmedString(
        payload.notes,
        'ملاحظات استلام أمر الشراء',
        2000,
      ),

      ...discount,
    };

    let before: ReturnType<typeof getPurchaseOrder> | null = null;

    return runCriticalActionWithAudit(
      () => {
        before = getPurchaseOrder(orderId);
        return receivePurchaseOrder({
          ...input,

          purchase_order_id: orderId,

          actor_id: actorId,
        });
      },

      (result) => [
        {
          actor_id: actorId,

          action: 'purchase_created',

          entity: 'purchase_invoices',

          entity_id: result.purchaseId,

          details: {
            items: getPurchaseAuditItems(result.purchaseId),
            payments: getPurchaseAuditPayments(result.purchaseId),
            source: 'purchase_order',

            purchase_order_id: orderId,

            total_amount: result.total_amount,

            exact_total_amount: result.exact_total_amount,

            cash_amount: result.cash_amount,
            transfer_fee: result.transfer_fee,
            transfer_fee_expense_id: result.transfer_fee_expense_id,
            total_cash_out: result.total_cash_out,

            rounding_adjustment: result.rounding_adjustment,

            settle_full_balance: result.settle_full_balance,
            paid_amount: result.paid_amount,

            remaining_amount: result.remaining_amount,

            payment_status: result.payment_status,

            shift_id: result.shift_id,
          },
        },

        {
          actor_id: actorId,

          action: 'purchase_order_received',

          entity: 'purchase_orders',

          entity_id: orderId,

          details: {
            before,
            after: getPurchaseOrder(orderId),
            purchase_id: result.purchaseId,

            total_amount: result.total_amount,
          },
        },
      ],
    );
  });
}
