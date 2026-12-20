import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  ADMIN_CASH_ACCOUNT_OPTIONS,
  CASH_ACCOUNT_OPTIONS,
  getPaymentMethodLabel,
} from '../utils/payment-method';
import { formatMoney } from '../../shared/money';

type ExchangeItem = {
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
  debt_reduction_amount: number;
  discount_type?: 'amount' | 'percent' | null;
  discount_input?: number | null;
  reason?: string | null;
  requires_admin_password?: number | boolean;
  items: ExchangeItem[];
};

type Variant = {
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
  return `${formatMoney(value)} ج.م`;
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
  const [lines, setLines] = useState<EditableLine[]>([]);
  const [queries, setQueries] = useState<Record<number, string>>({});
  const [results, setResults] = useState<Record<number, Variant[]>>({});
  const [account, setAccount] = useState('store_cash');
  const [reason, setReason] = useState('');
  const [editReason, setEditReason] = useState('');
  const [discountType, setDiscountType] = useState<'amount' | 'percent'>(
    'amount',
  );
  const [discountInput, setDiscountInput] = useState('0');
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
        included: true,
      })),
    );
    setAccount(accountFromLegacy(target.payment_method));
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
      if (revision.current === token) setPreview({ signature, data });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setWorking(false);
    }
  }

  async function save() {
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
      });
      if (!updated.success)
        throw Error(updated.message || 'تعذر تعديل الاستبدال');
      onSaved(
        updated.exchangeCode ||
          `EXC-${String(updated.exchangeId).padStart(5, '0')}`,
      );
    } catch (cause) {
      setError(errorMessage(cause));
      setPreview(null);
    } finally {
      setWorking(false);
    }
  }

  if (!target) return null;

  const accounts = isAdmin ? ADMIN_CASH_ACCOUNT_OPTIONS : CASH_ACCOUNT_OPTIONS;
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
              </div>
              <div style={{ color: '#86efac', fontSize: 13 }}>
                البديل المختار: {line.selected_label}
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
                    <div className="exchange-edit-results">
                      <div className="exchange-edit-results-header">
                        <strong>الأصناف المطابقة</strong>

                        <span>
                          {(results[line.promotion_unit_id] || []).length} نتيجة
                        </span>
                      </div>

                      <div className="exchange-edit-results-list">
                        {(results[line.promotion_unit_id] || []).length ===
                        0 ? (
                          <div className="exchange-edit-results-empty">
                            لا توجد نتائج حاليًا للبحث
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
                                <span className="exchange-edit-result-main">
                                  <strong className="exchange-edit-result-name">
                                    {variant.product_name || 'صنف بدون اسم'}
                                  </strong>

                                  <span className="exchange-edit-result-price">
                                    {money(variant.sell_price || 0)}
                                  </span>
                                </span>

                                <span className="exchange-edit-result-details">
                                  <span>
                                    باركود:
                                    <b dir="ltr">{variant.barcode || '—'}</b>
                                  </span>

                                  <span>المقاس: {variant.size || '—'}</span>

                                  <span>اللون: {variant.color || '—'}</span>
                                </span>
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
            <div>
              فرق الاستبدال: {money(preview.data.previous.value)} ←{' '}
              {money(preview.data.proposed.value)}
            </div>
            <div>
              تحصيل من العميل: {money(preview.data.previous.cash_collection)} ←{' '}
              {money(preview.data.proposed.cash_collection)}
            </div>
            <div>
              رد للعميل: {money(preview.data.previous.cash_refund)} ←{' '}
              {money(preview.data.proposed.cash_refund)}
            </div>
            <div>
              خفض المديونية: {money(preview.data.previous.debt_reduction)} ←{' '}
              {money(preview.data.proposed.debt_reduction)}
            </div>
            {/* EXCHANGE_CORRECTION_FINANCE_EXPLANATION_V2 */}
            {(() => {
              const previous = preview.data.previous;
              const proposed = preview.data.proposed;

              const valueDelta =
                Number(proposed.value || 0) - Number(previous.value || 0);

              const debtDelta = Number(
                preview.data.customer?.balance_delta || 0,
              );

              const changedCashAccounts = preview.data.cash_accounts.filter(
                (row) => Math.abs(Number(row.delta)) > 0.0001,
              );

              const oldCollection = Number(previous.cash_collection || 0);
              const newCollection = Number(proposed.cash_collection || 0);
              const oldRefund = Number(previous.cash_refund || 0);
              const newRefund = Number(proposed.cash_refund || 0);

              return (
                <section className="exchange-edit-finance-summary">
                  <div className="exchange-edit-finance-heading">
                    <strong>ملخص التسوية المالية الناتجة عن التعديل</strong>
                    <span>الفرق بين العملية القديمة والنسخة المعدلة</span>
                  </div>

                  <div className="exchange-edit-finance-main">
                    <span>تغيّر قيمة الاستبدال</span>

                    <strong>
                      {valueDelta > 0.001
                        ? 'زيادة على العميل: '
                        : valueDelta < -0.001
                          ? 'زيادة لصالح العميل: '
                          : 'لا يوجد فرق في قيمة الاستبدال: '}
                      {money(Math.abs(valueDelta))}
                    </strong>

                    <small>
                      فرق القيمة لا يعني بالضرورة أنه تم دفع أو رد نقدية؛ طريقة
                      التسوية موضحة بالأسفل.
                    </small>
                  </div>

                  <div className="exchange-edit-finance-grid">
                    <div>
                      <span>التحصيل السابق</span>
                      <strong>{money(oldCollection)}</strong>
                      <span>التحصيل بعد التعديل</span>
                      <strong>{money(newCollection)}</strong>
                    </div>

                    <div>
                      <span>الرد السابق للعميل</span>
                      <strong>{money(oldRefund)}</strong>
                      <span>الرد بعد التعديل</span>
                      <strong>{money(newRefund)}</strong>
                    </div>

                    <div>
                      <span>خفض المديونية سابقًا</span>
                      <strong>{money(previous.debt_reduction)}</strong>
                      <span>خفض المديونية بعد التعديل</span>
                      <strong>{money(proposed.debt_reduction)}</strong>
                    </div>
                  </div>

                  {preview.data.customer && (
                    <div className="exchange-edit-finance-result">
                      <span>تأثير التعديل على مديونية العميل</span>
                      <strong>
                        {debtDelta > 0.001
                          ? 'المديونية زادت بمقدار '
                          : debtDelta < -0.001
                            ? 'المديونية قلت بمقدار '
                            : 'المديونية لم تتغير: '}
                        {money(Math.abs(debtDelta))}
                      </strong>

                      <small>
                        قبل التعديل:{' '}
                        {money(preview.data.customer.balance_before)}
                        {' — '}
                        بعد التعديل:{' '}
                        {money(preview.data.customer.balance_after)}
                      </small>

                      <small>
                        تغيير نقاط الولاء:{' '}
                        {preview.data.customer.points_delta > 0 ? '+' : ''}
                        {preview.data.customer.points_delta}
                      </small>
                    </div>
                  )}

                  <div className="exchange-edit-finance-accounts">
                    <strong>الحسابات المالية التي ستتأثر</strong>

                    {changedCashAccounts.length === 0 ? (
                      <p>
                        لا توجد حركة نقدية صافية على الحسابات المالية. التعديل
                        قد يؤثر على المديونية أو المخزون فقط.
                      </p>
                    ) : (
                      changedCashAccounts.map((row) => (
                        <div key={row.account}>
                          <span>{getPaymentMethodLabel(row.account)}</span>
                          <strong>
                            {row.delta > 0
                              ? 'دخول إلى الحساب: '
                              : 'خروج من الحساب: '}
                            {money(Math.abs(row.delta))}
                          </strong>
                          <small>
                            الرصيد قبل: {money(row.before)}
                            {' — '}
                            بعد: {money(row.after)}
                          </small>
                        </div>
                      ))
                    )}
                  </div>
                </section>
              );
            })()}
            <div style={{ borderTop: '1px solid #475569', paddingTop: 8 }}>
              <strong>تغيّر الحسابات</strong>
            </div>
            {preview.data.cash_accounts
              .filter((row) => Math.abs(row.delta) > 0.0001)
              .map((row) => (
                <div
                  key={row.account}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <span>{getPaymentMethodLabel(row.account)}</span>
                  <strong
                    style={{ color: row.delta >= 0 ? '#86efac' : '#fca5a5' }}
                  >
                    {row.delta > 0 ? '+' : ''}
                    {money(row.delta)}
                  </strong>
                </div>
              ))}
            {preview.data.customer && (
              <div>
                تغير مديونية العميل:{' '}
                {money(preview.data.customer.balance_delta)} — نقاط الولاء:{' '}
                {preview.data.customer.points_delta}
              </div>
            )}
            <div style={{ borderTop: '1px solid #475569', paddingTop: 8 }}>
              <strong>تغير المخزون</strong>
            </div>
            {preview.data.inventory.length === 0 && (
              <div style={{ color: '#94a3b8' }}>لا يوجد فرق مخزون</div>
            )}
            {preview.data.inventory.map((item) => (
              <div key={item.variant_id}>
                صنف #{item.variant_id}: {item.delta > 0 ? '+' : ''}
                {item.delta} قطعة
              </div>
            ))}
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
    </div>
  );
}
