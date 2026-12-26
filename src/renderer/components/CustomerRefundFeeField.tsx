import type { CSSProperties } from 'react';
import { formatMoney, preciseSum } from '../../shared/money';
import { transferFeeFromDraft } from '../../shared/transfer-fee-rules';
import type { PaymentMethodSettings } from '../../shared/payment-method-settings';
import SupplierTransferFeeField from './SupplierTransferFeeField';
import './supplier-transfer-fee-field.css';

type RefundPayment = { method: string; amount: number };

const PHYSICAL_CASH = ['cash', 'store_cash', 'store_safe', 'owner_cash'];

/*
 * رسوم رد فلوس للعميل: تلقائية من إعدادات الحساب.
 * allowManual (المدير) يسمح بكتابة القيمة الفعلية، وغير كده اختيار
 * بين تسجيل المحسوب و"مفيش رسوم" لو مفيش تحويل اتبعت.
 */
export default function CustomerRefundFeeField({
  payments,
  value,
  onChange,
  settings,
  allowManual,
  inputStyle,
  disabled,
  recipient = 'للعميل',
}: {
  payments: RefundPayment[];
  value: string;
  onChange: (value: string) => void;
  settings: PaymentMethodSettings;
  allowManual: boolean;
  inputStyle: CSSProperties;
  disabled?: boolean;
  recipient?: 'للعميل' | 'للمورد';
}) {
  const refunds = payments.filter(
    (payment) => payment.method && payment.amount > 0,
  );
  if (refunds.length === 0) return null;

  let automatic: number;
  try {
    automatic = preciseSum(
      refunds.map((payment) =>
        transferFeeFromDraft(settings, payment.method, payment.amount, ''),
      ),
    );
  } catch {
    return null;
  }

  const cashOnly = refunds.every((payment) =>
    PHYSICAL_CASH.includes(payment.method),
  );
  const hasFee = automatic > 0 || Number(value) > 0;
  if (!hasFee && (cashOnly || !allowManual)) return null;

  if (allowManual && refunds.length === 1) {
    return (
      <SupplierTransferFeeField
        settings={settings}
        method={refunds[0].method}
        amount={String(refunds[0].amount)}
        value={value}
        onChange={onChange}
        inputStyle={inputStyle}
        disabled={disabled}
        principalLabel="المبلغ المردود"
        fractional
      />
    );
  }

  const withoutFee = value.trim() !== '' && Number(value) === 0;
  const fee = value.trim() === '' ? automatic : Number(value);

  return (
    <section
      className="erp-transfer-fee"
      dir="rtl"
      aria-label="رسوم تحويل المبلغ المردود"
    >
      <div className="erp-tf-heading">
        <strong>رسوم التحويل {recipient}</strong>
        <div className="erp-tf-mode" role="group" aria-label="تسجيل الرسوم">
          <button
            type="button"
            aria-pressed={!withoutFee}
            disabled={disabled}
            onClick={() => {
              if (withoutFee) onChange('');
            }}
          >
            {formatMoney(withoutFee ? automatic : fee)}
          </button>
          <button
            type="button"
            aria-pressed={withoutFee}
            disabled={disabled}
            onClick={() => onChange('0')}
          >
            مفيش رسوم
          </button>
        </div>
      </div>
      <small>
        {withoutFee
          ? `مش هتتسجل رسوم. اختارها لو مفيش تحويل اتبعت ${recipient}.`
          : 'هتتخصم من نفس الحساب وتتسجل مصروف، والمبلغ نفسه يوصل كامل.'}
      </small>
    </section>
  );
}
