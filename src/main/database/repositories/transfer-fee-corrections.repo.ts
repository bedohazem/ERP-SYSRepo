import { getDb } from '../db';
import { resolveCashAccount } from './cash.repo';
import { refundLinkedTransferFee } from './expense.repo';
import {
  FEE_SOURCE_TABLE,
  getLinkedTransferFee,
  recordLinkedTransferFee,
  resolveOutgoingTransferFee,
  type FeeSource,
} from './supplier-transfer-fees.repo';

/*
 * رسوم عملية يتم تعديلها، سواء على نفس الصف أو بصف بديل.
 * لو الرسوم لم تُرسل نحتفظ بالقديمة ما دام المبلغ والحساب ثابتين،
 * وإلا نعيد حسابها من إعدادات الحساب.
 */
export function planTransferFeeCorrection(input: {
  source: FeeSource;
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
    : input.amount > 0
      ? resolveOutgoingTransferFee(input.account, input.amount, input.override)
      : 0;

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
    supplierId?: number;
    reference?: string;
    actorId: number;
    approvedBy?: number | null;
    businessDate: string;
    shiftId: number | null;
  },
) {
  const link = getDb().prepare(
    `UPDATE ${FEE_SOURCE_TABLE[plan.source]}
     SET transfer_fee_expense_id = ? WHERE id = ?`,
  );

  if (!plan.changed) {
    // العملية المصححة تحتفظ بنفس الرسوم الفعلية.
    if (plan.previousId) link.run(plan.previousId, input.newSourceId);
    return;
  }

  refundLinkedTransferFee({
    fee_expense_id: plan.previousId,
    actor_id: input.actorId,
    can_manage_all: true,
    approved_by: input.approvedBy,
    reason: 'تصحيح رسوم التحويل',
  });

  // التعديل على نفس الصف يفك الرسوم القديمة قبل ربط الجديدة.
  link.run(null, input.newSourceId);

  recordLinkedTransferFee({
    source: plan.source,
    sourceId: input.newSourceId,
    liabilityId: input.liabilityId,
    supplierId: input.supplierId,
    reference: input.reference,
    cashAmount: plan.cashAmount,
    fee: plan.fee,
    account: plan.account,
    actorId: input.actorId,
    businessDate: input.businessDate,
    shiftId: input.shiftId,
  });
}
