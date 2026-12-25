import { getDb } from '../db';
import { resolveCashAccount } from './cash.repo';
import { refundLinkedTransferFee } from './expense.repo';
import {
  getLinkedTransferFee,
  recordLinkedTransferFee,
  resolveOutgoingTransferFee,
} from './supplier-transfer-fees.repo';

const REPLACEABLE_TABLE = {
  liability: 'store_liability_payments',
  transfer: 'cash_movements',
} as const;

type Source = keyof typeof REPLACEABLE_TABLE;

/*
 * رسوم عملية يتم تعديلها بصف بديل.
 * لو الرسوم لم تُرسل نحتفظ بالقديمة ما دام المبلغ والحساب ثابتين،
 * وإلا نعيد حسابها من إعدادات الحساب.
 */
export function planTransferFeeCorrection(input: {
  source: Source;
  sourceId: number;
  previousAccount: string;
  previousAmount: number;
  account: string;
  amount: number;
  override?: number;
}) {
  const linked = getLinkedTransferFee(input.source, input.sourceId);
  const previous = linked?.cancelled_at ? undefined : linked;
  const previousAmount = Number(previous?.amount || 0);
  const accountChanged =
    resolveCashAccount(input.account) !==
    resolveCashAccount(input.previousAccount);

  const keep =
    input.override === undefined &&
    (!previous || !(accountChanged || input.amount !== input.previousAmount));

  const fee = keep
    ? previousAmount
    : resolveOutgoingTransferFee(input.account, input.amount, input.override);

  return {
    source: input.source,
    cashAmount: input.amount,
    account: input.account,
    previousId: previous?.id ?? null,
    previousAmount,
    fee,
    changed: fee !== previousAmount || (previousAmount > 0 && accountChanged),
  };
}

export function applyTransferFeeCorrection(
  plan: ReturnType<typeof planTransferFeeCorrection>,
  input: {
    newSourceId: number;
    liabilityId?: number;
    actorId: number;
    approvedBy?: number | null;
    businessDate: string;
    shiftId: number | null;
  },
) {
  if (!plan.changed) {
    // العملية المصححة تحتفظ بنفس الرسوم الفعلية.
    if (plan.previousId) {
      getDb()
        .prepare(
          `UPDATE ${REPLACEABLE_TABLE[plan.source]}
           SET transfer_fee_expense_id = ? WHERE id = ?`,
        )
        .run(plan.previousId, input.newSourceId);
    }
    return;
  }

  refundLinkedTransferFee({
    fee_expense_id: plan.previousId,
    actor_id: input.actorId,
    can_manage_all: true,
    approved_by: input.approvedBy,
    reason: 'تصحيح رسوم التحويل',
  });

  recordLinkedTransferFee({
    source: plan.source,
    sourceId: input.newSourceId,
    liabilityId: input.liabilityId,
    cashAmount: plan.cashAmount,
    fee: plan.fee,
    account: plan.account,
    actorId: input.actorId,
    businessDate: input.businessDate,
    shiftId: input.shiftId,
  });
}
