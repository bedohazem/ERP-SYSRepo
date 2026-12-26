import { useFinancialAccountOptions } from '../../utils/use-payment-method-settings';
import { transferFeeFromDraft } from '../../../shared/transfer-fee-rules';
import CustomerRefundFeeField from '../../components/CustomerRefundFeeField';
import TransferFeeRefundQuestion from '../../components/TransferFeeRefundQuestion';
import SupplierTransferFeeField from '../../components/SupplierTransferFeeField';
import { supplierTransferCashTotal } from '../../../shared/supplier-transfer-fee';
import { usePaymentMethodSettings } from '../../utils/use-payment-method-settings';
import { configuredPaymentOptions } from '../../../shared/payment-method-settings';
import { useEffect, useState } from 'react';
import {
  getStoreDateKey,
  getStoreTimeKey,
  parseStoredUtcTimestamp,
  isValidBusinessDate,
} from '../../../shared/business-time';
import { calculateInventoryCostReversal } from '../../../shared/inventory-reversal-financials';
import {
  calculatePurchaseReturnLineValue,
  calculatePurchaseReturnInvoiceSettlement,
} from '../../../shared/purchase-return-financials';
import { useAuthStore } from '../../store/auth.store';
import { getPaymentMethodLabel } from '../../utils/payment-method';
import { useNavigate } from 'react-router-dom';
import {
  printPurchaseInvoiceBarcodes,
  printPurchaseItemBarcodes,
} from '../../utils/purchase-barcode-print';
import PaginationBar, {
  SYSTEM_PAGE_SIZE,
} from '../../components/PaginationBar';
import {
  formatPreciseMoney,
  truncateForDisplay,
  preservePrecision,
  roundMoney,
  hasPositivePreciseAmount,
  formatSignedPreciseMoney,
  preciseAdd,
  preciseDivide,
  preciseMultiply,
  preciseSubtract,
  preciseSum,
} from '../../../shared/money';

import { useCatalogVersion } from '../../utils/use-catalog-version';

function hasRemainingAmount(value: number) {
  return hasPositivePreciseAmount(value);
}

function LiveProductValue({
  original,
  current,
}: {
  original?: string | null;
  current?: string | null;
}) {
  const oldValue = String(original ?? '').trim();
  const currentValue = String(current ?? '').trim();

  return (
    <div style={{ display: 'grid', gap: '3px' }}>
      <span>{currentValue || oldValue || '—'}</span>

      {oldValue && currentValue && oldValue !== currentValue && (
        <small
          style={{
            fontSize: '11px',
            color: '#94a3b8',
          }}
        >
          وقت الفاتورة: {oldValue}
        </small>
      )}
    </div>
  );
}

type PurchaseRow = {
  id: number;
  supplier_id: number;
  supplier_name: string;
  supplier_phone?: string | null;
  total_amount: number;
  exact_total_amount?: number;

  effective_exact_total_amount?: number;

  rounding_adjustment?: number;

  effective_rounding_adjustment?: number;

  settlement_total_amount?: number;
  sub_total?: number;
  discount_type?: 'amount' | 'percent' | string;
  discount_input?: number;
  discount_value?: number;
  paid_amount: number;
  supplier_credit_applied?: number;
  remaining_amount: number;
  payment_status: 'paid' | 'partial' | 'unpaid' | 'cancelled' | string;
  payment_method?: string | null;
  notes?: string | null;
  created_at: string;
  accounting_date?: string | null;
  shift_id?: number | null;
  items_count: number;
  status?: 'active' | 'cancelled' | string;
  returned_amount?: number;
};

type PurchaseReturnRow = {
  id: number;
  purchase_id: number;
  supplier_id: number;
  supplier_name: string;
  supplier_phone?: string | null;
  total_amount: number;
  notes?: string | null;
  created_at: string;
  accounting_date?: string | null;
  shift_id?: number | null;
  items_count: number;
  cancelled_at?: string | null;
  replacement_return_id?: number | null;
  refund_mode?: string | null;
  refund_payment_method?: string | null;
  cash_refund_amount?: number | null;
  is_latest_active_return?: number;
};

type ActiveTab = 'purchases' | 'returns';

