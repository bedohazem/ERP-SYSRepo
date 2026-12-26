import SupplierTransferFeeField from '../../components/SupplierTransferFeeField';
import TransferFeeRefundQuestion from '../../components/TransferFeeRefundQuestion';
import { transferFeeFromDraft } from '../../../shared/transfer-fee-rules';
import { useFinancialAccountOptions } from '../../utils/use-payment-method-settings';
import { usePaymentMethodSettings } from '../../utils/use-payment-method-settings';
import { configuredPaymentOptions } from '../../../shared/payment-method-settings';
import { useEffect, useState } from 'react';
import PaginationBar, {
  SYSTEM_PAGE_SIZE,
} from '../../components/PaginationBar';
import { useAuthStore } from '../../store/auth.store';
import { getPaymentMethodLabel } from '../../utils/payment-method';
import FinancialCancelModal from '../../components/FinancialCancelModal';
import { hasUserPermission } from '../../utils/permissions';
import { formatMoney } from '../../../shared/money';
import {
  getStoreDateKey,
  getStoreTimeKey,
  parseStoredUtcTimestamp,
  isValidBusinessDate,
} from '../../../shared/business-time';
import { canUseRecordAction } from '../../utils/action-visibility';
import { useOpenShiftId } from '../../utils/use-open-shift-id';

type Expense = {
  id: number;
  title: string;
  update_count?: number;
  shift_id?: number | null;
  business_date?: string | null;
  accounting_date?: string | null;
  category?: string;
  amount: number;
  payment_method: string;
  notes?: string;
  created_by?: number | null;
  created_by_name?: string;
  created_at: string;
  cancelled_at?: string | null;
  cancelled_by?: number | null;
  cancel_reason?: string | null;
  transfer_fee?: number | null;
  fee_source?: {
    kind: 'expense' | 'liability' | 'supplier' | 'transfer' | 'refund';
    id: number;
    active: boolean;
  } | null;
};

function isFeeManagedBySource(expense: Expense) {
  return (
    expense.fee_source?.active === true &&
    !['supplier', 'refund'].includes(expense.fee_source.kind)
  );
}

type ExpenseHistoryRow = {
  id: number;
  created_at: string;
  user_name: string | null;
  approved_by_name: string | null;
  before: Record<string, any>;
  after: Record<string, any>;
};

function getExpenseHistoryChanges(row: ExpenseHistoryRow) {
  const fields = [
    { key: 'title', label: 'اسم المصروف' },
    { key: 'category', label: 'التصنيف' },
    { key: 'amount', label: 'المبلغ' },
    { key: 'payment_method', label: 'الحساب المالي' },
    { key: 'transfer_fee', label: 'رسوم التحويل' },
    { key: 'notes', label: 'الملاحظات' },
  ] as const;

  function displayValue(key: string, value: unknown) {
    if (key === 'amount' || key === 'transfer_fee') {
      return formatMoney(value);
    }

    if (key === 'payment_method') {
      return getPaymentMethodLabel(String(value || ''));
    }

    return String(value ?? '').trim() || '—';
  }

  return fields
    .filter(({ key }) => {
      const before = row.before?.[key] ?? '';
      const after = row.after?.[key] ?? '';

      if (key === 'amount' || key === 'transfer_fee') {
        return Number(before) !== Number(after);
      }

      return String(before) !== String(after);
    })
    .map(({ key, label }) => ({
      label,
      before: displayValue(key, row.before?.[key]),
      after: displayValue(key, row.after?.[key]),
    }));
}

