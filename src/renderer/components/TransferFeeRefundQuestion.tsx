import { formatMoney } from '../../shared/money';
import './supplier-transfer-fee-field.css';

type TransferFee = {
  amount: number;
  cancelled_at?: string | null;
};

/*
 * الافتراضي "لا": التحويل الذي تم لا ترجع رسومه.
 * "نعم" لعملية سُجلت بالغلط ولم يُرسل تحويلها.
 */
export default function TransferFeeRefundQuestion({
  fee,
  value,
  onChange,
  disabled,
}: {
  fee: TransferFee | null | undefined;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  if (!fee || fee.cancelled_at || Number(fee.amount) <= 0) return null;

  return (
    <section
      className="erp-transfer-fee"
      dir="rtl"
      aria-label="استرداد رسوم التحويل"
    >
      <div className="erp-tf-heading">
        <strong>رسوم التحويل {formatMoney(fee.amount)} رجعت؟</strong>
        <div className="erp-tf-mode" role="group" aria-label="هل رجعت الرسوم؟">
          <button
            type="button"
            aria-pressed={!value}
            disabled={disabled}
            onClick={() => onChange(false)}
          >
            لا
          </button>
          <button
            type="button"
            aria-pressed={value}
            disabled={disabled}
            onClick={() => onChange(true)}
          >
            نعم
          </button>
        </div>
      </div>
      <small>
        {value
          ? 'الرسوم هترجع للحساب وتتشال من المصروفات. اختارها لو التحويل ما اتبعتش أصلًا.'
          : 'التحويل اتبعت والرسوم اتخصمت، فهتفضل مسجلة كمصروف.'}
      </small>
    </section>
  );
}
