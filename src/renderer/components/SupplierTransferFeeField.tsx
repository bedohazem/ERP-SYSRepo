import type { CSSProperties } from 'react';
import { roundMoney, roundFinancial } from '../../shared/money';
import { supplierTransferCashTotal } from '../../shared/supplier-transfer-fee';
import { transferFeeFromDraft } from '../../shared/transfer-fee-rules';
import type { PaymentMethodSettings } from '../../shared/payment-method-settings';
import './supplier-transfer-fee-field.css';

// ERP_PAYMENT_SETTINGS_UI_V22A
export default function SupplierTransferFeeField({
  value,
  onChange,
  amount,
  inputStyle,
  disabled,
  settings,
  method,
  fractional = false,
  principalLabel = 'أصل الدفعة',
}: {
  value: string;
  onChange: (value: string) => void;
  amount: string;
  inputStyle: CSSProperties;
  disabled?: boolean;
  settings: PaymentMethodSettings;
  method: string;
  fractional?: boolean;
  principalLabel?: string;
}) {
  const raw = Number(amount || 0);
  const cashAmount = fractional ? roundFinancial(raw) : roundMoney(raw);
  const isAuto = value.trim() === '';
  let fee = 0,
    automatic = 0;
  let total: number | null = null;
  let automaticValid = false;
  try {
    if (!Number.isFinite(raw) || raw < 0) throw new Error('Invalid amount');
    automatic = transferFeeFromDraft(settings, method, cashAmount, '');
    automaticValid = true;
    fee = transferFeeFromDraft(settings, method, cashAmount, value);
    total = supplierTransferCashTotal(cashAmount, fee);
  } catch {
    /* invalid input displayed and blocked by save */
  }
  const money = (n: number) =>
    n.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }) + ' ج.م';
  return (
    <section className="erp-transfer-fee" dir="rtl" aria-label="رسوم التحويل">
      <div className="erp-tf-heading">
        <strong>رسوم التحويل</strong>
        <div
          className="erp-tf-mode"
          role="group"
          aria-label="طريقة حساب الرسوم"
        >
          <button
            type="button"
            aria-pressed={isAuto}
            disabled={disabled}
            onClick={() => onChange('')}
          >
            تلقائي
          </button>
          <button
            type="button"
            aria-pressed={!isAuto}
            disabled={disabled || !automaticValid}
            onClick={() => {
              if (isAuto) onChange(automatic.toFixed(2));
            }}
          >
            يدوي
          </button>
        </div>
      </div>
      {isAuto ? (
        <div className="erp-tf-calculated">
          <span>الرسوم حسب الإعدادات</span>
          <strong>{automaticValid ? money(automatic) : '—'}</strong>
        </div>
      ) : (
        <label className="erp-tf-manual">
          <span>الرسوم الفعلية (ج.م)</span>
          <input
            aria-label="الرسوم الفعلية"
            type="number"
            min={0}
            step="0.01"
            inputMode="decimal"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            style={inputStyle}
            disabled={disabled}
          />
          <small>
            المحسوب: {money(automatic)}. اكتب صفر لعدم تسجيل رسوم، أو اختر
            تلقائي.
          </small>
        </label>
      )}
      {total === null ? (
        <small role="alert" className="erp-tf-error">
          راجع مبلغ الدفعة والرسوم.
        </small>
      ) : (
        <div className="erp-tf-summary" aria-live="polite">
          <div>
            <span>{principalLabel}</span>
            <strong>{money(cashAmount)}</strong>
          </div>
          <div>
            <span>مصروف الرسوم</span>
            <strong>{money(fee)}</strong>
          </div>
          <div className="erp-tf-total">
            <span>إجمالي الخارج من الحساب</span>
            <strong>{money(total)}</strong>
          </div>
        </div>
      )}
    </section>
  );
}
