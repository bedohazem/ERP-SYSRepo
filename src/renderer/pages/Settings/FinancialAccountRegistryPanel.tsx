import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  FinancialAccount,
  FinancialAccountInput,
} from '../../../shared/financial-account-registry';
import { normalizeFinancialAccountInput } from '../../../shared/financial-account-registry';
import {
  cashierCanUsePaymentAccount,
  configuredAccountLabel,
} from '../../../shared/payment-method-settings';
import {
  EMPTY_TRANSFER_FEE_RULE,
  type TransferFeeRule,
} from '../../../shared/transfer-fee-rules';
import {
  accountEditorDraft,
  isFixedAccount,
  updateBuiltInAccountSettings,
} from '../../utils/financial-account-editor';
import './financial-account-registry.css';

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
function feeSummary(rule: TransferFeeRule | null) {
  if (!rule || (!rule.percent && !rule.fixed && !rule.min)) return 'بدون رسوم';
  return [
    rule.percent ? `${rule.percent}%` : '',
    rule.fixed ? `${rule.fixed} ج.م` : '',
    rule.min ? `أدنى ${rule.min}` : '',
    rule.max !== null ? `أقصى ${rule.max}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

function AccountDialog({
  row,
  busy,
  error,
  onClose,
  onSave,
}: {
  row: FinancialAccount | null;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (draft: FinancialAccountInput) => void;
}) {
  const [draft, setDraft] = useState(() =>
    accountEditorDraft(row ?? undefined),
  );
  // ERP_FINANCE_FEE_TOGGLE_V23B
  const [feesEnabled, setFeesEnabled] = useState(() =>
    Boolean(
      draft.transfer_fee.percent ||
      draft.transfer_fee.fixed ||
      draft.transfer_fee.min ||
      draft.transfer_fee.max !== null,
    ),
  );
  const dialog = useRef<HTMLDialogElement>(null);
  const fixed = row !== null && isFixedAccount(row.code);
  const drawer = row?.code === 'store_cash';
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => {
      if (element.open) element.close();
    };
  }, []);
  function update(patch: Partial<FinancialAccountInput>) {
    setDraft((previous) => ({ ...previous, ...patch }));
  }
  return (
    <dialog
      ref={dialog}
      className="erp-fa-dialog"
      dir="rtl"
      aria-labelledby="erp-fa-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onSave(draft);
        }}
      >
        <header className="erp-fa-dialog-head">
          <h3 id="erp-fa-dialog-title">
            {row ? 'تعديل الحساب المالي' : 'إنشاء حساب مالي'}
          </h3>
          <button
            type="button"
            className="erp-fa-close"
            aria-label="إغلاق"
            disabled={busy}
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className="erp-fa-dialog-body">
          {error && (
            <p role="alert" className="erp-fa-error">
              {error}
            </p>
          )}
          <label>
            اسم الحساب
            <input
              required
              maxLength={60}
              value={draft.name}
              disabled={busy || fixed}
              onChange={(event) => update({ name: event.target.value })}
              placeholder="مثال: إنستا باي"
            />
          </label>
          <div className="erp-fa-fields">
            <label>
              متاح لـ
              <select
                value={draft.cashier_enabled ? 'all' : 'admin'}
                disabled={busy || fixed}
                onChange={(event) =>
                  update({ cashier_enabled: event.target.value === 'all' })
                }
              >
                <option value="admin">المدير فقط</option>
                <option value="all">المدير والكاشير</option>
              </select>
            </label>
            {row?.code === 'store_safe' && (
              <label>
                الاستخدام
                <select
                  value={draft.payment_enabled ? 'payment' : 'ledger'}
                  disabled={busy || drawer}
                  onChange={(event) =>
                    update({
                      payment_enabled: event.target.value === 'payment',
                    })
                  }
                >
                  <option value="payment">الدفع والخزنة</option>
                  <option value="ledger">الخزنة فقط</option>
                </select>
              </label>
            )}
          </div>
          <section className="erp-fa-fees">
            <div className="erp-fa-fee-heading">
              <strong>رسوم التحويل</strong>
              <span>{feeSummary(draft.transfer_fee)}</span>
            </div>
            <div
              className="erp-fa-fee-switch"
              role="group"
              aria-label="رسوم التحويل"
            >
              <button
                type="button"
                aria-pressed={!feesEnabled}
                disabled={busy}
                onClick={() => {
                  update({ transfer_fee: { ...EMPTY_TRANSFER_FEE_RULE } });
                  setFeesEnabled(false);
                }}
              >
                بدون رسوم
              </button>
              <button
                type="button"
                aria-pressed={feesEnabled}
                disabled={busy}
                onClick={() => setFeesEnabled(true)}
              >
                إضافة رسوم
              </button>
            </div>
            {feesEnabled && (
              <div className="erp-fa-fields erp-fa-fee-fields">
                {feeFields.map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      type="number"
                      min={0}
                      max={key === 'percent' ? 100 : undefined}
                      step={key === 'percent' ? '0.001' : '0.01'}
                      disabled={busy}
                      value={draft.transfer_fee[key] ?? ''}
                      placeholder={key === 'max' ? 'بدون حد' : '0'}
                      onChange={(event) => {
                        const raw = event.target.value;
                        setDraft((previous) => ({
                          ...previous,
                          transfer_fee: {
                            ...previous.transfer_fee,
                            [key]:
                              key === 'max' && raw === ''
                                ? null
                                : Number(raw || 0),
                          },
                        }));
                      }}
                    />
                  </label>
                ))}
              </div>
            )}
          </section>
        </div>
        <footer className="erp-fa-actions">
          <button type="button" disabled={busy} onClick={onClose}>
            إلغاء
          </button>
          <button
            type="submit"
            className="erp-fa-primary"
            disabled={busy || !draft.name.trim()}
          >
            {busy ? 'جاري الحفظ...' : 'حفظ الحساب'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

export default function FinancialAccountRegistryPanel() {
  const [rows, setRows] = useState<FinancialAccount[]>([]);
  const [editor, setEditor] = useState<{ row: FinancialAccount | null } | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [message, setMessage] = useState('');
  // ERP_FINANCE_TOAST_V23D
  const [pendingDelete, setPendingDelete] = useState<FinancialAccount | null>(
    null,
  );
  useEffect(() => {
    if (!message && !error) return;
    const timeout = window.setTimeout(
      () => {
        setMessage('');
        setError('');
      },
      error ? 7000 : 4000,
    );
    return () => window.clearTimeout(timeout);
  }, [message, error]);
  const [search, setSearch] = useState('');
  const saving = useRef(false);
  useEffect(() => {
    let active = true;
    void window.api
      .listFinancialAccounts()
      .then((value) => {
        if (active) setRows(value);
      })
      .catch((failure) => {
        if (active) setError(errorText(failure));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  async function reload() {
    setLoading(true);
    setError('');
    try {
      setRows(await window.api.listFinancialAccounts());
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setLoading(false);
    }
  }
  function begin(row: FinancialAccount | null) {
    setDialogError('');
    setMessage('');
    setEditor({ row });
  }
  async function save(value: FinancialAccountInput, target?: FinancialAccount) {
    if ((!editor && !target) || saving.current || (target && editor)) return;
    if (target && isFixedAccount(target.code)) return;
    saving.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    setDialogError('');
    try {
      const draft = normalizeFinancialAccountInput(value);
      const row = target ?? editor?.row ?? null;
      let saved: FinancialAccount;
      if (row?.is_system) {
        // Preserve current settings of all other accounts, including legacy codes.
        const settings = await window.api.getPaymentMethodSettings();
        const updated = await window.api.savePaymentMethodSettings(
          updateBuiltInAccountSettings(settings, row.code, draft),
        );
        const preference = updated[row.code as keyof typeof updated];
        saved = {
          ...row,
          name: configuredAccountLabel(updated, row.code) ?? row.name,
          payment_enabled: preference.enabled,
          cashier_enabled: cashierCanUsePaymentAccount(updated, row.code),
          transfer_fee: preference.transfer_fee ?? null,
        };
      } else {
        saved = row
          ? await window.api.updateFinancialAccount({
              code: row.code,
              account: draft,
            })
          : await window.api.createFinancialAccount(draft);
      }
      setRows((previous) =>
        previous.some((item) => item.code === saved.code)
          ? previous.map((item) => (item.code === saved.code ? saved : item))
          : [...previous, saved],
      );
      if (!target) setEditor(null);
      setMessage(
        target
          ? saved.payment_enabled
            ? 'تم تفعيل الحساب'
            : 'تم تعطيل الحساب. لو فيه رصيد، تقدر تسحبه أو تحوله من صفحة الخزنة'
          : 'تم حفظ الحساب',
      );
    } catch (failure) {
      if (target) setError(errorText(failure));
      else setDialogError(errorText(failure));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  // ERP_FINANCE_LIFECYCLE_V23C
  async function removeAccount(row: FinancialAccount) {
    if (row.is_system || busy || editor || saving.current) return;
    if (pendingDelete?.code !== row.code) return;
    setPendingDelete(null);
    saving.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await window.api.deleteFinancialAccount(row.code);
      setRows((previous) => previous.filter((item) => item.code !== row.code));
      setMessage('تم حذف الحساب المالي');
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const visible = rows
    .filter((row) =>
      row.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(isFixedAccount(b.code)) - Number(isFixedAccount(a.code)) ||
        Number(b.payment_enabled) - Number(a.payment_enabled) ||
        a.id - b.id,
    );
  return (
    <section className="glass-card settings-tab-panel erp-fa" dir="rtl">
      <header className="erp-fa-heading">
        <div>
          <h3>الحسابات المالية</h3>
          <small>
            {rows.length} حساب ·{' '}
            {rows.filter((row) => row.payment_enabled).length} متاح للدفع
          </small>
        </div>
        <button
          type="button"
          className="erp-fa-primary"
          disabled={
            loading || busy || editor !== null || pendingDelete !== null
          }
          onClick={() => begin(null)}
        >
          + إنشاء حساب مالي
        </button>
      </header>
      {createPortal(
        <div className="erp-fa-toast-host" dir="rtl">
          {pendingDelete ? (
            <div
              className="erp-fa-toast erp-fa-toast-confirm"
              role="group"
              aria-label="تأكيد حذف الحساب المالي"
            >
              <div className="erp-fa-toast-copy">
                <strong>حذف حساب مالي</strong>
                <span>
                  حذف حساب «{pendingDelete.name}» نهائيًا؟ يسمح بالحذف فقط إذا
                  لم يستخدم من قبل.
                </span>
              </div>
              <div className="erp-fa-toast-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPendingDelete(null)}
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  className="erp-fa-toast-danger"
                  disabled={busy}
                  onClick={() => void removeAccount(pendingDelete!)}
                >
                  حذف الحساب
                </button>
              </div>
            </div>
          ) : error || message ? (
            <div
              className={`erp-fa-toast ${error ? 'is-error' : 'is-success'}`}
            >
              <div
                className="erp-fa-toast-copy"
                role={error ? 'alert' : 'status'}
              >
                <strong>{error ? 'تعذر إتمام العملية' : 'تم بنجاح'}</strong>
                <span>{error || message}</span>
              </div>
              <button
                type="button"
                className="erp-fa-toast-close"
                aria-label="إغلاق الإشعار"
                onClick={() => {
                  setError('');
                  setMessage('');
                }}
              >
                ×
              </button>
            </div>
          ) : null}
        </div>,
        document.body,
      )}
      <div className="erp-fa-toolbar">
        <input
          aria-label="بحث الحسابات"
          placeholder="بحث باسم الحساب..."
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <button
          type="button"
          disabled={
            loading || busy || editor !== null || pendingDelete !== null
          }
          onClick={() => void reload()}
        >
          تحديث
        </button>
      </div>
      {loading ? (
        <p role="status">جاري التحميل...</p>
      ) : (
        <div className="erp-fa-list">
          {visible.map((row) => (
            <article className="erp-fa-row" key={row.code}>
              <div className="erp-fa-identity">
                <strong>{row.name}</strong>
                {isFixedAccount(row.code) && <small>حساب ثابت</small>}
              </div>
              <div className="erp-fa-cell">
                <small>الصلاحية</small>
                <span>
                  {row.cashier_enabled ? 'المدير والكاشير' : 'المدير فقط'}
                </span>
              </div>
              <div className="erp-fa-cell">
                <small>الرسوم</small>
                <span>{feeSummary(row.transfer_fee)}</span>
              </div>
              <span
                className={`erp-fa-status${row.payment_enabled ? ' is-enabled' : ''}`}
              >
                {isFixedAccount(row.code)
                  ? row.payment_enabled
                    ? 'حساب ثابت'
                    : 'الخزنة فقط'
                  : row.payment_enabled
                    ? 'مفعل'
                    : 'معطل'}
              </span>
              <div className="erp-fa-row-actions">
                <button
                  type="button"
                  disabled={busy || editor !== null || pendingDelete !== null}
                  onClick={() => begin(row)}
                >
                  تعديل
                </button>
                {!isFixedAccount(row.code) && (
                  <button
                    type="button"
                    className={
                      row.payment_enabled ? 'erp-fa-disable' : 'erp-fa-enable'
                    }
                    disabled={busy || editor !== null || pendingDelete !== null}
                    title={
                      row.payment_enabled
                        ? 'منع أي عمليات جديدة على الحساب مع الاحتفاظ برصيده وسجله'
                        : 'إعادة إتاحة الحساب للعمليات الجديدة'
                    }
                    onClick={() =>
                      void save(
                        {
                          ...accountEditorDraft(row),
                          payment_enabled: !row.payment_enabled,
                        },
                        row,
                      )
                    }
                  >
                    {row.payment_enabled ? 'تعطيل' : 'تفعيل'}
                  </button>
                )}
                {!row.is_system && (
                  <button
                    type="button"
                    className="erp-fa-delete"
                    disabled={busy || editor !== null || pendingDelete !== null}
                    onClick={() => {
                      setError('');
                      setMessage('');
                      setPendingDelete(row);
                    }}
                  >
                    حذف
                  </button>
                )}
              </div>
            </article>
          ))}
          {visible.length === 0 && (
            <p className="erp-fa-empty">لا توجد حسابات مطابقة</p>
          )}
        </div>
      )}
      {editor && (
        <AccountDialog
          row={editor.row}
          busy={busy}
          error={dialogError}
          onClose={() => {
            if (!saving.current) setEditor(null);
          }}
          onSave={(draft) => void save(draft)}
        />
      )}
    </section>
  );
}
