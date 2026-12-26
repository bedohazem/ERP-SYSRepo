import { useFinancialAccountOptions } from '../../utils/use-payment-method-settings';
import { transferFeeFromDraft } from '../../../shared/transfer-fee-rules';
import TransferFeeRefundQuestion from '../../components/TransferFeeRefundQuestion';
import SupplierTransferFeeField from '../../components/SupplierTransferFeeField';
import { supplierTransferCashTotal } from '../../../shared/supplier-transfer-fee';
import { usePaymentMethodSettings } from '../../utils/use-payment-method-settings';
import { configuredPaymentOptions } from '../../../shared/payment-method-settings';
import { formatStoreExecutionTime } from '../../utils/store-time-display';
import { useEffect, useMemo, useState } from 'react';
import { useAuthStore } from '../../store/auth.store';

import PaginationBar, {
  SYSTEM_PAGE_SIZE,
} from '../../components/PaginationBar';
import { hasUserPermission } from '../../utils/permissions';
import {
  formatPreciseMoney,
  preservePrecision,
  roundMoney,
  roundFinancial,
  hasPositivePreciseAmount,
  preciseAdd,
  preciseSubtract,
} from '../../../shared/money';

function hasRemainingAmount(value: number) {
  return hasPositivePreciseAmount(value);
}

type Supplier = {
  id: number;
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  notes?: string | null;
  total_purchased: number;
  balance: number;
  can_create_opening_balance?: number;
  credit_days: number | null;
  created_at: string;
};

const emptyForm = {
  name: '',
  phone: '',
  email: '',
  address: '',
  notes: '',
  credit_days: '',
};

const SUPPLIER_STATEMENT_PAGE_SIZE = 20;

function activeFeeDraft(
  fee?: { amount: number; cancelled_at?: string | null } | null,
) {
  return Number(fee && !fee.cancelled_at ? fee.amount : 0).toFixed(2);
}

