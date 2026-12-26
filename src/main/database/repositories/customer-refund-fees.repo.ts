import { getDb } from '../db';
import {
  recordLinkedTransferFee,
  resolveOutgoingTransferFee,
} from './supplier-transfer-fees.repo';
import { refundLinkedTransferFee } from './expense.repo';

/** نوع حركة رد الفلوس كما هو محفوظ في cash_movements.reference_type. */
export type CustomerRefundKind =
  | 'sale_return'
  | 'sale_exchange'
  | 'sale_cancel'
  | 'sale_exchange_cancel'
  | 'customer_payment_cancel';

export type CustomerRefundFee = {
  id: number;
  movement_id: number;
  amount: number;
  payment_method: string;
  cancelled_at: string | null;
};

export function customerRefundReference(kind: CustomerRefundKind, id: number) {
  switch (kind) {
    case 'sale_cancel':
      return `عن إلغاء فاتورة بيع #${id}`;
    case 'customer_payment_cancel':
      return `عن إلغاء دفعة عميل #${id}`;
    case 'sale_return':
      return `RET-${String(id).padStart(5, '0')}`;
    case 'sale_exchange_cancel':
      return `عن إلغاء استبدال EXC-${String(id).padStart(5, '0')}`;
    case 'sale_exchange':
      return `EXC-${String(id).padStart(5, '0')}`;
  }
}

/*
 * undefined = الرسوم المحسوبة من إعدادات الحساب.
 * الكاشير يسجل المحسوب أو أقل (مثل صفر لو مفيش تحويل)،
 * والزيادة عن المحسوب قرار مدير.
 */
export function resolveCustomerRefundFee(input: {
  account: string;
  amount: number;
  override?: number;
  isAdmin: boolean;
  previousFee?: number;
}): number {
  if (input.amount <= 0) return 0;

  const automatic = resolveOutgoingTransferFee(input.account, input.amount);
  if (input.override === undefined) return automatic;

  const fee = resolveOutgoingTransferFee(
    input.account,
    input.amount,
    input.override,
  );

  if (!input.isAdmin && fee > Math.max(automatic, input.previousFee ?? 0)) {
    throw new Error('زيادة رسوم التحويل عن المحسوب متاحة لمدير النظام فقط');
  }

  return fee;
}

export function recordCustomerRefundFee(input: {
  kind: CustomerRefundKind;
  sourceId: number;
  movementId: number;
  amount: number;
  fee: number;
  account: string;
  actorId: number;
  businessDate: string;
  shiftId: number | null;
}) {
  return recordLinkedTransferFee({
    source: 'refund',
    sourceId: input.movementId,
    reference: customerRefundReference(input.kind, input.sourceId),
    cashAmount: input.amount,
    fee: input.fee,
    account: input.account,
    actorId: input.actorId,
    businessDate: input.businessDate,
    shiftId: input.shiftId,
  });
}

/** حركة رد الفلوس الأصلية لمرتجع أو استبدال. */
export function getCustomerRefundMovement(
  kind: CustomerRefundKind,
  sourceId: number,
) {
  return getDb()
    .prepare(
      `
      SELECT id, amount, payment_method, business_date, shift_id
      FROM cash_movements
      WHERE reference_type = ?
        AND reference_id = ?
        AND direction = 'out'
      ORDER BY id DESC
      LIMIT 1
      `,
    )
    .get(kind, sourceId) as
    | {
        id: number;
        amount: number;
        payment_method: string;
        business_date: string;
        shift_id: number | null;
      }
    | undefined;
}

/** رسوم رد الفلوس السارية، لعرضها أو السؤال عنها عند الإلغاء. */
export function getCustomerRefundFee(
  kind: CustomerRefundKind,
  sourceId: number,
): CustomerRefundFee | null {
  const row = getDb()
    .prepare(
      `
      SELECT
        fee.id,
        fee.amount,
        fee.payment_method,
        fee.cancelled_at,
        cm.id AS movement_id
      FROM cash_movements cm
      JOIN expenses fee
        ON fee.id = cm.transfer_fee_expense_id
      WHERE cm.reference_type = ?
        AND cm.reference_id = ?
        AND cm.direction = 'out'
        AND fee.cancelled_at IS NULL
      ORDER BY cm.id DESC
      LIMIT 1
      `,
    )
    .get(kind, sourceId) as CustomerRefundFee | undefined;

  return row ?? null;
}

/** يعكس الرسوم فقط لو المستخدم أكد أن التحويل لم يتم أو أن رسومه رجعت. */
export function refundCustomerRefundFee(input: {
  kind: CustomerRefundKind;
  sourceId: number;
  actorId: number;
  approvedBy?: number | null;
  reason: string;
}): boolean {
  return refundLinkedTransferFee({
    fee_expense_id: getCustomerRefundFee(input.kind, input.sourceId)?.id,
    actor_id: input.actorId,
    can_manage_all: true,
    approved_by: input.approvedBy,
    reason: input.reason,
  });
}
