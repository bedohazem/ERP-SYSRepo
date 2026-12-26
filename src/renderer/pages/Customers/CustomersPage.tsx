import { useFinancialAccountOptions } from '../../utils/use-payment-method-settings';
import { usePaymentMethodSettings } from '../../utils/use-payment-method-settings';
import { configuredPaymentOptions } from '../../../shared/payment-method-settings';
import { formatStoreExecutionTime } from '../../utils/store-time-display';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuthStore } from '../../store/auth.store';
import { getPaymentMethodLabel } from '../../utils/payment-method';
import { hasUserPermission } from '../../utils/permissions';
import CustomerRefundFeeField from '../../components/CustomerRefundFeeField';
import PaginationBar, {
  SYSTEM_PAGE_SIZE,
} from '../../components/PaginationBar';
import { formatMoney } from '../../../shared/money';
import { canUseRecordAction } from '../../utils/action-visibility';
import { useOpenShiftId } from '../../utils/use-open-shift-id';

type CustomerRow = {
  id: number;
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  notes?: string | null;

  points_balance: number;

  total_spent: number;

  balance: number;

  credit_limit: number | null;
  credit_days: number | null;
  sales_count?: number;

  last_sale_at?: string | null;
};

const emptyForm = {
  name: '',
  phone: '',
  email: '',
  address: '',
  notes: '',
  credit_limit: '',
  credit_days: '',
};

const CUSTOMER_HISTORY_PAGE_SIZE = 10;
const CUSTOMER_STATEMENT_PAGE_SIZE = 20;

function getErrorMessage(error: unknown, fallback: string) {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';

  const match = raw.match(/Error invoking remote method '[^']+': Error: (.*)$/);

  return match?.[1] || raw || fallback;
}

function isErrorMessage(text: string) {
  return /خطأ|تعذر|فشل|لم يتم|لا يمكن|غير صحيح|مطلوب/.test(text);
}

