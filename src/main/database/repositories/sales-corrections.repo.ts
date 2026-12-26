import { isRegisteredCustomFinancialAccount } from './financial-accounts.repo';
import {
  assertCashierAccountAccess,
  assertPaymentMethodChange,
} from './payment-method-settings.repo';
import { getDb } from '../db';
import { discountPercent } from '../../../shared/sales-discount-limit';

import { cancelSaleReturn, createSaleReturn } from './sales.repo';

import {
  cancelSaleExchange,
  createSaleExchange,
  type CreateSaleExchangeInput,
} from './sales-exchange.repo';

import { resolveCashAccount } from './cash.repo';

import { getAttributableOpenCashShift } from './cash-shifts.repo';

import {
  customerRefundReference,
  getCustomerRefundFee,
  getCustomerRefundMovement,
  resolveCustomerRefundFee,
  type CustomerRefundKind,
} from './customer-refund-fees.repo';

import {
  applyTransferFeeCorrection,
  planTransferFeeCorrection,
} from './transfer-fee-corrections.repo';

import { refundLinkedTransferFee } from './expense.repo';

import { assertSystemClockStable } from '../system-clock-guard';

type ReturnCreationInput = Parameters<typeof createSaleReturn>[0];

export type UpdateSaleReturnInput = {
  return_id: number;
  actor_id: number;
  edit_reason: string;
  reason?: string | null;
  refund_payment_method?: string | null;
  /** undefined = المحسوب من إعدادات الحساب للمبلغ الجديد. */
  transfer_fee?: number;
  items: ReturnCreationInput['items'];
};

export type UpdateSaleExchangeInput = {
  exchange_id: number;
  actor_id: number;
  edit_reason: string;
  reason?: string | null;
  payment_method?: string | null;
  /** undefined = المحسوب من إعدادات الحساب للمبلغ الجديد. */
  transfer_fee?: number;
  discount_type?: CreateSaleExchangeInput['discount_type'];
  discount_input?: number;
  discount_limit_override_approved_by?: number | null;
  items: CreateSaleExchangeInput['items'];
};

type CorrectionKind = 'return' | 'exchange';

type Actor = {
  id: number;
  role: string;
  is_active: number;
};

type ExistingOperation = {
  id: number;
  original_sale_id: number;
  user_id: number | null;
  shift_id: number | null;
  cancelled_at: string | null;
  payment_method: string | null;
  reason: string | null;
};

const allowedAccounts = new Set([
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
]);

function requirePositiveId(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(message);
  }

  return value;
}

function requireCorrectionReason(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('اكتب سبب التعديل');
  }

  const reason = value.trim();

  if (reason.length > 1000) {
    throw new Error('سبب التعديل طويل جدا');
  }

  return reason;
}

function requireCorrectionActor(actorIdInput: number): Actor {
  const actorId = requirePositiveId(actorIdInput, 'المستخدم غير صحيح');

  const actor = getDb()
    .prepare('SELECT id, role, is_active FROM users WHERE id = ?')
    .get(actorId) as Actor | undefined;

  if (!actor || actor.is_active !== 1) {
    throw new Error('المستخدم غير موجود أو غير مفعل');
  }

  return actor;
}

function requireCorrectionAccess(actor: Actor, existing: ExistingOperation) {
  if (actor.role === 'admin') {
    return;
  }

  if (Number(existing.user_id) !== actor.id) {
    throw new Error('لا يمكن تعديل عملية مسجلة بواسطة مستخدم آخر');
  }

  const shift = getAttributableOpenCashShift(actor.id);

  if (!shift || Number(existing.shift_id || 0) !== Number(shift.id)) {
    throw new Error('لا يمكن تعديل العملية خارج الشفت الأصلي');
  }
}

function resolveCorrectionAccount(
  actor: Actor,
  existing: ExistingOperation,
  requested?: string | null,
) {
  const originalAccount = resolveCashAccount(existing.payment_method);

  const candidate = requested ?? originalAccount;

  if (
    typeof candidate !== 'string' ||
    (!allowedAccounts.has(candidate) &&
      !isRegisteredCustomFinancialAccount(candidate))
  ) {
    throw new Error('الحساب المالي غير صحيح');
  }

  const account = resolveCashAccount(candidate);

  if (
    actor.role !== 'admin' &&
    (originalAccount === 'store_safe' || account === 'store_safe')
  ) {
    throw new Error('الخزنة الآمنة متاحة لمدير النظام فقط');
  }

  assertCashierAccountAccess(actor.role, [originalAccount, account]);
  assertPaymentMethodChange(account, [originalAccount]);
  return account;
}