export default function PurchaseHistoryPage() {
  const { CASH_ACCOUNT_OPTIONS } = useFinancialAccountOptions();

  const paymentMethodSettings = usePaymentMethodSettings();
  const currentUser = useAuthStore((s) => s.user);
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<ActiveTab>('purchases');
  const isAdmin = currentUser?.role === 'admin';
  const [rows, setRows] = useState<PurchaseRow[]>([]);
  const [total, setTotal] = useState(0);
  const [purchasePage, setPurchasePage] = useState(1);

  const [returnRows, setReturnRows] = useState<PurchaseReturnRow[]>([]);
  const [returnTotal, setReturnTotal] = useState(0);
  const [returnPage, setReturnPage] = useState(1);

  const [search, setSearch] = useState('');
  const [dateBasis, setDateBasis] = useState<'created' | 'business'>('created');

  const [shiftFilter, setShiftFilter] = useState('');

  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<'all' | 'paid' | 'unpaid'>(
    'all',
  );

  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');

  const [selectedPurchase, setSelectedPurchase] = useState<any | null>(null);
  const [printingPurchaseId, setPrintingPurchaseId] = useState<number | null>(
    null,
  );
  const [selectedReturn, setSelectedReturn] = useState<any | null>(null);

  const catalogVersion = useCatalogVersion();

  const [paymentPurchase, setPaymentPurchase] = useState<PurchaseRow | null>(
    null,
  );
  const [paymentAmount, setPaymentAmount] = useState('');
  const [supplierTransferFee, setSupplierTransferFee] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('store_cash');
  const [paymentNotes, setPaymentNotes] = useState('');
  const [settleFullPurchaseBalance, setSettleFullPurchaseBalance] =
    useState(false);
  const [savingPayment, setSavingPayment] = useState(false);

  const [returnPurchase, setReturnPurchase] = useState<any | null>(null);
  const [returnQuantities, setReturnQuantities] = useState<
    Record<number, string>
  >({});
  const [returnNotes, setReturnNotes] = useState('');
  const [returnRefundAccount, setReturnRefundAccount] = useState('store_cash');
  const [returnOriginalAccount, setReturnOriginalAccount] = useState('');
  const [returnRefundMode, setReturnRefundMode] = useState<'cash' | 'credit'>(
    'cash',
  );

  const [returnSettleCashRefund, setReturnSettleCashRefund] = useState(false);
  const [savingReturn, setSavingReturn] = useState(false);

  const [editingReturnId, setEditingReturnId] = useState<number | null>(null);

  const [editingReturnOriginalQuantities, setEditingReturnOriginalQuantities] =
    useState<Record<number, number>>({});

  const [editingReturnOriginalValues, setEditingReturnOriginalValues] =
    useState<Record<number, number>>({});

  const [
    editingReturnOriginalDebtReduction,
    setEditingReturnOriginalDebtReduction,
  ] = useState(0);

  const [returnEditReason, setReturnEditReason] = useState('');

  const [returnAdminPassword, setReturnAdminPassword] = useState('');

  const [cancelReturnTarget, setCancelReturnTarget] =
    useState<PurchaseReturnRow | null>(null);

  const [cancelReturnReason, setCancelReturnReason] =
    useState('إلغاء مرتجع شراء');

  const [cancelReturnAdminPassword, setCancelReturnAdminPassword] =
    useState('');

  // '0' = مفيش رسوم، وده الافتراضي لأن الإلغاء غالبًا تسجيل بالغلط.
  const [cancelReturnFee, setCancelReturnFee] = useState('0');

  const [cancellingReturn, setCancellingReturn] = useState(false);

  const [cancelPurchaseFee, setCancelPurchaseFee] = useState<{
    amount: number;
    cancelled_at: string | null;
  } | null>(null);
  const [refundPurchaseFee, setRefundPurchaseFee] = useState(false);
  const [cancelPurchaseTarget, setCancelPurchaseTarget] =
    useState<PurchaseRow | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelAdminPassword, setCancelAdminPassword] = useState('');
  const [cancellingPurchase, setCancellingPurchase] = useState(false);

  const currentTotal = activeTab === 'purchases' ? total : returnTotal;

  function showMessage(text: string) {
    setMessage(text);
    setTimeout(() => setMessage(''), 2200);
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

  async function loadPurchases(page = purchasePage) {
    setLoading(true);

    try {
      const safePage = Math.max(1, Number(page || 1));

      const result = await window.api.listPurchaseInvoices({
        search,

        payment_filter: paymentFilter,
        date_basis: dateBasis,
        shift_id: shiftFilter === '' ? undefined : Number(shiftFilter),
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        limit: SYSTEM_PAGE_SIZE,

        offset: (safePage - 1) * SYSTEM_PAGE_SIZE,
      });

      setRows(Array.isArray(result.rows) ? result.rows : []);
      setTotal(Number(result.total || 0));
      setPurchasePage(safePage);
    } catch (error) {
      console.error('Failed to load purchase invoices:', error);
      showMessage('حدث خطأ أثناء تحميل فواتير الشراء');
      setRows([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }

  async function loadReturns(page = returnPage) {
    setLoading(true);

    try {
      const safePage = Math.max(1, Number(page || 1));

      const result = await window.api.listPurchaseReturns({
        search,
        date_basis: dateBasis,
        shift_id: shiftFilter === '' ? undefined : Number(shiftFilter),
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        limit: SYSTEM_PAGE_SIZE,
        offset: (safePage - 1) * SYSTEM_PAGE_SIZE,
      });

      setReturnRows(Array.isArray(result.rows) ? result.rows : []);
      setReturnTotal(Number(result.total || 0));
      setReturnPage(safePage);
    } catch (error) {
      console.error('Failed to load purchase returns:', error);
      showMessage('حدث خطأ أثناء تحميل مرتجعات الشراء');
      setReturnRows([]);
      setReturnTotal(0);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const handle = setTimeout(() => {
      if (activeTab === 'returns') {
        setReturnPage(1);
        void loadReturns(1);
      } else {
        setPurchasePage(1);
        void loadPurchases(1);
      }
    }, 250);

    return () => clearTimeout(handle);
  }, [
    search,
    activeTab,
    paymentFilter,
    dateBasis,
    shiftFilter,
    dateFrom,
    dateTo,
  ]);

  async function printHistoryPurchaseBarcodes(purchaseId: number) {
    if (printingPurchaseId !== null) return;
    setPrintingPurchaseId(purchaseId);
    try {
      const result = await printPurchaseInvoiceBarcodes(purchaseId);
      if (result.ok) {
        showMessage(`تم إرسال ${result.total} ملصق باركود للطباعة`);
      } else if (!result.canceled) {
        showMessage(result.message || 'تعذر طباعة باركود المشتريات');
      }
    } catch (error) {
      console.error('Purchase barcode reprint failed:', error);
      showMessage(getErrorMessage(error, 'تعذر طباعة باركود المشتريات'));
    } finally {
      setPrintingPurchaseId(null);
    }
  }

  async function printHistoryPurchaseItemBarcode(
    purchaseId: number,
    itemId: number,
  ) {
    if (printingPurchaseId !== null) return;

    setPrintingPurchaseId(purchaseId);

    try {
      const result = await printPurchaseItemBarcodes(purchaseId, itemId);

      if (result.ok) {
        showMessage('تم إرسال باركود الصنف للطابعة');
      } else if (!result.canceled) {
        showMessage(result.message || 'تعذر طباعة باركود الصنف');
      }
    } catch (error) {
      console.error('Purchase item barcode printing failed:', error);
      showMessage(getErrorMessage(error, 'تعذر طباعة باركود الصنف'));
    } finally {
      setPrintingPurchaseId(null);
    }
  }

  async function openDetails(purchaseId: number) {
    try {
      const data = await window.api.getPurchaseInvoice(purchaseId);
      setSelectedPurchase(data);
    } catch (error) {
      console.error('Failed to open purchase invoice:', error);
      showMessage('حدث خطأ أثناء فتح تفاصيل الفاتورة');
    }
  }

  async function openReturnDetails(returnId: number) {
    try {
      const data = await window.api.getPurchaseReturn(returnId);
      setSelectedReturn(data);
    } catch (error) {
      console.error('Failed to open purchase return:', error);
      showMessage('حدث خطأ أثناء فتح تفاصيل المرتجع');
    }
  }

  useEffect(() => {
    if (catalogVersion === 0) return;

    let cancelled = false;

    const purchaseId = Number(selectedPurchase?.purchase?.id || 0);
    const returnId = Number(selectedReturn?.return?.id || 0);

    if (purchaseId > 0) {
      void window.api
        .getPurchaseInvoice(purchaseId)
        .then((data) => {
          if (cancelled) return;

          setSelectedPurchase((previous: any) =>
            Number(previous?.purchase?.id) === purchaseId ? data : previous,
          );
        })
        .catch((error) => {
          console.error('Purchase detail refresh failed:', error);
        });
    }

    if (returnId > 0) {
      void window.api
        .getPurchaseReturn(returnId)
        .then((data) => {
          if (cancelled) return;

          setSelectedReturn((previous: any) =>
            Number(previous?.return?.id) === returnId ? data : previous,
          );
        })
        .catch((error) => {
          console.error('Purchase return refresh failed:', error);
        });
    }

    // نموذج المرتجع المفتوح: نحدث الهوية فقط.
    // لا نلمس الكميات أو الأسعار أو بيانات التعديل.
    const ids = [
      ...new Set<number>(
        (returnPurchase?.items ?? [])
          .map((item: any) => Number(item.variant_id))
          .filter((id: number) => Number.isSafeInteger(id) && id > 0),
      ),
    ];

    if (ids.length > 0) {
      void window.api
        .getCatalogVariantSnapshots(ids)
        .then((snapshots) => {
          if (cancelled) return;

          const byId = new Map(
            snapshots.map((item) => [Number(item.variant_id), item]),
          );

          setReturnPurchase((previous: any) => {
            if (!previous) return previous;

            return {
              ...previous,
              items: (previous.items ?? []).map((item: any) => {
                const current = byId.get(Number(item.variant_id));

                if (!current) return item;

                return {
                  ...item,
                  current_product_name: current.product_name,
                  current_barcode: current.barcode,
                  current_size: current.size,
                  current_color: current.color,
                };
              }),
            };
          });
        })
        .catch((error) => {
          console.error('Purchase return draft refresh failed:', error);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [catalogVersion]);

  async function openEditReturnModal(row: PurchaseReturnRow) {
    if (row.cancelled_at) {
      showMessage('مرتجع الشراء ملغي بالفعل');
      return;
    }

    if (!Number(row.is_latest_active_return || 0)) {
      showMessage('يجب تعديل آخر مرتجع فعال على الفاتورة أولًا');
      return;
    }

    try {
      const [purchaseData, returnData] = await Promise.all([
        window.api.getPurchaseInvoice(row.purchase_id),

        window.api.getPurchaseReturn(row.id),
      ]);

      const quantities: Record<number, string> = {};

      const originalQuantities: Record<number, number> = {};
      const originalValues: Record<number, number> = {};
      const originalInventoryValues: Record<number, number> = {};
      for (const item of returnData.items ?? []) {
        const purchaseItemId = Number(item.purchase_item_id);

        const quantity = Number(item.quantity || 0);

        quantities[purchaseItemId] = String(quantity);

        originalQuantities[purchaseItemId] = quantity;
        originalValues[purchaseItemId] = preservePrecision(
          Number(item.line_total || 0),
        );

        originalInventoryValues[purchaseItemId] = preservePrecision(
          Number(item.inventory_cost ?? item.line_total ?? 0),
        );
      }

      setReturnPurchase({
        ...purchaseData,
        editingInventoryByItem: originalInventoryValues,
      });

      setReturnQuantities(quantities);

      setEditingReturnOriginalQuantities(originalQuantities);
      setEditingReturnOriginalValues(originalValues);
      setEditingReturnOriginalDebtReduction(
        Number(returnData.return?.debt_reduction_amount || 0),
      );

      setReturnNotes(returnData.return?.notes || '');

      setReturnRefundMode(
        returnData.return?.refund_mode === 'credit' ? 'credit' : 'cash',
      );
      setReturnSettleCashRefund(Boolean(returnData.return?.settle_cash_refund));
      setReturnRefundAccount(
        returnData.return?.refund_payment_method ||
          purchaseData.purchase?.payment_method ||
          'store_cash',
      );

      setReturnOriginalAccount(returnData.return?.refund_payment_method || '');

      setEditingReturnId(row.id);

      setReturnEditReason('');
      setReturnAdminPassword('');
    } catch (error) {
      console.error('Failed to open purchase return for editing:', error);

      showMessage(getErrorMessage(error, 'تعذر فتح المرتجع للتعديل'));
    }
  }

  function openPayment(row: PurchaseRow) {
    setSupplierTransferFee('');
    if (row.status === 'cancelled' || row.payment_status === 'cancelled') {
      showMessage('لا يمكن تسجيل دفعة على فاتورة ملغاة');
      return;
    }

    const remaining = Number(row.remaining_amount || 0);

    if (remaining <= 0) {
      showMessage('الفاتورة مدفوعة بالكامل');
      return;
    }

    setPaymentPurchase(row);
    setPaymentAmount('');

    setSettleFullPurchaseBalance(false);
    setPaymentMethod(row.payment_method || 'store_cash');
    setPaymentNotes('');
  }

  async function savePayment() {
    if (!paymentPurchase || savingPayment) return;

    const amount = Number(paymentAmount || 0);

    if (
      !Number.isFinite(amount) ||
      (amount <= 0 && !settleFullPurchaseBalance)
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
        supplier_id: paymentPurchase.supplier_id,
        purchase_id: paymentPurchase.id,
        amount,
        settle_full_balance: settleFullPurchaseBalance,
        payment_method: paymentMethod,
        transfer_fee: transferFee,
        notes: paymentNotes.trim() || null,
      });

      showMessage(`تم تسجيل دفعة ${money(result.paid_amount)}`);

      setPaymentPurchase(null);
      setPaymentAmount('');
      setSettleFullPurchaseBalance(false);
      setPaymentNotes('');

      await loadPurchases(purchasePage);

      if (selectedPurchase?.purchase?.id === paymentPurchase.id) {
        const data = await window.api.getPurchaseInvoice(paymentPurchase.id);
        setSelectedPurchase(data);
      }
    } catch (error) {
      console.error('Failed to record supplier payment:', error);
      showMessage(getErrorMessage(error, 'حدث خطأ أثناء تسجيل الدفعة'));
    } finally {
      setSavingPayment(false);
    }
  }

  async function openCancelPurchaseModal(row: PurchaseRow) {
    if (row.status === 'cancelled' || row.payment_status === 'cancelled') {
      showMessage('فاتورة الشراء ملغاة بالفعل');
      return;
    }

    const hasReturns = Number(row.returned_amount || 0) > 0;

    if (hasReturns) {
      showMessage('لا يمكن إلغاء فاتورة تم عمل مرتجع عليها');
      return;
    }

    try {
      const data = await window.api.getPurchaseInvoice(row.id);
      setCancelPurchaseFee(data.transfer_fee ?? null);
    } catch (error) {
      showMessage(getErrorMessage(error, 'تعذر تحميل بيانات فاتورة الشراء'));
      return;
    }

    setRefundPurchaseFee(false);
    setCancelPurchaseTarget(row);
    setCancelReason('إلغاء فاتورة شراء');
    setCancelAdminPassword('');
  }

  async function saveCancelPurchase() {
    if (!cancelPurchaseTarget || cancellingPurchase) return;
    if (!cancelAdminPassword.trim()) {
      showMessage('اكتب كلمة مرور المدير');
      return;
    }
    setCancellingPurchase(true);

    try {
      const result = await window.api.cancelPurchaseInvoice({
        purchase_id: cancelPurchaseTarget.id,
        reason: cancelReason.trim() || 'إلغاء فاتورة شراء',
        refund_transfer_fee: refundPurchaseFee,
        admin_password: cancelAdminPassword,
      });

      showMessage(
        `تم إلغاء الفاتورة وخصم ${result.items_count} صنف من المخزون`,
      );

      const cancelledId = cancelPurchaseTarget.id;
      setCancelPurchaseTarget(null);
      setCancelAdminPassword('');
      setCancelReason('');

      await loadPurchases(purchasePage);

      if (selectedPurchase?.purchase?.id === cancelledId) {
        setSelectedPurchase(null);
      }
    } catch (error) {
      console.error('Failed to cancel purchase invoice:', error);
      showMessage(getErrorMessage(error, 'حدث خطأ أثناء إلغاء فاتورة الشراء'));
    } finally {
      setCancellingPurchase(false);
    }
  }

  async function openReturnModal(row: PurchaseRow) {
    setEditingReturnId(null);
    setEditingReturnOriginalQuantities({});
    setEditingReturnOriginalDebtReduction(0);
    setEditingReturnOriginalValues({});
    setReturnSettleCashRefund(false);
    setReturnEditReason('');
    setReturnAdminPassword('');
    if (row.status === 'cancelled' || row.payment_status === 'cancelled') {
      showMessage('لا يمكن عمل مرتجع على فاتورة ملغاة');
      return;
    }

    try {
      const data = await window.api.getPurchaseInvoice(row.id);
      setReturnPurchase(data);
      setReturnNotes('');
      setReturnQuantities({});
      setReturnRefundAccount(data.purchase?.payment_method || 'store_cash');
      setReturnRefundMode('cash');
    } catch (error) {
      console.error('Failed to open purchase return modal:', error);
      showMessage('حدث خطأ أثناء تجهيز مرتجع الشراء');
    }
  }

  function updateReturnQuantity(itemId: number, value: string) {
    const item = (returnPurchase?.items ?? []).find(
      (row: any) => Number(row.id) === itemId,
    );

    if (!item) return;

    const available = Math.max(
      0,
      Number(item.returnable_quantity ?? item.quantity ?? 0) +
        Number(editingReturnOriginalQuantities[itemId] || 0),
    );

    if (value.trim()) {
      const requested = Number(value);

      if (!Number.isFinite(requested) || requested < 0) {
        showMessage('اكتب كمية مرتجع صحيحة');
        return;
      }

      if (requested > available) {
        showMessage(
          `الكمية المطلوبة ${requested} أكبر من المتاح للمرتجع (${available})`,
        );
        return;
      }
    }

    setReturnQuantities((prev) => ({
      ...prev,
      [itemId]: value,
    }));
  }

  function resetReturnEditor() {
    setReturnPurchase(null);

    setReturnQuantities({});

    setReturnNotes('');

    setReturnRefundAccount('store_cash');

    setReturnRefundMode('cash');
    setEditingReturnOriginalValues({});

    setReturnSettleCashRefund(false);

    setEditingReturnId(null);

    setEditingReturnOriginalQuantities({});

    setEditingReturnOriginalDebtReduction(0);

    setReturnEditReason('');

    setReturnAdminPassword('');
  }

  async function savePurchaseReturn() {
    if (!returnPurchase || savingReturn) return;

    if (purchaseReturnPreview.invalid) {
      showMessage('فرق قيمة الفاتورة يحتاج مراجعة محاسبية قبل حفظ المرتجع');
      return;
    }

    if (editingReturnId && !returnEditReason.trim()) {
      showMessage('اكتب سبب تعديل المرتجع');
      return;
    }

    if (editingReturnId && !returnAdminPassword.trim()) {
      showMessage('اكتب كلمة مرور المدير');
      return;
    }

    const items = (returnPurchase.items ?? [])
      .map((item: any) => {
        const quantity = Number(returnQuantities[item.id] || 0);

        return {
          purchase_item_id: Number(item.id),
          variant_id: Number(item.variant_id),
          quantity,
        };
      })
      .filter(
        (item: { quantity: number }) =>
          Number.isFinite(item.quantity) && item.quantity > 0,
      );

    if (items.length === 0) {
      showMessage('حدد كمية مرتجع لصنف واحد على الأقل');
      return;
    }

    const invalidItem = (returnPurchase.items ?? []).find((item: any) => {
      const quantity = Number(returnQuantities[item.id] || 0);
      const maxQuantity =
        Number(item.returnable_quantity ?? item.quantity ?? 0) +
        Number(editingReturnOriginalQuantities[Number(item.id)] || 0);

      return quantity > maxQuantity;
    });

    if (invalidItem) {
      showMessage(
        `كمية المرتجع للصنف ${invalidItem.product_name} أكبر من المتاح`,
      );
      return;
    }

    setSavingReturn(true);

    try {
      const purchaseId = Number(returnPurchase.purchase.id);

      const returnInput = {
        purchase_id: purchaseId,

        notes: returnNotes.trim() || null,

        refund_payment_method: returnRefundAccount,

        refund_mode: returnRefundMode,
        cash_refund_amount:
          returnRefundMode === 'cash' ? purchaseReturnCashRefund : 0,

        settle_cash_refund:
          returnRefundMode === 'cash' ? returnSettleCashRefund : false,
        items,
      };

      const result = editingReturnId
        ? await window.api.updatePurchaseReturn({
            return_id: editingReturnId,

            reason: returnEditReason.trim(),

            admin_password: returnAdminPassword,

            notes: returnInput.notes,

            refund_payment_method: returnInput.refund_payment_method,

            refund_mode: returnInput.refund_mode,
            cash_refund_amount: returnInput.cash_refund_amount,

            settle_cash_refund: returnInput.settle_cash_refund,
            items: returnInput.items,
          })
        : await window.api.createPurchaseReturn({
            ...returnInput,
          });

      showMessage(
        editingReturnId
          ? `تم تعديل مرتجع الشراء وإنشاء المرتجع #${result.return_id}`
          : `تم إنشاء مرتجع شراء بقيمة ${money(result.total_amount)}`,
      );

      resetReturnEditor();

      setSelectedReturn(null);

      await loadPurchases(purchasePage);

      if (activeTab === 'returns') {
        await loadReturns(returnPage);
      }

      if (selectedPurchase?.purchase?.id === purchaseId) {
        const data = await window.api.getPurchaseInvoice(purchaseId);

        setSelectedPurchase(data);
      }
    } catch (error) {
      console.error('Failed to save purchase return:', error);

      showMessage(
        getErrorMessage(
          error,
          editingReturnId
            ? 'حدث خطأ أثناء تعديل مرتجع الشراء'
            : 'حدث خطأ أثناء إنشاء مرتجع الشراء',
        ),
      );
    } finally {
      setSavingReturn(false);
    }
  }

  function getPurchaseReturnLineTotal(item: any) {
    const itemId = Number(item.id);

    const requestedQuantity = Number(returnQuantities[itemId] || 0);

    if (!Number.isFinite(requestedQuantity) || requestedQuantity <= 0) {
      return 0;
    }

    const originalQuantity = Number(item.quantity || 0);

    const originalLineTotal =
      item.line_total == null
        ? preciseMultiply(originalQuantity, Number(item.unit_cost || 0))
        : Number(item.line_total);

    if (originalQuantity <= 0 || originalLineTotal <= 0) {
      return 0;
    }

    /*
     * عند تعديل مرتجع:
     * المرتجع القديم ما زال ظاهرًا
     * في getPurchaseInvoice،
     * لذلك نستبعد كميته وقيمته
     * من "السابق".
     */
    const editingQuantity = Number(
      editingReturnOriginalQuantities[itemId] || 0,
    );

    const editingValue = preservePrecision(
      Number(editingReturnOriginalValues[itemId] || 0),
    );

    const alreadyReturnedQuantity = Math.max(
      0,

      Number(item.returned_quantity || 0) - editingQuantity,
    );

    const alreadyReturnedValue = Math.max(
      0,
      preciseSubtract(Number(item.returned_value || 0), editingValue),
    );

    return calculatePurchaseReturnLineValue({
      originalLineTotal,
      originalQuantity,
      alreadyReturnedQuantity,
      alreadyReturnedValue,
      requestedQuantity,
    });
  }

  const purchaseReturnInventoryCost = returnPurchase
    ? preciseSum(
        (returnPurchase.items ?? []).map((item: any) =>
          getPurchaseReturnLineTotal(item),
        ),
      )
    : 0;

  const purchaseReturnPreview = (() => {
    if (!returnPurchase) {
      return { settlement: null, invalid: false };
    }

    const selected = (returnPurchase.items ?? []).some(
      (item: any) => Number(returnQuantities[item.id] || 0) > 0,
    );

    if (!selected) {
      return { settlement: null, invalid: false };
    }

    try {
      const previousReturns = (returnPurchase.returns ?? []).filter(
        (row: any) => !row.cancelled_at && Number(row.id) !== editingReturnId,
      );

      const settlement = calculatePurchaseReturnInvoiceSettlement({
        invoiceTotal: Number(
          returnPurchase.purchase?.exact_total_amount ||
            returnPurchase.purchase?.total_amount ||
            0,
        ),

        previouslyReturnedFinancial: preciseSum(
          previousReturns.map((row: any) =>
            Number(row.exact_total_amount ?? row.total_amount ?? 0),
          ),
        ),

        requestedCost: purchaseReturnInventoryCost,

        items: (returnPurchase.items ?? []).map((item: any) => ({
          quantity: Number(item.quantity || 0),

          lineTotal:
            item.line_total == null
              ? preciseMultiply(
                  Number(item.quantity || 0),
                  Number(item.unit_cost || 0),
                )
              : Number(item.line_total),

          returnedQuantity: Math.max(
            0,
            Number(item.returned_quantity || 0) -
              Number(editingReturnOriginalQuantities[item.id] || 0),
          ),

          returnedValue: Math.max(
            0,
            preciseSubtract(
              Number(item.returned_value || 0),
              Number(editingReturnOriginalValues[item.id] || 0),
            ),
          ),

          requestedQuantity: Number(returnQuantities[item.id] || 0),
        })),
      });

      const states = new Map<
        number,
        { stock: number; inventoryValue: number }
      >();

      const sortedItems = [...(returnPurchase.items ?? [])].sort(
        (a: any, b: any) => Number(a.id) - Number(b.id),
      );

      for (const item of sortedItems) {
        const variantId = Number(item.variant_id);

        if (!states.has(variantId)) {
          states.set(variantId, {
            stock: Number(item.stock || 0),
            inventoryValue: Number(item.current_inventory_value ?? 0),
          });
        }
      }

      // Editing first restores the cancelled return's actual cost.
      if (editingReturnId) {
        for (const item of sortedItems) {
          const state = states.get(Number(item.variant_id))!;

          state.stock += Number(editingReturnOriginalQuantities[item.id] || 0);

          state.inventoryValue = preciseAdd(
            state.inventoryValue,
            Number(returnPurchase.editingInventoryByItem?.[item.id] ?? 0),
          );
        }
      }

      let actualInventoryCost = 0;

      for (const item of sortedItems) {
        const quantity = Number(returnQuantities[item.id] || 0);

        if (quantity <= 0) continue;

        const state = states.get(Number(item.variant_id))!;

        const reversal = calculateInventoryCostReversal({
          stock: state.stock,
          inventoryValue: state.inventoryValue,
          quantity,
          requestedCost: getPurchaseReturnLineTotal(item),
        });

        state.stock = reversal.remainingStock;
        state.inventoryValue = reversal.remainingValue;

        actualInventoryCost = preciseAdd(
          actualInventoryCost,
          reversal.actualCost,
        );
      }

      return {
        settlement: {
          ...settlement,
          inventoryCost: actualInventoryCost,
          costAdjustment: preciseSubtract(
            settlement.financialAmount,
            actualInventoryCost,
          ),
        },
        invalid: false,
      };
    } catch {
      return { settlement: null, invalid: true };
    }
  })();

  const purchaseReturnExactTotal =
    purchaseReturnPreview.settlement?.financialAmount ?? 0;

  const purchaseReturnCostAdjustment =
    purchaseReturnPreview.settlement?.costAdjustment ?? 0;

  const purchaseReturnDebtBase = returnPurchase
    ? preservePrecision(
        Math.min(
          Math.max(
            0,

            preciseSubtract(
              Number(returnPurchase.purchase?.total_amount || 0),
              Number(returnPurchase.purchase?.paid_amount || 0),
            ),
          ),

          Math.max(
            0,

            preciseAdd(
              Number(returnPurchase.purchase?.remaining_amount || 0),
              editingReturnId ? editingReturnOriginalDebtReduction : 0,
            ),
          ),
        ),
      )
    : 0;

  const purchaseReturnDebtReduction = preservePrecision(
    Math.min(purchaseReturnExactTotal, purchaseReturnDebtBase),
  );

  const purchaseReturnRefundable = Math.max(
    0,
    preciseSubtract(purchaseReturnExactTotal, purchaseReturnDebtReduction),
  );

  const purchaseReturnCashRefund =
    returnRefundMode === 'cash'
      ? returnSettleCashRefund
        ? roundMoney(purchaseReturnRefundable)
        : Math.floor(purchaseReturnRefundable + 0.000001)
      : 0;

  const purchaseReturnCreditAmount =
    returnRefundMode === 'credit'
      ? purchaseReturnRefundable
      : returnSettleCashRefund
        ? 0
        : Math.max(
            0,
            preciseSubtract(purchaseReturnRefundable, purchaseReturnCashRefund),
          );

  const purchaseReturnRoundingAdjustment =
    returnRefundMode === 'cash' && returnSettleCashRefund
      ? preciseSubtract(purchaseReturnCashRefund, purchaseReturnRefundable)
      : 0;

  const hasPurchaseHistoryFilters =
    Boolean(search.trim()) ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    dateBasis !== 'created' ||
    shiftFilter !== '' ||
    (activeTab === 'purchases' && paymentFilter !== 'all');

  return (
    <div
      className="purchase-history-responsive"
      style={{
        display: 'grid',
        gap: '10px',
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
            zIndex: 2147483647,
            padding: '12px 18px',
            borderRadius: '14px',
            background: 'rgba(37,99,235,0.96)',
            color: '#fff',
            fontWeight: 800,
            boxShadow: '0 18px 40px rgba(0,0,0,0.35)',
            pointerEvents: 'none',
          }}
        >
          {message}
        </div>
      )}

      <div
        className="glass-card purchase-history-filter-card"
        style={{
          padding: '12px 14px',
          borderRadius: '16px',
          display: 'grid',
          gap: '10px',
        }}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) auto',
            gap: '12px',
            alignItems: 'center',
            direction: 'rtl',
          }}
        >
          <div style={{ textAlign: 'right' }}>
            <h2 style={{ margin: 0, fontSize: '20px', lineHeight: 1.2 }}>
              سجل فواتير الشراء
            </h2>

            <p
              style={{
                margin: '4px 0 0',
                color: '#94a3b8',
                fontWeight: 700,
                fontSize: '12px',
              }}
            >
              متابعة فواتير الموردين ومرتجعات الشراء
            </p>
          </div>

          <div
            style={{
              color: '#cbd5e1',
              fontWeight: 900,
              fontSize: '13px',
              whiteSpace: 'nowrap',
            }}
          >
            عدد النتائج: {currentTotal}
          </div>
        </div>

        <div
          className="purchase-history-filters register-filter-layout"
          data-tab={activeTab}
          style={{
            display: 'grid',
            gridTemplateColumns:
              activeTab === 'purchases'
                ? 'auto 180px minmax(260px, 1fr) 150px 150px auto'
                : 'auto minmax(260px, 1fr) 150px 150px auto',
            gap: '10px',
            alignItems: 'center',
            direction: 'rtl',
          }}
        >
          {activeTab === 'purchases' && (
            <label className="register-filter-field">
              <span>حالة الفاتورة</span>
              <select
                className="purchase-history-payment-filter"
                value={paymentFilter}
                onChange={(e) =>
                  setPaymentFilter(e.target.value as 'all' | 'paid' | 'unpaid')
                }
                style={{
                  ...inputStyle,
                  height: '38px',
                }}
              >
                <option value="all">كل الفواتير</option>

                <option value="paid">مدفوعة</option>

                <option value="unpaid">غير مدفوعة</option>
              </select>
            </label>
          )}

          <label className="purchase-history-field purchase-history-search">
            <span>
              {activeTab === 'returns'
                ? 'بحث بالمرتجع أو الفاتورة الأصلية'
                : 'بحث بالفاتورة أو المورد'}
            </span>

            <input
              placeholder={
                activeTab === 'returns'
                  ? '#405 / PR-00025'
                  : '#405 أو اسم المورد'
              }
              title="البحث برقم الفاتورة أو المرتجع أو المورد أو الهاتف"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ ...inputStyle, height: '38px' }}
            />
          </label>

          <label className="purchase-history-field">
            <span>أساس التاريخ</span>

            <select
              value={dateBasis}
              onChange={(e) =>
                setDateBasis(
                  e.target.value === 'business' ? 'business' : 'created',
                )
              }
              style={{ ...inputStyle, height: '38px' }}
            >
              <option value="created">تاريخ التنفيذ</option>
              <option value="business">يوم العمل</option>
            </select>
          </label>

          <label className="purchase-history-field">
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
              style={{ ...inputStyle, height: '38px' }}
            />
          </label>

          <div className="register-date-range">
            <label className="purchase-history-field purchase-history-date-from">
              <span>من تاريخ</span>

              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                style={{ ...inputStyle, height: '38px' }}
              />
            </label>

            <label className="purchase-history-field purchase-history-date-to">
              <span>إلى تاريخ</span>

              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                style={{ ...inputStyle, height: '38px' }}
              />
            </label>
          </div>

          {hasPurchaseHistoryFilters && (
            <button
              className="purchase-history-clear"
              type="button"
              onClick={() => {
                setSearch('');
                setPaymentFilter('all');
                setDateFrom('');
                setDateTo('');
                setDateBasis('created');
                setShiftFilter('');
                setPurchasePage(1);
                setReturnPage(1);
              }}
              style={secondaryButtonStyle}
            >
              مسح الفلتر
            </button>
          )}
        </div>
      </div>

      <div
        className="glass-card purchase-history-tabs"
        style={{
          display: 'flex',
          gap: '8px',
          flexWrap: 'nowrap',
        }}
      >
        <button
          type="button"
          onClick={() => setActiveTab('purchases')}
          style={
            activeTab === 'purchases' ? activeTabButtonStyle : tabButtonStyle
          }
        >
          فواتير الشراء
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('returns')}
          style={
            activeTab === 'returns' ? activeTabButtonStyle : tabButtonStyle
          }
        >
          مرتجعات الشراء
        </button>
      </div>

      {activeTab === 'purchases' && (
        <div
          className="glass-card table-scroll purchase-history-list"
          style={{
            padding: '10px 12px',
            borderRadius: '16px',
            overflow: 'auto',
            height: '100%',
            minHeight: 0,
            maxWidth: '100%',
            boxSizing: 'border-box',
          }}
        >
          <table
            className="purchase-history-table purchase-invoices-table"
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
                  رقم
                </th>
                <th data-column="date" style={thStyle}>
                  التاريخ
                </th>
                <th data-column="supplier" style={thStyle}>
                  المورد
                </th>
                <th data-column="items" style={thStyle}>
                  الأصناف
                </th>
                <th data-column="amount" style={thStyle}>
                  المبلغ
                </th>
                <th data-column="payment" style={thStyle}>
                  الدفع / الحساب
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
                  <td colSpan={8} style={{ ...tdStyle, textAlign: 'center' }}>
                    جاري التحميل...
                  </td>
                </tr>
              )}

              {!loading &&
                rows.map((row) => {
                  const isCancelled =
                    row.status === 'cancelled' ||
                    row.payment_status === 'cancelled';
                  const hasReturns = Number(row.returned_amount || 0) > 0;

                  return (
                    <tr
                      key={row.id}
                      style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                    >
                      <td data-column="id" data-label="رقم" style={tdStyle}>
                        #{row.id}
                      </td>
                      <td
                        data-column="date"
                        data-label="التاريخ"
                        style={tdStyle}
                      >
                        <PurchaseOperationTime
                          createdAt={row.created_at}
                          accountingDate={row.accounting_date}
                          shiftId={row.shift_id}
                        />
                      </td>
                      <td
                        data-column="supplier"
                        data-label="المورد"
                        style={tdStyle}
                      >
                        <div
                          style={{
                            display: 'grid',
                            gap: '4px',
                            minWidth: 0,
                          }}
                        >
                          <strong>{row.supplier_name}</strong>
                          {row.supplier_phone && (
                            <span
                              style={{ color: '#94a3b8', fontSize: '12px' }}
                            >
                              {row.supplier_phone}
                            </span>
                          )}
                        </div>
                      </td>

                      <td
                        data-column="items"
                        data-label="الأصناف"
                        style={tdStyle}
                      >
                        <div style={{ display: 'grid', gap: '4px' }}>
                          <strong>{row.items_count || 0}</strong>
                          {hasReturns && (
                            <span
                              style={{
                                color: hasRemainingAmount(row.remaining_amount)
                                  ? '#fbbf24'
                                  : '#94a3b8',
                                fontSize: '12px',
                                fontWeight: 900,
                              }}
                            >
                              {hasRemainingAmount(row.remaining_amount)
                                ? `مرتجع مخصوم: ${money(row.returned_amount || 0)}`
                                : `مرتجع سابق: ${money(row.returned_amount || 0)}`}
                            </span>
                          )}
                        </div>
                      </td>

                      <td
                        data-column="amount"
                        data-label="المبلغ"
                        style={tdStyle}
                      >
                        <div
                          style={{
                            display: 'grid',
                            gap: '4px',
                            minWidth: 0,
                          }}
                        >
                          <strong
                            style={{
                              color: isCancelled ? '#94a3b8' : '#6ee7b7',
                            }}
                          >
                            الإجمالي:{' '}
                            {money(
                              row.settlement_total_amount ?? row.total_amount,
                            )}
                          </strong>

                          <span style={{ color: '#94a3b8', fontSize: '12px' }}>
                            قبل الخصم:{' '}
                            {money(
                              Number(row.sub_total || 0) > 0
                                ? row.sub_total
                                : Number(
                                    row.effective_exact_total_amount ??
                                      row.exact_total_amount ??
                                      row.total_amount ??
                                      0,
                                  ) + Number(row.discount_value || 0),
                            )}
                          </span>

                          {Number(row.discount_value || 0) > 0 && (
                            <span
                              style={{ color: '#fbbf24', fontSize: '12px' }}
                            >
                              خصم: {money(row.discount_value || 0)}
                              {row.discount_type === 'percent' &&
                              Number(row.discount_input || 0) > 0
                                ? ` (${Number(row.discount_input || 0)}%)`
                                : ''}
                            </span>
                          )}
                        </div>
                      </td>

                      <td
                        data-column="payment"
                        data-label="الدفع / الحساب"
                        style={tdStyle}
                      >
                        <div
                          style={{
                            display: 'grid',
                            gap: '4px',
                            minWidth: 0,
                          }}
                        >
                          <span style={{ color: '#6ee7b7', fontWeight: 900 }}>
                            إجمالي المسدد: {money(row.paid_amount)}
                          </span>

                          <span
                            style={{
                              color: '#bfdbfe',
                              fontSize: '12px',
                              fontWeight: 800,
                            }}
                          >
                            بالدفعات:{' '}
                            {money(
                              Math.max(
                                0,
                                preciseSubtract(
                                  Number(row.paid_amount || 0),
                                  Number(row.supplier_credit_applied || 0),
                                ),
                              ),
                            )}
                          </span>

                          {hasPositivePreciseAmount(
                            Number(row.supplier_credit_applied || 0),
                          ) && (
                            <span
                              style={{
                                color: '#fbbf24',
                                fontSize: '12px',
                                fontWeight: 900,
                              }}
                            >
                              من رصيد دائن:{' '}
                              {money(row.supplier_credit_applied || 0)}
                            </span>
                          )}

                          <span
                            style={{
                              color: hasRemainingAmount(row.remaining_amount)
                                ? '#fca5a5'
                                : '#94a3b8',
                              fontSize: '12px',
                              fontWeight: 800,
                            }}
                          >
                            متبقي: {money(row.remaining_amount)}
                          </span>

                          <span style={{ color: '#bfdbfe', fontSize: '12px' }}>
                            {getPaymentMethodLabel(row.payment_method)}
                          </span>
                        </div>
                      </td>

                      <td
                        data-column="status"
                        data-label="الحالة"
                        style={tdStyle}
                      >
                        <PaymentStatusBadge
                          status={
                            isCancelled ? 'cancelled' : row.payment_status
                          }
                        />
                      </td>

                      <td
                        data-column="actions"
                        data-label="إجراءات"
                        style={tdStyle}
                      >
                        <div
                          style={{
                            display: 'flex',
                            gap: '6px',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            minWidth: 0,
                            maxWidth: '175px',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => openDetails(row.id)}
                            style={smallButtonStyle}
                          >
                            عرض
                          </button>

                          {isAdmin && !isCancelled && (
                            <button
                              type="button"
                              onClick={() =>
                                navigate(`/purchases?edit=${row.id}`)
                              }
                              style={{
                                ...smallButtonStyle,
                                borderColor: 'rgba(59,130,246,0.45)',
                                color: '#bfdbfe',
                                background: 'rgba(59,130,246,0.10)',
                              }}
                            >
                              تعديل
                            </button>
                          )}

                          {!isCancelled &&
                            hasRemainingAmount(row.remaining_amount) && (
                              <button
                                type="button"
                                onClick={() => openPayment(row)}
                                style={{
                                  ...smallButtonStyle,
                                  borderColor: 'rgba(22,163,74,0.55)',
                                  color: 'var(--success, #16a34a)',
                                  background: 'rgba(22,163,74,0.12)',
                                }}
                              >
                                دفعة
                              </button>
                            )}

                          {!isCancelled && (
                            <button
                              type="button"
                              onClick={() => openReturnModal(row)}
                              style={{
                                ...smallButtonStyle,
                                borderColor: 'rgba(245,158,11,0.45)',
                                color: '#fcd34d',
                                background: 'rgba(245,158,11,0.08)',
                              }}
                            >
                              مرتجع
                            </button>
                          )}

                          {isAdmin && !isCancelled && !hasReturns && (
                            <button
                              type="button"
                              onClick={() => openCancelPurchaseModal(row)}
                              style={{
                                ...smallButtonStyle,
                                borderColor: 'rgba(239,68,68,0.45)',
                                color: '#fca5a5',
                                background: 'rgba(239,68,68,0.08)',
                              }}
                            >
                              إلغاء
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}

              {!loading && rows.length === 0 && (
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
                    لا توجد فواتير شراء
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <PaginationBar
            page={purchasePage}
            totalItems={total}
            loading={loading}
            onPageChange={(page) => {
              void loadPurchases(page);
            }}
          />
        </div>
      )}

      {activeTab === 'returns' && (
        <div
          className="glass-card table-scroll purchase-history-list"
          style={{
            padding: '10px 12px',
            borderRadius: '16px',
            overflow: 'auto',
            height: '100%',
            minHeight: 0,
            maxWidth: '100%',
            boxSizing: 'border-box',
          }}
        >
          <table
            className="purchase-history-table purchase-returns-table"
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
                  رقم المرتجع
                </th>
                <th data-column="invoice" style={thStyle}>
                  فاتورة الشراء
                </th>
                <th data-column="supplier" style={thStyle}>
                  المورد
                </th>
                <th data-column="items" style={thStyle}>
                  الأصناف
                </th>
                <th data-column="amount" style={thStyle}>
                  قيمة المرتجع
                </th>
                <th data-column="date" style={thStyle}>
                  التاريخ
                </th>
                <th data-column="actions" style={thStyle}>
                  إجراءات
                </th>
              </tr>
            </thead>

            <tbody>
              {loading && (
                <tr>
                  <td colSpan={7} style={{ ...tdStyle, textAlign: 'center' }}>
                    جاري التحميل...
                  </td>
                </tr>
              )}

              {!loading &&
                returnRows.map((row) => (
                  <tr
                    key={row.id}
                    style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                  >
                    <td
                      data-column="id"
                      data-label="رقم المرتجع"
                      style={tdStyle}
                    >
                      <div
                        style={{
                          display: 'grid',
                          gap: '3px',
                        }}
                      >
                        <strong>PR-{String(row.id).padStart(5, '0')}</strong>

                        {row.replacement_return_id ? (
                          <span
                            style={{
                              color: '#fbbf24',
                              fontSize: '11px',
                            }}
                          >
                            تم تعديله → #{row.replacement_return_id}
                          </span>
                        ) : row.cancelled_at ? (
                          <span
                            style={{
                              color: '#94a3b8',
                              fontSize: '11px',
                            }}
                          >
                            ملغي
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td
                      data-column="invoice"
                      data-label="فاتورة الشراء"
                      style={tdStyle}
                    >
                      #{row.purchase_id}
                    </td>

                    <td
                      data-column="supplier"
                      data-label="المورد"
                      style={tdStyle}
                    >
                      <div
                        style={{
                          display: 'grid',
                          gap: '4px',
                          minWidth: 0,
                        }}
                      >
                        <strong>{row.supplier_name}</strong>
                        {row.supplier_phone && (
                          <span style={{ color: '#94a3b8', fontSize: '12px' }}>
                            {row.supplier_phone}
                          </span>
                        )}
                      </div>
                    </td>

                    <td
                      data-column="items"
                      data-label="الأصناف"
                      style={tdStyle}
                    >
                      {row.items_count || 0}
                    </td>
                    <td
                      data-column="amount"
                      data-label="قيمة المرتجع"
                      style={{ ...tdStyle, color: '#fbbf24', fontWeight: 900 }}
                    >
                      {money(row.total_amount)}
                    </td>
                    <td data-column="date" data-label="التاريخ" style={tdStyle}>
                      <PurchaseOperationTime
                        createdAt={row.created_at}
                        accountingDate={row.accounting_date}
                        shiftId={row.shift_id}
                      />
                    </td>

                    <td
                      data-column="actions"
                      data-label="إجراءات"
                      style={tdStyle}
                    >
                      <div
                        style={{
                          display: 'flex',
                          gap: '6px',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => openReturnDetails(row.id)}
                          style={smallButtonStyle}
                        >
                          عرض
                        </button>

                        <button
                          type="button"
                          onClick={() => openDetails(row.purchase_id)}
                          style={smallButtonStyle}
                        >
                          الفاتورة
                        </button>

                        {isAdmin &&
                          !row.cancelled_at &&
                          Number(row.is_latest_active_return || 0) === 1 && (
                            <>
                              <button
                                type="button"
                                onClick={() => void openEditReturnModal(row)}
                                style={{
                                  ...smallButtonStyle,
                                  color: '#bfdbfe',
                                  borderColor: 'rgba(59,130,246,0.45)',
                                }}
                              >
                                تعديل
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setCancelReturnTarget(row);
                                  setCancelReturnFee('0');
                                  setCancelReturnReason('إلغاء مرتجع شراء');
                                  setCancelReturnAdminPassword('');
                                }}
                                style={{
                                  ...smallButtonStyle,
                                  color: '#fca5a5',
                                  borderColor: 'rgba(239,68,68,0.45)',
                                }}
                              >
                                إلغاء
                              </button>
                            </>
                          )}
                      </div>
                    </td>
                  </tr>
                ))}

              {!loading && returnRows.length === 0 && (
                <tr>
                  <td
                    colSpan={7}
                    style={{
                      ...tdStyle,
                      textAlign: 'center',
                      color: '#94a3b8',
                      padding: '28px',
                    }}
                  >
                    لا توجد مرتجعات شراء
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <PaginationBar
            page={returnPage}
            totalItems={returnTotal}
            loading={loading}
            onPageChange={(page) => {
              void loadReturns(page);
            }}
          />
        </div>
      )}

      {selectedPurchase && (
        <div
          className="theme-modal-overlay purchase-history-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card purchase-history-dialog purchase-details-modal"
            style={{ ...modalStyle, width: '900px' }}
          >
            <div
              className="purchase-dialog-header"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '12px',
                alignItems: 'center',
                marginBottom: '18px',
              }}
            >
              <div>
                <h3 style={{ margin: '0 0 6px' }}>
                  فاتورة شراء #{selectedPurchase.purchase.id}
                </h3>
                <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
                  المورد: {selectedPurchase.purchase.supplier_name}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setSelectedPurchase(null)}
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
                title="تاريخ الفاتورة"
                value={formatDate(selectedPurchase.purchase.created_at)}
              />

              <InfoCard
                title="قبل الخصم"
                value={money(
                  Number(selectedPurchase.purchase.sub_total || 0) > 0
                    ? selectedPurchase.purchase.sub_total
                    : Number(
                        selectedPurchase.purchase.exact_total_amount ??
                          selectedPurchase.purchase.total_amount ??
                          0,
                      ) + Number(selectedPurchase.purchase.discount_value || 0),
                )}
              />

              <InfoCard
                title="الخصم المحاسبي"
                value={
                  selectedPurchase.purchase.discount_type === 'percent'
                    ? `${money(selectedPurchase.purchase.discount_value || 0)} (${Number(selectedPurchase.purchase.discount_input || 0)}%)`
                    : money(selectedPurchase.purchase.discount_value || 0)
                }
              />
              <InfoCard
                title="الإجمالي الفعلي بعد الخصم"
                value={money(
                  selectedPurchase.purchase.effective_exact_total_amount ??
                    selectedPurchase.purchase.exact_total_amount ??
                    selectedPurchase.purchase.total_amount,
                )}
              />

              {selectedPurchase.transfer_fee && (
                <InfoCard
                  title="رسوم تحويل عند إنشاء الفاتورة"
                  value={
                    Number(selectedPurchase.transfer_fee.amount).toFixed(2) +
                    ' ج.م' +
                    (selectedPurchase.transfer_fee.cancelled_at
                      ? ' (ملغي)'
                      : '')
                  }
                />
              )}
              <InfoCard
                title="فرق التسوية النقدية"
                value={formatSignedPreciseMoney(
                  selectedPurchase.purchase.effective_rounding_adjustment ??
                    selectedPurchase.purchase.rounding_adjustment ??
                    0,
                )}
              />

              <InfoCard
                title="إجمالي الفاتورة المستحق"
                value={money(
                  selectedPurchase.purchase.settlement_total_amount ??
                    selectedPurchase.purchase.total_amount,
                )}
              />
              <InfoCard
                title="المرتجع"
                value={money(selectedPurchase.purchase.returned_amount || 0)}
              />
              <InfoCard
                title="إجمالي المسدد"
                value={money(selectedPurchase.purchase.paid_amount)}
              />

              <InfoCard
                title="مسدد بالدفعات"
                value={money(
                  Math.max(
                    0,
                    preciseSubtract(
                      Number(selectedPurchase.purchase.paid_amount || 0),
                      Number(
                        selectedPurchase.purchase.supplier_credit_applied || 0,
                      ),
                    ),
                  ),
                )}
              />

              <InfoCard
                title="مسدد من رصيد دائن"
                value={money(
                  selectedPurchase.purchase.supplier_credit_applied || 0,
                )}
              />

              <InfoCard
                title="صافي النقدية للفاتورة (الإنشاء والتعديل)"
                value={money(selectedPurchase.original_cash_out || 0)}
              />

              <InfoCard
                title="زيادة الدفع المُرحّلة لرصيد المورد"
                value={money(selectedPurchase.purchase_overpayment_credit || 0)}
              />

              <InfoCard
                title="المتبقي"
                value={money(selectedPurchase.purchase.remaining_amount)}
              />
              <InfoCard
                title="الحساب المالي"
                value={getPaymentMethodLabel(
                  selectedPurchase.purchase.payment_method,
                )}
              />
              <InfoCard
                title="الحالة"
                value={paymentStatusName(
                  selectedPurchase.purchase.payment_status,
                )}
              />
            </div>

            {String(selectedPurchase.purchase.notes || '').trim() && (
              <div
                style={{
                  marginBottom: '18px',
                  padding: '12px 14px',
                  borderRadius: '12px',
                  background: 'rgba(59,130,246,0.08)',
                  border: '1px solid rgba(59,130,246,0.22)',
                  display: 'grid',
                  gap: '6px',
                }}
              >
                <span
                  style={{
                    color: '#93c5fd',
                    fontSize: '12px',
                    fontWeight: 900,
                  }}
                >
                  ملاحظات الفاتورة
                </span>

                <div
                  style={{
                    color: '#e2e8f0',
                    lineHeight: 1.7,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {selectedPurchase.purchase.notes}
                </div>
              </div>
            )}

            <h4 style={{ margin: '0 0 12px' }}>الأصناف</h4>

            <div className="purchase-dialog-table-container">
              <table
                className="purchase-dialog-table purchase-detail-items"
                style={{
                  width: '100%',
                  minWidth: 0,
                  borderCollapse: 'collapse',
                  direction: 'rtl',
                }}
              >
                <thead>
                  <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                    <th data-column="product" style={thStyle}>
                      الصنف
                    </th>
                    <th data-column="barcode" style={thStyle}>
                      باركود
                    </th>
                    <th data-column="size" style={thStyle}>
                      المقاس
                    </th>
                    <th data-column="color" style={thStyle}>
                      اللون
                    </th>
                    <th data-column="quantity" style={thStyle}>
                      الكمية
                    </th>
                    <th data-column="returned" style={thStyle}>
                      مرتجع
                    </th>
                    <th data-column="available" style={thStyle}>
                      متاح
                    </th>
                    <th data-column="price" style={thStyle}>
                      سعر الشراء المحفوظ
                    </th>
                    <th data-column="cost" style={thStyle}>
                      تكلفة الوحدة
                    </th>
                    <th data-column="sale" style={thStyle}>
                      سعر البيع الحالي
                    </th>
                    <th data-column="total" style={thStyle}>
                      صافي الصنف
                    </th>
                    <th data-column="print" style={thStyle}>
                      طباعة
                    </th>
                  </tr>
                </thead>

                <tbody>
                  {(selectedPurchase.items ?? []).map((item: any) => (
                    <tr
                      key={item.id}
                      style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                    >
                      <td
                        data-column="product"
                        data-label="الصنف"
                        style={tdStyle}
                      >
                        <LiveProductValue
                          original={item.product_name}
                          current={item.current_product_name}
                        />
                      </td>
                      <td
                        data-column="barcode"
                        data-label="باركود"
                        style={tdStyle}
                      >
                        <LiveProductValue
                          original={item.barcode}
                          current={item.current_barcode}
                        />
                      </td>
                      <td
                        data-column="size"
                        data-label="المقاس"
                        style={tdStyle}
                      >
                        <LiveProductValue
                          original={item.size}
                          current={item.current_size}
                        />
                      </td>
                      <td
                        data-column="color"
                        data-label="اللون"
                        style={tdStyle}
                      >
                        <LiveProductValue
                          original={item.color}
                          current={item.current_color}
                        />
                      </td>

                      <td
                        data-column="quantity"
                        data-label="الكمية"
                        style={tdStyle}
                      >
                        {item.quantity}
                      </td>
                      <td
                        data-column="returned"
                        data-label="مرتجع"
                        style={tdStyle}
                      >
                        {item.returned_quantity || 0}
                      </td>
                      <td
                        data-column="available"
                        data-label="متاح"
                        style={tdStyle}
                      >
                        {item.returnable_quantity ?? item.quantity}
                      </td>
                      <td
                        data-column="price"
                        data-label="سعر الشراء المحفوظ"
                        style={{ ...tdStyle, whiteSpace: 'nowrap' }}
                      >
                        {String(preservePrecision(item.unit_cost))}
                        {' ج.م'}
                      </td>

                      <td
                        data-column="cost"
                        data-label="تكلفة الوحدة"
                        style={{
                          ...tdStyle,
                          whiteSpace: 'nowrap',
                          color: '#6ee7b7',
                        }}
                      >
                        {Number(item.quantity) > 0 && item.line_total != null
                          ? truncateForDisplay(
                              preciseDivide(item.line_total, item.quantity),
                              6,
                            ) + ' ج.م'
                          : '-'}
                      </td>

                      <td
                        data-column="sale"
                        data-label="سعر البيع الحالي"
                        style={tdStyle}
                      >
                        {item.sell_price == null ? (
                          '—'
                        ) : Number(item.discount_price) > 0 &&
                          Number(item.discount_price) <
                            Number(item.sell_price) ? (
                          <div
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'flex-start',
                              gap: '4px',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <span
                              style={{
                                color: '#4ade80',
                                fontSize: '15px',
                                fontWeight: 900,
                              }}
                            >
                              {money(item.discount_price)}
                            </span>

                            <span
                              style={{
                                color: '#94a3b8',
                                fontSize: '12px',
                                fontWeight: 600,
                                textDecoration: 'line-through',
                                textDecorationColor: '#f87171',
                                textDecorationThickness: '1.5px',
                              }}
                            >
                              {money(item.sell_price)}
                            </span>
                          </div>
                        ) : (
                          <span
                            style={{
                              fontWeight: 800,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {money(item.sell_price)}
                          </span>
                        )}
                      </td>

                      <td
                        data-column="total"
                        data-label="صافي الصنف"
                        style={tdStyle}
                      >
                        {money(item.line_total)}
                      </td>

                      <td
                        data-column="print"
                        data-label="طباعة"
                        style={tdStyle}
                      >
                        {selectedPurchase.purchase.status !== 'cancelled' &&
                          selectedPurchase.purchase.status !==
                            'opening_balance' &&
                          Boolean(
                            String(item.current_barcode ?? '').trim(),
                          ) && (
                            <button
                              type="button"
                              disabled={printingPurchaseId !== null}
                              onClick={() =>
                                void printHistoryPurchaseItemBarcode(
                                  Number(selectedPurchase.purchase.id),
                                  Number(item.id),
                                )
                              }
                              style={{
                                ...smallButtonStyle,
                                borderColor: 'rgba(34,197,94,0.45)',
                                color: '#86efac',
                                background: 'rgba(34,197,94,0.10)',
                                whiteSpace: 'nowrap',
                                opacity: printingPurchaseId !== null ? 0.5 : 1,
                              }}
                            >
                              🖨 باركود
                            </button>
                          )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h4 style={{ margin: '22px 0 12px' }}>المدفوعات</h4>

            <div className="purchase-dialog-table-container">
              <table
                className="purchase-dialog-table purchase-detail-payments"
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  direction: 'rtl',
                }}
              >
                <thead>
                  <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                    <th data-column="date" style={thStyle}>
                      التاريخ
                    </th>
                    <th data-column="amount" style={thStyle}>
                      المبلغ
                    </th>
                    <th data-column="account" style={thStyle}>
                      الحساب المالي
                    </th>
                    <th data-column="status" style={thStyle}>
                      الحالة
                    </th>
                    <th data-column="notes" style={thStyle}>
                      ملاحظات
                    </th>
                  </tr>
                </thead>

                <tbody>
                  {(selectedPurchase.payments ?? []).map((payment: any) => {
                    const isReplaced = Boolean(payment.replacement_batch_id);

                    const isCancelled = Boolean(payment.batch_cancelled_at);

                    const isInactive = isReplaced || isCancelled;

                    return (
                      <tr
                        key={payment.id}
                        style={{
                          borderTop: '1px solid rgba(255,255,255,0.06)',
                          opacity: isInactive ? 0.65 : 1,
                        }}
                      >
                        <td
                          data-column="date"
                          data-label="التاريخ"
                          style={tdStyle}
                        >
                          {formatDate(payment.created_at)}
                        </td>

                        <td
                          data-column="amount"
                          data-label="المبلغ"
                          style={{
                            ...tdStyle,
                            textDecoration: isInactive
                              ? 'line-through'
                              : 'none',
                          }}
                        >
                          {money(payment.amount)}
                        </td>

                        <td
                          data-column="account"
                          data-label="الحساب المالي"
                          style={tdStyle}
                        >
                          {getPaymentMethodLabel(payment.payment_method)}
                        </td>

                        <td
                          data-column="status"
                          data-label="الحالة"
                          style={tdStyle}
                        >
                          {isReplaced ? (
                            <span style={{ color: '#fbbf24', fontWeight: 900 }}>
                              تم تعديلها
                            </span>
                          ) : isCancelled ? (
                            <span style={{ color: '#fca5a5', fontWeight: 900 }}>
                              ملغاة
                            </span>
                          ) : (
                            <span style={{ color: '#6ee7b7', fontWeight: 900 }}>
                              فعالة
                            </span>
                          )}
                        </td>

                        <td
                          data-column="notes"
                          data-label="ملاحظات"
                          style={tdStyle}
                        >
                          {isCancelled
                            ? payment.batch_cancel_reason ||
                              payment.notes ||
                              'دفعة ملغاة'
                            : payment.notes || '—'}
                        </td>
                      </tr>
                    );
                  })}

                  {(selectedPurchase.payments ?? []).length === 0 && (
                    <tr>
                      <td
                        colSpan={5}
                        style={{
                          ...tdStyle,
                          textAlign: 'center',
                          color: '#94a3b8',
                          padding: '20px',
                        }}
                      >
                        لا توجد مدفوعات
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {(selectedPurchase.account_credit_allocations ?? []).length > 0 && (
              <div style={{ marginTop: '22px' }}>
                <h4>تسويات من رصيد المورد الدائن</h4>

                <div className="purchase-dialog-table-container">
                  <table
                    className="purchase-dialog-table purchase-detail-account-credit"
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      direction: 'rtl',
                    }}
                  >
                    <thead>
                      <tr>
                        <th data-column="source" style={thStyle}>
                          المصدر
                        </th>
                        <th data-column="amount" style={thStyle}>
                          المبلغ المستخدم
                        </th>
                        <th data-column="date" style={thStyle}>
                          التاريخ
                        </th>
                        <th data-column="status" style={thStyle}>
                          الحالة
                        </th>
                      </tr>
                    </thead>

                    <tbody>
                      {(selectedPurchase.account_credit_allocations ?? []).map(
                        (allocation: any) => {
                          const sourceName =
                            allocation.source_type === 'opening_credit'
                              ? 'رصيد افتتاحي'
                              : allocation.source_type === 'advance_payment'
                                ? 'دفعة مقدمة'
                                : allocation.source_type ===
                                    'purchase_overpayment'
                                  ? 'زيادة دفع فاتورة'
                                  : 'زيادة دفعة مورد';

                          return (
                            <tr key={allocation.id}>
                              <td
                                data-column="source"
                                data-label="المصدر"
                                style={tdStyle}
                              >
                                {sourceName} #
                                {allocation.source_id ?? allocation.credit_id}
                              </td>

                              <td
                                data-column="amount"
                                data-label="المبلغ المستخدم"
                                style={tdStyle}
                              >
                                {money(allocation.amount)}
                              </td>

                              <td
                                data-column="date"
                                data-label="التاريخ"
                                style={tdStyle}
                              >
                                {formatDate(allocation.created_at)}
                              </td>

                              <td
                                data-column="status"
                                data-label="الحالة"
                                style={tdStyle}
                              >
                                {allocation.cancelled_at
                                  ? 'تم عكس التسوية'
                                  : 'تمت التسوية'}
                              </td>
                            </tr>
                          );
                        },
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {(selectedPurchase.credit_allocations ?? []).length > 0 && (
              <>
                <h4 style={{ margin: '22px 0 12px' }}>تسويات الرصيد الدائن</h4>

                <div className="purchase-dialog-table-container">
                  <table
                    className="purchase-dialog-table purchase-detail-return-credit"
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      direction: 'rtl',
                    }}
                  >
                    <thead>
                      <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                        <th data-column="source" style={thStyle}>
                          مرتجع المصدر
                        </th>

                        <th data-column="invoice" style={thStyle}>
                          الفاتورة الأصلية
                        </th>

                        <th data-column="amount" style={thStyle}>
                          القيمة
                        </th>

                        <th data-column="status" style={thStyle}>
                          الحالة
                        </th>

                        <th data-column="date" style={thStyle}>
                          التاريخ
                        </th>
                      </tr>
                    </thead>

                    <tbody>
                      {(selectedPurchase.credit_allocations ?? []).map(
                        (allocation: any) => {
                          const cancelled = Boolean(allocation.cancelled_at);

                          return (
                            <tr
                              key={allocation.id}
                              style={{
                                borderTop: '1px solid rgba(255,255,255,0.06)',

                                opacity: cancelled ? 0.65 : 1,
                              }}
                            >
                              <td
                                data-column="source"
                                data-label="مرتجع المصدر"
                                style={tdStyle}
                              >
                                #{allocation.return_id}
                              </td>

                              <td
                                data-column="invoice"
                                data-label="الفاتورة الأصلية"
                                style={tdStyle}
                              >
                                #{allocation.source_purchase_id}
                              </td>

                              <td
                                data-column="amount"
                                data-label="القيمة"
                                style={{
                                  ...tdStyle,

                                  textDecoration: cancelled
                                    ? 'line-through'
                                    : 'none',
                                }}
                              >
                                {money(allocation.amount)}
                              </td>

                              <td
                                data-column="status"
                                data-label="الحالة"
                                style={tdStyle}
                              >
                                {cancelled ? (
                                  <span
                                    style={{
                                      color: '#fca5a5',
                                      fontWeight: 900,
                                    }}
                                  >
                                    تم عكسها
                                  </span>
                                ) : (
                                  <span
                                    style={{
                                      color: '#fbbf24',
                                      fontWeight: 900,
                                    }}
                                  >
                                    مستخدمة
                                  </span>
                                )}
                              </td>

                              <td
                                data-column="date"
                                data-label="التاريخ"
                                style={tdStyle}
                              >
                                {formatDate(allocation.created_at)}
                              </td>
                            </tr>
                          );
                        },
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {(selectedPurchase.returns ?? []).length > 0 && (
              <>
                <h4 style={{ margin: '22px 0 12px' }}>مرتجعات هذه الفاتورة</h4>

                <div className="purchase-dialog-table-container">
                  <table
                    className="purchase-dialog-table purchase-detail-returns"
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      direction: 'rtl',
                    }}
                  >
                    <thead>
                      <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                        <th data-column="id" style={thStyle}>
                          رقم المرتجع
                        </th>
                        <th data-column="amount" style={thStyle}>
                          القيمة
                        </th>
                        <th data-column="date" style={thStyle}>
                          التاريخ
                        </th>
                        <th data-column="notes" style={thStyle}>
                          ملاحظات
                        </th>
                      </tr>
                    </thead>

                    <tbody>
                      {(selectedPurchase.returns ?? []).map(
                        (purchaseReturn: any) => (
                          <tr
                            key={purchaseReturn.id}
                            style={{
                              borderTop: '1px solid rgba(255,255,255,0.06)',
                            }}
                          >
                            <td
                              data-column="id"
                              data-label="رقم المرتجع"
                              style={tdStyle}
                            >
                              #{purchaseReturn.id}
                            </td>
                            <td
                              data-column="amount"
                              data-label="القيمة"
                              style={tdStyle}
                            >
                              {money(purchaseReturn.total_amount)}
                            </td>
                            <td
                              data-column="date"
                              data-label="التاريخ"
                              style={tdStyle}
                            >
                              {formatDate(purchaseReturn.created_at)}
                            </td>
                            <td
                              data-column="notes"
                              data-label="ملاحظات"
                              style={tdStyle}
                            >
                              {purchaseReturn.notes || '—'}
                            </td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            <div
              className="purchase-dialog-actions"
              style={{
                display: 'flex',
                justifyContent: 'flex-start',
                gap: '10px',
                marginTop: '22px',
                flexWrap: 'wrap',
              }}
            >
              {selectedPurchase.purchase.payment_status !== 'cancelled' &&
                hasRemainingAmount(
                  selectedPurchase.purchase.remaining_amount,
                ) && (
                  <button
                    type="button"
                    onClick={() =>
                      openPayment({
                        id: selectedPurchase.purchase.id,
                        supplier_id: selectedPurchase.purchase.supplier_id,
                        supplier_name: selectedPurchase.purchase.supplier_name,
                        supplier_phone:
                          selectedPurchase.purchase.supplier_phone,
                        total_amount: selectedPurchase.purchase.total_amount,
                        paid_amount: selectedPurchase.purchase.paid_amount,
                        remaining_amount:
                          selectedPurchase.purchase.remaining_amount,
                        payment_status:
                          selectedPurchase.purchase.payment_status,
                        payment_method:
                          selectedPurchase.purchase.payment_method,
                        notes: selectedPurchase.purchase.notes,
                        created_at: selectedPurchase.purchase.created_at,
                        items_count: selectedPurchase.items?.length || 0,
                      })
                    }
                    style={primaryButtonStyle}
                  >
                    تسجيل دفعة
                  </button>
                )}

              {selectedPurchase.purchase.payment_status !== 'cancelled' && (
                <button
                  type="button"
                  onClick={() =>
                    openReturnModal({
                      id: selectedPurchase.purchase.id,
                      supplier_id: selectedPurchase.purchase.supplier_id,
                      supplier_name: selectedPurchase.purchase.supplier_name,
                      supplier_phone: selectedPurchase.purchase.supplier_phone,
                      total_amount: selectedPurchase.purchase.total_amount,
                      paid_amount: selectedPurchase.purchase.paid_amount,
                      remaining_amount:
                        selectedPurchase.purchase.remaining_amount,
                      payment_status: selectedPurchase.purchase.payment_status,
                      payment_method: selectedPurchase.purchase.payment_method,
                      notes: selectedPurchase.purchase.notes,
                      created_at: selectedPurchase.purchase.created_at,
                      items_count: selectedPurchase.items?.length || 0,
                      returned_amount:
                        selectedPurchase.purchase.returned_amount || 0,
                    })
                  }
                  style={{
                    ...secondaryButtonStyle,
                    borderColor: '#f59e0b',
                    color: '#fde68a',
                  }}
                >
                  إنشاء مرتجع
                </button>
              )}

              {selectedPurchase.purchase.status !== 'cancelled' &&
                selectedPurchase.purchase.status !== 'opening_balance' && (
                  <button
                    type="button"
                    disabled={printingPurchaseId !== null}
                    onClick={() =>
                      void printHistoryPurchaseBarcodes(
                        Number(selectedPurchase.purchase.id),
                      )
                    }
                    style={{
                      ...secondaryButtonStyle,
                      borderColor: '#22c55e',
                      color: '#86efac',
                    }}
                  >
                    {printingPurchaseId === Number(selectedPurchase.purchase.id)
                      ? 'جاري الطباعة...'
                      : 'طباعة باركود أصناف الفاتورة'}
                  </button>
                )}

              <button
                type="button"
                onClick={() => setSelectedPurchase(null)}
                style={secondaryButtonStyle}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedReturn && (
        <div
          className="theme-modal-overlay purchase-history-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card purchase-history-dialog purchase-return-details-modal"
            style={{ ...modalStyle, width: '820px' }}
          >
            <div
              className="purchase-dialog-header"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '12px',
                alignItems: 'center',
                marginBottom: '18px',
              }}
            >
              <div>
                <h3 style={{ margin: '0 0 6px' }}>
                  مرتجع شراء #{selectedReturn.return.id}
                </h3>
                <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
                  فاتورة شراء #{selectedReturn.return.purchase_id} | المورد:{' '}
                  {selectedReturn.return.supplier_name}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setSelectedReturn(null)}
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
                title="قيمة المرتجع الفعلية"
                value={money(
                  selectedReturn.return.exact_total_amount ??
                    selectedReturn.return.total_amount,
                )}
              />

              <InfoCard
                title="فرق التقريب"
                value={formatSignedPreciseMoney(
                  selectedReturn.return.rounding_adjustment || 0,
                )}
              />

              <InfoCard
                title="تسوية المورد"
                value={money(selectedReturn.return.total_amount)}
              />
              <InfoCard
                title="التاريخ"
                value={formatDate(selectedReturn.return.created_at)}
              />
              <InfoCard
                title="ملاحظات"
                value={selectedReturn.return.notes || '—'}
              />
            </div>

            <h4 style={{ margin: '0 0 12px' }}>أصناف المرتجع</h4>

            <div className="purchase-dialog-table-container">
              <table
                className="purchase-dialog-table purchase-return-detail-items"
                style={{
                  width: '100%',
                  minWidth: 0,
                  borderCollapse: 'collapse',
                  direction: 'rtl',
                }}
              >
                <thead>
                  <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                    <th data-column="product" style={thStyle}>
                      الصنف
                    </th>
                    <th data-column="barcode" style={thStyle}>
                      باركود
                    </th>
                    <th data-column="size" style={thStyle}>
                      المقاس
                    </th>
                    <th data-column="color" style={thStyle}>
                      اللون
                    </th>
                    <th data-column="quantity" style={thStyle}>
                      الكمية
                    </th>
                    <th data-column="price" style={thStyle}>
                      سعر الشراء
                    </th>
                    <th data-column="total" style={thStyle}>
                      الإجمالي
                    </th>
                  </tr>
                </thead>

                <tbody>
                  {(selectedReturn.items ?? []).map((item: any) => (
                    <tr
                      key={item.id}
                      style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                    >
                      <td
                        data-column="product"
                        data-label="الصنف"
                        style={tdStyle}
                      >
                        <LiveProductValue
                          original={item.product_name}
                          current={item.current_product_name}
                        />
                      </td>
                      <td
                        data-column="barcode"
                        data-label="باركود"
                        style={tdStyle}
                      >
                        <LiveProductValue
                          original={item.barcode}
                          current={item.current_barcode}
                        />
                      </td>
                      <td
                        data-column="size"
                        data-label="المقاس"
                        style={tdStyle}
                      >
                        <LiveProductValue
                          original={item.size}
                          current={item.current_size}
                        />
                      </td>
                      <td
                        data-column="color"
                        data-label="اللون"
                        style={tdStyle}
                      >
                        <LiveProductValue
                          original={item.color}
                          current={item.current_color}
                        />
                      </td>

                      <td
                        data-column="quantity"
                        data-label="الكمية"
                        style={tdStyle}
                      >
                        {item.quantity}
                      </td>
                      <td
                        data-column="price"
                        data-label="سعر الشراء"
                        style={tdStyle}
                      >
                        {money(item.unit_cost)}
                      </td>
                      <td
                        data-column="total"
                        data-label="الإجمالي"
                        style={tdStyle}
                      >
                        {money(item.line_total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div
              className="purchase-dialog-actions"
              style={{
                display: 'flex',
                justifyContent: 'flex-start',
                gap: '10px',
                marginTop: '22px',
              }}
            >
              <button
                type="button"
                onClick={() => {
                  const purchaseId = selectedReturn.return.purchase_id;
                  setSelectedReturn(null);
                  void openDetails(purchaseId);
                }}
                style={primaryButtonStyle}
              >
                عرض الفاتورة الأصلية
              </button>

              <button
                type="button"
                onClick={() => setSelectedReturn(null)}
                style={secondaryButtonStyle}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {cancelPurchaseTarget && (
        <div
          className="theme-modal-overlay purchase-history-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card purchase-history-dialog purchase-cancel-modal"
            style={modalStyle}
          >
            <h3 style={{ margin: '0 0 8px' }}>
              إلغاء فاتورة شراء #{cancelPurchaseTarget.id}
            </h3>

            <p
              style={{ margin: '0 0 16px', color: '#94a3b8', fontWeight: 700 }}
            >
              سيتم خصم كميات الفاتورة من المخزون وعكس حساب المورد. لن يتم حذف
              الفاتورة من السجل.
            </p>

            <div style={{ display: 'grid', gap: '12px' }}>
              <InfoCard
                title="المورد"
                value={cancelPurchaseTarget.supplier_name || '—'}
              />
              <InfoCard
                title="إجمالي الفاتورة"
                value={money(cancelPurchaseTarget.total_amount)}
              />
              <InfoCard
                title="الأصناف"
                value={String(cancelPurchaseTarget.items_count || 0)}
              />

              <TransferFeeRefundQuestion
                fee={cancelPurchaseFee}
                value={refundPurchaseFee}
                onChange={setRefundPurchaseFee}
                disabled={cancellingPurchase}
              />

              <div style={fieldStyle}>
                <label style={labelStyle}>سبب الإلغاء</label>
                <input
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="سبب إلغاء فاتورة الشراء"
                  style={inputStyle}
                  autoFocus
                />
                <div style={fieldStyle}>
                  <label style={labelStyle}>كلمة مرور المدير</label>

                  <input
                    type="password"
                    value={cancelAdminPassword}
                    onChange={(e) => setCancelAdminPassword(e.target.value)}
                    placeholder="كلمة مرور المدير"
                    style={inputStyle}
                  />
                </div>
              </div>
            </div>

            <div
              className="purchase-dialog-actions"
              style={{
                display: 'flex',
                gap: '10px',
                justifyContent: 'flex-start',
                flexWrap: 'wrap',
                marginTop: '22px',
              }}
            >
              <button
                type="button"
                onClick={saveCancelPurchase}
                disabled={cancellingPurchase}
                style={{
                  ...dangerSolidButtonStyle,
                  opacity: cancellingPurchase ? 0.6 : 1,
                  cursor: cancellingPurchase ? 'not-allowed' : 'pointer',
                }}
              >
                {cancellingPurchase ? 'جاري الإلغاء...' : 'تأكيد الإلغاء'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setCancelPurchaseTarget(null);
                  setCancelReason('');
                }}
                style={secondaryButtonStyle}
              >
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}

      {returnPurchase && (
        <div
          className="theme-modal-overlay purchase-history-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card purchase-history-dialog purchase-return-modal"
            style={{ ...modalStyle, width: '900px' }}
          >
            <div
              className="purchase-dialog-header"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '12px',
                alignItems: 'center',
                marginBottom: '18px',
              }}
            >
              <div>
                <h3 style={{ margin: '0 0 6px' }}>
                  {editingReturnId
                    ? `تعديل مرتجع شراء #${editingReturnId}`
                    : `إنشاء مرتجع شراء من فاتورة #${returnPurchase.purchase.id}`}
                </h3>
                <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
                  المورد: {returnPurchase.purchase.supplier_name}
                </p>
              </div>

              <button
                type="button"
                onClick={() => resetReturnEditor()}
                style={closeButtonStyle}
              >
                ×
              </button>
            </div>

            <div style={{ display: 'grid', gap: '12px' }}>
              <div style={fieldStyle}>
                <label style={labelStyle}>ملاحظات المرتجع</label>
                <input
                  placeholder="مثال: قطعة تالفة / رجوع للمورد"
                  value={returnNotes}
                  onChange={(e) => setReturnNotes(e.target.value)}
                  style={inputStyle}
                />
              </div>

              {editingReturnId && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns:
                      'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
                    gap: '12px',
                  }}
                >
                  <div style={fieldStyle}>
                    <label style={labelStyle}>سبب التعديل</label>

                    <input
                      value={returnEditReason}
                      onChange={(e) => setReturnEditReason(e.target.value)}
                      style={inputStyle}
                    />
                  </div>

                  <div style={fieldStyle}>
                    <label style={labelStyle}>كلمة مرور المدير</label>

                    <input
                      type="password"
                      value={returnAdminPassword}
                      onChange={(e) => setReturnAdminPassword(e.target.value)}
                      style={inputStyle}
                    />
                  </div>
                </div>
              )}

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns:
                    'repeat(auto-fit, minmax(min(100%, 170px), 1fr))',
                  gap: '12px',
                }}
              >
                <InfoCard
                  title="قيمة المرتجع"
                  value={
                    purchaseReturnPreview.invalid
                      ? '---'
                      : money(purchaseReturnExactTotal)
                  }
                />

                <InfoCard
                  title="يخصم من مديونية المورد"
                  value={money(purchaseReturnDebtReduction)}
                />

                {purchaseReturnCostAdjustment !== 0 && (
                  <>
                    <InfoCard
                      title="تكلفة المخزون المرتجع"
                      value={money(
                        purchaseReturnPreview.settlement?.inventoryCost ?? 0,
                      )}
                    />
                    <InfoCard
                      title="صافي فرق تكلفة مرتجعات الشراء"
                      value={formatSignedPreciseMoney(
                        purchaseReturnCostAdjustment,
                      )}
                    />
                  </>
                )}

                {purchaseReturnPreview.invalid && (
                  <div style={{ color: '#fbbf24' }}>
                    فرق قيمة الفاتورة يحتاج مراجعة محاسبية قبل حفظ المرتجع
                  </div>
                )}

                <InfoCard
                  title="المستحق من المورد"
                  value={money(purchaseReturnRefundable)}
                />

                {purchaseReturnRefundable > 0 &&
                  returnRefundMode === 'cash' && (
                    <InfoCard
                      title="المبلغ المستلم فعليًا"
                      value={money(purchaseReturnCashRefund)}
                    />
                  )}

                {purchaseReturnCreditAmount > 0 && (
                  <InfoCard
                    title="رصيد دائن عند المورد"
                    value={money(purchaseReturnCreditAmount)}
                  />
                )}

                {purchaseReturnRoundingAdjustment !== 0 && (
                  <InfoCard
                    title="فرق التسوية"
                    value={formatSignedPreciseMoney(
                      purchaseReturnRoundingAdjustment,
                    )}
                  />
                )}
              </div>

              {purchaseReturnRefundable > 0 && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns:
                      'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
                    gap: '12px',
                  }}
                >
                  <div style={fieldStyle}>
                    <label style={labelStyle}>طريقة فرق المرتجع</label>
                    <select
                      value={returnRefundMode}
                      onChange={(e) => {
                        const mode = e.target.value as 'cash' | 'credit';

                        setReturnRefundMode(mode);

                        if (mode === 'credit') {
                          setReturnSettleCashRefund(false);
                        }
                      }}
                      style={inputStyle}
                    >
                      <option value="cash">المورد رجع فلوس الآن</option>
                      <option value="credit">يتحفظ رصيد دائن عند المورد</option>
                    </select>
                  </div>

                  {returnRefundMode === 'cash' && (
                    <div style={fieldStyle}>
                      <label style={labelStyle}>الفلوس دخلت على حساب</label>
                      <select
                        value={returnRefundAccount}
                        onChange={(e) => setReturnRefundAccount(e.target.value)}
                        style={inputStyle}
                      >
                        {configuredPaymentOptions(
                          CASH_ACCOUNT_OPTIONS,
                          paymentMethodSettings,
                          {
                            current: editingReturnId
                              ? [returnOriginalAccount]
                              : [],
                            retain: [returnRefundAccount],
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
                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '10px',
                          fontWeight: 800,
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"

                          checked={returnSettleCashRefund}

                          onChange={(e) =>
                            setReturnSettleCashRefund(e.target.checked)
                          }
                        />
                        تسوية كامل رد المورد لأقرب جنيه
                      </label>
                      <div
                        style={{
                          color: '#94a3b8',
                          fontSize: '12px',
                          lineHeight: 1.7,
                        }}
                      >
                        المستحق من المورد: {money(purchaseReturnRefundable)} ج.م
                        {' — '}
                        سيُستلم فعليًا: {money(purchaseReturnCashRefund)} ج.م
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="purchase-dialog-table-container">
                <table
                  className="purchase-dialog-table purchase-return-editor-items"
                  style={{
                    width: '100%',
                    minWidth: 0,
                    borderCollapse: 'collapse',
                    direction: 'rtl',
                  }}
                >
                  <thead>
                    <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                      <th data-column="product" style={thStyle}>
                        الصنف
                      </th>
                      <th data-column="quantity" style={thStyle}>
                        الكمية الأصلية
                      </th>
                      <th data-column="returned" style={thStyle}>
                        مرتجع سابق
                      </th>
                      <th data-column="available" style={thStyle}>
                        المتاح للمرتجع
                      </th>
                      <th data-column="actual" style={thStyle}>
                        كمية المرتجع
                      </th>
                      <th data-column="price" style={thStyle}>
                        سعر الشراء
                      </th>
                      <th data-column="total" style={thStyle}>
                        قيمة المرتجع
                      </th>
                    </tr>
                  </thead>

                  <tbody>
                    {(returnPurchase.items ?? []).map((item: any) => {
                      const maxQuantity =
                        Number(item.returnable_quantity ?? item.quantity ?? 0) +
                        Number(
                          editingReturnOriginalQuantities[Number(item.id)] || 0,
                        );

                      return (
                        <tr
                          key={item.id}
                          style={{
                            borderTop: '1px solid rgba(255,255,255,0.06)',
                          }}
                        >
                          <td
                            data-column="product"
                            data-label="الصنف"
                            style={tdStyle}
                          >
                            <div
                              style={{
                                display: 'grid',
                                gap: '4px',
                                minWidth: 0,
                              }}
                            >
                              <strong>
                                {item.current_product_name ?? item.product_name}
                              </strong>
                              <span
                                style={{ color: '#94a3b8', fontSize: '12px' }}
                              >
                                {item.current_barcode ?? item.barcode ?? '—'} /{' '}
                                {item.current_size ?? item.size ?? '—'} /{' '}
                                {item.current_color ?? item.color ?? '—'}
                              </span>
                            </div>
                          </td>
                          <td
                            data-column="quantity"
                            data-label="الكمية الأصلية"
                            style={tdStyle}
                          >
                            {item.quantity}
                          </td>
                          <td
                            data-column="returned"
                            data-label="مرتجع سابق"
                            style={tdStyle}
                          >
                            {item.returned_quantity || 0}
                          </td>
                          <td
                            data-column="available"
                            data-label="المتاح للمرتجع"
                            style={tdStyle}
                          >
                            {maxQuantity}
                          </td>
                          <td
                            data-column="actual"
                            data-label="كمية المرتجع"
                            style={tdStyle}
                          >
                            <input
                              type="number"
                              min={0}
                              max={maxQuantity}
                              disabled={maxQuantity <= 0}
                              value={returnQuantities[item.id] || ''}
                              onChange={(e) =>
                                updateReturnQuantity(
                                  Number(item.id),
                                  e.target.value,
                                )
                              }
                              style={{
                                ...inputStyle,
                                width: '100%',
                                textAlign: 'center',
                                opacity: maxQuantity <= 0 ? 0.5 : 1,
                              }}
                            />
                          </td>
                          <td
                            data-column="price"
                            data-label="سعر الشراء"
                            style={tdStyle}
                          >
                            {money(item.unit_cost)}
                          </td>
                          <td
                            data-column="total"
                            data-label="قيمة المرتجع"
                            style={tdStyle}
                          >
                            {money(getPurchaseReturnLineTotal(item))}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div
                className="purchase-dialog-actions"
                style={{
                  display: 'flex',
                  justifyContent: 'flex-start',
                  gap: '10px',
                  marginTop: '10px',
                }}
              >
                <button
                  type="button"
                  onClick={savePurchaseReturn}
                  disabled={savingReturn || purchaseReturnPreview.invalid}
                  style={{
                    ...primaryButtonStyle,
                    opacity: savingReturn ? 0.6 : 1,
                    cursor: savingReturn ? 'not-allowed' : 'pointer',
                  }}
                >
                  {savingReturn
                    ? 'جاري الحفظ...'
                    : editingReturnId
                      ? 'حفظ تعديل المرتجع'
                      : 'حفظ المرتجع'}
                </button>

                <button
                  type="button"
                  onClick={() => resetReturnEditor()}
                  style={secondaryButtonStyle}
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {cancelReturnTarget && (
        <div
          className="theme-modal-overlay purchase-history-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card purchase-history-dialog purchase-return-cancel-modal"
            style={modalStyle}
          >
            <h3>إلغاء مرتجع شراء #{cancelReturnTarget.id}</h3>

            <div
              style={{
                display: 'grid',
                gap: '12px',
              }}
            >
              <InfoCard
                title="الفاتورة"
                value={`#${cancelReturnTarget.purchase_id}`}
              />

              <InfoCard
                title="قيمة المرتجع"
                value={money(cancelReturnTarget.total_amount)}
              />

              <div style={fieldStyle}>
                <label style={labelStyle}>سبب الإلغاء</label>

                <input
                  value={cancelReturnReason}
                  onChange={(e) => setCancelReturnReason(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>كلمة مرور المدير</label>

                <input
                  type="password"
                  value={cancelReturnAdminPassword}
                  onChange={(e) => setCancelReturnAdminPassword(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <CustomerRefundFeeField
                payments={[
                  {
                    method: String(
                      cancelReturnTarget.refund_payment_method || '',
                    ),
                    amount: Number(cancelReturnTarget.cash_refund_amount || 0),
                  },
                ]}
                value={cancelReturnFee}
                onChange={setCancelReturnFee}
                settings={paymentMethodSettings}
                allowManual={false}
                inputStyle={inputStyle}
                disabled={cancellingReturn}
                recipient="للمورد"
              />
            </div>

            <div
              className="purchase-dialog-actions"
              style={{
                display: 'flex',
                gap: '10px',
                marginTop: '20px',
              }}
            >
              <button
                type="button"
                disabled={cancellingReturn}
                onClick={async () => {
                  if (cancellingReturn) {
                    return;
                  }

                  if (!cancelReturnAdminPassword.trim()) {
                    showMessage('اكتب كلمة مرور المدير');
                    return;
                  }

                  setCancellingReturn(true);

                  try {
                    const target = cancelReturnTarget;

                    await window.api.cancelPurchaseReturn({
                      return_id: target.id,

                      reason: cancelReturnReason.trim() || 'إلغاء مرتجع شراء',

                      charge_transfer_fee: cancelReturnFee !== '0',

                      admin_password: cancelReturnAdminPassword,
                    });

                    showMessage('تم إلغاء مرتجع الشراء');

                    setCancelReturnTarget(null);

                    setSelectedReturn(null);

                    await loadReturns(returnPage);

                    await loadPurchases(purchasePage);

                    if (selectedPurchase?.purchase?.id === target.purchase_id) {
                      const data = await window.api.getPurchaseInvoice(
                        target.purchase_id,
                      );

                      setSelectedPurchase(data);
                    }
                  } catch (error) {
                    showMessage(
                      getErrorMessage(error, 'تعذر إلغاء مرتجع الشراء'),
                    );
                  } finally {
                    setCancellingReturn(false);
                  }
                }}
                style={dangerSolidButtonStyle}
              >
                {cancellingReturn ? 'جاري الإلغاء...' : 'تأكيد الإلغاء'}
              </button>

              <button
                type="button"
                onClick={() => setCancelReturnTarget(null)}
                style={secondaryButtonStyle}
              >
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}

      {paymentPurchase && (
        <div
          className="theme-modal-overlay purchase-history-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card purchase-history-dialog purchase-payment-modal"
            style={modalStyle}
          >
            <h3 style={{ margin: '0 0 8px' }}>تسجيل دفعة للمورد</h3>

            <p
              style={{ margin: '0 0 18px', color: '#94a3b8', fontWeight: 700 }}
            >
              {paymentPurchase.supplier_name} | فاتورة #{paymentPurchase.id}
            </p>

            <div style={{ display: 'grid', gap: '14px' }}>
              <div style={fieldStyle}>
                <label style={labelStyle}>المتبقي</label>
                <input
                  value={money(paymentPurchase.remaining_amount)}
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
                  checked={settleFullPurchaseBalance}
                  onChange={(e) => {
                    const checked = e.target.checked;

                    setSettleFullPurchaseBalance(checked);

                    setPaymentAmount(
                      checked
                        ? String(roundMoney(paymentPurchase.remaining_amount))
                        : '',
                    );
                  }}
                />
                تسوية كامل المتبقي على الفاتورة
              </label>

              <div style={fieldStyle}>
                <label style={labelStyle}>مبلغ الدفعة</label>
                <input
                  type="number"
                  min={0}

                  max={
                    settleFullPurchaseBalance
                      ? undefined
                      : paymentPurchase.remaining_amount
                  }

                  value={paymentAmount}

                  readOnly={settleFullPurchaseBalance}

                  onChange={(e) => setPaymentAmount(e.target.value)}

                  style={inputStyle}
                  autoFocus
                />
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
                  placeholder="مثال: دفعة من حساب فاتورة الشراء"
                  value={paymentNotes}
                  onChange={(e) => setPaymentNotes(e.target.value)}
                  style={inputStyle}
                />
              </div>
            </div>

            <div
              className="purchase-dialog-actions"
              style={{
                display: 'flex',
                gap: '10px',
                justifyContent: 'flex-start',
                marginTop: '22px',
              }}
            >
              <button
                type="button"
                onClick={savePayment}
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
                onClick={() => setPaymentPurchase(null)}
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

function InfoCard({ title, value }: { title: string; value: string }) {
  return (
    <div
      className="purchase-info-card"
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

function PaymentStatusBadge({ status }: { status: string }) {
  let text = 'غير مدفوعة';
  let color = '#fca5a5';
  let background = 'rgba(239,68,68,0.10)';
  let border = 'rgba(239,68,68,0.25)';

  if (status === 'paid') {
    text = 'مدفوعة';
    color = '#6ee7b7';
    background = 'rgba(16,185,129,0.10)';
    border = 'rgba(16,185,129,0.25)';
  }

  if (status === 'partial') {
    text = 'جزئي';
    color = '#fdba74';
    background = 'rgba(249,115,22,0.10)';
    border = 'rgba(249,115,22,0.25)';
  }

  if (status === 'cancelled') {
    text = 'ملغاة';
    color = '#cbd5e1';
    background = 'rgba(148,163,184,0.12)';
    border = 'rgba(148,163,184,0.28)';
  }

  return (
    <span
      style={{
        display: 'inline-flex',
        padding: '6px 10px',
        borderRadius: '999px',
        color,
        background,
        border: `1px solid ${border}`,
        fontWeight: 900,
      }}
    >
      {text}
    </span>
  );
}

function paymentStatusName(status: string) {
  if (status === 'paid') return 'مدفوعة';
  if (status === 'partial') return 'مدفوعة جزئيًا';
  if (status === 'cancelled') return 'ملغاة';
  return 'غير مدفوعة';
}

function paymentMethodName(value?: string | null) {
  return getPaymentMethodLabel(value);
}

function money(value: unknown) {
  return formatPreciseMoney(value);
}

function formatDate(value?: string) {
  const timestamp = parseStoredUtcTimestamp(value);

  if (timestamp === null) {
    return '—';
  }

  const date = getStoreDateKey(timestamp).split('-').reverse().join('/');

  return date + ' ' + getStoreTimeKey(timestamp).slice(0, 5);
}

function PurchaseOperationTime({
  createdAt,
  accountingDate,
  shiftId,
}: {
  createdAt: string;
  accountingDate?: string | null;
  shiftId?: number | null;
}) {
  const timestamp = parseStoredUtcTimestamp(createdAt);

  const actualDate =
    timestamp === null
      ? '—'
      : getStoreDateKey(timestamp).split('-').reverse().join('/');

  const actualTime = timestamp === null ? '—' : getStoreTimeKey(timestamp);

  const businessDate = isValidBusinessDate(accountingDate)
    ? accountingDate.split('-').reverse().join('/')
    : '—';

  const hasShift = Number(shiftId || 0) > 0;

  return (
    <div className="invoice-operation-time">
      <span className="invoice-operation-created-label">وقت التنفيذ</span>

      <span
        className="invoice-operation-created"
        title={
          timestamp === null ? undefined : new Date(timestamp).toISOString()
        }
      >
        <bdi>{actualDate}</bdi>
        <bdi>{actualTime}</bdi>
      </span>

      <span className="invoice-operation-shift" data-has-shift={hasShift}>
        {hasShift ? 'شفت #' + shiftId : 'بدون شفت'}
      </span>

      <span className="invoice-operation-business-date">
        يوم العمل: <bdi>{businessDate}</bdi>
      </span>
    </div>
  );
}

const cardStyle: React.CSSProperties = {
  padding: '12px 14px',
  borderRadius: '16px',
  display: 'grid',
  gap: '10px',
};

const fieldStyle: React.CSSProperties = {
  display: 'grid',
  gap: '8px',
};

const labelStyle: React.CSSProperties = {
  color: '#cbd5e1',
  fontWeight: 800,
};

const inputStyle: React.CSSProperties = {
  height: '40px',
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
  border: '1px solid rgba(59,130,246,0.45)',
  height: '44px',
  borderRadius: '10px',
  background: 'rgba(59,130,246,0.18)',
  color: '#dbeafe',
  fontWeight: 800,
  padding: '0 18px',
  cursor: 'pointer',
};

const secondaryButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(148,163,184,0.28)',
  height: '44px',
  borderRadius: '10px',
  background: 'rgba(148,163,184,0.08)',
  color: '#e5e7eb',
  fontWeight: 800,
  padding: '0 18px',
  cursor: 'pointer',
};

const dangerSolidButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(239,68,68,0.55)',
  height: '44px',
  borderRadius: '10px',
  background: 'rgba(239,68,68,0.14)',
  color: '#fecaca',
  fontWeight: 900,
  padding: '0 18px',
  cursor: 'pointer',
};

const tabButtonStyle: React.CSSProperties = {
  ...secondaryButtonStyle,
  minWidth: '108px',
  height: '34px',
  padding: '0 10px',
  fontSize: '12px',
};

const activeTabButtonStyle: React.CSSProperties = {
  ...tabButtonStyle,
  background: 'rgba(59,130,246,0.18)',
  color: '#dbeafe',
  borderColor: 'rgba(59,130,246,0.45)',
};

const smallButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(148,163,184,0.30)',
  height: '30px',
  borderRadius: '8px',
  background: 'rgba(148,163,184,0.08)',
  color: '#e5e7eb',
  padding: '0 7px',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  minWidth: '50px',
  textAlign: 'center',
  fontWeight: 700,
  fontSize: '12px',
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

const thStyle: React.CSSProperties = {
  padding: '7px 6px',
  fontWeight: 900,
  whiteSpace: 'nowrap',
  fontSize: '12px',
  borderBottom: '1px solid rgba(255,255,255,0.08)',
};

const tdStyle: React.CSSProperties = {
  padding: '7px 6px',
  color: '#e5e7eb',
  whiteSpace: 'nowrap',
  fontSize: '12px',
  verticalAlign: 'middle',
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
