import { usePaymentMethodSettings } from '../utils/use-payment-method-settings';
import { formatMoney } from '../../shared/money';
import { getPaymentMethodLabel } from '../utils/payment-method';

type Snapshot = {
  value: number;
  cash_collection: number;
  cash_refund: number;
  transfer_fee: number;
  debt_reduction: number;
};
type Settlement = {
  previous: Snapshot;
  proposed: Snapshot;
  cash_accounts: Array<{
    account: string;
    before?: number;
    after?: number;
    delta: number;
  }>;
  customer: {
    balance_before: number;
    balance_after: number;
    balance_delta: number;
    points_delta: number;
  } | null;
  inventory: Array<{
    variant_id: number;
    before: number;
    after: number;
    delta: number;
  }>;
};
const money = (value: number) => formatMoney(value);
const nonzero = (n: number) => Math.abs(n) > 0.005;

export default function SaleCorrectionSettlementSummary({
  kind,
  data,
  isAdmin,
}: {
  kind: 'return' | 'exchange';
  data: Settlement;
  isAdmin: boolean;
}) {
  usePaymentMethodSettings();

  const cashAccounts = data.cash_accounts.filter((a) => nonzero(a.delta));
  // الرسوم مصروف على المحل، فلا تدخل في تسوية العميل.
  const feeDelta =
    Number(data.proposed.transfer_fee || 0) -
    Number(data.previous.transfer_fee || 0);
  const cashDelta =
    Math.round(
      (data.cash_accounts.reduce((sum, a) => sum + Number(a.delta || 0), 0) +
        feeDelta) *
        100,
    ) / 100;
  const debtDelta = Number(data.customer?.balance_delta || 0);
  const kindLabel = kind === 'return' ? 'قيمة المرتجع' : 'فرق الاستبدال';
  const cashLabel =
    cashDelta > 0
      ? 'المحل هيحصّل من العميل'
      : cashDelta < 0
        ? 'المحل هيرد للعميل'
        : 'لا يوجد فرق نقدي صافي';
  const debtLabel =
    debtDelta > 0
      ? 'مديونية العميل هتزيد'
      : debtDelta < 0
        ? 'مديونية العميل هتقل'
        : 'المديونية ثابتة';
  return (
    <section
      className="sale-correction-summary-v7"
      aria-label="ملخص تسوية التعديل"
    >
      <div className="sale-correction-summary-v7-heading">
        <strong>ملخص التعديل ببساطة</strong>
        <small>
          ده صافي أثر إلغاء العملية القديمة وتسجيل النسخة المعدلة، مش عملية
          جديدة فوق القديمة.
        </small>
      </div>
      <div className="sale-correction-summary-v7-grid">
        <div>
          <span>{kindLabel} قبل</span>
          <strong>{money(data.previous.value)}</strong>
          <span>بعد التعديل</span>
          <strong>{money(data.proposed.value)}</strong>
        </div>
        <div className="sale-correction-summary-v7-main">
          <span>{cashLabel}</span>
          <strong>{money(Math.abs(cashDelta))}</strong>
          <small>
            {cashAccounts.length > 1 && !nonzero(cashDelta)
              ? 'قد توجد حركة بين حسابات مختلفة؛ التفاصيل بالأسفل.'
              : 'صافي التسوية مع العميل.'}
          </small>
        </div>
        {data.customer && (
          <div>
            <span>{debtLabel}</span>
            <strong>{money(Math.abs(debtDelta))}</strong>
            <small>
              المديونية بعد التعديل: {money(data.customer.balance_after)}
            </small>
          </div>
        )}
      </div>
      <div className="sale-correction-summary-v7-note">
        {nonzero(cashDelta)
          ? 'المبلغ النقدي أعلاه هو الفرق المطلوب تسويته مقارنة بالعملية القديمة.'
          : 'مفيش فرق نقدي صافي.'}{' '}
        التخفيض في المديونية مش قبض أو رد نقدية.
      </div>
      <details className="sale-correction-summary-v7-details">
        <summary>عرض تفاصيل الحسابات والكميات قبل وبعد</summary>
        <div className="sale-correction-summary-v7-detail-grid">
          <div>
            تحصيل من العميل: {money(data.previous.cash_collection)} ←{' '}
            {money(data.proposed.cash_collection)}
          </div>
          <div>
            رد للعميل: {money(data.previous.cash_refund)} ←{' '}
            {money(data.proposed.cash_refund)}
          </div>
          {(nonzero(data.previous.transfer_fee) ||
            nonzero(data.proposed.transfer_fee)) && (
            <div>
              رسوم التحويل (مصروف): {money(data.previous.transfer_fee)} ←{' '}
              {money(data.proposed.transfer_fee)}
            </div>
          )}
          <div>
            خفض المديونية: {money(data.previous.debt_reduction)} ←{' '}
            {money(data.proposed.debt_reduction)}
          </div>
          {data.customer && (
            <div>
              نقاط الولاء: {data.customer.points_delta > 0 ? '+' : ''}
              {data.customer.points_delta}
            </div>
          )}
          <strong>أثر الحسابات المالية</strong>
          {cashAccounts.length === 0 && (
            <div>لا يوجد تغيير في رصيد أي حساب مالي.</div>
          )}
          {cashAccounts.map((a) => (
            <div key={a.account}>
              {/* ERP_ACCOUNT_BALANCE_PRIVACY_V9 */}
              {getPaymentMethodLabel(a.account)}:{' '}
              {a.delta > 0 ? 'دخول ' : 'خروج '}
              {money(Math.abs(a.delta))}
              {isAdmin &&
                typeof a.before === 'number' &&
                typeof a.after === 'number' && (
                  <span>
                    {' '}
                    (الرصيد {money(a.before)} ← {money(a.after)})
                  </span>
                )}
            </div>
          ))}
          <strong>حركة المخزون الناتجة عن التعديل</strong>
          {data.inventory.length === 0 && <div>لا يوجد فرق في الكميات.</div>}
          {data.inventory.map((x) => (
            <div key={x.variant_id}>
              صنف #{x.variant_id}: {x.delta > 0 ? '+' : ''}
              {x.delta} قطعة
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}
