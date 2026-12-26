import DiscountLimitApprovalModal, {
  type AdminCredentials,
} from './DiscountLimitApprovalModal';
import type { DiscountLimitExceededDetails } from '../../shared/sales-discount-limit';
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

type ExchangeItem = {
  // ERP_EDIT_ACTUAL_PROMO_PRICES_V14
  old_offer_unit_price?: number | null;
  new_offer_unit_price?: number | null;
  id: number;
  promotion_unit_id: number;
  old_variant_id: number;
  new_variant_id: number;
  old_product_name: string;
  new_product_name: string;
  old_size?: string | null;
  old_color?: string | null;
  new_size?: string | null;
  new_color?: string | null;
  new_barcode?: string | null;
  old_unit_price?: number | null;
  new_unit_price?: number | null;
  quantity: number;
};

type Target = {
  id: number;
  code: string;
  original_sale_id: number;
  promotion_group_id: string;
  payment_method: string;
  difference_amount: number;
  cash_collection_amount: number;
  cash_refund_amount: number;
  transfer_fee?: { amount: number } | null;
  debt_reduction_amount: number;
  discount_type?: 'amount' | 'percent' | null;
  discount_input?: number | null;
  reason?: string | null;
  requires_admin_password?: number | boolean;
  items: ExchangeItem[];
};

type Variant = {
  category_name?: string | null;
  original_sell_price?: number | null;
  variant_id: number;
  product_id?: number;
  category_id?: number | null;
  product_name?: string;
  barcode?: string;
  size?: string | null;
  color?: string | null;
  sell_price?: number;
};

type EditableLine = {
  promotion_unit_id: number;
  original_variant_id: number;
  selected_variant_id: number;
  original_label: string;
  selected_label: string;
  originalNetPrice: number | null;
  selectedNetPrice: number | null;
  included: boolean;
};

type PreviewInput = Parameters<typeof window.api.previewSaleExchangeUpdate>[0];
type Preview = Awaited<ReturnType<typeof window.api.previewSaleExchangeUpdate>>;

type Props = {
  target: Target | null;
  isAdmin: boolean;
  onClose: () => void;
  onSaved: (code: string) => void;
};

const fieldStyle: CSSProperties = {
  width: '100%',
  minHeight: 42,
  padding: '9px 11px',
  borderRadius: 10,
  border: '1px solid rgba(148,163,184,0.3)',
  background: '#1e293b',
  color: '#f8fafc',
  outline: 'none',
  boxSizing: 'border-box',
  direction: 'rtl',
};

const buttonStyle: CSSProperties = {
  padding: '10px 16px',
  borderRadius: 10,
  border: '1px solid rgba(148,163,184,0.3)',
  fontWeight: 800,
  cursor: 'pointer',
  background: '#334155',
  color: '#f8fafc',
};

function money(value: unknown) {
  return formatMoney(value);
}

