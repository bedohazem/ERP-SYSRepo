import { useEffect, useState } from 'react';
import {
  FINANCIAL_ACCOUNT_KINDS,
  FINANCIAL_ACCOUNT_KIND_LABELS,
  type FinancialAccount,
  type FinancialAccountInput,
  type FinancialAccountKind,
} from '../../../shared/financial-account-registry';
import { EMPTY_TRANSFER_FEE_RULE } from '../../../shared/transfer-fee-rules';
import './financial-account-registry.css';

const feeFields = [
  ['percent', 'النسبة %'],
  ['fixed', 'مبلغ ثابت (ج.م)'],
  ['min', 'الحد الأدنى'],
  ['max', 'الحد الأقصى'],
] as const;
function blank(): FinancialAccountInput {
  return {
    name: '',
    kind: 'bank',
    transfer_fee: { ...EMPTY_TRANSFER_FEE_RULE },
    payment_enabled: true,
    cashier_enabled: false,
  };
}
function errorText(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': Error: /,
    '',
  );
}
export default function FinancialAccountRegistryPanel({
  active,
  onSystemSettings,
}: {
  active: boolean;
  onSystemSettings: () => void;
}) {
  const [rows, setRows] = useState<FinancialAccount[]>([]);
  const [form, setForm] = useState<FinancialAccountInput | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  async function reload() {
    setLoading(true);
    setError('');
    try {
      setRows(await window.api.listFinancialAccounts());
    } catch (error) {
      setError(errorText(error));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    if (active) void reload();
  }, [active]);
  function begin(row?: FinancialAccount) {
    setEditing(row?.code ?? null);
    setForm(
      row
        ? {
            name: row.name,
            kind: row.kind,
            payment_enabled: row.payment_enabled === true,
            cashier_enabled: row.cashier_enabled === true,
            transfer_fee: { ...(row.transfer_fee ?? EMPTY_TRANSFER_FEE_RULE) },
          }
        : blank(),
    );
    setError('');
    setMessage('');
  }
  async function save() {
    if (!form || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const saved = editing
        ? await window.api.updateFinancialAccount({
            code: editing,
            account: form,
          })
        : await window.api.createFinancialAccount(form);
      setRows((prev) =>
        prev.some((row) => row.code === saved.code)
          ? prev.map((row) => (row.code === saved.code ? saved : row))
          : [...prev, saved],
      );
      setForm(null);
      setEditing(null);
      setMessage('تم حفظ تعريف الحساب المالي');
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="glass-card settings-tab-panel erp-fa" dir="rtl">
      <header className="erp-fa-heading">
        <div>
          <h3>الحسابات المالية</h3>
          <p>سجل الحسابات المستقلة وإعداداتها</p>
        </div>
        <button
          type="button"
          className="erp-fa-primary"
          disabled={busy || loading || form !== null}
          onClick={() => begin()}
        >
          + إنشاء حساب مالي
        </button>
      </header>
      <p className="erp-fa-note">
        كل حساب له رصيد مستقل في الخزنة. تفعيل الدفع يجعله متاحًا للعمليات حسب
        الصلاحية المحددة. تعطيل الدفع لا يحذف الحساب أو حركاته.
      </p>
      {error && (
        <p role="alert" className="erp-fa-error">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="erp-fa-success">
          {message}
        </p>
      )}
      {form && (
        <form
          className="erp-fa-editor"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <h4>{editing ? 'تعديل الحساب' : 'تعريف حساب مالي جديد'}</h4>
          <div className="erp-fa-fields">
            <label>
              اسم الحساب
              <input
                required
                maxLength={60}
                disabled={busy}
                value={form.name}
                onChange={(e) =>
                  setForm((prev) => prev && { ...prev, name: e.target.value })
                }
                placeholder="مثال: حساب البنك التجاري"
              />
            </label>
            <label>
              نوع الحساب
              <select
                disabled={busy}
                value={form.kind}
                onChange={(e) =>
                  setForm(
                    (prev) =>
                      prev && {
                        ...prev,
                        kind: e.target.value as FinancialAccountKind,
                      },
                  )
                }
              >
                {FINANCIAL_ACCOUNT_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {FINANCIAL_ACCOUNT_KIND_LABELS[kind]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="erp-fa-fields">
            <label>
              الاستخدام في وسائل الدفع
              <select
                disabled={busy}
                value={form.payment_enabled ? 'yes' : 'no'}
                onChange={(e) =>
                  setForm(
                    (prev) =>
                      prev && {
                        ...prev,
                        payment_enabled: e.target.value === 'yes',
                      },
                  )
                }
              >
                <option value="yes">متاح للدفع</option>
                <option value="no">الخزنة فقط</option>
              </select>
            </label>
            <label>
              الصلاحية
              <select
                disabled={busy}
                value={form.cashier_enabled ? 'all' : 'admin'}
                onChange={(e) =>
                  setForm(
                    (prev) =>
                      prev && {
                        ...prev,
                        cashier_enabled: e.target.value === 'all',
                      },
                  )
                }
              >
                <option value="admin">المدير فقط</option>
                <option value="all">المدير والكاشير</option>
              </select>
            </label>
          </div>
          <h4>إعداد رسوم مدفوعات الموردين</h4>
          <div className="erp-fa-fields">
            {feeFields.map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  type="number"
                  min={0}
                  max={key === 'percent' ? 100 : undefined}
                  step={key === 'percent' ? '0.001' : '0.01'}
                  disabled={busy}
                  value={form.transfer_fee[key] ?? ''}
                  placeholder={key === 'max' ? 'بدون حد' : '0'}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setForm(
                      (prev) =>
                        prev && {
                          ...prev,
                          transfer_fee: {
                            ...prev.transfer_fee,
                            [key]:
                              key === 'max' && raw === ''
                                ? null
                                : Number(raw || 0),
                          },
                        },
                    );
                  }}
                />
              </label>
            ))}
          </div>
          <div className="erp-fa-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setForm(null);
                setEditing(null);
                setError('');
              }}
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="erp-fa-primary"
              disabled={busy || !form.name.trim()}
            >
              {busy ? 'جاري الحفظ...' : 'حفظ الحساب'}
            </button>
          </div>
        </form>
      )}
      <div className="erp-fa-heading">
        <small>
          {rows.filter((r) => r.is_system).length} حساب أساسي ·{' '}
          {rows.filter((r) => !r.is_system).length} حساب إضافي
        </small>
        <button
          type="button"
          disabled={loading || busy}
          onClick={() => void reload()}
        >
          تحديث
        </button>
      </div>
      {loading ? (
        <p role="status">جاري التحميل...</p>
      ) : (
        <div className="erp-fa-list">
          {rows.map((row) => (
            <article key={row.code} className="erp-fa-row">
              <div>
                <strong>{row.name}</strong>
                <small>{FINANCIAL_ACCOUNT_KIND_LABELS[row.kind]}</small>
              </div>
              <span
                className={
                  row.is_system ? 'erp-fa-status system' : 'erp-fa-status'
                }
              >
                {row.is_system
                  ? 'حساب قائم'
                  : row.payment_enabled
                    ? 'متاح للدفع'
                    : 'الخزنة فقط'}
              </span>
              <button
                type="button"
                disabled={busy || form !== null}
                onClick={() =>
                  row.is_system ? onSystemSettings() : begin(row)
                }
              >
                {row.is_system ? 'إعدادات الدفع' : 'تعديل'}
              </button>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
