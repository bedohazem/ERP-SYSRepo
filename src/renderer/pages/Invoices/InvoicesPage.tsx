import { isCustomFinancialAccountCode } from '../../../shared/financial-account-registry';
import { configuredPaymentOptions } from '../../../shared/payment-method-settings';
import { transferFeeOverride } from '../../../shared/transfer-fee-rules';
import CustomerRefundFeeField from '../../components/CustomerRefundFeeField';
import TransferFeeRefundQuestion from '../../components/TransferFeeRefundQuestion';
import {
  usePaymentMethodSettings,
  useFinancialAccountOptions,
} from '../../utils/use-payment-method-settings';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../store/auth.store';
import {
  getPaymentMethodLabel,
  getPaymentMethodShortLabel,
} from '../../utils/payment-method';
import { hasUserPermission } from '../../utils/permissions';
import { printSaleReceiptHtml } from '../../utils/receiptPrint';
import { useReceiptPrintCounts } from '../../utils/receipt-print-counts';
import { showReceiptPrintHistory } from '../../utils/receipt-print-history-dialog';
import type { ReceiptKind } from '../../../shared/tracked-receipt-print';
import { printSaleExchangeReceiptHtml } from '../../utils/exchangeReceiptPrint';
import { printSaleReturnReceiptHtml } from '../../utils/returnReceiptPrint';
import FinancialCancelModal from '../../components/FinancialCancelModal';
import SaleReturnEditModal from '../../components/SaleReturnEditModal';
import SaleExchangeEditModal from '../../components/SaleExchangeEditModal';
import SaleExchangeModal from '../../components/SaleExchangeModal';
import { scrollPaginationToTableTop } from '../../components/PaginationBar';
import { getActiveSaleReturnHistory } from '../../utils/sale-return-history';
import {
  getPromotionRulesText,
  getPromotionScopeLabel,
  getPromotionTypeLabel,
} from '../../utils/promotion-display';
import { formatMoney, roundMoney } from '../../../shared/money';
import {
  getStoreDateKey,
  getStoreTimeKey,
  parseStoredUtcTimestamp,
  isValidBusinessDate,
} from '../../../shared/business-time';
import { canUseRecordAction } from '../../utils/action-visibility';
import { useOpenShiftId } from '../../utils/use-open-shift-id';
import SaleAuditChanges from '../../components/SaleAuditChanges';

import { useCatalogVersion } from '../../utils/use-catalog-version';

type SaleRow = {
  id: number;
  shift_id?: number | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  cashier_name?: string | null;
  salesperson_id?: number | null;
  salesperson_name?: string | null;
  salesperson_user_id?: number | null;
  sub_total: number;
  list_sub_total?: number;
  product_discount_value?: number;
  discount_value: number;
  promotion_id?: number | null;
  promotion_name?: string | null;
  promotion_discount_value?: number;
  loyalty_discount_value: number;
  grand_total: number;
  paid: number;
  remaining_amount: number;
  payment_status: string;
  change_amount: number;
  payment_method: string;
  loyalty_points_earned: number;
  loyalty_points_redeemed: number;
  created_at: string;
  accounting_date: string | null;
  items_count: number;
  total_quantity: number;
  returned_quantity: number;
  return_count: number;
  customer_payment_history_count?: number;
  update_count?: number;
  print_count?: number;
  cancelled_return_count?: number;
  total_return_amount: number;
  cancelled_at?: string | null;
  cancelled_by?: number | null;
  cancel_reason?: string | null;
  user_id?: number | null;
  requires_admin_password?: number | boolean;
  original_sub_total?: number;
  original_grand_total?: number;

  total_discount_value?: number;
  exchange_discount_value?: number;

  current_net_total?: number;
  current_paid_amount?: number;

  exchange_count?: number;
  cancelled_exchange_count?: number;
  exchange_difference_total?: number;
};

type SaleAuditRow = {
  id: number;

  action: string;

  entity_id: number | null;

  user_name?: string | null;

  username?: string | null;

  approved_by_name?: string | null;

  approved_by_username?: string | null;

  created_at: string;

  details: Record<string, any>;
};

type InvoicesTab = 'sales' | 'returns' | 'exchanges';

type ExchangeItemRow = {
  id: number;

  exchange_id: number;

  promotion_unit_id: number;

  old_variant_id: number;
  new_variant_id: number;

  old_unit_price: number;
  new_unit_price: number;
  old_list_unit_price?: number | null;
  new_list_unit_price?: number | null;
  old_offer_unit_price?: number | null;
  new_offer_unit_price?: number | null;
  old_is_gift: number;
  new_is_gift: number;

  quantity: number;

  old_product_name: string;

  old_size?: string | null;
  old_color?: string | null;

  new_product_name: string;

  new_size?: string | null;
  new_color?: string | null;
};

// ERP_EXCHANGE_HISTORY_OFFERS_V13: saved selling and offer prices, separate from invoice settlement.
function ExchangeHistoryUnitPrice({
  item,
  side,
}: {
  item: ExchangeItemRow;
  side: 'old' | 'new';
}) {
  const unitPrice = Number(
    side === 'old' ? item.old_unit_price : item.new_unit_price,
  );
  const rawList =
    side === 'old' ? item.old_list_unit_price : item.new_list_unit_price;
  const listPrice = Math.max(unitPrice, Number(rawList ?? unitPrice));
  const rawOffer =
    side === 'old' ? item.old_offer_unit_price : item.new_offer_unit_price;
  const offerPrice = rawOffer == null ? null : Number(rawOffer);
  const isGift =
    Number(side === 'old' ? item.old_is_gift : item.new_is_gift) === 1;
  const productDiscount = listPrice > unitPrice + 0.001;
  const hasOffer =
    offerPrice != null &&
    Number.isFinite(offerPrice) &&
    offerPrice < unitPrice - 0.001;
  return (
    <span
      style={{
        display: 'inline-grid',
        gap: 4,
        minWidth: 0,
        textAlign: 'right',
      }}
    >
      <span style={{ color: '#cbd5e1', fontSize: 12 }}>
        سعر البيع: {money(listPrice)}
      </span>
      {productDiscount && (
        <span style={{ color: '#a5b4fc', fontSize: 12 }}>
          بعد خصم المنتج: {money(unitPrice)}
        </span>
      )}
      {isGift ? (
        <strong style={{ color: '#86efac', fontSize: 12 }}>
          هدية ضمن العرض: {money(0)}
        </strong>
      ) : hasOffer ? (
        <strong style={{ color: '#86efac', fontSize: 12 }}>
          سعر العرض: {money(offerPrice)}
        </strong>
      ) : null}
    </span>
  );
}

type ExchangeRow = {
  replacement_exchange_id?: number | null;
  is_replacement?: number;
  discount_type?: 'amount' | 'percent' | null;
  discount_input?: number | null;
  id: number;

  code: string;
  shift_id?: number | null;
  original_sale_id: number;

  user_id?: number | null;

  promotion_group_id: string;

  old_group_total: number;
  new_group_total: number;
  old_product_discount_value?: number;
  new_product_discount_value?: number;
  difference_amount: number;
  exchange_discount_value?: number;

  cash_collection_amount: number;

  debt_reduction_amount: number;

  cash_refund_amount: number;
  transfer_fee?: { id: number; amount: number } | null;

  loyalty_earned_points_adjustment: number;

  loyalty_redeemed_points_adjustment: number;

  payment_method: string;

  reason?: string | null;

  business_date?: string | null;

  accounting_date: string | null;

  created_at: string;

  cancelled_at?: string | null;

  cancelled_by?: number | null;

  cancel_reason?: string | null;

  cancelled_by_name?: string | null;

  customer_name?: string | null;

  customer_phone?: string | null;

  cashier_name?: string | null;

  items_count: number;

  total_quantity: number;

  requires_admin_password?: number | boolean;

  can_cancel: boolean;

  cancel_block_reason?: string | null;

  items: ExchangeItemRow[];
};

type ReturnRow = {
  id: number;
  code: string;
  shift_id?: number | null;
  original_sale_id: number;
  customer_name?: string | null;
  customer_phone?: string | null;
  cashier_name?: string | null;
  sub_total: number;
  list_sub_total?: number;
  product_discount_value?: number;
  loyalty_discount_value: number;
  refund_amount: number;
  debt_reduction_amount?: number;
  cash_refund_amount?: number;
  transfer_fee?: { id: number; amount: number } | null;
  payment_method: string;
  reason?: string | null;
  loyalty_points_reversed: number;
  replacement_return_id?: number | null;
  is_replacement?: number;
  created_at: string;
  accounting_date: string | null;
  items_count: number;
  total_quantity: number;
  cancelled_at?: string | null;
  cancelled_by?: number | null;
  cancel_reason?: string | null;
  print_count?: number;
  user_id?: number | null;
  requires_admin_password?: number | boolean;
};

type ReceiptData = {
  sale: any;

  items: any[];

  payments?: Array<{
    id?: number;
    sale_id?: number;
    payment_method: string;
    amount: number;
    created_at?: string | null;
  }>;

  loyalty: any[];

  original_receipt?: {
    sale: any;
    items: any[];
    loyalty: any[];
    payments?: Array<{
      payment_method: string;
      amount: number;
    }>;
  };

  financials?: any;
  promotion_snapshot?: any | null;
  promotion_snapshots?: any[];
  exchanges?: any[];
};

type StoreReceiptInfo = {
  app_name?: string;
  app_logo_url?: string;
  store_phone?: string;
  store_address?: string;
  store_qr_enabled?: boolean;
  store_qr_title?: string;
  store_qr_primary_url?: string;
};

type ReturnDraftSourceItem = {
  sale_item_id: number;
  variant_id: number;
  quantity: number;
};

type ReturnBundleUnit = {
  id: number;
  original_sale_item_id: number;

  current_variant_id: number;
  current_unit_price: number;
  current_is_gift: number;

  is_returned: number;

  current_product_name: string;
  current_size?: string | null;
  current_color?: string | null;
};

type ReturnDraftItem = {
  sale_item_id: number;
  variant_id: number;

  product_name: string;
  size?: string | null;
  color?: string | null;

  sold_quantity: number;
  returned_quantity: number;
  returnable_quantity: number;
  return_quantity: number;

  unit_price: number;
  list_unit_price: number;

  product_discount_value: number;
  promotion_discount_value: number;

  is_promotion_bundle?: boolean;

  promotion_group_id?: string | null;

  source_items?: ReturnDraftSourceItem[];

  bundle_units?: ReturnBundleUnit[];
};

const INVOICE_PAGE_SIZE = 50;

async function loadCurrentReceiptData(saleId: number): Promise<ReceiptData> {
  const state = await window.api.getSaleCurrentState(saleId);

  return {
    ...state.current_receipt,

    promotion_snapshot: state.promotion_snapshot,
    promotion_snapshots: state.promotion_snapshots,
    original_receipt: state.original_receipt,

    financials: state.financials,

    exchanges: state.exchanges,
  };
}

function mapReceiptItemToReturnDraft(item: any): ReturnDraftItem {
  const soldQty = Number(item.quantity || 0);

  const returnedQty = Number(item.returned_quantity || 0);

  const returnableQty = Math.max(0, soldQty - returnedQty);

  return {
    sale_item_id: Number(item.id),

    variant_id: Number(item.variant_id),

    product_name: String(item.product_name || ''),

    size: item.size ?? null,
    color: item.color ?? null,

    sold_quantity: soldQty,
    returned_quantity: returnedQty,
    returnable_quantity: returnableQty,

    return_quantity: 0,

    unit_price: Number(item.unit_price || 0),
    list_unit_price: Math.max(
      Number(item.unit_price || 0),

      Number(item.list_unit_price ?? item.unit_price ?? 0),
    ),

    product_discount_value: roundMoney(
      Math.max(
        0,

        soldQty *
          (Number(item.list_unit_price ?? item.unit_price ?? 0) -
            Number(item.unit_price || 0)),
      ),
    ),
    promotion_discount_value: Number(item.promotion_discount_value || 0),

    is_promotion_bundle: false,

    promotion_group_id: item.promotion_group_id ?? null,
  };
}

function buildReturnDraftItems(
  currentReceipt: ReceiptData,
  originalReceipt: ReceiptData,
  exchangeState: any | null,
): ReturnDraftItem[] {
  const receiptItems = Array.isArray(currentReceipt.items)
    ? currentReceipt.items
    : [];

  const originalReceiptItems = Array.isArray(originalReceipt.items)
    ? originalReceipt.items
    : [];

  if (!exchangeState) {
    return receiptItems.map(mapReceiptItemToReturnDraft);
  }

  const groups = Array.isArray(exchangeState.groups)
    ? exchangeState.groups
    : [];

  const buyXGetYGroups = groups.filter(
    (group: any) =>
      group.group_kind === 'promotion' &&
      group.promotion_snapshot?.promotion_type === 'buy_x_get_y',
  );

  if (buyXGetYGroups.length === 0) {
    return receiptItems.map(mapReceiptItemToReturnDraft);
  }

  const handledGroupIds = new Set<string>();

  const bundleDrafts: ReturnDraftItem[] = [];

  buyXGetYGroups.forEach((group: any, groupIndex: number) => {
    const groupId = String(group.promotion_group_id || '');

    const units = Array.isArray(group.units) ? group.units : [];

    if (!groupId || units.length === 0) {
      throw new Error('بيانات إحدى مجموعات العرض غير مكتملة');
    }

    const sourceItems = originalReceiptItems.filter(
      (item: any) => String(item.promotion_group_id || '') === groupId,
    );

    if (sourceItems.length === 0) {
      throw new Error('تعذر ربط العرض بأصناف الفاتورة الأصلية');
    }

    const sourceQuantity = sourceItems.reduce(
      (total: number, item: any) => total + Number(item.quantity || 0),
      0,
    );

    if (sourceQuantity !== units.length) {
      throw new Error('عدد قطع العرض الحالية لا يطابق الفاتورة الأصلية');
    }

    handledGroupIds.add(groupId);

    const hasReturnedUnit = units.some(
      (unit: any) => Number(unit.is_returned || 0) === 1,
    );

    const grossTotal = roundMoney(
      units.reduce(
        (total: number, unit: any) =>
          total + Number(unit.current_unit_price || 0),
        0,
      ),
    );

    const listGrossTotal = roundMoney(
      units.reduce(
        (total: number, unit: any) =>
          total +
          Number(unit.current_list_unit_price ?? unit.current_unit_price ?? 0),
        0,
      ),
    );

    const productDiscount = roundMoney(
      Math.max(0, listGrossTotal - grossTotal),
    );

    const promotionDiscount = roundMoney(
      units.reduce(
        (total: number, unit: any) =>
          total +
          (Number(unit.current_is_gift || 0) === 1
            ? Number(unit.current_unit_price || 0)
            : 0),
        0,
      ),
    );

    bundleDrafts.push({
      /*
       * IDs الحقيقية موجبة.
       * نستخدم ID سالب للصف الصناعي
       * الخاص بالـBundle داخل الواجهة فقط.
       */
      sale_item_id: -(groupIndex + 1),

      variant_id: 0,

      product_name: group.promotion_snapshot?.promotion_name
        ? `عرض ${group.promotion_snapshot.promotion_name}`
        : `عرض ${groupIndex + 1}`,

      size: null,
      color: null,

      /*
       * الـBundle يعامل كوحدة واحدة
       * في شاشة المرتجع:
       * 0 = لا يرجع
       * 1 = يرجع كاملًا
       */
      sold_quantity: 1,

      returned_quantity: hasReturnedUnit ? 1 : 0,

      returnable_quantity: hasReturnedUnit ? 0 : 1,

      return_quantity: 0,

      /*
       * نخزن Gross المجموعة هنا،
       * ونخزن قيمة الهدية كخصم العرض.
       * بذلك حساب Preview الحالي يظل
       * مطابقًا لمنطق الـBackend.
       */
      unit_price: grossTotal,
      list_unit_price: listGrossTotal,

      product_discount_value: productDiscount,
      promotion_discount_value: promotionDiscount,

      is_promotion_bundle: true,

      promotion_group_id: groupId,

      source_items: sourceItems.map((item: any) => ({
        sale_item_id: Number(item.id),

        variant_id: Number(item.variant_id),

        quantity: Number(item.quantity || 0),
      })),

      bundle_units: units.map((unit: any) => ({
        id: Number(unit.id),

        original_sale_item_id: Number(unit.original_sale_item_id),

        current_variant_id: Number(unit.current_variant_id),

        current_unit_price: Number(unit.current_unit_price || 0),

        current_is_gift: Number(unit.current_is_gift || 0),

        is_returned: Number(unit.is_returned || 0),

        current_product_name: String(unit.current_product_name || ''),

        current_size: unit.current_size ?? null,

        current_color: unit.current_color ?? null,
      })),
    });
  });

  const regularDrafts = receiptItems
    .filter((item: any) => {
      const groupId = item.promotion_group_id;

      if (!groupId) {
        return true;
      }

      return !handledGroupIds.has(String(groupId));
    })
    .map(mapReceiptItemToReturnDraft);

  return [...bundleDrafts, ...regularDrafts];
}

