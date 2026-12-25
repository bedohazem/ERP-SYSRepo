import {
  useFinancialAccountOptions,
  usePaymentMethodSettings,
} from '../../utils/use-payment-method-settings';
import {
  configuredPaymentOptions,
  isFinancialAccountOpen,
} from '../../../shared/payment-method-settings';
import { useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../../store/auth.store';
import { getPaymentMethodLabel } from '../../utils/payment-method';
import SupplierTransferFeeField from '../../components/SupplierTransferFeeField';
import TransferFeeRefundQuestion from '../../components/TransferFeeRefundQuestion';
import { transferFeeFromDraft } from '../../../shared/transfer-fee-rules';
import FinancialCancelModal from '../../components/FinancialCancelModal';
import MultiSelectFilter from '../../components/MultiSelectFilter';
import PaginationBar, {
  SYSTEM_PAGE_SIZE,
} from '../../components/PaginationBar';
import { formatMoney, roundFinancial } from '../../../shared/money';
import {
  getStoreDateKey,
  getStoreTimeKey,
  parseStoredUtcTimestamp,
  isValidBusinessDate,
} from '../../../shared/business-time';

type CashSummary = {
  total_in: number;
  total_out: number;
  balance: number;
};

type CashAccountBalance = {
  value: string;
  label: string;
  balance: number;
};

type CashMovement = {
  id: number;
  type: string;
  direction: 'in' | 'out';
  amount: number;
  payment_method: string;
  notes: string;
  display_notes?: string | null;
  created_at: string;
  business_date?: string | null;
  accounting_date?: string | null;
  shift_id?: number | null;
  created_by_name?: string;
  reference_id?: number | null;
  reference_type?: string | null;
  cancelled_at?: string | null;
  cancelled_by?: number | null;
  cancel_reason?: string | null;
  replacement_movement_id?: number | null;

  is_corrected_history?: number | null;

  transfer_to_account?: string | null;

  transfer_fee?: number | null;
};

const CASH_TYPE_FILTER_OPTIONS = [
  { value: 'sale', label: 'بيع' },
  {
    value: 'sale_return',
    label: 'مرتجع بيع',
  },
  {
    value: 'sale_exchange',
    label: 'استبدال بيع',
  },
  {
    value: 'purchase_return',
    label: 'مرتجع شراء',
  },
  {
    value: 'customer_payment',
    label: 'دفعة عميل',
  },
  {
    value: 'supplier_payment',
    label: 'دفعة مورد',
  },
  { value: 'expense', label: 'مصروف' },
  { value: 'deposit', label: 'إيداع' },
  { value: 'withdraw', label: 'سحب' },
  {
    value: 'liability_payment',
    label: 'دفعة التزام',
  },
  {
    value: 'transfer',
    label: 'تحويل داخلي',
  },
  {
    value: 'shift_adjustment',
    label: 'تسوية شفت',
  },
];

const CASH_DIRECTION_FILTER_OPTIONS = [
  { value: 'in', label: 'داخل' },
  { value: 'out', label: 'خارج' },
];

export default function CashPage() {
  const currentUser = useAuthStore((s) => s.user);
  const isAdmin = currentUser?.role === 'admin';
  const paymentCatalog = usePaymentMethodSettings();
  const { CASH_ACCOUNT_OPTIONS: cashSummaryAccountOptions } =
    useFinancialAccountOptions();
  const loadSequence = useRef(0);
  useEffect(
    () => () => {
      loadSequence.current++;
    },
    [],
  );
  const [summary, setSummary] = useState<CashSummary | null>(null);
  const [movements, setMovements] = useState<CashMovement[]>([]);
  const [movementsTotal, setMovementsTotal] = useState(0);
  const [movementsPage, setMovementsPage] = useState(1);
  const [cancelMovementTarget, setCancelMovementTarget] =
    useState<CashMovement | null>(null);

  const [cancelMovementReason, setCancelMovementReason] = useState('');

  const [cancelMovementPassword, setCancelMovementPassword] = useState('');

  const [refundMovementFee, setRefundMovementFee] = useState(false);

  const [cancellingMovement, setCancellingMovement] = useState(false);
  const [editMovementTarget, setEditMovementTarget] =
    useState<CashMovement | null>(null);

  const [editMovementType, setEditMovementType] = useState<
    'deposit' | 'withdraw'
  >('deposit');

  const [editMovementAmount, setEditMovementAmount] = useState('');

  const [editMovementAccount, setEditMovementAccount] = useState('store_cash');

  const [editTransferFrom, setEditTransferFrom] = useState('store_cash');

  const [editTransferTo, setEditTransferTo] = useState('owner_cash');

  const [editMovementNotes, setEditMovementNotes] = useState('');

  const [editTransferFeeDraft, setEditTransferFeeDraft] = useState('');

  const [editMovementPassword, setEditMovementPassword] = useState('');

  const [updatingMovement, setUpdatingMovement] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  function showMessage(
    type: 'success' | 'error',
    text: string,
    duration = 1800,
  ) {
    setMessage({ type, text });

    setTimeout(() => {
      setMessage(null);
    }, duration);
  }

  const [movementType, setMovementType] = useState<'deposit' | 'withdraw'>(
    'deposit',
  );
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('store_cash');
  const [drawerBalance, setDrawerBalance] = useState(0);
  const [accountBalances, setAccountBalances] = useState<CashAccountBalance[]>(
    [],
  );
  // ERP_FINANCE_LIFECYCLE_V23C
  const [showDisabledAccounts, setShowDisabledAccounts] = useState(false);
  function isDisabledAccount(code: string) {
    return !isFinancialAccountOpen(paymentCatalog, code);
  }
  // الحساب المعطل لا يستقبل فلوس، ويظهر في السحب والتحويل منه لحد ما رصيده يخلص.
  function entryAccountOptions(current: string[] = []) {
    return configuredPaymentOptions(cashSummaryAccountOptions, paymentCatalog, {
      current: ['store_safe', ...current],
    });
  }
  const fundedAccounts = accountBalances
    .filter((account) => account.balance > 0)
    .map((account) => account.value);
  const accountFilterOptions = entryAccountOptions(
    cashSummaryAccountOptions.map((option) => option.value),
  );
  const hiddenDisabledCount = accountBalances.filter(
    (account) => isDisabledAccount(account.value) && account.balance === 0,
  ).length;
  const visibleAccountBalances = accountBalances.filter(
    (account) =>
      showDisabledAccounts ||
      !isDisabledAccount(account.value) ||
      account.balance !== 0,
  );
  const [totalAccountBalance, setTotalAccountBalance] = useState(0);
  const [notes, setNotes] = useState('');

  const [dateBasis, setDateBasis] = useState<'created' | 'business'>('created');

  const [shiftFilter, setShiftFilter] = useState('');

  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [filterTypes, setFilterTypes] = useState<string[]>([]);

  const [filterDirections, setFilterDirections] = useState<string[]>([]);

  const [filterPaymentMethods, setFilterPaymentMethods] = useState<string[]>(
    [],
  );
  const [search, setSearch] = useState('');

  const [showCorrectedMovements, setShowCorrectedMovements] = useState(false);

  const [manualModalOpen, setManualModalOpen] = useState(false);

  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [transferFromAccount, setTransferFromAccount] = useState('store_cash');
  const [transferToAccount, setTransferToAccount] = useState('owner_cash');
  const [transferAmount, setTransferAmount] = useState('');
  const [transferNotes, setTransferNotes] = useState('');
  const [transferFeeDraft, setTransferFeeDraft] = useState('');
  const [transferring, setTransferring] = useState(false);

  const movementAccountOptions = entryAccountOptions(
    movementType === 'withdraw' ? fundedAccounts : [],
  );
  const transferFromOptions = entryAccountOptions(fundedAccounts);
  const transferToOptions = entryAccountOptions();

  // للعرض فقط؛ الإدخال غير الصحيح بيظهر في خانة الرسوم ويتمنع عند الحفظ.
  const previewTransferFee = (() => {
    try {
      return transferFeeFromDraft(
        paymentCatalog,
        transferFromAccount,
        roundFinancial(Number(transferAmount || 0)),
        transferFeeDraft,
      );
    } catch {
      return 0;
    }
  })();

  function openTransferModal() {
    // الحساب الافتراضي للاستلام ممكن يكون معطل.
    if (!transferToOptions.some((option) => option.value === transferToAccount))
      setTransferToAccount(
        transferToOptions.find((option) => option.value !== transferFromAccount)
          ?.value ?? 'store_cash',
      );
    setTransferModalOpen(true);
  }

  function canManageCashMovement(item: CashMovement) {
    if (!isAdmin) {
      return false;
    }

    if (item.cancelled_at || Number(item.replacement_movement_id || 0) > 0) {
      return false;
    }

    if (
      item.reference_type === 'manual' &&
      (item.type === 'deposit' || item.type === 'withdraw')
    ) {
      return true;
    }

    if (
      item.type === 'transfer' &&
      item.reference_type === 'cash_transfer' &&
      item.direction === 'out'
    ) {
      return true;
    }

    return false;
  }

  async function loadData(
    page = movementsPage,
    includeCorrected = showCorrectedMovements,
  ) {
    const request = ++loadSequence.current;
    setLoading(true);
    const safePage = Math.max(1, Number(page || 1));
    const filters = {
      date_basis: dateBasis,
      shift_id: shiftFilter === '' ? undefined : Number(shiftFilter),
      date_from: dateFrom || undefined,
      date_to: dateTo || undefined,
      types: filterTypes.length > 0 ? filterTypes : undefined,

      directions: filterDirections.length > 0 ? filterDirections : undefined,

      payment_methods:
        filterPaymentMethods.length > 0 ? filterPaymentMethods : undefined,
      search: search || undefined,
    };

    const movementFilters = {
      ...filters,

      include_corrected: includeCorrected,

      limit: SYSTEM_PAGE_SIZE,

      offset: (safePage - 1) * SYSTEM_PAGE_SIZE,
    };
    try {
      const [summaryData, movementsData, accountSummaryRows] =
        await Promise.all([
          window.api.getCashSummary(filters),
          window.api.getCashMovements(movementFilters),
          window.api.getCashAccountBalances(),
        ]);
      if (request !== loadSequence.current) return;
      const totalBalance = roundFinancial(
        accountSummaryRows.reduce((sum, account) => sum + account.balance, 0),
      );

      const drawerAccount = accountSummaryRows.find(
        (account) => account.value === 'store_cash',
      );

      setDrawerBalance(Number(drawerAccount?.balance || 0));
      setAccountBalances(accountSummaryRows);
      setTotalAccountBalance(totalBalance);

      setSummary(summaryData);
      setMovements(Array.isArray(movementsData.rows) ? movementsData.rows : []);
      setMovementsTotal(Number(movementsData.total || 0));
      setMovementsPage(safePage);
    } catch (error) {
      if (request !== loadSequence.current) return;
      console.error(error);
      showMessage('error', 'حدث خطأ أثناء تحميل بيانات الخزنة');
    } finally {
      if (request === loadSequence.current) setLoading(false);
    }
  }

  async function saveCashMovement() {
    const parsedAmount = Number(amount);

    if (!parsedAmount || parsedAmount <= 0) {
      showMessage('error', 'اكتب مبلغ صحيح');
      return;
    }

    const direction = movementType === 'deposit' ? 'in' : 'out';

    if (direction === 'out') {
      const selectedAccountBalance = Number(
        accountBalances.find((account) => account.value === paymentMethod)
          ?.balance || 0,
      );

      if (parsedAmount > selectedAccountBalance) {
        showMessage(
          'error',
          `رصيد ${getPaymentMethodLabel(paymentMethod)} غير كافٍ. الرصيد الحالي ${money(selectedAccountBalance)}`,
        );
        return;
      }
    }

    setSaving(true);

    try {
      await window.api.createCashMovement({
        type: movementType,
        direction,
        amount: parsedAmount,
        payment_method: paymentMethod,
        reference_id: null,
        reference_type: 'manual',
        notes:
          notes.trim() ||
          (movementType === 'deposit' ? 'إيداع يدوي' : 'سحب يدوي'),
      });

      setManualModalOpen(false);
      setMovementType('deposit');
      setAmount('');
      setPaymentMethod('store_cash');
      setNotes('');

      showMessage('success', 'تم حفظ حركة الخزنة بنجاح');
      await loadData(movementsPage);
    } catch (error) {
      console.error(error);

      showMessage(
        'error',
        error instanceof Error && error.message
          ? error.message
          : 'حدث خطأ أثناء حفظ حركة الخزنة. لم يتم تطبيق أي تغييرات.',
        4500,
      );
    } finally {
      setSaving(false);
    }
  }

  async function saveCashTransfer() {
    const parsedAmount = Number(transferAmount || 0);

    if (!parsedAmount || parsedAmount <= 0) {
      showMessage('error', 'اكتب مبلغ صحيح للتحويل');
      return;
    }

    if (transferFromAccount === transferToAccount) {
      showMessage('error', 'لا يمكن التحويل لنفس الحساب');
      return;
    }

    const fromBalance = Number(
      accountBalances.find((account) => account.value === transferFromAccount)
        ?.balance || 0,
    );

    let transferFee: number;

    try {
      transferFee = transferFeeFromDraft(
        paymentCatalog,
        transferFromAccount,
        roundFinancial(parsedAmount),
        transferFeeDraft,
      );
    } catch (error) {
      showMessage(
        'error',
        error instanceof Error ? error.message : 'رسوم التحويل غير صحيحة',
      );
      return;
    }

    if (roundFinancial(parsedAmount + transferFee) > fromBalance) {
      showMessage(
        'error',
        `رصيد ${getPaymentMethodLabel(transferFromAccount)} غير كافٍ${transferFee > 0 ? ' للمبلغ والرسوم' : ''}. الرصيد الحالي ${money(fromBalance)}`,
      );
      return;
    }

    setTransferring(true);

    try {
      await window.api.createCashTransfer({
        from_account: transferFromAccount,
        to_account: transferToAccount,
        amount: parsedAmount,
        transfer_fee: transferFee,
        notes:
          transferNotes.trim() ||
          `تحويل من ${getPaymentMethodLabel(transferFromAccount)} إلى ${getPaymentMethodLabel(transferToAccount)}`,
      });
      setTransferModalOpen(false);
      setTransferFromAccount('store_cash');
      setTransferToAccount('owner_cash');
      setTransferAmount('');
      setTransferNotes('');
      setTransferFeeDraft('');

      showMessage('success', 'تم تحويل المبلغ بين الحسابات بنجاح');
      await loadData(movementsPage);
    } catch (error) {
      console.error(error);
      showMessage(
        'error',

        error instanceof Error && error.message
          ? error.message
          : 'حدث خطأ أثناء تحويل المبلغ. لم يتم تطبيق أي تغييرات.',

        4500,
      );
    } finally {
      setTransferring(false);
    }
  }

  async function confirmCancelCashMovement() {
    if (!cancelMovementTarget || cancellingMovement) return;

    setCancellingMovement(true);

    try {
      const result = await window.api.cancelCashMovement({
        id: cancelMovementTarget.id,
        reason: cancelMovementReason.trim() || 'إلغاء حركة خزنة',
        refund_transfer_fee: refundMovementFee,
        admin_password: cancelMovementPassword,
      });

      if (!result?.success) {
        showMessage(
          'error',

          result?.message || 'تعذر إلغاء حركة الخزنة. لم يتم تطبيق أي تغييرات.',

          4500,
        );
        return;
      }

      setCancelMovementTarget(null);
      setCancelMovementReason('');
      setCancelMovementPassword('');

      showMessage('success', 'تم إلغاء حركة الخزنة');

      await loadData(movementsPage);
    } catch (error: any) {
      showMessage(
        'error',

        error?.message ||
          'حدث خطأ أثناء إلغاء حركة الخزنة. لم يتم تطبيق أي تغييرات.',

        4500,
      );
    } finally {
      setCancellingMovement(false);
    }
  }

  function openEditCashMovement(item: CashMovement) {
    setEditMovementTarget(item);

    setEditMovementAmount(String(Number(item.amount || 0)));

    setEditMovementNotes(item.notes || '');

    setEditMovementPassword('');

    if (item.type === 'transfer') {
      setEditTransferFrom(item.payment_method || 'store_cash');

      setEditTransferTo(item.transfer_to_account || 'owner_cash');

      setEditTransferFeeDraft(Number(item.transfer_fee || 0).toFixed(2));

      return;
    }

    setEditMovementType(item.type === 'withdraw' ? 'withdraw' : 'deposit');

    setEditMovementAccount(item.payment_method || 'store_cash');
  }

  function closeEditCashMovement() {
    if (updatingMovement) return;

    setEditMovementTarget(null);
    setEditMovementAmount('');
    setEditMovementNotes('');
    setEditMovementPassword('');
  }

  async function confirmUpdateCashMovement() {
    if (!editMovementTarget || updatingMovement) {
      return;
    }

    const amount = Number(editMovementAmount || 0);

    if (!Number.isFinite(amount) || amount <= 0) {
      showMessage('error', 'اكتب مبلغ صحيح');

      return;
    }

    if (!editMovementPassword.trim()) {
      showMessage('error', 'اكتب كلمة مرور المدير');

      return;
    }

    const isTransfer =
      editMovementTarget.type === 'transfer' &&
      editMovementTarget.reference_type === 'cash_transfer';

    if (isTransfer && editTransferFrom === editTransferTo) {
      showMessage('error', 'لا يمكن التحويل لنفس الحساب');

      return;
    }

    setUpdatingMovement(true);

    try {
      const result = await window.api.updateCashMovement({
        id: editMovementTarget.id,

        amount,

        ...(isTransfer
          ? {
              from_account: editTransferFrom,

              to_account: editTransferTo,

              transfer_fee: transferFeeFromDraft(
                paymentCatalog,
                editTransferFrom,
                roundFinancial(amount),
                editTransferFeeDraft,
              ),
            }
          : {
              type: editMovementType,

              payment_method: editMovementAccount,
            }),

        notes: editMovementNotes.trim() || null,
        admin_password: editMovementPassword,
      });

      if (!result.success) {
        showMessage(
          'error',

          result.message || 'تعذر تعديل حركة الخزنة. لم يتم تطبيق أي تغييرات.',

          4500,
        );

        return;
      }

      closeEditCashMovement();

      showMessage(
        'success',
        isTransfer ? 'تم تعديل التحويل' : 'تم تعديل حركة الخزنة',
      );

      await loadData(movementsPage);
    } catch (error) {
      showMessage(
        'error',

        error instanceof Error
          ? error.message
          : 'تعذر تعديل حركة الخزنة. لم يتم تطبيق أي تغييرات.',

        4500,
      );
    } finally {
      setUpdatingMovement(false);
    }
  }

  function handleCreateMovement() {
    void saveCashMovement();
  }

  useEffect(() => {
    setMovementsPage(1);
  }, [
    dateBasis,
    shiftFilter,
    dateFrom,
    dateTo,
    filterTypes,
    filterDirections,
    filterPaymentMethods,
    search,
    showCorrectedMovements,
  ]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      void loadData(movementsPage, showCorrectedMovements);
    }, 200);

    return () => {
      window.clearTimeout(handle);
      loadSequence.current++;
    };
  }, [
    paymentCatalog,
    movementsPage,
    dateBasis,
    shiftFilter,
    dateFrom,
    dateTo,
    filterTypes,
    filterDirections,
    filterPaymentMethods,
    search,
    showCorrectedMovements,
  ]);

  useEffect(() => {
    function handleCashShiftChanged() {
      void loadData(movementsPage, showCorrectedMovements);
    }

    window.addEventListener('cash-shift-changed', handleCashShiftChanged);

    return () => {
      window.removeEventListener('cash-shift-changed', handleCashShiftChanged);
    };
  }, [
    movementsPage,
    showCorrectedMovements,
    dateBasis,
    shiftFilter,
    dateFrom,
    dateTo,
    filterTypes,
    filterDirections,
    filterPaymentMethods,
    search,
  ]);

  function getTypeLabel(type: string) {
    switch (type) {
      case 'sale':
        return 'بيع';
      case 'sale_return':
        return 'مرتجع بيع';
      case 'sale_exchange':
        return 'استبدال بيع';
      case 'customer_payment':
        return 'دفعة عميل';
      case 'supplier_payment':
        return 'دفعة مورد';
      case 'expense':
        return 'مصروف';
      case 'withdraw':
        return 'سحب';
      case 'deposit':
        return 'إيداع';
      case 'liability_payment':
        return 'دفعة التزام';
      case 'transfer':
        return 'تحويل داخلي';
      case 'purchase_return':
        return 'مرتجع شراء';
      case 'shift_adjustment':
        return 'تسوية شفت';

      default:
        return type;
    }
  }

  function formatDate(value?: string) {
    const timestamp = parseStoredUtcTimestamp(value);

    if (timestamp === null) {
      return '—';
    }

    const date = getStoreDateKey(timestamp).split('-').reverse().join('/');

    return date + ' ' + getStoreTimeKey(timestamp);
  }

  function formatAccountingDate(item: CashMovement) {
    const date = item.accounting_date ?? item.business_date;

    return isValidBusinessDate(date)
      ? date.split('-').reverse().join('/')
      : '—';
  }

  function formatMovementShift(item: CashMovement) {
    return Number(item.shift_id || 0) > 0
      ? 'شفت #' + item.shift_id
      : 'بدون شفت';
  }

  function money(value: unknown) {
    return formatMoney(value);
  }

  function getLocalDateKey(date: Date) {
    return getStoreDateKey(date.getTime());
  }

  async function getAllCashMovementsForPrint() {
    const batchSize = 200;

    const baseFilters = {
      date_basis: dateBasis,
      shift_id: shiftFilter === '' ? undefined : Number(shiftFilter),
      date_from: dateFrom || undefined,
      date_to: dateTo || undefined,
      include_corrected: showCorrectedMovements,
      types: filterTypes.length > 0 ? filterTypes : undefined,

      directions: filterDirections.length > 0 ? filterDirections : undefined,

      payment_methods:
        filterPaymentMethods.length > 0 ? filterPaymentMethods : undefined,

      search: search || undefined,
    };

    const firstResult = await window.api.getCashMovements({
      ...baseFilters,
      limit: batchSize,
      offset: 0,
    });

    const allMovements: CashMovement[] = Array.isArray(firstResult.rows)
      ? [...firstResult.rows]
      : [];

    const total = Number(firstResult.total || 0);

    for (let offset = batchSize; offset < total; offset += batchSize) {
      const result = await window.api.getCashMovements({
        ...baseFilters,
        limit: batchSize,
        offset,
      });

      if (Array.isArray(result.rows)) {
        allMovements.push(...result.rows);
      }
    }

    return showCorrectedMovements
      ? allMovements
      : allMovements.filter((item) => !item.cancelled_at);
  }

  async function printCashReport() {
    let printMovements: CashMovement[] = [];

    try {
      printMovements = await getAllCashMovementsForPrint();
    } catch (error) {
      console.error('Failed to load cash movements for print:', error);
      showMessage('error', 'حدث خطأ أثناء تجهيز كشف الخزنة للطباعة');
      return;
    }

    const filtersText = [
      dateBasis === 'created'
        ? 'أساس التاريخ: تاريخ التنفيذ'
        : 'أساس التاريخ: يوم العمل',

      shiftFilter === ''
        ? null
        : Number(shiftFilter) === 0
          ? 'الشفت: بدون شفت'
          : 'الشفت: #' + shiftFilter,
      dateFrom ? `من تاريخ: ${dateFrom}` : null,
      dateTo ? `إلى تاريخ: ${dateTo}` : null,
      filterTypes.length > 0
        ? `نوع العملية: ${filterTypes
            .map((item) => getTypeLabel(item))
            .join('، ')}`
        : null,

      filterDirections.length > 0
        ? `الاتجاه: ${filterDirections
            .map((item) => (item === 'in' ? 'داخل' : 'خارج'))
            .join('، ')}`
        : null,

      filterPaymentMethods.length > 0
        ? `الحساب المالي: ${filterPaymentMethods
            .map((item) => getPaymentMethodLabel(item))
            .join('، ')}`
        : null,
      search.trim() ? `بحث: ${search.trim()}` : null,
    ].filter(Boolean);

    const accountCardsHtml = accountBalances
      .map(
        (account) => `
          <div class="card">
            <div class="card-title">${escapeHtml(account.label)}</div>
            <div class="card-value ${account.balance >= 0 ? 'in' : 'out'}">
              ${money(account.balance)}
            </div>
          </div>
        `,
      )
      .join('');

    const rowsHtml = printMovements
      .map(
        (item) => `
          <tr>
            <td>${getTypeLabel(item.type)}</td>
            <td class="${item.direction === 'in' ? 'in' : 'out'}">
              ${item.direction === 'in' ? 'داخل' : 'خارج'}
            </td>
            <td class="${item.direction === 'in' ? 'in' : 'out'}">
              ${money(item.amount)}
            </td>
            <td>${escapeHtml(getPaymentMethodLabel(item.payment_method))}</td>
            <td>${escapeHtml(item.display_notes || item.notes || '—')}</td>
            <td>${escapeHtml(item.created_by_name || '—')}</td>
            <td>${formatDate(item.created_at)}<br>${escapeHtml(formatMovementShift(item))}<br>يوم العمل: ${formatAccountingDate(item)}</td>
          </tr>
        `,
      )
      .join('');

    const html = `
      <!doctype html>
      <html lang="ar" dir="rtl">
        <head>
          <meta charset="UTF-8" />
          <title>كشف الخزنة</title>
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
              line-height: 1.7;
            }

            .summary {
              display: grid;
              grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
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

            .in {
              color: #047857;
              font-weight: 900;
            }

            .out {
              color: #b91c1c;
              font-weight: 900;
            }

            .filters {
              border: 1px solid #e5e7eb;
              border-radius: 12px;
              padding: 12px;
              background: #f9fafb;
              margin-bottom: 18px;
              color: #374151;
              font-size: 13px;
              line-height: 1.8;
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

              .no-print {
                display: none;
              }
            }
          </style>
        </head>

        <body>
          <div class="header">
            <div>
              <h1>كشف حركة الخزنة</h1>
              <div class="muted">
                ERP Store<br />
                تاريخ الطباعة: ${formatDate(new Date().toISOString())}
              </div>
            </div>

            <div class="muted">
              المستخدم: ${escapeHtml(currentUser?.name || '—')}<br />
              عدد الحركات: ${printMovements.length}
            </div>
          </div>

          <div class="summary">
            <div class="card">
              <div class="card-title">إجمالي أرصدة الحسابات</div>
              <div class="card-value">${money(totalAccountBalance)}</div>
            </div>

            ${accountCardsHtml}
          </div>

          <div class="summary">
            <div class="card">
              <div class="card-title">إجمالي الداخل حسب الفلتر</div>
              <div class="card-value in">${money(summary?.total_in)}</div>
            </div>

            <div class="card">
              <div class="card-title">إجمالي الخارج حسب الفلتر</div>
              <div class="card-value out">${money(summary?.total_out)}</div>
            </div>

            <div class="card">
              <div class="card-title">الرصيد حسب الفلتر</div>
              <div class="card-value">${money(summary?.balance)}</div>
            </div>
          </div>

          <div class="filters">
            ${
              filtersText.length
                ? filtersText
                    .map((item) => `<div>${escapeHtml(String(item))}</div>`)
                    .join('')
                : '<div>بدون فلاتر</div>'
            }
          </div>

          ${
            printMovements.length
              ? `
                <table>
                  <thead>
                    <tr>
                      <th>النوع</th>
                      <th>الحركة</th>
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
              : '<div class="empty">لا توجد حركات خزنة مطابقة للفلتر</div>'
          }

          <div class="footer">
            <div>تم إنشاء التقرير من نظام ERP Store</div>
            <div>صفحة الخزنة</div>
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
      console.error('Failed to print cash report:', error);
      showMessage('error', 'تعذر فتح نافذة الطباعة');
    }
  }

  const hasCashFilters =
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    dateBasis !== 'created' ||
    shiftFilter !== '' ||
    filterTypes.length > 0 ||
    filterDirections.length > 0 ||
    filterPaymentMethods.length > 0 ||
    Boolean(search.trim()) ||
    showCorrectedMovements;

  return (
    <div
      className="cash-responsive-page"
      style={{
        display: 'grid',
        gap: '12px',
        height: '100%',
        minHeight: 0,
        overflow: 'hidden',
        gridTemplateRows: 'auto auto auto minmax(0, 1fr)',
      }}
    >
      <style>
        {`
          .cash-body-scroll {
            scrollbar-width: none;
            -ms-overflow-style: none;
          }

          .cash-body-scroll::-webkit-scrollbar {
            width: 0;
            height: 0;
            display: none;
          }

          .cash-reversed-row td {
            opacity: 0.62;
            text-decoration-line: line-through;
            text-decoration-thickness: 1px;
            text-decoration-color: rgba(203, 213, 225, 0.55);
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
            fontWeight: 800,
            boxShadow: '0 18px 40px rgba(0,0,0,0.35)',
            pointerEvents: 'none',
          }}
        >
          {message.text}
        </div>
      )}

      <div
        className="cash-account-balances"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: '10px',
          minHeight: 0,
        }}
      >
        <SummaryCard
          title={
            isAdmin ? 'إجمالي أرصدة الحسابات' : 'إجمالي أرصدة الحسابات المتاحة'
          }
          value={money(totalAccountBalance)}
          color="#facc15"
          border="rgba(250,204,21,0.35)"
        />

        {visibleAccountBalances.map((account) => (
          <SummaryCard
            key={account.value}
            title={
              account.label +
              (isDisabledAccount(account.value) ? ' (معطل)' : '')
            }
            value={money(account.balance)}
            color={account.balance >= 0 ? '#34d399' : '#f87171'}
            border={
              account.balance >= 0
                ? 'rgba(34,197,94,0.25)'
                : 'rgba(239,68,68,0.25)'
            }
          />
        ))}
      </div>

      {/* ERP_FINANCE_REGRESSION_V23E */}
      {hiddenDisabledCount > 0 && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-start',
            direction: 'rtl',
          }}
        >
          <button
            type="button"
            aria-pressed={showDisabledAccounts}
            onClick={() => setShowDisabledAccounts((previous) => !previous)}
            style={{
              ...secondaryButtonStyle,
              height: '30px',
              padding: '0 12px',
              fontSize: '12px',
              color: 'var(--text)',
              background: 'var(--bg-soft)',
              border: '1px solid var(--border)',
            }}
          >
            {showDisabledAccounts ? 'إخفاء' : 'إظهار'} الحسابات المعطلة بدون
            رصيد ({hiddenDisabledCount})
          </button>
        </div>
      )}

      <div
        className="cash-summary-toolbar"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'stretch',
          gap: '10px',
          direction: 'rtl',
        }}
      >
        <div
          className="cash-filter-summary"
          style={{
            display: 'flex',
            gap: '8px',
            flexWrap: 'wrap',
          }}
        >
          <SummaryCard
            title="داخل حسب الفلتر"
            value={money(summary?.total_in)}
            color="#34d399"
            border="rgba(34,197,94,0.20)"
            compact
          />

          <SummaryCard
            title="خارج حسب الفلتر"
            value={money(summary?.total_out)}
            color="#f87171"
            border="rgba(239,68,68,0.20)"
            compact
          />

          <SummaryCard
            title="صافي الحركات حسب الفلتر"
            value={money(summary?.balance)}
            color="#60a5fa"
            border="rgba(37,99,235,0.20)"
            compact
          />
        </div>

        <div
          className="cash-toolbar-actions"
          style={{
            display: 'flex',
            gap: '8px',
            alignItems: 'center',
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={openTransferModal}
            style={{
              ...primaryButtonStyle,
              width: '150px',
              height: '38px',
              padding: '0 10px',
              fontSize: '12px',
              borderRadius: '10px',
              background: 'rgba(96,165,250,0.14)',
              border: '1px solid rgba(96,165,250,0.32)',
              color: '#93c5fd',
            }}
          >
            نقل بين الحسابات
          </button>

          <button
            type="button"
            onClick={() => setManualModalOpen(true)}
            style={{
              ...primaryButtonStyle,
              width: '130px',
              height: '38px',
              padding: '0 10px',
              fontSize: '12px',
              borderRadius: '10px',
            }}
          >
            + حركة يدوية
          </button>
        </div>
      </div>

      <div
        className="glass-card cash-filter-card"
        style={{
          padding: '8px 10px',
          borderRadius: '14px',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
          gap: '8px',
          alignItems: 'end',
          minHeight: '52px',

          position: 'relative',
          zIndex: 50,
          overflow: 'visible',
        }}
      >
        <Field label="أساس التاريخ">
          <select
            value={dateBasis}
            onChange={(e) =>
              setDateBasis(
                e.target.value === 'business' ? 'business' : 'created',
              )
            }
            style={{ ...inputStyle, height: '36px' }}
          >
            <option value="created">تاريخ التنفيذ</option>
            <option value="business">يوم العمل</option>
          </select>
        </Field>

        <Field label="الشفت (0 = بدون شفت)">
          <input
            type="text"
            inputMode="numeric"
            placeholder="كل الشفتات"
            value={shiftFilter}
            onChange={(e) => {
              const value = e.target.value.trim();

              if (
                value === '' ||
                (/^[0-9]+$/.test(value) && Number.isSafeInteger(Number(value)))
              ) {
                setShiftFilter(value);
              }
            }}
            style={{ ...inputStyle, height: '36px' }}
          />
        </Field>

        <div className="cash-register-date-range">
          <Field label="من تاريخ">
            <input
              type="date"
              aria-label="من تاريخ"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              style={{ ...inputStyle, height: '36px' }}
            />
          </Field>

          <Field label="إلى تاريخ">
            <input
              type="date"
              aria-label="إلى تاريخ"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              style={{ ...inputStyle, height: '36px' }}
            />
          </Field>
        </div>

        <MultiSelectFilter
          label="النوع"
          allLabel="كل الأنواع"
          options={CASH_TYPE_FILTER_OPTIONS}
          selected={filterTypes}
          onChange={setFilterTypes}
          controlStyle={{
            ...inputStyle,
            height: '36px',
          }}
        />

        <MultiSelectFilter
          label="الاتجاه"
          allLabel="كل الاتجاهات"
          options={CASH_DIRECTION_FILTER_OPTIONS}
          selected={filterDirections}
          onChange={setFilterDirections}
          controlStyle={{
            ...inputStyle,
            height: '36px',
          }}
        />

        <MultiSelectFilter
          label="الحساب"
          allLabel="كل الحسابات"
          options={accountFilterOptions}
          selected={filterPaymentMethods}
          onChange={setFilterPaymentMethods}
          controlStyle={{
            ...inputStyle,
            height: '36px',
          }}
        />

        <Field label="بحث">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ملاحظات / مستخدم"
            style={{ ...inputStyle, height: '36px' }}
          />
        </Field>

        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            height: '36px',
            padding: '0 10px',
            borderRadius: '10px',
            border: '1px solid rgba(148,163,184,0.24)',
            background: showCorrectedMovements
              ? 'rgba(96,165,250,0.12)'
              : 'rgba(255,255,255,0.03)',
            color: '#cbd5e1',
            fontSize: '12px',
            fontWeight: 800,
            cursor: 'pointer',
            userSelect: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          <input
            type="checkbox"
            checked={showCorrectedMovements}
            onChange={(e) => {
              setShowCorrectedMovements(e.target.checked);
            }}
            style={{
              width: '16px',
              height: '16px',
              cursor: 'pointer',
            }}
          />

          <span>إظهار الحركات المصححة</span>
        </label>

        <div
          className="cash-filter-actions"
          style={{ display: 'flex', gap: '6px' }}
        >
          {hasCashFilters && (
            <button
              type="button"
              onClick={() => {
                setDateFrom('');
                setDateTo('');
                setDateBasis('created');
                setShiftFilter('');
                setFilterTypes([]);
                setFilterDirections([]);
                setFilterPaymentMethods([]);
                setSearch('');
                setShowCorrectedMovements(false);
                setMovementsPage(1);
              }}
              style={{
                ...secondaryButtonStyle,
                height: '36px',
                padding: '0 12px',
              }}
            >
              مسح الفلتر
            </button>
          )}
          <button
            type="button"
            onClick={() => void printCashReport()}
            style={{
              ...primaryButtonStyle,
              width: '130px',
              height: '38px',
              padding: '0 10px',
              fontSize: '12px',
              borderRadius: '10px',
              background: 'rgba(96,165,250,0.14)',
              border: '1px solid rgba(96,165,250,0.32)',
              color: '#93c5fd',
            }}
          >
            طباعة الكشف
          </button>
        </div>
      </div>

      <div
        className="glass-card cash-movements-card"
        style={{
          padding: '14px',
          borderRadius: '16px',
          height: '100%',
          minHeight: 0,
          overflow: 'hidden',
          display: 'grid',
          gridTemplateRows: 'auto minmax(0, 1fr) auto',
        }}
      >
        <div style={{ marginBottom: '16px' }}>
          <h2 style={{ margin: '0 0 6px', textAlign: 'right' }}>حركة الخزنة</h2>
          <p
            style={{
              margin: 0,
              color: '#94a3b8',
              fontWeight: 700,
              textAlign: 'right',
            }}
          >
            جميع عمليات السحب والإيداع والتحصيل
          </p>
        </div>

        <div
          className="cash-body-scroll"
          style={{
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'auto',
          }}
        >
          <table
            className="cash-responsive-table"
            style={{
              width: '100%',
              minWidth: 0,
              borderCollapse: 'collapse',
              direction: 'rtl',
            }}
          >
            <thead>
              <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                <th data-column="type" style={thStyle}>
                  النوع
                </th>
                <th data-column="direction" style={thStyle}>
                  الحركة
                </th>
                <th data-column="amount" style={thStyle}>
                  المبلغ
                </th>
                <th data-column="account" style={thStyle}>
                  الحساب المالي
                </th>
                <th data-column="notes" style={thStyle}>
                  ملاحظات
                </th>
                <th data-column="user" style={thStyle}>
                  المستخدم
                </th>
                <th data-column="date" style={thStyle}>
                  التاريخ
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
                  <td colSpan={9} style={{ ...tdStyle, textAlign: 'center' }}>
                    جاري التحميل...
                  </td>
                </tr>
              )}

              {!loading &&
                movements.map((item) => (
                  <tr
                    key={item.id}
                    className={
                      Number(item.is_corrected_history || 0) === 1
                        ? 'cash-reversed-row'
                        : undefined
                    }
                    style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                  >
                    <td
                      data-column="type"
                      data-label="النوع"
                      style={{
                        ...tdStyle,
                        fontWeight: 800,
                      }}
                    >
                      {getTypeLabel(item.type)}
                    </td>

                    <td
                      data-column="direction"
                      data-label="الحركة"
                      style={tdStyle}
                    >
                      <span
                        style={{
                          display: 'inline-flex',
                          padding: '4px 10px',
                          borderRadius: '999px',
                          fontSize: '12px',
                          fontWeight: 800,
                          color:
                            item.direction === 'in' ? '#34d399' : '#f87171',
                          background:
                            item.direction === 'in'
                              ? 'rgba(34,197,94,0.10)'
                              : 'rgba(239,68,68,0.10)',
                          border: `1px solid ${
                            item.direction === 'in'
                              ? 'rgba(34,197,94,0.25)'
                              : 'rgba(239,68,68,0.25)'
                          }`,
                        }}
                      >
                        {item.direction === 'in' ? 'داخل' : 'خارج'}
                      </span>
                    </td>

                    <td
                      data-column="amount"
                      data-label="المبلغ"
                      style={{
                        ...tdStyle,
                        fontWeight: 900,
                        color: item.direction === 'in' ? '#34d399' : '#f87171',
                      }}
                    >
                      {money(item.amount)}
                    </td>

                    <td
                      data-column="account"
                      data-label="الحساب المالي"
                      style={tdStyle}
                    >
                      {getPaymentMethodLabel(item.payment_method)}
                    </td>
                    <td
                      data-column="notes"
                      data-label="ملاحظات"
                      style={tdStyle}
                    >
                      {item.display_notes || item.notes || '—'}
                      {Number(item.transfer_fee || 0) > 0 && (
                        <div style={{ color: '#94a3b8', fontSize: 12 }}>
                          رسوم التحويل: {money(item.transfer_fee)}
                        </div>
                      )}
                    </td>
                    <td
                      data-column="user"
                      data-label="المستخدم"
                      style={tdStyle}
                    >
                      {item.created_by_name || '—'}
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
                            {formatDate(item.created_at).split(' ')[0] || '—'}
                          </bdi>

                          <bdi dir="ltr">
                            {formatDate(item.created_at).split(' ')[1] || '—'}
                          </bdi>
                        </span>

                        <span
                          className="invoice-operation-shift"
                          data-has-shift={Number(item.shift_id || 0) > 0}
                        >
                          {Number(item.shift_id || 0) > 0 ? (
                            <>
                              شفت <bdi dir="ltr">#{item.shift_id}</bdi>
                            </>
                          ) : (
                            'بدون شفت'
                          )}
                        </span>

                        <span className="invoice-operation-business-date">
                          <span>يوم العمل</span>
                          <bdi dir="ltr">{formatAccountingDate(item)}</bdi>
                        </span>
                      </div>{' '}
                    </td>
                    <td
                      data-column="status"
                      data-label="الحالة"
                      style={tdStyle}
                    >
                      {item.cancelled_at ? (
                        <div style={{ display: 'grid', gap: '4px' }}>
                          <strong
                            style={{
                              color: '#f87171',
                              fontSize: '12px',
                            }}
                          >
                            ملغاة
                          </strong>

                          {item.cancel_reason && (
                            <span
                              style={{
                                color: '#94a3b8',
                                fontSize: '11px',
                              }}
                            >
                              {item.cancel_reason}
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
                          فعالة
                        </span>
                      )}
                    </td>

                    <td
                      data-column="actions"
                      data-label="إجراءات"
                      style={tdStyle}
                    >
                      {isAdmin && canManageCashMovement(item) ? (
                        <div
                          style={{
                            display: 'flex',
                            gap: '7px',
                            flexWrap: 'wrap',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => openEditCashMovement(item)}
                            style={{
                              height: '32px',
                              padding: '0 10px',
                              borderRadius: '8px',
                              border: '1px solid rgba(245,158,11,0.30)',
                              background: 'rgba(245,158,11,0.08)',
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
                              setCancelMovementTarget(item);
                              setRefundMovementFee(false);

                              setCancelMovementReason(
                                item.type === 'transfer'
                                  ? 'إلغاء تحويل بين الحسابات'
                                  : `إلغاء ${getTypeLabel(item.type)}`,
                              );

                              setCancelMovementPassword('');
                            }}
                            style={{
                              height: '32px',
                              padding: '0 10px',
                              borderRadius: '8px',
                              border: '1px solid rgba(239,68,68,0.30)',
                              background: 'rgba(239,68,68,0.08)',
                              color: '#fca5a5',
                              cursor: 'pointer',
                              fontWeight: 800,
                            }}
                          >
                            إلغاء
                          </button>
                        </div>
                      ) : (
                        <span
                          style={{
                            color: '#64748b',
                            fontSize: '11px',
                          }}
                        >
                          {item.type === 'transfer' &&
                          item.reference_type === 'cash_transfer' &&
                          item.direction === 'in'
                            ? 'طرف التحويل'
                            : item.type === 'transfer' &&
                                item.reference_type === 'day_close' &&
                                item.direction === 'in'
                              ? 'طرف تقفيل يوم قديم'
                              : 'من المصدر'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}

              {!loading && movements.length === 0 && (
                <tr>
                  <td
                    colSpan={9}
                    style={{
                      ...tdStyle,
                      textAlign: 'center',
                      color: '#94a3b8',
                      padding: '28px',
                    }}
                  >
                    لا توجد حركات خزنة
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          page={movementsPage}
          totalItems={movementsTotal}
          loading={loading}
          onPageChange={(page) => {
            setMovementsPage(page);
          }}
        />
      </div>

      {manualModalOpen && (
        <div
          className="theme-modal-overlay cash-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card cash-responsive-dialog cash-entry-dialog"
            style={modalCardStyle}
          >
            <div style={modalHeaderStyle}>
              <h3 style={{ margin: 0 }}>إضافة حركة يدوية</h3>
              <button
                type="button"
                onClick={() => setManualModalOpen(false)}
                style={miniCloseButtonStyle}
              >
                ×
              </button>
            </div>

            <div style={{ display: 'grid', gap: '12px' }}>
              <Field label="نوع الحركة">
                <select
                  value={movementType}
                  onChange={(e) => {
                    const type = e.target.value as 'deposit' | 'withdraw';
                    setMovementType(type);
                    if (type === 'deposit' && isDisabledAccount(paymentMethod))
                      setPaymentMethod('store_cash');
                  }}
                  style={inputStyle}
                >
                  <option value="deposit">إيداع</option>
                  <option value="withdraw">سحب</option>
                </select>
              </Field>

              <Field label="المبلغ">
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
              </Field>

              <Field label="الحساب المالي">
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  style={inputStyle}
                >
                  {movementAccountOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="ملاحظات">
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="سبب الإيداع أو السحب"
                  style={inputStyle}
                />
              </Field>

              <button
                type="button"
                onClick={handleCreateMovement}
                disabled={saving}
                style={{
                  ...primaryButtonStyle,
                  opacity: saving ? 0.6 : 1,
                  cursor: saving ? 'not-allowed' : 'pointer',
                }}
              >
                {saving ? 'جاري الحفظ...' : 'حفظ الحركة'}
              </button>
            </div>
          </div>
        </div>
      )}

      {transferModalOpen && (
        <div
          className="theme-modal-overlay cash-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card cash-responsive-dialog cash-entry-dialog"
            style={modalCardStyle}
          >
            <div style={modalHeaderStyle}>
              <h3 style={{ margin: 0 }}>نقل فلوس بين الحسابات</h3>

              <button
                type="button"
                onClick={() => setTransferModalOpen(false)}
                style={miniCloseButtonStyle}
              >
                ×
              </button>
            </div>

            <div style={{ display: 'grid', gap: '12px' }}>
              <Field label="من حساب">
                <select
                  value={transferFromAccount}
                  onChange={(e) => {
                    setTransferFromAccount(e.target.value);
                    setTransferFeeDraft('');
                  }}
                  style={inputStyle}
                >
                  {transferFromOptions.map((option) => {
                    const balance = Number(
                      accountBalances.find(
                        (account) => account.value === option.value,
                      )?.balance || 0,
                    );

                    return (
                      <option key={option.value} value={option.value}>
                        {option.label} - الرصيد {money(balance)}
                      </option>
                    );
                  })}
                </select>
              </Field>

              <Field label="إلى حساب">
                <select
                  value={transferToAccount}
                  onChange={(e) => setTransferToAccount(e.target.value)}
                  style={inputStyle}
                >
                  {transferToOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="المبلغ">
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  inputMode="decimal"
                  value={transferAmount}
                  onChange={(e) => {
                    setTransferAmount(e.target.value);
                    setTransferFeeDraft('');
                  }}
                  placeholder="0.00"
                  style={inputStyle}
                />
              </Field>

              <Field label="ملاحظات">
                <input
                  value={transferNotes}
                  onChange={(e) => setTransferNotes(e.target.value)}
                  placeholder="مثال: نقل من الدرج للبنك / تغذية فوري"
                  style={inputStyle}
                />
              </Field>

              <div style={{ gridColumn: '1 / -1' }}>
                <SupplierTransferFeeField
                  settings={paymentCatalog}
                  method={transferFromAccount}
                  amount={transferAmount}
                  value={transferFeeDraft}
                  onChange={setTransferFeeDraft}
                  inputStyle={inputStyle}
                  disabled={transferring}
                  fractional
                />
              </div>
              <SummaryCard
                title="رصيد الحساب المحول منه بعد العملية"
                value={money(
                  Math.max(
                    0,
                    Number(
                      accountBalances.find(
                        (account) => account.value === transferFromAccount,
                      )?.balance || 0,
                    ) -
                      Number(transferAmount || 0) -
                      previewTransferFee,
                  ),
                )}
                color="#fbbf24"
                border="rgba(245,158,11,0.25)"
              />

              <button
                type="button"
                onClick={saveCashTransfer}
                disabled={transferring}
                style={{
                  ...primaryButtonStyle,
                  opacity: transferring ? 0.6 : 1,
                  cursor: transferring ? 'not-allowed' : 'pointer',
                }}
              >
                {transferring ? 'جاري التحويل...' : 'تنفيذ التحويل'}
              </button>
            </div>
          </div>
        </div>
      )}

      {editMovementTarget && (
        <div
          className="theme-modal-overlay cash-dialog-overlay"
          style={{
            ...modalOverlayStyle,
            zIndex: 1000000,
          }}
        >
          <div
            className="theme-modal-card cash-responsive-dialog cash-edit-dialog"
            style={modalStyle}
          >
            <h3 style={{ margin: 0 }}>
              {editMovementTarget.type === 'transfer'
                ? 'تعديل التحويل'
                : 'تعديل حركة الخزنة'}
            </h3>

            {editMovementTarget.type === 'transfer' ? (
              <>
                <label style={labelStyle}>من حساب</label>

                <select
                  value={editTransferFrom}
                  onChange={(e) => {
                    setEditTransferFrom(e.target.value);
                    setEditTransferFeeDraft('');
                  }}
                  style={inputStyle}
                >
                  {entryAccountOptions([editMovementTarget.payment_method]).map(
                    (option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ),
                  )}
                </select>

                <label style={labelStyle}>إلى حساب</label>

                <select
                  value={editTransferTo}
                  onChange={(e) => setEditTransferTo(e.target.value)}
                  style={inputStyle}
                >
                  {entryAccountOptions([
                    editMovementTarget.transfer_to_account || '',
                  ]).map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <label style={labelStyle}>نوع الحركة</label>

                <select
                  value={editMovementType}
                  onChange={(e) =>
                    setEditMovementType(
                      e.target.value as 'deposit' | 'withdraw',
                    )
                  }
                  style={inputStyle}
                >
                  <option value="deposit">إيداع</option>

                  <option value="withdraw">سحب</option>
                </select>

                <label style={labelStyle}>الحساب المالي</label>

                <select
                  value={editMovementAccount}
                  onChange={(e) => setEditMovementAccount(e.target.value)}
                  style={inputStyle}
                >
                  {entryAccountOptions([editMovementTarget.payment_method]).map(
                    (option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ),
                  )}
                </select>
              </>
            )}

            <label style={labelStyle}>المبلغ</label>

            <input
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              value={editMovementAmount}
              onChange={(e) => {
                setEditMovementAmount(e.target.value);
                setEditTransferFeeDraft('');
              }}
              style={inputStyle}
            />

            {editMovementTarget.type === 'transfer' && (
              <div style={{ gridColumn: '1 / -1' }}>
                <SupplierTransferFeeField
                  settings={paymentCatalog}
                  method={editTransferFrom}
                  amount={editMovementAmount}
                  value={editTransferFeeDraft}
                  onChange={setEditTransferFeeDraft}
                  inputStyle={inputStyle}
                  disabled={updatingMovement}
                  fractional
                />
              </div>
            )}

            <label style={labelStyle}>ملاحظات</label>

            <input
              value={editMovementNotes}
              onChange={(e) => setEditMovementNotes(e.target.value)}
              style={inputStyle}
            />

            <label style={labelStyle}>كلمة مرور المدير</label>

            <input
              type="password"
              value={editMovementPassword}
              onChange={(e) => setEditMovementPassword(e.target.value)}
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
                onClick={() => void confirmUpdateCashMovement()}
                disabled={updatingMovement}
                style={{
                  ...primaryButtonStyle,
                  flex: 1,
                  opacity: updatingMovement ? 0.6 : 1,
                }}
              >
                {updatingMovement ? 'جاري الحفظ...' : 'حفظ التعديل'}
              </button>

              <button
                type="button"
                onClick={closeEditCashMovement}
                disabled={updatingMovement}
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
        open={Boolean(cancelMovementTarget)}
        title={
          cancelMovementTarget?.type === 'transfer'
            ? 'إلغاء التحويل'
            : 'إلغاء حركة الخزنة'
        }
        description={
          cancelMovementTarget
            ? `${getTypeLabel(cancelMovementTarget.type)} — ${money(cancelMovementTarget.amount)} — ${getPaymentMethodLabel(cancelMovementTarget.payment_method)}`
            : ''
        }
        reason={cancelMovementReason}
        password={cancelMovementPassword}
        loading={cancellingMovement}
        onReasonChange={setCancelMovementReason}
        onPasswordChange={setCancelMovementPassword}
        onClose={() => {
          if (cancellingMovement) return;

          setCancelMovementTarget(null);
          setCancelMovementReason('');
          setCancelMovementPassword('');
        }}
        onConfirm={() => void confirmCancelCashMovement()}
      >
        <TransferFeeRefundQuestion
          fee={
            cancelMovementTarget?.transfer_fee
              ? { amount: cancelMovementTarget.transfer_fee }
              : null
          }
          value={refundMovementFee}
          onChange={setRefundMovementFee}
          disabled={cancellingMovement}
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

function SummaryCard({
  title,
  value,
  color,
  border,
  compact = false,
}: {
  title: string;
  value: string;
  color: string;
  border: string;
  compact?: boolean;
}) {
  return (
    <div
      className="glass-card cash-summary-card"
      style={{
        width: compact ? '260px' : 'auto',
        minWidth: compact ? '220px' : undefined,
        padding: compact ? '8px 12px' : '10px 12px',
        borderRadius: '14px',
        display: 'grid',
        gap: compact ? '2px' : '5px',
        border: `1px solid ${border}`,
        minHeight: compact ? '58px' : '64px',
        alignContent: 'center',
        textAlign: 'right',
        direction: 'rtl',
      }}
    >
      <div
        style={{
          color: '#94a3b8',
          fontWeight: 800,
          fontSize: compact ? '12px' : '13px',
        }}
      >
        {title}
      </div>

      <strong
        style={{
          color,
          fontSize: compact ? '18px' : '20px',
          lineHeight: 1.15,
        }}
      >
        {value}
      </strong>
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label style={{ display: 'grid', gap: '4px', minWidth: 0 }}>
      <span style={{ color: '#94a3b8', fontWeight: 800, fontSize: '11px' }}>
        {label}
      </span>
      {children}
    </label>
  );
}

const labelStyle: React.CSSProperties = {
  color: '#94a3b8',
  fontWeight: 800,
  fontSize: '11px',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  height: '44px',
  borderRadius: '12px',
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
  borderRadius: '12px',
  background: 'linear-gradient(135deg, #2563eb, #7c3aed)',
  color: '#fff',
  fontWeight: 900,
  padding: '0 18px',
  cursor: 'pointer',
};

const secondaryButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(255,255,255,0.12)',
  height: '44px',
  borderRadius: '12px',
  background: 'rgba(255,255,255,0.06)',
  color: '#fff',
  fontWeight: 900,
  padding: '0 18px',
  cursor: 'pointer',
};

const dangerButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(239,68,68,0.35)',
  height: '44px',
  borderRadius: '12px',
  background: 'rgba(239,68,68,0.14)',
  color: '#fca5a5',
  fontWeight: 900,
  padding: '0 18px',
  cursor: 'pointer',
};

const modalStyle: React.CSSProperties = {
  width: '480px',
  maxWidth: '100%',
  borderRadius: '20px',
  border: '1px solid rgba(255,255,255,0.10)',
  background: '#111827',
  padding: '22px',
  direction: 'rtl',
  boxShadow: '0 24px 70px rgba(0,0,0,0.55)',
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

const modalOverlayStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  background: 'rgba(2, 6, 23, 0.82)',
  zIndex: 1000000,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '20px',
  backdropFilter: 'blur(7px)',
  WebkitBackdropFilter: 'blur(7px)',
};

const modalCardStyle: React.CSSProperties = {
  width: '520px',
  maxWidth: '100%',
  borderRadius: '20px',
  background: 'var(--bg-soft)',
  border: '1px solid var(--border)',
  boxShadow: '0 30px 100px rgba(0,0,0,0.75)',
  padding: '18px',
  direction: 'rtl',
  color: 'var(--text)',
  overflow: 'hidden',
};

const modalHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  marginBottom: '16px',
};

const miniCloseButtonStyle: React.CSSProperties = {
  width: '34px',
  height: '34px',
  borderRadius: '10px',
  border: '1px solid rgba(255,255,255,0.12)',
  background: 'rgba(255,255,255,0.05)',
  color: 'var(--text)',
  fontSize: '18px',
  cursor: 'pointer',
};
