// ERP_PAYMENT_TRANSFER_FEE_RULES_V21
import {
  preciseAdd,
  preciseDivide,
  preciseMultiply,
  roundMoney,
} from './money';
import {
  normalizeSupplierTransferFee,
  supplierTransferCashTotal,
} from './supplier-transfer-fee';
import { getPaymentPreference } from './payment-method-settings';
import type { PaymentMethodSettings } from './payment-method-settings';

export type TransferFeeRule = {
  percent: number;
  fixed: number;
  min: number;
  max: number | null;
};
export const EMPTY_TRANSFER_FEE_RULE: TransferFeeRule = {
  percent: 0,
  fixed: 0,
  min: 0,
  max: null,
};
export function normalizeTransferFeeRule(value: unknown): TransferFeeRule {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('إعداد رسوم التحويل غير صحيح');
  const rule = value as Record<string, unknown>;
  const percent = rule.percent;
  if (
    typeof percent !== 'number' ||
    !Number.isFinite(percent) ||
    percent < 0 ||
    percent > 100
  )
    throw new Error('نسبة الرسوم يجب أن تكون بين صفر و100');
  if (
    typeof rule.fixed !== 'number' ||
    typeof rule.min !== 'number' ||
    (rule.max !== null && typeof rule.max !== 'number')
  )
    throw new Error('بيانات الرسوم ناقصة');
  const fixed = normalizeSupplierTransferFee(rule.fixed);
  const min = normalizeSupplierTransferFee(rule.min);
  const max = rule.max === null ? null : normalizeSupplierTransferFee(rule.max);
  if (max !== null && max < min)
    throw new Error('الحد الأقصى للرسوم يجب ألا يقل عن الحد الأدنى');
  return { percent, fixed, min, max };
}
export function calculateTransferFee(
  amount: number,
  rule: TransferFeeRule = EMPTY_TRANSFER_FEE_RULE,
): number {
  if (!Number.isFinite(amount) || amount < 0)
    throw new Error('مبلغ التحويل غير صحيح');
  const clean = normalizeTransferFeeRule(rule);
  if (amount === 0) return 0;
  let fee = Math.max(
    clean.min,
    preciseAdd(
      clean.fixed,
      preciseDivide(preciseMultiply(amount, clean.percent), 100),
    ),
  );
  if (clean.max !== null) fee = Math.min(fee, clean.max);
  return normalizeSupplierTransferFee(
    roundMoney(preciseMultiply(fee, 100)) / 100,
  );
}
export function configuredTransferFee(
  settings: PaymentMethodSettings,
  method: string,
  amount: number,
  override?: number,
): number {
  if (!getPaymentPreference(settings, method))
    throw new Error('وسيلة الدفع غير معروفة');
  const fee =
    override === undefined
      ? calculateTransferFee(
          amount,
          getPaymentPreference(settings, method)?.transfer_fee,
        )
      : normalizeSupplierTransferFee(override);
  supplierTransferCashTotal(amount, fee);
  return fee;
}
/*
 * قيمة خانة الرسوم عند فتح عملية للتعديل:
 * فارغة (تلقائي) لو الرسوم المسجلة هي نفس المحسوب، وإلا القيمة المسجلة.
 */
export function transferFeeToDraft(
  settings: PaymentMethodSettings,
  method: string,
  amount: number,
  currentFee: number,
): string {
  if (amount <= 0) return '';
  try {
    if (configuredTransferFee(settings, method, amount) === currentFee) {
      return '';
    }
  } catch {
    // حساب غير معروف في الإعدادات الحالية: نعرض القيمة المسجلة.
  }
  return String(currentFee);
}
/** undefined يترك حساب الرسوم لإعدادات الحساب وقت الحفظ. */
export function transferFeeOverride(draft: string): number | undefined {
  return draft.trim() === '' ? undefined : Number(draft);
}
export function transferFeeFromDraft(
  settings: PaymentMethodSettings,
  method: string,
  amount: number,
  draft: string,
): number {
  return configuredTransferFee(
    settings,
    method,
    amount,
    draft.trim() === '' ? undefined : Number(draft),
  );
}