export default function SuppliersPage() {
  const { CASH_ACCOUNT_OPTIONS } = useFinancialAccountOptions();

  const paymentMethodSettings = usePaymentMethodSettings();
  const currentUser = useAuthStore((s) => s.user);
  const isAdmin = currentUser?.role === 'admin';
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [suppliersTotal, setSuppliersTotal] = useState(0);
  const [supplierAging, setSupplierAging] = useState({
    days_0_30: 0,

    days_31_60: 0,

    days_61_90: 0,

    days_90_plus: 0,

    total: 0,
    supplier_credit: 0,

    net_total: 0,
  });

  const [supplierDue, setSupplierDue] = useState({
    overdue: 0,

    due_today: 0,

    due_soon: 0,

    without_due_date: 0,

    total_open: 0,
  });
  const canManagePurchases = hasUserPermission(currentUser, 'purchases.manage');
  const [supplierPage, setSupplierPage] = useState(1);

  const [supplierStatementPage, setSupplierStatementPage] = useState(1);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  const [statementData, setStatementData] = useState<any | null>(null);
  const [financialTraceKey, setFinancialTraceKey] = useState<string | null>(
    null,
  );
  const [openingSupplier, setOpeningSupplier] = useState<Supplier | null>(null);

  const [openingDirection, setOpeningDirection] = useState<
    'payable' | 'receivable'
  >('payable');

  const [openingAmount, setOpeningAmount] = useState('');
  const [openingNotes, setOpeningNotes] = useState('');
  const [savingOpening, setSavingOpening] = useState(false);
  const [statementLoading, setStatementLoading] = useState(false);

  const [paymentSupplier, setPaymentSupplier] = useState<Supplier | null>(null);
  const [advanceSupplier, setAdvanceSupplier] = useState<Supplier | null>(null);

  const [advanceAmount, setAdvanceAmount] = useState('');
  const [advanceFee, setAdvanceFee] = useState('');
  const [advanceMethod, setAdvanceMethod] = useState('store_cash');
  const [advanceNotes, setAdvanceNotes] = useState('');
  const [savingAdvance, setSavingAdvance] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [supplierTransferFee, setSupplierTransferFee] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('store_cash');
  const [paymentNotes, setPaymentNotes] = useState('');
  const [settleFullSupplierBalance, setSettleFullSupplierBalance] =
    useState(false);
  const [savingPayment, setSavingPayment] = useState(false);
  const [paymentAction, setPaymentAction] = useState<{
    mode: 'edit' | 'cancel';
    entry: any;
  } | null>(null);

  const [paymentActionAmount, setPaymentActionAmount] = useState('');
  const [paymentActionSettleFullBalance, setPaymentActionSettleFullBalance] =
    useState(false);
  const [paymentActionMethod, setPaymentActionMethod] = useState('store_cash');

  const [paymentActionNotes, setPaymentActionNotes] = useState('');

  const [refundCancelFee, setRefundCancelFee] = useState(false);

  // رسوم الدفعة أو المقدم أثناء التعديل.
  const [correctionFee, setCorrectionFee] = useState('');

  const [paymentActionReason, setPaymentActionReason] = useState('');

  const [paymentActionPassword, setPaymentActionPassword] = useState('');

  const [paymentActionRequirePassword, setPaymentActionRequirePassword] =
    useState(false);

  const [savingPaymentAction, setSavingPaymentAction] = useState(false);

  const [balanceAction, setBalanceAction] = useState<{
    kind: 'opening' | 'advance';
    mode: 'edit' | 'cancel';
    id: number;
    direction: 'payable' | 'receivable';
    oldAmount: number;
    paymentMethod: string;
    transferFee: { amount: number; cancelled_at?: string | null } | null;
  } | null>(null);

  const [balanceActionAmount, setBalanceActionAmount] = useState('');
  const [balanceActionMethod, setBalanceActionMethod] = useState('store_cash');
  const [balanceActionNotes, setBalanceActionNotes] = useState('');
  const [balanceActionReason, setBalanceActionReason] = useState('');
  const [savingBalanceAction, setSavingBalanceAction] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<Supplier | null>(null);
  const [deletingSupplier, setDeletingSupplier] = useState(false);

  const editingSupplier = useMemo(
    () => suppliers.find((x) => x.id === editingId),
    [suppliers, editingId],
  );

  function isErrorMessage(text: string) {
    return /خطأ|تعذر|فشل|لم يتم|لا يمكن|غير صحيح|مطلوب/.test(text);
  }

  function showMessage(text: string) {
    setMessage(text);

    setTimeout(
      () => setMessage(''),

      isErrorMessage(text) ? 4500 : 1800,
    );
  }

  async function loadSuppliers(page = supplierPage, searchValue = search) {
    setLoading(true);

    try {
      const safePage = Math.max(1, Number(page || 1));

      const result = await window.api.listSuppliers({
        search: searchValue.trim() || undefined,

        limit: SYSTEM_PAGE_SIZE,

        offset: (safePage - 1) * SYSTEM_PAGE_SIZE,
        include_summary: true,
      });

      const total = Number(result.total || 0);

      const totalPages = Math.max(1, Math.ceil(total / SYSTEM_PAGE_SIZE));

      if (safePage > totalPages) {
        setSupplierPage(totalPages);

        await loadSuppliers(totalPages, searchValue);

        return;
      }

      setSuppliers(Array.isArray(result.rows) ? result.rows : []);

      setSuppliersTotal(total);
      setSupplierPage(safePage);
      setSupplierAging({
        days_0_30: Number(result.summary?.aging?.days_0_30 || 0),

        days_31_60: Number(result.summary?.aging?.days_31_60 || 0),

        days_61_90: Number(result.summary?.aging?.days_61_90 || 0),

        days_90_plus: Number(result.summary?.aging?.days_90_plus || 0),

        total: Number(result.summary?.aging?.total || 0),
        supplier_credit: Number(result.summary?.aging?.supplier_credit || 0),

        net_total: Number(result.summary?.aging?.net_total || 0),
      });

      setSupplierDue({
        overdue: Number(result.summary?.due?.overdue || 0),

        due_today: Number(result.summary?.due?.due_today || 0),

        due_soon: Number(result.summary?.due?.due_soon || 0),

        without_due_date: Number(result.summary?.due?.without_due_date || 0),

        total_open: Number(result.summary?.due?.total_open || 0),
      });
    } catch (error) {
      console.error('Failed to load suppliers:', error);

      showMessage('حدث خطأ أثناء تحميل الموردين');

      setSuppliers([]);
      setSuppliersTotal(0);
      setSupplierAging({
        days_0_30: 0,

        days_31_60: 0,

        days_61_90: 0,

        days_90_plus: 0,

        total: 0,
        supplier_credit: 0,

        net_total: 0,
      });

      setSupplierDue({
        overdue: 0,

        due_today: 0,

        due_soon: 0,

        without_due_date: 0,

        total_open: 0,
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const handle = setTimeout(() => {
      setSupplierPage(1);

      void loadSuppliers(1, search);
    }, 250);

    return () => clearTimeout(handle);
  }, [search]);

  function startCreate() {
    setEditingId(null);
    setForm(emptyForm);
  }

  function startEdit(supplier: Supplier) {
    setEditingId(supplier.id);
    setForm({
      name: supplier.name || '',
      phone: supplier.phone || '',
      email: supplier.email || '',
      address: supplier.address || '',
      notes: supplier.notes || '',
      credit_days:
        supplier.credit_days == null ? '' : String(supplier.credit_days),
    });
  }

  async function saveSupplier() {
    if (saving) return;

    if (!form.name.trim()) {
      showMessage('اسم المورد مطلوب');
      return;
    }

    const creditDays =
      form.credit_days.trim() === '' ? null : Number(form.credit_days);

    if (
      creditDays !== null &&
      (!Number.isInteger(creditDays) || creditDays < 0)
    ) {
      showMessage('مدة الائتمان يجب أن تكون صفر أو عدد أيام صحيح موجب');

      return;
    }

    setSaving(true);

    try {
      if (editingId) {
        await window.api.updateSupplier({
          id: editingId,

          name: form.name,

          phone: form.phone,

          email: form.email,

          address: form.address,

          notes: form.notes,

          credit_days: creditDays,
        });

        showMessage('تم تعديل المورد');
      } else {
        await window.api.createSupplier({
          name: form.name,

          phone: form.phone,

          email: form.email,

          address: form.address,

          notes: form.notes,

          credit_days: creditDays,
        });
        showMessage('تم إضافة المورد');
      }

      setForm(emptyForm);
      setEditingId(null);
      await loadSuppliers(supplierPage);
    } catch (error) {
      console.error('Failed to save supplier:', error);

      showMessage(getErrorMessage(error, 'حدث خطأ أثناء حفظ المورد'));
    } finally {
      setSaving(false);
    }
  }

  function requestDeleteSupplier(supplier: Supplier) {
    setDeleteTarget(supplier);
  }

  function cancelDeleteSupplier() {
    if (deletingSupplier) return;
    setDeleteTarget(null);
  }

  async function confirmDeleteSupplier() {
    if (!deleteTarget || deletingSupplier) return;

    const deletedId = deleteTarget.id;

    setDeletingSupplier(true);

    try {
      await window.api.deleteSupplier(deletedId);

      if (statementData?.supplier?.id === deletedId) {
        setStatementData(null);
      }

      if (paymentSupplier?.id === deletedId) {
        setPaymentSupplier(null);
        setPaymentAmount('');
        setPaymentNotes('');
      }

      if (editingId === deletedId) {
        setEditingId(null);
        setForm(emptyForm);
      }

      setDeleteTarget(null);
      showMessage('تم حذف المورد');
      await loadSuppliers(supplierPage);
    } catch (error: any) {
      console.error('Failed to delete supplier:', error);

      showMessage(error?.message || 'حدث خطأ أثناء حذف المورد');
    } finally {
      setDeletingSupplier(false);
    }
  }

  function openOpeningBalance(supplier: Supplier) {
    setOpeningSupplier(supplier);
    setOpeningDirection('payable');
    setOpeningAmount('');
    setOpeningNotes('');
  }

  async function saveOpeningBalance() {
    if (!openingSupplier || savingOpening) return;

    const amount = Number(openingAmount);

    if (!Number.isFinite(amount) || amount <= 0 || !openingNotes.trim()) {
      showMessage('اكتب المبلغ والسبب بشكل صحيح');
      return;
    }

    setSavingOpening(true);

    try {
      await window.api.createSupplierOpeningBalance({
        supplier_id: openingSupplier.id,
        direction: openingDirection,
        amount,
        notes: openingNotes.trim(),
      });

      setOpeningSupplier(null);
      setOpeningAmount('');
      setOpeningNotes('');

      await loadSuppliers();

      showMessage('تم تسجيل الرصيد الافتتاحي بنجاح');
    } catch (error) {
      showMessage(getErrorMessage(error, 'تعذر تسجيل الرصيد الافتتاحي'));
    } finally {
      setSavingOpening(false);
    }
  }

  async function openStatement(supplier: Supplier) {
    setStatementLoading(true);
    setSupplierStatementPage(1);

    try {
      const data = await window.api.getSupplierStatement(supplier.id);
      setStatementData(data);
    } catch (error) {
      console.error('Failed to load supplier statement:', error);
      showMessage('حدث خطأ أثناء تحميل كشف الحساب');
    } finally {
      setStatementLoading(false);
    }
  }

  async function saveSupplierStatementPdf() {
    if (!statementData) return;

    try {
      const supplier = statementData.supplier;
      const summary = statementData.summary;
      const entries = Array.isArray(statementData.entries)
        ? statementData.entries
        : [];

      const safeText = (value: unknown) =>
        String(value ?? '—')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#039;');

      const rowsHtml = entries.length
        ? entries
            .map(
              (entry: any) => `
              <tr>
                <td>${safeText(formatDate(entry.created_at))}</td>
                <td>
                  ${safeText(entry.due_date ? formatDateOnly(entry.due_date) : '—')}
                </td>
                <td>${safeText(entry.title)}</td>
                <td>${entry.debit > 0 ? safeText(money(entry.debit)) : '—'}</td>
                <td>${entry.credit > 0 ? safeText(money(entry.credit)) : '—'}</td>
                <td>${safeText(entry.notes || '—')}</td>
              </tr>
            `,
            )
            .join('')
        : `
        <tr>
          <td colspan="6" style="text-align:center;padding:20px;">
            لا توجد حركات
          </td>
        </tr>
      `;

      const html = `
      <!doctype html>
      <html lang="ar" dir="rtl">
        <head>
          <meta charset="UTF-8" />

          <style>
            * {
              box-sizing: border-box;
            }

            body {
              font-family: Arial, Tahoma, sans-serif;
              direction: rtl;
              margin: 0;
              padding: 28px;
              color: #111827;
              background: #ffffff;
              font-size: 13px;
            }

            .header {
              text-align: center;
              margin-bottom: 24px;
              border-bottom: 2px solid #111827;
              padding-bottom: 14px;
            }

            .header h1 {
              margin: 0 0 8px;
              font-size: 24px;
            }

            .header p {
              margin: 4px 0;
              color: #4b5563;
            }

            .supplier-info {
              display: grid;
              grid-template-columns: repeat(2, 1fr);
              gap: 8px 20px;
              margin-bottom: 20px;
              padding: 14px;
              border: 1px solid #d1d5db;
              border-radius: 8px;
            }

            .summary {
              display: grid;
              grid-template-columns: repeat(4, 1fr);
              gap: 10px;
              margin-bottom: 24px;
            }

            .summary-card {
              border: 1px solid #d1d5db;
              border-radius: 8px;
              padding: 12px;
              text-align: center;
            }

            .summary-card span {
              display: block;
              color: #6b7280;
              margin-bottom: 6px;
              font-size: 12px;
            }

            .summary-card strong {
              font-size: 16px;
            }

            table {
              width: 100%;
              border-collapse: collapse;
              table-layout: fixed;
            }

            th,
            td {
              border: 1px solid #d1d5db;
              padding: 9px 7px;
              text-align: right;
              vertical-align: top;
              word-break: break-word;
            }

            th {
              background: #f3f4f6;
              font-weight: bold;
            }

            th:nth-child(1),
            td:nth-child(1) {
              width: 15%;
            }

            th:nth-child(2),
            td:nth-child(2) {
              width: 15%;
            }

            th:nth-child(3),
            td:nth-child(3) {
              width: 25%;
            }

            th:nth-child(4),
            td:nth-child(4),
            th:nth-child(5),
            td:nth-child(5) {
              width: 12%;
            }

            th:nth-child(6),
            td:nth-child(6) {
              width: 21%;
            }

            .footer {
              margin-top: 20px;
              padding-top: 10px;
              border-top: 1px solid #d1d5db;
              color: #6b7280;
              font-size: 11px;
              text-align: center;
            }

            @page {
              size: A4 landscape;
              margin: 12mm;
            }
          </style>
        </head>

        <body>
          <div class="header">
            <h1>كشف حساب المورد</h1>
            <p>${safeText(supplier?.name)}</p>
            <p>
              تاريخ استخراج الكشف:
              ${safeText(formatDate(new Date().toISOString()))}
            </p>
          </div>

          <div class="supplier-info">
            <div>
              <strong>اسم المورد:</strong>
              ${safeText(supplier?.name)}
            </div>

            <div>
              <strong>الهاتف:</strong>
              ${safeText(supplier?.phone || '—')}
            </div>

            <div>
              <strong>البريد الإلكتروني:</strong>
              ${safeText(supplier?.email || '—')}
            </div>

            <div>
              <strong>العنوان:</strong>
              ${safeText(supplier?.address || '—')}
            </div>
          </div>

          <div class="summary">
            <div class="summary-card">
              <span>صافي المشتريات بعد المرتجعات</span>
              <strong>${safeText(money(summary?.total_purchased || 0))}</strong>
            </div>

            <div class="summary-card">
              <span>المسدد بالدفعات (محاسبيًا)</span>
              <strong>${safeText(money(summary?.total_paid || 0))}</strong>
            </div>

            <div class="summary-card">
                <span>إجمالي مرتجعات الشراء</span>
              <strong>${safeText(money(summary?.total_returns || 0))}</strong>
            </div>

            <div class="summary-card">
              <span>الرصيد الحالي</span>
              <strong>${safeText(money(summary?.balance || 0))}</strong>
            </div>

            <div class="summary-card">
              <span>الفواتير المفتوحة</span>
              <strong>${safeText(summary?.open_purchases || 0)}</strong>
            </div>
          </div>

          <div class="summary">
            <div class="summary-card">
              <span>0 - 30 يوم</span>

              <strong>
                ${safeText(money(summary?.aging?.days_0_30 || 0))}
              </strong>
            </div>

            <div class="summary-card">
              <span>31 - 60 يوم</span>

              <strong>
                ${safeText(money(summary?.aging?.days_31_60 || 0))}
              </strong>
            </div>

            <div class="summary-card">
              <span>61 - 90 يوم</span>

              <strong>
                ${safeText(money(summary?.aging?.days_61_90 || 0))}
              </strong>
            </div>

            <div class="summary-card">
              <span>أكثر من 90 يوم</span>

              <strong>
                ${safeText(money(summary?.aging?.days_90_plus || 0))}
              </strong>
            </div>
          </div>

          <div class="summary">
            <div class="summary-card">
              <span>متأخر السداد</span>

              <strong>
                ${safeText(money(summary?.due?.overdue || 0))}
              </strong>
            </div>

            <div class="summary-card">
              <span>واجب السداد اليوم</span>

              <strong>
                ${safeText(money(summary?.due?.due_today || 0))}
              </strong>
            </div>

            <div class="summary-card">
              <span>واجب السداد خلال 7 أيام</span>

              <strong>
                ${safeText(money(summary?.due?.due_soon || 0))}
              </strong>
            </div>

            <div class="summary-card">
              <span>بدون موعد سداد</span>

              <strong>
                ${safeText(money(summary?.due?.without_due_date || 0))}
              </strong>
            </div>
          </div>

          <table>
            <thead>
              <tr>
                <th>التاريخ</th>
                <th>الاستحقاق</th>
                <th>البيان</th>
                <th>مدين</th>
                <th>دائن</th>
                <th>ملاحظات</th>
              </tr>
            </thead>

            <tbody>
              ${rowsHtml}
            </tbody>
          </table>

          <div class="footer">
            تم إنشاء هذا الكشف من نظام ERP Store
          </div>
        </body>
      </html>
    `;

      const supplierName = String(supplier?.name || 'supplier')
        .replace(/[<>:"/\\|?*]+/g, '-')
        .trim();

      const result = await window.api.savePdfFromHtml({
        html,
        defaultFileName: `كشف-حساب-${supplierName}-${new Date()
          .toISOString()
          .slice(0, 10)}.pdf`,
        landscape: true,
      });

      if (result?.canceled) return;

      showMessage('تم حفظ كشف حساب المورد PDF بنجاح');
    } catch (error) {
      console.error('Failed to save supplier statement PDF:', error);
      showMessage('حدث خطأ أثناء حفظ كشف حساب المورد PDF');
    }
  }

  function openSupplierAdvance(supplier: Supplier) {
    setAdvanceFee('');
    setAdvanceSupplier(supplier);
    setAdvanceAmount('');
    setAdvanceMethod('store_cash');
    setAdvanceNotes('');
  }

  async function saveSupplierAdvance() {
    if (!advanceSupplier || savingAdvance) return;

    const amount = Number(advanceAmount);

    if (!Number.isFinite(amount) || amount <= 0) {
      showMessage('اكتب مبلغ الدفعة المقدمة بشكل صحيح');
      return;
    }

    setSavingAdvance(true);

    try {
      const result = await window.api.createSupplierAdvance({
        supplier_id: advanceSupplier.id,
        amount,
        payment_method: advanceMethod,
        transfer_fee: transferFeeFromDraft(
          paymentMethodSettings,
          advanceMethod,
          roundFinancial(amount),
          advanceFee,
        ),
        notes: advanceNotes.trim() || null,
      });

      const supplierId = advanceSupplier.id;

      setAdvanceSupplier(null);
      setAdvanceAmount('');
      setAdvanceNotes('');

      await loadSuppliers();

      if (statementData?.supplier?.id === supplierId) {
        const data = await window.api.getSupplierStatement(supplierId);
        setStatementData(data);
      }

      showMessage(
        `تم تسجيل مقدم ${money(result.amount)}، والمتاح الجديد ${money(
          result.remaining_credit,
        )}`,
      );
    } catch (error) {
      showMessage(getErrorMessage(error, 'تعذر تسجيل الدفعة المقدمة'));
    } finally {
      setSavingAdvance(false);
    }
  }

  function openSupplierPayment(supplier: Supplier) {
    setSupplierTransferFee('');
    setPaymentSupplier(supplier);

    /*
     * ما نفترضش إن المستخدم
     * يريد تسوية كاملة.
     */
    setPaymentAmount('');

    setSettleFullSupplierBalance(false);

    setPaymentMethod('store_cash');

    setPaymentNotes('');
  }

  async function saveSupplierPayment() {
    if (!paymentSupplier || savingPayment) return;

    const amount = Number(paymentAmount || 0);

    const overpaymentToCredit =
      !settleFullSupplierBalance &&
      roundMoney(amount) > paymentSupplier.balance;

    if (
      !Number.isFinite(amount) ||
      (amount <= 0 && !settleFullSupplierBalance)
    ) {
      showMessage('اكتب مبلغ صحيح');
      return;
    }

    let transferFee: number;
    try {
      transferFee = transferFeeFromDraft(
        paymentMethodSettings,
        paymentMethod,
        roundMoney(amount),
        supplierTransferFee,
      );
      supplierTransferCashTotal(roundMoney(amount), transferFee);
    } catch (error) {
      showMessage(
        error instanceof Error ? error.message : 'رسوم التحويل غير صحيحة',
      );
      return;
    }

    setSavingPayment(true);

    try {
      const result = await window.api.recordSupplierPayment({
        supplier_id: paymentSupplier.id,
        amount,
        overpayment_to_credit: overpaymentToCredit,
        settle_full_balance: settleFullSupplierBalance,
        payment_method: paymentMethod,
        transfer_fee: transferFee,
        notes: paymentNotes.trim() || null,
      });

      showMessage(
        result.overpayment_credit > 0
          ? `تم سداد ${money(result.paid_amount)}، وترحيل ${money(
              result.overpayment_credit,
            )} رصيدًا لصالحنا. المتاح من الزيادة: ${money(
              result.remaining_overpayment_credit,
            )}`
          : result.rounding_adjustment
            ? `تم سداد ${money(result.paid_amount)} بكاش ${money(
                result.cash_amount,
              )}`
            : `تم تسجيل دفعة ${money(result.cash_amount)}`,
      );

      setPaymentSupplier(null);
      setPaymentAmount('');
      setSettleFullSupplierBalance(false);
      setPaymentNotes('');

      await loadSuppliers(supplierPage);

      if (statementData?.supplier?.id === paymentSupplier.id) {
        const data = await window.api.getSupplierStatement(paymentSupplier.id);
        setStatementData(data);
      }
    } catch (error) {
      console.error('Failed to save supplier payment:', error);
      showMessage(getErrorMessage(error, 'حدث خطأ أثناء تسجيل الدفعة'));
    } finally {
      setSavingPayment(false);
    }
  }

  function canManageBalanceAction(entry: any) {
    if (!isAdmin || entry?.cancelled_at) return false;

    if (Number(entry?.opening_balance_id || 0) > 0) {
      return true;
    }

    return (
      entry?.type === 'supplier_account_credit' &&
      Number(entry.account_credit_id || 0) > 0 &&
      ['opening_credit', 'advance_payment'].includes(entry.source_type)
    );
  }

  function openBalanceAction(entry: any, mode: 'edit' | 'cancel') {
    if (!canManageBalanceAction(entry)) return;

    const isPayable = Number(entry.opening_balance_id || 0) > 0;
    const isAdvance = entry.source_type === 'advance_payment';

    const id = Number(
      isPayable ? entry.opening_balance_id : entry.account_credit_id,
    );

    const oldAmount = Number(
      isPayable ? entry.opening_original_amount : entry.source_amount,
    );

    if (!id || !Number.isFinite(oldAmount) || oldAmount <= 0) {
      showMessage('بيانات المستند غير صحيحة');
      return;
    }

    setRefundCancelFee(false);

    setBalanceAction({
      kind: isAdvance ? 'advance' : 'opening',
      transferFee: isAdvance ? (entry.transfer_fee ?? null) : null,
      mode,
      id,
      direction: isPayable ? 'payable' : 'receivable',
      oldAmount,
      paymentMethod: String(entry.payment_method || 'store_cash'),
    });

    setBalanceActionAmount(String(oldAmount));
    setBalanceActionMethod(String(entry.payment_method || 'store_cash'));
    setCorrectionFee(activeFeeDraft(entry.transfer_fee));
    setBalanceActionNotes(String(entry.notes || ''));
    setBalanceActionReason('');
  }

  async function saveBalanceAction() {
    if (!balanceAction || savingBalanceAction) return;

    const reason = balanceActionReason.trim();
    const amount = Number(balanceActionAmount);

    if (!reason) {
      showMessage('سبب التعديل أو الإلغاء مطلوب');
      return;
    }

    if (
      balanceAction.mode === 'edit' &&
      (!Number.isFinite(amount) || amount <= 0)
    ) {
      showMessage('المبلغ الجديد غير صحيح');
      return;
    }

    setSavingBalanceAction(true);

    try {
      if (balanceAction.kind === 'opening') {
        const result = await window.api.changeSupplierOpeningBalance({
          opening_id: balanceAction.id,
          direction: balanceAction.direction,
          mode: balanceAction.mode,
          amount: balanceAction.mode === 'edit' ? amount : undefined,
          notes: balanceActionNotes.trim() || null,
          reason,
        });

        if (!result.success) {
          throw new Error('تعذر معالجة الرصيد الافتتاحي');
        }
      } else if (balanceAction.mode === 'edit') {
        const result = await window.api.updateSupplierAdvance({
          advance_id: balanceAction.id,
          amount,
          payment_method: balanceActionMethod,
          transfer_fee: transferFeeFromDraft(
            paymentMethodSettings,
            balanceActionMethod,
            amount,
            correctionFee,
          ),
          notes: balanceActionNotes.trim() || null,
          reason,
        });

        if (!result.success) {
          throw new Error('تعذر تعديل الدفعة المقدمة');
        }
      } else {
        const result = await window.api.cancelSupplierAdvance({
          advance_id: balanceAction.id,
          refund_transfer_fee: refundCancelFee,
          reason,
        });

        if (!result.ok) {
          throw new Error('تعذر إلغاء الدفعة المقدمة');
        }
      }

      const kind = balanceAction.kind;
      const mode = balanceAction.mode;
      const supplierId = Number(statementData?.supplier?.id || 0);

      setBalanceAction(null);
      setBalanceActionReason('');
      setBalanceActionAmount('');
      setBalanceActionNotes('');

      await loadSuppliers(supplierPage);

      if (supplierId) {
        const data = await window.api.getSupplierStatement(supplierId);
        setStatementData(data);
      }

      showMessage(
        `تم ${mode === 'edit' ? 'تعديل' : 'إلغاء'} ${
          kind === 'opening' ? 'الرصيد الافتتاحي' : 'الدفعة المقدمة'
        } بنجاح`,
      );
    } catch (error) {
      showMessage(getErrorMessage(error, 'تعذر حفظ العملية'));
    } finally {
      setSavingBalanceAction(false);
    }
  }

  function canManageStatementPayment(entry: any) {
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

    /*
     * تعديل/إلغاء دفعة المورد
     * True Admin Only.
     */
    return isAdmin;
  }

  function paymentMethodLabel(value?: string | null) {
    if (!value) return '—';

    return (
      CASH_ACCOUNT_OPTIONS.find((option) => option.value === value)?.label ||
      value
    );
  }

  function getEditablePaymentOutstanding(entry: any) {
    const oldAccountingAmount = preservePrecision(Number(entry?.credit || 0));

    const purchaseId = Number(entry?.purchase_id || 0);

    if (purchaseId) {
      const purchase = statementData?.purchases?.find(
        (row: any) => Number(row.id) === purchaseId,
      );

      return preciseAdd(
        Number(purchase?.remaining_amount || 0),
        oldAccountingAmount,
      );
    }

    return preciseAdd(
      Number(statementData?.supplier?.balance || 0),
      oldAccountingAmount,
    );
  }

  function openPaymentEdit(entry: any) {
    if (!canManageStatementPayment(entry)) {
      return;
    }

    setPaymentAction({
      mode: 'edit',
      entry,
    });

    setPaymentActionAmount(
      String(Number(entry.cash_amount ?? entry.credit ?? 0)),
    );

    setPaymentActionSettleFullBalance(Boolean(entry.settle_full_balance));

    setPaymentActionMethod(String(entry.payment_method || 'store_cash'));
    setCorrectionFee(activeFeeDraft(entry.transfer_fee));

    setPaymentActionNotes(String(entry.notes || ''));

    setPaymentActionReason('');
    setPaymentActionPassword('');

    setPaymentActionRequirePassword(Boolean(entry.requires_admin_password));
  }

  function openPaymentCancel(entry: any) {
    if (!canManageStatementPayment(entry)) {
      return;
    }

    setRefundCancelFee(false);

    setPaymentAction({
      mode: 'cancel',
      entry,
    });

    setPaymentActionAmount('');
    setPaymentActionMethod('store_cash');
    setPaymentActionSettleFullBalance(false);
    setPaymentActionNotes('');
    setPaymentActionReason('');
    setPaymentActionPassword('');

    setPaymentActionRequirePassword(Boolean(entry.requires_admin_password));
  }

  function closePaymentAction() {
    if (savingPaymentAction) return;

    setPaymentAction(null);
    setPaymentActionAmount('');
    setPaymentActionMethod('store_cash');
    setPaymentActionSettleFullBalance(false);
    setPaymentActionNotes('');
    setPaymentActionReason('');
    setPaymentActionPassword('');
    setPaymentActionRequirePassword(false);
  }

  async function savePaymentAction() {
    if (!paymentAction || savingPaymentAction) {
      return;
    }

    const batchId = Number(paymentAction.entry?.batch_id || 0);

    if (!batchId) {
      showMessage('رقم دفعة المورد غير صحيح');
      return;
    }

    if (paymentAction.mode === 'edit') {
      const amount = Number(paymentActionAmount || 0);

      if (
        !Number.isFinite(amount) ||
        (amount <= 0 && !paymentActionSettleFullBalance)
      ) {
        showMessage('اكتب مبلغ دفعة صحيح');

        return;
      }
    }

    if (!paymentActionReason.trim()) {
      showMessage(
        paymentAction.mode === 'edit'
          ? 'سبب تعديل دفعة المورد مطلوب'
          : 'سبب الإلغاء مطلوب',
      );
      return;
    }

    if (paymentActionRequirePassword && !paymentActionPassword.trim()) {
      showMessage('كلمة مرور المدير مطلوبة');
      return;
    }

    setSavingPaymentAction(true);

    try {
      const result =
        paymentAction.mode === 'edit'
          ? await window.api.updateSupplierPayment({
              batch_id: batchId,

              amount: Number(paymentActionAmount),
              settle_full_balance: paymentActionSettleFullBalance,
              payment_method: paymentActionMethod,
              transfer_fee: transferFeeFromDraft(
                paymentMethodSettings,
                paymentActionMethod,
                roundMoney(Number(paymentActionAmount)),
                Number(paymentActionAmount) > 0 ? correctionFee : '',
              ),

              notes: paymentActionNotes.trim() || null,
              reason: paymentActionReason.trim(),
              admin_password: paymentActionRequirePassword
                ? paymentActionPassword
                : undefined,
            })
          : await window.api.cancelSupplierPayment({
              batch_id: batchId,

              refund_transfer_fee: refundCancelFee,

              reason: paymentActionReason.trim(),
              admin_password: paymentActionRequirePassword
                ? paymentActionPassword
                : undefined,
            });

      if (!result.success) {
        const errorMessage =
          result.message ||
          (paymentAction.mode === 'edit'
            ? 'تعذر تعديل دفعة المورد'
            : 'تعذر إلغاء دفعة المورد');

        if (errorMessage.includes('كلمة مرور')) {
          setPaymentActionRequirePassword(true);
        }

        showMessage(errorMessage);

        return;
      }

      const supplierId = Number(statementData?.supplier?.id || 0);

      setPaymentAction(null);
      setPaymentActionAmount('');
      setPaymentActionNotes('');
      setPaymentActionReason('');
      setPaymentActionPassword('');

      setPaymentActionRequirePassword(false);

      await loadSuppliers(supplierPage);

      if (supplierId) {
        const data = await window.api.getSupplierStatement(supplierId);

        setStatementData(data);
      }

      showMessage(
        paymentAction.mode === 'edit'
          ? 'تم تعديل دفعة المورد'
          : 'تم إلغاء دفعة المورد',
      );
    } catch (error) {
      console.error('Failed to process supplier payment:', error);

      showMessage(
        getErrorMessage(
          error,
          paymentAction.mode === 'edit'
            ? 'حدث خطأ أثناء تعديل الدفعة'
            : 'حدث خطأ أثناء إلغاء الدفعة',
        ),
      );
    } finally {
      setSavingPaymentAction(false);
    }
  }

  function InfoCard({ title, value }: { title: string; value: string }) {
    return (
      <div
        className="supplier-info-card"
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

  function formatDate(value?: string | null) {
    return formatStoreExecutionTime(value);
  }

  function getErrorMessage(error: unknown, fallback: string) {
    const raw =
      error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : '';

    const match = raw.match(
      /Error invoking remote method '[^']+': Error: (.*)$/,
    );

    return match?.[1] || raw || fallback;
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

  const selectedFinancialTrace = (statementData?.financial_traces ?? []).find(
    (item: any) => item.key === financialTraceKey,
  );

  return (
    <div
      className="suppliers-responsive-page"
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
            fontWeight: 800,
            boxShadow: '0 18px 40px rgba(0,0,0,0.35)',
            pointerEvents: 'none',
          }}
        >
          {message}
        </div>
      )}

      <div className="glass-card supplier-filter-card" style={cardStyle}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            gap: '14px',
            alignItems: 'center',
            flexWrap: 'wrap',
            direction: 'rtl',
          }}
        >
          <div>
            <h2 style={{ margin: '0 0 6px' }}>إدارة الموردين</h2>
            <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
              إضافة وتعديل بيانات الموردين وتجهيزهم لفواتير الشراء
            </p>
          </div>
        </div>

        <input
          placeholder="بحث باسم المورد / الهاتف / الإيميل / العنوان"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={inputStyle}
        />

        <div
          className="supplier-debt-summary"
          style={{
            display: 'grid',

            gridTemplateColumns:
              'repeat(auto-fit, minmax(min(100%, 145px), 1fr))',

            gap: '8px',
          }}
        >
          <InfoCard
            title="إجمالي الفواتير المفتوحة"
            value={money(supplierAging.total)}
          />

          <InfoCard
            title="أرصدة دائنة للموردين"
            value={money(supplierAging.supplier_credit)}
          />

          <InfoCard
            title="صافي المستحق للموردين"
            value={money(supplierAging.net_total)}
          />

          <InfoCard title="0 - 30 يوم" value={money(supplierAging.days_0_30)} />

          <InfoCard
            title="31 - 60 يوم"
            value={money(supplierAging.days_31_60)}
          />

          <InfoCard
            title="61 - 90 يوم"
            value={money(supplierAging.days_61_90)}
          />

          <InfoCard
            title="أكثر من 90 يوم"
            value={money(supplierAging.days_90_plus)}
          />

          <InfoCard title="متأخر السداد" value={money(supplierDue.overdue)} />

          <InfoCard
            title="واجب السداد اليوم"
            value={money(supplierDue.due_today)}
          />

          <InfoCard
            title="واجب السداد خلال 7 أيام"
            value={money(supplierDue.due_soon)}
          />

          <InfoCard
            title="بدون موعد سداد"
            value={money(supplierDue.without_due_date)}
          />
        </div>
      </div>

      <div className="glass-card supplier-form-card" style={cardStyle}>
        <h3 style={{ margin: 0, textAlign: 'right' }}>
          {editingId ? `تعديل: ${editingSupplier?.name || ''}` : 'إضافة مورد'}
        </h3>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns:
              'repeat(auto-fit, minmax(min(100%, 230px), 1fr))',
            gap: '12px',
          }}
        >
          <Input
            placeholder="اسم المورد"
            value={form.name}
            onChange={(value) => setForm((p) => ({ ...p, name: value }))}
          />

          <Input
            placeholder="رقم الهاتف"
            value={form.phone}
            onChange={(value) => setForm((p) => ({ ...p, phone: value }))}
          />

          <Input
            placeholder="الإيميل"
            value={form.email}
            onChange={(value) => setForm((p) => ({ ...p, email: value }))}
          />

          <Input
            placeholder="العنوان"
            value={form.address}
            onChange={(value) => setForm((p) => ({ ...p, address: value }))}
          />

          <input
            type="number"
            min={0}
            step={1}
            placeholder="مدة الائتمان بالأيام - فارغ = بدون موعد سداد"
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
            style={{
              ...inputStyle,
              gridColumn: '1 / -1',
            }}
          />
        </div>

        <div
          className="supplier-form-actions"
          style={{ display: 'flex', gap: '10px', justifyContent: 'flex-start' }}
        >
          <button
            type="button"
            onClick={saveSupplier}
            disabled={saving}
            style={{
              ...primaryButtonStyle,
              opacity: saving ? 0.6 : 1,
              cursor: saving ? 'not-allowed' : 'pointer',
            }}
          >
            {saving
              ? 'جاري الحفظ...'
              : editingId
                ? 'حفظ التعديل'
                : 'حفظ المورد'}
          </button>

          {editingId && (
            <button
              type="button"
              onClick={startCreate}
              style={secondaryButtonStyle}
            >
              إلغاء التعديل
            </button>
          )}
        </div>
      </div>

      <div
        className="glass-card supplier-list-card"
        style={{
          padding: '18px',
          borderRadius: '18px',
          overflow: 'auto',
          height: '100%',
          minHeight: 0,
          maxWidth: '100%',
          boxSizing: 'border-box',
        }}
      >
        <table
          className="supplier-responsive-table"
          style={{
            width: '100%',
            minWidth: 0,
            borderCollapse: 'collapse',
            direction: 'rtl',
          }}
        >
          <thead>
            <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
              <th data-column="supplier" style={thStyle}>
                المورد
              </th>
              <th data-column="phone" style={thStyle}>
                الهاتف
              </th>
              <th data-column="email" style={thStyle}>
                الإيميل
              </th>
              <th data-column="address" style={thStyle}>
                العنوان
              </th>
              <th data-column="purchased" style={thStyle}>
                إجمالي المشتريات
              </th>
              <th data-column="balance" style={thStyle}>
                الرصيد
              </th>
              <th data-column="days" style={thStyle}>
                مدة الائتمان
              </th>
              <th data-column="actions" style={thStyle}>
                إجراءات
              </th>
            </tr>
          </thead>

          <tbody>
            {loading && (
              <tr>
                <td colSpan={8} style={{ ...tdStyle, textAlign: 'center' }}>
                  جاري التحميل...
                </td>
              </tr>
            )}

            {!loading &&
              suppliers.map((supplier) => (
                <tr
                  key={supplier.id}
                  style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                >
                  <td
                    data-column="supplier"
                    data-label="المورد"
                    style={tdStyle}
                  >
                    <strong>{supplier.name}</strong>
                    {supplier.notes && (
                      <div
                        style={{
                          color: '#94a3b8',
                          fontSize: '12px',
                          marginTop: '4px',
                        }}
                      >
                        {supplier.notes}
                      </div>
                    )}
                  </td>
                  <td data-column="phone" data-label="الهاتف" style={tdStyle}>
                    {supplier.phone || '—'}
                  </td>
                  <td data-column="email" data-label="الإيميل" style={tdStyle}>
                    {supplier.email || '—'}
                  </td>
                  <td
                    data-column="address"
                    data-label="العنوان"
                    style={tdStyle}
                  >
                    {supplier.address || '—'}
                  </td>
                  <td
                    data-column="purchased"
                    data-label="إجمالي المشتريات"
                    style={tdStyle}
                  >
                    {money(supplier.total_purchased)}
                  </td>
                  <td
                    data-column="balance"
                    data-label="الرصيد"
                    style={{
                      ...tdStyle,
                      color: hasPositivePreciseAmount(supplier.balance)
                        ? '#fca5a5'
                        : hasPositivePreciseAmount(-supplier.balance)
                          ? '#fbbf24'
                          : '#6ee7b7',
                      fontWeight: 900,
                    }}
                  >
                    {money(supplier.balance)}
                  </td>
                  <td
                    data-column="days"
                    data-label="مدة الائتمان"
                    style={tdStyle}
                  >
                    {supplier.credit_days == null
                      ? 'بدون موعد سداد'
                      : supplier.credit_days === 0
                        ? 'نفس اليوم'
                        : `${supplier.credit_days} يوم`}
                  </td>
                  <td
                    data-column="actions"
                    data-label="إجراءات"
                    style={tdStyle}
                  >
                    <div
                      style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}
                    >
                      <button
                        type="button"
                        onClick={() => startEdit(supplier)}
                        style={smallButtonStyle}
                      >
                        تعديل
                      </button>

                      <button
                        type="button"
                        onClick={() => requestDeleteSupplier(supplier)}
                        style={{
                          ...smallButtonStyle,
                          borderColor: '#ef4444',
                          color: '#fca5a5',
                          background: 'rgba(239,68,68,0.10)',
                        }}
                      >
                        حذف
                      </button>

                      {canManagePurchases && (
                        <button
                          type="button"
                          onClick={() => openStatement(supplier)}
                          style={smallButtonStyle}
                        >
                          كشف حساب
                        </button>
                      )}

                      {isAdmin && supplier.can_create_opening_balance === 1 && (
                        <button
                          type="button"
                          onClick={() => openOpeningBalance(supplier)}
                          style={smallButtonStyle}
                        >
                          رصيد افتتاحي
                        </button>
                      )}

                      {canManagePurchases &&
                        hasPositivePreciseAmount(supplier.balance) && (
                          <button
                            type="button"
                            onClick={() => openSupplierPayment(supplier)}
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

                      {canManagePurchases && (
                        <button
                          type="button"
                          onClick={() => openSupplierAdvance(supplier)}
                          style={{
                            ...smallButtonStyle,
                            borderColor: '#38bdf8',
                            color: '#7dd3fc',
                          }}
                        >
                          دفعة مقدمة
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}

            {!loading && suppliers.length === 0 && (
              <tr>
                <td
                  colSpan={8}
                  style={{
                    ...tdStyle,
                    textAlign: 'center',
                    color: '#94a3b8',
                    padding: '28px',
                  }}
                >
                  لا يوجد موردين
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <PaginationBar
          page={supplierPage}
          totalItems={suppliersTotal}
          loading={loading}
          onPageChange={(page) => {
            void loadSuppliers(page);
          }}
        />
      </div>
      {statementData && (
        <div
          className="theme-modal-overlay supplier-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card supplier-responsive-dialog supplier-statement-modal"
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
                  كشف حساب: {statementData.supplier?.name}
                </h3>

                <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
                  متابعة فواتير الشراء والدفعات والرصيد الحالي
                </p>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                }}
              >
                {isAdmin && (
                  <button
                    type="button"
                    onClick={saveSupplierStatementPdf}
                    disabled={statementLoading}
                    style={{
                      ...secondaryButtonStyle,
                      opacity: statementLoading ? 0.6 : 1,
                      cursor: statementLoading ? 'not-allowed' : 'pointer',
                    }}
                  >
                    حفظ PDF
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setStatementData(null)}
                  style={closeButtonStyle}
                >
                  ×
                </button>
              </div>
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
                title="صافي المشتريات بعد المرتجعات"
                value={money(statementData.summary.total_purchased)}
              />
              <InfoCard
                title="المسدد بالدفعات (محاسبيًا)"
                value={money(statementData.summary.total_paid)}
              />
              <InfoCard
                title="إجمالي مرتجعات الشراء"
                value={money(statementData.summary.total_returns)}
              />
              <InfoCard
                title="الرصيد الحالي"
                value={money(statementData.summary.balance)}
              />
              <InfoCard
                title="فواتير مفتوحة"
                value={String(statementData.summary.open_purchases)}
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
                أعمار الفواتير المفتوحة قبل خصم الرصيد الدائن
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
                  title="إجمالي الفواتير المفتوحة"
                  value={money(statementData.summary?.aging?.total || 0)}
                />

                <InfoCard
                  title="الرصيد الدائن المتاح من كل المصادر"
                  value={money(
                    statementData.summary?.aging?.supplier_credit || 0,
                  )}
                />

                <InfoCard
                  title="صافي المستحق"
                  value={money(statementData.summary?.aging?.net_total || 0)}
                />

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
                مواعيد سداد الموردين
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
                  title="متأخر السداد"
                  value={money(statementData.summary?.due?.overdue || 0)}
                />

                <InfoCard
                  title="واجب السداد اليوم"
                  value={money(statementData.summary?.due?.due_today || 0)}
                />

                <InfoCard
                  title="واجب السداد خلال 7 أيام"
                  value={money(statementData.summary?.due?.due_soon || 0)}
                />

                <InfoCard
                  title="بدون موعد سداد"
                  value={money(
                    statementData.summary?.due?.without_due_date || 0,
                  )}
                />
              </div>
            </div>

            {hasPositivePreciseAmount(statementData.summary.balance) && (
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
                    openSupplierPayment({
                      id: statementData.supplier.id,
                      name: statementData.supplier.name,
                      phone: statementData.supplier.phone,
                      email: statementData.supplier.email,
                      address: statementData.supplier.address,
                      notes: statementData.supplier.notes,
                      total_purchased: statementData.supplier.total_purchased,
                      balance: statementData.supplier.balance,
                      credit_days:
                        statementData.supplier.credit_days == null
                          ? null
                          : Number(statementData.supplier.credit_days),
                      created_at: statementData.supplier.created_at,
                    })
                  }
                  style={primaryButtonStyle}
                >
                  تسجيل دفعة
                </button>
              </div>
            )}

            <div
              className="supplier-statement-table-wrap"
              style={{
                width: '100%',
                overflowX: 'hidden',
              }}
            >
              <table
                className="supplier-statement-responsive-table"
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
                        (supplierStatementPage - 1) *
                          SUPPLIER_STATEMENT_PAGE_SIZE,

                        supplierStatementPage * SUPPLIER_STATEMENT_PAGE_SIZE,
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

                            {((entry.type === 'supplier_account_credit' &&
                              entry.account_credit_id) ||
                              (entry.type === 'payment' && entry.batch_id)) && (
                              <button
                                type="button"
                                onClick={() =>
                                  setFinancialTraceKey(
                                    entry.type === 'supplier_account_credit'
                                      ? `credit-${entry.account_credit_id}`
                                      : `payment-${entry.batch_id}`,
                                  )
                                }
                                style={{
                                  ...smallButtonStyle,
                                  display: 'block',
                                  marginTop: '7px',
                                }}
                              >
                                سجل الحركة المالي
                              </button>
                            )}

                            {entry.created_by_name && (
                              <div
                                style={{
                                  color: '#94a3b8',
                                  fontSize: '11px',
                                  marginTop: '4px',
                                }}
                              >
                                سُجّل بواسطة: {entry.created_by_name}
                              </div>
                            )}

                            {entry.transfer_fee && (
                              <div
                                style={{
                                  color: 'var(--muted)',
                                  fontSize: '12px',
                                  marginTop: 4,
                                }}
                              >
                                رسوم تحويل:{' '}
                                {Number(entry.transfer_fee.amount).toFixed(2)}{' '}
                                ج.م — مصروف #{entry.transfer_fee.id}
                                {entry.transfer_fee.cancelled_at
                                  ? ' (ملغي)'
                                  : ''}
                              </div>
                            )}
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
                            {paymentMethodLabel(entry.payment_method)}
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
                            {canManageStatementPayment(entry) ||
                            canManageBalanceAction(entry) ? (
                              <div
                                style={{
                                  display: 'flex',
                                  gap: '6px',
                                  flexWrap: 'wrap',
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    canManageStatementPayment(entry)
                                      ? openPaymentEdit(entry)
                                      : openBalanceAction(entry, 'edit')
                                  }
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
                                  onClick={() =>
                                    canManageStatementPayment(entry)
                                      ? openPaymentCancel(entry)
                                      : openBalanceAction(entry, 'cancel')
                                  }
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
              page={supplierStatementPage}
              totalItems={statementData.entries?.length || 0}
              pageSize={SUPPLIER_STATEMENT_PAGE_SIZE}
              loading={statementLoading}
              onPageChange={setSupplierStatementPage}
            />
          </div>
        </div>
      )}

      {financialTraceKey && (
        <div
          className="theme-modal-overlay supplier-dialog-overlay"
          style={{ ...modalOverlayStyle, zIndex: 1000002 }}
        >
          <div
            className="theme-modal-card supplier-responsive-dialog supplier-financial-trace-modal"
            role="dialog"
            aria-label="سجل تتبع الحركة المالية"
            style={{
              ...modalStyle,
              width: 'min(740px, calc(100vw - 24px))',
              maxHeight: '85vh',
              overflowY: 'auto',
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
              <h3 style={{ margin: 0 }}>سجل تتبع الحركة المالية</h3>
              <button
                type="button"
                style={secondaryButtonStyle}
                onClick={() => setFinancialTraceKey(null)}
              >
                إغلاق
              </button>
            </div>

            {selectedFinancialTrace ? (
              <div
                className="supplier-financial-trace-sections"
                style={{
                  display: 'grid',
                  gap: '15px',
                  marginTop: '18px',
                  lineHeight: 1.9,
                }}
              >
                <div>
                  <strong>{selectedFinancialTrace.title}</strong>
                  <div>
                    القيمة المحاسبية الحالية:{' '}
                    {money(selectedFinancialTrace.amount)}
                  </div>
                  {selectedFinancialTrace.cash_amount != null && (
                    <div>
                      النقدية الأصلية للدفعة:{' '}
                      {money(selectedFinancialTrace.cash_amount)}
                    </div>
                  )}
                  <div>
                    الحساب المالي:{' '}
                    {paymentMethodLabel(selectedFinancialTrace.payment_method)}
                  </div>
                  <div>
                    تاريخ الإنشاء:{' '}
                    {formatDate(selectedFinancialTrace.created_at)}
                  </div>
                  <div>
                    سجّلها:{' '}
                    {selectedFinancialTrace.created_by_name || 'غير محدد'}
                  </div>
                  <div>
                    الحالة:{' '}
                    {selectedFinancialTrace.cancelled_at
                      ? 'ملغاة / مستبدلة'
                      : 'فعالة'}
                  </div>
                  {selectedFinancialTrace.cancelled_at && (
                    <div>
                      تاريخ الإلغاء أو الاستبدال:{' '}
                      {formatDate(selectedFinancialTrace.cancelled_at)}
                      {' — '}بواسطة:{' '}
                      {selectedFinancialTrace.cancelled_by_name || 'غير محدد'}
                      {selectedFinancialTrace.cancel_reason
                        ? ` — السبب: ${selectedFinancialTrace.cancel_reason}`
                        : ''}
                    </div>
                  )}
                  {selectedFinancialTrace.replacement_batch_id && (
                    <div>
                      رقم الدفعة البديلة: #
                      {selectedFinancialTrace.replacement_batch_id}
                    </div>
                  )}
                </div>

                <div>
                  <strong>الفواتير المرتبطة والتسويات</strong>
                  {selectedFinancialTrace.allocations.length ? (
                    selectedFinancialTrace.allocations.map((item: any) => (
                      <div
                        key={item.id}
                        style={{
                          borderTop: '1px solid rgba(255,255,255,0.08)',
                          padding: '7px 0',
                        }}
                      >
                        فاتورة #{item.purchase_id}: {money(item.amount)}
                        {' — '}
                        {formatDate(item.created_at)}
                        {' — '}
                        {item.cancelled_at ? 'تسوية معكوسة' : 'تسوية مسجلة'}
                      </div>
                    ))
                  ) : (
                    <div>لا توجد تسويات على فواتير.</div>
                  )}
                </div>

                <div>
                  <strong>حركة النقدية الفعلية</strong>
                  {selectedFinancialTrace.cash_movements.length ? (
                    selectedFinancialTrace.cash_movements.map((item: any) => (
                      <div
                        key={item.id}
                        style={{
                          borderTop: '1px solid rgba(255,255,255,0.08)',
                          padding: '7px 0',
                        }}
                      >
                        {item.direction === 'out' ? 'خارج' : 'داخل'}:{' '}
                        {money(item.amount)}
                        {' — '}
                        {paymentMethodLabel(item.payment_method)}
                        {' — '}
                        {formatDate(item.created_at)}
                        {' — '}
                        {item.actor_name || 'غير محدد'}
                      </div>
                    ))
                  ) : (
                    <div>لا توجد حركة نقدية مباشرة مرتبطة بهذا الرصيد.</div>
                  )}
                </div>

                <div>
                  <strong>سجل الإنشاء والتعديلات والإلغاء</strong>
                  {selectedFinancialTrace.events.length ? (
                    selectedFinancialTrace.events.map((event: any) => (
                      <div
                        key={event.id}
                        style={{
                          borderTop: '1px solid rgba(255,255,255,0.08)',
                          padding: '7px 0',
                        }}
                      >
                        <strong>{event.title}</strong>
                        {' — '}
                        {formatDate(event.created_at)}
                        {' — '}
                        {event.actor_name || 'غير محدد'}
                        {event.old_amount != null
                          ? ` — قبل: ${money(event.old_amount)}`
                          : ''}
                        {event.new_amount != null
                          ? ` — بعد: ${money(event.new_amount)}`
                          : ''}
                        {event.reason ? ` — السبب: ${event.reason}` : ''}
                      </div>
                    ))
                  ) : (
                    <div>لا توجد أحداث مراجعة إضافية مسجلة.</div>
                  )}
                </div>
              </div>
            ) : (
              <p>لم يتم العثور على سجل هذه العملية.</p>
            )}
          </div>
        </div>
      )}

      {paymentAction && (
        <div
          className="theme-modal-overlay supplier-dialog-overlay"
          style={{
            ...modalOverlayStyle,
            zIndex: 999999,
            background: 'rgba(2,6,23,0.72)',
          }}
        >
          <div
            className="theme-modal-card supplier-responsive-dialog supplier-payment-action-modal"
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
                    ? 'تعديل دفعة المورد'
                    : 'إلغاء دفعة المورد'}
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
                className="supplier-payment-edit-fields"
                style={{
                  display: 'grid',
                  gap: '14px',
                }}
              >
                <div style={fieldStyle}>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      cursor: 'pointer',
                      fontWeight: 800,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={paymentActionSettleFullBalance}
                      onChange={(e) => {
                        const checked = e.target.checked;

                        setPaymentActionSettleFullBalance(checked);

                        if (checked) {
                          const outstanding = getEditablePaymentOutstanding(
                            paymentAction.entry,
                          );

                          setPaymentActionAmount(
                            String(roundMoney(outstanding)),
                          );
                        }
                      }}
                    />
                    تسوية كامل الرصيد بعد تعديل الدفعة
                  </label>
                  <label style={labelStyle}>المبلغ الصحيح</label>

                  <input
                    type="number"
                    min={0}

                    value={paymentActionAmount}

                    readOnly={paymentActionSettleFullBalance}

                    onChange={(e) => setPaymentActionAmount(e.target.value)}

                    style={inputStyle}
                    autoFocus
                  />
                  {paymentActionSettleFullBalance && (
                    <div
                      style={{
                        color: '#94a3b8',
                        fontSize: '12px',
                        lineHeight: 1.7,
                      }}
                    >
                      المديونية التي سيتم إقفالها:{' '}
                      {formatPreciseMoney(
                        getEditablePaymentOutstanding(paymentAction.entry),
                      )}
                      {' — '}
                      الكاش الفعلي:{' '}
                      {formatPreciseMoney(
                        roundMoney(
                          getEditablePaymentOutstanding(paymentAction.entry),
                        ),
                      )}{' '}
                      ج.م
                    </div>
                  )}
                </div>

                <div style={fieldStyle}>
                  <label style={labelStyle}>الحساب المالي</label>

                  <select
                    value={paymentActionMethod}
                    onChange={(e) => {
                      setPaymentActionMethod(e.target.value);
                      setCorrectionFee('');
                    }}
                    style={inputStyle}
                  >
                    {configuredPaymentOptions(
                      CASH_ACCOUNT_OPTIONS,
                      paymentMethodSettings,
                      {
                        current: [
                          paymentAction.entry?.payment_method || 'store_cash',
                        ],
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

                <SupplierTransferFeeField
                  settings={paymentMethodSettings}
                  method={paymentActionMethod}
                  value={correctionFee}
                  onChange={setCorrectionFee}
                  amount={paymentActionAmount}
                  inputStyle={inputStyle}
                  disabled={savingPaymentAction}
                />

                <div style={fieldStyle}>
                  <label style={labelStyle}>ملاحظات</label>

                  <input
                    value={paymentActionNotes}
                    onChange={(e) => setPaymentActionNotes(e.target.value)}
                    placeholder="ملاحظات الدفعة"
                    style={inputStyle}
                  />
                </div>

                <div style={fieldStyle}>
                  <label style={labelStyle}>سبب التعديل *</label>

                  <textarea
                    value={paymentActionReason}
                    onChange={(e) => setPaymentActionReason(e.target.value)}
                    placeholder="وضح سبب تعديل الدفعة"
                    maxLength={500}
                    style={{
                      ...inputStyle,
                      minHeight: '90px',
                      resize: 'vertical',
                    }}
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
              </div>
            )}

            {paymentAction.mode === 'cancel' && (
              <TransferFeeRefundQuestion
                fee={paymentAction.entry?.transfer_fee}
                value={refundCancelFee}
                onChange={setRefundCancelFee}
                disabled={savingPaymentAction}
              />
            )}

            {paymentActionRequirePassword && (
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
                  style={inputStyle}
                />
              </div>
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
                إلغاء الدفعة سيعيد المبلغ إلى رصيد المورد ويلغي أثر الدفع من
                الحساب المالي.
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
                style={secondaryButtonStyle}
              >
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}

      {balanceAction && (
        <div
          className="theme-modal-overlay supplier-dialog-overlay"
          style={{
            ...modalOverlayStyle,
            zIndex: 999999,
            background: 'rgba(2,6,23,0.72)',
          }}
        >
          <div
            className="theme-modal-card supplier-responsive-dialog supplier-balance-action-modal"
            style={{
              ...modalStyle,
              width: 'min(480px, calc(100vw - 32px))',
              direction: 'rtl',
            }}
          >
            <h3 style={{ margin: '0 0 8px' }}>
              {balanceAction.mode === 'edit' ? 'تعديل' : 'إلغاء'}{' '}
              {balanceAction.kind === 'advance' ? 'دفعة مقدمة' : 'رصيد افتتاحي'}
            </h3>

            <p style={{ color: '#94a3b8', marginBottom: '18px' }}>
              القيمة الأصلية: {formatPreciseMoney(balanceAction.oldAmount)}
            </p>

            {balanceAction.mode === 'edit' && (
              <div style={{ display: 'grid', gap: '14px' }}>
                <div style={fieldStyle}>
                  <label style={labelStyle}>المبلغ الصحيح</label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={balanceActionAmount}
                    onChange={(e) => setBalanceActionAmount(e.target.value)}
                    style={inputStyle}
                    autoFocus
                  />
                </div>

                {balanceAction.kind === 'advance' && (
                  <div style={fieldStyle}>
                    <label style={labelStyle}>الحساب المالي</label>
                    <select
                      value={balanceActionMethod}
                      onChange={(e) => {
                        setBalanceActionMethod(e.target.value);
                        setCorrectionFee('');
                      }}
                      style={inputStyle}
                    >
                      {configuredPaymentOptions(
                        CASH_ACCOUNT_OPTIONS,
                        paymentMethodSettings,
                        { current: [balanceAction.paymentMethod] },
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
                )}

                {balanceAction.kind === 'advance' && (
                  <SupplierTransferFeeField
                    settings={paymentMethodSettings}
                    method={balanceActionMethod}
                    value={correctionFee}
                    onChange={setCorrectionFee}
                    amount={balanceActionAmount}
                    inputStyle={inputStyle}
                    disabled={savingBalanceAction}
                    fractional
                  />
                )}
                <div style={fieldStyle}>
                  <label style={labelStyle}>ملاحظات</label>
                  <textarea
                    value={balanceActionNotes}
                    onChange={(e) => setBalanceActionNotes(e.target.value)}
                    style={{
                      ...inputStyle,
                      minHeight: '70px',
                      resize: 'vertical',
                    }}
                  />
                </div>
              </div>
            )}

            {balanceAction.mode === 'cancel' && (
              <TransferFeeRefundQuestion
                fee={balanceAction.transferFee}
                value={refundCancelFee}
                onChange={setRefundCancelFee}
                disabled={savingBalanceAction}
              />
            )}

            <div style={{ ...fieldStyle, marginTop: '14px' }}>
              <label style={labelStyle}>
                سبب {balanceAction.mode === 'edit' ? 'التعديل' : 'الإلغاء'}
              </label>

              <textarea
                value={balanceActionReason}
                onChange={(e) => setBalanceActionReason(e.target.value)}
                placeholder="اكتب سبب العملية"
                style={{
                  ...inputStyle,
                  minHeight: '85px',
                  resize: 'vertical',
                }}
                autoFocus={balanceAction.mode === 'cancel'}
              />
            </div>

            <div
              style={{
                marginTop: '14px',
                padding: '12px',
                borderRadius: '10px',
                background: 'rgba(245,158,11,0.08)',
                border: '1px solid rgba(245,158,11,0.2)',
                color: '#fde68a',
                fontSize: '12px',
                lineHeight: 1.8,
              }}
            >
              {balanceAction.kind === 'advance'
                ? 'تعديل الدفعة المقدمة يعكس الحركة النقدية القديمة ويسجل المبلغ الصحيح.'
                : 'تعديل الرصيد الافتتاحي لا ينشئ حركة نقدية أو مخزنية.'}{' '}
              يمكن تعديل المبلغ بعد استخدام جزء من الرصيد، بشرط ألا تقل القيمة
              الجديدة عن المبلغ المستخدم بالفعل. الإلغاء الكامل يظل ممنوعًا حتى
              تحرير كل التسويات المرتبطة.
            </div>

            <div
              style={{
                display: 'flex',
                gap: '10px',
                marginTop: '20px',
              }}
            >
              <button
                type="button"
                onClick={() => void saveBalanceAction()}
                disabled={savingBalanceAction}
                style={{
                  ...primaryButtonStyle,
                  ...(balanceAction.mode === 'cancel'
                    ? {
                        background: 'rgba(239,68,68,0.18)',
                        border: '1px solid rgba(239,68,68,0.35)',
                        color: '#fca5a5',
                      }
                    : {}),
                }}
              >
                {savingBalanceAction
                  ? 'جاري الحفظ...'
                  : balanceAction.mode === 'edit'
                    ? 'حفظ التعديل'
                    : 'تأكيد الإلغاء'}
              </button>

              <button
                type="button"
                onClick={() => setBalanceAction(null)}
                disabled={savingBalanceAction}
                style={secondaryButtonStyle}
              >
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}

      {openingSupplier && (
        <div
          className="theme-modal-overlay supplier-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card supplier-responsive-dialog supplier-opening-modal"
            style={{
              ...modalStyle,
              direction: 'rtl',
              display: 'grid',
              gap: '16px',
              width: 'min(460px, calc(100vw - 32px))',
            }}
          >
            <div>
              <h3 style={{ margin: '0 0 6px' }}>تسجيل رصيد افتتاحي</h3>
              <p style={{ margin: 0, color: '#94a3b8' }}>
                المورد: {openingSupplier.name}
              </p>
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>نوع الرصيد</label>
              <select
                value={openingDirection}
                onChange={(e) =>
                  setOpeningDirection(
                    e.target.value as 'payable' | 'receivable',
                  )
                }
                style={inputStyle}
              >
                <option value="payable">علينا فلوس للمورد</option>
                <option value="receivable">لينا فلوس عند المورد</option>
              </select>
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>المبلغ</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={openingAmount}
                onChange={(e) => setOpeningAmount(e.target.value)}
                style={inputStyle}
                placeholder="0.00"
              />
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>السبب</label>
              <textarea
                value={openingNotes}
                onChange={(e) => setOpeningNotes(e.target.value)}
                style={{
                  ...inputStyle,
                  minHeight: '76px',
                  resize: 'vertical',
                }}
                placeholder="مثال: رصيد سابق من قبل استخدام البرنامج"
              />
            </div>

            <div
              style={{
                padding: '14px',
                borderRadius: '12px',
                background: 'rgba(59,130,246,0.08)',
                border: '1px solid rgba(59,130,246,0.2)',
                display: 'grid',
                gap: '10px',
              }}
            >
              <div>
                الرصيد الحالي: <strong>{money(openingSupplier.balance)}</strong>
              </div>
              <div>
                الرصيد بعد العملية:{' '}
                <strong>
                  {money(
                    preciseAdd(
                      openingSupplier.balance,
                      openingDirection === 'payable'
                        ? Number(openingAmount || 0)
                        : -Number(openingAmount || 0),
                    ),
                  )}
                </strong>
              </div>
              <small style={{ color: '#94a3b8' }}>
                الرصيد الافتتاحي متاح فقط قبل تسجيل أي معاملات مالية على المورد.
              </small>
            </div>

            <div
              style={{
                display: 'flex',
                gap: '10px',
              }}
            >
              <button
                type="button"
                style={primaryButtonStyle}
                disabled={savingOpening}
                onClick={() => void saveOpeningBalance()}
              >
                {savingOpening ? 'جاري الحفظ...' : 'حفظ الرصيد'}
              </button>

              <button
                type="button"
                style={secondaryButtonStyle}
                disabled={savingOpening}
                onClick={() => setOpeningSupplier(null)}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {advanceSupplier && (
        <div
          className="theme-modal-overlay supplier-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card supplier-responsive-dialog supplier-advance-modal"
            style={{
              ...modalStyle,
              direction: 'rtl',
              display: 'grid',
              gap: '16px',
              width: 'min(460px, calc(100vw - 32px))',
            }}
          >
            <div>
              <h3 style={{ margin: '0 0 6px' }}>تسجيل دفعة مقدمة للمورد</h3>
              <p style={{ margin: 0, color: '#94a3b8' }}>
                {advanceSupplier.name}
              </p>
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>المبلغ</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={advanceAmount}
                onChange={(e) => setAdvanceAmount(e.target.value)}
                style={inputStyle}
                placeholder="0.00"
                autoFocus
              />
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>الحساب المالي</label>
              <select
                value={advanceMethod}
                onChange={(e) => {
                  setAdvanceMethod(e.target.value);
                  setAdvanceFee('');
                }}
                style={inputStyle}
              >
                {configuredPaymentOptions(
                  CASH_ACCOUNT_OPTIONS,
                  paymentMethodSettings,
                  { retain: [advanceMethod] },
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
            <SupplierTransferFeeField
              settings={paymentMethodSettings}
              method={advanceMethod}
              fractional
              value={advanceFee}
              onChange={setAdvanceFee}
              amount={advanceAmount}
              inputStyle={inputStyle}
              disabled={savingAdvance}
            />

            <div style={fieldStyle}>
              <label style={labelStyle}>ملاحظات</label>
              <textarea
                value={advanceNotes}
                onChange={(e) => setAdvanceNotes(e.target.value)}
                style={{
                  ...inputStyle,
                  minHeight: '70px',
                  resize: 'vertical',
                }}
                placeholder="مثال: دفعة مقدمة لتوريد بضاعة جديدة"
              />
            </div>

            <div
              style={{
                padding: '14px',
                borderRadius: '12px',
                background: 'rgba(56,189,248,0.08)',
                border: '1px solid rgba(56,189,248,0.2)',
                display: 'grid',
                gap: '8px',
              }}
            >
              <strong>ملخص العملية</strong>
              <span>
                أصل الدفعة المقدمة: {money(Number(advanceAmount || 0))}
              </span>
              <span>
                الرصيد الحالي للمورد: {money(advanceSupplier.balance)}
              </span>
              <span>
                صافي الرصيد المتوقع بعد العملية:{' '}
                {money(advanceSupplier.balance - Number(advanceAmount || 0))}
              </span>
              <small style={{ color: '#94a3b8' }}>
                لو فيه فواتير مفتوحة، سيتم استخدام الرصيد في سدادها أولًا،
                والباقي يظل متاحًا.
              </small>
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                type="button"
                onClick={() => void saveSupplierAdvance()}
                disabled={savingAdvance}
                style={primaryButtonStyle}
              >
                {savingAdvance ? 'جاري الحفظ...' : 'حفظ الدفعة'}
              </button>

              <button
                type="button"
                onClick={() => setAdvanceSupplier(null)}
                disabled={savingAdvance}
                style={secondaryButtonStyle}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {paymentSupplier && (
        <div
          className="theme-modal-overlay supplier-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card supplier-responsive-dialog supplier-payment-modal"
            style={modalStyle}
          >
            <h3 style={{ margin: '0 0 8px' }}>تسجيل دفعة للمورد</h3>

            <p
              style={{ margin: '0 0 18px', color: '#94a3b8', fontWeight: 700 }}
            >
              {paymentSupplier.name}
            </p>

            <div style={{ display: 'grid', gap: '14px' }}>
              <div style={fieldStyle}>
                <label style={labelStyle}>الرصيد الحالي</label>
                <input
                  value={money(paymentSupplier.balance)}
                  readOnly
                  style={{ ...inputStyle, opacity: 0.7 }}
                />
              </div>
              <label
                style={{
                  display: 'flex',
                  gap: '10px',
                  alignItems: 'center',
                  cursor: 'pointer',
                  fontWeight: 800,
                }}
              >
                <input
                  type="checkbox"
                  checked={settleFullSupplierBalance}
                  onChange={(e) => {
                    const checked = e.target.checked;

                    setSettleFullSupplierBalance(checked);

                    if (checked) {
                      setPaymentAmount(
                        String(roundMoney(paymentSupplier.balance)),
                      );
                    } else {
                      setPaymentAmount('');
                    }
                  }}
                />
                تسوية كامل رصيد المورد
              </label>

              <div style={fieldStyle}>
                <label style={labelStyle}>مبلغ الدفعة</label>
                <input
                  type="number"
                  min={0}

                  value={paymentAmount}

                  readOnly={settleFullSupplierBalance}

                  onChange={(e) => setPaymentAmount(e.target.value)}

                  style={inputStyle}
                  autoFocus
                />

                {!settleFullSupplierBalance &&
                  roundMoney(Number(paymentAmount || 0)) >
                    paymentSupplier.balance && (
                    <div
                      style={{
                        color: '#6ee7b7',
                        fontSize: '13px',
                        fontWeight: 800,
                        marginTop: '8px',
                      }}
                    >
                      سيتم ترحيل{' '}
                      {money(
                        preciseSubtract(
                          roundMoney(Number(paymentAmount || 0)),
                          paymentSupplier.balance,
                        ),
                      )}{' '}
                      رصيدًا لصالحنا عند المورد، دون التأثير على الأرباح.
                    </div>
                  )}

                {settleFullSupplierBalance && (
                  <div
                    style={{
                      color: '#94a3b8',
                      fontSize: '12px',
                      lineHeight: 1.7,
                    }}
                  >
                    سيتم إقفال الرصيد المحاسبي بالكامل بقيمة{' '}
                    {formatPreciseMoney(paymentSupplier.balance)}، والكاش الفعلي
                    سيكون{' '}
                    {formatPreciseMoney(roundMoney(paymentSupplier.balance))}.
                  </div>
                )}
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>الحساب المالي</label>
                <select
                  value={paymentMethod}
                  onChange={(e) => {
                    setPaymentMethod(e.target.value);
                    setSupplierTransferFee('');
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
              </div>

              <SupplierTransferFeeField
                settings={paymentMethodSettings}
                method={paymentMethod}
                value={supplierTransferFee}
                onChange={setSupplierTransferFee}
                amount={paymentAmount}
                inputStyle={inputStyle}
                disabled={savingPayment}
              />

              <div style={fieldStyle}>
                <label style={labelStyle}>ملاحظات</label>
                <input
                  placeholder="مثال: دفعة من حساب المورد"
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
                onClick={saveSupplierPayment}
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
                onClick={() => setPaymentSupplier(null)}
                style={secondaryButtonStyle}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div
          className="theme-modal-overlay supplier-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card supplier-responsive-dialog supplier-delete-modal"
            style={modalStyle}
          >
            <h3 style={{ margin: '0 0 10px' }}>تأكيد حذف المورد</h3>

            <p
              style={{ margin: '0 0 18px', color: '#94a3b8', lineHeight: 1.8 }}
            >
              هل أنت متأكد من حذف المورد{' '}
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
              سيتم إخفاء المورد من القائمة، ولن يظهر في البحث العادي.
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
                className="supplier-delete-confirm-button"
                onClick={confirmDeleteSupplier}
                disabled={deletingSupplier}
                style={{
                  ...primaryButtonStyle,
                  background: 'rgba(239,68,68,0.16)',
                  border: '1px solid rgba(239,68,68,0.35)',
                  color: '#fca5a5',
                  opacity: deletingSupplier ? 0.6 : 1,
                  cursor: deletingSupplier ? 'not-allowed' : 'pointer',
                }}
              >
                {deletingSupplier ? 'جاري الحذف...' : 'تأكيد الحذف'}
              </button>

              <button
                type="button"
                onClick={cancelDeleteSupplier}
                disabled={deletingSupplier}
                style={secondaryButtonStyle}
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

function Input({
  placeholder,
  value,
  onChange,
}: {
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <input
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={inputStyle}
    />
  );
}

function money(value: unknown) {
  return formatPreciseMoney(value);
}

const cardStyle: React.CSSProperties = {
  padding: '18px',
  borderRadius: '18px',
  display: 'grid',
  gap: '14px',
  overflow: 'visible',
};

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
  boxSizing: 'border-box',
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

const secondaryButtonStyle: React.CSSProperties = {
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
