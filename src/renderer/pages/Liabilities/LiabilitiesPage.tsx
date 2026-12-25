import { useFinancialAccountOptions } from '../../utils/use-payment-method-settings';
import { usePaymentMethodSettings } from '../../utils/use-payment-method-settings';
import { configuredPaymentOptions } from '../../../shared/payment-method-settings';
import { useEffect, useState } from 'react';
import PaginationBar, {
  SYSTEM_PAGE_SIZE,
} from '../../components/PaginationBar';
import type { CSSProperties } from 'react';
import { useAuthStore } from '../../store/auth.store';
import { getPaymentMethodLabel } from '../../utils/payment-method';
import FinancialCancelModal from '../../components/FinancialCancelModal';
import SupplierTransferFeeField from '../../components/SupplierTransferFeeField';
import TransferFeeRefundQuestion from '../../components/TransferFeeRefundQuestion';
import { transferFeeFromDraft } from '../../../shared/transfer-fee-rules';
import { formatMoney, roundFinancial } from '../../../shared/money';
import {
  getStoreDateKey,
  getStoreTimeKey,
  parseStoredUtcTimestamp,
  isValidBusinessDate,
} from '../../../shared/business-time';

type Liability = {
  id: number;
  party_name: string;
  title: string;
  category?: string | null;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  status: 'open' | 'paid' | 'cancelled' | string;
  due_date?: string | null;
  notes?: string | null;
  created_by_name?: string | null;
  payments_count?: number;
  created_at: string;
  updated_at?: string | null;
};

type LiabilityPayment = {
  id: number;
  liability_id: number;
  amount: number;
  payment_method: string;
  notes?: string | null;
  created_by_name?: string | null;
  created_at: string;
  business_date?: string | null;
  accounting_date?: string | null;
  shift_id?: number | null;
  cancelled_at?: string | null;
  cancelled_by?: number | null;
  cancel_reason?: string | null;
  replacement_payment_id?: number | null;
  transfer_fee?: {
    id: number;
    amount: number;
    cancelled_at: string | null;
  } | null;
};

const emptyForm = {
  party_name: '',
  title: '',
  category: '',
  total_amount: '',
  paid_amount: '',
  payment_method: 'store_cash',
  due_date: '',
  notes: '',
};

const LIABILITY_STATEMENT_PAGE_SIZE = 20;

function money(value: unknown) {
  return formatMoney(value);
}

function formatDate(value?: string | null) {
  const timestamp = parseStoredUtcTimestamp(value);

  if (timestamp === null) return '—';

  return (
    getStoreDateKey(timestamp).split('-').reverse().join('/') +
    ' ' +
    getStoreTimeKey(timestamp)
  );
}

function formatLiabilityBusinessDate(payment: LiabilityPayment) {
  const date = payment.accounting_date ?? payment.business_date;

  return isValidBusinessDate(date) ? date.split('-').reverse().join('/') : '—';
}

function getStatusLabel(status: string) {
  if (status === 'paid') return 'مسدد';
  if (status === 'cancelled') return 'ملغي';
  return 'مفتوح';
}

