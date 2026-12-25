// ERP_SUPPLIER_TRANSFER_FEES_V20
import { preciseAdd, roundFinancial } from './money';

export function normalizeSupplierTransferFee(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1_000_000_000
  ) {
    throw new Error('رسوم التحويل غير صحيحة');
  }
  const fee = roundFinancial(value);
  if (fee !== value)
    throw new Error('رسوم التحويل يجب ألا تتجاوز منزلتين عشريتين');
  return fee;
}

export function supplierTransferCashTotal(
  cashAmount: number,
  fee: number,
): number {
  const normalized = normalizeSupplierTransferFee(fee);
  if (
    !Number.isFinite(cashAmount) ||
    cashAmount < 0 ||
    (cashAmount === 0 && normalized > 0)
  ) {
    throw new Error('لا يمكن تسجيل رسوم تحويل بدون دفعة فعلية');
  }
  return roundFinancial(preciseAdd(cashAmount, normalized));
}
