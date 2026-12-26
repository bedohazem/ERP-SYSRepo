import { configuredPaymentOptions } from '../../shared/payment-method-settings';
import {
  transferFeeOverride,
  transferFeeToDraft,
} from '../../shared/transfer-fee-rules';
import CustomerRefundFeeField from './CustomerRefundFeeField';
import {
  usePaymentMethodSettings,
  useFinancialAccountOptions,
} from '../utils/use-payment-method-settings';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { getPaymentMethodLabel } from '../utils/payment-method';
import { formatMoney } from '../../shared/money';
import SaleCorrectionSettlementSummary from './SaleCorrectionSettlementSummary';
import SelectedProductSummary from './SelectedProductSummary';

type Target = {
  id: number;
  code: string;
  original_sale_id: number;
  payment_method: string;
  refund_amount: number;
  cash_refund_amount?: number;
  transfer_fee?: { amount: number } | null;
  debt_reduction_amount?: number;
  reason?: string | null;
  requires_admin_password?: number | boolean;
};

type Line = {
  // ERP_EDIT_ACTUAL_PROMO_PRICES_V14
  offerNetUnitPrice: number | null;
  sale_item_id: number;
  variant_id: number;
  name: string;
  barcode: string;
  size: string;
  color: string;
  old_quantity: number;
  max_quantity: number;
  quantity: number;
};

type Payload = Parameters<typeof window.api.previewSaleReturnUpdate>[0];
type FinancialPreview = Awaited<
  ReturnType<typeof window.api.previewSaleReturnUpdate>
>;

type Props = {
  target: Target | null;
  isAdmin: boolean;
  onClose: () => void;
  onSaved: (code: string) => void;
};

const inputStyle: CSSProperties = {
  width: '100%',
  minHeight: 40,
  padding: '9px 11px',
  boxSizing: 'border-box',
  border: '1px solid rgba(148,163,184,0.3)',
  borderRadius: 9,
  background: '#1e293b',
  color: '#f8fafc',
  outline: 'none',
};

const actionStyle: CSSProperties = {
  minHeight: 42,
  borderRadius: 10,
  padding: '10px 16px',
  fontWeight: 800,
  cursor: 'pointer',
};

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const match = error.message.match(
      /Error invoking remote method '[^']+': Error: (.*)$/,
    );
    return match?.[1] || error.message;
  }
  return String(error || 'حصل خطأ غير متوقع');
}

function saleItemOfferNetUnitPrice(item: any): number | null {
  const unit = Number(item?.unit_price);
  const quantity = Number(item?.quantity);
  const discount = Number(item?.promotion_discount_value ?? 0);

  if (
    !Number.isFinite(unit) ||
    unit < 0 ||
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    !Number.isFinite(discount) ||
    discount < 0
  ) {
    return null;
  }

  if (Number(item?.is_gift || 0) === 1) return 0;

  return Math.max(0, Math.round((unit - discount / quantity) * 100) / 100);
}

function money(value: unknown) {
  return formatMoney(value);
}