export default function LiabilitiesPage() {
  const { CASH_ACCOUNT_OPTIONS } = useFinancialAccountOptions();

  const paymentMethodSettings = usePaymentMethodSettings();
  const currentUser = useAuthStore((s) => s.user);
  const isAdmin = currentUser?.role === 'admin';
  const [items, setItems] = useState<Liability[]>([]);
  const [itemsTotal, setItemsTotal] = useState(0);
  const [liabilityPage, setLiabilityPage] = useState(1);
  const [liabilityStatementPage, setLiabilityStatementPage] = useState(1);
  const [summary, setSummary] = useState({
    paid_in_period: 0,
    total_liabilities: 0,
    total_paid: 0,
    total_remaining: 0,
    count: 0,
    open_count: 0,
    paid_count: 0,
  });

  const [form, setForm] = useState(emptyForm);
  const [createFeeDraft, setCreateFeeDraft] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editTarget, setEditTarget] = useState<Liability | null>(null);

  const [editForm, setEditForm] = useState({
    party_name: '',
    title: '',
    category: '',
    total_amount: '',
    due_date: '',
    notes: '',
  });

  const [editPassword, setEditPassword] = useState('');

  const [updatingLiability, setUpdatingLiability] = useState(false);

  const [paymentTarget, setPaymentTarget] = useState<Liability | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('store_cash');
  const [paymentNotes, setPaymentNotes] = useState('');
  const [paymentFeeDraft, setPaymentFeeDraft] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);

  const [statementData, setStatementData] = useState<{
    liability: Liability;
    payments: LiabilityPayment[];
  } | null>(null);

  const [cancelTarget, setCancelTarget] = useState<Liability | null>(null);
  const [cancelPaymentTarget, setCancelPaymentTarget] =
    useState<LiabilityPayment | null>(null);

  const [cancelPaymentReason, setCancelPaymentReason] = useState('');

  const [cancelPaymentPassword, setCancelPaymentPassword] = useState('');
  const [refundPaymentFee, setRefundPaymentFee] = useState(false);

  const [cancellingPayment, setCancellingPayment] = useState(false);
  const [editPaymentTarget, setEditPaymentTarget] =
    useState<LiabilityPayment | null>(null);

  const [editPaymentAmount, setEditPaymentAmount] = useState('');

  const [editPaymentMethod, setEditPaymentMethod] = useState('store_cash');

  const [editPaymentNotes, setEditPaymentNotes] = useState('');
  const [editPaymentFeeDraft, setEditPaymentFeeDraft] = useState('');

  const [editPaymentPassword, setEditPaymentPassword] = useState('');

  const [updatingPayment, setUpdatingPayment] = useState(false);
  const [message, setMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const isLight =
    document.documentElement.getAttribute('data-theme') === 'light';

  function showMessage(
    type: 'success' | 'error',

    text: string,

    duration = type === 'error' ? 4500 : 1800,
  ) {
    setMessage({
      type,
      text,
    });

    setTimeout(() => setMessage(null), duration);
  }

  async function loadData(page = liabilityPage) {
    setLoading(true);

    try {
      const safePage = Math.max(1, Number(page || 1));

      const [listResult, nextSummary] = await Promise.all([
        window.api.getLiabilitiesPage({
          search,
          status: statusFilter,
          limit: SYSTEM_PAGE_SIZE,
          offset: (safePage - 1) * SYSTEM_PAGE_SIZE,
        }),

        window.api.getLiabilitiesSummary(),
      ]);

      setItems(Array.isArray(listResult.rows) ? listResult.rows : []);

      setItemsTotal(Number(listResult.total || 0));

      setLiabilityPage(safePage);

      setSummary({
        paid_in_period: Number(nextSummary?.paid_in_period || 0),
        total_liabilities: Number(nextSummary?.total_liabilities || 0),
        total_paid: Number(nextSummary?.total_paid || 0),
        total_remaining: Number(nextSummary?.total_remaining || 0),
        count: Number(nextSummary?.count || 0),
        open_count: Number(nextSummary?.open_count || 0),
        paid_count: Number(nextSummary?.paid_count || 0),
      });
    } catch (error) {
      console.error(error);

      showMessage('error', 'حدث خطأ أثناء تحميل الالتزامات');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const handle = setTimeout(() => {
      setLiabilityPage(1);
      void loadData(1);
    }, 250);

    return () => clearTimeout(handle);
  }, [search, statusFilter]);

  async function handleCreate() {
    const totalAmount = Number(form.total_amount || 0);
    const paidAmount = Number(form.paid_amount || 0);

    if (!form.party_name.trim()) {
      showMessage('error', 'اسم الشخص أو الجهة مطلوب');
      return;
    }

    if (!form.title.trim()) {
      showMessage('error', 'عنوان الالتزام مطلوب');
      return;
    }

    if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
      showMessage('error', 'اكتب إجمالي مبلغ صحيح');
      return;
    }

    if (paidAmount < 0 || paidAmount > totalAmount) {
      showMessage('error', 'المدفوع المبدئي غير صحيح');
      return;
    }

    setSaving(true);

    try {
      const result = await window.api.createLiability({
        party_name: form.party_name.trim(),
        title: form.title.trim(),
        category: form.category.trim() || null,
        total_amount: totalAmount,
        paid_amount: paidAmount,
        payment_method: form.payment_method,
        transfer_fee: transferFeeFromDraft(
          paymentMethodSettings,
          form.payment_method,
          roundFinancial(paidAmount),
          paidAmount > 0 ? createFeeDraft : '',
        ),
        due_date: form.due_date || null,
        notes: form.notes.trim() || null,
      });

      if (result?.success === false) {
        showMessage('error', result.message || 'تعذر حفظ الالتزام');
        return;
      }

      setForm(emptyForm);
      setCreateFeeDraft('');
      showMessage('success', 'تم حفظ الالتزام');
      await loadData(liabilityPage);
    } catch (error: any) {
      showMessage('error', error.message || 'حدث خطأ أثناء حفظ الالتزام');
    } finally {
      setSaving(false);
    }
  }

  function openEditLiability(item: Liability) {
    setEditTarget(item);

    setEditForm({
      party_name: item.party_name || '',

      title: item.title || '',

      category: item.category || '',

      total_amount: String(Number(item.total_amount || 0)),

      due_date: item.due_date || '',

      notes: item.notes || '',
    });

    setEditPassword('');
  }

  function closeEditLiability() {
    if (updatingLiability) return;

    setEditTarget(null);

    setEditForm({
      party_name: '',
      title: '',
      category: '',
      total_amount: '',
      due_date: '',
      notes: '',
    });

    setEditPassword('');
  }

  async function confirmUpdateLiability() {
    if (!editTarget || updatingLiability) {
      return;
    }

    const totalAmount = Number(editForm.total_amount || 0);

    if (!editForm.party_name.trim()) {
      showMessage('error', 'اسم الشخص أو الجهة مطلوب');
      return;
    }

    if (!editForm.title.trim()) {
      showMessage('error', 'عنوان الالتزام مطلوب');
      return;
    }

    if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
      showMessage('error', 'قيمة الالتزام غير صحيحة');
      return;
    }

    if (!editPassword.trim()) {
      showMessage('error', 'اكتب كلمة مرور المدير');
      return;
    }

    setUpdatingLiability(true);

    try {
      const result = await window.api.updateLiability({
        id: editTarget.id,

        party_name: editForm.party_name.trim(),

        title: editForm.title.trim(),

        category: editForm.category.trim() || null,

        total_amount: totalAmount,

        due_date: editForm.due_date || null,

        notes: editForm.notes.trim() || null,
        admin_password: editPassword,
      });

      if (!result.success) {
        showMessage('error', result.message || 'تعذر تعديل الالتزام');

        return;
      }

      setEditTarget(null);
      setEditPassword('');

      showMessage('success', 'تم تعديل الالتزام');

      await loadData(liabilityPage);
    } catch (error: any) {
      showMessage('error', error?.message || 'حدث خطأ أثناء تعديل الالتزام');
    } finally {
      setUpdatingLiability(false);
    }
  }

  async function handleRecordPayment() {
    if (!paymentTarget) return;

    const amount = Number(paymentAmount || 0);

    if (!Number.isFinite(amount) || amount <= 0) {
      showMessage('error', 'اكتب مبلغ دفعة صحيح');
      return;
    }

    if (amount > Number(paymentTarget.remaining_amount || 0)) {
      showMessage('error', 'مبلغ الدفعة أكبر من المتبقي');
      return;
    }

    setSavingPayment(true);

    try {
      const result = await window.api.recordLiabilityPayment({
        liability_id: paymentTarget.id,
        amount,
        payment_method: paymentMethod,
        transfer_fee: transferFeeFromDraft(
          paymentMethodSettings,
          paymentMethod,
          roundFinancial(amount),
          paymentFeeDraft,
        ),
        notes: paymentNotes.trim() || null,
      });

      if (result?.success === false) {
        showMessage('error', result.message || 'تعذر تسجيل الدفعة');
        return;
      }

      setPaymentTarget(null);
      setPaymentAmount('');
      setPaymentMethod('store_cash');
      setPaymentNotes('');
      setPaymentFeeDraft('');

      showMessage('success', 'تم تسجيل الدفعة');
      await loadData(liabilityPage);
    } catch (error: any) {
      showMessage('error', error.message || 'حدث خطأ أثناء تسجيل الدفعة');
    } finally {
      setSavingPayment(false);
    }
  }

  async function openStatement(item: Liability) {
    setLiabilityStatementPage(1);

    try {
      const data = await window.api.getLiabilityStatement(item.id);
      setStatementData(data);
    } catch (error) {
      console.error(error);
      showMessage('error', 'تعذر فتح كشف الحساب');
    }
  }

  async function confirmCancel() {
    if (!cancelTarget) return;

    try {
      const result = await window.api.cancelLiability({
        id: cancelTarget.id,
        reason: 'إلغاء الالتزام من شاشة الالتزامات',
      });

      if (result?.success === false) {
        showMessage('error', result.message || 'تعذر إلغاء الالتزام');
        return;
      }

      setCancelTarget(null);
      showMessage('success', 'تم إلغاء الالتزام');
      await loadData(liabilityPage);
    } catch (error: any) {
      showMessage('error', error.message || 'حدث خطأ أثناء إلغاء الالتزام');
    }
  }

  async function confirmCancelLiabilityPayment() {
    if (!cancelPaymentTarget || cancellingPayment) return;

    setCancellingPayment(true);

    try {
      const result = await window.api.cancelLiabilityPayment({
        payment_id: cancelPaymentTarget.id,
        reason: cancelPaymentReason.trim() || 'إلغاء دفعة التزام',
        refund_transfer_fee: refundPaymentFee,
        admin_password: cancelPaymentPassword,
      });

      if (!result?.success) {
        showMessage('error', result?.message || 'تعذر إلغاء الدفعة');
        return;
      }

      const liabilityId = cancelPaymentTarget.liability_id;

      setCancelPaymentTarget(null);
      setCancelPaymentReason('');
      setCancelPaymentPassword('');

      showMessage('success', 'تم إلغاء دفعة الالتزام');

      await loadData(liabilityPage);

      if (statementData?.liability?.id === liabilityId) {
        const next = await window.api.getLiabilityStatement(liabilityId);

        setStatementData(next);
      }
    } catch (error: any) {
      showMessage(
        'error',
        error?.message || 'حدث خطأ أثناء إلغاء دفعة الالتزام',
      );
    } finally {
      setCancellingPayment(false);
    }
  }

  function openEditLiabilityPayment(payment: LiabilityPayment) {
    setEditPaymentTarget(payment);

    setEditPaymentAmount(String(Number(payment.amount || 0)));

    setEditPaymentMethod(payment.payment_method || 'store_cash');

    setEditPaymentNotes(payment.notes || '');
    setEditPaymentFeeDraft(
      Number(
        payment.transfer_fee?.cancelled_at
          ? 0
          : payment.transfer_fee?.amount || 0,
      ).toFixed(2),
    );

    setEditPaymentPassword('');
  }

  function closeEditLiabilityPayment() {
    if (updatingPayment) return;

    setEditPaymentTarget(null);
    setEditPaymentAmount('');
    setEditPaymentMethod('store_cash');
    setEditPaymentNotes('');
    setEditPaymentPassword('');
  }

  async function confirmUpdateLiabilityPayment() {
    if (!editPaymentTarget || updatingPayment) {
      return;
    }

    const amount = Number(editPaymentAmount || 0);

    if (!Number.isFinite(amount) || amount <= 0) {
      showMessage('error', 'اكتب مبلغ دفعة صحيح');
      return;
    }

    if (!editPaymentPassword.trim()) {
      showMessage('error', 'اكتب كلمة مرور المدير');
      return;
    }

    const liabilityId = editPaymentTarget.liability_id;

    setUpdatingPayment(true);

    try {
      const result = await window.api.updateLiabilityPayment({
        payment_id: editPaymentTarget.id,

        amount,

        payment_method: editPaymentMethod,
        transfer_fee: transferFeeFromDraft(
          paymentMethodSettings,
          editPaymentMethod,
          roundFinancial(amount),
          editPaymentFeeDraft,
        ),

        notes: editPaymentNotes.trim() || null,
        admin_password: editPaymentPassword,
      });

      if (!result.success) {
        showMessage('error', result.message || 'تعذر تعديل دفعة الالتزام');

        return;
      }

      setEditPaymentTarget(null);
      setEditPaymentAmount('');
      setEditPaymentNotes('');
      setEditPaymentPassword('');

      showMessage('success', 'تم تعديل دفعة الالتزام');

      await loadData(liabilityPage);

      if (statementData?.liability?.id === liabilityId) {
        const next = await window.api.getLiabilityStatement(liabilityId);

        setStatementData(next);
      }
    } catch (error: any) {
      showMessage(
        'error',
        error?.message || 'حدث خطأ أثناء تعديل دفعة الالتزام',
      );
    } finally {
      setUpdatingPayment(false);
    }
  }

  const openCount = Number(summary.open_count || 0);

  const paidCount = Number(summary.paid_count || 0);

  const statementPayments = Array.isArray(statementData?.payments)
    ? statementData.payments
    : [];

  const statementPaymentsTotal = statementPayments.length;

  const statementPaymentsPageRows = statementPayments.slice(
    (liabilityStatementPage - 1) * LIABILITY_STATEMENT_PAGE_SIZE,
    liabilityStatementPage * LIABILITY_STATEMENT_PAGE_SIZE,
  );

  return (
    <div
      className="liabilities-responsive-page"
      style={{
        display: 'grid',
        gap: '12px',
        height: '100%',
        minHeight: 0,
        overflow: 'hidden',
        gridTemplateRows: 'auto auto minmax(0, 1fr)',
      }}
    >
      <style>
        {`
          .liabilities-body-scroll {
            scrollbar-width: none;
            -ms-overflow-style: none;
          }

          .liabilities-body-scroll::-webkit-scrollbar {
            width: 0;
            height: 0;
            display: none;
          }
        `}
      </style>
      {message && (
        <div
          style={{
            position: 'fixed',
            top: '24px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1000001,
            padding: '12px 18px',
            borderRadius: '14px',
            background:
              message.type === 'error'
                ? 'rgba(239,68,68,0.95)'
                : 'rgba(16,185,129,0.95)',
            color: '#fff',
            fontWeight: 900,
            boxShadow: '0 18px 40px rgba(0,0,0,0.35)',
            pointerEvents: 'none',
          }}
        >
          {message.text}
        </div>
      )}

      <section
        className="glass-card liabilities-summary-card"
        style={{
          padding: '14px',
          display: 'grid',
          gap: '10px',
          minHeight: 0,
        }}
      >
        <div>
          <h2 style={{ margin: 0 }}>التزامات المحل</h2>
          <p
            style={{
              margin: '8px 0 0',
              color: isLight ? '#64748b' : '#94a3b8',
              fontWeight: 700,
            }}
          >
            سجل الديون والالتزامات التي على المحل، وسجل الدفعات التي تخصم من
            صافي الربح.
          </p>
        </div>

        <div
          className="liabilities-summary-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(5, minmax(150px, 1fr))',
            gap: '12px',
          }}
        >
          <SummaryCard
            title="إجمالي الالتزامات"
            value={money(summary.total_liabilities)}
          />
          <SummaryCard
            title="إجمالي المدفوع"
            value={money(summary.total_paid)}
          />
          <SummaryCard
            title="المتبقي"
            value={money(summary.total_remaining)}
            danger
          />
          <SummaryCard title="مفتوحة" value={String(openCount)} />
          <SummaryCard title="مسددة" value={String(paidCount)} success />
        </div>
      </section>

      <section
        className="glass-card liabilities-form-card"
        style={{
          padding: '14px',
          display: 'grid',
          gap: '10px',
          minHeight: 0,
        }}
      >
        <h3 style={{ margin: 0 }}>إضافة التزام جديد</h3>

        <div
          className="liabilities-entry-fields"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, 1fr)',
            gap: '12px',
          }}
        >
          <input
            value={form.party_name}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, party_name: e.target.value }))
            }
            placeholder="اسم الشخص / الجهة"
            style={inputStyle}
          />

          <input
            value={form.title}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, title: e.target.value }))
            }
            placeholder="عنوان الالتزام مثال: إيجار / سلفة / كهرباء"
            style={inputStyle}
          />

          <input
            value={form.category}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, category: e.target.value }))
            }
            placeholder="التصنيف"
            style={inputStyle}
          />

          <input
            type="date"
            value={form.due_date}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, due_date: e.target.value }))
            }
            style={inputStyle}
          />

          <input
            type="number"
            value={form.total_amount}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, total_amount: e.target.value }))
            }
            placeholder="إجمالي المبلغ"
            style={inputStyle}
          />

          <input
            type="number"
            value={form.paid_amount}
            onChange={(e) => {
              setForm((prev) => ({ ...prev, paid_amount: e.target.value }));
              setCreateFeeDraft('');
            }}
            placeholder="مدفوع مبدئيًا"
            style={inputStyle}
          />
          <select
            value={form.payment_method}
            onChange={(e) => {
              setForm((prev) => ({ ...prev, payment_method: e.target.value }));
              setCreateFeeDraft('');
            }}
            style={inputStyle}
          >
            {configuredPaymentOptions(
              CASH_ACCOUNT_OPTIONS,
              paymentMethodSettings,
              { retain: [form.payment_method] },
            ).map((option) => (
              <option
                key={option.value}
                value={option.value}
                disabled={option.disabled}
              >
                {option.label}
              </option>
            ))}
          </select>

          <input
            value={form.notes}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, notes: e.target.value }))
            }
            placeholder="ملاحظات"
            style={inputStyle}
          />
        </div>

        {Number(form.paid_amount) > 0 && (
          <SupplierTransferFeeField
            settings={paymentMethodSettings}
            method={form.payment_method}
            amount={form.paid_amount}
            value={createFeeDraft}
            onChange={setCreateFeeDraft}
            inputStyle={inputStyle}
            disabled={saving}
            fractional
          />
        )}

        <button
          type="button"
          onClick={handleCreate}
          disabled={saving}
          style={{
            ...primaryButtonStyle,
            width: 'fit-content',
            opacity: saving ? 0.6 : 1,
          }}
        >
          {saving ? 'جاري الحفظ...' : 'حفظ الالتزام'}
        </button>
      </section>

      <section
        className="glass-card liabilities-register-card"
        style={{
          padding: '14px',
          display: 'grid',
          gap: '12px',
          height: '100%',
          minHeight: 0,
          overflow: 'hidden',
          gridTemplateRows: 'auto minmax(0, 1fr) auto',
        }}
      >
        <div
          className="liabilities-register-filters"
          style={{ display: 'flex', gap: '10px', alignItems: 'center' }}
        >
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="بحث باسم الجهة / العنوان / التصنيف"
            style={{ ...inputStyle, flex: 1 }}
          />

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            style={{ ...inputStyle, width: '180px' }}
          >
            <option value="all">كل الحالات</option>
            <option value="open">مفتوح</option>
            <option value="paid">مسدد</option>
            <option value="cancelled">ملغي</option>
          </select>

          <button
            type="button"
            onClick={() => void loadData(liabilityPage)}
            style={secondaryButtonStyle}
          >
            {loading ? 'تحميل...' : 'تحديث'}
          </button>
        </div>

        <div
          className="liabilities-body-scroll"
          style={{
            overflow: 'auto',
            minHeight: 0,
            height: '100%',
            maxWidth: '100%',
          }}
        >
          <table
            className="liabilities-responsive-table"
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              minWidth: 0,
            }}
          >
            <thead>
              <tr>
                <Th column="id">#</Th>
                <Th column="party">الجهة</Th>
                <Th column="title">الالتزام</Th>
                <Th column="category">التصنيف</Th>
                <Th column="total">الإجمالي</Th>
                <Th column="paid">المدفوع</Th>
                <Th column="remaining">المتبقي</Th>
                <Th column="status">الحالة</Th>
                <Th column="due">الاستحقاق</Th>
                <Th column="actions">إجراءات</Th>
              </tr>
            </thead>

            <tbody>
              {items.map((item) => (
                <tr
                  key={item.id}
                  style={{ borderTop: '1px solid rgba(148,163,184,0.16)' }}
                >
                  <Td column="id" label="#">
                    #{item.id}
                  </Td>
                  <Td column="party" label="الجهة">
                    {item.party_name}
                  </Td>
                  <Td column="title" label="الالتزام">
                    <strong>{item.title}</strong>
                    {item.notes ? (
                      <div
                        style={{
                          color: isLight ? '#64748b' : '#94a3b8',
                          fontSize: '12px',
                          marginTop: '4px',
                        }}
                      >
                        {item.notes}
                      </div>
                    ) : null}
                  </Td>
                  <Td column="category" label="التصنيف">
                    {item.category || '—'}
                  </Td>
                  <Td column="total" label="الإجمالي">
                    {money(item.total_amount)}
                  </Td>
                  <Td column="paid" label="المدفوع">
                    {money(item.paid_amount)}
                  </Td>
                  <Td column="remaining" label="المتبقي">
                    <strong
                      style={{
                        color:
                          Number(item.remaining_amount) > 0
                            ? '#ef4444'
                            : '#16a34a',
                      }}
                    >
                      {money(item.remaining_amount)}
                    </strong>
                  </Td>
                  <Td column="status" label="الحالة">
                    <span
                      style={{
                        padding: '6px 10px',
                        borderRadius: '999px',
                        fontWeight: 900,
                        color:
                          item.status === 'paid'
                            ? '#16a34a'
                            : item.status === 'cancelled'
                              ? '#ef4444'
                              : '#2563eb',
                        background:
                          item.status === 'paid'
                            ? 'rgba(16,185,129,0.12)'
                            : item.status === 'cancelled'
                              ? 'rgba(239,68,68,0.12)'
                              : 'rgba(37,99,235,0.12)',
                      }}
                    >
                      {getStatusLabel(item.status)}
                    </span>
                  </Td>
                  <Td column="due" label="الاستحقاق">
                    {item.due_date || '—'}
                  </Td>
                  <Td column="actions" label="إجراءات">
                    <div
                      style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}
                    >
                      <button
                        type="button"
                        style={smallButtonStyle}
                        onClick={() => openStatement(item)}
                      >
                        كشف
                      </button>

                      {isAdmin && item.status !== 'cancelled' && (
                        <button
                          type="button"
                          style={{
                            ...smallButtonStyle,
                            background: 'rgba(245,158,11,0.12)',
                            borderColor: 'rgba(245,158,11,0.30)',
                            color: '#fbbf24',
                          }}
                          onClick={() => openEditLiability(item)}
                        >
                          تعديل
                        </button>
                      )}

                      {item.status === 'open' && (
                        <button
                          type="button"
                          style={successSmallButtonStyle}
                          onClick={() => {
                            setPaymentTarget(item);
                            setPaymentAmount(
                              String(item.remaining_amount || ''),
                            );
                            setPaymentMethod('store_cash');
                          }}
                        >
                          دفعة
                        </button>
                      )}

                      {isAdmin &&
                        item.status === 'open' &&
                        Number(item.paid_amount || 0) <= 0 && (
                          <button
                            type="button"
                            style={dangerSmallButtonStyle}
                            onClick={() => setCancelTarget(item)}
                          >
                            إلغاء
                          </button>
                        )}
                    </div>
                  </Td>
                </tr>
              ))}

              {!items.length && (
                <tr>
                  <td
                    colSpan={10}
                    style={{
                      padding: '28px',
                      textAlign: 'center',
                      color: '#94a3b8',
                    }}
                  >
                    لا توجد التزامات مسجلة
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          page={liabilityPage}
          totalItems={itemsTotal}
          loading={loading}
          onPageChange={(page) => {
            void loadData(page);
          }}
        />
      </section>

      {editTarget && (
        <div
          className="theme-modal-overlay liability-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card liability-responsive-dialog liability-edit-dialog"
            style={modalStyle}
          >
            <h3 style={{ margin: 0 }}>تعديل الالتزام</h3>

            <input
              value={editForm.party_name}
              onChange={(e) =>
                setEditForm((prev) => ({
                  ...prev,
                  party_name: e.target.value,
                }))
              }
              placeholder="اسم الشخص / الجهة"
              style={inputStyle}
            />

            <input
              value={editForm.title}
              onChange={(e) =>
                setEditForm((prev) => ({
                  ...prev,
                  title: e.target.value,
                }))
              }
              placeholder="عنوان الالتزام"
              style={inputStyle}
            />

            <input
              value={editForm.category}
              onChange={(e) =>
                setEditForm((prev) => ({
                  ...prev,
                  category: e.target.value,
                }))
              }
              placeholder="التصنيف"
              style={inputStyle}
            />

            <input
              type="number"
              min={0}
              value={editForm.total_amount}
              onChange={(e) =>
                setEditForm((prev) => ({
                  ...prev,
                  total_amount: e.target.value,
                }))
              }
              placeholder="إجمالي الالتزام"
              style={inputStyle}
            />

            <div
              style={{
                color: '#94a3b8',
                fontSize: '12px',
                lineHeight: 1.7,
              }}
            >
              المدفوع حاليًا: <strong>{money(editTarget.paid_amount)}</strong>
              {' — '}
              لا يمكن جعل الإجمالي أقل من المدفوع.
            </div>

            <input
              type="date"
              value={editForm.due_date}
              onChange={(e) =>
                setEditForm((prev) => ({
                  ...prev,
                  due_date: e.target.value,
                }))
              }
              style={inputStyle}
            />

            <input
              value={editForm.notes}
              onChange={(e) =>
                setEditForm((prev) => ({
                  ...prev,
                  notes: e.target.value,
                }))
              }
              placeholder="ملاحظات"
              style={inputStyle}
            />

            <input
              type="password"
              value={editPassword}
              onChange={(e) => setEditPassword(e.target.value)}
              placeholder="كلمة مرور المدير"
              style={inputStyle}
            />

            <div
              style={{
                display: 'flex',
                gap: '10px',
              }}
            >
              <button
                type="button"
                onClick={() => void confirmUpdateLiability()}
                disabled={updatingLiability}
                style={{
                  ...primaryButtonStyle,
                  flex: 1,
                  opacity: updatingLiability ? 0.6 : 1,
                }}
              >
                {updatingLiability ? 'جاري الحفظ...' : 'حفظ التعديل'}
              </button>

              <button
                type="button"
                onClick={closeEditLiability}
                disabled={updatingLiability}
                style={{
                  ...secondaryButtonStyle,
                  flex: 1,
                }}
              >
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}

      {paymentTarget && (
        <div
          className="theme-modal-overlay liability-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card liability-responsive-dialog liability-payment-dialog"
            style={modalStyle}
          >
            <h3 style={{ margin: 0 }}>تسجيل دفعة</h3>

            <p style={{ margin: '8px 0 0', color: '#94a3b8', lineHeight: 1.8 }}>
              {paymentTarget.title} — {paymentTarget.party_name}
              <br />
              المتبقي: {money(paymentTarget.remaining_amount)}
            </p>

            <input
              type="number"
              value={paymentAmount}
              onChange={(e) => {
                setPaymentAmount(e.target.value);
                setPaymentFeeDraft('');
              }}
              placeholder="مبلغ الدفعة"
              style={inputStyle}
            />

            <label style={labelStyle}>الحساب المالي</label>
            <select
              value={paymentMethod}
              onChange={(e) => {
                setPaymentMethod(e.target.value);
                setPaymentFeeDraft('');
              }}
              style={inputStyle}
            >
              {configuredPaymentOptions(
                CASH_ACCOUNT_OPTIONS,
                paymentMethodSettings,
                { retain: [paymentMethod] },
              ).map((option) => (
                <option
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                >
                  {option.label}
                </option>
              ))}
            </select>

            <SupplierTransferFeeField
              settings={paymentMethodSettings}
              method={paymentMethod}
              amount={paymentAmount}
              value={paymentFeeDraft}
              onChange={setPaymentFeeDraft}
              inputStyle={inputStyle}
              disabled={savingPayment}
              fractional
            />
            <input
              value={paymentNotes}
              onChange={(e) => setPaymentNotes(e.target.value)}
              placeholder="ملاحظات"
              style={inputStyle}
            />

            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                type="button"
                onClick={handleRecordPayment}
                disabled={savingPayment}
                style={{
                  ...primaryButtonStyle,
                  flex: 1,
                  opacity: savingPayment ? 0.6 : 1,
                }}
              >
                {savingPayment ? 'جاري الحفظ...' : 'حفظ الدفعة'}
              </button>

              <button
                type="button"
                onClick={() => setPaymentTarget(null)}
                style={{ ...secondaryButtonStyle, flex: 1 }}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {statementData && (
        <div
          className="theme-modal-overlay liability-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card liability-responsive-dialog liability-statement-dialog"
            style={{ ...modalStyle, width: '760px' }}
          >
            <button
              className="liability-statement-close"
              type="button"
              onClick={() => setStatementData(null)}
              style={closeButtonStyle}
            >
              ×
            </button>

            <h3 style={{ margin: 0 }}>كشف حساب الالتزام</h3>

            <div
              className="liability-statement-summary"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: '10px',
              }}
            >
              <SummaryCard
                title="الإجمالي"
                value={money(statementData.liability.total_amount)}
              />
              <SummaryCard
                title="المدفوع"
                value={money(statementData.liability.paid_amount)}
                success
              />
              <SummaryCard
                title="المتبقي"
                value={money(statementData.liability.remaining_amount)}
                danger
              />
            </div>

            <div style={{ display: 'grid', gap: '8px' }}>
              {statementPaymentsPageRows.map((payment) => (
                <div
                  className="liability-statement-payment"
                  key={payment.id}
                  style={{
                    padding: '12px',
                    borderRadius: '14px',
                    background: isLight ? '#f8fafc' : 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(148,163,184,0.14)',
                    display: 'grid',
                    gap: '6px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '10px',
                    }}
                  >
                    <strong
                      style={{
                        textDecoration: payment.cancelled_at
                          ? 'line-through'
                          : 'none',
                        opacity: payment.cancelled_at ? 0.55 : 1,
                      }}
                    >
                      {money(payment.amount)}
                    </strong>

                    {payment.cancelled_at && (
                      <span
                        style={{
                          color: '#f87171',
                          fontSize: '11px',
                          fontWeight: 900,
                        }}
                      >
                        {payment.replacement_payment_id
                          ? 'تم تعديلها'
                          : 'ملغاة'}
                      </span>
                    )}
                  </div>

                  <span
                    style={{
                      color: isLight ? '#64748b' : '#94a3b8',
                      fontWeight: 700,
                    }}
                  >
                    {getPaymentMethodLabel(payment.payment_method)} •{' '}
                    {formatDate(payment.created_at)} •{' '}
                    {payment.created_by_name || '—'}
                  </span>

                  <div className="liability-payment-time">
                    <span
                      className="invoice-operation-shift"
                      data-has-shift={Number(payment.shift_id || 0) > 0}
                    >
                      {payment.shift_id
                        ? 'شفت #' + payment.shift_id
                        : 'بدون شفت'}
                    </span>

                    <span>
                      يوم العمل:{' '}
                      <bdi>{formatLiabilityBusinessDate(payment)}</bdi>
                    </span>
                  </div>

                  {payment.transfer_fee && (
                    <span>
                      رسوم التحويل: {money(payment.transfer_fee.amount)}
                      {payment.transfer_fee.cancelled_at ? ' (مستردة)' : ''}
                    </span>
                  )}
                  {payment.notes ? <span>{payment.notes}</span> : null}

                  {payment.cancelled_at && payment.cancel_reason && (
                    <span
                      style={{
                        color: '#f87171',
                        fontSize: '11px',
                        fontWeight: 800,
                      }}
                    >
                      سبب الإلغاء: {payment.cancel_reason}
                    </span>
                  )}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '10px',
                      paddingTop: '6px',
                      borderTop: '1px solid rgba(148,163,184,0.12)',
                    }}
                  >
                    <span
                      style={{
                        color: '#94a3b8',
                        fontSize: '11px',
                        fontWeight: 900,
                      }}
                    >
                      إجراءات
                    </span>

                    {isAdmin && !payment.cancelled_at ? (
                      <div
                        style={{
                          display: 'flex',
                          gap: '7px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => openEditLiabilityPayment(payment)}
                          style={{
                            border: '1px solid rgba(245,158,11,0.30)',
                            background: 'rgba(245,158,11,0.08)',
                            color: '#fbbf24',
                            borderRadius: '8px',
                            height: '32px',
                            padding: '0 10px',
                            cursor: 'pointer',
                            fontWeight: 800,
                          }}
                        >
                          تعديل الدفعة
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setCancelPaymentTarget(payment);
                            setRefundPaymentFee(false);

                            setCancelPaymentReason('إلغاء دفعة التزام');

                            setCancelPaymentPassword('');
                          }}
                          style={{
                            border: '1px solid rgba(239,68,68,0.30)',
                            background: 'rgba(239,68,68,0.08)',
                            color: '#fca5a5',
                            borderRadius: '8px',
                            height: '32px',
                            padding: '0 10px',
                            cursor: 'pointer',
                            fontWeight: 800,
                          }}
                        >
                          إلغاء الدفعة
                        </button>
                      </div>
                    ) : (
                      <span
                        style={{
                          color: '#64748b',
                        }}
                      >
                        —
                      </span>
                    )}
                  </div>
                </div>
              ))}

              {!statementPaymentsTotal && (
                <div
                  style={{
                    color: '#94a3b8',
                    textAlign: 'center',
                    padding: '24px',
                  }}
                >
                  لا توجد دفعات مسجلة
                </div>
              )}

              <PaginationBar
                page={liabilityStatementPage}
                totalItems={statementPaymentsTotal}
                pageSize={LIABILITY_STATEMENT_PAGE_SIZE}
                onPageChange={setLiabilityStatementPage}
              />
            </div>
          </div>
        </div>
      )}

      {cancelTarget && (
        <div
          className="theme-modal-overlay liability-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card liability-responsive-dialog liability-cancel-dialog"
            style={modalStyle}
          >
            <h3 style={{ margin: 0, color: '#ef4444' }}>
              تأكيد إلغاء الالتزام
            </h3>

            <p style={{ margin: 0, color: '#94a3b8', lineHeight: 1.8 }}>
              هل تريد إلغاء الالتزام: <strong>{cancelTarget.title}</strong>؟
            </p>

            <div
              className="theme-danger-panel"
              style={{
                padding: '12px',
                borderRadius: '12px',
                background: 'rgba(239,68,68,0.10)',
                border: '1px solid rgba(239,68,68,0.25)',
                color: '#fca5a5',
                lineHeight: 1.8,
              }}
            >
              الإلغاء مسموح فقط للالتزامات التي لا تحتوي على دفعات.
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                type="button"
                onClick={confirmCancel}
                style={{ ...dangerSmallButtonStyle, flex: 1 }}
              >
                تأكيد الإلغاء
              </button>

              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                style={{ ...secondaryButtonStyle, flex: 1 }}
              >
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}

      {editPaymentTarget && (
        <div
          className="theme-modal-overlay liability-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card liability-responsive-dialog liability-payment-edit-dialog"
            style={modalStyle}
          >
            <h3 style={{ margin: 0 }}>تعديل دفعة الالتزام</h3>

            <p
              style={{
                margin: 0,
                color: '#94a3b8',
                lineHeight: 1.8,
              }}
            >
              القيمة الحالية: {money(editPaymentTarget.amount)}
            </p>

            <label style={labelStyle}>المبلغ الصحيح</label>

            <input
              type="number"
              min={0}
              value={editPaymentAmount}
              onChange={(e) => {
                setEditPaymentAmount(e.target.value);
                setEditPaymentFeeDraft('');
              }}
              style={inputStyle}
            />

            <label style={labelStyle}>الحساب المالي</label>

            <select
              value={editPaymentMethod}
              onChange={(e) => {
                setEditPaymentMethod(e.target.value);
                setEditPaymentFeeDraft('');
              }}
              style={inputStyle}
            >
              {configuredPaymentOptions(
                CASH_ACCOUNT_OPTIONS,
                paymentMethodSettings,
                { current: [editPaymentTarget.payment_method] },
              ).map((option) => (
                <option
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                >
                  {option.label}
                </option>
              ))}
            </select>

            <SupplierTransferFeeField
              settings={paymentMethodSettings}
              method={editPaymentMethod}
              amount={editPaymentAmount}
              value={editPaymentFeeDraft}
              onChange={setEditPaymentFeeDraft}
              inputStyle={inputStyle}
              disabled={updatingPayment}
              fractional
            />

            <label style={labelStyle}>ملاحظات</label>

            <input
              value={editPaymentNotes}
              onChange={(e) => setEditPaymentNotes(e.target.value)}
              placeholder="ملاحظات الدفعة"
              style={inputStyle}
            />

            <label style={labelStyle}>كلمة مرور المدير</label>

            <input
              type="password"
              value={editPaymentPassword}
              onChange={(e) => setEditPaymentPassword(e.target.value)}
              placeholder="كلمة مرور المدير"
              style={inputStyle}
            />

            <div
              style={{
                display: 'flex',
                gap: '10px',
              }}
            >
              <button
                type="button"
                onClick={() => void confirmUpdateLiabilityPayment()}
                disabled={updatingPayment}
                style={{
                  ...primaryButtonStyle,
                  flex: 1,
                  opacity: updatingPayment ? 0.6 : 1,
                }}
              >
                {updatingPayment ? 'جاري الحفظ...' : 'حفظ التعديل'}
              </button>

              <button
                type="button"
                onClick={closeEditLiabilityPayment}
                disabled={updatingPayment}
                style={{
                  ...secondaryButtonStyle,
                  flex: 1,
                }}
              >
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}

      <FinancialCancelModal
        open={Boolean(cancelPaymentTarget)}
        title="إلغاء دفعة التزام"
        description={
          cancelPaymentTarget
            ? `قيمة الدفعة: ${money(cancelPaymentTarget.amount)}`
            : ''
        }
        reason={cancelPaymentReason}
        password={cancelPaymentPassword}
        loading={cancellingPayment}
        onReasonChange={setCancelPaymentReason}
        onPasswordChange={setCancelPaymentPassword}
        onClose={() => {
          if (cancellingPayment) return;

          setCancelPaymentTarget(null);
          setCancelPaymentReason('');
          setCancelPaymentPassword('');
        }}
        onConfirm={() => void confirmCancelLiabilityPayment()}
      >
        <TransferFeeRefundQuestion
          fee={cancelPaymentTarget?.transfer_fee}
          value={refundPaymentFee}
          onChange={setRefundPaymentFee}
          disabled={cancellingPayment}
        />
      </FinancialCancelModal>
    </div>
  );
}

function SummaryCard({
  title,
  value,
  danger,
  success,
}: {
  title: string;
  value: string;
  danger?: boolean;
  success?: boolean;
}) {
  return (
    <div
      className="liability-metric-card"
      style={{
        padding: '12px',
        borderRadius: '16px',
        background: 'rgba(255,255,255,0.05)',
        border: '1px solid rgba(148,163,184,0.14)',
        display: 'grid',
        gap: '8px',
      }}
    >
      <span style={{ color: '#94a3b8', fontWeight: 800 }}>{title}</span>
      <strong
        style={{
          fontSize: '18px',
          color: danger ? '#ef4444' : success ? '#16a34a' : 'inherit',
        }}
      >
        {value}
      </strong>
    </div>
  );
}

function Th({
  children,
  column,
}: {
  children: React.ReactNode;
  column: string;
}) {
  return (
    <th
      data-column={column}
      style={{
        padding: '12px',
        textAlign: 'right',
        color: '#94a3b8',
        fontWeight: 900,
      }}
    >
      {children}
    </th>
  );
}

function Td({
  children,
  column,
  label,
}: {
  children: React.ReactNode;
  column: string;
  label: string;
}) {
  return (
    <td
      data-column={column}
      data-label={label}
      style={{ padding: '12px', verticalAlign: 'middle', fontWeight: 700 }}
    >
      {children}
    </td>
  );
}

const inputStyle: React.CSSProperties = {
  height: '44px',
  borderRadius: '12px',
  border: '1px solid rgba(148,163,184,0.20)',
  background: 'rgba(255,255,255,0.04)',
  color: 'inherit',
  padding: '0 12px',
  outline: 'none',
  fontWeight: 700,
};

const primaryButtonStyle: React.CSSProperties = {
  border: 'none',
  borderRadius: '12px',
  padding: '12px 18px',
  background: 'linear-gradient(135deg, #2563eb, #7c3aed)',
  color: '#fff',
  fontWeight: 900,
  cursor: 'pointer',
};

const secondaryButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(148,163,184,0.20)',
  borderRadius: '12px',
  padding: '12px 18px',
  background: 'rgba(255,255,255,0.05)',
  color: 'inherit',
  fontWeight: 900,
  cursor: 'pointer',
};