// ERP_EXCHANGE_ITEM_NET_PRICES_V10
// Validated display-only price. Null means the historical value is unavailable.
function exchangeProductNetPrice(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

function errorMessage(error: unknown) {
  const raw =
    error instanceof Error ? error.message : String(error || 'حدث خطأ');
  return (
    raw.match(/Error invoking remote method '[^']+': Error: (.*)$/)?.[1] || raw
  );
}

function labelOfVariant(variant: Variant) {
  return [
    variant.product_name || 'صنف',
    variant.size || '',
    variant.color || '',
    variant.barcode || '',
  ]
    .filter(Boolean)
    .join(' — ');
}

function accountFromLegacy(value: string) {
  switch (value) {
    case 'cash':
      return 'store_cash';
    case 'card':
      return 'fawry_machine';
    case 'wallet':
      return 'owner_vodafone';
    case 'bank':
    case 'bank_transfer':
      return 'owner_bank';
    default:
      return value || 'store_cash';
  }
}

export default function SaleExchangeEditModal({
  target,
  isAdmin,
  onClose,
  onSaved,
}: Props) {
  const { ADMIN_CASH_ACCOUNT_OPTIONS, CASH_ACCOUNT_OPTIONS } =
    useFinancialAccountOptions();
  const paymentMethodSettings = usePaymentMethodSettings();

  const [lines, setLines] = useState<EditableLine[]>([]);
  const [queries, setQueries] = useState<Record<number, string>>({});
  const [results, setResults] = useState<Record<number, Variant[]>>({});
  const [feeDraft, setFeeDraft] = useState('');
  const [refundAmount, setRefundAmount] = useState(0);
  const [account, setAccount] = useState('store_cash');
  const [reason, setReason] = useState('');
  const [editReason, setEditReason] = useState('');
  const [discountType, setDiscountType] = useState<'amount' | 'percent'>(
    'amount',
  );
  const [discountInput, setDiscountInput] = useState('0');
  const [discountOverride, setDiscountOverride] =
    useState<DiscountLimitExceededDetails | null>(null);
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [promotionGroup, setPromotionGroup] = useState<any>(null);
  const [preview, setPreview] = useState<{
    signature: string;
    data: Preview;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  const timers = useRef<Record<number, number>>({});
  const searchVersion = useRef<Record<number, number>>({});

  useEffect(() => {
    revision.current += 1;
    setPreview(null);
    setError('');
    setResults({});
    setQueries({});
    setAdminUsername('');
    setAdminPassword('');
    setPromotionGroup(null);
    setLoading(false);
    setWorking(false);

    if (!target) {
      setLines([]);
      return;
    }

    setLines(
      (target.items || []).map((item) => ({
        promotion_unit_id: Number(item.promotion_unit_id),
        original_variant_id: Number(item.old_variant_id),
        selected_variant_id: Number(item.new_variant_id),
        original_label: [item.old_product_name, item.old_size, item.old_color]
          .filter(Boolean)
          .join(' — '),
        selected_label: [item.new_product_name, item.new_size, item.new_color]
          .filter(Boolean)
          .join(' — '),
        originalNetPrice: exchangeProductNetPrice(
          item.old_offer_unit_price ?? item.old_unit_price,
        ),
        selectedNetPrice: exchangeProductNetPrice(
          item.new_offer_unit_price ?? item.new_unit_price,
        ),
        included: true,
      })),
    );
    setAccount(accountFromLegacy(target.payment_method));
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
    setDiscountType(target.discount_type === 'percent' ? 'percent' : 'amount');
    setDiscountInput(String(target.discount_input ?? 0));

    let cancelled = false;
    setLoading(true);
    void window.api
      .getSaleExchangeState(target.original_sale_id)
      .then((state) => {
        if (cancelled) return;
        const group = (state.groups || []).find(
          (row: any) =>
            String(row.promotion_group_id) ===
            String(target.promotion_group_id),
        );
        setPromotionGroup(group ?? null);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      revision.current += 1;
      for (const timer of Object.values(timers.current))
        window.clearTimeout(timer);
      timers.current = {};
    };
  }, [target?.id]);

  function invalidate() {
    revision.current += 1;
    setPreview(null);
    setError('');
  }

  function eligible(variant: Variant) {
    if (!promotionGroup || promotionGroup.group_kind === 'regular') return true;
    const rule = promotionGroup.promotion_snapshot;
    if (!rule) return false;
    if (rule.scope_type === 'all') return true;
    if (rule.scope_type === 'category')
      return Number(variant.category_id) === Number(rule.category_id);
    if (rule.scope_type === 'products')
      return (rule.product_ids || [])
        .map(Number)
        .includes(Number(variant.product_id));
    return false;
  }

  function search(line: EditableLine, query: string) {
    invalidate();
    const id = line.promotion_unit_id;
    setQueries((previous) => ({ ...previous, [id]: query }));
    setResults((previous) => ({ ...previous, [id]: [] }));
    if (timers.current[id]) window.clearTimeout(timers.current[id]);
    searchVersion.current[id] = (searchVersion.current[id] || 0) + 1;
    const version = searchVersion.current[id];
    if (!query.trim()) return;
    timers.current[id] = window.setTimeout(async () => {
      try {
        const variants = await window.api.searchSaleVariants({
          query: query.trim(),
          limit: 25,
        });
        if (searchVersion.current[id] !== version) return;
        setResults((previous) => ({
          ...previous,
          [id]: (Array.isArray(variants) ? variants : []).filter(
            (variant: Variant) =>
              Number(variant.variant_id) !== line.original_variant_id &&
              eligible(variant),
          ),
        }));
      } catch (cause) {
        if (searchVersion.current[id] === version)
          setError(errorMessage(cause));
      }
    }, 180);
  }

  function chooseVariant(line: EditableLine, variant: Variant) {
    invalidate();
    setLines((previous) =>
      previous.map((item) =>
        item.promotion_unit_id === line.promotion_unit_id
          ? {
              ...item,
              selected_variant_id: Number(variant.variant_id),
              selected_label: labelOfVariant(variant),
              selectedNetPrice: null,
            }
          : item,
      ),
    );
    setQueries((previous) => ({ ...previous, [line.promotion_unit_id]: '' }));
    setResults((previous) => ({ ...previous, [line.promotion_unit_id]: [] }));
  }

  function buildPayload(): PreviewInput {
    if (!target) throw Error('عملية الاستبدال غير موجودة');
    if (!editReason.trim()) throw Error('اكتب سبب التعديل');
    if (!account) throw Error('اختار حساب تسوية فرق الاستبدال');
    const amount = Number(discountInput);
    if (
      !Number.isFinite(amount) ||
      amount < 0 ||
      (discountType === 'percent' && amount > 100)
    ) {
      throw Error('قيمة خصم الاستبدال غير صحيحة');
    }
    const selected = lines.filter((item) => item.included);
    if (!selected.length) throw Error('اختار قطعة واحدة على الأقل للاستبدال');
    if (
      selected.some(
        (item) =>
          !item.selected_variant_id ||
          item.selected_variant_id === item.original_variant_id,
      )
    ) {
      throw Error('الصنف البديل غير صحيح أو هو نفس الصنف الأصلي');
    }
    return {
      exchange_id: target.id,
      edit_reason: editReason.trim(),
      reason: reason.trim() || null,
      payment_method: account,
      transfer_fee: transferFeeOverride(feeDraft),
      discount_type: discountType,
      discount_input: amount,
      items: selected.map((item) => ({
        promotion_unit_id: item.promotion_unit_id,
        new_variant_id: item.selected_variant_id,
      })),
    };
  }

  async function showPreview() {
    if (working) return;
    try {
      const payload = buildPayload();
      const signature = JSON.stringify(payload);
      const token = ++revision.current;
      setWorking(true);
      setPreview(null);
      setError('');
      const data = await window.api.previewSaleExchangeUpdate(payload);
      if (revision.current === token) {
        setPreview({ signature, data });
        setRefundAmount(data.proposed.cash_refund);

        setLines((current) =>
          current.map((line) => {
            const actual = data.exchange_item_prices?.find(
              (item) =>
                item.promotion_unit_id === line.promotion_unit_id &&
                item.new_variant_id === line.selected_variant_id,
            );

            return actual
              ? { ...line, selectedNetPrice: actual.net_unit_price }
              : line;
          }),
        );
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setWorking(false);
    }
  }

  async function save(approval?: AdminCredentials) {
    if (working || !target) return;
    try {
      const payload = buildPayload();
      if (!preview || preview.signature !== JSON.stringify(payload)) {
        throw Error('اعمل معاينة جديدة قبل حفظ التعديل');
      }
      if (Boolean(target.requires_admin_password) && !adminPassword.trim()) {
        throw Error('اكتب كلمة مرور المدير لاعتماد التعديل');
      }
      if (
        !isAdmin &&
        Boolean(target.requires_admin_password) &&
        !adminUsername.trim()
      ) {
        throw Error('اكتب اسم مستخدم المدير');
      }
      setWorking(true);
      setError('');
      const updated = await window.api.updateSaleExchange({
        ...payload,
        admin_username: adminUsername || undefined,
        admin_password: adminPassword || undefined,
        discount_limit_override_requested: Boolean(approval),
        ...approval,
      });
      if (updated.discount_limit) {
        setDiscountOverride(updated.discount_limit);
        return;
      }
      if (!updated.success)
        throw Error(updated.message || 'تعذر تعديل الاستبدال');
      onSaved(
        updated.exchangeCode ||
          `EXC-${String(updated.exchangeId).padStart(5, '0')}`,
      );
    } catch (cause) {
      setError(errorMessage(cause));
      if (!approval) setPreview(null);
    } finally {
      setWorking(false);
    }
  }

  if (!target) return null;

  const accounts = configuredPaymentOptions(
    isAdmin ? ADMIN_CASH_ACCOUNT_OPTIONS : CASH_ACCOUNT_OPTIONS,
    paymentMethodSettings,
    { current: [target.payment_method || 'store_cash'] },
  );
  const requiresPassword = Boolean(target.requires_admin_password);
  const isPreviewCurrent = (() => {
    try {
      return Boolean(
        preview && preview.signature === JSON.stringify(buildPayload()),
      );
    } catch {
      return false;
    }
  })();

  return (
    <div
      className="theme-modal-overlay invoice-dialog-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100004,
        background: 'rgba(2,6,23,0.78)',
        display: 'grid',
        placeItems: 'center',
        padding: 16,
        direction: 'rtl',
      }}
    >
      <div
        className="theme-modal-card invoice-dialog invoice-exchange-edit"
        style={{
          background: '#111827',
          color: '#f8fafc',
          border: '1px solid rgba(148,163,184,0.22)',
          borderRadius: 16,
          width: 'min(980px,100%)',
          maxHeight: '92vh',
          overflow: 'auto',
          padding: 20,
          boxSizing: 'border-box',
          display: 'grid',
          gap: 16,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'start',
            justifyContent: 'space-between',
            gap: 16,
          }}
        >
          <div>
            <h3 style={{ margin: 0 }}>تعديل الاستبدال {target.code}</h3>
            <div style={{ color: '#94a3b8', fontSize: 13, marginTop: 5 }}>
              الفاتورة #{target.original_sale_id} — العملية القديمة محفوظة في
              السجل
            </div>
          </div>
          <button
            type="button"
            style={buttonStyle}
            disabled={working}
            onClick={onClose}
          >
            إغلاق
          </button>
        </div>

        <div
          style={{
            borderRadius: 10,
            padding: 12,
            background: 'rgba(245,158,11,0.09)',
            color: '#fcd34d',
          }}
        >
          سيتم عكس الاستبدال القديم وتسجيل النسخة المعدلة داخل عملية واحدة.
          المعاينة لا تحفظ أي تغيير.
          {promotionGroup?.promotion_snapshot?.promotion_type === 'buy_x_get_y'
            ? ' في عروض اشتري وخد يلزم احترام جميع شروط الحزمة الأصلية.'
            : ''}
        </div>

        {loading && (
          <div style={{ color: '#93c5fd' }}>جاري قراءة بيانات العرض...</div>
        )}

        <div style={{ display: 'grid', gap: 10 }}>
          <strong>القطع التي تم استبدالها</strong>
          {lines.map((line) => (
            <div
              key={line.promotion_unit_id}
              style={{
                padding: 12,
                borderRadius: 11,
                border: '1px solid rgba(148,163,184,0.2)',
                display: 'grid',
                gap: 9,
              }}
            >
              <label
                style={{
                  display: 'flex',
                  gap: 9,
                  alignItems: 'center',
                  fontWeight: 700,
                }}
              >
                <input
                  type="checkbox"
                  disabled={working}
                  checked={line.included}
                  onChange={(event) => {
                    invalidate();
                    setLines((old) =>
                      old.map((row) =>
                        row.promotion_unit_id === line.promotion_unit_id
                          ? { ...row, included: event.target.checked }
                          : row,
                      ),
                    );
                  }}
                />
                تضمين القطعة في الاستبدال المعدل
              </label>
              <div style={{ color: '#94a3b8', fontSize: 12 }}>
                القطعة الأصلية: {line.original_label}
                <span
                  title="السعر بعد خصم المنتج والعرض إن وجد؛ الخصومات العامة والنقاط والتسوية النهائية في المعاينة."
                  style={{
                    display: 'inline-block',
                    marginInlineStart: 10,
                    marginTop: 5,
                    borderRadius: 7,
                    padding: '4px 9px',
                    background: 'rgba(148,163,184,0.14)',
                    color: '#e2e8f0',
                    fontSize: 12,
                    fontWeight: 800,
                  }}
                >
                  السعر بعد العرض للقطعة:{' '}
                  {line.originalNetPrice === null
                    ? 'غير متاح'
                    : money(line.originalNetPrice)}
                </span>
              </div>
              <div style={{ color: '#86efac', fontSize: 13 }}>
                البديل المختار: {line.selected_label}
                <span
                  title="السعر بعد خصم المنتج والعرض إن وجد؛ الخصومات العامة والنقاط والتسوية النهائية في المعاينة."
                  style={{
                    display: 'inline-block',
                    marginInlineStart: 10,
                    marginTop: 5,
                    borderRadius: 7,
                    padding: '4px 9px',
                    background: 'rgba(34,197,94,0.12)',
                    border: '1px solid rgba(34,197,94,0.20)',
                    color: '#86efac',
                    fontSize: 12,
                    fontWeight: 800,
                  }}
                >
                  السعر بعد العرض للقطعة:{' '}
                  {line.selectedNetPrice === null
                    ? 'يظهر بعد المعاينة'
                    : money(line.selectedNetPrice)}
                </span>
              </div>

              {line.included && (
                <div className="exchange-edit-search-area">
                  {/* EXCHANGE_EDIT_SEARCH_V4 */}

                  <label className="exchange-edit-search-label">
                    اختيار الصنف البديل
                  </label>

                  <div className="exchange-edit-search-input-wrap">
                    <input
                      className="exchange-edit-search-input"
                      value={queries[line.promotion_unit_id] || ''}
                      disabled={working}
                      autoComplete="off"
                      placeholder="ابحث باسم الصنف أو الباركود..."
                      onChange={(event) => search(line, event.target.value)}
                      onKeyDown={(event) => {
                        const found = results[line.promotion_unit_id] || [];

                        if (event.key === 'Escape') {
                          search(line, '');
                        }

                        if (event.key === 'ArrowDown' && found.length > 0) {
                          event.preventDefault();

                          event.currentTarget.parentElement?.nextElementSibling
                            ?.querySelector<HTMLButtonElement>(
                              '.exchange-edit-result-option',
                            )
                            ?.focus();
                        }

                        if (event.key === 'Enter' && found.length > 0) {
                          event.preventDefault();
                          chooseVariant(line, found[0]);
                        }
                      }}
                    />
                  </div>

                  {Boolean(queries[line.promotion_unit_id]?.trim()) && (
                    <div className="theme-popover theme-dropdown exchange-edit-results">
                      <div className="exchange-edit-results-list">
                        {(results[line.promotion_unit_id] || []).length ===
                        0 ? (
                          <div className="exchange-edit-results-empty">
                            لا توجد أصناف بديلة مطابقة
                          </div>
                        ) : (
                          (results[line.promotion_unit_id] || []).map(
                            (variant) => (
                              <button
                                key={variant.variant_id}
                                type="button"
                                className="exchange-edit-result-option"
                                disabled={working}
                                onClick={() => chooseVariant(line, variant)}
                                onKeyDown={(event) => {
                                  if (
                                    event.key !== 'ArrowDown' &&
                                    event.key !== 'ArrowUp'
                                  ) {
                                    return;
                                  }

                                  event.preventDefault();

                                  const buttons =
                                    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                                      '.exchange-edit-result-option',
                                    );

                                  if (!buttons) return;

                                  const index = Array.from(buttons).indexOf(
                                    event.currentTarget,
                                  );

                                  const nextIndex =
                                    event.key === 'ArrowDown'
                                      ? Math.min(index + 1, buttons.length - 1)
                                      : Math.max(index - 1, 0);

                                  buttons[nextIndex]?.focus();
                                }}
                              >
                                {/* EXCHANGE_EDIT_USES_ORIGINAL_MENU_V6 */}
                                <SelectedProductSummary
                                  variant="dropdown"
                                  name={variant.product_name || 'صنف'}
                                  category={variant.category_name}
                                  size={variant.size}
                                  color={variant.color}
                                  price={Number(variant.sell_price || 0)}
                                  originalPrice={Number(
                                    variant.original_sell_price ??
                                      variant.sell_price ??
                                      0,
                                  )}
                                />
                              </button>
                            ),
                          )
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))',
            gap: 12,
          }}
        >
          <label style={{ display: 'grid', gap: 6 }}>
            حساب تحصيل أو رد فرق الاستبدال
            <select
              style={fieldStyle}
              value={account}
              disabled={working}
              onChange={(event) => {
                invalidate();
                setAccount(event.target.value);
                setFeeDraft('');
              }}
            >
              {accounts.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <span style={{ color: '#94a3b8', fontSize: 11 }}>
              الحساب السابق: {getPaymentMethodLabel(target.payment_method)}
            </span>
          </label>
          <CustomerRefundFeeField
            payments={[{ method: account, amount: refundAmount }]}
            value={feeDraft}
            onChange={(value) => {
              invalidate();
              setFeeDraft(value);
            }}
            settings={paymentMethodSettings}
            allowManual={isAdmin}
            inputStyle={fieldStyle}
            disabled={working}
          />
          <label style={{ display: 'grid', gap: 6 }}>
            نوع الخصم
            <select
              style={fieldStyle}
              value={discountType}
              disabled={working}
              onChange={(event) => {
                invalidate();
                setDiscountType(event.target.value as 'amount' | 'percent');
              }}
            >
              <option value="amount">مبلغ</option>
              <option value="percent">نسبة مئوية</option>
            </select>
          </label>
          <label style={{ display: 'grid', gap: 6 }}>
            قيمة الخصم
            <input
              style={fieldStyle}
              type="number"
              min="0"
              step="0.01"
              max={discountType === 'percent' ? 100 : undefined}
              value={discountInput}
              disabled={working}
              onChange={(event) => {
                invalidate();
                setDiscountInput(event.target.value);
              }}
            />
          </label>
        </div>

        <label style={{ display: 'grid', gap: 6 }}>
          سبب الاستبدال
          <input
            style={fieldStyle}
            value={reason}
            disabled={working}
            onChange={(event) => {
              invalidate();
              setReason(event.target.value);
            }}
          />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          سبب التعديل (إجباري)
          <textarea
            style={{ ...fieldStyle, minHeight: 70 }}
            value={editReason}
            disabled={working}
            placeholder="مثال: تعديل الصنف البديل أو حساب التسوية"
            onChange={(event) => {
              invalidate();
              setEditReason(event.target.value);
            }}
          />
        </label>

        <button
          type="button"
          disabled={working || loading}
          style={{
            ...buttonStyle,
            background: '#075985',
            borderColor: '#0284c7',
            opacity: working || loading ? 0.55 : 1,
          }}
          onClick={() => void showPreview()}
        >
          {working ? 'جاري التنفيذ...' : 'معاينة التسوية قبل الحفظ'}
        </button>

        {preview && isPreviewCurrent && (
          <div
            style={{
              display: 'grid',
              gap: 9,
              padding: 14,
              borderRadius: 12,
              background: '#0f172a',
              border: '1px solid #475569',
            }}
          >
            <strong style={{ color: '#7dd3fc' }}>
              نتيجة المعاينة الفعلية — لم يتم حفظ أي تغيير
            </strong>
            <SaleCorrectionSettlementSummary
              kind="exchange"
              data={preview.data}
              isAdmin={isAdmin}
            />
          </div>
        )}

        {requiresPassword && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))',
              gap: 12,
            }}
          >
            {!isAdmin && (
              <label style={{ display: 'grid', gap: 6 }}>
                اسم مستخدم المدير
                <input
                  style={fieldStyle}
                  autoComplete="off"
                  value={adminUsername}
                  disabled={working}
                  onChange={(event) => setAdminUsername(event.target.value)}
                />
              </label>
            )}
            <label style={{ display: 'grid', gap: 6 }}>
              كلمة مرور المدير
              <input
                type="password"
                style={fieldStyle}
                autoComplete="off"
                value={adminPassword}
                disabled={working}
                onChange={(event) => setAdminPassword(event.target.value)}
              />
            </label>
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={working || !isPreviewCurrent}
            style={{
              ...buttonStyle,
              background: '#166534',
              borderColor: '#22c55e',
              opacity: working || !isPreviewCurrent ? 0.5 : 1,
            }}
            onClick={() => void save()}
          >
            {working ? 'جاري الحفظ...' : 'تأكيد تعديل الاستبدال'}
          </button>
          <button
            type="button"
            disabled={working}
            style={buttonStyle}
            onClick={onClose}
          >
            إلغاء
          </button>
        </div>
        {error && (
          <div
            role="alert"
            style={{
              color: '#fecaca',
              padding: 12,
              borderRadius: 10,
              border: '1px solid #ef4444',
              background: 'rgba(220,38,38,0.1)',
            }}
          >
            {error}
          </div>
        )}
      </div>
      {discountOverride && (
        <DiscountLimitApprovalModal
          details={discountOverride}
          loading={working}
          error={error}
          onClose={() => {
            setDiscountOverride(null);
            setError('');
          }}
          onApprove={(credentials) => void save(credentials)}
        />
      )}
    </div>
  );
}