/**
 * The editable operation must be the latest
 * active return/exchange of the original sale.
 *
 * Stock movement IDs provide deterministic
 * chronology even when timestamps are equal.
 */
function assertLatestCorrection(
  kind: CorrectionKind,
  operation: ExistingOperation,
) {
  const db = getDb();

  const referenceType = kind === 'return' ? 'sale_return' : 'sale_exchange';

  const current = db
    .prepare(
      `
    SELECT MAX(id) AS movement_id
    FROM stock_movements
    WHERE reference_type = ?
      AND reference_id = ?
  `,
    )
    .get(referenceType, operation.id) as {
    movement_id: number | null;
  };

  if (!current.movement_id) {
    throw new Error('تعذر التحقق من ترتيب العملية الأصلية');
  }

  const later = db
    .prepare(
      `
    SELECT
      'return' AS kind,
      sr.id AS operation_id
    FROM sale_returns sr
    WHERE sr.original_sale_id = ?
      AND sr.cancelled_at IS NULL
      AND EXISTS (
        SELECT 1
        FROM stock_movements sm
        WHERE sm.reference_type = 'sale_return'
          AND sm.reference_id = sr.id
          AND sm.id > ?
      )

    UNION ALL

    SELECT
      'exchange' AS kind,
      se.id AS operation_id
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

    LIMIT 1
  `,
    )
    .get(
      operation.original_sale_id,
      current.movement_id,
      operation.original_sale_id,
      current.movement_id,
    ) as
    | {
        kind: CorrectionKind;
        operation_id: number;
      }
    | undefined;

  if (later) {
    const prefix = later.kind === 'return' ? 'RET-' : 'EXC-';

    const code = prefix + String(later.operation_id).padStart(5, '0');

    throw new Error(
      'يجب معالجة العملية الأحدث ' + code + ' قبل تعديل هذه العملية',
    );
  }
}

/*
 * رسوم رد الفلوس بعد التعديل: لو لم تتغير تنتقل للعملية البديلة كما هي،
 * ولو تغيرت تُعكس القديمة وتُسجل الجديدة.
 */
function correctRefundFee(input: {
  kind: CustomerRefundKind;
  previousId: number;
  replacementId: number;
  actor: Actor;
  override?: number;
}): number {
  const previousFee = getCustomerRefundFee(input.kind, input.previousId);
  const previous = getCustomerRefundMovement(input.kind, input.previousId);
  const replacement = getCustomerRefundMovement(
    input.kind,
    input.replacementId,
  );

  if (!replacement) {
    // العملية المعدلة لا ترد فلوس، فلا يوجد تحويل عليه رسوم.
    refundLinkedTransferFee({
      fee_expense_id: previousFee?.id,
      actor_id: input.actor.id,
      can_manage_all: true,
      reason: 'تصحيح رسوم التحويل',
    });
    return 0;
  }

  const fee = resolveCustomerRefundFee({
    account: replacement.payment_method,
    amount: replacement.amount,
    override: input.override,
    isAdmin: input.actor.role === 'admin',
    previousFee: previousFee?.amount,
  });

  applyTransferFeeCorrection(
    planTransferFeeCorrection({
      source: 'refund',
      sourceId: previous?.id ?? 0,
      previousAccount: previous?.payment_method ?? replacement.payment_method,
      previousAmount: previous?.amount ?? 0,
      account: replacement.payment_method,
      amount: replacement.amount,
      override: fee,
    }),
    {
      newSourceId: replacement.id,
      reference: customerRefundReference(input.kind, input.replacementId),
      actorId: input.actor.id,
      businessDate: replacement.business_date,
      shiftId: replacement.shift_id,
    },
  );

  return fee;
}