const smallButtonStyle: React.CSSProperties = {
  ...secondaryButtonStyle,
  padding: '8px 12px',
};

const successSmallButtonStyle: React.CSSProperties = {
  ...smallButtonStyle,
  background: 'rgba(16,185,129,0.12)',
  borderColor: 'rgba(16,185,129,0.30)',
  color: '#34d399',
};

const dangerSmallButtonStyle: React.CSSProperties = {
  ...smallButtonStyle,
  background: 'rgba(239,68,68,0.12)',
  borderColor: 'rgba(239,68,68,0.30)',
  color: '#f87171',
};

const modalOverlayStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 9999,
  background: 'rgba(0,0,0,0.55)',
  display: 'grid',
  placeItems: 'center',
  padding: '20px',
};

const modalStyle: React.CSSProperties = {
  width: '460px',
  maxWidth: '96vw',
  maxHeight: '88vh',
  overflow: 'auto',
  background: '#111827',
  border: '1px solid rgba(255,255,255,0.08)',
  borderRadius: '18px',
  padding: '20px',
  display: 'grid',
  gap: '14px',
  boxShadow: '0 28px 80px rgba(0,0,0,0.35)',
};

const closeButtonStyle: React.CSSProperties = {
  width: '34px',
  height: '34px',
  borderRadius: '999px',
  border: 'none',
  background: 'rgba(148,163,184,0.12)',
  color: 'inherit',
  cursor: 'pointer',
  fontWeight: 900,
};

const labelStyle: CSSProperties = {
  color: '#cbd5e1',
  fontWeight: 800,
};
