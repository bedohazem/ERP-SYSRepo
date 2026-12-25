import { cashierCanUsePaymentAccount } from '../../../shared/payment-method-settings';
import FinancialAccountRegistryPanel from './FinancialAccountRegistryPanel';
import { useEffect, useState } from 'react';
import {
  CASH_ACCOUNT_KEYS,
  CASH_ACCOUNT_LABELS,
  type CashAccountKey,
} from '../../../shared/cash-accounts';
import {
  defaultPaymentMethodSettings,
  type PaymentMethodSettings,
  type PaymentMethodPreference,
} from '../../../shared/payment-method-settings';
import {
  EMPTY_TRANSFER_FEE_RULE,
  type TransferFeeRule,
} from '../../../shared/transfer-fee-rules';
import './payment-method-settings.css';

// ERP_PAYMENT_SETTINGS_UI_V22A
const feeFields = [
  ['percent', 'النسبة %'],
  ['fixed', 'مبلغ ثابت (ج.م)'],
  ['min', 'الحد الأدنى (ج.م)'],
  ['max', 'الحد الأقصى (ج.م)'],
] as const;
function errorText(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': Error: /,
    '',
  );
}
function feeSummary(rule: TransferFeeRule) {
  if (rule.percent === 0 && rule.fixed === 0 && rule.min === 0)
    return 'بدون رسوم';
  return [
    rule.percent ? `${rule.percent}%` : '',
    rule.fixed ? `${rule.fixed} ج.م ثابت` : '',
    rule.min ? `أدنى ${rule.min}` : '',
    rule.max !== null ? `أقصى ${rule.max}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
function ExistingPaymentMethodSettingsPanel() {
  const [draft, setDraft] = useState<PaymentMethodSettings | null>(null);
  const [saved, setSaved] = useState<PaymentMethodSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [expanded, setExpanded] = useState<CashAccountKey | null>(null);
  useEffect(() => {
    let active = true;
    void window.api
      .getPaymentMethodSettings()
      .then((value) => {
        if (active) {
          setDraft(value);
          setSaved(value);
        }
      })
      .catch((error) => {
        if (active) setError(errorText(error));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  function update(
    key: CashAccountKey,
    patch: Partial<PaymentMethodPreference>,
  ) {
    setDraft((previous) =>
      previous
        ? { ...previous, [key]: { ...previous[key], ...patch } }
        : previous,
    );
    setMessage('');
    setError('');
  }
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const value = await window.api.savePaymentMethodSettings(draft);
      setDraft(value);
      setSaved(value);
      setMessage('تم حفظ إعدادات وسائل الدفع');
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const enabledCount = draft
    ? CASH_ACCOUNT_KEYS.filter((key) => draft[key].enabled).length
    : 0;
  return (
    <section
      className="glass-card settings-tab-panel erp-payment-settings"
      dir="rtl"
    >
      <header className="erp-payment-settings-heading">
        <div>
          <h3>وسائل الدفع والحسابات</h3>
          <p>إدارة ظهور وسائل الدفع وأسمائها ورسوم التحويل.</p>
        </div>
        {draft && (
          <span className="erp-ps-counter">
            {enabledCount} من {CASH_ACCOUNT_KEYS.length} متاحة
          </span>
        )}
      </header>
      <p className="erp-payment-settings-note">
        التعطيل يمنع الاستخدام الجديد في قوائم الدفع المدعومة، دون حذف الرصيد أو
        السجل المالي. درج المحل أساسي للشفت، والخزنة الآمنة للمدير حسب
        الصلاحيات.
      </p>
      {error && (
        <p role="alert" className="erp-payment-settings-error">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="erp-payment-settings-success">
          {message}
        </p>
      )}
      {loading ? (
        <p role="status">جاري التحميل...</p>
      ) : (
        draft && (
          <>
            <div className="erp-ps-list">
              {CASH_ACCOUNT_KEYS.map((key) => {
                const item = draft[key];
                const rule = item.transfer_fee ?? EMPTY_TRANSFER_FEE_RULE;
                const open = expanded === key;
                return (
                  <article className="erp-ps-account" key={key}>
                    <div className="erp-ps-account-row">
                      <div className="erp-ps-identity">
                        <strong>
                          {item.label?.trim() || CASH_ACCOUNT_LABELS[key]}
                        </strong>
                      </div>
                      <div className="erp-ps-fee-summary">
                        <small>رسوم التحويل</small>
                        <span>{feeSummary(rule)}</span>
                      </div>
                      <button
                        type="button"
                        className="erp-ps-switch"
                        role="switch"
                        aria-checked={item.enabled}
                        aria-label={`إتاحة ${item.label?.trim() || CASH_ACCOUNT_LABELS[key]}`}
                        title={
                          key === 'store_cash'
                            ? 'درج المحل أساسي للشفت ولا يمكن تعطيله'
                            : undefined
                        }
                        disabled={busy || key === 'store_cash'}
                        onClick={() => update(key, { enabled: !item.enabled })}
                      >
                        <span className="erp-ps-switch-status">
                          {item.enabled ? 'متاح' : 'معطل'}
                        </span>
                        <span
                          className="erp-ps-switch-track"
                          aria-hidden="true"
                        >
                          <span className="erp-ps-switch-thumb" />
                        </span>
                      </button>
                      <button
                        className="erp-ps-button erp-ps-edit"
                        type="button"
                        aria-expanded={open}
                        aria-controls={`erp-ps-editor-${key}`}
                        disabled={busy}
                        onClick={() => setExpanded(open ? null : key)}
                      >
                        {open ? 'إغلاق' : 'تعديل'}
                        <span aria-hidden="true">{open ? '−' : '+'}</span>
                      </button>
                    </div>
                    {open && (
                      <div
                        id={`erp-ps-editor-${key}`}
                        className="erp-ps-editor"
                      >
                        <label className="erp-ps-name">
                          <span>الاسم الظاهر في قوائم الدفع</span>
                          <input
                            maxLength={60}
                            disabled={busy}
                            placeholder={CASH_ACCOUNT_LABELS[key]}
                            value={item.label ?? ''}
                            onChange={(e) =>
                              update(key, { label: e.target.value })
                            }
                          />
                        </label>
                        <label className="erp-ps-name">
                          <span>صلاحية استخدام الحساب</span>
                          <select
                            disabled={
                              busy ||
                              key === 'store_cash' ||
                              key === 'store_safe'
                            }
                            value={
                              cashierCanUsePaymentAccount(draft, key)
                                ? 'all'
                                : 'admin'
                            }
                            onChange={(e) =>
                              update(key, {
                                cashier_enabled: e.target.value === 'all',
                              })
                            }
                          >
                            <option value="admin">المدير فقط</option>
                            <option value="all">المدير والكاشير</option>
                          </select>
                        </label>
                        <div className="erp-ps-rule-heading">
                          <strong>رسوم المدفوعات للموردين</strong>
                          <small>
                            تُحسب على المبلغ المدفوع فعليًا. الصفر يعني بدون
                            رسوم، والحد الأقصى الفارغ يعني بدون حد.
                          </small>
                        </div>
                        <div className="erp-ps-fields">
                          {feeFields.map(([field, title]) => (
                            <label key={field}>
                              <span>{title}</span>
                              <input
                                type="number"
                                min={0}
                                max={field === 'percent' ? 100 : undefined}
                                step={field === 'percent' ? '0.001' : '0.01'}
                                disabled={busy}
                                value={rule[field] ?? ''}
                                placeholder={field === 'max' ? 'بدون حد' : '0'}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  update(key, {
                                    transfer_fee: {
                                      ...rule,
                                      [field]:
                                        field === 'max' && raw === ''
                                          ? null
                                          : Number(raw || 0),
                                    },
                                  });
                                }}
                              />
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
            <footer className="erp-payment-settings-actions">
              <small aria-live="polite">
                {dirty ? 'تعديلات غير محفوظة' : 'لا توجد تعديلات غير محفوظة'}
              </small>
              <div className="erp-ps-action-buttons">
                <button
                  type="button"
                  className="erp-ps-button"
                  disabled={busy}
                  onClick={() => {
                    setDraft(defaultPaymentMethodSettings());
                    setMessage('');
                    setError('');
                  }}
                >
                  استعادة الافتراضي (الأسماء والرسوم)
                </button>
                <button
                  type="button"
                  className="erp-ps-button"
                  disabled={!dirty || busy}
                  onClick={() => {
                    setDraft(saved);
                    setError('');
                    setMessage('');
                  }}
                >
                  تراجع
                </button>
                <button
                  type="button"
                  className="erp-ps-button erp-ps-primary"
                  disabled={!dirty || busy}
                  onClick={() => void save()}
                >
                  {busy ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
                </button>
              </div>
            </footer>
          </>
        )
      )}
    </section>
  );
}

// V22B: preserve the existing payment form and its unsaved edits while switching tabs.
export default function PaymentMethodSettingsPanel() {
  const [tab, setTab] = useState<'accounts' | 'payment'>('payment');
  return (
    <div dir="rtl">
      <nav
        className="erp-fa-tabs"
        role="tablist"
        aria-label="إعدادات الحسابات المالية"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'payment'}
          aria-controls="erp-fa-payment-tab"
          onClick={() => setTab('payment')}
        >
          وسائل الدفع
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'accounts'}
          aria-controls="erp-fa-registry-tab"
          onClick={() => setTab('accounts')}
        >
          الحسابات المالية
        </button>
      </nav>
      <div id="erp-fa-payment-tab" role="tabpanel" hidden={tab !== 'payment'}>
        <ExistingPaymentMethodSettingsPanel />
      </div>
      <div id="erp-fa-registry-tab" role="tabpanel" hidden={tab !== 'accounts'}>
        <FinancialAccountRegistryPanel
          active={tab === 'accounts'}
          onSystemSettings={() => setTab('payment')}
        />
      </div>
    </div>
  );
}