export function updateSaleReturn(input: UpdateSaleReturnInput) {
  const db = getDb();

  const returnId = requirePositiveId(input.return_id, 'رقم المرتجع غير صحيح');

  const editReason = requireCorrectionReason(input.edit_reason);

  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error('لا توجد أصناف في المرتجع المعدل');
  }

  return db.transaction(() => {
    assertSystemClockStable();

    const actor = requireCorrectionActor(input.actor_id);

    const existing = db
      .prepare(
        `
      SELECT *
      FROM sale_returns
      WHERE id = ?
    `,
      )
      .get(returnId) as ExistingOperation | undefined;

    if (!existing) {
      throw new Error('مرتجع البيع غير موجود');
    }

    if (existing.cancelled_at) {
      throw new Error('لا يمكن تعديل مرتجع ملغي أو معدل سابقا');
    }

    requireCorrectionAccess(actor, existing);

    assertLatestCorrection('return', existing);

    const account = resolveCorrectionAccount(
      actor,
      existing,
      input.refund_payment_method,
    );

    const cancellation = cancelSaleReturn({
      return_id: returnId,
      actor_id: actor.id,
      reason: 'تعديل مرتجع البيع: ' + editReason,
    });

    const created = createSaleReturn({
      original_sale_id: existing.original_sale_id,
      user_id: actor.id,
      reason: input.reason === undefined ? existing.reason : input.reason,
      refund_payment_method: account,
      transfer_fee: 0,
      previous_account: account,
      items: input.items,
    });

    const link = db
      .prepare(
        `
      UPDATE sale_returns
      SET replacement_return_id = ?
      WHERE id = ?
        AND cancelled_at IS NOT NULL
        AND replacement_return_id IS NULL
    `,
      )
      .run(created.returnId, returnId);

    if (link.changes !== 1) {
      throw new Error('تعذر ربط المرتجع بالنسخة المعدلة');
    }

    const transferFee = correctRefundFee({
      kind: 'sale_return',
      previousId: returnId,
      replacementId: created.returnId,
      actor,
      override: input.transfer_fee,
    });

    return {
      ...created,
      transfer_fee: transferFee,
      edited: true,
      replaced_return_id: returnId,
      cancellation_shift_id: cancellation.cancelled_shift_id,
      previous_cash_refund: cancellation.cash_restored,
      previous_debt_reduction: cancellation.debt_restored,
      previous_payment_method: resolveCashAccount(existing.payment_method),
      payment_method: account,
      edit_reason: editReason,
    };
  })();
}

export function updateSaleExchange(input: UpdateSaleExchangeInput) {
  const db = getDb();

  const exchangeId = requirePositiveId(
    input.exchange_id,
    'رقم الاستبدال غير صحيح',
  );

  const editReason = requireCorrectionReason(input.edit_reason);

  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error('لا توجد أصناف في الاستبدال المعدل');
  }

  return db.transaction(() => {
    assertSystemClockStable();

    const actor = requireCorrectionActor(input.actor_id);

    const existing = db
      .prepare(
        `
      SELECT *
      FROM sale_exchanges
      WHERE id = ?
    `,
      )
      .get(exchangeId) as
      | (ExistingOperation & {
          discount_type: CreateSaleExchangeInput['discount_type'];
          discount_input: number | null;
          difference_amount: number;
          exchange_discount_value: number | null;
        })
      | undefined;

    if (!existing) {
      throw new Error('عملية الاستبدال غير موجودة');
    }

    if (existing.cancelled_at) {
      throw new Error('لا يمكن تعديل استبدال ملغي أو معدل سابقا');
    }

    requireCorrectionAccess(actor, existing);

    assertLatestCorrection('exchange', existing);

    const account = resolveCorrectionAccount(
      actor,
      existing,
      input.payment_method,
    );

    const cancellation = cancelSaleExchange({
      exchange_id: exchangeId,
      actor_id: actor.id,
      reason: 'تعديل الاستبدال: ' + editReason,
    });

    const created = createSaleExchange({
      original_sale_id: existing.original_sale_id,
      user_id: actor.id,
      reason: input.reason === undefined ? existing.reason : input.reason,
      payment_method: account,
      transfer_fee: 0,
      previous_account: account,
      discount_type: input.discount_type ?? existing.discount_type ?? 'amount',
      discount_input: input.discount_input ?? existing.discount_input ?? 0,
      discount_limit_override_approved_by:
        input.discount_limit_override_approved_by,
      previous_discount_percent: discountPercent(
        Number(existing.exchange_discount_value || 0),
        Math.max(0, Number(existing.difference_amount || 0)) +
          Number(existing.exchange_discount_value || 0),
      ),
      items: input.items,
    });

    const link = db
      .prepare(
        `
      UPDATE sale_exchanges
      SET replacement_exchange_id = ?
      WHERE id = ?
        AND cancelled_at IS NOT NULL
        AND replacement_exchange_id IS NULL
    `,
      )
      .run(created.exchangeId, exchangeId);

    if (link.changes !== 1) {
      throw new Error('تعذر ربط الاستبدال بالنسخة المعدلة');
    }

    const transferFee = correctRefundFee({
      kind: 'sale_exchange',
      previousId: exchangeId,
      replacementId: created.exchangeId,
      actor,
      override: input.transfer_fee,
    });

    return {
      ...created,
      transfer_fee: transferFee,
      edited: true,
      replaced_exchange_id: exchangeId,
      cancellation_shift_id: cancellation.cancelled_shift_id,
      previous_cash_collection: cancellation.cash_refunded,
      previous_cash_refund: cancellation.cash_collected,
      previous_debt_reduction: cancellation.debt_restored,
      previous_payment_method: resolveCashAccount(existing.payment_method),
      edit_reason: editReason,
    };
  })();
}