export default function InvoicesPage() {
  const {
    CASH_ACCOUNT_OPTIONS,
    ADMIN_CASH_ACCOUNT_OPTIONS,
    CUSTOMER_PAYMENT_METHOD_OPTIONS,
    ADMIN_CUSTOMER_PAYMENT_METHOD_OPTIONS,
  } = useFinancialAccountOptions();
  const paymentMethodSettings = usePaymentMethodSettings();

  const navigate = useNavigate();
  const [rows, setRows] = useState<SaleRow[]>([]);
  const [auditSaleId, setAuditSaleId] = useState<number | null>(null);

  const [auditRows, setAuditRows] = useState<SaleAuditRow[]>([]);

  const [auditLoading, setAuditLoading] = useState(false);

  const [printingSaleId, setPrintingSaleId] = useState<number | null>(null);
  const [total, setTotal] = useState(0);
  const [salesPage, setSalesPage] = useState(1);
  const [activeTab, setActiveTab] = useState<InvoicesTab>('sales');
  const [returnRows, setReturnRows] = useState<ReturnRow[]>([]);
  const [returnsTotal, setReturnsTotal] = useState(0);
  const [returnsPage, setReturnsPage] = useState(1);
  const [returnsLoading, setReturnsLoading] = useState(false);

  const [exchangeRows, setExchangeRows] = useState<ExchangeRow[]>([]);

  const [exchangesTotal, setExchangesTotal] = useState(0);

  const [exchangesPage, setExchangesPage] = useState(1);

  const [exchangesLoading, setExchangesLoading] = useState(false);

  const [exchangeStatusFilter, setExchangeStatusFilter] = useState<
    'all' | 'active' | 'cancelled'
  >('all');

  const [selectedExchange, setSelectedExchange] = useState<ExchangeRow | null>(
    null,
  );

  const [editExchangeTarget, setEditExchangeTarget] =
    useState<ExchangeRow | null>(null);

  const [cancelExchangeTarget, setCancelExchangeTarget] =
    useState<ExchangeRow | null>(null);

  const [cancelExchangeReason, setCancelExchangeReason] = useState('');

  const [cancelExchangePassword, setCancelExchangePassword] = useState('');

  const [cancelExchangeAdminUsername, setCancelExchangeAdminUsername] =
    useState('');

  const [cancellingExchange, setCancellingExchange] = useState(false);

  const [search, setSearch] = useState('');

  const [paymentFilter, setPaymentFilter] = useState<'all' | 'paid' | 'unpaid'>(
    'all',
  );
  const [paymentMethodFilter, setPaymentMethodFilter] = useState('all');
  const [returnPaymentMethodFilter, setReturnPaymentMethodFilter] =
    useState('all');

  const [exchangePaymentMethodFilter, setExchangePaymentMethodFilter] =
    useState('all');
  const [dateBasis, setDateBasis] = useState<'created' | 'business'>('created');

  const [shiftFilter, setShiftFilter] = useState('');

  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [loading, setLoading] = useState(false);
  const [selectedReceipt, setSelectedReceipt] = useState<ReceiptData | null>(
    null,
  );

  const [selectedReturnHistory, setSelectedReturnHistory] = useState<any[]>([]);
  const [message, setMessage] = useState('');
  const catalogVersion = useCatalogVersion();

  const user = useAuthStore((s) => s.user);
  const openShiftId = useOpenShiftId();
  const canManageSaleHistory = hasUserPermission(user, 'sales.history');
  const isAdmin = user?.role === 'admin';
  const canReturnSales = hasUserPermission(user, 'sales.returns');

  const canExchangeSales = hasUserPermission(user, 'sales.exchanges');
  const [cancelSaleTarget, setCancelSaleTarget] = useState<SaleRow | null>(
    null,
  );

  const [cancelSaleReason, setCancelSaleReason] = useState('');

  const [cancelSaleRefundAccount, setCancelSaleRefundAccount] = useState('');

  // الافتراضي بدون رسوم: أغلب الإلغاء لعمليات اتسجلت بالغلط.
  const [cancelSaleFee, setCancelSaleFee] = useState('0');
  const [cancelExchangeFee, setCancelExchangeFee] = useState('0');

  // مبالغ الدفع الأصلية التي سترد للعميل عند الإلغاء.
  const [cancelSalePayments, setCancelSalePayments] = useState<
    Array<{ method: string; amount: number }>
  >([]);

  // إجابة سؤال "الرسوم رجعت؟" عند إلغاء مرتجع أو استبدال.
  const [refundCancelFee, setRefundCancelFee] = useState(false);

  const [cancelSalePassword, setCancelSalePassword] = useState('');

  const [cancelSaleAdminUsername, setCancelSaleAdminUsername] = useState('');

  const [cancellingSale, setCancellingSale] = useState(false);

  const [editReturnTarget, setEditReturnTarget] = useState<ReturnRow | null>(
    null,
  );

  const [cancelReturnTarget, setCancelReturnTarget] =
    useState<ReturnRow | null>(null);

  const [cancelReturnReason, setCancelReturnReason] = useState('');

  const [cancelReturnPassword, setCancelReturnPassword] = useState('');

  const [cancelReturnAdminUsername, setCancelReturnAdminUsername] =
    useState('');

  const [cancellingReturn, setCancellingReturn] = useState(false);
  const [returnReceipt, setReturnReceipt] = useState<ReceiptData | null>(null);
  const [returnItems, setReturnItems] = useState<ReturnDraftItem[]>([]);
  const [returnReason, setReturnReason] = useState('');
  const [returnRefundAccount, setReturnRefundAccount] = useState('store_cash');
  const [returnFee, setReturnFee] = useState('');
  const [savingReturn, setSavingReturn] = useState(false);
  const [exchangeSaleId, setExchangeSaleId] = useState<number | null>(null);

  const receiptCounts = useReceiptPrintCounts(
    canManageSaleHistory
      ? [
          ...(activeTab === 'sales'
            ? rows.map((row) => ({ kind: 'sale' as const, id: row.id }))
            : []),
          ...(activeTab === 'returns'
            ? returnRows.flatMap((row) => [
                { kind: 'return' as const, id: row.id },
                { kind: 'sale' as const, id: row.original_sale_id },
              ])
            : []),
          ...(activeTab === 'exchanges'
            ? exchangeRows.map((row) => ({
                kind: 'exchange' as const,
                id: row.id,
              }))
            : []),
          ...(selectedReceipt
            ? [{ kind: 'sale' as const, id: Number(selectedReceipt.sale.id) }]
            : []),
          ...(selectedExchange
            ? [{ kind: 'exchange' as const, id: selectedExchange.id }]
            : []),
        ]
      : [],
  );

  function receiptCount(kind: ReceiptKind, id: number) {
    return receiptCounts[kind + ':' + id]?.successful ?? '…';
  }

  function openReceiptHistory(kind: ReceiptKind, id: number) {
    void showReceiptPrintHistory({ kind, id }).catch(() =>
      setMessage('تعذر فتح سجل الطباعة'),
    );
  }

  async function loadInvoices(page = salesPage) {
    setLoading(true);

    try {
      const safePage = Math.max(1, Number(page || 1));

      const result = await window.api.listSales({
        search,

        payment_filter: paymentFilter,
        payment_method:
          paymentMethodFilter === 'all' ? undefined : paymentMethodFilter,
        date_basis: dateBasis,
        shift_id: shiftFilter === '' ? undefined : Number(shiftFilter),
        date_from: dateFrom || undefined,

        date_to: dateTo || undefined,
        limit: INVOICE_PAGE_SIZE,

        offset: (safePage - 1) * INVOICE_PAGE_SIZE,
      });

      setRows(Array.isArray(result.rows) ? result.rows : []);
      setTotal(Number(result.total || 0));
    } catch (error) {
      console.error('Failed to load invoices:', error);
      setMessage('حدث خطأ أثناء تحميل الفواتير');
      setRows([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }

  function getPrintCount(saleId: number, fallback?: number) {
    return receiptCounts['sale:' + saleId]?.successful ?? fallback ?? '…';
  }

  async function printReturnById(ret: ReturnRow) {
    try {
      const result = await printSaleReturnReceiptHtml(
        ret.original_sale_id,
        ret.id,
      );
      if (!result.ok && !result.canceled)
        setMessage(result.message || 'تعذر طباعة إيصال المرتجع');
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : 'تعذر طباعة إيصال المرتجع',
      );
    }
  }

  async function printSaleById(saleId: number) {
    if (printingSaleId !== null) return;

    try {
      const [receipt, history] = await Promise.all([
        loadCurrentReceiptData(saleId),
        window.api.getSaleReturnHistory(saleId),
      ]);

      await printReceipt(receipt, Array.isArray(history) ? history : []);
    } catch (error) {
      console.error('Failed to load invoice for printing:', error);
      setMessage('تعذر تجهيز الفاتورة للطباعة');
    }
  }

  async function openSaleAuditTrail(saleId: number) {
    setAuditSaleId(saleId);

    setAuditRows([]);

    setAuditLoading(true);

    try {
      const result = await window.api.getSaleAuditTrail(saleId);

      setAuditRows(Array.isArray(result) ? result : []);
    } catch (error) {
      console.error('Failed to load sale audit trail:', error);

      setMessage('تعذر تحميل سجل تعديلات الفاتورة');

      setAuditSaleId(null);
    } finally {
      setAuditLoading(false);
    }
  }

  async function loadReturns(page = returnsPage) {
    setReturnsLoading(true);

    try {
      const safePage = Math.max(1, Number(page || 1));

      const result = await window.api.listSaleReturns({
        search,
        payment_method:
          returnPaymentMethodFilter === 'all'
            ? undefined
            : returnPaymentMethodFilter,
        date_basis: dateBasis,
        shift_id: shiftFilter === '' ? undefined : Number(shiftFilter),
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        limit: INVOICE_PAGE_SIZE,
        offset: (safePage - 1) * INVOICE_PAGE_SIZE,
      });

      setReturnRows(Array.isArray(result.rows) ? result.rows : []);
      setReturnsTotal(Number(result.total || 0));
    } catch (error) {
      console.error('Failed to load returns:', error);
      setMessage('حدث خطأ أثناء تحميل سجل المرتجعات');
      setReturnRows([]);
      setReturnsTotal(0);
    } finally {
      setReturnsLoading(false);
    }
  }

  async function loadExchanges(page = exchangesPage) {
    setExchangesLoading(true);

    try {
      const safePage = Math.max(1, Number(page || 1));

      const result = await window.api.listSaleExchanges({
        search,
        payment_method:
          exchangePaymentMethodFilter === 'all'
            ? undefined
            : exchangePaymentMethodFilter,
        date_basis: dateBasis,
        shift_id: shiftFilter === '' ? undefined : Number(shiftFilter),
        date_from: dateFrom || undefined,

        date_to: dateTo || undefined,

        status: exchangeStatusFilter,
        limit: INVOICE_PAGE_SIZE,

        offset: (safePage - 1) * INVOICE_PAGE_SIZE,
      });

      setExchangeRows(Array.isArray(result.rows) ? result.rows : []);

      setExchangesTotal(Number(result.total || 0));
    } catch (error) {
      console.error('Failed to load exchanges:', error);

      setMessage('حدث خطأ أثناء تحميل سجل الاستبدالات');

      setExchangeRows([]);
      setExchangesTotal(0);
    } finally {
      setExchangesLoading(false);
    }
  }

  useEffect(() => {
    const handle = setTimeout(() => {
      setSalesPage(1);

      setReturnsPage(1);

      setExchangesPage(1);

      void Promise.all([loadInvoices(1), loadReturns(1), loadExchanges(1)]);
    }, 250);

    return () => clearTimeout(handle);
  }, [
    search,
    dateBasis,
    shiftFilter,
    dateFrom,
    dateTo,
    paymentFilter,
    paymentMethodFilter,
    returnPaymentMethodFilter,
    exchangePaymentMethodFilter,
    exchangeStatusFilter,
  ]);

  useEffect(() => {
    if (!message) return;

    const timer = window.setTimeout(() => {
      setMessage('');
    }, 1800);

    return () => {
      window.clearTimeout(timer);
    };
  }, [message]);

  async function openReceipt(saleId: number) {
    try {
      const [receipt, history] = await Promise.all([
        loadCurrentReceiptData(saleId),
        window.api.getSaleReturnHistory(saleId),
      ]);

      setSelectedReceipt(receipt);

      setSelectedReturnHistory(getActiveSaleReturnHistory(history));
    } catch (error) {
      console.error('Failed to open receipt:', error);
      setMessage('حدث خطأ أثناء فتح الفاتورة');
    }
  }

  useEffect(() => {
    if (catalogVersion === 0) return;

    let cancelled = false;

    const saleId = Number(selectedReceipt?.sale?.id || 0);
    const exchangeId = Number(selectedExchange?.id || 0);

    if (saleId > 0) {
      void Promise.all([
        loadCurrentReceiptData(saleId),
        window.api.getSaleReturnHistory(saleId),
      ])
        .then(([receipt, history]) => {
          if (cancelled) return;

          setSelectedReceipt((previous) =>
            Number(previous?.sale?.id) === saleId ? receipt : previous,
          );

          setSelectedReturnHistory(
            getActiveSaleReturnHistory(Array.isArray(history) ? history : []),
          );
        })
        .catch((error) => {
          console.error('Invoice catalog refresh failed:', error);
        });
    }

    if (exchangeId > 0) {
      void window.api
        .listSaleExchanges({
          search: String(exchangeId),
          status: 'all',
          limit: 200,
          offset: 0,
        })
        .then((result) => {
          if (cancelled) return;

          const updated = (result?.rows ?? []).find(
            (row: ExchangeRow) => Number(row.id) === exchangeId,
          );

          if (!updated) return;

          setSelectedExchange((previous) =>
            Number(previous?.id) === exchangeId ? updated : previous,
          );
        })
        .catch((error) => {
          console.error('Exchange catalog refresh failed:', error);
        });
    }

    // نعيد تحميل السجلات دون تغيير فلاتر المستخدم.
    void Promise.all([
      loadInvoices(salesPage),
      loadReturns(returnsPage),
      loadExchanges(exchangesPage),
    ]);

    return () => {
      cancelled = true;
    };
  }, [catalogVersion]);

  async function printReceipt(receipt: ReceiptData, returnHistory: any[] = []) {
    if (printingSaleId !== null) return;

    const saleId = Number(receipt.sale.id);

    setPrintingSaleId(saleId);

    try {
      const [currentReceipt, latestReturnHistory] = await Promise.all([
        loadCurrentReceiptData(saleId),
        window.api.getSaleReturnHistory(saleId),
      ]);

      await printSaleReceiptHtml({
        receipt: currentReceipt,
        printSource: 'history',
        returnHistory: getActiveSaleReturnHistory(
          Array.isArray(latestReturnHistory)
            ? latestReturnHistory
            : returnHistory,
        ),
        onBlocked: () => setMessage('لم يتم فتح نافذة الطباعة'),
        onError: (message) => setMessage(message),
      });
    } catch (error) {
      console.error('Failed to print sale receipt:', error);
      setMessage('حدث خطأ أثناء طباعة الفاتورة');
    } finally {
      setPrintingSaleId(null);
    }
  }

  function resolveRefundAccountFromPaymentMethod(method?: string | null) {
    if (
      typeof method === 'string' &&
      Boolean(isCustomFinancialAccountCode(method))
    )
      return method;
    switch (method) {
      case 'store_safe':
      case 'store_cash':
      case 'owner_cash':
      case 'owner_bank':
      case 'owner_vodafone':
      case 'fawry_machine':
        return method;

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
        return 'store_cash';
    }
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

  async function openReturnPopup(saleId: number) {
    try {
      const currentState = await window.api.getSaleCurrentState(saleId);
      const receipt = currentState.current_receipt as ReceiptData;
      const originalReceipt = currentState.original_receipt as ReceiptData;

      let exchangeState: any | null = null;

      const promotionSnapshots = Array.isArray(currentState.promotion_snapshots)
        ? currentState.promotion_snapshots
        : [];

      const hasBuyXGetY = promotionSnapshots.some(
        (snapshot: any) => snapshot?.promotion_type === 'buy_x_get_y',
      );

      if (hasBuyXGetY) {
        try {
          const state = await window.api.getSaleExchangeState(saleId);

          const hasBundleGroups =
            Array.isArray(state.groups) &&
            state.groups.some(
              (group: any) =>
                group.group_kind === 'promotion' &&
                group.promotion_snapshot?.promotion_type === 'buy_x_get_y',
            );

          if (hasBundleGroups) {
            exchangeState = state;
          }
        } catch (exchangeError) {
          const exchangeMessage = getErrorMessage(
            exchangeError,

            'تعذر قراءة حالة العرض',
          );

          if (!exchangeMessage.includes('نسخة محفوظة')) {
            throw exchangeError;
          }
        }
      }

      const draftItems = buildReturnDraftItems(
        receipt,
        originalReceipt,
        exchangeState,
      );

      setReturnReceipt({
        ...receipt,
        financials: currentState.financials,
      });

      setReturnReason('');
      setReturnFee('');

      const originalPayments = Array.isArray(receipt.payments)
        ? receipt.payments.filter(
            (payment: any) => Number(payment.amount || 0) > 0,
          )
        : [];

      if (originalPayments.length > 1) {
        setReturnRefundAccount('');
      } else if (originalPayments.length === 1) {
        setReturnRefundAccount(
          resolveRefundAccountFromPaymentMethod(
            originalPayments[0].payment_method,
          ),
        );
      } else {
        setReturnRefundAccount(
          resolveRefundAccountFromPaymentMethod(receipt.sale?.payment_method),
        );
      }

      setReturnItems(draftItems);
    } catch (error) {
      console.error('Failed to open return popup:', error);

      setMessage(getErrorMessage(error, 'حدث خطأ أثناء فتح المرتجع'));
    }
  }

  function updateReturnQty(saleItemId: number, variantId: number, qty: number) {
    setReturnItems((prev) =>
      prev.map((item) =>
        item.sale_item_id === saleItemId && item.variant_id === variantId
          ? {
              ...item,
              return_quantity: Math.max(
                0,
                Math.min(Number(qty || 0), item.returnable_quantity),
              ),
            }
          : item,
      ),
    );
  }

  async function submitReturn() {
    if (savingReturn) return;

    if (!user?.id) {
      setMessage('المستخدم غير مسجل');
      return;
    }

    if (!returnReceipt?.sale?.id) {
      setMessage('الفاتورة الأصلية غير موجودة');
      return;
    }

    const rawSelectedItems = returnItems
      .filter((item) => item.return_quantity > 0)
      .flatMap((item) => {
        if (item.is_promotion_bundle) {
          return (item.source_items || []).map((sourceItem) => ({
            sale_item_id: sourceItem.sale_item_id,

            variant_id: sourceItem.variant_id,

            quantity: sourceItem.quantity,
          }));
        }

        return [
          {
            sale_item_id: item.sale_item_id,

            variant_id: item.variant_id,

            quantity: item.return_quantity,
          },
        ];
      });

    const selectedItems = Array.from(
      rawSelectedItems
        .reduce(
          (map, item) => {
            const key = `${item.sale_item_id}:${item.variant_id}`;

            const existing = map.get(key);

            if (existing) {
              existing.quantity += Number(item.quantity || 0);
            } else {
              map.set(key, {
                ...item,

                quantity: Number(item.quantity || 0),
              });
            }

            return map;
          },
          new Map<
            string,
            {
              sale_item_id: number;
              variant_id: number;
              quantity: number;
            }
          >(),
        )
        .values(),
    );

    if (returnCashRefund > 0 && !returnRefundAccount) {
      setMessage('اختر الحساب المالي الذي سيتم رد المبلغ منه');

      return;
    }

    if (selectedItems.length === 0) {
      setMessage('اختار كمية مرتجع أولا');
      return;
    }

    setSavingReturn(true);

    try {
      const result = await window.api.createSaleReturn({
        original_sale_id: Number(returnReceipt.sale.id),
        user_id: Number(user.id),
        reason: returnReason.trim() || null,
        refund_payment_method: returnRefundAccount,
        transfer_fee: transferFeeOverride(returnFee),
        items: selectedItems,
      });

      setMessage(
        `تم عمل مرتجع ${result.returnCode || `RET-${String(result.returnSaleId).padStart(5, '0')}`}`,
      );
      setReturnReceipt(null);
      setReturnItems([]);
      setReturnReason('');
      setReturnRefundAccount('store_cash');
      await Promise.all([
        loadInvoices(salesPage),
        loadReturns(returnsPage),
        loadExchanges(exchangesPage),
      ]);

      if (returnReceipt?.sale?.id) {
        const saleId = Number(returnReceipt.sale.id);

        const [receipt, history] = await Promise.all([
          loadCurrentReceiptData(saleId),

          window.api.getSaleReturnHistory(saleId),
        ]);

        setSelectedReceipt(receipt);

        setSelectedReturnHistory(getActiveSaleReturnHistory(history));
      }
    } catch (error) {
      console.error('Failed to create return:', error);
      setMessage(getErrorMessage(error, 'حدث خطأ أثناء حفظ المرتجع'));
    } finally {
      setSavingReturn(false);
    }
  }

  function openCancelSale(sale: SaleRow) {
    setCancelSaleTarget(sale);
    setCancelSaleRefundAccount('');
    setCancelSaleFee('0');
    setCancelSalePayments([]);
    setCancelSaleReason(`إلغاء فاتورة بيع #${sale.id}`);
    setCancelSalePassword('');
    setCancelSaleAdminUsername('');
  }

  const cancelSaleId = cancelSaleTarget?.id ?? null;

  useEffect(() => {
    if (!cancelSaleId) return;

    let active = true;

    window.api
      .getSaleReceipt(cancelSaleId)
      .then((receipt) => {
        if (!active) return;

        const payments = (receipt.payments ?? []).filter(
          (payment: any) =>
            payment.payment_method !== 'split' &&
            Number(payment.amount || 0) > 0,
        );

        setCancelSalePayments(
          (payments.length > 0
            ? payments
            : [
                {
                  payment_method: receipt.sale?.payment_method || 'store_cash',
                  amount: receipt.sale?.paid,
                },
              ]
          ).map((payment: any) => ({
            method: resolveRefundAccountFromPaymentMethod(
              payment.payment_method,
            ),
            amount: Number(payment.amount || 0),
          })),
        );
      })
      .catch((error) => {
        console.error('Failed to load sale payments:', error);
      });

    return () => {
      active = false;
    };
  }, [cancelSaleId]);

  async function confirmCancelSale() {
    if (!cancelSaleTarget || cancellingSale) return;

    setCancellingSale(true);

    try {
      const result = await window.api.cancelSaleInvoice({
        sale_id: cancelSaleTarget.id,

        refund_payment_method:
          isAdmin && cancelSaleRefundAccount
            ? cancelSaleRefundAccount
            : undefined,
        charge_transfer_fee: cancelSaleFee !== '0',
        reason:
          cancelSaleReason.trim() || `إلغاء فاتورة بيع #${cancelSaleTarget.id}`,
        admin_username: cancelSaleAdminUsername || undefined,

        admin_password: cancelSalePassword,
      });

      if (!result?.success) {
        if (result?.message?.includes('اكتب كلمة مرور المدير')) {
          setCancelSaleTarget((prev) =>
            prev
              ? {
                  ...prev,
                  requires_admin_password: true,
                }
              : prev,
          );
        }
        setMessage(result?.message || 'تعذر إلغاء فاتورة البيع');
        return;
      }

      setCancelSaleTarget(null);
      setCancelSaleReason('');
      setCancelSalePassword('');
      setCancelSaleAdminUsername('');
      setSelectedReceipt(null);

      setMessage(`تم إلغاء فاتورة #${cancelSaleTarget.id}`);

      await Promise.all([
        loadInvoices(salesPage),
        loadReturns(returnsPage),
        loadExchanges(exchangesPage),
      ]);
    } finally {
      setCancellingSale(false);
    }
  }

  async function confirmCancelReturn() {
    if (!cancelReturnTarget || cancellingReturn) return;

    setCancellingReturn(true);

    try {
      const result = await window.api.cancelSaleReturn({
        return_id: cancelReturnTarget.id,
        refund_transfer_fee: refundCancelFee,
        reason:
          cancelReturnReason.trim() ||
          `إلغاء المرتجع ${cancelReturnTarget.code}`,
        admin_username: cancelReturnAdminUsername || undefined,

        admin_password: cancelReturnPassword,
      });

      if (!result?.success) {
        if (result?.message?.includes('اكتب كلمة مرور المدير')) {
          setCancelReturnTarget((prev) =>
            prev
              ? {
                  ...prev,
                  requires_admin_password: true,
                }
              : prev,
          );
        }
        setMessage(result?.message || 'تعذر إلغاء مرتجع البيع');
        return;
      }

      setCancelReturnTarget(null);
      setCancelReturnReason('');
      setCancelReturnPassword('');
      setCancelReturnAdminUsername('');
      setSelectedReceipt(null);

      setMessage(`تم إلغاء المرتجع ${cancelReturnTarget.code}`);

      await Promise.all([
        loadInvoices(salesPage),
        loadReturns(returnsPage),
        loadExchanges(exchangesPage),
      ]);
    } finally {
      setCancellingReturn(false);
    }
  }

  async function confirmCancelExchange() {
    if (!cancelExchangeTarget || cancellingExchange) {
      return;
    }

    setCancellingExchange(true);

    try {
      const result = await window.api.cancelSaleExchange({
        exchange_id: cancelExchangeTarget.id,

        refund_transfer_fee: refundCancelFee,

        charge_transfer_fee: cancelExchangeFee !== '0',

        reason:
          cancelExchangeReason.trim() ||
          `إلغاء الاستبدال ${cancelExchangeTarget.code}`,
        admin_username: cancelExchangeAdminUsername || undefined,

        admin_password: cancelExchangePassword,
      });

      if (!result?.success) {
        if (result?.message?.includes('اكتب كلمة مرور المدير')) {
          setCancelExchangeTarget((prev) =>
            prev
              ? {
                  ...prev,

                  requires_admin_password: true,
                }
              : prev,
          );
        }

        setMessage(result?.message || 'تعذر إلغاء عملية الاستبدال');

        return;
      }

      const code = cancelExchangeTarget.code;

      setCancelExchangeTarget(null);

      setCancelExchangeReason('');

      setCancelExchangePassword('');

      setCancelExchangeAdminUsername('');

      setSelectedExchange(null);

      setSelectedReceipt(null);

      setMessage(`تم إلغاء الاستبدال ${code}`);

      await Promise.all([
        loadInvoices(salesPage),

        loadReturns(returnsPage),

        loadExchanges(exchangesPage),
      ]);
    } finally {
      setCancellingExchange(false);
    }
  }

  const hasReturnSelection = returnItems.some(
    (item) => Number(item.return_quantity || 0) > 0,
  );

  const returnGrossTotal = roundMoney(
    returnItems.reduce(
      (sum, item) =>
        sum +
        roundMoney(
          Number(item.return_quantity || 0) * Number(item.unit_price || 0),
        ),
      0,
    ),
  );

  const returnListGrossTotal = roundMoney(
    returnItems.reduce(
      (sum, item) =>
        sum +
        roundMoney(
          Number(item.return_quantity || 0) *
            Number(item.list_unit_price ?? item.unit_price ?? 0),
        ),
      0,
    ),
  );

  const returnProductDiscountShare = roundMoney(
    Math.max(0, returnListGrossTotal - returnGrossTotal),
  );

  const previousReturnGrossTotal = roundMoney(
    Number(returnReceipt?.financials?.returned_sub_total || 0),
  );

  const previousPromotionDiscount = roundMoney(
    Number(returnReceipt?.financials?.returned_promotion_discount || 0),
  );

  const returnPromotionDiscountShare = roundMoney(
    returnItems.reduce((sum, item) => {
      const soldQty = Math.max(0, Number(item.sold_quantity || 0));

      if (soldQty <= 0 || item.return_quantity <= 0) {
        return sum;
      }

      const previousQty = Math.min(
        soldQty,
        Math.max(0, Number(item.returned_quantity || 0)),
      );

      const cumulativeQty = Math.min(
        soldQty,
        previousQty + Math.max(0, Number(item.return_quantity || 0)),
      );

      const originalItemPromotion = Math.max(
        0,
        Number(item.promotion_discount_value || 0),
      );

      const previousTarget = roundMoney(
        originalItemPromotion * (previousQty / soldQty),
      );

      const cumulativeTarget = roundMoney(
        originalItemPromotion * (cumulativeQty / soldQty),
      );

      return sum + Math.max(0, cumulativeTarget - previousTarget);
    }, 0),
  );

  const currentInvoiceSubTotal = Number(
    returnReceipt?.financials?.current_sub_total ??
      returnReceipt?.sale?.sub_total ??
      0,
  );

  const currentPromotionDiscount = Math.max(
    0,
    Number(
      returnReceipt?.financials?.current_promotion_discount_value ??
        returnReceipt?.sale?.promotion_discount_value ??
        0,
    ),
  );

  const currentInvoiceAfterPromotion = Math.max(
    0,
    roundMoney(currentInvoiceSubTotal - currentPromotionDiscount),
  );

  const previousAfterPromotion = Math.max(
    0,
    roundMoney(previousReturnGrossTotal - previousPromotionDiscount),
  );

  const returnAfterPromotion = Math.max(
    0,
    roundMoney(returnGrossTotal - returnPromotionDiscountShare),
  );

  const cumulativeAfterPromotion = roundMoney(
    previousAfterPromotion + returnAfterPromotion,
  );

  const currentNormalDiscount = Math.max(
    0,
    Number(
      returnReceipt?.financials?.current_normal_discount_value ??
        returnReceipt?.sale?.discount_value ??
        0,
    ),
  );

  const previousNormalDiscount = Math.max(
    0,
    Number(returnReceipt?.financials?.returned_normal_discount || 0),
  );

  const targetNormalDiscount =
    currentInvoiceAfterPromotion > 0
      ? roundMoney(
          currentNormalDiscount *
            Math.min(
              cumulativeAfterPromotion / currentInvoiceAfterPromotion,
              1,
            ),
        )
      : 0;

  const returnDiscountShare = Math.max(
    0,
    roundMoney(targetNormalDiscount - previousNormalDiscount),
  );

  const invoiceBeforeLoyalty = Math.max(
    0,
    roundMoney(currentInvoiceAfterPromotion - currentNormalDiscount),
  );

  const cumulativeBeforeLoyalty = Math.max(
    0,
    roundMoney(cumulativeAfterPromotion - targetNormalDiscount),
  );

  const currentLoyaltyDiscount = Math.max(
    0,
    Number(
      returnReceipt?.financials?.current_loyalty_discount_value ??
        returnReceipt?.sale?.loyalty_discount_value ??
        0,
    ),
  );

  const previousLoyaltyDiscount = Math.max(
    0,
    Number(returnReceipt?.financials?.returned_loyalty_discount || 0),
  );

  const targetLoyaltyDiscount =
    invoiceBeforeLoyalty > 0
      ? roundMoney(
          currentLoyaltyDiscount *
            Math.min(cumulativeBeforeLoyalty / invoiceBeforeLoyalty, 1),
        )
      : 0;

  const returnLoyaltyDiscountShare = Math.max(
    0,
    roundMoney(targetLoyaltyDiscount - previousLoyaltyDiscount),
  );

  const cumulativeExactReturnValue = Math.max(
    0,
    roundMoney(cumulativeBeforeLoyalty - targetLoyaltyDiscount),
  );

  const previousReturnedValue = Math.max(
    0,
    Number(returnReceipt?.financials?.total_return_value || 0),
  );

  const exactIncrementalReturnValue = roundMoney(
    cumulativeExactReturnValue - previousReturnedValue,
  );

  const returnTotal = Math.max(0, Math.round(exactIncrementalReturnValue));

  const rawReturnRemainingAmount = Math.max(
    0,
    roundMoney(Number(returnReceipt?.sale?.remaining_amount || 0)),
  );

  const returnDebtReduction = returnReceipt?.sale?.customer_id
    ? roundMoney(Math.min(returnTotal, rawReturnRemainingAmount))
    : 0;

  const returnCashRefund = Math.max(
    0,
    roundMoney(returnTotal - returnDebtReduction),
  );

  const salesTotalPages = Math.max(1, Math.ceil(total / INVOICE_PAGE_SIZE));

  const returnsTotalPages = Math.max(
    1,
    Math.ceil(returnsTotal / INVOICE_PAGE_SIZE),
  );

  const exchangesTotalPages = Math.max(
    1,

    Math.ceil(exchangesTotal / INVOICE_PAGE_SIZE),
  );

  const hasInvoiceFilters =
    Boolean(search.trim()) ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    dateBasis !== 'created' ||
    shiftFilter !== '' ||
    (activeTab === 'sales' &&
      (paymentFilter !== 'all' || paymentMethodFilter !== 'all')) ||
    (activeTab === 'returns' && returnPaymentMethodFilter !== 'all') ||
    (activeTab === 'exchanges' &&
      (exchangeStatusFilter !== 'all' ||
        exchangePaymentMethodFilter !== 'all'));

  function clearInvoiceFilters() {
    setSearch('');
    setDateFrom('');
    setDateTo('');
    setDateBasis('created');
    setShiftFilter('');

    if (activeTab === 'sales') {
      setPaymentFilter('all');
      setPaymentMethodFilter('all');
      setSalesPage(1);
    }

    if (activeTab === 'returns') {
      setReturnPaymentMethodFilter('all');
      setReturnsPage(1);
    }

    if (activeTab === 'exchanges') {
      setExchangeStatusFilter('all');
      setExchangePaymentMethodFilter('all');
      setExchangesPage(1);
    }
  }

  return (
    <div
      className="invoice-register-page"
      style={{
        display: 'grid',
        gap: '18px',
        height: '100%',
        minHeight: 0,
        gridTemplateRows: 'auto auto minmax(0, 1fr)',
        alignContent: 'stretch',
        width: '100%',
        boxSizing: 'border-box',
        paddingLeft: '28px',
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
            background: 'rgba(239,68,68,0.95)',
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
        className="glass-card invoice-register-filter-card"
        style={{
          padding: '18px',
          borderRadius: '18px',
          display: 'grid',
          gap: '14px',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '14px',
            flexWrap: 'wrap',
            direction: 'rtl',
          }}
        >
          <div>
            <h2
              style={{
                margin: '0 0 6px',
              }}
            >
              {activeTab === 'sales'
                ? 'سجل الفواتير'
                : activeTab === 'returns'
                  ? 'سجل المرتجعات'
                  : 'سجل الاستبدالات'}
            </h2>

            <p
              style={{
                margin: 0,
                color: '#94a3b8',
                fontWeight: 700,
              }}
            >
              {activeTab === 'sales'
                ? 'عرض الفواتير القديمة وإعادة الطباعة'
                : activeTab === 'returns'
                  ? 'متابعة المرتجعات الفعالة والملغاة'
                  : 'متابعة عمليات الاستبدال والطباعة والإلغاء'}
            </p>
          </div>

          <div style={{ color: '#cbd5e1', fontWeight: 800 }}>
            {activeTab === 'sales'
              ? `عدد الفواتير: ${total}`
              : activeTab === 'returns'
                ? `عدد المرتجعات: ${returnsTotal}`
                : `عدد الاستبدالات: ${exchangesTotal}`}
          </div>
        </div>

        <div
          className="invoice-register-filters register-filter-layout"
          style={{
            display: 'grid',
            gridTemplateColumns:
              activeTab === 'sales'
                ? 'minmax(220px, 1fr) 160px 185px 170px 170px 120px'
                : activeTab === 'exchanges'
                  ? 'minmax(240px, 1fr) 160px 185px 170px 170px 120px'
                  : 'minmax(240px, 1fr) 185px 180px 180px 120px',
            gap: '12px',
            direction: 'rtl',
          }}
        >
          <label className="invoice-register-field invoice-register-search-field">
            <span>
              {activeTab === 'returns'
                ? 'بحث بالمرتجع أو الفاتورة الأصلية'
                : activeTab === 'exchanges'
                  ? 'بحث بالاستبدال أو الفاتورة الأصلية'
                  : 'بحث بالفاتورة أو العميل'}
            </span>

            <input
              placeholder={
                activeTab === 'returns'
                  ? '#405 / RET-00025'
                  : activeTab === 'exchanges'
                    ? '#405 / EXC-00012'
                    : '#405 أو اسم العميل'
              }
              aria-label="البحث في السجل"
              title="ابحث برقم العملية أو الفاتورة أو العميل أو الهاتف أو المستخدم"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={inputStyle}
            />
          </label>

          {activeTab === 'sales' && (
            <label className="register-filter-field">
              <span>حالة الفاتورة</span>
              <select
                value={paymentFilter}
                onChange={(e) =>
                  setPaymentFilter(e.target.value as 'all' | 'paid' | 'unpaid')
                }
                style={inputStyle}
              >
                <option value="all">كل الفواتير</option>

                <option value="paid">مدفوعة</option>

                <option value="unpaid">غير مدفوعة</option>
              </select>
            </label>
          )}

          {activeTab === 'sales' && (
            <label className="register-filter-field">
              <span>وسيلة الدفع</span>
              <select
                value={paymentMethodFilter}
                onChange={(e) => {
                  setPaymentMethodFilter(e.target.value);

                  setSalesPage(1);
                }}
                style={inputStyle}
              >
                <option value="all">كل وسائل الدفع</option>

                {(isAdmin
                  ? ADMIN_CUSTOMER_PAYMENT_METHOD_OPTIONS
                  : CUSTOMER_PAYMENT_METHOD_OPTIONS
                ).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
                <option value="split">دفع متعدد</option>
              </select>
            </label>
          )}

          {activeTab === 'exchanges' && (
            <label className="register-filter-field">
              <span>حالة الاستبدال</span>
              <select
                value={exchangeStatusFilter}
                onChange={(e) =>
                  setExchangeStatusFilter(
                    e.target.value as 'all' | 'active' | 'cancelled',
                  )
                }
                style={inputStyle}
              >
                <option value="all">كل الاستبدالات</option>

                <option value="active">الفعالة</option>

                <option value="cancelled">الملغاة</option>
              </select>
            </label>
          )}

          {activeTab === 'returns' && (
            <label className="register-filter-field">
              <span>حساب رد المرتجع</span>
              <select
                value={returnPaymentMethodFilter}
                onChange={(e) => {
                  setReturnPaymentMethodFilter(e.target.value);
                  setReturnsPage(1);
                }}
                style={inputStyle}
              >
                <option value="all">كل حسابات رد المرتجع</option>

                {(isAdmin
                  ? ADMIN_CASH_ACCOUNT_OPTIONS
                  : CASH_ACCOUNT_OPTIONS
                ).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          {activeTab === 'exchanges' && (
            <label className="register-filter-field">
              <span>حساب التسوية</span>
              <select
                value={exchangePaymentMethodFilter}
                onChange={(e) => {
                  setExchangePaymentMethodFilter(e.target.value);
                  setExchangesPage(1);
                }}
                style={inputStyle}
              >
                <option value="all">كل حسابات التسوية</option>

                {(isAdmin
                  ? ADMIN_CASH_ACCOUNT_OPTIONS
                  : CASH_ACCOUNT_OPTIONS
                ).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="register-filter-field">
            <span>أساس التاريخ</span>
            <select
              aria-label="أساس التاريخ"
              title="أساس فلترة التاريخ"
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

          <label className="invoice-register-field invoice-register-shift-field">
            <span>الشفت (0 = بدون شفت)</span>

            <input
              type="text"
              inputMode="numeric"
              aria-label="رقم الشفت"
              placeholder="كل الشفتات"
              title="اتركه فارغا لكل الشفتات، أو اكتب 0 للعمليات بدون شفت"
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
                aria-label="من تاريخ"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                style={inputStyle}
              />
            </label>

            <label className="register-filter-field">
              <span>إلى تاريخ</span>

              <input
                type="date"
                aria-label="إلى تاريخ"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                style={inputStyle}
              />
            </label>
          </div>

          {hasInvoiceFilters && (
            <button
              type="button"
              onClick={clearInvoiceFilters}
              style={secondaryButtonStyle}
            >
              مسح الفلتر
            </button>
          )}
        </div>
      </div>

      <div
        className="glass-card invoice-register-tabs"
        style={{
          borderRadius: '18px',
          padding: '10px',
          display: 'flex',
          gap: '10px',
          flexWrap: 'wrap',
          direction: 'rtl',
        }}
      >
        <button
          type="button"
          onClick={() => setActiveTab('sales')}
          style={tabButtonStyle(activeTab === 'sales')}
        >
          سجل المبيعات
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('returns')}
          style={tabButtonStyle(activeTab === 'returns')}
        >
          سجل المرتجعات
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('exchanges')}
          style={tabButtonStyle(activeTab === 'exchanges')}
        >
          سجل الاستبدالات
        </button>
      </div>
      {activeTab === 'sales' && (
        <div
          className="glass-card invoice-list-scroll invoice-register-list invoice-register-sales"
          style={{
            padding: '18px',
            borderRadius: '18px',
            overflow: 'auto',
            height: '100%',
            minHeight: 0,
            width: '100%',
            boxSizing: 'border-box',
          }}
        >
          <h3 style={{ margin: 0 }}>سجل المبيعات</h3>

          <table
            className="invoice-register-table"
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              direction: 'rtl',
            }}
          >
            <thead>
              <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                <th style={thStyle}>رقم</th>
                <th style={thStyle}>العميل</th>
                <th style={thStyle}>الكاشير/البائع</th>
                <th style={thStyle}>مرتجع / استبدال</th>
                <th style={thStyle}>قبل الخصم</th>
                <th style={thStyle}>الخصم</th>
                <th style={thStyle}>الإجمالي</th>
                <th style={thStyle}>الدفع / النقاط</th>
                <th style={thStyle}>الحالة</th>
                <th
                  style={{
                    ...thStyle,
                    textAlign: 'center',
                    minWidth: '240px',
                  }}
                >
                  إجراءات
                </th>
              </tr>
            </thead>

            <tbody>
              {loading && rows.length === 0 && (
                <tr>
                  <td colSpan={10} style={{ ...tdStyle, textAlign: 'center' }}>
                    جاري التحميل...
                  </td>
                </tr>
              )}

              {rows.map((sale) => (
                <tr
                  key={sale.id}
                  style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                >
                  <td style={tdStyle}>
                    <div style={{ display: 'grid', gap: '4px' }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <strong
                          style={{
                            color:
                              Number(sale.update_count || 0) > 0
                                ? '#fbbf24'
                                : '#f8fafc',
                          }}
                          title={
                            Number(sale.update_count || 0) > 0
                              ? `تم تعديل الفاتورة ${Number(
                                  sale.update_count,
                                )} مرة`
                              : undefined
                          }
                        >
                          #{sale.id}
                        </strong>

                        {Number(sale.update_count || 0) > 0 && (
                          <span
                            style={{
                              padding: '2px 7px',
                              borderRadius: '999px',
                              background: 'rgba(245,158,11,0.12)',
                              border: '1px solid rgba(245,158,11,0.30)',
                              color: '#fcd34d',
                              fontSize: '10px',
                              fontWeight: 900,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {Number(sale.update_count || 0) > 1
                              ? `معدلة ×${Number(sale.update_count)}`
                              : 'معدلة'}
                          </span>
                        )}
                      </div>

                      <OperationTimeDetails
                        createdAt={sale.created_at}
                        accountingDate={sale.accounting_date}
                        shiftId={sale.shift_id}
                      />
                    </div>
                  </td>
                  <td style={tdStyle}>
                    <div style={{ display: 'grid', gap: '4px' }}>
                      <strong>{sale.customer_name || 'عميل نقدي'}</strong>
                      {sale.customer_phone && (
                        <span style={{ color: '#94a3b8', fontSize: '12px' }}>
                          {sale.customer_phone}
                        </span>
                      )}
                    </div>
                  </td>
                  <td style={tdStyle}>
                    {sale.salesperson_name ? (
                      sale.salesperson_user_id != null &&
                      sale.user_id != null &&
                      Number(sale.salesperson_user_id) ===
                        Number(sale.user_id) ? (
                        <div style={{ display: 'grid', gap: '3px' }}>
                          <strong>{sale.salesperson_name}</strong>

                          <span
                            style={{
                              color: '#94a3b8',
                              fontSize: '11px',
                            }}
                          >
                            كاشير / بائع
                          </span>
                        </div>
                      ) : (
                        <div
                          style={{
                            display: 'grid',
                            gap: '4px',
                            minWidth: '140px',
                          }}
                        >
                          <div>
                            <span
                              style={{
                                color: '#94a3b8',
                                fontSize: '11px',
                              }}
                            >
                              البائع:{' '}
                            </span>

                            <strong>{sale.salesperson_name}</strong>
                          </div>

                          <div>
                            <span
                              style={{
                                color: '#94a3b8',
                                fontSize: '11px',
                              }}
                            >
                              الكاشير:{' '}
                            </span>

                            <span>{sale.cashier_name || '—'}</span>
                          </div>
                        </div>
                      )
                    ) : (
                      sale.cashier_name || '—'
                    )}
                  </td>
                  <td style={tdStyle}>
                    {Number(sale.return_count || 0) > 0 ||
                    Number(sale.exchange_count || 0) > 0 ||
                    Number(sale.cancelled_exchange_count || 0) > 0 ? (
                      <div
                        style={{
                          display: 'grid',
                          gap: '7px',
                          minWidth: '150px',
                        }}
                      >
                        {Number(sale.return_count || 0) > 0 && (
                          <div
                            style={{
                              display: 'grid',
                              gap: '3px',
                            }}
                          >
                            <strong style={{ color: '#fdba74' }}>
                              مرتجع {Number(sale.returned_quantity || 0)} من أصل{' '}
                              {Number(sale.total_quantity || 0)}
                            </strong>

                            <span
                              style={{
                                color: '#94a3b8',
                                fontSize: '12px',
                              }}
                            >
                              عدد المرتجعات: {Number(sale.return_count || 0)}
                            </span>
                          </div>
                        )}

                        {Number(sale.exchange_count || 0) > 0 && (
                          <div
                            style={{
                              display: 'grid',
                              gap: '3px',
                            }}
                          >
                            <strong style={{ color: '#86efac' }}>
                              استبدال
                            </strong>

                            <span
                              style={{
                                color: '#94a3b8',
                                fontSize: '12px',
                              }}
                            >
                              عدد عمليات الاستبدال:{' '}
                              {Number(sale.exchange_count || 0)}
                            </span>
                          </div>
                        )}

                        {Number(sale.cancelled_exchange_count || 0) > 0 && (
                          <div
                            style={{
                              display: 'grid',

                              gap: '3px',
                            }}
                          >
                            <strong
                              style={{
                                color: '#f87171',
                              }}
                            >
                              استبدال ملغي
                            </strong>

                            <span
                              style={{
                                color: '#94a3b8',

                                fontSize: '12px',
                              }}
                            >
                              عدد الملغي:{' '}
                              {Number(sale.cancelled_exchange_count || 0)}
                            </span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <span style={{ color: '#64748b' }}>—</span>
                    )}
                  </td>
                  <td style={tdStyle}>
                    {money(
                      Number(sale.product_discount_value || 0) > 0
                        ? (sale.list_sub_total ?? sale.sub_total)
                        : sale.sub_total,
                    )}
                  </td>
                  <td style={tdStyle}>
                    {Number(
                      sale.total_discount_value ??
                        Number(sale.product_discount_value || 0) +
                          Number(sale.discount_value || 0) +
                          Number(sale.promotion_discount_value || 0) +
                          Number(sale.loyalty_discount_value || 0),
                    ) > 0 ? (
                      <div style={{ display: 'grid', gap: '3px' }}>
                        <strong>
                          {money(
                            sale.total_discount_value ??
                              Number(sale.product_discount_value || 0) +
                                Number(sale.discount_value || 0) +
                                Number(sale.promotion_discount_value || 0) +
                                Number(sale.loyalty_discount_value || 0),
                          )}
                        </strong>

                        <div
                          style={{
                            display: 'grid',
                            gap: '2px',
                            color: '#94a3b8',
                            fontSize: '11px',
                          }}
                        >
                          {Number(sale.product_discount_value || 0) > 0 && (
                            <span>
                              منتج: {money(sale.product_discount_value || 0)}
                            </span>
                          )}

                          {Number(sale.discount_value || 0) > 0 && (
                            <span>عادي: {money(sale.discount_value || 0)}</span>
                          )}

                          {Number(sale.promotion_discount_value || 0) > 0 && (
                            <span>
                              عرض
                              {sale.promotion_name
                                ? ` (${sale.promotion_name})`
                                : ''}
                              : {money(sale.promotion_discount_value || 0)}
                            </span>
                          )}

                          {Number(sale.loyalty_discount_value || 0) > 0 && (
                            <span>
                              نقاط: {money(sale.loyalty_discount_value || 0)}
                            </span>
                          )}

                          {Number(sale.exchange_discount_value || 0) > 0 && (
                            <span style={{ color: '#86efac' }}>
                              خصم استبدال: {money(sale.exchange_discount_value)}
                            </span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <span style={{ color: '#64748b' }}>—</span>
                    )}
                  </td>
                  <td style={{ ...tdStyle, fontWeight: 900, color: '#6ee7b7' }}>
                    <div
                      style={{ display: 'grid', gap: '4px', minWidth: '120px' }}
                    >
                      <strong>
                        {money(
                          sale.current_net_total ??
                            Math.max(
                              0,
                              Number(sale.grand_total || 0) -
                                Number(sale.total_return_amount || 0),
                            ),
                        )}
                      </strong>

                      {Number(sale.total_return_amount || 0) > 0 && (
                        <>
                          <span style={{ color: '#94a3b8', fontSize: '12px' }}>
                            الأصل: {money(sale.grand_total)}
                          </span>

                          <span style={{ color: '#fdba74', fontSize: '12px' }}>
                            مرتجع: {money(sale.total_return_amount)}
                          </span>
                        </>
                      )}
                    </div>
                  </td>
                  <td style={tdStyle}>
                    <div
                      style={{ display: 'grid', gap: '5px', minWidth: '135px' }}
                    >
                      <span
                        style={{
                          padding: '4px 8px',
                          borderRadius: '999px',
                          background: 'rgba(37,99,235,0.14)',
                          border: '1px solid rgba(37,99,235,0.25)',
                          color: '#bfdbfe',
                          fontWeight: 900,
                          width: 'fit-content',
                        }}
                      >
                        {getPaymentMethodLabel(sale.payment_method)}
                      </span>

                      <span
                        style={{
                          color: '#6ee7b7',
                          fontSize: '12px',
                          fontWeight: 900,
                        }}
                      >
                        مدفوع:{' '}
                        {money(
                          sale.current_paid_amount ??
                            Math.max(
                              0,
                              Number(
                                sale.current_net_total ?? sale.grand_total ?? 0,
                              ) - Number(sale.remaining_amount || 0),
                            ),
                        )}
                      </span>

                      <span
                        style={{
                          color:
                            Number(sale.remaining_amount || 0) > 0
                              ? '#fca5a5'
                              : '#94a3b8',
                          fontSize: '12px',
                          fontWeight: 900,
                        }}
                      >
                        باقي / مديونية: {money(sale.remaining_amount || 0)}
                      </span>

                      <span style={{ fontSize: '12px' }}>
                        <span style={{ color: '#22c55e' }}>
                          +{sale.loyalty_points_earned || 0}
                        </span>
                        {' / '}
                        <span style={{ color: '#f87171' }}>
                          -{sale.loyalty_points_redeemed || 0}
                        </span>
                      </span>
                    </div>
                  </td>
                  <td style={tdStyle}>
                    {sale.cancelled_at ? (
                      <div style={{ display: 'grid', gap: '4px' }}>
                        <strong style={{ color: '#f87171' }}>ملغاة</strong>

                        {sale.cancel_reason && (
                          <span
                            style={{
                              color: '#94a3b8',
                              fontSize: '11px',
                            }}
                          >
                            {sale.cancel_reason}
                          </span>
                        )}
                      </div>
                    ) : (
                      <strong style={{ color: '#34d399' }}>فعالة</strong>
                    )}
                  </td>
                  <td
                    style={{
                      ...tdStyle,
                      textAlign: 'center',
                      minWidth: '240px',
                    }}
                  >
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                        gap: '7px',
                        width: '100%',
                        alignItems: 'stretch',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => openReceipt(sale.id)}
                        style={smallButtonStyle}
                      >
                        عرض
                      </button>

                      {Number(sale.update_count || 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => void openSaleAuditTrail(sale.id)}
                          style={{
                            ...smallButtonStyle,

                            borderColor: '#f59e0b',

                            color: '#fcd34d',

                            background: 'rgba(245,158,11,0.10)',
                            width: '100%',
                            maxWidth: '100%',
                            minWidth: 0,
                            boxSizing: 'border-box',
                            whiteSpace: 'normal',
                            overflowWrap: 'anywhere',
                            wordBreak: 'break-word',
                            textAlign: 'center',
                            lineHeight: 1.5,
                            fontSize: '12px',
                          }}
                        >
                          سجل التعديلات ({Number(sale.update_count)})
                        </button>
                      )}

                      {!sale.cancelled_at &&
                        Number(sale.promotion_discount_value || 0) === 0 &&
                        !sale.promotion_id &&
                        Number(sale.return_count || 0) === 0 &&
                        Number(sale.cancelled_return_count || 0) === 0 &&
                        Number(sale.exchange_count || 0) === 0 &&
                        Number(sale.cancelled_exchange_count || 0) === 0 &&
                        Number(sale.customer_payment_history_count || 0) ===
                          0 &&
                        canManageSaleHistory &&
                        canUseRecordAction({
                          user,
                          recordOwnerId: sale.user_id,
                          recordShiftId: sale.shift_id,
                          openShiftId,
                          adminRequiresSameShift: true,
                        }) && (
                          <button
                            type="button"
                            onClick={() => navigate(`/sales?edit=${sale.id}`)}
                            style={{
                              ...smallButtonStyle,

                              borderColor: '#3b82f6',

                              color: '#93c5fd',

                              background: 'rgba(59,130,246,0.10)',
                            }}
                          >
                            تعديل
                          </button>
                        )}

                      <button
                        type="button"
                        onClick={() => void printSaleById(sale.id)}
                        disabled={printingSaleId !== null}
                        style={{
                          ...smallButtonStyle,
                          opacity: printingSaleId !== null ? 0.6 : 1,
                        }}
                      >
                        {printingSaleId === sale.id
                          ? 'جاري الطباعة...'
                          : `طباعة (${getPrintCount(
                              sale.id,
                              sale.print_count,
                            )})`}
                      </button>

                      <button
                        type="button"
                        onClick={() => openReceiptHistory('sale', sale.id)}
                        style={smallButtonStyle}
                      >
                        سجل الطباعة
                      </button>

                      {canExchangeSales && !sale.cancelled_at && (
                        <button
                          type="button"
                          onClick={() => setExchangeSaleId(sale.id)}
                          style={{
                            ...smallButtonStyle,

                            borderColor: '#22c55e',

                            color: '#86efac',

                            background: 'rgba(34,197,94,0.10)',
                          }}
                        >
                          استبدال
                        </button>
                      )}

                      {canReturnSales && !sale.cancelled_at && (
                        <button
                          type="button"
                          onClick={() => openReturnPopup(sale.id)}
                          style={{
                            ...smallButtonStyle,
                            borderColor: '#f97316',
                            color: '#fdba74',
                            background: 'rgba(249,115,22,0.10)',
                          }}
                        >
                          مرتجع
                        </button>
                      )}
                      {!sale.cancelled_at &&
                        Number(sale.return_count || 0) === 0 &&
                        Number(sale.exchange_count || 0) === 0 &&
                        canManageSaleHistory &&
                        canUseRecordAction({
                          user,
                          recordOwnerId: sale.user_id,
                          recordShiftId: sale.shift_id,
                          openShiftId,
                        }) && (
                          <button
                            type="button"
                            onClick={() => {
                              openCancelSale(sale);
                            }}
                            style={{
                              ...smallButtonStyle,
                              borderColor: '#ef4444',
                              color: '#fca5a5',
                              background: 'rgba(239,68,68,0.10)',
                            }}
                          >
                            إلغاء
                          </button>
                        )}
                    </div>
                  </td>
                </tr>
              ))}

              {!loading && rows.length === 0 && (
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
                    لا توجد فواتير
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <PaginationBar
            page={salesPage}
            totalPages={salesTotalPages}
            totalItems={total}
            pageSize={INVOICE_PAGE_SIZE}
            loading={loading}
            onPageChange={(page) => {
              setSalesPage(page);
              void loadInvoices(page);
            }}
          />
        </div>
      )}

      {activeTab === 'returns' && (
        <div
          className="glass-card invoice-list-scroll invoice-register-list invoice-register-returns"
          style={{
            padding: '18px',
            borderRadius: '18px',
            overflow: 'auto',
            height: '100%',
            minHeight: 0,
            width: '100%',
            boxSizing: 'border-box',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: '12px',
              flexWrap: 'wrap',
              marginBottom: '14px',
              direction: 'rtl',
            }}
          >
            <h3 style={{ margin: 0 }}>سجل المرتجعات</h3>
          </div>

          <table
            className="invoice-register-table"
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              direction: 'rtl',
            }}
          >
            <thead>
              <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                <th style={thStyle}>المرتجع</th>
                <th style={thStyle}>الفاتورة</th>
                <th style={thStyle}>العميل</th>
                <th style={thStyle}>المستخدم</th>
                <th style={thStyle}>الأصناف / الكمية</th>
                <th style={thStyle}>القيمة / السبب</th>
                <th style={thStyle}>الحالة</th>
                <th
                  style={{
                    ...thStyle,
                    textAlign: 'center',
                    minWidth: '280px',
                  }}
                >
                  إجراءات
                </th>
              </tr>
            </thead>

            <tbody>
              {returnsLoading && returnRows.length === 0 && (
                <tr>
                  <td colSpan={8} style={{ ...tdStyle, textAlign: 'center' }}>
                    جاري التحميل...
                  </td>
                </tr>
              )}

              {returnRows.map((ret) => (
                <tr
                  key={ret.id}
                  style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                >
                  <td style={{ ...tdStyle, fontWeight: 900, color: '#fdba74' }}>
                    {ret.code}
                    {ret.replacement_return_id ? (
                      <div style={{ color: '#fbbf24', fontSize: 11 }}>
                        تم تعديلها إلى RET-
                        {String(ret.replacement_return_id).padStart(5, '0')}
                      </div>
                    ) : Number(ret.is_replacement || 0) === 1 ? (
                      <div style={{ color: '#fbbf24', fontSize: 11 }}>
                        نسخة معدلة
                      </div>
                    ) : null}

                    <OperationTimeDetails
                      createdAt={ret.created_at}
                      accountingDate={ret.accounting_date}
                      shiftId={ret.shift_id}
                    />
                  </td>
                  <td style={tdStyle}>#{ret.original_sale_id}</td>
                  <td style={tdStyle}>
                    <div style={{ display: 'grid', gap: '4px' }}>
                      <strong>{ret.customer_name || 'عميل نقدي'}</strong>
                      {ret.customer_phone && (
                        <span style={{ color: '#94a3b8', fontSize: '12px' }}>
                          {ret.customer_phone}
                        </span>
                      )}
                    </div>
                  </td>
                  <td style={tdStyle}>{ret.cashier_name || '—'}</td>
                  <td style={tdStyle}>
                    <div style={{ display: 'grid', gap: '3px' }}>
                      <strong>{ret.items_count || 0} صنف</strong>
                      <span style={{ color: '#94a3b8', fontSize: '12px' }}>
                        كمية: {Number(ret.total_quantity || 0)}
                      </span>
                    </div>
                  </td>
                  <td style={tdStyle}>
                    <div style={{ display: 'grid', gap: '3px' }}>
                      {Number(ret.product_discount_value || 0) > 0 && (
                        <>
                          <span
                            style={{
                              color: '#94a3b8',
                              fontSize: '11px',
                            }}
                          >
                            قبل خصم المنتج:{' '}
                            {money(ret.list_sub_total ?? ret.sub_total)}
                          </span>

                          <span
                            style={{
                              color: '#86efac',
                              fontSize: '11px',
                              fontWeight: 800,
                            }}
                          >
                            خصم المنتج: {money(ret.product_discount_value)}
                          </span>

                          <span
                            style={{
                              color: '#cbd5e1',
                              fontSize: '11px',
                            }}
                          >
                            بعد خصم المنتج: {money(ret.sub_total)}
                          </span>
                        </>
                      )}

                      <strong style={{ color: '#fca5a5' }}>
                        قيمة المرتجع النهائية: {money(ret.refund_amount)}
                      </strong>
                      {Number(ret.cash_refund_amount || 0) > 0 && (
                        <span
                          style={{
                            color: '#93c5fd',
                            fontSize: '12px',
                            fontWeight: 800,
                          }}
                        >
                          {getPaymentMethodShortLabel(ret.payment_method)}{' '}
                          {money(ret.cash_refund_amount)}
                        </span>
                      )}
                      {Number(ret.transfer_fee?.amount || 0) > 0 && (
                        <span style={{ color: '#fbbf24', fontSize: '12px' }}>
                          رسوم التحويل: {money(ret.transfer_fee?.amount)}
                        </span>
                      )}
                      <span style={{ color: '#94a3b8', fontSize: '12px' }}>
                        {ret.reason || '—'}
                      </span>
                    </div>
                  </td>

                  <td style={tdStyle}>
                    {ret.cancelled_at ? (
                      <div style={{ display: 'grid', gap: '4px' }}>
                        <strong
                          style={{
                            color: ret.replacement_return_id
                              ? '#fbbf24'
                              : '#f87171',
                          }}
                        >
                          {ret.replacement_return_id ? 'تم تعديله' : 'ملغي'}
                        </strong>

                        {ret.cancel_reason && (
                          <span
                            style={{
                              color: '#94a3b8',
                              fontSize: '11px',
                            }}
                          >
                            {ret.cancel_reason}
                          </span>
                        )}
                      </div>
                    ) : (
                      <strong style={{ color: '#34d399' }}>فعال</strong>
                    )}
                  </td>
                  <td
                    style={{
                      ...tdStyle,
                      textAlign: 'center',
                      minWidth: '280px',
                    }}
                  >
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(3, minmax(82px, 1fr))',
                        gap: '7px',
                        width: '100%',
                        alignItems: 'stretch',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => openReceipt(ret.original_sale_id)}
                        style={smallButtonStyle}
                      >
                        عرض الفاتورة
                      </button>

                      <button
                        type="button"
                        onClick={() => void printReturnById(ret)}
                        style={smallButtonStyle}
                      >
                        طباعة المرتجع ({receiptCount('return', ret.id)})
                      </button>
                      <button
                        type="button"
                        onClick={() => openReceiptHistory('return', ret.id)}
                        style={smallButtonStyle}
                      >
                        سجل المرتجع
                      </button>

                      <button
                        type="button"
                        onClick={() => void printSaleById(ret.original_sale_id)}
                        disabled={printingSaleId !== null}
                        style={{
                          ...smallButtonStyle,
                          opacity: printingSaleId !== null ? 0.6 : 1,
                        }}
                      >
                        {printingSaleId === ret.original_sale_id
                          ? 'جاري الطباعة...'
                          : `طباعة الفاتورة (${getPrintCount(
                              ret.original_sale_id,
                              ret.print_count,
                            )})`}
                      </button>

                      {canReturnSales &&
                        !ret.cancelled_at &&
                        canUseRecordAction({
                          user,
                          recordOwnerId: ret.user_id,
                          recordShiftId: ret.shift_id,
                          openShiftId,
                        }) && (
                          <button
                            type="button"
                            onClick={() => setEditReturnTarget(ret)}
                            style={{
                              ...smallButtonStyle,
                              borderColor: '#eab308',
                              color: '#fde68a',
                              background: 'rgba(234,179,8,0.10)',
                            }}
                          >
                            تعديل
                          </button>
                        )}

                      {canReturnSales &&
                        !ret.cancelled_at &&
                        canUseRecordAction({
                          user,
                          recordOwnerId: ret.user_id,
                          recordShiftId: ret.shift_id,
                          openShiftId,
                        }) && (
                          <button
                            type="button"
                            onClick={() => {
                              setRefundCancelFee(false);
                              setCancelReturnTarget(ret);
                              setCancelReturnReason(
                                `إلغاء المرتجع ${ret.code}`,
                              );
                              setCancelReturnPassword('');
                            }}
                            style={{
                              ...smallButtonStyle,
                              borderColor: '#ef4444',
                              color: '#fca5a5',
                              background: 'rgba(239,68,68,0.10)',
                            }}
                          >
                            إلغاء
                          </button>
                        )}
                    </div>
                  </td>
                </tr>
              ))}

              {!returnsLoading && returnRows.length === 0 && (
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
                    لا توجد مرتجعات
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <PaginationBar
            page={returnsPage}
            totalPages={returnsTotalPages}
            totalItems={returnsTotal}
            pageSize={INVOICE_PAGE_SIZE}
            loading={returnsLoading}
            onPageChange={(page) => {
              setReturnsPage(page);
              void loadReturns(page);
            }}
          />
        </div>
      )}

      {activeTab === 'exchanges' && (
        <div
          className="glass-card invoice-list-scroll invoice-register-list invoice-register-exchanges"
          style={{
            padding: '18px',

            borderRadius: '18px',

            overflow: 'auto',

            height: '100%',

            minHeight: 0,

            width: '100%',

            boxSizing: 'border-box',
          }}
        >
          <h3
            style={{
              margin: 0,
            }}
          >
            سجل الاستبدالات
          </h3>

          <table
            className="invoice-register-table"
            style={{
              width: '100%',

              borderCollapse: 'collapse',

              direction: 'rtl',
            }}
          >
            <thead>
              <tr
                style={{
                  color: '#cbd5e1',

                  textAlign: 'right',
                }}
              >
                <th style={thStyle}>الاستبدال</th>

                <th style={thStyle}>الفاتورة</th>

                <th style={thStyle}>العميل</th>

                <th style={thStyle}>المستخدم</th>

                <th style={thStyle}>القديم ← الجديد</th>

                <th style={thStyle}>فرق السعر / التسوية</th>

                <th style={thStyle}>النقاط</th>

                <th style={thStyle}>الحالة</th>

                <th
                  style={{
                    ...thStyle,
                    textAlign: 'center',
                    minWidth: '280px',
                  }}
                >
                  إجراءات
                </th>
              </tr>
            </thead>

            <tbody>
              {exchangesLoading && exchangeRows.length === 0 && (
                <tr>
                  <td
                    colSpan={9}
                    style={{
                      ...tdStyle,

                      textAlign: 'center',
                    }}
                  >
                    جاري التحميل...
                  </td>
                </tr>
              )}

              {exchangeRows.map((exchange) => (
                <tr
                  key={exchange.id}
                  style={{
                    borderTop: '1px solid rgba(255,255,255,0.06)',
                  }}
                >
                  <td
                    style={{
                      ...tdStyle,

                      fontWeight: 900,

                      color: exchange.cancelled_at ? '#f87171' : '#86efac',
                    }}
                  >
                    {exchange.code}
                    {exchange.replacement_exchange_id ? (
                      <div style={{ color: '#fbbf24', fontSize: 11 }}>
                        تم تعديلها إلى EXC-
                        {String(exchange.replacement_exchange_id).padStart(
                          5,
                          '0',
                        )}
                      </div>
                    ) : Number(exchange.is_replacement || 0) === 1 ? (
                      <div style={{ color: '#fbbf24', fontSize: 11 }}>
                        نسخة معدلة
                      </div>
                    ) : null}

                    <OperationTimeDetails
                      createdAt={exchange.created_at}
                      accountingDate={exchange.accounting_date}
                      shiftId={exchange.shift_id}
                    />
                  </td>

                  <td style={tdStyle}>#{exchange.original_sale_id}</td>

                  <td style={tdStyle}>
                    <div
                      style={{
                        display: 'grid',

                        gap: '3px',
                      }}
                    >
                      <strong>{exchange.customer_name || 'عميل نقدي'}</strong>

                      {exchange.customer_phone && (
                        <span
                          style={{
                            color: '#94a3b8',

                            fontSize: '11px',
                          }}
                        >
                          {exchange.customer_phone}
                        </span>
                      )}
                    </div>
                  </td>

                  <td style={tdStyle}>{exchange.cashier_name || '—'}</td>

                  <td style={tdStyle}>
                    <div
                      style={{
                        display: 'grid',

                        gap: '7px',

                        minWidth: '270px',
                      }}
                    >
                      {(exchange.items || []).map((item) => (
                        <div
                          key={item.id}
                          style={{
                            display: 'grid',

                            gridTemplateColumns: '1fr auto 1fr',

                            gap: '7px',

                            alignItems: 'center',

                            padding: '6px 8px',

                            borderRadius: '8px',

                            background: 'rgba(255,255,255,0.04)',
                          }}
                        >
                          <span
                            style={{ display: 'grid', gap: 5, minWidth: 0 }}
                          >
                            <strong>{item.old_product_name}</strong>
                            <ExchangeHistoryUnitPrice item={item} side="old" />
                          </span>

                          <strong>←</strong>

                          <span
                            style={{ display: 'grid', gap: 5, minWidth: 0 }}
                          >
                            <strong>{item.new_product_name}</strong>
                            <ExchangeHistoryUnitPrice item={item} side="new" />
                          </span>
                        </div>
                      ))}
                    </div>
                  </td>

                  <td style={tdStyle}>
                    <div
                      style={{
                        display: 'grid',

                        gap: '4px',
                      }}
                    >
                      <strong
                        style={{
                          color:
                            Number(exchange.difference_amount || 0) > 0
                              ? '#fbbf24'
                              : Number(exchange.difference_amount || 0) < 0
                                ? '#6ee7b7'
                                : '#cbd5e1',
                        }}
                      >
                        {Number(exchange.difference_amount || 0) > 0 ? '+' : ''}
                        {money(exchange.difference_amount)}
                      </strong>

                      {(Number(exchange.old_product_discount_value || 0) > 0 ||
                        Number(exchange.new_product_discount_value || 0) >
                          0) && (
                        <span
                          style={{
                            fontSize: '11px',
                            color: '#86efac',
                          }}
                        >
                          خصم المنتج بالفاتورة:{' '}
                          {money(exchange.old_product_discount_value || 0)}
                          {' → '}
                          {money(exchange.new_product_discount_value || 0)}
                        </span>
                      )}

                      {Number(exchange.cash_collection_amount || 0) > 0 && (
                        <span
                          style={{
                            fontSize: '11px',

                            color: '#fbbf24',
                          }}
                        >
                          تحصيل: {money(exchange.cash_collection_amount)}
                          {' — '}
                          {getPaymentMethodShortLabel(exchange.payment_method)}
                        </span>
                      )}

                      {Number(exchange.cash_refund_amount || 0) > 0 && (
                        <span
                          style={{
                            fontSize: '11px',

                            color: '#6ee7b7',
                          }}
                        >
                          رد: {money(exchange.cash_refund_amount)}
                          {' — '}
                          {getPaymentMethodShortLabel(exchange.payment_method)}
                        </span>
                      )}

                      {Number(exchange.transfer_fee?.amount || 0) > 0 && (
                        <span style={{ color: '#fbbf24', fontSize: '11px' }}>
                          رسوم التحويل: {money(exchange.transfer_fee?.amount)}
                        </span>
                      )}

                      {Number(exchange.debt_reduction_amount || 0) > 0 && (
                        <span
                          style={{
                            fontSize: '11px',

                            color: '#93c5fd',
                          }}
                        >
                          خفض مديونية: {money(exchange.debt_reduction_amount)}
                        </span>
                      )}
                    </div>
                  </td>

                  <td style={tdStyle}>
                    <div
                      style={{
                        display: 'grid',

                        gap: '3px',

                        fontSize: '12px',
                      }}
                    >
                      <span
                        style={{
                          color: '#22c55e',
                        }}
                      >
                        مكتسبة:{' '}
                        {Number(
                          exchange.loyalty_earned_points_adjustment || 0,
                        ) >= 0
                          ? '+'
                          : ''}
                        {Number(exchange.loyalty_earned_points_adjustment || 0)}
                      </span>

                      <span
                        style={{
                          color: '#fbbf24',
                        }}
                      >
                        مستخدمة:{' '}
                        {Number(
                          exchange.loyalty_redeemed_points_adjustment || 0,
                        ) >= 0
                          ? '+'
                          : ''}
                        {Number(
                          exchange.loyalty_redeemed_points_adjustment || 0,
                        )}
                      </span>
                    </div>
                  </td>

                  <td style={tdStyle}>
                    {exchange.cancelled_at ? (
                      <div
                        style={{
                          display: 'grid',

                          gap: '3px',
                        }}
                      >
                        <strong
                          style={{
                            color: '#f87171',
                          }}
                        >
                          {exchange.replacement_exchange_id
                            ? 'تم تعديله'
                            : 'ملغي'}
                        </strong>

                        {exchange.cancel_reason && (
                          <span
                            style={{
                              color: '#94a3b8',

                              fontSize: '11px',
                            }}
                          >
                            {exchange.cancel_reason}
                          </span>
                        )}

                        {exchange.cancelled_by_name && (
                          <span
                            style={{
                              color: '#64748b',

                              fontSize: '10px',
                            }}
                          >
                            بواسطة: {exchange.cancelled_by_name}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div
                        style={{
                          display: 'grid',

                          gap: '3px',
                        }}
                      >
                        <strong
                          style={{
                            color: '#34d399',
                          }}
                        >
                          فعال
                        </strong>

                        {!exchange.can_cancel &&
                          exchange.cancel_block_reason && (
                            <span
                              style={{
                                color: '#fbbf24',

                                fontSize: '10px',
                              }}
                            >
                              {exchange.cancel_block_reason}
                            </span>
                          )}
                      </div>
                    )}
                  </td>

                  <td
                    style={{
                      ...tdStyle,
                      textAlign: 'center',
                      minWidth: '280px',
                    }}
                  >
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(3, minmax(82px, 1fr))',
                        gap: '7px',
                        width: '100%',
                        alignItems: 'stretch',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedExchange(exchange)}
                        style={smallButtonStyle}
                      >
                        تفاصيل
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void printSaleExchangeReceiptHtml({
                            exchange,

                            onBlocked: () =>
                              setMessage('لم يتم فتح نافذة الطباعة'),

                            onError: (msg) => setMessage(msg),
                          })
                        }
                        style={smallButtonStyle}
                      >
                        طباعة ({receiptCount('exchange', exchange.id)})
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          openReceiptHistory('exchange', exchange.id)
                        }
                        style={smallButtonStyle}
                      >
                        سجل الطباعة
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void openReceipt(exchange.original_sale_id)
                        }
                        style={smallButtonStyle}
                      >
                        الفاتورة
                      </button>

                      {canExchangeSales &&
                        !exchange.cancelled_at &&
                        exchange.can_cancel &&
                        canUseRecordAction({
                          user,
                          recordOwnerId: exchange.user_id,
                          recordShiftId: exchange.shift_id,
                          openShiftId,
                        }) && (
                          <button
                            type="button"
                            onClick={() => setEditExchangeTarget(exchange)}
                            style={{
                              ...smallButtonStyle,
                              gridColumn: '1',
                              borderColor: '#eab308',
                              color: '#fde68a',
                              background: 'rgba(234,179,8,0.10)',
                            }}
                          >
                            تعديل
                          </button>
                        )}

                      {canExchangeSales &&
                        !exchange.cancelled_at &&
                        exchange.can_cancel &&
                        canUseRecordAction({
                          user,
                          recordOwnerId: exchange.user_id,
                          recordShiftId: exchange.shift_id,
                          openShiftId,
                        }) && (
                          <button
                            type="button"
                            onClick={() => {
                              setRefundCancelFee(false);
                              setCancelExchangeFee('0');
                              setCancelExchangeTarget(exchange);

                              setCancelExchangeReason(
                                `إلغاء الاستبدال ${exchange.code}`,
                              );

                              setCancelExchangePassword('');
                            }}
                            style={{
                              ...smallButtonStyle,

                              gridColumn: '2',

                              borderColor: '#ef4444',

                              color: '#fca5a5',

                              background: 'rgba(239,68,68,0.10)',
                            }}
                          >
                            إلغاء
                          </button>
                        )}
                    </div>
                  </td>
                </tr>
              ))}

              {!exchangesLoading && exchangeRows.length === 0 && (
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
                    لا توجد عمليات استبدال
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <PaginationBar
            page={exchangesPage}
            totalPages={exchangesTotalPages}
            totalItems={exchangesTotal}
            pageSize={INVOICE_PAGE_SIZE}
            loading={exchangesLoading}
            onPageChange={(page) => {
              setExchangesPage(page);

              void loadExchanges(page);
            }}
          />
        </div>
      )}

      {selectedExchange && (
        <div
          className="theme-modal-overlay invoice-dialog-overlay"
          style={{
            position: 'fixed',

            inset: 0,

            background: 'rgba(0,0,0,0.60)',

            zIndex: 99999,

            display: 'flex',

            alignItems: 'center',

            justifyContent: 'center',

            padding: '20px',
          }}
        >
          <div
            className="theme-modal-card invoice-dialog invoice-exchange-details"
            style={{
              width: 'min(900px, calc(100vw - 48px))',

              maxHeight: '92vh',

              overflowY: 'auto',

              borderRadius: '18px',

              background: '#111827',

              border: '1px solid rgba(255,255,255,0.10)',

              padding: '22px',

              direction: 'rtl',
            }}
          >
            <div
              style={{
                display: 'flex',

                justifyContent: 'space-between',

                gap: '12px',

                marginBottom: '18px',
              }}
            >
              <div>
                <h3
                  style={{
                    margin: '0 0 5px',
                  }}
                >
                  {selectedExchange.code}
                </h3>

                <div
                  style={{
                    color: '#94a3b8',
                  }}
                >
                  فاتورة #{selectedExchange.original_sale_id}
                  {' — '}
                  {formatDate(selectedExchange.created_at)}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedExchange(null)}
                style={closeButtonStyle}
              >
                ×
              </button>
            </div>

            <div
              style={{
                display: 'grid',

                gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',

                gap: '10px',

                marginBottom: '16px',
              }}
            >
              <div style={statCardStyle}>
                العميل
                <strong>{selectedExchange.customer_name || 'عميل نقدي'}</strong>
              </div>

              <div style={statCardStyle}>
                الكاشير
                <strong>{selectedExchange.cashier_name || '—'}</strong>
              </div>

              <div style={statCardStyle}>
                فرق الاستبدال
                <strong>{money(selectedExchange.difference_amount)}</strong>
              </div>
            </div>

            <div
              style={{
                display: 'grid',

                gap: '8px',
              }}
            >
              {selectedExchange.items.map((item) => (
                <div
                  key={item.id}
                  style={{
                    display: 'grid',

                    gridTemplateColumns: '1fr auto 1fr',

                    gap: '12px',

                    padding: '12px',

                    borderRadius: '10px',

                    background: 'rgba(255,255,255,0.04)',
                  }}
                >
                  <div>
                    <strong>{item.old_product_name}</strong>

                    <div
                      style={{
                        color: '#94a3b8',

                        fontSize: '12px',
                      }}
                    >
                      {item.old_size || '—'}
                      {' / '}
                      {item.old_color || '—'}
                      {' — '}
                      <ExchangeHistoryUnitPrice item={item} side="old" />
                    </div>
                  </div>

                  <strong>←</strong>

                  <div>
                    <strong>{item.new_product_name}</strong>

                    <div
                      style={{
                        color: '#94a3b8',

                        fontSize: '12px',
                      }}
                    >
                      {item.new_size || '—'}
                      {' / '}
                      {item.new_color || '—'}
                      {' — '}
                      <ExchangeHistoryUnitPrice item={item} side="new" />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div
              style={{
                marginTop: '16px',

                padding: '14px',

                borderRadius: '12px',

                background: 'rgba(255,255,255,0.04)',

                display: 'grid',

                gap: '7px',
              }}
            >
              <SummaryLine
                label="القيمة قبل الاستبدال"
                value={money(selectedExchange.old_group_total)}
              />

              <SummaryLine
                label="القيمة بعد الاستبدال"
                value={money(selectedExchange.new_group_total)}
              />

              {Number(selectedExchange.exchange_discount_value || 0) > 0 && (
                <>
                  <SummaryLine
                    label="فرق الاستبدال قبل الخصم"
                    value={money(
                      Number(selectedExchange.difference_amount || 0) +
                        Number(selectedExchange.exchange_discount_value || 0),
                    )}
                  />

                  <SummaryLine
                    label="خصم الاستبدال"
                    value={money(selectedExchange.exchange_discount_value)}
                  />
                </>
              )}

              <SummaryLine
                label="فرق الاستبدال النهائي"
                value={money(selectedExchange.difference_amount)}
                strong
              />

              <SummaryLine
                label="تحصيل كاش"
                value={money(selectedExchange.cash_collection_amount)}
              />

              <SummaryLine
                label="رد كاش"
                value={money(selectedExchange.cash_refund_amount)}
              />

              {Number(selectedExchange.transfer_fee?.amount || 0) > 0 && (
                <SummaryLine
                  label="رسوم التحويل"
                  value={money(selectedExchange.transfer_fee?.amount)}
                />
              )}

              <SummaryLine
                label="خفض مديونية"
                value={money(selectedExchange.debt_reduction_amount)}
              />
            </div>

            {selectedExchange.cancelled_at && (
              <div
                style={{
                  marginTop: '14px',

                  padding: '12px',

                  borderRadius: '10px',

                  border: '1px solid rgba(239,68,68,0.30)',

                  background: 'rgba(239,68,68,0.10)',

                  color: '#fca5a5',
                }}
              >
                <strong>العملية ملغاة</strong>

                <div>{selectedExchange.cancel_reason || '—'}</div>

                {selectedExchange.cancelled_by_name && (
                  <div>ألغيت بواسطة: {selectedExchange.cancelled_by_name}</div>
                )}
              </div>
            )}

            <div
              style={{
                display: 'flex',

                justifyContent: 'flex-end',
                flexWrap: 'wrap',

                gap: '10px',

                marginTop: '18px',
              }}
            >
              <button
                type="button"
                onClick={() =>
                  void printSaleExchangeReceiptHtml({
                    exchange: selectedExchange,

                    onBlocked: () => setMessage('لم يتم فتح نافذة الطباعة'),

                    onError: (msg) => setMessage(msg),
                  })
                }
                style={primaryButtonStyle}
              >
                طباعة إيصال الاستبدال (
                {receiptCount('exchange', selectedExchange.id)})
              </button>
              <button
                type="button"
                onClick={() =>
                  openReceiptHistory('exchange', selectedExchange.id)
                }
                style={secondaryButtonStyle}
              >
                سجل الطباعة
              </button>

              <button
                type="button"
                onClick={() => setSelectedExchange(null)}
                style={secondaryButtonStyle}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedReceipt && (
        <div
          className="theme-modal-overlay invoice-dialog-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.60)',
            zIndex: 99999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
        >
          <div
            className="theme-modal-card invoice-dialog invoice-receipt-details"
            style={{
              width: 'min(1120px, calc(100vw - 48px))',
              maxWidth: 'calc(100vw - 48px)',
              maxHeight: '92vh',
              overflowY: 'auto',
              overflowX: 'hidden',
              boxSizing: 'border-box',
              borderRadius: '18px',
              border: '1px solid rgba(255,255,255,0.10)',
              background: '#111827',
              padding: '22px',
              direction: 'rtl',
              boxShadow: '0 24px 70px rgba(0,0,0,0.55)',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '14px',
                alignItems: 'center',
                marginBottom: '18px',
              }}
            >
              <div>
                <h3 style={{ margin: '0 0 6px' }}>
                  فاتورة #{selectedReceipt.sale.id}
                </h3>
                <div style={{ color: '#94a3b8', fontWeight: 700 }}>
                  {formatDate(selectedReceipt.sale.created_at)}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedReceipt(null)}
                style={closeButtonStyle}
              >
                ×
              </button>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                gap: '12px',
                marginBottom: '18px',
              }}
            >
              <div style={statCardStyle}>
                العميل
                <strong>
                  {selectedReceipt.sale.customer_name || 'عميل نقدي'}
                </strong>
              </div>
              <div style={statCardStyle}>
                {selectedReceipt.sale.salesperson_name &&
                !(
                  selectedReceipt.sale.salesperson_user_id != null &&
                  selectedReceipt.sale.user_id != null &&
                  Number(selectedReceipt.sale.salesperson_user_id) ===
                    Number(selectedReceipt.sale.user_id)
                )
                  ? 'البائع / الكاشير'
                  : selectedReceipt.sale.salesperson_name
                    ? 'الكاشير/البائع'
                    : 'الكاشير'}

                <strong>
                  {selectedReceipt.sale.salesperson_name &&
                  !(
                    selectedReceipt.sale.salesperson_user_id != null &&
                    selectedReceipt.sale.user_id != null &&
                    Number(selectedReceipt.sale.salesperson_user_id) ===
                      Number(selectedReceipt.sale.user_id)
                  ) ? (
                    <>
                      {selectedReceipt.sale.salesperson_name}
                      {' / '}
                      {selectedReceipt.sale.cashier_name || '—'}
                    </>
                  ) : (
                    selectedReceipt.sale.salesperson_name ||
                    selectedReceipt.sale.cashier_name ||
                    '—'
                  )}
                </strong>
              </div>
              <div style={statCardStyle}>
                دفع الفاتورة الأصلية
                <strong
                  style={{
                    fontSize: '12px',
                    lineHeight: 1.8,
                  }}
                >
                  {(selectedReceipt.payments ?? [])
                    .filter(
                      (payment) =>
                        payment.payment_method !== 'split' &&
                        Number(payment.amount || 0) > 0,
                    )
                    .map(
                      (payment) =>
                        `${getPaymentMethodShortLabel(
                          payment.payment_method,
                        )} ${money(payment.amount)}`,
                    )
                    .join(' + ') ||
                    getPaymentMethodShortLabel(
                      selectedReceipt.sale.payment_method,
                    ) ||
                    '—'}
                </strong>
              </div>
              <div style={statCardStyle}>
                الصافي الحالي
                <strong>
                  {money(
                    selectedReceipt.financials?.net_grand_total ??
                      selectedReceipt.sale.grand_total,
                  )}
                </strong>
              </div>
              {String(selectedReceipt.sale.notes || '').trim() && (
                <div
                  style={{
                    ...statCardStyle,

                    gridColumn: '1 / -1',

                    background: 'rgba(59,130,246,0.07)',

                    border: '1px solid rgba(59,130,246,0.22)',
                  }}
                >
                  ملاحظات الفاتورة
                  <strong
                    style={{
                      fontSize: '13px',
                      lineHeight: 1.7,
                    }}
                  >
                    {selectedReceipt.sale.notes}
                  </strong>
                </div>
              )}

              {Number(selectedReceipt.sale.promotion_discount_value || 0) >
                0 && (
                <div className="invoice-promotion-section">
                  <div className="invoice-promotion-content">
                    <span className="invoice-promotion-heading">
                      العرض المطبق
                    </span>

                    {Number(
                      selectedReceipt.sale.promotion_discount_value || 0,
                    ) > 0 && (
                      <div className="invoice-promotion-grid">
                        <div className="invoice-promotion-stat">
                          العرض وقت البيع
                          <strong className="invoice-promotion-name">
                            {selectedReceipt.promotion_snapshot
                              ?.promotion_name ||
                              selectedReceipt.sale.promotion_name ||
                              'عرض'}
                          </strong>
                        </div>

                        <div className="invoice-promotion-stat">
                          نوع العرض
                          <strong>
                            {getPromotionTypeLabel(
                              selectedReceipt.promotion_snapshot
                                ?.promotion_type,
                            )}
                          </strong>
                        </div>

                        <div className="invoice-promotion-stat">
                          شروط العرض
                          <strong>
                            {getPromotionRulesText(
                              selectedReceipt.promotion_snapshot,
                            )}
                          </strong>
                        </div>

                        <div className="invoice-promotion-stat">
                          نطاق العرض
                          <strong>
                            {getPromotionScopeLabel(
                              selectedReceipt.promotion_snapshot,
                            )}
                          </strong>
                        </div>

                        <div className="invoice-promotion-original-discount">
                          <span className="invoice-promotion-discount-label">
                            خصم العرض وقت البيع
                          </span>

                          <strong className="invoice-promotion-discount-value">
                            {money(
                              selectedReceipt.financials
                                ?.original_promotion_discount_value ??
                                selectedReceipt.sale.promotion_discount_value ??
                                0,
                            )}
                          </strong>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="invoice-promotion-current-discount">
                    خصم العرض:{' '}
                    {money(selectedReceipt.sale.promotion_discount_value || 0)}
                  </div>
                </div>
              )}
            </div>

            <table
              className="invoice-detail-table"
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                tableLayout: 'fixed',
              }}
            >
              <thead>
                <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                  <th style={invoiceModalThStyle}>الصنف</th>
                  <th style={invoiceModalThStyle}>المقاس</th>
                  <th style={invoiceModalThStyle}>اللون</th>
                  <th style={invoiceModalThStyle}>الكمية</th>
                  <th style={invoiceModalThStyle}>المرتجع</th>
                  <th style={invoiceModalThStyle}>السعر</th>
                  <th style={invoiceModalThStyle}>الإجمالي</th>
                </tr>
              </thead>

              <tbody>
                {(selectedReceipt.items ?? []).map((item) => (
                  <tr
                    key={item.id}
                    style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                  >
                    <td style={invoiceModalTdStyle}>{item.product_name}</td>
                    <td style={invoiceModalTdStyle}>{item.size || '—'}</td>
                    <td style={invoiceModalTdStyle}>{item.color || '—'}</td>
                    <td style={invoiceModalTdStyle}>{item.quantity}</td>
                    <td style={invoiceModalTdStyle}>
                      {Number(item.returned_quantity || 0) > 0 ? (
                        <span style={{ color: '#fdba74', fontWeight: 900 }}>
                          {Number(item.returned_quantity || 0)} من أصل{' '}
                          {Number(item.quantity || 0)}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td style={invoiceModalTdStyle}>
                      {Number(item.list_unit_price ?? item.unit_price ?? 0) >
                      Number(item.unit_price || 0) ? (
                        <div
                          style={{
                            display: 'grid',
                            gap: '3px',
                          }}
                        >
                          <span
                            style={{
                              color: '#94a3b8',
                              fontSize: '11px',
                              textDecoration: 'line-through',
                            }}
                          >
                            قبل:{' '}
                            {money(item.list_unit_price ?? item.unit_price)}
                          </span>

                          <strong
                            style={{
                              color: '#86efac',
                            }}
                          >
                            بعد الخصم: {money(item.unit_price)}
                          </strong>
                        </div>
                      ) : (
                        money(item.unit_price)
                      )}
                    </td>
                    <td style={invoiceModalTdStyle}>
                      {money(item.line_total)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {(selectedReceipt.exchanges || []).length > 0 && (
              <div
                style={{
                  marginTop: '18px',
                  padding: '14px',
                  borderRadius: '14px',
                  background: 'rgba(34,197,94,0.08)',
                  border: '1px solid rgba(34,197,94,0.25)',
                  display: 'grid',
                  gap: '12px',
                }}
              >
                <div
                  style={{
                    color: '#86efac',
                    fontWeight: 900,
                  }}
                >
                  سجل الاستبدالات
                </div>

                {(selectedReceipt.exchanges || []).map((exchange: any) => (
                  <div
                    key={exchange.id}
                    style={{
                      padding: '12px',
                      borderRadius: '12px',
                      background: 'rgba(255,255,255,0.04)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      display: 'grid',
                      gap: '8px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: '10px',
                        flexWrap: 'wrap',
                        fontWeight: 800,
                      }}
                    >
                      <span>
                        {exchange.code}

                        {' — '}

                        <strong
                          style={{
                            color: exchange.cancelled_at
                              ? '#f87171'
                              : '#34d399',
                          }}
                        >
                          {exchange.cancelled_at ? 'ملغي' : 'فعال'}
                        </strong>
                      </span>

                      <span>{formatDate(exchange.created_at)}</span>

                      <span
                        style={{
                          color:
                            Number(exchange.difference_amount || 0) > 0
                              ? '#fbbf24'
                              : Number(exchange.difference_amount || 0) < 0
                                ? '#6ee7b7'
                                : '#cbd5e1',
                        }}
                      >
                        الفرق: {money(exchange.difference_amount || 0)}
                      </span>
                    </div>

                    <div
                      style={{
                        color: '#94a3b8',
                        fontSize: '12px',
                      }}
                    >
                      المستخدم: {exchange.cashier_name || '—'}
                      {' | '}
                      السبب: {exchange.reason || '—'}
                      {exchange.cancelled_at && (
                        <>
                          {' | '}
                          إلغاء: {exchange.cancel_reason || '—'}
                          {exchange.cancelled_by_name
                            ? ` — بواسطة ${exchange.cancelled_by_name}`
                            : ''}
                        </>
                      )}
                      {Number(exchange.transfer_fee?.amount || 0) > 0 && (
                        <>
                          {' | '}
                          رسوم التحويل: {money(exchange.transfer_fee.amount)}
                        </>
                      )}
                    </div>

                    {(exchange.items || []).map((item: any) => (
                      <div
                        key={item.id}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr auto 1fr',
                          alignItems: 'center',
                          gap: '10px',
                          padding: '8px',
                          borderRadius: '8px',
                          background: 'rgba(255,255,255,0.03)',
                        }}
                      >
                        <span style={{ display: 'grid', gap: 5, minWidth: 0 }}>
                          <strong>{item.old_product_name}</strong>
                          <ExchangeHistoryUnitPrice item={item} side="old" />
                        </span>

                        <strong>←</strong>

                        <span style={{ display: 'grid', gap: 5, minWidth: 0 }}>
                          <strong>{item.new_product_name}</strong>
                          <ExchangeHistoryUnitPrice item={item} side="new" />
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}

            {(selectedReceipt.exchanges || []).length > 0 &&
              selectedReceipt.original_receipt && (
                <details
                  style={{
                    marginTop: '18px',
                    padding: '14px',
                    borderRadius: '14px',
                    border: '1px solid rgba(148,163,184,0.20)',
                    background: 'rgba(148,163,184,0.05)',
                  }}
                >
                  <summary
                    style={{
                      cursor: 'pointer',
                      fontWeight: 900,
                      color: '#cbd5e1',
                    }}
                  >
                    الفاتورة الأصلية قبل الاستبدال
                  </summary>

                  <div
                    style={{
                      marginTop: '14px',
                      display: 'grid',
                      gap: '12px',
                    }}
                  >
                    <table
                      className="invoice-detail-table"
                      style={{
                        width: '100%',
                        borderCollapse: 'collapse',
                      }}
                    >
                      <thead>
                        <tr>
                          <th style={invoiceModalThStyle}>الصنف</th>

                          <th style={invoiceModalThStyle}>المقاس</th>

                          <th style={invoiceModalThStyle}>اللون</th>

                          <th style={invoiceModalThStyle}>الكمية</th>

                          <th style={invoiceModalThStyle}>السعر</th>

                          <th style={invoiceModalThStyle}>الإجمالي</th>
                        </tr>
                      </thead>

                      <tbody>
                        {(selectedReceipt.original_receipt.items || []).map(
                          (item: any) => (
                            <tr
                              key={item.id}
                              style={{
                                borderTop: '1px solid rgba(255,255,255,0.06)',
                              }}
                            >
                              <td style={invoiceModalTdStyle}>
                                {item.product_name}

                                {Number(item.is_gift || 0) === 1
                                  ? ' — هدية'
                                  : ''}
                              </td>

                              <td style={invoiceModalTdStyle}>
                                {item.size || '—'}
                              </td>

                              <td style={invoiceModalTdStyle}>
                                {item.color || '—'}
                              </td>

                              <td style={invoiceModalTdStyle}>
                                {item.quantity}
                              </td>

                              <td style={invoiceModalTdStyle}>
                                {money(item.unit_price)}
                              </td>

                              <td style={invoiceModalTdStyle}>
                                {money(item.line_total)}
                              </td>
                            </tr>
                          ),
                        )}
                      </tbody>
                    </table>

                    <div
                      style={{
                        display: 'grid',
                        gap: '6px',
                        maxWidth: '360px',
                        marginRight: 'auto',
                      }}
                    >
                      <SummaryLine
                        label="الإجمالي قبل الخصومات"
                        value={money(
                          selectedReceipt.original_receipt.sale
                            .list_sub_total ??
                            selectedReceipt.original_receipt.sale.sub_total,
                        )}
                      />

                      {Number(
                        selectedReceipt.original_receipt.sale
                          .product_discount_value || 0,
                      ) > 0 && (
                        <SummaryLine
                          label="خصم المنتج"
                          value={money(
                            selectedReceipt.original_receipt.sale
                              .product_discount_value || 0,
                          )}
                        />
                      )}

                      {Number(
                        selectedReceipt.original_receipt.sale.discount_value ||
                          0,
                      ) > 0 && (
                        <SummaryLine
                          label="خصم عادي"
                          value={money(
                            selectedReceipt.original_receipt.sale
                              .discount_value || 0,
                          )}
                        />
                      )}

                      {Number(
                        selectedReceipt.original_receipt.sale
                          .promotion_discount_value || 0,
                      ) > 0 && (
                        <SummaryLine
                          label={
                            selectedReceipt.original_receipt.sale.promotion_name
                              ? `خصم العرض — ${selectedReceipt.original_receipt.sale.promotion_name}`
                              : 'خصم العرض'
                          }
                          value={money(
                            selectedReceipt.original_receipt.sale
                              .promotion_discount_value || 0,
                          )}
                        />
                      )}

                      {Number(
                        selectedReceipt.original_receipt.sale
                          .loyalty_discount_value || 0,
                      ) > 0 && (
                        <SummaryLine
                          label="خصم النقاط"
                          value={money(
                            selectedReceipt.original_receipt.sale
                              .loyalty_discount_value || 0,
                          )}
                        />
                      )}

                      <SummaryLine
                        label="الإجمالي الأصلي"
                        value={money(
                          selectedReceipt.original_receipt.sale.grand_total,
                        )}
                        strong
                      />
                    </div>
                  </div>
                </details>
              )}

            {selectedReturnHistory.length > 0 && (
              <div
                style={{
                  marginTop: '18px',
                  padding: '14px',
                  borderRadius: '14px',
                  background: 'rgba(249,115,22,0.10)',
                  border: '1px solid rgba(249,115,22,0.25)',
                  display: 'grid',
                  gap: '12px',
                }}
              >
                <div
                  className="theme-warning-panel"
                  style={{ color: '#fed7aa', fontWeight: 900 }}
                >
                  سجل المرتجعات على هذه الفاتورة
                </div>

                {selectedReturnHistory.map((ret) => (
                  <div
                    key={ret.id}
                    style={{
                      padding: '12px',
                      borderRadius: '12px',
                      background: 'rgba(255,255,255,0.04)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      display: 'grid',
                      gap: '8px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: '12px',
                        flexWrap: 'wrap',
                        color: '#fff',
                        fontWeight: 800,
                      }}
                    >
                      <span>مرتجع #{ret.id}</span>
                      <span>{formatDate(ret.created_at)}</span>
                      <span>{money(ret.grand_total)}</span>
                    </div>

                    <div style={{ color: '#94a3b8', fontWeight: 700 }}>
                      السبب: {ret.return_reason || '—'} | المستخدم:{' '}
                      {ret.cashier_name || '—'}
                    </div>

                    {Number(ret.transfer_fee?.amount || 0) > 0 && (
                      <div style={{ color: '#fbbf24', fontWeight: 700 }}>
                        رسوم التحويل: {money(ret.transfer_fee.amount)}
                      </div>
                    )}

                    <div style={{ display: 'grid', gap: '6px' }}>
                      {(ret.items || []).map((item: any) => (
                        <div
                          key={item.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            gap: '10px',
                            color: '#e5e7eb',
                            fontSize: '13px',
                          }}
                        >
                          <span>
                            {item.current_product_name ?? item.product_name}{' '}
                            {item.current_size ?? item.size ?? ''}{' '}
                            {item.current_color ?? item.color ?? ''}
                            {((item.current_product_name &&
                              item.current_product_name !==
                                item.product_name) ||
                              (item.current_size != null &&
                                item.current_size !== item.size) ||
                              (item.current_color != null &&
                                item.current_color !== item.color)) && (
                              <small
                                style={{
                                  display: 'block',
                                  color: '#94a3b8',
                                  fontSize: '11px',
                                  marginTop: '3px',
                                }}
                              >
                                وقت المرتجع: {item.product_name}{' '}
                                {item.size || ''} {item.color || ''}
                              </small>
                            )}
                          </span>

                          <strong>
                            كمية: {Number(item.quantity || 0)} |{' '}
                            {money(item.line_total)}
                          </strong>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div
              style={{
                display: 'grid',
                gap: '8px',
                marginTop: '18px',
                maxWidth: '360px',
                marginRight: 'auto',
              }}
            >
              <SummaryLine
                label={
                  Number(selectedReceipt.sale.product_discount_value || 0) > 0
                    ? 'الإجمالي قبل خصم المنتج'
                    : 'الإجمالي قبل الخصم الحالي'
                }
                value={money(
                  Number(selectedReceipt.sale.product_discount_value || 0) > 0
                    ? (selectedReceipt.sale.list_sub_total ??
                        selectedReceipt.financials?.original_list_sub_total ??
                        selectedReceipt.sale.sub_total)
                    : (selectedReceipt.financials?.current_sub_total ??
                        selectedReceipt.sale.sub_total),
                )}
              />

              {Number(selectedReceipt.sale.product_discount_value || 0) > 0 && (
                <>
                  <SummaryLine
                    label="خصم المنتج"
                    value={money(selectedReceipt.sale.product_discount_value)}
                  />

                  <SummaryLine
                    label="بعد خصم المنتج"
                    value={money(
                      selectedReceipt.financials?.current_sub_total ??
                        selectedReceipt.sale.sub_total,
                    )}
                  />
                </>
              )}

              {Number(
                selectedReceipt.financials?.current_normal_discount_value ??
                  selectedReceipt.sale.discount_value ??
                  0,
              ) > 0 && (
                <SummaryLine
                  label="خصم عادي"
                  value={money(
                    selectedReceipt.financials?.current_normal_discount_value ??
                      selectedReceipt.sale.discount_value ??
                      0,
                  )}
                />
              )}

              {Number(
                selectedReceipt.financials?.current_promotion_discount_value ??
                  selectedReceipt.sale.promotion_discount_value ??
                  0,
              ) > 0 && (
                <SummaryLine
                  label={
                    selectedReceipt.sale.promotion_name
                      ? `خصم العرض — ${selectedReceipt.sale.promotion_name}`
                      : 'خصم العرض'
                  }
                  value={money(
                    selectedReceipt.financials
                      ?.current_promotion_discount_value ??
                      selectedReceipt.sale.promotion_discount_value ??
                      0,
                  )}
                />
              )}

              {Number(
                selectedReceipt.financials?.current_loyalty_discount_value ??
                  selectedReceipt.sale.loyalty_discount_value ??
                  0,
              ) > 0 && (
                <SummaryLine
                  label="خصم النقاط"
                  value={money(
                    selectedReceipt.financials
                      ?.current_loyalty_discount_value ??
                      selectedReceipt.sale.loyalty_discount_value ??
                      0,
                  )}
                />
              )}

              {Number(
                selectedReceipt.financials?.current_exchange_discount_value ??
                  0,
              ) > 0 && (
                <SummaryLine
                  label="خصم الاستبدال"
                  value={money(
                    selectedReceipt.financials
                      ?.current_exchange_discount_value ?? 0,
                  )}
                />
              )}

              <SummaryLine
                label="الإجمالي الحالي قبل المرتجعات"
                value={money(
                  selectedReceipt.financials?.current_grand_total ??
                    selectedReceipt.sale.grand_total,
                )}
                strong
              />

              {Number(selectedReceipt.financials?.total_return_value || 0) >
                0 && (
                <SummaryLine
                  label="إجمالي المرتجعات"
                  value={money(
                    selectedReceipt.financials?.total_return_value || 0,
                  )}
                />
              )}

              <SummaryLine
                label="الصافي الحالي"
                value={money(
                  selectedReceipt.financials?.net_grand_total ??
                    selectedReceipt.sale.grand_total,
                )}
                strong
              />
              {Number(selectedReceipt.sale.loyalty_points_earned || 0) > 0 && (
                <SummaryLine
                  label="النقاط المكتسبة"
                  value={`${selectedReceipt.sale.loyalty_points_earned}`}
                />
              )}

              {Number(selectedReceipt.sale.loyalty_points_redeemed || 0) >
                0 && (
                <SummaryLine
                  label="النقاط المستخدمة"
                  value={`${selectedReceipt.sale.loyalty_points_redeemed}`}
                />
              )}
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-start',
                flexWrap: 'wrap',
                gap: '10px',
                marginTop: '22px',
              }}
            >
              <button
                type="button"
                onClick={() =>
                  void printReceipt(selectedReceipt, selectedReturnHistory)
                }
                disabled={printingSaleId !== null}
                style={{
                  ...primaryButtonStyle,
                  opacity: printingSaleId !== null ? 0.6 : 1,
                }}
              >
                {printingSaleId !== null
                  ? 'جاري الطباعة...'
                  : `طباعة الفاتورة (${getPrintCount(
                      Number(selectedReceipt.sale.id),
                    )})`}
              </button>

              <button
                type="button"
                onClick={() =>
                  openReceiptHistory('sale', Number(selectedReceipt.sale.id))
                }
                style={{
                  ...secondaryButtonStyle,
                  borderColor: 'rgba(96,165,250,0.35)',
                  color: '#93c5fd',
                }}
              >
                سجل الطباعة ({getPrintCount(Number(selectedReceipt.sale.id))})
              </button>

              <button
                type="button"
                onClick={() => setSelectedReceipt(null)}
                style={secondaryButtonStyle}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {auditSaleId !== null && (
        <div
          className="theme-modal-overlay invoice-dialog-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.68)',
            zIndex: 100001,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
        >
          <div
            className="theme-modal-card invoice-dialog invoice-audit-history"
            style={{
              width: 'min(1000px, calc(100vw - 48px))',
              maxHeight: '90vh',
              overflowY: 'auto',
              overflowX: 'hidden',
              boxSizing: 'border-box',
              maxWidth: 'calc(100vw - 40px)',
              borderRadius: '18px',
              border: '1px solid rgba(255,255,255,0.10)',
              background: '#111827',
              padding: '22px',
              direction: 'rtl',
              boxShadow: '0 24px 70px rgba(0,0,0,0.55)',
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
                <h3 style={{ margin: '0 0 5px' }}>
                  سجل مراجعة الفاتورة #{auditSaleId}
                </h3>

                <div
                  style={{
                    color: '#94a3b8',
                    fontSize: '13px',
                    fontWeight: 700,
                    minWidth: 0,
                    overflowWrap: 'anywhere',
                  }}
                >
                  كل إنشاء أو تعديل أو إلغاء تم على الفاتورة
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setAuditSaleId(null);
                  setAuditRows([]);
                }}
                style={closeButtonStyle}
              >
                ×
              </button>
            </div>

            {auditLoading ? (
              <div
                style={{
                  padding: '30px',
                  textAlign: 'center',
                  color: '#94a3b8',
                }}
              >
                جاري تحميل السجل...
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gap: '12px',
                }}
              >
                {auditRows.map((item) => {
                  const details = item.details || {};

                  const beforeSale = details.before?.sale || null;

                  const afterSale = details.after?.sale || null;

                  const actionLabel =
                    item.action === 'sale_created'
                      ? 'إنشاء الفاتورة'
                      : item.action === 'sale_updated'
                        ? 'تعديل الفاتورة'
                        : item.action === 'sale_cancelled'
                          ? 'إلغاء الفاتورة'
                          : item.action === 'sale_credit_limit_overridden'
                            ? 'تجاوز الحد الائتماني'
                            : item.action === 'sale_discount_limit_overridden'
                              ? 'تجاوز حد خصم الكاشير'
                              : item.action;

                  return (
                    <div
                      key={item.id}
                      style={{
                        padding: '14px',
                        borderRadius: '14px',
                        border: '1px solid rgba(255,255,255,0.08)',
                        background: 'rgba(255,255,255,0.035)',
                        display: 'grid',
                        gap: '10px',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: '12px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <strong
                          style={{
                            color:
                              item.action === 'sale_cancelled'
                                ? '#fca5a5'
                                : item.action === 'sale_updated'
                                  ? '#93c5fd'
                                  : '#86efac',
                          }}
                        >
                          {actionLabel}
                        </strong>

                        <span
                          style={{
                            color: '#94a3b8',
                            fontSize: '12px',
                          }}
                        >
                          {formatDate(item.created_at)}
                        </span>
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          gap: '14px',
                          flexWrap: 'wrap',
                          color: '#cbd5e1',
                          fontSize: '13px',
                        }}
                      >
                        <span>
                          بواسطة: <strong>{item.user_name || '—'}</strong>
                        </span>

                        {item.approved_by_name && (
                          <span>
                            موافقة المدير:{' '}
                            <strong>{item.approved_by_name}</strong>
                          </span>
                        )}
                      </div>

                      {details.reason && (
                        <div
                          style={{
                            padding: '9px 11px',
                            borderRadius: '10px',
                            background: 'rgba(245,158,11,0.08)',
                            color: '#fde68a',
                          }}
                        >
                          <strong>سبب التعديل: </strong>
                          <span
                            style={{
                              overflowWrap: 'anywhere',
                              wordBreak: 'break-word',
                              whiteSpace: 'pre-wrap',
                            }}
                          >
                            {details.reason}
                          </span>
                        </div>
                      )}

                      {item.action === 'sale_created' && (
                        <div
                          style={{
                            color: '#cbd5e1',
                            lineHeight: 1.8,
                          }}
                        >
                          الإجمالي: {money(details.grand_total || 0)}
                          {' • '}
                          المدفوع: {money(details.paid || 0)}
                          {' • '}
                          الشفت: #{details.shift_id || '—'}
                        </div>
                      )}

                      {item.action === 'sale_updated' &&
                        beforeSale &&
                        afterSale && (
                          <SaleAuditChanges
                            before={details.before}
                            after={details.after}
                          />
                        )}

                      {item.action === 'sale_cancelled' && (
                        <div
                          style={{
                            color: '#cbd5e1',
                            lineHeight: 1.8,
                          }}
                        >
                          المبلغ المردود: {money(details.refunded_amount || 0)}
                          {' • '}
                          المديونية الملغاة: {money(details.removed_debt || 0)}
                          {Number(details.transfer_fee || 0) > 0 && (
                            <>
                              {' • '}
                              رسوم التحويل: {money(details.transfer_fee)}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                {auditRows.length === 0 && (
                  <div
                    style={{
                      padding: '28px',
                      textAlign: 'center',
                      color: '#94a3b8',
                    }}
                  >
                    لا توجد عمليات مراجعة مسجلة لهذه الفاتورة
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {returnReceipt && (
        <div
          className="theme-modal-overlay invoice-dialog-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.60)',
            zIndex: 100000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
        >
          <div
            className="theme-modal-card invoice-dialog invoice-return-dialog"
            style={{
              width: 'min(1120px, calc(100vw - 48px))',
              maxWidth: 'calc(100vw - 48px)',
              maxHeight: '92vh',
              overflowY: 'auto',
              overflowX: 'hidden',
              boxSizing: 'border-box',
              borderRadius: '18px',
              border: '1px solid rgba(255,255,255,0.10)',
              background: '#111827',
              padding: '22px',
              direction: 'rtl',
              boxShadow: '0 24px 70px rgba(0,0,0,0.55)',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '14px',
                alignItems: 'center',
                marginBottom: '18px',
              }}
            >
              <div>
                <h3 style={{ margin: '0 0 6px' }}>
                  مرتجع فاتورة #{returnReceipt.sale.id}
                </h3>
                <div style={{ color: '#94a3b8', fontWeight: 700 }}>
                  العميل: {returnReceipt.sale.customer_name || 'عميل نقدي'}
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setReturnReceipt(null);
                  setReturnItems([]);
                  setReturnReason('');
                  setSelectedReceipt(null);
                  setSelectedReturnHistory([]);
                }}
                style={closeButtonStyle}
              >
                ×
              </button>
            </div>

            <div
              className="theme-warning-panel"
              style={{
                padding: '14px',
                borderRadius: '14px',
                background: 'rgba(249,115,22,0.10)',
                border: '1px solid rgba(249,115,22,0.25)',
                color: '#fed7aa',
                fontWeight: 700,
                marginBottom: '16px',
              }}
            >
              الأصناف العادية يمكن تحديد كمية المرتجع منها. أما عرض اشتري وخد
              فيظهر كحزمة واحدة ويجب إرجاع العرض كاملًا. بعد أي استبدال تظهر هنا
              الأصناف والأسعار الحالية للعرض وليست الأصناف القديمة.
            </div>

            <table
              className="invoice-return-table"
              style={{ width: '100%', borderCollapse: 'collapse' }}
            >
              <thead>
                <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                  <th style={thStyle}>الصنف</th>
                  <th style={thStyle}>المقاس</th>
                  <th style={thStyle}>اللون</th>
                  <th style={thStyle}>المباع</th>
                  <th style={thStyle}>اترجع</th>
                  <th style={thStyle}>المتاح</th>
                  <th style={thStyle}>كمية المرتجع</th>
                  <th style={thStyle}>قيمة المرتجع</th>
                </tr>
              </thead>

              <tbody>
                {returnItems.map((item) => (
                  <tr
                    key={`${item.sale_item_id}:${item.variant_id}`}
                    style={{
                      borderTop: '1px solid rgba(255,255,255,0.06)',
                    }}
                  >
                    <td style={tdStyle}>
                      {item.is_promotion_bundle ? (
                        <div
                          style={{
                            display: 'grid',
                            gap: '8px',
                            minWidth: 0,
                          }}
                        >
                          <strong
                            style={{
                              color: '#93c5fd',
                            }}
                          >
                            {item.product_name} —{' '}
                            {item.bundle_units?.length || 0} قطع
                          </strong>

                          {(item.bundle_units || []).map((unit) => (
                            <div
                              key={unit.id}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: '10px',
                                padding: '6px 8px',
                                borderRadius: '8px',
                                background: 'rgba(255,255,255,0.04)',
                                fontSize: '12px',
                              }}
                            >
                              <span>
                                {unit.current_product_name}

                                {' — '}

                                {unit.current_size || '—'}

                                {' / '}

                                {unit.current_color || '—'}
                              </span>

                              <strong
                                style={{
                                  color:
                                    Number(unit.current_is_gift) === 1
                                      ? '#6ee7b7'
                                      : '#fff',
                                }}
                              >
                                {money(unit.current_unit_price)}

                                {Number(unit.current_is_gift) === 1
                                  ? ' — هدية'
                                  : ''}
                              </strong>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <>
                          {item.product_name}

                          {item.promotion_discount_value >=
                          roundMoney(item.unit_price * item.sold_quantity) -
                            0.01
                            ? ' — مجاني بالعرض'
                            : ''}
                        </>
                      )}
                    </td>

                    <td style={tdStyle}>
                      {item.is_promotion_bundle ? '—' : item.size || '—'}
                    </td>

                    <td style={tdStyle}>
                      {item.is_promotion_bundle ? '—' : item.color || '—'}
                    </td>

                    <td style={tdStyle}>
                      {item.is_promotion_bundle
                        ? `${item.bundle_units?.length || 0} قطعة`
                        : item.sold_quantity}
                    </td>

                    <td style={tdStyle}>
                      {item.is_promotion_bundle
                        ? item.returned_quantity > 0
                          ? 'تم إرجاع العرض'
                          : '—'
                        : item.returned_quantity}
                    </td>

                    <td style={tdStyle}>
                      {item.is_promotion_bundle
                        ? item.returnable_quantity > 0
                          ? 'العرض كامل'
                          : '0'
                        : item.returnable_quantity}
                    </td>

                    <td style={tdStyle}>
                      {item.is_promotion_bundle ? (
                        <button
                          type="button"
                          disabled={item.returnable_quantity <= 0}
                          onClick={() =>
                            updateReturnQty(
                              item.sale_item_id,
                              item.variant_id,
                              item.return_quantity > 0 ? 0 : 1,
                            )
                          }
                          style={{
                            ...smallButtonStyle,

                            borderColor:
                              item.return_quantity > 0 ? '#ef4444' : '#f97316',

                            color:
                              item.return_quantity > 0 ? '#fca5a5' : '#fdba74',

                            background:
                              item.return_quantity > 0
                                ? 'rgba(239,68,68,0.10)'
                                : 'rgba(249,115,22,0.10)',

                            opacity: item.returnable_quantity <= 0 ? 0.45 : 1,

                            cursor:
                              item.returnable_quantity <= 0
                                ? 'not-allowed'
                                : 'pointer',
                          }}
                        >
                          {item.return_quantity > 0
                            ? 'إلغاء اختيار العرض'
                            : 'إرجاع العرض كاملًا'}
                        </button>
                      ) : (
                        <input
                          type="number"
                          min={0}
                          max={item.returnable_quantity}
                          disabled={item.returnable_quantity <= 0}
                          value={item.return_quantity}
                          onChange={(e) =>
                            updateReturnQty(
                              item.sale_item_id,
                              item.variant_id,
                              Number(e.target.value),
                            )
                          }
                          style={{
                            ...inputStyle,
                            width: '110px',
                            textAlign: 'center',
                            opacity: item.returnable_quantity <= 0 ? 0.5 : 1,
                          }}
                        />
                      )}
                    </td>

                    <td style={tdStyle}>
                      {item.is_promotion_bundle ? (
                        <div
                          style={{
                            display: 'grid',
                            gap: '3px',
                          }}
                        >
                          <strong
                            style={{
                              color: '#6ee7b7',
                            }}
                          >
                            {money(
                              item.return_quantity *
                                Math.max(
                                  0,
                                  item.unit_price -
                                    item.promotion_discount_value,
                                ),
                            )}
                          </strong>

                          {item.return_quantity > 0 &&
                            item.promotion_discount_value > 0 && (
                              <span
                                style={{
                                  color: '#94a3b8',
                                  fontSize: '11px',
                                }}
                              >
                                قبل العرض: {money(item.unit_price)} / هدية:{' '}
                                {money(item.promotion_discount_value)}
                              </span>
                            )}
                        </div>
                      ) : (
                        money(item.return_quantity * item.unit_price)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div style={{ display: 'grid', gap: '10px', marginTop: '18px' }}>
              <label style={{ color: '#cbd5e1', fontWeight: 800 }}>
                سبب المرتجع
              </label>

              <input
                placeholder="مثال: مقاس غير مناسب / عيب في المنتج"
                value={returnReason}
                onChange={(e) => setReturnReason(e.target.value)}
                style={inputStyle}
              />
            </div>

            <div style={{ display: 'grid', gap: '8px' }}>
              <label style={{ color: '#cbd5e1', fontWeight: 800 }}>
                رد الفلوس من حساب
              </label>
              <select
                value={returnRefundAccount}
                onChange={(e) => {
                  setReturnRefundAccount(e.target.value);
                  setReturnFee('');
                }}
                style={inputStyle}
              >
                <option value="">اختر حساب رد المرتجع</option>
                {configuredPaymentOptions(
                  isAdmin ? ADMIN_CASH_ACCOUNT_OPTIONS : CASH_ACCOUNT_OPTIONS,
                  paymentMethodSettings,
                  { retain: [returnRefundAccount] },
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

            <div style={{ marginTop: '12px' }}>
              <CustomerRefundFeeField
                payments={[
                  { method: returnRefundAccount, amount: returnCashRefund },
                ]}
                value={returnFee}
                onChange={setReturnFee}
                settings={paymentMethodSettings}
                allowManual={isAdmin}
                inputStyle={inputStyle}
                disabled={savingReturn}
              />
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '14px',
                marginTop: '22px',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'grid', gap: '6px' }}>
                <div>
                  إجمالي الأصناف قبل الخصومات: {money(returnListGrossTotal)}
                </div>

                {returnProductDiscountShare > 0 && (
                  <div style={{ color: '#86efac' }}>
                    خصم المنتج: {money(returnProductDiscountShare)}
                  </div>
                )}

                {(returnPromotionDiscountShare > 0 ||
                  returnDiscountShare > 0 ||
                  returnLoyaltyDiscountShare > 0) && (
                  <div style={{ color: '#fbbf24' }}>
                    {returnPromotionDiscountShare > 0 && (
                      <div>
                        خصم العرض: {money(returnPromotionDiscountShare)}
                      </div>
                    )}

                    {returnDiscountShare > 0 && (
                      <div>الخصم العادي: {money(returnDiscountShare)}</div>
                    )}

                    {returnLoyaltyDiscountShare > 0 && (
                      <div>خصم النقاط: {money(returnLoyaltyDiscountShare)}</div>
                    )}
                  </div>
                )}

                <strong>صافي المرتجع: {money(returnTotal)}</strong>

                {returnDebtReduction > 0 && (
                  <div style={{ color: '#93c5fd' }}>
                    يخصم من مديونية العميل: {money(returnDebtReduction)}
                  </div>
                )}

                {returnCashRefund > 0 && (
                  <div style={{ color: '#fca5a5' }}>
                    سيتم رد فلوس من الحساب المالي: {money(returnCashRefund)}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', gap: '10px' }}>
                <button
                  type="button"
                  onClick={submitReturn}
                  disabled={savingReturn || !hasReturnSelection}
                  style={{
                    ...primaryButtonStyle,
                    opacity: savingReturn || !hasReturnSelection ? 0.6 : 1,
                    cursor:
                      savingReturn || !hasReturnSelection
                        ? 'not-allowed'
                        : 'pointer',
                  }}
                >
                  {savingReturn ? 'جاري الحفظ...' : 'حفظ المرتجع'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setReturnReceipt(null);
                    setReturnItems([]);
                    setReturnReason('');
                  }}
                  style={secondaryButtonStyle}
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <SaleReturnEditModal
        target={editReturnTarget}
        isAdmin={isAdmin}
        onClose={() => setEditReturnTarget(null)}
        onSaved={(code) => {
          setEditReturnTarget(null);
          setMessage('تم تعديل المرتجع: ' + code);
          setSelectedReceipt(null);
          setSelectedReturnHistory([]);
          void Promise.all([
            loadInvoices(salesPage),
            loadReturns(returnsPage),
            loadExchanges(exchangesPage),
          ]);
        }}
      />

      <SaleExchangeEditModal
        target={editExchangeTarget}
        isAdmin={isAdmin}
        onClose={() => setEditExchangeTarget(null)}
        onSaved={(code) => {
          setEditExchangeTarget(null);
          setMessage('تم تعديل الاستبدال: ' + code);
          setSelectedExchange(null);
          setSelectedReceipt(null);
          setSelectedReturnHistory([]);
          void Promise.all([
            loadInvoices(salesPage),
            loadReturns(returnsPage),
            loadExchanges(exchangesPage),
          ]);
        }}
      />

      <SaleExchangeModal
        saleId={exchangeSaleId}
        userId={user?.id ?? null}
        isAdmin={isAdmin}
        onClose={() => setExchangeSaleId(null)}
        onSuccess={(successMessage) => {
          setMessage(successMessage);

          setExchangeSaleId(null);

          setSelectedReceipt(null);
          setSelectedReturnHistory([]);

          void Promise.all([
            loadInvoices(salesPage),

            loadExchanges(exchangesPage),
          ]);
        }}
      />

      <FinancialCancelModal
        open={Boolean(cancelSaleTarget)}
        title="إلغاء فاتورة بيع"
        description={
          cancelSaleTarget
            ? `فاتورة #${cancelSaleTarget.id} — ${money(cancelSaleTarget.grand_total)}`
            : ''
        }
        requireUsername={
          !isAdmin && Boolean(cancelSaleTarget?.requires_admin_password)
        }
        requirePassword={
          Boolean(cancelSaleTarget?.requires_admin_password) ||
          (isAdmin && Boolean(cancelSaleRefundAccount))
        }
        reason={cancelSaleReason}
        username={cancelSaleAdminUsername}
        password={cancelSalePassword}
        loading={cancellingSale}
        onReasonChange={setCancelSaleReason}
        onUsernameChange={setCancelSaleAdminUsername}
        onPasswordChange={setCancelSalePassword}
        onClose={() => {
          if (cancellingSale) return;

          setCancelSaleTarget(null);
          setCancelSaleReason('');
          setCancelSalePassword('');
          setCancelSaleAdminUsername('');
        }}
        onConfirm={() => void confirmCancelSale()}
      >
        {isAdmin &&
          cancelSaleTarget &&
          Number(cancelSaleTarget.paid || 0) > 0 && (
            <div style={{ display: 'grid', gap: '8px' }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  color: '#cbd5e1',
                  fontWeight: 800,
                }}
              >
                <span>
                  {
                    '\u0627\u0644\u0645\u0628\u0644\u063a \u0627\u0644\u0645\u0637\u0644\u0648\u0628 \u0631\u062f\u0647'
                  }
                </span>

                <span>{money(cancelSaleTarget.paid)}</span>
              </div>

              <label
                htmlFor="sale-cancel-refund-account"
                style={{
                  color: '#cbd5e1',
                  fontWeight: 800,
                }}
              >
                {
                  '\u062d\u0633\u0627\u0628 \u0631\u062f \u0627\u0644\u0645\u0628\u0644\u063a'
                }
              </label>

              <select
                id="sale-cancel-refund-account"
                value={cancelSaleRefundAccount}
                disabled={cancellingSale}
                onChange={(event) => {
                  setCancelSaleRefundAccount(event.target.value);
                }}
                style={inputStyle}
              >
                <option value="">
                  {
                    '\u062d\u0633\u0627\u0628\u0627\u062a \u0627\u0644\u062f\u0641\u0639 \u0627\u0644\u0623\u0635\u0644\u064a\u0629'
                  }
                </option>

                {configuredPaymentOptions(
                  ADMIN_CASH_ACCOUNT_OPTIONS,
                  paymentMethodSettings,
                  { retain: [cancelSaleRefundAccount] },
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

              {cancelSaleRefundAccount && (
                <div
                  style={{
                    color: '#fbbf24',
                    fontSize: '12px',
                    lineHeight: 1.8,
                  }}
                >
                  {
                    '\u0633\u064a\u062a\u0645 \u0631\u062f \u0643\u0627\u0645\u0644 \u0627\u0644\u0645\u0628\u0644\u063a \u0627\u0644\u0645\u062f\u0641\u0648\u0639 \u0645\u0646 \u0627\u0644\u062d\u0633\u0627\u0628 \u0627\u0644\u0645\u062e\u062a\u0627\u0631'
                  }
                </div>
              )}
            </div>
          )}

        {cancelSaleTarget && (
          <CustomerRefundFeeField
            payments={
              cancelSaleRefundAccount
                ? [
                    {
                      method: cancelSaleRefundAccount,
                      amount: Number(cancelSaleTarget.paid || 0),
                    },
                  ]
                : cancelSalePayments
            }
            value={cancelSaleFee}
            onChange={setCancelSaleFee}
            settings={paymentMethodSettings}
            allowManual={false}
            inputStyle={inputStyle}
            disabled={cancellingSale}
          />
        )}
      </FinancialCancelModal>

      <FinancialCancelModal
        open={Boolean(cancelReturnTarget)}
        title="إلغاء مرتجع بيع"
        description={
          cancelReturnTarget
            ? `${cancelReturnTarget.code} — ${money(cancelReturnTarget.refund_amount)}`
            : ''
        }
        requireUsername={
          !isAdmin && Boolean(cancelReturnTarget?.requires_admin_password)
        }
        requirePassword={Boolean(cancelReturnTarget?.requires_admin_password)}
        reason={cancelReturnReason}
        username={cancelReturnAdminUsername}
        password={cancelReturnPassword}
        loading={cancellingReturn}
        onReasonChange={setCancelReturnReason}
        onUsernameChange={setCancelReturnAdminUsername}
        onPasswordChange={setCancelReturnPassword}
        onClose={() => {
          if (cancellingReturn) return;

          setCancelReturnTarget(null);
          setCancelReturnReason('');
          setCancelReturnPassword('');
          setCancelReturnAdminUsername('');
        }}
        onConfirm={() => void confirmCancelReturn()}
      >
        <TransferFeeRefundQuestion
          fee={cancelReturnTarget?.transfer_fee}
          value={refundCancelFee}
          onChange={setRefundCancelFee}
          disabled={cancellingReturn}
        />
      </FinancialCancelModal>

      <FinancialCancelModal
        open={Boolean(cancelExchangeTarget)}
        title="إلغاء عملية استبدال"
        description={
          cancelExchangeTarget
            ? `${cancelExchangeTarget.code} — فاتورة #${cancelExchangeTarget.original_sale_id} — فرق ${money(cancelExchangeTarget.difference_amount)}`
            : ''
        }
        requireUsername={
          !isAdmin && Boolean(cancelExchangeTarget?.requires_admin_password)
        }
        requirePassword={Boolean(cancelExchangeTarget?.requires_admin_password)}
        reason={cancelExchangeReason}
        username={cancelExchangeAdminUsername}
        password={cancelExchangePassword}
        loading={cancellingExchange}
        onReasonChange={setCancelExchangeReason}
        onUsernameChange={setCancelExchangeAdminUsername}
        onPasswordChange={setCancelExchangePassword}
        onClose={() => {
          if (cancellingExchange) {
            return;
          }

          setCancelExchangeTarget(null);

          setCancelExchangeReason('');

          setCancelExchangePassword('');

          setCancelExchangeAdminUsername('');
        }}
        onConfirm={() => void confirmCancelExchange()}
      >
        <TransferFeeRefundQuestion
          fee={cancelExchangeTarget?.transfer_fee}
          value={refundCancelFee}
          onChange={setRefundCancelFee}
          disabled={cancellingExchange}
        />

        {cancelExchangeTarget && (
          <CustomerRefundFeeField
            payments={[
              {
                method: cancelExchangeTarget.payment_method,
                amount: Number(cancelExchangeTarget.cash_collection_amount),
              },
            ]}
            value={cancelExchangeFee}
            onChange={setCancelExchangeFee}
            settings={paymentMethodSettings}
            allowManual={false}
            inputStyle={inputStyle}
            disabled={cancellingExchange}
          />
        )}
      </FinancialCancelModal>
    </div>
  );
}

function PaginationBar({
  page,
  totalPages,
  totalItems,
  pageSize,
  loading,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  loading?: boolean;
  onPageChange: (page: number) => void;
}) {
  if (totalItems <= 0) {
    return null;
  }

  const safePage = Math.min(Math.max(page, 1), Math.max(totalPages, 1));

  const startItem = (safePage - 1) * pageSize + 1;

  const endItem = Math.min(safePage * pageSize, totalItems);

  const buttonStyle = (disabled: boolean): React.CSSProperties => ({
    ...smallButtonStyle,
    opacity: disabled ? 0.45 : 1,
    cursor: disabled ? 'not-allowed' : 'pointer',
  });

  return (
    <div
      onClickCapture={scrollPaginationToTableTop}
      style={{
        display: 'grid',
        justifyItems: 'center',
        gap: '8px',
        direction: 'rtl',
        marginTop: '12px',
        paddingTop: '12px',
        borderTop: '1px solid rgba(255,255,255,0.10)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          gap: '8px',
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          disabled={loading || safePage <= 1}
          onClick={() => onPageChange(1)}
          style={buttonStyle(Boolean(loading || safePage <= 1))}
        >
          الأولى
        </button>

        <button
          type="button"
          disabled={loading || safePage <= 1}
          onClick={() => onPageChange(Math.max(1, safePage - 1))}
          style={buttonStyle(Boolean(loading || safePage <= 1))}
        >
          السابق
        </button>

        <strong
          style={{
            color: '#fff',
            minWidth: '110px',
            textAlign: 'center',
            fontSize: '14px',
          }}
        >
          صفحة {safePage} من {totalPages}
        </strong>

        <button
          type="button"
          disabled={loading || safePage >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
          style={buttonStyle(Boolean(loading || safePage >= totalPages))}
        >
          التالي
        </button>

        <button
          type="button"
          disabled={loading || safePage >= totalPages}
          onClick={() => onPageChange(totalPages)}
          style={buttonStyle(Boolean(loading || safePage >= totalPages))}
        >
          الأخيرة
        </button>
      </div>

      <div
        style={{
          color: '#94a3b8',
          fontWeight: 800,
          fontSize: '12px',
          textAlign: 'center',
        }}
      >
        عرض {startItem} - {endItem} من {totalItems}
      </div>
    </div>
  );
}

function SummaryLine({
  label,
  value,
  strong,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        color: strong ? '#fff' : '#cbd5e1',
        fontWeight: strong ? 900 : 700,
        borderTop: '1px solid rgba(255,255,255,0.06)',
        paddingTop: '8px',
      }}
    >
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

function money(value: unknown) {
  return formatMoney(value);
}

function formatDate(value?: string) {
  const timestamp = parseStoredUtcTimestamp(value);

  if (timestamp === null) {
    return '—';
  }

  const date = getStoreDateKey(timestamp).split('-').reverse().join('/');

  const time = getStoreTimeKey(timestamp);

  return date + ' ' + time.slice(0, 5);
}

function OperationTimeDetails({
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

function escapeHtml(value: unknown) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

const ENGINEER_FOOTER =
  'برمجة وتصميم: بشمهندس عبدالرحمن حازم - 01155559287/01068377869';

function getPaymentStatusLabel(status?: string | null) {
  if (status === 'paid') return 'مدفوعة';
  if (status === 'partial') return 'مدفوعة جزئيًا';
  if (status === 'unpaid') return 'غير مدفوعة';
  return status || '—';
}

function getReturnAmount(item: any) {
  return Number(item?.refund_amount ?? item?.grand_total ?? 0);
}

function getReceiptFinance(receipt: ReceiptData, returnHistory: any[] = []) {
  const sale = receipt.sale;

  const originalTotal = Number(sale.grand_total || 0);
  const totalReturns = returnHistory.reduce(
    (sum, item) => sum + getReturnAmount(item),
    0,
  );

  const netTotal = Math.max(0, originalTotal - totalReturns);
  const remainingAmount = Math.max(0, Number(sale.remaining_amount || 0));
  const netPaidAmount = Math.max(0, netTotal - remainingAmount);

  const totalReturnedQuantity = (receipt.items ?? []).reduce(
    (sum, item) => sum + Number(item.returned_quantity || 0),
    0,
  );

  return {
    originalTotal,
    totalReturns,
    netTotal,
    remainingAmount,
    netPaidAmount,
    totalReturnedQuantity,
    paymentStatus: getPaymentStatusLabel(sale.payment_status),
  };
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
  padding: '12px',
  fontWeight: 800,
  whiteSpace: 'nowrap',
};

const tdStyle: React.CSSProperties = {
  padding: '12px',
  color: '#e5e7eb',
  whiteSpace: 'nowrap',
};

const invoiceModalThStyle: React.CSSProperties = {
  ...thStyle,
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
};

const invoiceModalTdStyle: React.CSSProperties = {
  ...tdStyle,
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
  wordBreak: 'break-word',
  verticalAlign: 'top',
  lineHeight: 1.6,
};

const statCardStyle: React.CSSProperties = {
  display: 'grid',
  gap: '8px',
  padding: '14px',
  borderRadius: '14px',
  background: 'rgba(255,255,255,0.04)',
  border: '1px solid rgba(255,255,255,0.08)',
  color: '#94a3b8',
};

function tabButtonStyle(active: boolean): React.CSSProperties {
  return {
    border: active
      ? '1px solid rgba(96,165,250,0.55)'
      : '1px solid rgba(255,255,255,0.10)',
    minHeight: '44px',
    borderRadius: '14px',
    background: active
      ? 'linear-gradient(135deg, rgba(37,99,235,0.95), rgba(124,58,237,0.95))'
      : 'rgba(255,255,255,0.05)',
    color: '#fff',
    fontWeight: 900,
    padding: '0 18px',
    cursor: 'pointer',
    boxShadow: active ? '0 12px 26px rgba(37,99,235,0.22)' : 'none',
  };
}