export default function SaleReturnEditModal({
  target,
  isAdmin,
  onClose,
  onSaved,
}: Props) {
  const { ADMIN_CASH_ACCOUNT_OPTIONS, CASH_ACCOUNT_OPTIONS } =
    useFinancialAccountOptions();
  const paymentMethodSettings = usePaymentMethodSettings();

  const [lines, setLines] = useState<Line[]>([]);
  const [returnSearch, setReturnSearch] = useState('');
  const [focusedReturnLine, setFocusedReturnLine] = useState<number | null>(
    null,
  );
  const [feeDraft, setFeeDraft] = useState('');
  const [refundAmount, setRefundAmount] = useState(0);
  const [account, setAccount] = useState('store_cash');
  const [reason, setReason] = useState('');
  const [editReason, setEditReason] = useState('');
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{
    signature: string;
    data: FinancialPreview;
  } | null>(null);
  const revision = useRef(0);

  useEffect(() => {
    revision.current += 1;
    setPreview(null);
    setError('');
    setLines([]);
    setReturnSearch('');
    setFocusedReturnLine(null);
    setAdminUsername('');
    setAdminPassword('');

    if (!target) return;

    let cancelled = false;
    setLoading(true);
    const previousAccount = target.payment_method || 'store_cash';
    const legacyAccounts: Record<string, string> = {
      cash: 'store_cash',
      card: 'fawry_machine',
      wallet: 'owner_vodafone',
      bank: 'owner_bank',
      bank_transfer: 'owner_bank',
    };
    setAccount(legacyAccounts[previousAccount] || previousAccount);
    const previousRefund = Number(target.cash_refund_amount || 0);
    setRefundAmount(previousRefund);
    setFeeDraft(
      transferFeeToDraft(
        paymentMethodSettings,
        target.payment_method || 'store_cash',
        previousRefund,
        Number(target.transfer_fee?.amount || 0),
      ),
    );
    setReason(target.reason || '');
    setEditReason('');

    async function load() {
      try {
        const [history, state] = await Promise.all([
          window.api.getSaleReturnHistory(target!.original_sale_id),
          window.api.getSaleCurrentState(target!.original_sale_id),
        ]);

        const original = history.find(
          (row: any) => Number(row.id) === Number(target!.id),
        );

        if (!original || original.cancelled_at) {
          throw new Error('المرتجع ده ملغي أو مش موجود');
        }

        const snapshots = Array.isArray(state.promotion_snapshots)
          ? state.promotion_snapshots
          : [];
        if (
          snapshots.some((item: any) => item.promotion_type === 'buy_x_get_y')
        ) {
          throw new Error(
            'تعديل مرتجع عرض اشتري وخد محتاج شاشة مخصصة للحزمة؛ لم يتم تغيير أي بيانات',
          );
        }

        const exchanges = Array.isArray(state.exchanges) ? state.exchanges : [];
        if (exchanges.some((item: any) => !item.cancelled_at)) {
          throw new Error(
            'الفاتورة فيها استبدال نشط؛ تعديل المرتجع بعدها محتاج معالجة ترتيب العمليات أولًا',
          );
        }

        const oldItems = Array.isArray(original.items) ? original.items : [];
        const soldItems = Array.isArray(state.original_receipt?.items)
          ? state.original_receipt.items
          : [];

        if (!soldItems.length || !oldItems.length) {
          throw new Error('تعذر تحميل أصناف المرتجع والفاتورة الأصلية');
        }

        const oldQuantities = new Map<number, number>();
        for (const item of oldItems) {
          const id = Number(item.original_sale_item_id);
          oldQuantities.set(
            id,
            (oldQuantities.get(id) || 0) + Number(item.quantity || 0),
          );
        }

        const knownIds = new Set(soldItems.map((item: any) => Number(item.id)));
        if (
          oldItems.some(
            (item: any) => !knownIds.has(Number(item.original_sale_item_id)),
          )
        ) {
          throw new Error(
            'فيه صنف تاريخي مش متطابق مع الفاتورة الأصلية، فالتعديل اتوقف للأمان',
          );
        }

        const nextLines: Line[] = soldItems.map((item: any) => {
          const id = Number(item.id);
          const oldQuantity = oldQuantities.get(id) || 0;
          const sold = Math.max(0, Math.floor(Number(item.quantity || 0)));
          const returned = Math.max(0, Number(item.returned_quantity || 0));
          const max = Math.max(
            0,
            Math.min(sold, Math.floor(sold - returned + oldQuantity)),
          );

          return {
            sale_item_id: id,
            variant_id: Number(item.variant_id),
            name: String(
              item.product_name || item.current_product_name || 'صنف',
            ),
            barcode: String(item.barcode || ''),
            size: String(item.size || ''),
            color: String(item.color || ''),
            offerNetUnitPrice: saleItemOfferNetUnitPrice(item),
            old_quantity: oldQuantity,
            max_quantity: max,
            quantity: oldQuantity,
          };
        });

        if (
          oldItems.some((item: any) => {
            const line = nextLines.find(
              (value) =>
                value.sale_item_id === Number(item.original_sale_item_id),
            );
            return (
              !line ||
              Number(item.variant_id) !== line.variant_id ||
              line.old_quantity > line.max_quantity
            );
          })
        ) {
          throw new Error(
            'المرتجع مرتبط بأصناف مستبدلة أو بيانات تاريخية تحتاج معالجة خاصة',
          );
        }

        if (!cancelled) {
          setLines(nextLines);
        }
      } catch (cause) {
        if (!cancelled) setError(errorMessage(cause));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [target?.id]);

  if (!target) return null;

  const accountOptions = configuredPaymentOptions(
    isAdmin ? ADMIN_CASH_ACCOUNT_OPTIONS : CASH_ACCOUNT_OPTIONS,
    paymentMethodSettings,
    { current: [target.payment_method || 'store_cash'] },
  );
  const passwordRequired = Boolean(target.requires_admin_password);

  function invalidatePreview() {
    revision.current += 1;
    setPreview(null);
    setError('');
  }

  function buildPayload(): Payload {
    if (!editReason.trim()) throw new Error('اكتب سبب التعديل');
    if (!account) throw new Error('اختر حساب رد الفلوس');

    const items = lines
      .filter((line) => line.quantity > 0)
      .map((line) => ({
        sale_item_id: line.sale_item_id,
        variant_id: line.variant_id,
        quantity: line.quantity,
      }));

    if (!items.length)
      throw new Error('اختار صنف واحد على الأقل للمرتجع المعدل');

    return {
      return_id: target!.id,
      edit_reason: editReason.trim(),
      reason: reason.trim() || null,
      refund_payment_method: account,
      transfer_fee: transferFeeOverride(feeDraft),
      items,
    };
  }

  async function showPreview() {
    if (working) return;
    const version = revision.current;
    setWorking(true);
    setError('');
    setPreview(null);

    try {
      const payload = buildPayload();
      const data = await window.api.previewSaleReturnUpdate(payload);
      if (version === revision.current) {
        setPreview({ signature: JSON.stringify(payload), data });
        setRefundAmount(data.proposed.cash_refund);
      }
    } catch (cause) {
      if (version === revision.current) setError(errorMessage(cause));
    } finally {
      setWorking(false);
    }
  }

  async function save() {
    if (!preview || working) return;
    setError('');

    try {
      const payload = buildPayload();
      if (JSON.stringify(payload) !== preview.signature) {
        throw new Error('البيانات اتغيرت، اعمل معاينة جديدة قبل الحفظ');
      }
      if (passwordRequired && !adminPassword.trim()) {
        throw new Error('اكتب كلمة مرور المدير لاعتماد التعديل');
      }
      if (passwordRequired && !isAdmin && !adminUsername.trim()) {
        throw new Error('اكتب اسم مستخدم المدير');
      }

      setWorking(true);
      const result = await window.api.updateSaleReturn({
        ...payload,
        admin_username: adminUsername || undefined,
        admin_password: adminPassword || undefined,
      });

      if (!result.success)
        throw new Error(result.message || 'تعذر حفظ تعديل المرتجع');
      onSaved(
        result.returnCode ||
          `RET-${String(result.returnId || 0).padStart(5, '0')}`,
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setWorking(false);
    }
  }

  const changedAccounts =
    preview?.data.cash_accounts.filter((row) => Math.abs(row.delta) > 0.0001) ||
    [];

  return (
    <div
      className="theme-modal-overlay invoice-dialog-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100006,
        display: 'grid',
        placeItems: 'center',
        padding: 16,
        background: 'rgba(2,6,23,0.78)',
        direction: 'rtl',
      }}
    >
      <div
        className="theme-modal-card invoice-dialog invoice-return-edit"
        style={{
          width: 'min(920px, calc(100vw - 32px))',
          maxHeight: '94vh',
          overflowY: 'auto',
          background: '#111827',
          color: '#f8fafc',
          border: '1px solid rgba(148,163,184,0.24)',
          borderRadius: 18,
          padding: 20,
          boxSizing: 'border-box',
          display: 'grid',
          gap: 16,
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            gap: 16,
            alignItems: 'start',
          }}
        >
          <div>
            <h3 style={{ margin: 0, color: '#fde68a' }}>
              تعديل مرتجع {target.code}
            </h3>
            <div style={{ color: '#94a3b8', fontSize: 13, marginTop: 6 }}>
              الفاتورة #{target.original_sale_id} — المرتجع القديم{' '}
              {money(target.refund_amount)}
            </div>
          </div>
          <button
            type="button"
            disabled={working}
            onClick={onClose}
            style={{
              ...actionStyle,
              background: 'transparent',
              border: '1px solid #64748b',
              color: '#f8fafc',
            }}
          >
            إغلاق
          </button>
        </div>

        {loading && (
          <p style={{ color: '#94a3b8' }}>جاري تحميل أصناف المرتجع...</p>
        )}

        {!loading && lines.length > 0 && (
          <>
            <p style={{ color: '#fbbf24', fontSize: 13, margin: 0 }}>
              التعديل بيعكس المرتجع القديم ويُنشئ نسخة مرتبطة جديدة. مفيش أي
              تغيير فعلي قبل الضغط على «تأكيد الحفظ».
            </p>
            <div className="return-edit-v7">
              {/* RETURN_EDIT_MATCH_EXCHANGE_V7 */}
              <label className="return-edit-v7-search-label">
                اختيار صنف من الفاتورة الأصلية
              </label>
              <div className="return-edit-v7-search-wrap">
                <input
                  className="return-edit-v7-search-input"
                  value={returnSearch}
                  disabled={working}
                  placeholder="بحث باسم الصنف أو الباركود..."
                  autoComplete="off"
                  onChange={(event) => setReturnSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') setReturnSearch('');
                    if (event.key === 'Enter') {
                      const q = returnSearch.trim().toLocaleLowerCase();
                      const match = lines.find(
                        (item) =>
                          item.max_quantity > 0 &&
                          [item.name, item.barcode, item.size, item.color]
                            .join(' ')
                            .toLocaleLowerCase()
                            .includes(q),
                      );
                      if (q && match) {
                        event.preventDefault();
                        setFocusedReturnLine(match.sale_item_id);
                        setReturnSearch('');
                      }
                    }
                  }}
                />
                {Boolean(returnSearch.trim()) && (
                  <div className="theme-popover theme-dropdown return-edit-v7-dropdown">
                    {lines.filter(
                      (item) =>
                        item.max_quantity > 0 &&
                        [item.name, item.barcode, item.size, item.color]
                          .join(' ')
                          .toLocaleLowerCase()
                          .includes(returnSearch.trim().toLocaleLowerCase()),
                    ).length === 0 ? (
                      <div className="return-edit-v7-empty">
                        لا توجد أصناف مطابقة في الفاتورة الأصلية
                      </div>
                    ) : (
                      lines
                        .filter(
                          (item) =>
                            item.max_quantity > 0 &&
                            [item.name, item.barcode, item.size, item.color]
                              .join(' ')
                              .toLocaleLowerCase()
                              .includes(
                                returnSearch.trim().toLocaleLowerCase(),
                              ),
                        )
                        .map((item) => (
                          <button
                            key={item.sale_item_id}
                            type="button"
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => {
                              setFocusedReturnLine(item.sale_item_id);
                              setReturnSearch('');
                            }}
                          >
                            <SelectedProductSummary
                              variant="dropdown"
                              name={item.name}
                              size={item.size}
                              color={item.color}
                              showPrice={false}
                            />
                            <small
                              style={{
                                color: '#86efac',
                                fontWeight: 800,
                                fontSize: 12,
                              }}
                            >
                              السعر بعد العرض للقطعة:{' '}
                              {item.offerNetUnitPrice === null
                                ? 'غير متاح'
                                : money(item.offerNetUnitPrice)}
                            </small>
                            <small>
                              باركود: <bdi dir="ltr">{item.barcode || '—'}</bdi>
                            </small>
                          </button>
                        ))
                    )}
                  </div>
                )}
              </div>
              <div className="return-edit-v7-products">
                {lines.filter(
                  (line) =>
                    line.quantity > 0 ||
                    line.sale_item_id === focusedReturnLine,
                ).length === 0 && (
                  <div className="return-edit-v7-empty">
                    ابحث عن صنف من الفاتورة وحدد كمية المرتجع.
                  </div>
                )}
                {lines
                  .filter(
                    (line) =>
                      line.quantity > 0 ||
                      line.sale_item_id === focusedReturnLine,
                  )
                  .map((line) => (
                    <div
                      className="return-edit-v7-product"
                      key={line.sale_item_id}
                    >
                      <div className="return-edit-v7-product-info">
                        <SelectedProductSummary
                          name={line.name}
                          size={line.size}
                          color={line.color}
                          showPrice={false}
                        />
                        <small
                          style={{
                            color: '#86efac',
                            fontWeight: 800,
                            fontSize: 12,
                          }}
                        >
                          السعر بعد العرض للقطعة:{' '}
                          {line.offerNetUnitPrice === null
                            ? 'غير متاح'
                            : money(line.offerNetUnitPrice)}
                        </small>
                        <small>
                          باركود: <bdi dir="ltr">{line.barcode || '—'}</bdi>
                        </small>
                        <div className="return-edit-v7-metadata">
                          <span>
                            المرتجع القديم: <strong>{line.old_quantity}</strong>
                          </span>
                          <span>
                            المتاح للمرتجع: <strong>{line.max_quantity}</strong>
                          </span>
                        </div>
                      </div>
                      <label className="return-edit-v7-quantity">
                        الكمية بعد التعديل
                        <input
                          type="number"
                          min={0}
                          step={1}
                          max={line.max_quantity}
                          value={line.quantity}
                          disabled={working}
                          onChange={(event) => {
                            const next = Number(event.target.value);
                            invalidatePreview();
                            setFocusedReturnLine(line.sale_item_id);
                            setLines((rows) =>
                              rows.map((row) =>
                                row.sale_item_id === line.sale_item_id
                                  ? {
                                      ...row,
                                      quantity: Number.isFinite(next)
                                        ? Math.min(
                                            row.max_quantity,
                                            Math.max(0, Math.floor(next)),
                                          )
                                        : 0,
                                    }
                                  : row,
                              ),
                            );
                          }}
                        />
                      </label>
                    </div>
                  ))}
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: 12,
              }}
            >
              <label style={{ display: 'grid', gap: 7 }}>
                <strong>رد الفلوس من حساب</strong>
                <select
                  value={account}
                  disabled={working}
                  onChange={(event) => {
                    invalidatePreview();
                    setAccount(event.target.value);
                    setFeeDraft('');
                  }}
                  style={inputStyle}
                >
                  {accountOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <span style={{ color: '#94a3b8', fontSize: 12 }}>
                  الحساب السابق: {getPaymentMethodLabel(target.payment_method)}
                </span>
              </label>
              <label style={{ display: 'grid', gap: 7 }}>
                <strong>سبب المرتجع</strong>
                <input
                  value={reason}
                  disabled={working}
                  onChange={(event) => {
                    invalidatePreview();
                    setReason(event.target.value);
                  }}
                  style={inputStyle}
                  placeholder="سبب المرتجع"
                />
              </label>
            </div>

            <CustomerRefundFeeField
              payments={[{ method: account, amount: refundAmount }]}
              value={feeDraft}
              onChange={(value) => {
                invalidatePreview();
                setFeeDraft(value);
              }}
              settings={paymentMethodSettings}
              allowManual={isAdmin}
              inputStyle={inputStyle}
              disabled={working}
            />
            <label style={{ display: 'grid', gap: 7 }}>
              <strong>سبب التعديل (إجباري)</strong>
              <textarea
                value={editReason}
                disabled={working}
                onChange={(event) => {
                  invalidatePreview();
                  setEditReason(event.target.value);
                }}
                style={{ ...inputStyle, minHeight: 70, resize: 'vertical' }}
                placeholder="مثال: تصحيح الكمية أو حساب رد المبلغ"
              />
            </label>

            <div>
              <button
                type="button"
                disabled={working}
                onClick={() => void showPreview()}
                style={{
                  ...actionStyle,
                  border: '1px solid #38bdf8',
                  background: 'rgba(14,165,233,0.13)',
                  color: '#bae6fd',
                }}
              >
                {' '}
                {working ? 'جاري الحساب...' : 'معاينة التسوية قبل الحفظ'}{' '}
              </button>
            </div>
          </>
        )}

        {preview && (
          <div
            style={{
              border: '1px solid #475569',
              background: '#0f172a',
              borderRadius: 12,
              padding: 14,
              display: 'grid',
              gap: 10,
            }}
          >
            <strong style={{ color: '#7dd3fc' }}>
              نتيجة المعاينة — بدون أي تغيير في قاعدة البيانات
            </strong>
            <SaleCorrectionSettlementSummary
              kind="return"
              data={preview.data}
              isAdmin={isAdmin}
            />
            {passwordRequired && (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                  gap: 10,
                }}
              >
                {!isAdmin && (
                  <label style={{ display: 'grid', gap: 5 }}>
                    اسم مستخدم المدير
                    <input
                      value={adminUsername}
                      autoComplete="off"
                      onChange={(event) => setAdminUsername(event.target.value)}
                      style={inputStyle}
                    />
                  </label>
                )}
                <label style={{ display: 'grid', gap: 5 }}>
                  كلمة مرور المدير
                  <input
                    type="password"
                    value={adminPassword}
                    autoComplete="off"
                    onChange={(event) => setAdminPassword(event.target.value)}
                    style={inputStyle}
                  />
                </label>
              </div>
            )}
            <button
              type="button"
              disabled={working}
              onClick={() => void save()}
              style={{
                ...actionStyle,
                background: '#166534',
                border: '1px solid #22c55e',
                color: '#fff',
              }}
            >
              {' '}
              {working ? 'جاري الحفظ...' : 'تأكيد حفظ التعديل'}{' '}
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            style={{
              color: '#fecaca',
              background: 'rgba(220,38,38,0.12)',
              border: '1px solid #ef4444',
              padding: 12,
              borderRadius: 10,
            }}
          >
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