export default function CustomersPage() {
  const {
    CUSTOMER_PAYMENT_METHOD_OPTIONS,
    ADMIN_CUSTOMER_PAYMENT_METHOD_OPTIONS,
  } = useFinancialAccountOptions();

  const paymentMethodSettings = usePaymentMethodSettings();
  const currentUser = useAuthStore((s) => s.user);
  const openShiftId = useOpenShiftId();
  const isAdmin = currentUser?.role === 'admin';
  const canManageCustomers = hasUserPermission(currentUser, 'customers.manage');

  const canManageCustomerPayments = hasUserPermission(
    currentUser,
    'customers.payments',
  );
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [customersTotal, setCustomersTotal] = useState(0);

  const [customerPage, setCustomerPage] = useState(1);

  const [debtSummary, setDebtSummary] = useState<{
    totalDebt: number;

    debtorsCount: number;

    topDebtor: {
      id: number;
      name: string;
      balance: number;
    } | null;

    aging: {
      days_0_30: number;

      days_31_60: number;

      days_61_90: number;

      days_90_plus: number;

      total: number;
    };
  }>({
    totalDebt: 0,

    debtorsCount: 0,

    topDebtor: null,

    aging: {
      days_0_30: 0,

      days_31_60: 0,

      days_61_90: 0,

      days_90_plus: 0,

      total: 0,
    },
  });

  const [dueSummary, setDueSummary] = useState({
    overdue: 0,

    due_today: 0,

    due_soon: 0,

    without_due_date: 0,

    total_open: 0,
  });
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const customersRequestIdRef = useRef(0);
  const [showDebtorsOnly, setShowDebtorsOnly] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [selectedCustomer, setSelectedCustomer] = useState<any>(null);
  const [pointsAdjust, setPointsAdjust] = useState('');
  const [pointsNotes, setPointsNotes] = useState('');
  const [message, setMessage] = useState('');

  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [savingCustomer, setSavingCustomer] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [historySalesPage, setHistorySalesPage] = useState(1);

  const [historyLoyaltyPage, setHistoryLoyaltyPage] = useState(1);

  const [statementPage, setStatementPage] = useState(1);

  const [statementData, setStatementData] = useState<any | null>(null);
  const [statementLoading, setStatementLoading] = useState(false);

  const [paymentCustomer, setPaymentCustomer] = useState<CustomerRow | null>(
    null,
  );
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [paymentNotes, setPaymentNotes] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);

  const [paymentAction, setPaymentAction] = useState<{
    mode: 'edit' | 'cancel';
    entry: any;
  } | null>(null);

  const [paymentActionAmount, setPaymentActionAmount] = useState('');
  const [paymentActionMethod, setPaymentActionMethod] = useState('cash');
  const [paymentActionNotes, setPaymentActionNotes] = useState('');
  const [paymentActionReason, setPaymentActionReason] = useState('');
  // '0' = مفيش رسوم، وده الافتراضي لأن الإلغاء غالبًا تسجيل بالغلط.
  const [paymentActionFee, setPaymentActionFee] = useState('0');
  const [paymentActionPassword, setPaymentActionPassword] = useState('');

  const [paymentActionAdminUsername, setPaymentActionAdminUsername] =
    useState('');

  const [paymentActionRequirePassword, setPaymentActionRequirePassword] =
    useState(false);
  const [savingPaymentAction, setSavingPaymentAction] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CustomerRow | null>(null);
  const [deletingCustomer, setDeletingCustomer] = useState(false);

  const editingCustomer = useMemo(
    () => customers.find((c) => c.id === editingId),
    [customers, editingId],
  );

  async function loadCustomers(
    page = customerPage,
    searchValue = debouncedQuery,
    debtorsOnly = showDebtorsOnly,
  ) {
    const requestId = ++customersRequestIdRef.current;
    setLoadingCustomers(true);

    try {
      const safePage = Math.max(1, Number(page || 1));

      const result = await window.api.listCustomers({
        search: searchValue.trim() || undefined,

        debtors_only: debtorsOnly,
        include_summary: false,
        limit: SYSTEM_PAGE_SIZE,

        offset: (safePage - 1) * SYSTEM_PAGE_SIZE,
      });

      if (requestId !== customersRequestIdRef.current) {
        return;
      }

      const total = Number(result.total || 0);

      const totalPages = Math.max(1, Math.ceil(total / SYSTEM_PAGE_SIZE));

      if (safePage > totalPages) {
        setCustomerPage(totalPages);

        await loadCustomers(totalPages, searchValue, debtorsOnly);

        return;
      }

      const normalizedRows = Array.isArray(result.rows)
        ? result.rows.map((customer: any) => ({
            id: Number(customer.id),
            name: customer.name || '',
            phone: customer.phone || null,
            email: customer.email || null,
            address: customer.address || null,
            notes: customer.notes || null,

            points_balance: Number(customer.points_balance || 0),

            total_spent: Number(customer.total_spent || 0),

            balance: Number(customer.balance || 0),
            credit_limit:
              customer.credit_limit == null
                ? null
                : Number(customer.credit_limit),
            credit_days:
              customer.credit_days == null
                ? null
                : Number(customer.credit_days),
            sales_count: Number(customer.sales_count || 0),

            last_sale_at: customer.last_sale_at || null,
          }))
        : [];

      setCustomers(normalizedRows);
      setCustomersTotal(total);
      setCustomerPage(safePage);
    } catch (error) {
      if (requestId !== customersRequestIdRef.current) {
        return;
      }

      console.error('Failed to load customers:', error);

      setMessage('حدث خطأ أثناء تحميل العملاء');

      setCustomers([]);
      setCustomersTotal(0);
    } finally {
      if (requestId === customersRequestIdRef.current) {
        setLoadingCustomers(false);
      }
    }
  }

  async function loadCustomerSummary() {
    try {
      const result = await window.api.listCustomers({
        limit: 1,
        offset: 0,
        include_summary: true,
      });

      if (!result.summary) {
        return;
      }

      setDebtSummary({
        totalDebt: Number(result.summary.total_debt || 0),

        debtorsCount: Number(result.summary.debtors_count || 0),

        topDebtor: result.summary.top_debtor || null,

        aging: {
          days_0_30: Number(result.summary.aging?.days_0_30 || 0),
          days_31_60: Number(result.summary.aging?.days_31_60 || 0),
          days_61_90: Number(result.summary.aging?.days_61_90 || 0),
          days_90_plus: Number(result.summary.aging?.days_90_plus || 0),
          total: Number(result.summary.aging?.total || 0),
        },
      });

      setDueSummary({
        overdue: Number(result.summary.due?.overdue || 0),
        due_today: Number(result.summary.due?.due_today || 0),
        due_soon: Number(result.summary.due?.due_soon || 0),
        without_due_date: Number(result.summary.due?.without_due_date || 0),
        total_open: Number(result.summary.due?.total_open || 0),
      });
    } catch (error) {
      console.error('Failed to load customer summary:', error);
    }
  }

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 150);

    return () => {
      window.clearTimeout(handle);
    };
  }, [query]);

  useEffect(() => {
    setCustomerPage(1);
    void loadCustomers(1, debouncedQuery, showDebtorsOnly);
  }, [debouncedQuery, showDebtorsOnly]);

  useEffect(() => {
    void loadCustomerSummary();
  }, []);

  useEffect(() => {
    if (!message) return;

    const timer = window.setTimeout(
      () => {
        setMessage('');
      },

      isErrorMessage(message) ? 4500 : 1800,
    );

    return () => window.clearTimeout(timer);
  }, [message]);

  function startCreate() {
    setEditingId(null);
    setForm(emptyForm);
  }

  function startEdit(customer: CustomerRow) {
    setEditingId(customer.id);
    setForm({
      name: customer.name || '',

      phone: customer.phone || '',

      email: customer.email || '',

      address: customer.address || '',

      notes: customer.notes || '',

      credit_limit:
        customer.credit_limit == null ? '' : String(customer.credit_limit),
      credit_days:
        customer.credit_days == null ? '' : String(customer.credit_days),
    });
  }

  async function saveCustomer() {
    if (savingCustomer) return;

    if (!form.name.trim()) {
      setMessage('اسم العميل مطلوب');
      return;
    }

    const creditLimit =
      form.credit_limit.trim() === '' ? null : Number(form.credit_limit);

    if (
      creditLimit !== null &&
      (!Number.isFinite(creditLimit) || creditLimit < 0)
    ) {
      setMessage('الحد الائتماني يجب أن يكون صفر أو رقمًا موجبًا');

      return;
    }

    const creditDays =
      form.credit_days.trim() === '' ? null : Number(form.credit_days);

    if (
      creditDays !== null &&
      (!Number.isInteger(creditDays) || creditDays < 0)
    ) {
      setMessage('مدة الائتمان يجب أن تكون صفر أو عدد أيام صحيح موجب');

      return;
    }

    setSavingCustomer(true);

    try {
      if (editingId) {
        await window.api.updateCustomer({
          id: editingId,

          name: form.name,

          phone: form.phone,

          email: form.email,

          address: form.address,

          notes: form.notes,

          credit_limit: creditLimit,
          credit_days: creditDays,
        });
        setMessage('تم تعديل العميل');
      } else {
        await window.api.createCustomer({
          name: form.name,

          phone: form.phone,

          email: form.email,

          address: form.address,

          notes: form.notes,

          credit_limit: creditLimit,
          credit_days: creditDays,
        });
        setMessage('تم إضافة العميل');
      }

      setForm(emptyForm);
      setEditingId(null);
      await Promise.all([loadCustomers(customerPage), loadCustomerSummary()]);
    } catch (error) {
      console.error('Failed to save customer:', error);

      setMessage(getErrorMessage(error, 'حدث خطأ أثناء حفظ العميل'));
    } finally {
      setSavingCustomer(false);
    }
  }

  function requestDeleteCustomer(customer: CustomerRow) {
    setDeleteTarget(customer);
  }

  async function confirmDeleteCustomer() {
    if (!deleteTarget || deletingCustomer) return;

    const deletedId = deleteTarget.id;

    setDeletingCustomer(true);

    try {
      await window.api.deleteCustomer(deletedId);

      if (selectedCustomer?.customer?.id === deletedId) {
        setSelectedCustomer(null);
        setPointsAdjust('');
        setPointsNotes('');
      }

      if (statementData?.customer?.id === deletedId) {
        setStatementData(null);
      }

      if (paymentCustomer?.id === deletedId) {
        setPaymentCustomer(null);
        setPaymentAmount('');
        setPaymentNotes('');
      }

      if (editingId === deletedId) {
        setEditingId(null);
        setForm(emptyForm);
      }

      setDeleteTarget(null);
      setMessage('تم حذف العميل');
      await Promise.all([loadCustomers(customerPage), loadCustomerSummary()]);
    } catch (error: any) {
      console.error('Failed to delete customer:', error);

      setMessage(error?.message || 'حدث خطأ أثناء حذف العميل');
    } finally {
      setDeletingCustomer(false);
    }
  }

  function cancelDeleteCustomer() {
    if (deletingCustomer) return;
    setDeleteTarget(null);
  }

  async function openHistory(customerId: number) {
    setHistoryLoading(true);

    try {
      const data = await window.api.getCustomerHistory(customerId);

      setSelectedCustomer({
        customer: data?.customer ?? null,
        sales: Array.isArray(data?.sales) ? data.sales : [],
        loyalty: Array.isArray(data?.loyalty) ? data.loyalty : [],
      });

      setPointsAdjust('');
      setPointsNotes('');
    } catch (error) {
      console.error('Failed to load customer history:', error);
      setMessage('حدث خطأ أثناء تحميل هيستوري العميل');
    } finally {
      setHistoryLoading(false);
      setHistorySalesPage(1);
      setHistoryLoyaltyPage(1);
    }
  }

  async function savePointsAdjust() {
    if (!selectedCustomer?.customer?.id) return;

    const points = Number(pointsAdjust);

    if (!Number.isFinite(points) || points === 0) {
      setMessage('اكتب عدد نقاط صحيح، مثال: 10 أو -5');
      return;
    }

    try {
      await window.api.adjustCustomerPoints({
        customer_id: selectedCustomer.customer.id,
        points,
        notes: pointsNotes.trim() || null,
      });

      await openHistory(selectedCustomer.customer.id);
      await Promise.all([loadCustomers(customerPage), loadCustomerSummary()]);
      setMessage('تم تعديل النقاط');
    } catch (error) {
      console.error('Failed to adjust points:', error);

      setMessage(getErrorMessage(error, 'حدث خطأ أثناء تعديل النقاط'));
    }
  }

  async function openStatement(customer: CustomerRow) {
    setStatementLoading(true);
    setStatementPage(1);

    try {
      const data = await window.api.getCustomerStatement(customer.id);

      setStatementData(data);
    } catch (error) {
      console.error('Failed to load customer statement:', error);

      setMessage('حدث خطأ أثناء تحميل كشف الحساب');
    } finally {
      setStatementLoading(false);
    }
  }

  function openCustomerPayment(customer: CustomerRow) {
    setPaymentCustomer(customer);
    setPaymentAmount(String(Number(customer.balance || 0)));
    setPaymentMethod('cash');
    setPaymentNotes('');
  }

  async function saveCustomerPayment() {
    if (!paymentCustomer || savingPayment) return;

    const amount = Number(paymentAmount || 0);

    if (!Number.isFinite(amount) || amount <= 0) {
      setMessage('اكتب مبلغ صحيح');
      return;
    }

    setSavingPayment(true);

    try {
      const result = await window.api.recordCustomerPayment({
        customer_id: paymentCustomer.id,
        amount,
        payment_method: paymentMethod,
        notes: paymentNotes.trim() || null,
      });

      setMessage(`تم تسجيل دفعة ${money(result.paid_amount)}`);

      setPaymentCustomer(null);
      setPaymentAmount('');
      setPaymentNotes('');

      await Promise.all([loadCustomers(customerPage), loadCustomerSummary()]);

      if (statementData?.customer?.id === paymentCustomer.id) {
        const data = await window.api.getCustomerStatement(paymentCustomer.id);
        setStatementData(data);
      }
    } catch (error) {
      console.error('Failed to save customer payment:', error);

      setMessage(
        getErrorMessage(
          error,
          'حدث خطأ أثناء تسجيل الدفعة. لم يتم تطبيق أي تغييرات.',
        ),
      );
    } finally {
      setSavingPayment(false);
    }
  }

  function canManageStatementPayment(entry: any) {
    if (!canManageCustomerPayments) {
      return false;
    }

    if (!entry?.batch_id) {
      return false;
    }

    if (
      entry.cancelled_at ||
      entry.replacement_batch_id ||
      !entry.is_latest_mutable_batch
    ) {
      return false;
    }

    return canUseRecordAction({
      user: currentUser,
      recordOwnerId: entry.batch_created_by,
      recordShiftId: entry.batch_shift_id,
      openShiftId,
    });
  }

  function openPaymentEdit(entry: any) {
    if (!canManageStatementPayment(entry)) {
      return;
    }

    setPaymentAction({
      mode: 'edit',
      entry,
    });

    setPaymentActionAmount(String(Number(entry.credit || 0)));

    setPaymentActionMethod(String(entry.payment_method || 'cash'));

    setPaymentActionNotes(String(entry.notes || ''));

    setPaymentActionReason('');
    setPaymentActionPassword('');
    setPaymentActionAdminUsername('');

    setPaymentActionRequirePassword(Boolean(entry.requires_admin_password));
  }

  function openPaymentCancel(entry: any) {
    if (!canManageStatementPayment(entry)) {
      return;
    }

    setPaymentAction({
      mode: 'cancel',
      entry,
    });

    setPaymentActionAmount('');
    setPaymentActionMethod('cash');
    setPaymentActionNotes('');
    setPaymentActionReason('');
    setPaymentActionFee('0');
    setPaymentActionPassword('');
    setPaymentActionAdminUsername('');

    setPaymentActionRequirePassword(Boolean(entry.requires_admin_password));
  }

  function closePaymentAction() {
    if (savingPaymentAction) {
      return;
    }

    setPaymentAction(null);
    setPaymentActionAmount('');
    setPaymentActionMethod('cash');
    setPaymentActionNotes('');
    setPaymentActionReason('');
    setPaymentActionPassword('');
    setPaymentActionAdminUsername('');
    setPaymentActionRequirePassword(false);
  }

  async function savePaymentAction() {
    if (!paymentAction || savingPaymentAction) {
      return;
    }

    const batchId = Number(paymentAction.entry?.batch_id || 0);

    if (!batchId) {
      setMessage('رقم دفعة العميل غير صحيح');
      return;
    }

    if (paymentAction.mode === 'edit') {
      const amount = Number(paymentActionAmount || 0);

      if (!Number.isFinite(amount) || amount <= 0) {
        setMessage('اكتب مبلغ دفعة صحيح');
        return;
      }
    } else if (!paymentActionReason.trim()) {
      setMessage('سبب الإلغاء مطلوب');
      return;
    }

    if (
      paymentActionRequirePassword &&
      !isAdmin &&
      !paymentActionAdminUsername.trim()
    ) {
      setMessage('اسم مستخدم المدير مطلوب');

      return;
    }

    if (paymentActionRequirePassword && !paymentActionPassword.trim()) {
      setMessage('كلمة مرور المدير مطلوبة');

      return;
    }

    setSavingPaymentAction(true);

    try {
      const result =
        paymentAction.mode === 'edit'
          ? await window.api.updateCustomerPayment({
              batch_id: batchId,

              amount: Number(paymentActionAmount),

              payment_method: paymentActionMethod,

              notes: paymentActionNotes.trim() || null,
              admin_username:
                paymentActionRequirePassword && !isAdmin
                  ? paymentActionAdminUsername
                  : undefined,

              admin_password: paymentActionRequirePassword
                ? paymentActionPassword
                : undefined,
            })
          : await window.api.cancelCustomerPayment({
              batch_id: batchId,

              reason: paymentActionReason.trim(),
              charge_transfer_fee: paymentActionFee !== '0',
              admin_username:
                paymentActionRequirePassword && !isAdmin
                  ? paymentActionAdminUsername
                  : undefined,

              admin_password: paymentActionRequirePassword
                ? paymentActionPassword
                : undefined,
            });

      if (!result.success) {
        const errorMessage =
          result.message ||
          (paymentAction.mode === 'edit'
            ? 'تعذر تعديل دفعة العميل'
            : 'تعذر إلغاء دفعة العميل');

        if (errorMessage.includes('المدير')) {
          setPaymentActionRequirePassword(true);
        }

        setMessage(errorMessage);
        return;
      }

      const customerId = Number(statementData?.customer?.id || 0);

      setPaymentAction(null);
      setPaymentActionAmount('');
      setPaymentActionNotes('');
      setPaymentActionReason('');
      setPaymentActionPassword('');
      setPaymentActionAdminUsername('');
      setPaymentActionRequirePassword(false);

      await Promise.all([loadCustomers(customerPage), loadCustomerSummary()]);

      if (customerId) {
        const data = await window.api.getCustomerStatement(customerId);

        setStatementData(data);
      }

      setMessage(
        paymentAction.mode === 'edit'
          ? 'تم تعديل دفعة العميل'
          : 'تم إلغاء دفعة العميل',
      );
    } catch (error) {
      console.error('Failed to process customer payment:', error);

      setMessage(
        getErrorMessage(
          error,

          paymentAction.mode === 'edit'
            ? 'حدث خطأ أثناء تعديل الدفعة. لم يتم تطبيق أي تغييرات.'
            : 'حدث خطأ أثناء إلغاء الدفعة. لم يتم تطبيق أي تغييرات.',
        ),
      );
    } finally {
      setSavingPaymentAction(false);
    }
  }

  function money(value: unknown) {
    return formatMoney(value);
  }

  function InfoCard({ title, value }: { title: string; value: string }) {
    return (
      <div
        className="customer-info-card"
        style={{
          padding: '14px',
          borderRadius: '14px',
          background: 'rgba(255,255,255,0.04)',
          border: '1px solid rgba(255,255,255,0.08)',
          display: 'grid',
          gap: '8px',
        }}
      >
        <span style={{ color: '#94a3b8', fontWeight: 800 }}>{title}</span>
        <strong style={{ color: '#fff', fontSize: '18px' }}>{value}</strong>
      </div>
    );
  }

  function MiniDebtCard({ title, value }: { title: string; value: string }) {
    return (
      <div
        className="customer-debt-card"
        style={{
          padding: '10px 12px',
          borderRadius: '12px',
          background: 'rgba(255,255,255,0.04)',
          border: '1px solid rgba(255,255,255,0.08)',
          display: 'grid',
          gap: '5px',
          minHeight: '54px',
        }}
      >
        <span style={{ color: '#94a3b8', fontWeight: 900, fontSize: '12px' }}>
          {title}
        </span>

        <strong
          style={{
            color: '#fff',
            fontSize: '14px',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
          title={value}
        >
          {value}
        </strong>
      </div>
    );
  }

  function formatDate(value?: string | null) {
    return formatStoreExecutionTime(value);
  }

  function formatDateOnly(value?: string | null) {
    const raw = String(value || '').trim();

    if (!raw) {
      return '—';
    }

    const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);

    if (!match) {
      return raw;
    }

    return `${match[3]}/${match[2]}/${match[1]}`;
  }

  return (
    <div
      className="customers-responsive-page"
      data-manage={canManageCustomers}
      style={{
        display: 'grid',
        gap: '18px',
        height: '100%',
        minHeight: 0,
        overflow: 'hidden',
        gridTemplateRows: 'auto auto minmax(0, 1fr)',
      }}
    >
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
            background: isErrorMessage(message)
              ? 'rgba(239,68,68,0.95)'
              : 'rgba(16,185,129,0.95)',
            color: '#fff',
            fontWeight: 900,
            boxShadow: '0 18px 40px rgba(0,0,0,0.35)',
            pointerEvents: 'none',
          }}
        >
          {message}
        </div>
      )}

      <div
        className="glass-card customer-filter-card"
        style={{
          padding: '16px',
          borderRadius: '18px',
          overflow: 'visible',
          maxWidth: '100%',
          boxSizing: 'border-box',
          display: 'grid',
          gap: '12px',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
            direction: 'rtl',
          }}
        >
          <div>
            <h2 style={{ margin: 0, textAlign: 'right' }}>إدارة العملاء</h2>
            <p style={{ margin: '6px 0 0', color: '#94a3b8', fontWeight: 800 }}>
              بحث سريع ومتابعة مديونيات العملاء
            </p>
          </div>
        </div>

        <div
          className="customer-filter-layout"
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) auto',
            gap: '12px',
            alignItems: 'stretch',
            direction: 'rtl',
          }}
        >
          <input
            placeholder="بحث بالاسم / الهاتف / الإيميل"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={inputStyle}
          />

          <button
            type="button"
            onClick={() => setShowDebtorsOnly((value) => !value)}
            style={{
              ...(showDebtorsOnly
                ? primaryButtonStyle
                : secondaryOutlineButtonStyle),
              minWidth: '135px',
            }}
          >
            {showDebtorsOnly ? 'عرض الكل' : 'المديونين فقط'}
          </button>

          <div
            className="customer-debt-summary"
            style={{
              display: 'grid',
              gridTemplateColumns:
                'repeat(auto-fit, minmax(min(100%, 145px), 1fr))',
              gap: '8px',
            }}
          >
            <MiniDebtCard
              title="إجمالي المديونية"
              value={money(debtSummary.totalDebt)}
            />

            <MiniDebtCard
              title="عدد المديونين"
              value={String(debtSummary.debtorsCount)}
            />

            <MiniDebtCard
              title="أكبر مديونية"
              value={
                debtSummary.topDebtor
                  ? `${debtSummary.topDebtor.name} - ${money(debtSummary.topDebtor.balance)}`
                  : 'لا يوجد'
              }
            />

            <MiniDebtCard
              title="حديثة 0 - 30 يوم"
              value={money(debtSummary.aging.days_0_30)}
            />

            <MiniDebtCard
              title="31 - 60 يوم"
              value={money(debtSummary.aging.days_31_60)}
            />

            <MiniDebtCard
              title="61 - 90 يوم"
              value={money(debtSummary.aging.days_61_90)}
            />

            <MiniDebtCard
              title="أكثر من 90 يوم"
              value={money(debtSummary.aging.days_90_plus)}
            />

            <MiniDebtCard title="متأخر" value={money(dueSummary.overdue)} />

            <MiniDebtCard
              title="مستحق اليوم"
              value={money(dueSummary.due_today)}
            />

            <MiniDebtCard
              title="خلال 7 أيام"
              value={money(dueSummary.due_soon)}
            />

            <MiniDebtCard
              title="بدون موعد استحقاق"
              value={money(dueSummary.without_due_date)}
            />
          </div>
        </div>
      </div>

      <div
        className="glass-card customer-form-card"
        style={{
          padding: '18px',
          borderRadius: '18px',
          display: canManageCustomers ? 'grid' : 'none',
          gap: '12px',
          overflow: 'visible',
        }}
      >
        <h3 style={{ margin: 0, textAlign: 'right' }}>
          {editingId ? `تعديل: ${editingCustomer?.name}` : 'إضافة عميل'}
        </h3>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns:
              'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
            gap: '12px',
          }}
        >
          <input
            placeholder="اسم العميل"
            value={form.name}
            onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
            style={inputStyle}
          />

          <input
            placeholder="رقم الهاتف"
            value={form.phone}
            onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))}
            style={inputStyle}
          />

          <input
            placeholder="الإيميل"
            value={form.email}
            onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
            style={inputStyle}
          />

          <input
            placeholder="العنوان"
            value={form.address}
            onChange={(e) =>
              setForm((p) => ({ ...p, address: e.target.value }))
            }
            style={inputStyle}
          />

          <input
            type="number"
            min={0}
            step="0.01"
            placeholder="الحد الائتماني - فارغ = بدون حد"
            value={form.credit_limit}
            onChange={(e) =>
              setForm((p) => ({
                ...p,

                credit_limit: e.target.value,
              }))
            }
            style={inputStyle}
          />

          <input
            type="number"
            min={0}
            step={1}
            placeholder="مدة الائتمان بالأيام - فارغ = بدون موعد"
            value={form.credit_days}
            onChange={(e) =>
              setForm((p) => ({
                ...p,

                credit_days: e.target.value,
              }))
            }
            style={inputStyle}
          />

          <input
            placeholder="ملاحظات"
            value={form.notes}
            onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
            style={{ ...inputStyle, gridColumn: '1 / -1' }}
          />
        </div>

        <div
          className="customer-form-actions"
          style={{ display: 'flex', gap: '10px', justifyContent: 'flex-start' }}
        >
          <button
            type="button"
            onClick={saveCustomer}
            disabled={savingCustomer}
            style={{
              ...primaryButtonStyle,
              opacity: savingCustomer ? 0.6 : 1,
              cursor: savingCustomer ? 'not-allowed' : 'pointer',
            }}
          >
            {savingCustomer
              ? 'جاري الحفظ...'
              : editingId
                ? 'حفظ التعديل'
                : 'حفظ العميل'}
          </button>

          {editingId && (
            <button
              type="button"
              onClick={startCreate}
              style={secondaryOutlineButtonStyle}
            >
              إلغاء التعديل
            </button>
          )}
        </div>
      </div>

      <div
        className="glass-card customer-list-card"
        style={{
          padding: '18px',
          borderRadius: '18px',
          overflowX: 'visible',
        }}
      >
        <table
          className="customer-responsive-table"
          style={{
            width: '100%',
            minWidth: 0,
            borderCollapse: 'collapse',
            direction: 'rtl',
          }}
        >
          <thead>
            <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
              <th data-column="customer" style={thStyle}>
                العميل
              </th>
              <th data-column="phone" style={thStyle}>
                الهاتف
              </th>
              <th data-column="points" style={thStyle}>
                النقاط
              </th>
              <th data-column="spent" style={thStyle}>
                إجمالي المشتريات
              </th>
              <th data-column="balance" style={thStyle}>
                الرصيد
              </th>
              <th data-column="limit" style={thStyle}>
                الحد الائتماني
              </th>
              <th data-column="days" style={thStyle}>
                مدة الائتمان
              </th>
              <th data-column="invoices" style={thStyle}>
                عدد الفواتير
              </th>
              <th data-column="date" style={thStyle}>
                آخر شراء
              </th>
              <th data-column="actions" style={thStyle}>
                إجراءات
              </th>
            </tr>
          </thead>

          <tbody>
            {customers.map((customer) => (
              <tr
                key={customer.id}
                style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
              >
                <td data-column="customer" data-label="العميل" style={tdStyle}>
                  <div
                    style={{
                      display: 'grid',
                      gap: '5px',
                      minWidth: 0,
                    }}
                  >
                    <strong>{customer.name}</strong>

                    {customer.notes?.trim() && (
                      <span
                        title={customer.notes}
                        style={{
                          color: '#94a3b8',
                          fontSize: '11px',
                          lineHeight: 1.5,
                          maxWidth: '220px',
                          whiteSpace: 'normal',
                          wordBreak: 'break-word',
                        }}
                      >
                        ملاحظة: {customer.notes}
                      </span>
                    )}
                  </div>
                </td>
                <td data-column="phone" data-label="الهاتف" style={tdStyle}>
                  {customer.phone || '—'}
                </td>
                <td data-column="points" data-label="النقاط" style={tdStyle}>
                  {customer.points_balance || 0}
                </td>
                <td
                  data-column="spent"
                  data-label="إجمالي المشتريات"
                  style={tdStyle}
                >
                  {money(customer.total_spent)}
                </td>
                <td
                  data-column="balance"
                  data-label="الرصيد"
                  style={{
                    ...tdStyle,
                    color:
                      Number(customer.balance || 0) > 0 ? '#fca5a5' : '#6ee7b7',
                    fontWeight: 900,
                  }}
                >
                  {money(customer.balance || 0)}
                </td>
                <td
                  data-column="limit"
                  data-label="الحد الائتماني"
                  style={tdStyle}
                >
                  {customer.credit_limit == null
                    ? 'بدون حد'
                    : `${money(customer.credit_limit)} ج.م`}
                </td>
                <td
                  data-column="days"
                  data-label="مدة الائتمان"
                  style={tdStyle}
                >
                  {customer.credit_days == null
                    ? 'بدون موعد'
                    : customer.credit_days === 0
                      ? 'نفس اليوم'
                      : `${customer.credit_days} يوم`}
                </td>
                <td
                  data-column="invoices"
                  data-label="عدد الفواتير"
                  style={tdStyle}
                >
                  {customer.sales_count || 0}
                </td>
                <td data-column="date" data-label="آخر شراء" style={tdStyle}>
                  {customer.last_sale_at || '—'}
                </td>
                <td data-column="actions" data-label="إجراءات" style={tdStyle}>
                  <div
                    style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}
                  >
                    {canManageCustomers && (
                      <button
                        onClick={() => startEdit(customer)}
                        style={smallButtonStyle}
                      >
                        تعديل
                      </button>
                    )}
                    <button
                      onClick={() => openHistory(customer.id)}
                      style={smallButtonStyle}
                    >
                      الهيستوري
                    </button>

                    {canManageCustomerPayments && (
                      <button
                        type="button"
                        onClick={() => openStatement(customer)}
                        style={smallButtonStyle}
                      >
                        كشف حساب
                      </button>
                    )}

                    {canManageCustomerPayments &&
                      Number(customer.balance || 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => openCustomerPayment(customer)}
                          style={{
                            ...smallButtonStyle,
                            borderColor: '#22c55e',
                            color: '#86efac',
                            background: 'rgba(34,197,94,0.10)',
                          }}
                        >
                          تسجيل دفعة
                        </button>
                      )}
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => requestDeleteCustomer(customer)}
                        style={{
                          ...smallButtonStyle,
                          borderColor: '#ef4444',
                          color: '#fca5a5',
                        }}
                      >
                        حذف
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}

            {customers.length === 0 && (
              <tr>
                <td
                  colSpan={10}
                  style={{ ...tdStyle, textAlign: 'center', color: '#94a3b8' }}
                >
                  لا يوجد عملاء
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <PaginationBar
          page={customerPage}
          totalItems={customersTotal}
          loading={loadingCustomers}
          onPageChange={(page) => {
            void loadCustomers(page);
          }}
        />
      </div>

      {selectedCustomer && (
        <div
          className="theme-modal-overlay customer-dialog-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.55)',
            zIndex: 99999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
        >
          <div
            className="theme-modal-card customer-responsive-dialog customer-history-modal"
            style={{
              width: '850px',
              maxWidth: '100%',
              maxHeight: '88vh',
              overflowY: 'auto',
              borderRadius: '18px',
              background: '#111827',
              border: '1px solid rgba(255,255,255,0.10)',
              padding: '22px',
              direction: 'rtl',
            }}
          >
            <h3 style={{ marginTop: 0 }}>
              هيستوري العميل: {selectedCustomer.customer?.name}
            </h3>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  'repeat(auto-fit, minmax(min(100%, 160px), 1fr))',
                gap: '12px',
                marginBottom: '18px',
              }}
            >
              <div style={statCardStyle}>
                النقاط الحالية
                <strong>
                  {selectedCustomer.customer?.points_balance || 0}
                </strong>
              </div>
              <div style={statCardStyle}>
                إجمالي المشتريات
                <strong>
                  {Number(selectedCustomer.customer?.total_spent || 0).toFixed(
                    2,
                  )}
                </strong>
              </div>
              <div style={statCardStyle}>
                عدد الفواتير الفعالة
                <strong>
                  {Number(selectedCustomer.customer?.sales_count || 0)}
                </strong>
              </div>
            </div>

            {isAdmin && (
              <>
                <h4>تعديل النقاط يدويًا</h4>
                <div
                  className="customer-points-adjustment"
                  style={{ display: 'flex', gap: '10px', marginBottom: '20px' }}
                >
                  <input
                    placeholder="مثال: 10 أو -5"
                    value={pointsAdjust}
                    onChange={(e) => setPointsAdjust(e.target.value)}
                    style={inputStyle}
                  />
                  <input
                    placeholder="ملاحظة"
                    value={pointsNotes}
                    onChange={(e) => setPointsNotes(e.target.value)}
                    style={inputStyle}
                  />
                  <button onClick={savePointsAdjust} style={primaryButtonStyle}>
                    حفظ
                  </button>
                </div>
              </>
            )}

            <h4>الفواتير</h4>

            <div style={{ display: 'grid', gap: '8px' }}>
              {(selectedCustomer.sales ?? [])
                .slice(
                  (historySalesPage - 1) * CUSTOMER_HISTORY_PAGE_SIZE,

                  historySalesPage * CUSTOMER_HISTORY_PAGE_SIZE,
                )
                .map((sale: any) => (
                  <div
                    key={sale.id}
                    className="customer-history-row customer-sales-history-row"
                    title={
                      sale.cancelled_at
                        ? `فاتورة ملغاة${
                            sale.cancel_reason ? ` - ${sale.cancel_reason}` : ''
                          }`
                        : undefined
                    }
                    style={{
                      ...historyRowStyle,

                      ...(sale.cancelled_at
                        ? {
                            background: 'rgba(239,68,68,0.08)',

                            border: '1px solid rgba(239,68,68,0.35)',

                            opacity: 0.78,
                          }
                        : {}),
                    }}
                  >
                    <strong>
                      فاتورة #{sale.id}
                      {sale.cancelled_at && (
                        <span
                          style={{
                            marginRight: '7px',
                            color: '#fca5a5',
                            fontSize: '11px',
                            fontWeight: 900,
                          }}
                        >
                          (ملغاة)
                        </span>
                      )}
                    </strong>

                    <span>{money(sale.grand_total)}</span>

                    <span>+{sale.loyalty_points_earned || 0} نقطة</span>

                    <span>-{sale.loyalty_points_redeemed || 0} نقطة</span>

                    <span>{sale.created_at}</span>
                  </div>
                ))}
            </div>
            <PaginationBar
              page={historySalesPage}
              totalItems={selectedCustomer.sales?.length || 0}
              pageSize={CUSTOMER_HISTORY_PAGE_SIZE}
              loading={historyLoading}
              onPageChange={setHistorySalesPage}
            />

            <h4>حركات النقاط</h4>

            <div style={{ display: 'grid', gap: '8px' }}>
              {(selectedCustomer.loyalty ?? [])
                .slice(
                  (historyLoyaltyPage - 1) * CUSTOMER_HISTORY_PAGE_SIZE,

                  historyLoyaltyPage * CUSTOMER_HISTORY_PAGE_SIZE,
                )
                .map((tx: any) => (
                  <div
                    key={tx.id}
                    className="customer-history-row customer-loyalty-history-row"
                    style={historyRowStyle}
                  >
                    <strong>{tx.type}</strong>
                    <span>{tx.points} نقطة</span>
                    <span>{tx.amount || 0} ج.م</span>
                    <span>{tx.notes || '—'}</span>
                    <span>{tx.created_at}</span>
                  </div>
                ))}
            </div>
            <PaginationBar
              page={historyLoyaltyPage}
              totalItems={selectedCustomer.loyalty?.length || 0}
              pageSize={CUSTOMER_HISTORY_PAGE_SIZE}
              loading={historyLoading}
              onPageChange={setHistoryLoyaltyPage}
            />

            <button
              type="button"
              onClick={() => setSelectedCustomer(null)}
              style={{ ...secondaryOutlineButtonStyle, marginTop: '20px' }}
            >
              إغلاق
            </button>
          </div>
        </div>
      )}

      {statementData && (
        <div
          className="theme-modal-overlay customer-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card customer-responsive-dialog customer-statement-modal"
            style={{
              ...modalStyle,

              width: 'min(1180px, calc(100vw - 48px))',

              maxWidth: 'calc(100vw - 48px)',

              maxHeight: '92vh',

              overflowY: 'auto',
              overflowX: 'hidden',

              boxSizing: 'border-box',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                marginBottom: '18px',
              }}
            >
              <div>
                <h3 style={{ margin: '0 0 6px' }}>
                  كشف حساب: {statementData.customer?.name}
                </h3>
                <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
                  متابعة فواتير العميل والمدفوعات والرصيد الحالي
                </p>
              </div>

              <button
                type="button"
                onClick={() => setStatementData(null)}
                style={closeButtonStyle}
              >
                ×
              </button>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  'repeat(auto-fit, minmax(min(100%, 170px), 1fr))',
                gap: '12px',
                marginBottom: '18px',
              }}
            >
              <InfoCard
                title="صافي المبيعات"
                value={money(statementData.summary.total_sales)}
              />
              <InfoCard
                title="صافي المدفوع"
                value={money(statementData.summary.total_paid)}
              />
              <InfoCard
                title="الرصيد الحالي"
                value={money(statementData.summary.balance)}
              />
              <InfoCard
                title="فواتير مفتوحة"
                value={String(statementData.summary.open_sales)}
              />
            </div>

            <div
              style={{
                marginBottom: '18px',

                display: 'grid',

                gap: '10px',
              }}
            >
              <strong
                style={{
                  color: '#cbd5e1',

                  fontSize: '13px',

                  textAlign: 'right',
                }}
              >
                أعمار المديونية
              </strong>

              <div
                style={{
                  display: 'grid',

                  gridTemplateColumns:
                    'repeat(auto-fit, minmax(min(100%, 150px), 1fr))',

                  gap: '10px',
                }}
              >
                <InfoCard
                  title="0 - 30 يوم"
                  value={money(statementData.summary?.aging?.days_0_30 || 0)}
                />

                <InfoCard
                  title="31 - 60 يوم"
                  value={money(statementData.summary?.aging?.days_31_60 || 0)}
                />

                <InfoCard
                  title="61 - 90 يوم"
                  value={money(statementData.summary?.aging?.days_61_90 || 0)}
                />

                <InfoCard
                  title="أكثر من 90 يوم"
                  value={money(statementData.summary?.aging?.days_90_plus || 0)}
                />
              </div>

              <div
                style={{
                  marginBottom: '18px',

                  display: 'grid',

                  gap: '10px',
                }}
              >
                <strong
                  style={{
                    color: '#cbd5e1',

                    fontSize: '13px',

                    textAlign: 'right',
                  }}
                >
                  مواعيد الاستحقاق
                </strong>

                <div
                  style={{
                    display: 'grid',

                    gridTemplateColumns:
                      'repeat(auto-fit, minmax(min(100%, 150px), 1fr))',

                    gap: '10px',
                  }}
                >
                  <InfoCard
                    title="متأخر"
                    value={money(statementData.summary?.due?.overdue || 0)}
                  />

                  <InfoCard
                    title="مستحق اليوم"
                    value={money(statementData.summary?.due?.due_today || 0)}
                  />

                  <InfoCard
                    title="خلال 7 أيام"
                    value={money(statementData.summary?.due?.due_soon || 0)}
                  />

                  <InfoCard
                    title="بدون موعد"
                    value={money(
                      statementData.summary?.due?.without_due_date || 0,
                    )}
                  />
                </div>
              </div>
            </div>

            {Number(statementData.summary.balance || 0) > 0 && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-start',
                  marginBottom: '16px',
                }}
              >
                <button
                  type="button"
                  onClick={() =>
                    openCustomerPayment({
                      id: statementData.customer.id,

                      name: statementData.customer.name,

                      phone: statementData.customer.phone,

                      email: statementData.customer.email,

                      address: statementData.customer.address,

                      notes: statementData.customer.notes,

                      points_balance: statementData.customer.points_balance,

                      total_spent: statementData.customer.total_spent,

                      balance: statementData.customer.balance,

                      credit_limit:
                        statementData.customer.credit_limit == null
                          ? null
                          : Number(statementData.customer.credit_limit),

                      credit_days:
                        statementData.customer.credit_days == null
                          ? null
                          : Number(statementData.customer.credit_days),

                      sales_count: statementData.customer.sales_count,

                      last_sale_at: statementData.customer.last_sale_at,
                    })
                  }
                  style={primaryButtonStyle}
                >
                  تسجيل دفعة
                </button>
              </div>
            )}

            <div
              className="customer-statement-table-wrap"
              style={{
                width: '100%',
                overflowX: 'hidden',
              }}
            >
              <table
                className="customer-statement-responsive-table"
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  direction: 'rtl',
                  tableLayout: 'fixed',
                }}
              >
                <thead>
                  <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                    <th data-column="date" style={statementThStyle}>
                      التاريخ
                    </th>
                    <th data-column="due" style={statementThStyle}>
                      الاستحقاق
                    </th>
                    <th data-column="description" style={statementThStyle}>
                      البيان
                    </th>
                    <th data-column="debit" style={statementThStyle}>
                      مدين
                    </th>
                    <th data-column="credit" style={statementThStyle}>
                      دائن
                    </th>
                    <th data-column="method" style={statementThStyle}>
                      طريقة الدفع
                    </th>
                    <th data-column="notes" style={statementThStyle}>
                      ملاحظات
                    </th>
                    <th data-column="actions" style={statementThStyle}>
                      إجراءات
                    </th>
                  </tr>
                </thead>

                <tbody>
                  {statementLoading && (
                    <tr>
                      <td
                        colSpan={8}
                        style={{ ...statementTdStyle, textAlign: 'center' }}
                      >
                        جاري التحميل...
                      </td>
                    </tr>
                  )}

                  {!statementLoading &&
                    statementData.entries
                      .slice(
                        (statementPage - 1) * CUSTOMER_STATEMENT_PAGE_SIZE,

                        statementPage * CUSTOMER_STATEMENT_PAGE_SIZE,
                      )
                      .map((entry: any) => (
                        <tr
                          key={entry.id}
                          style={{
                            borderTop: '1px solid rgba(255,255,255,0.06)',
                          }}
                        >
                          <td
                            data-column="date"
                            data-label="التاريخ"
                            style={statementTdStyle}
                          >
                            {formatDate(entry.created_at)}
                          </td>
                          <td
                            data-column="due"
                            data-label="الاستحقاق"
                            style={{
                              ...statementTdStyle,

                              color: entry.due_date ? '#fde68a' : '#94a3b8',
                            }}
                          >
                            {formatDateOnly(entry.due_date)}
                          </td>
                          <td
                            data-column="description"
                            data-label="البيان"
                            style={statementTdStyle}
                          >
                            <strong>{entry.title}</strong>

                            {entry.allocations_text && (
                              <div
                                style={{
                                  marginTop: '5px',
                                  color: '#94a3b8',
                                  fontSize: '11px',
                                  whiteSpace: 'normal',
                                  lineHeight: 1.6,
                                }}
                              >
                                موزعة: {entry.allocations_text}
                              </div>
                            )}
                          </td>
                          <td
                            data-column="debit"
                            data-label="مدين"
                            style={{
                              ...statementTdStyle,
                              color: entry.debit > 0 ? '#fca5a5' : '#e5e7eb',
                            }}
                          >
                            {entry.debit > 0 ? money(entry.debit) : '—'}
                          </td>
                          <td
                            data-column="credit"
                            data-label="دائن"
                            style={{
                              ...statementTdStyle,
                              color: entry.credit > 0 ? '#6ee7b7' : '#e5e7eb',
                            }}
                          >
                            {entry.credit > 0 ? money(entry.credit) : '—'}
                          </td>
                          <td
                            data-column="method"
                            data-label="طريقة الدفع"
                            style={statementTdStyle}
                          >
                            {entry.payment_method
                              ? getPaymentMethodLabel(entry.payment_method)
                              : '—'}
                          </td>
                          <td
                            data-column="notes"
                            data-label="ملاحظات"
                            style={statementTdStyle}
                          >
                            {entry.notes || '—'}
                          </td>
                          <td
                            data-column="actions"
                            data-label="إجراءات"
                            style={statementTdStyle}
                          >
                            {canManageStatementPayment(entry) ? (
                              <div
                                style={{
                                  display: 'flex',
                                  gap: '6px',
                                  flexWrap: 'wrap',
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() => openPaymentEdit(entry)}
                                  style={{
                                    ...smallButtonStyle,
                                    color: '#fde68a',
                                    borderColor: 'rgba(245,158,11,0.45)',
                                    background: 'rgba(245,158,11,0.10)',
                                  }}
                                >
                                  تعديل
                                </button>

                                <button
                                  type="button"
                                  onClick={() => openPaymentCancel(entry)}
                                  style={{
                                    ...smallButtonStyle,
                                    color: '#fca5a5',
                                    borderColor: 'rgba(239,68,68,0.45)',
                                    background: 'rgba(239,68,68,0.10)',
                                  }}
                                >
                                  إلغاء
                                </button>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      ))}

                  {!statementLoading && statementData.entries.length === 0 && (
                    <tr>
                      <td
                        colSpan={8}
                        style={{
                          ...tdStyle,
                          textAlign: 'center',
                          color: '#94a3b8',
                          padding: '24px',
                        }}
                      >
                        لا توجد حركات
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <PaginationBar
              page={statementPage}
              totalItems={statementData.entries?.length || 0}
              pageSize={CUSTOMER_STATEMENT_PAGE_SIZE}
              loading={statementLoading}
              onPageChange={setStatementPage}
            />
          </div>
        </div>
      )}

      {paymentAction && (
        <div
          className="theme-modal-overlay customer-dialog-overlay"
          style={{
            ...modalOverlayStyle,
            zIndex: 999999,
            background: 'rgba(2,6,23,0.72)',
          }}
        >
          <div
            className="theme-modal-card customer-responsive-dialog customer-payment-action-modal"
            style={{
              ...modalStyle,
              width: '500px',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                marginBottom: '18px',
              }}
            >
              <div>
                <h3
                  style={{
                    margin: '0 0 6px',
                    color:
                      paymentAction.mode === 'cancel' ? '#f87171' : '#f8fafc',
                  }}
                >
                  {paymentAction.mode === 'edit'
                    ? 'تعديل دفعة العميل'
                    : 'إلغاء دفعة العميل'}
                </h3>

                <div
                  style={{
                    color: '#94a3b8',
                    fontSize: '13px',
                    fontWeight: 700,
                  }}
                >
                  قيمة الدفعة الحالية: {money(paymentAction.entry?.credit || 0)}
                </div>
              </div>

              <button
                type="button"
                onClick={closePaymentAction}
                disabled={savingPaymentAction}
                style={closeButtonStyle}
              >
                ×
              </button>
            </div>

            {paymentAction.entry?.allocations_text && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '10px',
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  color: '#cbd5e1',
                  marginBottom: '16px',
                  lineHeight: 1.7,
                }}
              >
                موزعة على: {paymentAction.entry.allocations_text}
              </div>
            )}

            {paymentAction.mode === 'edit' ? (
              <div
                style={{
                  display: 'grid',
                  gap: '14px',
                }}
              >
                <div style={fieldStyle}>
                  <label style={labelStyle}>المبلغ الصحيح</label>

                  <input
                    type="number"
                    min={0}
                    value={paymentActionAmount}
                    onChange={(e) => setPaymentActionAmount(e.target.value)}
                    style={inputStyle}
                    autoFocus
                  />
                </div>

                <div style={fieldStyle}>
                  <label style={labelStyle}>طريقة الدفع</label>

                  <select
                    value={paymentActionMethod}
                    onChange={(e) => setPaymentActionMethod(e.target.value)}
                    style={inputStyle}
                  >
                    {configuredPaymentOptions(
                      isAdmin
                        ? ADMIN_CUSTOMER_PAYMENT_METHOD_OPTIONS
                        : CUSTOMER_PAYMENT_METHOD_OPTIONS,
                      paymentMethodSettings,
                      {
                        current: [paymentAction.entry.payment_method || 'cash'],
                      },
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
                </div>

                <div style={fieldStyle}>
                  <label style={labelStyle}>ملاحظات</label>

                  <input
                    value={paymentActionNotes}
                    onChange={(e) => setPaymentActionNotes(e.target.value)}
                    placeholder="ملاحظات الدفعة"
                    style={inputStyle}
                  />
                </div>
              </div>
            ) : (
              <div style={fieldStyle}>
                <label style={labelStyle}>سبب الإلغاء</label>

                <textarea
                  value={paymentActionReason}
                  onChange={(e) => setPaymentActionReason(e.target.value)}
                  placeholder="اكتب سبب إلغاء الدفعة"
                  autoFocus
                  style={{
                    minHeight: '90px',
                    borderRadius: '10px',
                    border: '1px solid rgba(255,255,255,0.10)',
                    background: 'rgba(255,255,255,0.05)',
                    color: '#fff',
                    padding: '12px',
                    outline: 'none',
                    resize: 'vertical',
                    direction: 'rtl',
                  }}
                />

                <CustomerRefundFeeField
                  payments={[
                    {
                      method: String(paymentAction.entry.payment_method || ''),
                      amount: Number(paymentAction.entry.credit || 0),
                    },
                  ]}
                  value={paymentActionFee}
                  onChange={setPaymentActionFee}
                  settings={paymentMethodSettings}
                  allowManual={false}
                  inputStyle={inputStyle}
                  disabled={savingPaymentAction}
                />
              </div>
            )}

            {paymentActionRequirePassword && (
              <>
                {!isAdmin && (
                  <div
                    style={{
                      ...fieldStyle,
                      marginTop: '14px',
                    }}
                  >
                    <label style={labelStyle}>اسم مستخدم المدير</label>

                    <input
                      type="text"
                      value={paymentActionAdminUsername}
                      onChange={(e) =>
                        setPaymentActionAdminUsername(e.target.value)
                      }
                      placeholder="اسم دخول المدير"
                      autoComplete="username"
                      style={inputStyle}
                    />
                  </div>
                )}

                <div
                  style={{
                    ...fieldStyle,
                    marginTop: '14px',
                  }}
                >
                  <label style={labelStyle}>كلمة مرور المدير</label>

                  <input
                    type="password"
                    value={paymentActionPassword}
                    onChange={(e) => setPaymentActionPassword(e.target.value)}
                    placeholder="كلمة مرور المدير"
                    autoComplete="current-password"
                    style={inputStyle}
                  />
                </div>
              </>
            )}

            {paymentAction.mode === 'cancel' && (
              <div
                style={{
                  marginTop: '16px',
                  padding: '11px 12px',
                  borderRadius: '10px',
                  background: 'rgba(239,68,68,0.10)',
                  border: '1px solid rgba(239,68,68,0.22)',
                  color: '#fca5a5',
                  fontWeight: 800,
                  fontSize: '12px',
                  lineHeight: 1.7,
                }}
              >
                إلغاء الدفعة سيعيد المديونية على العميل والفواتير، ويلغي أثرها
                من حساب الدفع.
              </div>
            )}

            <div
              style={{
                display: 'flex',
                gap: '10px',
                justifyContent: 'flex-start',
                marginTop: '22px',
              }}
            >
              <button
                type="button"
                onClick={savePaymentAction}
                disabled={savingPaymentAction}
                style={{
                  ...primaryButtonStyle,

                  ...(paymentAction.mode === 'cancel'
                    ? {
                        background: 'rgba(239,68,68,0.18)',
                        border: '1px solid rgba(239,68,68,0.35)',
                        color: '#fca5a5',
                      }
                    : {}),

                  opacity: savingPaymentAction ? 0.6 : 1,
                }}
              >
                {savingPaymentAction
                  ? 'جاري الحفظ...'
                  : paymentAction.mode === 'edit'
                    ? 'حفظ التعديل'
                    : 'تأكيد الإلغاء'}
              </button>

              <button
                type="button"
                onClick={closePaymentAction}
                disabled={savingPaymentAction}
                style={secondaryOutlineButtonStyle}
              >
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}

      {paymentCustomer && (
        <div
          className="theme-modal-overlay customer-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card customer-responsive-dialog customer-payment-modal"
            style={modalStyle}
          >
            <h3 style={{ margin: '0 0 8px' }}>تسجيل دفعة من العميل</h3>

            <p
              style={{ margin: '0 0 18px', color: '#94a3b8', fontWeight: 700 }}
            >
              {paymentCustomer.name}
            </p>

            <div style={{ display: 'grid', gap: '14px' }}>
              <div style={fieldStyle}>
                <label style={labelStyle}>الرصيد الحالي</label>
                <input
                  value={money(paymentCustomer.balance)}
                  readOnly
                  style={{ ...inputStyle, opacity: 0.7 }}
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>مبلغ الدفعة</label>
                <input
                  type="number"
                  min={0}
                  max={paymentCustomer.balance}
                  value={paymentAmount}
                  onChange={(e) => setPaymentAmount(e.target.value)}
                  style={inputStyle}
                  autoFocus
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>طريقة الدفع</label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  style={inputStyle}
                >
                  {configuredPaymentOptions(
                    isAdmin
                      ? ADMIN_CUSTOMER_PAYMENT_METHOD_OPTIONS
                      : CUSTOMER_PAYMENT_METHOD_OPTIONS,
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
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>ملاحظات</label>
                <input
                  placeholder="مثال: دفعة من حساب العميل"
                  value={paymentNotes}
                  onChange={(e) => setPaymentNotes(e.target.value)}
                  style={inputStyle}
                />
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                gap: '10px',
                justifyContent: 'flex-start',
                marginTop: '22px',
              }}
            >
              <button
                type="button"
                onClick={saveCustomerPayment}
                disabled={savingPayment}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingPayment ? 0.6 : 1,
                  cursor: savingPayment ? 'not-allowed' : 'pointer',
                }}
              >
                {savingPayment ? 'جاري الحفظ...' : 'حفظ الدفعة'}
              </button>

              <button
                type="button"
                onClick={() => setPaymentCustomer(null)}
                style={secondaryOutlineButtonStyle}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div
          className="theme-modal-overlay customer-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card customer-responsive-dialog customer-delete-modal"
            style={modalStyle}
          >
            <h3 style={{ margin: '0 0 10px' }}>تأكيد حذف العميل</h3>

            <p
              style={{ margin: '0 0 18px', color: '#94a3b8', lineHeight: 1.8 }}
            >
              هل أنت متأكد من حذف العميل{' '}
              <strong style={{ color: '#fff' }}>{deleteTarget.name}</strong>؟
            </p>

            <div
              className="theme-danger-panel"
              style={{
                padding: '12px',
                borderRadius: '12px',
                background: 'rgba(239,68,68,0.10)',
                border: '1px solid rgba(239,68,68,0.25)',
                color: '#fca5a5',
                marginBottom: '18px',
                lineHeight: 1.8,
              }}
            >
              سيتم إخفاء العميل من القائمة، ولن يظهر في البحث العادي.
            </div>

            <div
              style={{
                display: 'flex',
                gap: '10px',
                justifyContent: 'flex-start',
              }}
            >
              <button
                type="button"
                onClick={confirmDeleteCustomer}
                disabled={deletingCustomer}
                style={{
                  ...primaryButtonStyle,
                  background: 'rgba(239,68,68,0.16)',
                  border: '1px solid rgba(239,68,68,0.35)',
                  color: '#fca5a5',
                  opacity: deletingCustomer ? 0.6 : 1,
                  cursor: deletingCustomer ? 'not-allowed' : 'pointer',
                }}
              >
                {deletingCustomer ? 'جاري الحذف...' : 'تأكيد الحذف'}
              </button>

              <button
                type="button"
                onClick={cancelDeleteCustomer}
                disabled={deletingCustomer}
                style={secondaryOutlineButtonStyle}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  height: '44px',
  borderRadius: '10px',
  border: '1px solid rgba(255,255,255,0.10)',
  background: 'rgba(255,255,255,0.05)',
  color: '#fff',
  outline: 'none',
  padding: '0 12px',
  textAlign: 'right',
  direction: 'rtl',
  minWidth: '220px',
};

const primaryButtonStyle: React.CSSProperties = {
  border: 'none',
  height: '44px',
  borderRadius: '10px',
  background: 'linear-gradient(135deg, #6d5dfc, #7c3aed)',
  color: '#fff',
  fontWeight: 800,
  padding: '0 18px',
  cursor: 'pointer',
};

const secondaryOutlineButtonStyle: React.CSSProperties = {
  border: '1px solid #7c3aed',
  height: '44px',
  borderRadius: '10px',
  background: 'transparent',
  color: '#c4b5fd',
  fontWeight: 800,
  padding: '0 18px',
  cursor: 'pointer',
};

const smallButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(124,58,237,0.55)',
  borderRadius: '8px',
  background: 'rgba(124,58,237,0.10)',
  color: '#c4b5fd',
  padding: '8px 10px',
  cursor: 'pointer',
  fontWeight: 700,
};

const thStyle: React.CSSProperties = {
  padding: '12px',
  fontWeight: 800,
  whiteSpace: 'nowrap',
};

const tdStyle: React.CSSProperties = {
  padding: '12px',
  color: '#e5e7eb',
  whiteSpace: 'nowrap',
};

const statementThStyle: React.CSSProperties = {
  ...thStyle,
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
};

const statementTdStyle: React.CSSProperties = {
  ...tdStyle,
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
  wordBreak: 'break-word',
  verticalAlign: 'top',
  lineHeight: 1.6,
};

const statCardStyle: React.CSSProperties = {
  background: 'rgba(255,255,255,0.05)',
  borderRadius: '12px',
  padding: '14px',
  display: 'grid',
  gap: '8px',
  color: '#cbd5e1',
};

const historyRowStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(5, 1fr)',
  gap: '8px',
  padding: '10px',
  borderRadius: '10px',
  background: 'rgba(255,255,255,0.04)',
  color: '#e5e7eb',
};

const modalOverlayStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  background: 'rgba(0,0,0,0.60)',
  zIndex: 99999,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '20px',
};

const modalStyle: React.CSSProperties = {
  width: '480px',
  maxWidth: '100%',
  maxHeight: '88vh',
  overflowY: 'auto',
  borderRadius: '18px',
  border: '1px solid rgba(255,255,255,0.10)',
  background: '#111827',
  padding: '22px',
  direction: 'rtl',
  boxShadow: '0 24px 70px rgba(0,0,0,0.55)',
};

const fieldStyle: React.CSSProperties = {
  display: 'grid',
  gap: '8px',
};

const labelStyle: React.CSSProperties = {
  color: '#cbd5e1',
  fontWeight: 800,
};

const closeButtonStyle: React.CSSProperties = {
  width: '34px',
  height: '34px',
  borderRadius: '50%',
  border: '1px solid rgba(255,255,255,0.12)',
  background: 'rgba(255,255,255,0.05)',
  color: '#fff',
  cursor: 'pointer',
  fontSize: '20px',
};