export default function ExpensesPage() {
  const { CASH_ACCOUNT_OPTIONS, ADMIN_CASH_ACCOUNT_OPTIONS } =
    useFinancialAccountOptions();

  const paymentMethodSettings = usePaymentMethodSettings();
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [expensesTotal, setExpensesTotal] = useState(0);
  const [expensesPage, setExpensesPage] = useState(1);
  const [dateBasis, setDateBasis] = useState<'created' | 'business'>('created');

  const [shiftFilter, setShiftFilter] = useState('');

  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const currentUser = useAuthStore((s) => s.user);
  const openShiftId = useOpenShiftId();

  const isAdmin = currentUser?.role === 'admin';
  const canManageExpenses = hasUserPermission(currentUser, 'expenses.manage');

  const [selectedUserId, setSelectedUserId] = useState('');
  const [filterUsers, setFilterUsers] = useState<
    Array<{ id: number; name: string; is_active: number }>
  >([]);

  useEffect(() => {
    if (!isAdmin) {
      setFilterUsers([]);
      setSelectedUserId('');
      return;
    }

    let cancelled = false;

    void window.api
      .getUsers()
      .then((result) => {
        if (cancelled) return;

        if (result.success) {
          setFilterUsers(result.users);
        } else {
          console.error('Failed to load expense filter users:', result.message);
        }
      })
      .catch((error) => {
        console.error('Failed to load expense filter users:', error);
      });

    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  const [title, setTitle] = useState('');

  const [category, setCategory] = useState('');
  const [amount, setAmount] = useState('');
  // ERP_EXPENSE_FEE_UI
  const [feeDraft, setFeeDraft] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('store_cash');
  const [notes, setNotes] = useState('');
  const [cancelExpenseTarget, setCancelExpenseTarget] =
    useState<Expense | null>(null);

  const [cancelExpenseReason, setCancelExpenseReason] = useState('');

  const [cancelExpensePassword, setCancelExpensePassword] = useState('');

  const [refundExpenseFee, setRefundExpenseFee] = useState(false);

  const [cancellingExpense, setCancellingExpense] = useState(false);
  const [editExpenseTarget, setEditExpenseTarget] = useState<Expense | null>(
    null,
  );

  const [editExpenseTitle, setEditExpenseTitle] = useState('');

  const [editExpenseCategory, setEditExpenseCategory] = useState('');

  const [editExpenseAmount, setEditExpenseAmount] = useState('');

  const [editExpensePaymentMethod, setEditExpensePaymentMethod] =
    useState('store_cash');

  const [editExpenseNotes, setEditExpenseNotes] = useState('');

  const [editExpenseFeeDraft, setEditExpenseFeeDraft] = useState('');

  // مصروف الرسوم نفسه: تصحيح المبلغ والملاحظات فقط.
  const editingFeeExpense = Boolean(editExpenseTarget?.fee_source);

  const [editExpensePassword, setEditExpensePassword] = useState('');

  const [updatingExpense, setUpdatingExpense] = useState(false);

  const [historyExpense, setHistoryExpense] = useState<Expense | null>(null);

  const [historyRows, setHistoryRows] = useState<ExpenseHistoryRow[]>([]);

  const [historyLoading, setHistoryLoading] = useState(false);

  async function openExpenseHistory(expense: Expense) {
    setHistoryExpense(expense);
    setHistoryRows([]);
    setHistoryLoading(true);

    try {
      const result = await window.api.getExpenseUpdateHistory(expense.id);

      setHistoryRows(Array.isArray(result) ? result : []);
    } catch (error) {
      console.error('Failed to load expense history:', error);

      setHistoryExpense(null);
      showMessage('error', 'تعذر تحميل سجل تعديلات المصروف', 4500);
    } finally {
      setHistoryLoading(false);
    }
  }

  function showMessage(
    type: 'success' | 'error',
    text: string,
    duration = 1800,
  ) {
    setMessage({ type, text });

    setTimeout(() => setMessage(null), duration);
  }

  async function loadExpenses(page = expensesPage) {
    setLoading(true);

    try {
      const safePage = Math.max(1, Number(page || 1));

      const result = await window.api.getExpensesPage({
        date_basis: dateBasis,
        shift_id: shiftFilter === '' ? undefined : Number(shiftFilter),
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        search: search || undefined,
        created_by:
          isAdmin && selectedUserId ? Number(selectedUserId) : undefined,
        limit: SYSTEM_PAGE_SIZE,
        offset: (safePage - 1) * SYSTEM_PAGE_SIZE,
      });

      setExpenses(Array.isArray(result.rows) ? result.rows : []);

      setExpensesTotal(Number(result.total || 0));

      setTotalExpenses(Number(result.total_amount || 0));

      setExpensesPage(safePage);
    } catch (error) {
      console.error(error);

      showMessage('error', 'حدث خطأ أثناء تحميل المصروفات');

      setExpenses([]);
      setExpensesTotal(0);
      setTotalExpenses(0);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setExpensesPage(1);
    void loadExpenses(1);
  }, [dateBasis, shiftFilter, dateFrom, dateTo, search, selectedUserId]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setSearch(searchDraft.trim());
    }, 250);

    return () => {
      window.clearTimeout(handle);
    };
  }, [searchDraft]);

  async function handleSubmit() {
    if (!title.trim()) {
      showMessage('error', 'اسم المصروف مطلوب');
      return;
    }

    const parsedAmount = Number(amount);
    if (!parsedAmount || parsedAmount <= 0) {
      showMessage('error', 'اكتب مبلغ صحيح');
      return;
    }

    setSaving(true);
    try {
      await window.api.createExpense({
        title: title.trim(),
        category: category.trim() || null,
        amount: parsedAmount,
        transfer_fee: transferFeeFromDraft(
          paymentMethodSettings,
          paymentMethod,
          parsedAmount,
          feeDraft,
        ),
        payment_method: paymentMethod,
        notes: notes.trim() || null,
      });

      setTitle('');
      setCategory('');
      setAmount('');
      setFeeDraft('');
      setPaymentMethod('store_cash');
      setNotes('');

      showMessage('success', 'تم حفظ المصروف');
      await loadExpenses(expensesPage);
    } catch (error: any) {
      showMessage(
        'error',

        error?.message || 'حدث خطأ أثناء حفظ المصروف. لم يتم تطبيق أي تغييرات.',

        4500,
      );
    } finally {
      setSaving(false);
    }
  }

  async function confirmCancelExpense() {
    if (!cancelExpenseTarget || cancellingExpense) return;

    setCancellingExpense(true);

    try {
      const result = await window.api.cancelExpense({
        id: cancelExpenseTarget.id,
        reason:
          cancelExpenseReason.trim() ||
          `إلغاء مصروف: ${cancelExpenseTarget.title}`,
        refund_transfer_fee: refundExpenseFee,
        admin_password: isAdmin ? cancelExpensePassword : undefined,
      });

      if (!result?.success) {
        showMessage(
          'error',

          result?.message || 'تعذر إلغاء المصروف. لم يتم تطبيق أي تغييرات.',

          4500,
        );
        return;
      }

      setCancelExpenseTarget(null);
      setCancelExpenseReason('');
      setCancelExpensePassword('');

      showMessage('success', 'تم إلغاء المصروف');

      await loadExpenses(expensesPage);
    } catch (error: any) {
      showMessage(
        'error',

        error?.message ||
          'حدث خطأ أثناء إلغاء المصروف. لم يتم تطبيق أي تغييرات.',

        4500,
      );
    } finally {
      setCancellingExpense(false);
    }
  }

  function openEditExpense(expense: Expense) {
    setEditExpenseTarget(expense);

    setEditExpenseTitle(expense.title || '');

    setEditExpenseCategory(expense.category || '');

    setEditExpenseAmount(String(Number(expense.amount || 0)));

    setEditExpensePaymentMethod(expense.payment_method || 'store_cash');

    setEditExpenseNotes(expense.notes || '');

    setEditExpenseFeeDraft(Number(expense.transfer_fee || 0).toFixed(2));

    setEditExpensePassword('');
  }

  function closeEditExpense() {
    if (updatingExpense) return;

    setEditExpenseTarget(null);
    setEditExpenseTitle('');
    setEditExpenseCategory('');
    setEditExpenseAmount('');
    setEditExpensePaymentMethod('store_cash');
    setEditExpenseNotes('');
    setEditExpensePassword('');
  }

  async function confirmUpdateExpense() {
    if (!editExpenseTarget || updatingExpense) {
      return;
    }

    const title = editExpenseTitle.trim();

    if (!title) {
      showMessage('error', 'اسم المصروف مطلوب');
      return;
    }

    const amount = Number(editExpenseAmount || 0);

    if (!Number.isFinite(amount) || amount <= 0) {
      showMessage('error', 'اكتب مبلغ صحيح');
      return;
    }

    if (isAdmin && !editExpensePassword.trim()) {
      showMessage('error', 'اكتب كلمة مرور المدير');
      return;
    }

    setUpdatingExpense(true);

    try {
      const result = await window.api.updateExpense({
        id: editExpenseTarget.id,

        title,

        category: editExpenseCategory.trim() || null,

        amount,

        payment_method: editExpensePaymentMethod,

        transfer_fee: editingFeeExpense
          ? undefined
          : transferFeeFromDraft(
              paymentMethodSettings,
              editExpensePaymentMethod,
              amount,
              editExpenseFeeDraft,
            ),

        notes: editExpenseNotes.trim() || null,
        admin_password: isAdmin ? editExpensePassword : undefined,
      });

      if (!result.success) {
        showMessage(
          'error',

          result?.message || 'تعذر تعديل المصروف. لم يتم تطبيق أي تغييرات.',

          4500,
        );
        return;
      }

      setEditExpenseTarget(null);

      showMessage('success', 'تم تعديل المصروف');

      await loadExpenses(expensesPage);
    } catch (error: any) {
      showMessage(
        'error',

        error?.message ||
          'حدث خطأ أثناء تعديل المصروف. لم يتم تطبيق أي تغييرات.',

        4500,
      );
    } finally {
      setUpdatingExpense(false);
    }
  }

  const [totalExpenses, setTotalExpenses] = useState(0);

  function money(value: unknown) {
    return formatMoney(value);
  }

  function formatDate(value?: string) {
    const timestamp = parseStoredUtcTimestamp(value);

    if (timestamp === null) return '—';

    return (
      getStoreDateKey(timestamp).split('-').reverse().join('/') +
      ' ' +
      getStoreTimeKey(timestamp)
    );
  }

  function formatExpenseBusinessDate(expense: Expense) {
    const date = expense.accounting_date ?? expense.business_date;

    return isValidBusinessDate(date)
      ? date.split('-').reverse().join('/')
      : '—';
  }

  function formatExpenseShift(expense: Expense) {
    return Number(expense.shift_id || 0) > 0
      ? 'شفت #' + expense.shift_id
      : 'بدون شفت';
  }

  async function printExpensesReport() {
    let printExpenses: Expense[] = [];

    try {
      const data = await window.api.getExpenses({
        date_basis: dateBasis,
        shift_id: shiftFilter === '' ? undefined : Number(shiftFilter),
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        search: search || undefined,
        created_by:
          isAdmin && selectedUserId ? Number(selectedUserId) : undefined,
      });

      printExpenses = Array.isArray(data) ? data : [];
    } catch (error) {
      console.error('Failed to load expenses for print:', error);

      showMessage('error', 'تعذر تجهيز المصروفات للطباعة');

      return;
    }

    const printTotalExpenses = printExpenses.reduce(
      (sum, item) => sum + Number(item.amount || 0),
      0,
    );

    const rowsHtml = printExpenses
      .map(
        (expense) => `
          <tr>
            <td>#${expense.id}</td>
            <td>${escapeHtml(expense.title || '—')}</td>
            <td>${escapeHtml(expense.category || '—')}</td>
            <td class="money">${money(expense.amount)}</td>
            <td>${escapeHtml(getPaymentMethodLabel(expense.payment_method))}</td>
            <td>${escapeHtml(expense.notes || '—')}</td>
            <td>${escapeHtml(expense.created_by_name || '—')}</td>
            <td>${escapeHtml(formatDate(expense.created_at))}<br>${escapeHtml(formatExpenseShift(expense))}<br>يوم العمل: ${escapeHtml(formatExpenseBusinessDate(expense))}</td>
          </tr>
        `,
      )
      .join('');

    const html = `
      <!doctype html>
      <html lang="ar" dir="rtl">
        <head>
          <meta charset="UTF-8" />
          <title>كشف المصروفات</title>
          <style>
            * {
              box-sizing: border-box;
            }

            body {
              margin: 0;
              padding: 28px;
              font-family: "Segoe UI", Tahoma, Arial, sans-serif;
              color: #111827;
              background: #ffffff;
              direction: rtl;
            }

            .header {
              display: flex;
              justify-content: space-between;
              gap: 16px;
              align-items: flex-start;
              border-bottom: 2px solid #e5e7eb;
              padding-bottom: 18px;
              margin-bottom: 18px;
            }

            h1 {
              margin: 0 0 8px;
              font-size: 28px;
            }

            .muted {
              color: #6b7280;
              font-size: 13px;
              line-height: 1.8;
            }

            .summary {
              display: grid;
              grid-template-columns: repeat(2, 1fr);
              gap: 12px;
              margin: 18px 0;
            }

            .card {
              border: 1px solid #e5e7eb;
              border-radius: 14px;
              padding: 14px;
              background: #f9fafb;
            }

            .card-title {
              color: #6b7280;
              font-size: 13px;
              margin-bottom: 8px;
              font-weight: 700;
            }

            .card-value {
              font-size: 22px;
              font-weight: 900;
            }

            .money {
              color: #b91c1c;
              font-weight: 900;
            }

            table {
              width: 100%;
              border-collapse: collapse;
              margin-top: 12px;
            }

            th,
            td {
              border: 1px solid #e5e7eb;
              padding: 9px;
              text-align: right;
              font-size: 12px;
              vertical-align: top;
            }

            th {
              background: #f3f4f6;
              font-weight: 900;
            }

            td:nth-child(6) {
              max-width: 360px;
              white-space: normal;
              line-height: 1.6;
            }

            .empty {
              text-align: center;
              color: #6b7280;
              padding: 28px;
              border: 1px solid #e5e7eb;
              border-radius: 12px;
              background: #f9fafb;
            }

            .footer {
              margin-top: 18px;
              padding-top: 12px;
              border-top: 1px solid #e5e7eb;
              color: #6b7280;
              font-size: 12px;
              display: flex;
              justify-content: space-between;
              gap: 12px;
            }

            @media print {
              body {
                padding: 16px;
              }
            }
          </style>
        </head>

        <body>
          <div class="header">
            <div>
              <h1>كشف المصروفات</h1>
              <div class="muted">
                ERP Store<br />
                تاريخ الطباعة: ${escapeHtml(formatDate(new Date().toISOString()))}
              </div>
            </div>

            <div class="muted">
              طُبع بواسطة: ${escapeHtml(currentUser?.name || '—')}<br />
              فلتر المستخدم: ${escapeHtml(
                filterUsers.find((user) => user.id === Number(selectedUserId))
                  ?.name || 'كل المستخدمين',
              )}<br />
              أساس التاريخ: ${dateBasis === 'created' ? 'تاريخ التنفيذ' : 'يوم العمل'}<br />
              من: ${escapeHtml(dateFrom || 'الكل')} — إلى: ${escapeHtml(dateTo || 'الكل')}<br />
              الشفت: ${escapeHtml(shiftFilter === '' ? 'كل الشفتات' : Number(shiftFilter) === 0 ? 'بدون شفت' : '#' + shiftFilter)}<br />
              عدد المصروفات: ${printExpenses.length}
            </div>
          </div>

          <div class="summary">
            <div class="card">
              <div class="card-title">إجمالي المصروفات</div>
              <div class="card-value money">${money(printTotalExpenses)}</div>
            </div>

            <div class="card">
              <div class="card-title">عدد العمليات</div>
              <div class="card-value">${printExpenses.length}</div>
            </div>
          </div>

          ${
            printExpenses.length
              ? `
                <table>
                  <thead>
                    <tr>
                      <th>رقم المصروف</th>
                      <th>المصروف</th>
                      <th>التصنيف</th>
                      <th>المبلغ</th>
                      <th>الحساب المالي</th>
                      <th>ملاحظات</th>
                      <th>المستخدم</th>
                      <th>التاريخ</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${rowsHtml}
                  </tbody>
                </table>
              `
              : '<div class="empty">لا توجد مصروفات مسجلة</div>'
          }

          <div class="footer">
            <div>تم إنشاء التقرير من نظام ERP Store</div>
            <div>صفحة المصروفات</div>
          </div>

        </body>
      </html>
    `;

    try {
      const result = await window.api.printHtmlWithDialog({
        html,
        previewWidth: 1100,
        previewHeight: 800,
      });

      if (!result.ok && !result.canceled) {
        showMessage('error', result.message || 'تعذر فتح نافذة الطباعة');
      }
    } catch (error) {
      console.error('Failed to print expenses report:', error);
      showMessage('error', 'تعذر فتح نافذة الطباعة');
    }
  }

  return (
    <div
      className="expenses-responsive-page"
      data-manage={canManageExpenses}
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
          .expenses-body-scroll {
            scrollbar-width: none;
            -ms-overflow-style: none;
          }

          .expenses-body-scroll::-webkit-scrollbar {
            width: 0;
            height: 0;
            display: none;
          }
        `}
      </style>

      {/* Toast Message */}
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
            fontWeight: 800,
            boxShadow: '0 18px 40px rgba(0,0,0,0.35)',
            pointerEvents: 'none',
          }}
        >
          {message.text}
        </div>
      )}

      {/* Header + Total */}
      <div
        className="glass-card expenses-summary-card"
        style={{
          padding: '14px',
          borderRadius: '16px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '14px',
          direction: 'rtl',
        }}
      >
        <div>
          <h2 style={{ margin: '0 0 6px' }}>المصروفات</h2>
          <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
            متابعة وإدارة المصروفات اليومية
          </p>
        </div>

        <div
          style={{
            display: 'flex',
            gap: '12px',
            alignItems: 'center',
            flexWrap: 'wrap',
          }}
        >
          {isAdmin && (
            <button
              type="button"
              onClick={() => void printExpensesReport()}
              style={{
                ...primaryButtonStyle,
                background: 'rgba(16,185,129,0.14)',
                border: '1px solid rgba(16,185,129,0.32)',
                color: '#6ee7b7',
              }}
            >
              طباعة الكشف
            </button>
          )}

          <div style={{ textAlign: 'left' }}>
            <div
              style={{
                color: '#94a3b8',
                fontSize: '13px',
                marginBottom: '4px',
              }}
            >
              إجمالي المصروفات حسب الفلتر
            </div>
            <strong style={{ color: '#f87171', fontSize: '24px' }}>
              {money(totalExpenses)}
            </strong>
          </div>
        </div>
      </div>

      {/* Add Expense Form */}
      <div
        className="glass-card expenses-form-card"
        style={{
          padding: '14px',
          borderRadius: '16px',
          display: canManageExpenses ? 'grid' : 'none',
          gap: '10px',
          minHeight: 0,
        }}
      >
        <div>
          <h3 style={{ margin: '0 0 6px', textAlign: 'right' }}>إضافة مصروف</h3>
          <p
            style={{
              margin: 0,
              color: '#94a3b8',
              fontWeight: 700,
              textAlign: 'right',
            }}
          >
            تسجيل المصروفات وربطها بالخزنة
          </p>
        </div>

        <div
          className="expenses-entry-fields"
          style={{
            display: 'grid',
            gridTemplateColumns:
              'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
            gap: '12px',
          }}
        >
          <div>
            <label style={labelStyle}>اسم المصروف</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="مثال: فاتورة كهرباء"
              style={inputStyle}
            />
          </div>

          <div>
            <label style={labelStyle}>التصنيف</label>
            <input
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="مثال: فواتير / إيجار"
              style={inputStyle}
            />
          </div>

          <div>
            <label style={labelStyle}>المبلغ</label>
            <input
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              style={inputStyle}
            />
          </div>

          <div>
            <label style={labelStyle}>الحساب المالي</label>
            <select
              value={paymentMethod}
              onChange={(e) => {
                setPaymentMethod(e.target.value);
                setFeeDraft('');
              }}
              style={inputStyle}
            >
              {configuredPaymentOptions(
                isAdmin ? ADMIN_CASH_ACCOUNT_OPTIONS : CASH_ACCOUNT_OPTIONS,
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
        </div>

        <SupplierTransferFeeField
          settings={paymentMethodSettings}
          method={paymentMethod}
          amount={amount}
          value={feeDraft}
          onChange={setFeeDraft}
          inputStyle={inputStyle}
          disabled={saving}
          fractional
        />

        <div>
          <label style={labelStyle}>ملاحظات</label>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="ملاحظات إضافية..."
            style={{
              ...inputStyle,
              height: '72px',
              paddingTop: '12px',
              resize: 'vertical',
            }}
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={saving}
            style={{
              ...primaryButtonStyle,
              opacity: saving ? 0.6 : 1,
              cursor: saving ? 'not-allowed' : 'pointer',
            }}
          >
            {saving ? 'جاري الحفظ...' : 'حفظ المصروف'}
          </button>
        </div>
      </div>

      {/* Expenses Table */}
      <div
        className="glass-card expenses-register-card"
        style={{
          padding: '14px',
          borderRadius: '16px',
          height: '100%',
          minHeight: 0,
          overflow: 'hidden',
          display: 'grid',
          gridTemplateRows: 'auto minmax(0, 1fr) auto',
          gap: '10px',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            gap: '12px',
            flexWrap: 'wrap',
            direction: 'rtl',
          }}
        >
          <h3 style={{ margin: 0, textAlign: 'right' }}>سجل المصروفات</h3>

          <div
            className="expenses-register-filters register-filter-layout"
            style={{
              display: 'flex',
              gap: '10px',
              alignItems: 'flex-end',
              flexWrap: 'wrap',
            }}
          >
            <label
              style={{
                display: 'grid',
                gap: '5px',
                color: '#94a3b8',
                fontSize: '12px',
                fontWeight: 800,
              }}
            >
              <span>بحث</span>

              <input
                value={searchDraft}
                onChange={(e) => setSearchDraft(e.target.value)}
                placeholder="اسم / تصنيف / ملاحظات"
                style={{
                  ...inputStyle,
                  width: '240px',
                }}
              />
            </label>

            {isAdmin && (
              <label
                style={{
                  display: 'grid',
                  gap: '5px',
                  color: '#94a3b8',
                  fontSize: '12px',
                  fontWeight: 800,
                }}
              >
                <span>المستخدم</span>
                <select
                  value={selectedUserId}
                  onChange={(e) => setSelectedUserId(e.target.value)}
                  style={{
                    ...inputStyle,
                    width: '190px',
                    cursor: 'pointer',
                  }}
                >
                  <option value="">كل المستخدمين</option>
                  {filterUsers.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.name}
                      {Number(user.is_active) !== 1 ? ' (موقوف)' : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="register-filter-field">
              <span>أساس التاريخ</span>

              <select
                value={dateBasis}
                onChange={(e) =>
                  setDateBasis(
                    e.target.value === 'business' ? 'business' : 'created',
                  )
                }
                style={inputStyle}
              >
                <option value="created">تاريخ التنفيذ</option>
                <option value="business">يوم العمل</option>
              </select>
            </label>

            <label className="register-filter-field">
              <span>الشفت (0 = بدون شفت)</span>

              <input
                type="text"
                inputMode="numeric"
                placeholder="كل الشفتات"
                value={shiftFilter}
                onChange={(e) => {
                  const value = e.target.value.trim();

                  if (
                    value === '' ||
                    (/^[0-9]+$/.test(value) &&
                      Number.isSafeInteger(Number(value)))
                  ) {
                    setShiftFilter(value);
                  }
                }}
                style={inputStyle}
              />
            </label>

            <div className="register-date-range">
              <label className="register-filter-field">
                <span>من تاريخ</span>

                <input
                  type="date"
                  value={dateFrom}
                  max={dateTo || undefined}
                  onChange={(e) => setDateFrom(e.target.value)}
                  style={inputStyle}
                />
              </label>

              <label className="register-filter-field">
                <span>إلى تاريخ</span>

                <input
                  type="date"
                  value={dateTo}
                  min={dateFrom || undefined}
                  onChange={(e) => setDateTo(e.target.value)}
                  style={inputStyle}
                />
              </label>
            </div>

            {(dateBasis !== 'created' ||
              shiftFilter !== '' ||
              dateFrom ||
              dateTo ||
              search ||
              searchDraft ||
              selectedUserId) && (
              <button
                type="button"
                onClick={() => {
                  setDateFrom('');
                  setDateTo('');
                  setDateBasis('created');
                  setShiftFilter('');
                  setSearchDraft('');
                  setSearch('');
                  setSelectedUserId('');
                }}
                style={{
                  ...primaryButtonStyle,
                  background: 'rgba(148,163,184,0.12)',
                  border: '1px solid rgba(148,163,184,0.25)',
                  color: '#cbd5e1',
                }}
              >
                مسح الفلتر
              </button>
            )}
          </div>
        </div>

        <div
          className="expenses-body-scroll"
          style={{
            overflow: 'auto',
            minHeight: 0,
            height: '100%',
            maxWidth: '100%',
          }}
        >
          <table
            className="expenses-responsive-table"
            style={{
              width: '100%',
              minWidth: 0,
              borderCollapse: 'collapse',
              direction: 'rtl',
            }}
          >
            <thead>
              <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                <th data-column="id" style={thStyle}>
                  رقم المصروف
                </th>
                <th data-column="title" style={thStyle}>
                  المصروف
                </th>
                <th data-column="category" style={thStyle}>
                  التصنيف
                </th>
                <th data-column="amount" style={thStyle}>
                  المبلغ
                </th>
                <th data-column="account" style={thStyle}>
                  الحساب المالي
                </th>
                <th data-column="user" style={thStyle}>
                  المستخدم
                </th>
                <th data-column="date" style={thStyle}>
                  التاريخ
                </th>
                <th data-column="notes" style={thStyle}>
                  ملاحظات
                </th>
                <th data-column="status" style={thStyle}>
                  الحالة
                </th>
                <th data-column="actions" style={thStyle}>
                  إجراءات
                </th>
              </tr>
            </thead>

            <tbody>
              {loading && (
                <tr>
                  <td colSpan={10} style={{ ...tdStyle, textAlign: 'center' }}>
                    جاري التحميل...
                  </td>
                </tr>
              )}

              {!loading &&
                expenses.map((expense) => (
                  <tr
                    key={expense.id}
                    style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                  >
                    <td
                      data-column="id"
                      data-label="رقم المصروف"
                      style={{
                        ...tdStyle,
                        color: '#fbbf24',
                        fontWeight: 900,
                        direction: 'ltr',
                        textAlign: 'center',
                      }}
                    >
                      #{expense.id}
                    </td>

                    <td
                      data-column="title"
                      data-label="المصروف"
                      style={{ ...tdStyle, fontWeight: 700 }}
                    >
                      {expense.title}
                    </td>
                    <td
                      data-column="category"
                      data-label="التصنيف"
                      style={tdStyle}
                    >
                      {expense.category || '—'}
                    </td>
                    <td
                      data-column="amount"
                      data-label="المبلغ"
                      style={{ ...tdStyle, color: '#f87171', fontWeight: 900 }}
                    >
                      {money(expense.amount)}
                    </td>
                    <td
                      data-column="account"
                      data-label="الحساب المالي"
                      style={tdStyle}
                    >
                      {getPaymentMethodLabel(expense.payment_method)}
                    </td>
                    <td
                      data-column="user"
                      data-label="المستخدم"
                      style={tdStyle}
                    >
                      {expense.created_by_name || '—'}
                    </td>
                    <td
                      data-column="date"
                      data-label="التاريخ"
                      style={{ ...tdStyle, color: '#94a3b8' }}
                    >
                      <div className="invoice-operation-time financial-operation-time">
                        <span className="invoice-operation-created-label">
                          وقت التنفيذ
                        </span>

                        <span className="invoice-operation-created">
                          <bdi dir="ltr">
                            {formatDate(expense.created_at).split(' ')[0] ||
                              '—'}
                          </bdi>

                          <bdi dir="ltr">
                            {formatDate(expense.created_at).split(' ')[1] ||
                              '—'}
                          </bdi>
                        </span>

                        <span
                          className="invoice-operation-shift"
                          data-has-shift={Number(expense.shift_id || 0) > 0}
                        >
                          {Number(expense.shift_id || 0) > 0 ? (
                            <>
                              شفت <bdi dir="ltr">#{expense.shift_id}</bdi>
                            </>
                          ) : (
                            'بدون شفت'
                          )}
                        </span>

                        <span className="invoice-operation-business-date">
                          <span>يوم العمل</span>
                          <bdi dir="ltr">
                            {formatExpenseBusinessDate(expense)}
                          </bdi>
                        </span>
                      </div>
                    </td>
                    <td
                      data-column="notes"
                      data-label="ملاحظات"
                      style={{
                        ...tdStyle,
                        maxWidth: '280px',
                        whiteSpace: 'normal',
                        lineHeight: 1.6,
                        color: expense.notes?.trim() ? '#cbd5e1' : '#64748b',
                      }}
                    >
                      {expense.notes?.trim() || '—'}
                    </td>
                    <td
                      data-column="status"
                      data-label="الحالة"
                      style={tdStyle}
                    >
                      {expense.cancelled_at ? (
                        <div style={{ display: 'grid', gap: '4px' }}>
                          <strong
                            style={{
                              color: '#f87171',
                              fontSize: '12px',
                            }}
                          >
                            ملغي
                          </strong>

                          {expense.cancel_reason && (
                            <span
                              style={{
                                color: '#94a3b8',
                                fontSize: '11px',
                              }}
                            >
                              {expense.cancel_reason}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span
                          style={{
                            color: '#34d399',
                            fontWeight: 900,
                            fontSize: '12px',
                          }}
                        >
                          فعال
                        </span>
                      )}
                    </td>

                    <td
                      data-column="actions"
                      data-label="إجراءات"
                      style={tdStyle}
                    >
                      {Number(expense.update_count || 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => void openExpenseHistory(expense)}
                          style={{
                            height: '34px',
                            padding: '0 12px',
                            marginBottom: '6px',
                            marginInlineEnd: '7px',
                            borderRadius: '9px',
                            border: '1px solid rgba(56,189,248,0.35)',
                            background: 'rgba(56,189,248,0.10)',
                            color: '#7dd3fc',
                            cursor: 'pointer',
                            fontWeight: 800,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          سجل التعديلات ({expense.update_count})
                        </button>
                      )}

                      {canManageExpenses &&
                      !expense.cancelled_at &&
                      !isFeeManagedBySource(expense) &&
                      canUseRecordAction({
                        user: currentUser,
                        recordOwnerId: expense.created_by,
                        recordShiftId: expense.shift_id,
                        openShiftId,
                      }) ? (
                        <div
                          style={{
                            display: 'flex',
                            gap: '7px',
                            flexWrap: 'wrap',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => openEditExpense(expense)}
                            style={{
                              height: '34px',
                              padding: '0 12px',
                              borderRadius: '9px',
                              border: '1px solid rgba(245,158,11,0.35)',
                              background: 'rgba(245,158,11,0.10)',
                              color: '#fbbf24',
                              cursor: 'pointer',
                              fontWeight: 800,
                            }}
                          >
                            تعديل
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setCancelExpenseTarget(expense);
                              setRefundExpenseFee(false);

                              setCancelExpenseReason(
                                `إلغاء مصروف: ${expense.title}`,
                              );

                              setCancelExpensePassword('');
                            }}
                            style={{
                              height: '34px',
                              padding: '0 12px',
                              borderRadius: '9px',
                              border: '1px solid rgba(239,68,68,0.35)',
                              background: 'rgba(239,68,68,0.10)',
                              color: '#fca5a5',
                              cursor: 'pointer',
                              fontWeight: 800,
                            }}
                          >
                            إلغاء
                          </button>
                        </div>
                      ) : Number(expense.update_count || 0) === 0 ? (
                        <span style={{ color: '#64748b' }}>—</span>
                      ) : null}
                    </td>
                  </tr>
                ))}

              {!loading && expenses.length === 0 && (
                <tr>
                  <td
                    colSpan={10}
                    style={{
                      ...tdStyle,
                      textAlign: 'center',
                      color: '#94a3b8',
                      padding: '28px',
                    }}
                  >
                    لا توجد مصروفات مسجلة
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          page={expensesPage}
          totalItems={expensesTotal}
          loading={loading}
          onPageChange={(page) => {
            void loadExpenses(page);
          }}
        />
      </div>

      {editExpenseTarget && (
        <div
          className="theme-modal-overlay expenses-dialog-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000000,
            display: 'grid',
            placeItems: 'center',
            padding: '20px',
            background: 'rgba(2,6,23,0.82)',
          }}
        >
          <div
            className="theme-modal-card expenses-responsive-dialog expenses-edit-dialog"
            style={{
              width: '520px',
              maxWidth: '96vw',
              borderRadius: '18px',
              padding: '20px',
              display: 'grid',
              gap: '13px',
              background: 'var(--bg-soft)',
              border: '1px solid var(--border)',
              color: 'var(--text)',
              direction: 'rtl',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <h3 style={{ margin: 0 }}>تعديل المصروف</h3>

              <button
                type="button"
                onClick={closeEditExpense}
                disabled={updatingExpense}
                style={{
                  width: '34px',
                  height: '34px',
                  borderRadius: '10px',
                  border: '1px solid rgba(255,255,255,0.12)',
                  background: 'rgba(255,255,255,0.05)',
                  color: 'inherit',
                  cursor: 'pointer',
                }}
              >
                ×
              </button>
            </div>

            <div>
              <label style={labelStyle}>اسم المصروف</label>

              <input
                value={editExpenseTitle}
                onChange={(e) => setEditExpenseTitle(e.target.value)}
                disabled={editingFeeExpense}
                style={inputStyle}
              />
            </div>

            <div>
              <label style={labelStyle}>التصنيف</label>

              <input
                value={editExpenseCategory}
                onChange={(e) => setEditExpenseCategory(e.target.value)}
                disabled={editingFeeExpense}
                style={inputStyle}
              />
            </div>

            <div>
              <label style={labelStyle}>المبلغ</label>

              <input
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                value={editExpenseAmount}
                onChange={(e) => {
                  setEditExpenseAmount(e.target.value);
                  setEditExpenseFeeDraft('');
                }}
                style={inputStyle}
              />
            </div>

            <div>
              <label style={labelStyle}>الحساب المالي</label>

              <select
                value={editExpensePaymentMethod}
                onChange={(e) => {
                  setEditExpensePaymentMethod(e.target.value);
                  setEditExpenseFeeDraft('');
                }}
                disabled={editingFeeExpense}
                style={inputStyle}
              >
                {configuredPaymentOptions(
                  isAdmin ? ADMIN_CASH_ACCOUNT_OPTIONS : CASH_ACCOUNT_OPTIONS,
                  paymentMethodSettings,
                  {
                    current: [editExpenseTarget.payment_method || 'store_cash'],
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

            {!editingFeeExpense && (
              <SupplierTransferFeeField
                settings={paymentMethodSettings}
                method={editExpensePaymentMethod}
                amount={editExpenseAmount}
                value={editExpenseFeeDraft}
                onChange={setEditExpenseFeeDraft}
                inputStyle={inputStyle}
                disabled={updatingExpense}
                fractional
              />
            )}

            <div>
              <label style={labelStyle}>ملاحظات</label>

              <textarea
                value={editExpenseNotes}
                onChange={(e) => setEditExpenseNotes(e.target.value)}
                style={{
                  ...inputStyle,
                  minHeight: '75px',
                  height: '75px',
                  paddingTop: '12px',
                }}
              />
            </div>

            {isAdmin && (
              <div>
                <label style={labelStyle}>كلمة مرور المدير</label>

                <input
                  type="password"
                  value={editExpensePassword}
                  onChange={(e) => setEditExpensePassword(e.target.value)}
                  placeholder="كلمة مرور المدير"
                  style={inputStyle}
                />
              </div>
            )}

            <div
              style={{
                display: 'flex',
                gap: '10px',
              }}
            >
              <button
                type="button"
                onClick={() => void confirmUpdateExpense()}
                disabled={updatingExpense}
                style={{
                  ...primaryButtonStyle,
                  flex: 1,
                  opacity: updatingExpense ? 0.6 : 1,
                }}
              >
                {updatingExpense ? 'جاري الحفظ...' : 'حفظ التعديل'}
              </button>

              <button
                type="button"
                onClick={closeEditExpense}
                disabled={updatingExpense}
                style={{
                  height: '44px',
                  padding: '0 18px',
                  borderRadius: '10px',
                  border: '1px solid rgba(255,255,255,0.12)',
                  background: 'rgba(255,255,255,0.05)',
                  color: 'inherit',
                  cursor: 'pointer',
                  fontWeight: 800,
                }}
              >
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}

      {historyExpense && (
        <div
          className="theme-modal-overlay expenses-dialog-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000000,
            display: 'grid',
            placeItems: 'center',
            padding: '20px',
            background: 'rgba(2,6,23,0.82)',
          }}
        >
          <div
            className="theme-modal-card expenses-responsive-dialog expenses-history-dialog"
            style={{
              width: '720px',
              maxWidth: '96vw',
              maxHeight: '90vh',
              overflow: 'hidden',
              borderRadius: '18px',
              padding: '20px',
              display: 'grid',
              gridTemplateRows: 'auto minmax(0, 1fr)',
              gap: '16px',
              background: 'var(--bg-soft)',
              border: '1px solid var(--border)',
              color: 'var(--text)',
              direction: 'rtl',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
              }}
            >
              <div>
                <h3 style={{ margin: 0 }}>
                  سجل تعديلات المصروف #{historyExpense.id}
                </h3>

                <div
                  style={{
                    color: '#94a3b8',
                    marginTop: '6px',
                    fontSize: '13px',
                  }}
                >
                  {historyExpense.title}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setHistoryExpense(null)}
                style={{
                  width: '36px',
                  height: '36px',
                  borderRadius: '10px',
                  border: '1px solid rgba(255,255,255,0.12)',
                  background: 'rgba(255,255,255,0.05)',
                  color: 'inherit',
                  cursor: 'pointer',
                  fontSize: '22px',
                }}
              >
                ×
              </button>
            </div>

            <div
              className="expenses-history-content"
              style={{
                overflowY: 'auto',
                minHeight: 0,
                display: 'grid',
                alignContent: 'start',
                gap: '12px',
              }}
            >
              {historyLoading ? (
                <div style={{ color: '#94a3b8' }}>
                  جاري تحميل سجل التعديلات...
                </div>
              ) : historyRows.length === 0 ? (
                <div style={{ color: '#94a3b8' }}>
                  لا توجد تعديلات فعلية مسجلة لهذا المصروف
                </div>
              ) : (
                historyRows.map((record, index) => {
                  const changes = getExpenseHistoryChanges(record);

                  return (
                    <div
                      key={record.id}
                      style={{
                        border: '1px solid rgba(148,163,184,0.18)',
                        background: 'rgba(148,163,184,0.05)',
                        borderRadius: '14px',
                        padding: '14px',
                        display: 'grid',
                        gap: '12px',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: '10px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <strong style={{ color: '#fbbf24' }}>
                          التعديل رقم {historyRows.length - index}
                        </strong>

                        <span
                          style={{
                            color: '#94a3b8',
                            fontSize: '12px',
                          }}
                        >
                          {formatDate(record.created_at)}
                        </span>
                      </div>

                      <div
                        style={{
                          color: '#cbd5e1',
                          fontSize: '13px',
                          lineHeight: 1.8,
                        }}
                      >
                        تم بواسطة: {record.user_name || 'غير معروف'}
                        {record.approved_by_name && (
                          <div>موافقة المدير: {record.approved_by_name}</div>
                        )}
                      </div>

                      <div
                        style={{
                          display: 'grid',
                          gap: '8px',
                        }}
                      >
                        {changes.map((change) => (
                          <div
                            key={change.label}
                            style={{
                              padding: '10px',
                              background: 'rgba(15,23,42,0.25)',
                              borderRadius: '10px',
                              display: 'grid',
                              gap: '7px',
                            }}
                          >
                            <strong
                              style={{
                                fontSize: '13px',
                                color: '#e2e8f0',
                              }}
                            >
                              {change.label}
                            </strong>

                            <div
                              style={{
                                display: 'grid',
                                gridTemplateColumns:
                                  'repeat(2, minmax(0, 1fr))',
                                gap: '10px',
                                fontSize: '13px',
                              }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <span style={{ color: '#94a3b8' }}>قبل</span>

                                <div
                                  style={{
                                    color: '#fca5a5',
                                    marginTop: '4px',
                                    overflowWrap: 'anywhere',
                                  }}
                                >
                                  {change.before}
                                </div>
                              </div>

                              <div style={{ minWidth: 0 }}>
                                <span style={{ color: '#94a3b8' }}>بعد</span>

                                <div
                                  style={{
                                    color: '#6ee7b7',
                                    marginTop: '4px',
                                    overflowWrap: 'anywhere',
                                  }}
                                >
                                  {change.after}
                                </div>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      <FinancialCancelModal
        open={Boolean(cancelExpenseTarget)}
        title="إلغاء المصروف"
        description={
          cancelExpenseTarget
            ? `${cancelExpenseTarget.title} — ${money(cancelExpenseTarget.amount)}`
            : ''
        }
        reason={cancelExpenseReason}
        password={cancelExpensePassword}
        requirePassword={isAdmin}
        loading={cancellingExpense}
        onReasonChange={setCancelExpenseReason}
        onPasswordChange={setCancelExpensePassword}
        onClose={() => {
          if (cancellingExpense) return;

          setCancelExpenseTarget(null);
          setCancelExpenseReason('');
          setCancelExpensePassword('');
        }}
        onConfirm={() => void confirmCancelExpense()}
      >
        <TransferFeeRefundQuestion
          fee={
            cancelExpenseTarget?.transfer_fee
              ? { amount: cancelExpenseTarget.transfer_fee }
              : null
          }
          value={refundExpenseFee}
          onChange={setRefundExpenseFee}
          disabled={cancellingExpense}
        />
      </FinancialCancelModal>
    </div>
  );
}

function escapeHtml(value: string) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

const labelStyle: React.CSSProperties = {
  display: 'block',
  marginBottom: '8px',
  color: '#cbd5e1',
  fontSize: '14px',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  height: '44px',
  borderRadius: '10px',
  border: '1px solid rgba(255,255,255,0.10)',
  background: 'rgba(255,255,255,0.05)',
  color: '#fff',
  outline: 'none',
  padding: '0 12px',
  textAlign: 'right',
  direction: 'rtl',
  boxSizing: 'border-box',
};

const primaryButtonStyle: React.CSSProperties = {
  border: 'none',
  height: '44px',
  borderRadius: '10px',
  background: 'linear-gradient(135deg, #2563eb, #3b82f6)',
  color: '#fff',
  fontWeight: 800,
  padding: '0 18px',
  cursor: 'pointer',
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
