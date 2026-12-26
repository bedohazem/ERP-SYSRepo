import DiscountLimitApprovalModal, {
  type AdminCredentials,
} from '../../components/DiscountLimitApprovalModal';
import type {
  DiscountLimitExceededDetails,
  SalesDiscountLimit,
} from '../../../shared/sales-discount-limit';
import { useFinancialAccountOptions } from '../../utils/use-payment-method-settings';
import { isConfiguredPaymentMethodEnabled } from '../../../shared/payment-method-settings';
import { usePaymentMethodSettings } from '../../utils/use-payment-method-settings';
import { configuredPaymentOptions } from '../../../shared/payment-method-settings';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuthStore } from '../../store/auth.store';
import { getPaymentMethodLabel } from '../../utils/payment-method';
import {
  formatReceiptDate,
  printSaleReceiptHtml,
} from '../../utils/receiptPrint';
import { showReceiptPrintHistory } from '../../utils/receipt-print-history-dialog';
import { useReceiptPrintCounts } from '../../utils/receipt-print-counts';
import { roundMoney } from '../../../shared/money';
import {
  getUserScopedDraftKey,
  readUserScopedDraft,
  writeUserScopedDraft,
  SALES_DRAFT_STORAGE_BASE,
} from '../../utils/draft-storage';
import SelectedProductSummary from '../../components/SelectedProductSummary';

import { useCatalogVersion } from '../../utils/use-catalog-version';

type SaleVariant = {
  variant_id: number;
  product_id: number;
  product_name: string;
  category_id?: number | null;
  category_name?: string | null;
  barcode: string;
  size: string;
  color: string;
  sell_price: number;
  original_sell_price: number;
  discount_price?: number | null;
  buy_price: number;
  stock: number;
  min_stock: number;
  is_active: number;
};

type Category = {
  id: number;
  name: string;
  description?: string | null;
};

type CartItem = SaleVariant & {
  quantity: number;
  catalog_available?: boolean;
  catalog_current_price?: number;
  original_sale_item?: boolean;
};

type ActivePromotion = {
  id: number;
  name: string;

  type: 'percent' | 'fixed_per_item' | 'fixed_invoice' | 'buy_x_get_y';

  value: number;
  buy_qty?: number | null;

  free_qty?: number | null;
  scope_type: 'all' | 'category' | 'products';

  category_id?: number | null;

  product_ids?: number[];
  ends_at?: number | null;
};

type CustomerOption = {
  id: number;
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  notes?: string | null;
  points_balance: number;
  total_spent?: number;
  sales_count?: number;
  last_sale_at?: string | null;
  balance?: number;
  credit_limit?: number | null;
};

type SalespersonOption = {
  id: number;
  name: string;
  is_active: number;
};

type CreditLimitExceededDetails = {
  customer_id: number;

  credit_limit: number;

  current_debt: number;

  additional_debt: number;

  projected_debt: number;

  excess_amount: number;
};

type LoyaltySettings = {
  loyalty_enabled: boolean;
  loyalty_earn_amount: number;
  loyalty_earn_points: number;
  loyalty_point_value: number;
  loyalty_min_redeem_points: number;
};

type SaleReceipt = {
  sale: {
    id: number;
    user_id?: number | null;
    customer_name?: string | null;
    customer_phone?: string | null;
    cashier_name?: string | null;
    salesperson_id?: number | null;
    salesperson_name?: string | null;
    salesperson_user_id?: number | null;
    sub_total: number;
    list_sub_total?: number;
    product_discount_value?: number;
    discount_value?: number;
    promotion_id?: number | null;
    promotion_name?: string | null;
    promotion_discount_value?: number;
    grand_total: number;
    paid?: number;
    remaining_amount?: number;
    payment_status?: string;
    change_amount?: number;
    payment_method?: string | null;
    notes?: string | null;
    loyalty_points_earned?: number;
    loyalty_points_redeemed?: number;
    loyalty_discount_value?: number;
    business_date?: string | null;
    created_at?: string | null;
  };
  items: Array<{
    id: number;
    product_name: string;
    barcode?: string | null;
    size?: string | null;
    color?: string | null;
    quantity: number;
    unit_price: number;
    list_unit_price?: number;
    line_total: number;
  }>;
  payments?: Array<{
    id: number;
    sale_id: number;
    payment_method: string;
    amount: number;
  }>;
  loyalty: Array<{
    id: number;
    type: 'earn' | 'redeem' | 'adjust' | string;
    points: number;
    amount?: number;
    notes?: string | null;
    created_at?: string | null;
  }>;
};

type SaveSaleResult = {
  success?: boolean;
  message?: string;
  code?: 'CREDIT_LIMIT_EXCEEDED' | 'DISCOUNT_LIMIT_EXCEEDED';

  discount_limit?: DiscountLimitExceededDetails;

  credit?: CreditLimitExceededDetails;
  saleId?: number;

  loyalty_points_earned?: number;
  loyalty_points_redeemed?: number;
  loyalty_discount_value?: number;

  promotion_id?: number | null;
  promotion_name?: string | null;
  promotion_discount_value?: number;

  grand_total?: number;
  paid_amount?: number;
  remaining_amount?: number;
  payment_status?: string;

  shift_id?: number | null;

  edited?: boolean;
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

type InvoiceTab = {
  id: number;
  title: string;
  cart: CartItem[];
  barcodeDraft: string;
  productDraft: string;
  customer: CustomerOption | null;
  salesperson: SalespersonOption | null;
  loyaltyPointsDraft: string;
  paidDraft: string;
  paymentMethod: string;
  businessDateDraft: string;
  discountType: 'amount' | 'percent';
  discountDraft: string;
  notesDraft: string;
};

type HeldSaleListRow = {
  id: number;

  user_id: number;

  cashier_name: string;

  customer_id: number | null;

  customer_name?: string | null;

  customer_phone?: string | null;

  title: string;

  discount_type: 'amount' | 'percent';

  discount_value: number;

  notes?: string | null;

  created_at: string;

  updated_at: string;

  items_count: number;

  total_quantity: number;

  estimated_sub_total: number;
};

function getPromotionDiscountForCart(
  promotion: ActivePromotion | null,
  cart: CartItem[],
) {
  if (!promotion) {
    return 0;
  }

  const productIds = new Set((promotion.product_ids || []).map(Number));

  const eligibleItems = cart
    .map((item) => {
      let eligible = false;

      if (promotion.scope_type === 'all') {
        eligible = true;
      }

      if (promotion.scope_type === 'category') {
        eligible = Number(item.category_id) === Number(promotion.category_id);
      }

      if (promotion.scope_type === 'products') {
        eligible = productIds.has(Number(item.product_id));
      }

      if (!eligible) {
        return null;
      }

      const qty = Math.max(0, Number(item.quantity || 0));

      const unitPrice = Math.max(0, Number(item.sell_price || 0));

      return {
        qty,
        unitPrice,

        lineTotal: roundMoney(qty * unitPrice),
      };
    })
    .filter(Boolean) as Array<{
    qty: number;
    unitPrice: number;
    lineTotal: number;
  }>;

  if (eligibleItems.length === 0) {
    return 0;
  }

  const value = Math.max(0, Number(promotion.value || 0));

  if (promotion.type === 'buy_x_get_y') {
    const buyQty = Math.floor(Number(promotion.buy_qty || 0));

    const freeQty = Math.floor(Number(promotion.free_qty || 0));

    if (buyQty <= 0 || freeQty <= 0) {
      return 0;
    }

    const groupSize = buyQty + freeQty;

    const totalEligibleUnits = eligibleItems.reduce(
      (total, item) => total + Math.floor(item.qty),
      0,
    );

    let remainingFreeUnits =
      Math.floor(totalEligibleUnits / groupSize) * freeQty;

    const cheapestFirst = [...eligibleItems].sort(
      (a, b) => a.unitPrice - b.unitPrice,
    );

    let discount = 0;

    for (const item of cheapestFirst) {
      if (remainingFreeUnits <= 0) {
        break;
      }

      const freeFromItem = Math.min(
        remainingFreeUnits,

        Math.floor(item.qty),
      );

      discount += freeFromItem * item.unitPrice;

      remainingFreeUnits -= freeFromItem;
    }

    return roundMoney(discount);
  }

  if (promotion.type === 'percent') {
    const percent = Math.min(value, 100);

    return roundMoney(
      eligibleItems.reduce((total, item) => {
        const discount = Math.min(
          item.lineTotal,

          roundMoney(item.lineTotal * (percent / 100)),
        );

        return total + discount;
      }, 0),
    );
  }

  if (promotion.type === 'fixed_per_item') {
    return roundMoney(
      eligibleItems.reduce((total, item) => {
        const discountPerItem = Math.min(item.unitPrice, value);

        const discount = Math.min(
          item.lineTotal,

          roundMoney(discountPerItem * item.qty),
        );

        return total + discount;
      }, 0),
    );
  }

  const eligibleSubtotal = roundMoney(
    eligibleItems.reduce((total, item) => total + item.lineTotal, 0),
  );

  return roundMoney(Math.min(eligibleSubtotal, value));
}

function getPromotionsDiscountForCart(
  promotions: ActivePromotion[],
  cart: CartItem[],
) {
  return roundMoney(
    promotions.reduce(
      (total, promotion) =>
        total + getPromotionDiscountForCart(promotion, cart),

      0,
    ),
  );
}

type DropdownRect = {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
};

const defaultLoyaltySettings: LoyaltySettings = {
  loyalty_enabled: true,
  loyalty_earn_amount: 1000,
  loyalty_earn_points: 10,
  loyalty_point_value: 10,
  loyalty_min_redeem_points: 2,
};

const createInvoice = (id: number): InvoiceTab => ({
  id,
  title: `فاتورة ${id}`,
  cart: [],
  barcodeDraft: '',
  productDraft: '',
  customer: null,
  salesperson: null,
  loyaltyPointsDraft: '',
  paidDraft: '',
  paymentMethod: 'cash',
  businessDateDraft: '',
  discountType: 'amount',
  discountDraft: '',
  notesDraft: '',
});

function normalizeCustomer(customer: any): CustomerOption {
  return {
    id: Number(customer.id),
    name: String(customer.name ?? ''),
    phone: customer.phone ?? null,
    email: customer.email ?? null,
    address: customer.address ?? null,
    notes: customer.notes ?? null,
    points_balance: Number(customer.points_balance ?? 0),
    balance: Number(customer.balance ?? 0),

    credit_limit:
      customer.credit_limit == null ? null : Number(customer.credit_limit),
    total_spent: Number(customer.total_spent ?? 0),
    sales_count: Number(customer.sales_count ?? 0),
    last_sale_at: customer.last_sale_at ?? null,
  };
}

function normalizePositiveInt(value: string | number): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function normalizeInvoiceDraft(raw: any, fallbackId: number): InvoiceTab {
  const id = Number(raw?.id || fallbackId);
  const base = createInvoice(id);

  const cart = Array.isArray(raw?.cart)
    ? raw.cart
        .map((item: any) => ({
          variant_id: Number(item.variant_id),
          product_id: Number(item.product_id || 0),

          product_name: String(item.product_name || ''),

          category_id:
            item.category_id === null ||
            item.category_id === undefined ||
            item.category_id === ''
              ? null
              : Number(item.category_id),

          category_name:
            item.category_name === null || item.category_name === undefined
              ? null
              : String(item.category_name),

          barcode: String(item.barcode || ''),
          size: String(item.size || ''),
          color: String(item.color || ''),

          sell_price: Number(item.sell_price || 0),

          original_sell_price: Number(
            item.original_sell_price ?? item.sell_price ?? 0,
          ),

          discount_price:
            item.discount_price === null || item.discount_price === undefined
              ? null
              : Number(item.discount_price),

          buy_price: Number(item.buy_price || 0),
          stock: Number(item.stock || 0),
          min_stock: Number(item.min_stock || 0),
          is_active: Number(item.is_active ?? 1),
          quantity: Math.max(1, Number(item.quantity || 1)),
        }))
        .filter(
          (item: CartItem) =>
            Number.isFinite(item.variant_id) && item.variant_id > 0,
        )
    : [];

  const customer = raw?.customer?.id ? normalizeCustomer(raw.customer) : null;

  const salesperson: SalespersonOption | null = raw?.salesperson?.id
    ? {
        id: Number(raw.salesperson.id),

        name: String(raw.salesperson.name || ''),

        is_active: Number(raw.salesperson.is_active ?? 1),
      }
    : null;

  return {
    ...base,
    id,
    title: String(raw?.title || `فاتورة ${id}`),
    cart,
    barcodeDraft: String(raw?.barcodeDraft || ''),
    productDraft: String(raw?.productDraft || ''),
    customer,
    salesperson,
    loyaltyPointsDraft: '',
    paidDraft: '',
    paymentMethod: 'cash',
    businessDateDraft: '',
    discountType: raw?.discountType === 'percent' ? 'percent' : 'amount',

    discountDraft: String(raw?.discountDraft || ''),
    notesDraft: String(raw?.notesDraft || ''),
  };
}

function serializeInvoiceDraft(invoice: InvoiceTab): InvoiceTab {
  return {
    ...invoice,
    loyaltyPointsDraft: '',
    paidDraft: '',
    paymentMethod: 'cash',
    businessDateDraft: '',
    discountType: invoice.discountType,

    discountDraft: invoice.discountDraft,
    notesDraft: invoice.notesDraft,
  };
}

function money(value: number | string | null | undefined): string {
  return String(roundMoney(value));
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

function getEditablePaymentMethod(value?: string | null) {
  switch (value) {
    case 'store_cash':
      return 'cash';

    case 'fawry_machine':
      return 'card';

    case 'owner_vodafone':
      return 'wallet';

    case 'owner_bank':
      return 'bank_transfer';

    case 'store_safe':
      return 'store_safe';

    case 'owner_cash':
      return 'owner_cash';

    default:
      return value || 'cash';
  }
}

export default function SalesPage() {
  const {
    CUSTOMER_PAYMENT_METHOD_OPTIONS,
    ADMIN_CUSTOMER_PAYMENT_METHOD_OPTIONS,
  } = useFinancialAccountOptions();

  const paymentMethodSettings = usePaymentMethodSettings();
  const user = useAuthStore((s) => s.user);
  const salesDraftStorageKey = getUserScopedDraftKey(
    SALES_DRAFT_STORAGE_BASE,
    user?.id,
  );
  const navigate = useNavigate();

  const catalogVersion = useCatalogVersion();

  const [searchParams, setSearchParams] = useSearchParams();

  const requestedEditSaleId = Number(searchParams.get('edit') || 0);

  const [editingSaleId, setEditingSaleId] = useState<number | null>(null);

  const [editingSaleMethods, setEditingSaleMethods] = useState<string[]>([]);

  const [editLoading, setEditLoading] = useState(false);

  const [editReason, setEditReason] = useState('');

  const [editAdminPassword, setEditAdminPassword] = useState('');
  const [editAdminUsername, setEditAdminUsername] = useState('');
  const [receiptWasEdit, setReceiptWasEdit] = useState(false);

  function clearSalesDraftStorage() {
    /*
     * نمسح Legacy global key دائمًا.
     */
    localStorage.removeItem(SALES_DRAFT_STORAGE_BASE);

    if (salesDraftStorageKey) {
      localStorage.removeItem(salesDraftStorageKey);
    }
  }

  function clearInvoiceEditState() {
    setEditingSaleId(null);
    setEditReason('');
    setEditAdminPassword('');
    setEditAdminUsername('');
    setReceiptWasEdit(false);

    setSearchParams({}, { replace: true });
  }

  function closeCreditOverride() {
    if (saving) {
      return;
    }

    setCreditOverride(null);
    setDiscountApproved(false);

    setCreditOverrideAdminUsername('');

    setCreditOverrideAdminPassword('');
  }

  const [isCompact, setIsCompact] = useState(false);

  const [invoices, setInvoices] = useState<InvoiceTab[]>([createInvoice(1)]);
  const [activeInvoiceId, setActiveInvoiceId] = useState(1);
  const [nextInvoiceId, setNextInvoiceId] = useState(2);

  const [productResults, setProductResults] = useState<SaleVariant[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [saleCategoryFilter, setSaleCategoryFilter] = useState('all');
  const [saving, setSaving] = useState(false);
  const [openingCashDrawer, setOpeningCashDrawer] = useState(false);
  const [cashDrawerAutoOpen, setCashDrawerAutoOpen] = useState(true);
  const [barcodeMode, setBarcodeMode] = useState(true);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [discountLimit, setDiscountLimit] = useState<SalesDiscountLimit | null>(
    null,
  );
  const [discountOverride, setDiscountOverride] =
    useState<DiscountLimitExceededDetails | null>(null);
  const [discountOverrideError, setDiscountOverrideError] = useState('');
  // المدير وافق على الخصم، والحفظ وقف بعدها عند الحد الائتماني.
  const [discountApproved, setDiscountApproved] = useState(false);
  const [creditOverride, setCreditOverride] =
    useState<CreditLimitExceededDetails | null>(null);

  const [creditOverrideAdminUsername, setCreditOverrideAdminUsername] =
    useState('');

  const [creditOverrideAdminPassword, setCreditOverrideAdminPassword] =
    useState('');
  const [splitPaymentEnabled, setSplitPaymentEnabled] = useState(false);

  const [splitPaymentDrafts, setSplitPaymentDrafts] = useState<
    Record<string, string>
  >({});
  const [activePromotions, setActivePromotions] = useState<ActivePromotion[]>(
    [],
  );
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [salespeople, setSalespeople] = useState<SalespersonOption[]>([]);

  const [loadingSalespeople, setLoadingSalespeople] = useState(false);
  const [salespersonDropdownOpen, setSalespersonDropdownOpen] = useState(false);

  const [salespersonSearch, setSalespersonSearch] = useState('');
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [customerDropdownOpen, setCustomerDropdownOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');

  const [showAddCustomerModal, setShowAddCustomerModal] = useState(false);
  const [savingNewCustomer, setSavingNewCustomer] = useState(false);
  const [newCustomer, setNewCustomer] = useState({
    name: '',
    phone: '',
  });

  const [storeInfo, setStoreInfo] = useState({
    name: '',
    address: '',
    phone: '',
  });

  const [loyaltySettings, setLoyaltySettings] = useState<LoyaltySettings>(
    defaultLoyaltySettings,
  );

  const [pageMessage, setPageMessage] = useState<{
    type: 'error' | 'success';
    text: string;
  } | null>(null);

  const [receiptData, setReceiptData] = useState<SaleReceipt | null>(null);
  const receiptCounts = useReceiptPrintCounts(
    receiptData ? [{ kind: 'sale', id: Number(receiptData.sale.id) }] : [],
  );
  const receiptPrintCount = receiptData
    ? (receiptCounts['sale:' + Number(receiptData.sale.id)]?.successful ?? '…')
    : 0;
  const [printingReceipt, setPrintingReceipt] = useState(false);
  const [salesDraftHydrated, setSalesDraftHydrated] = useState(false);
  const [heldSales, setHeldSales] = useState<HeldSaleListRow[]>([]);

  const [loadingHeldSales, setLoadingHeldSales] = useState(false);

  const [showHeldSalesModal, setShowHeldSalesModal] = useState(false);

  const [showHoldSaleModal, setShowHoldSaleModal] = useState(false);

  const [holdTitleDraft, setHoldTitleDraft] = useState('');

  const [holdingSale, setHoldingSale] = useState(false);

  const [resumingHeldSaleId, setResumingHeldSaleId] = useState<number | null>(
    null,
  );

  const [deletingHeldSaleId, setDeletingHeldSaleId] = useState<number | null>(
    null,
  );

  const [pendingDeleteHeldSaleId, setPendingDeleteHeldSaleId] = useState<
    number | null
  >(null);

  const [pendingResumeHeldSaleId, setPendingResumeHeldSaleId] = useState<
    number | null
  >(null);

  const [dropdownRect, setDropdownRect] = useState<DropdownRect | null>(null);

  const barcodeInputRef = useRef<HTMLInputElement | null>(null);
  const productInputRef = useRef<HTMLInputElement | null>(null);
  const productSearchRequestIdRef = useRef(0);
  const customerSearchRequestIdRef = useRef(0);
  const latestSalesDraftRef = useRef<{
    invoices: InvoiceTab[];

    activeInvoiceId: number;

    nextInvoiceId: number;

    barcodeMode: boolean;

    editingSaleId: number | null;

    hydrated: boolean;

    storageKey: string | null;

    userId: unknown;
  } | null>(null);

  latestSalesDraftRef.current = {
    invoices,

    activeInvoiceId,

    nextInvoiceId,

    barcodeMode,

    editingSaleId,

    hydrated: salesDraftHydrated,

    storageKey: salesDraftStorageKey,

    userId: user?.id,
  };
  const firstQtyInputRef = useRef<HTMLInputElement | null>(null);
  const customerWrapperRef = useRef<HTMLDivElement | null>(null);
  const salespersonWrapperRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);

  const pendingDeleteHeldSale = pendingDeleteHeldSaleId
    ? (heldSales.find(
        (row) => Number(row.id) === Number(pendingDeleteHeldSaleId),
      ) ?? null)
    : null;

  useEffect(() => {
    if (!requestedEditSaleId || !user?.id) {
      return;
    }

    let cancelled = false;

    async function loadSaleForEdit() {
      setEditLoading(true);

      try {
        const receipt = await window.api.getSaleReceipt(requestedEditSaleId);

        if (cancelled) return;

        if (receipt.sale?.cancelled_at) {
          throw new Error('لا يمكن تعديل فاتورة ملغاة');
        }

        if (
          Number(receipt.sale?.promotion_id || 0) > 0 ||
          Number(receipt.sale?.promotion_discount_value || 0) > 0
        ) {
          throw new Error('لا يمكن تعديل فاتورة تم إنشاؤها بعرض');
        }

        const groupedItems = new Map<number, CartItem>();

        for (const item of receipt.items || []) {
          const variantId = Number(item.variant_id || 0);

          if (!variantId) continue;

          const qty = Number(item.quantity || 0);

          const existing = groupedItems.get(variantId);

          if (existing) {
            existing.quantity += qty;

            continue;
          }

          groupedItems.set(variantId, {
            variant_id: variantId,
            original_sale_item: true,

            product_id: Number(item.product_id || 0),

            product_name: String(item.product_name || ''),

            category_id:
              item.category_id == null ? null : Number(item.category_id),

            category_name: item.category_name ?? null,

            barcode: String(item.barcode || ''),

            size: String(item.size || ''),

            color: String(item.color || ''),

            /*
             * نحافظ على سعر
             * الفاتورة الأصلية.
             */
            sell_price: Number(item.unit_price || 0),

            /*
             * الفواتير القديمة لم تكن تحفظ
             * سعر الكتالوج قبل خصم المنتج،
             * لذلك أثناء تعديل فاتورة قديمة
             * نعتبر السعر التاريخي هو الأصل.
             */
            original_sell_price: Number(
              item.list_unit_price ?? item.unit_price ?? 0,
            ),

            discount_price:
              Number(item.list_unit_price || 0) > Number(item.unit_price || 0)
                ? Number(item.unit_price || 0)
                : null,

            buy_price: Number(item.buy_price || item.unit_cost || 0),
            /*
             * بعد تعديل الفاتورة
             * الـbackend يرجع كمية
             * الفاتورة القديمة أولًا.
             *
             * لذلك نضيف الكمية
             * القديمة للمتاح.
             */
            stock: Number(item.current_stock || 0) + qty,

            min_stock: Number(item.min_stock || 0),

            is_active: Number(item.is_active ?? 1),

            quantity: qty,
          });
        }

        const cart = Array.from(groupedItems.values());

        /*
         * لو نفس الصنف كان متقسم
         * على أكتر من sale_item
         * بسبب عرض، نضيف إجمالي
         * الكمية القديمة مرة واحدة.
         */
        for (const item of cart) {
          const totalOldQty = (receipt.items || [])
            .filter(
              (row: any) => Number(row.variant_id) === Number(item.variant_id),
            )
            .reduce(
              (total: number, row: any) => total + Number(row.quantity || 0),
              0,
            );

          item.quantity = totalOldQty;

          item.stock =
            Number(
              (receipt.items || []).find(
                (row: any) =>
                  Number(row.variant_id) === Number(item.variant_id),
              )?.current_stock || 0,
            ) + totalOldQty;
        }

        let customer: CustomerOption | null = null;

        const customerId = Number(receipt.sale?.customer_id || 0);

        if (customerId > 0) {
          const rawCustomer = await window.api.getCustomerById(customerId);

          if (rawCustomer) {
            customer = normalizeCustomer(rawCustomer);

            /*
             * updateSaleInvoice
             * هيعكس نقاط الفاتورة
             * القديمة قبل إعادة الحفظ.
             */
            customer.points_balance = Math.max(
              0,

              Number(customer.points_balance || 0) +
                Number(receipt.sale?.loyalty_points_redeemed || 0) -
                Number(receipt.sale?.loyalty_points_earned || 0),
            );
          }
        }

        const payments = Array.isArray(receipt.payments)
          ? receipt.payments.filter(
              (payment: any) =>
                payment.payment_method !== 'split' &&
                Number(payment.amount || 0) > 0,
            )
          : [];

        const isSplit = payments.length > 1;

        const drafts: Record<string, string> = {};

        for (const payment of payments) {
          const method = getEditablePaymentMethod(payment.payment_method);

          drafts[method] = String(Number(payment.amount || 0));
        }

        const singleMethod =
          payments.length === 1
            ? getEditablePaymentMethod(payments[0].payment_method)
            : getEditablePaymentMethod(receipt.sale?.payment_method);

        const editInvoice: InvoiceTab = {
          ...createInvoice(1),

          id: 1,

          title: `تعديل فاتورة #${requestedEditSaleId}`,

          cart,

          customer,
          salesperson:
            Number(receipt.sale?.salesperson_id || 0) > 0
              ? {
                  id: Number(receipt.sale.salesperson_id),

                  name: String(receipt.sale.salesperson_name || 'بائع'),

                  is_active: 1,
                }
              : null,
          loyaltyPointsDraft:
            Number(receipt.sale?.loyalty_points_redeemed || 0) > 0
              ? String(receipt.sale.loyalty_points_redeemed)
              : '',

          paidDraft: String(Number(receipt.sale?.paid || 0)),

          paymentMethod: singleMethod || 'cash',

          businessDateDraft: String(receipt.sale?.business_date || ''),

          discountType: 'amount',

          discountDraft:
            Number(receipt.sale?.discount_value || 0) > 0
              ? String(receipt.sale.discount_value)
              : '',

          notesDraft: String(receipt.sale?.notes || ''),
        };

        clearSalesDraftStorage();

        setInvoices([editInvoice]);

        setActiveInvoiceId(1);

        setNextInvoiceId(2);

        setEditingSaleMethods([
          editInvoice.paymentMethod,
          ...Object.keys(drafts),
        ]);

        setEditingSaleId(requestedEditSaleId);

        setEditReason(`تعديل فاتورة بيع #${requestedEditSaleId}`);

        setEditAdminPassword('');

        setSplitPaymentEnabled(isSplit);

        setSplitPaymentDrafts(isSplit ? drafts : {});

        setProductResults([]);

        setDropdownRect(null);

        setCustomerSearch('');

        setShowPaymentModal(false);

        setReceiptData(null);
      } catch (error) {
        console.error('Failed to load sale for edit:', error);

        showMessage(
          'error',
          error instanceof Error
            ? error.message
            : 'تعذر تحميل الفاتورة للتعديل',
          false,
        );
      } finally {
        if (!cancelled) {
          setEditLoading(false);
        }
      }
    }

    void loadSaleForEdit();

    return () => {
      cancelled = true;
    };
  }, [requestedEditSaleId, user?.id]);

  useEffect(() => {
    let mounted = true;

    window.api
      .getCashDrawerSettings()
      .then((settings) => {
        if (!mounted) return;
        setCashDrawerAutoOpen(Boolean(settings.auto_open_cash_sale));
      })
      .catch((error) => {
        console.error('Failed to load cash drawer settings:', error);
      });

    return () => {
      mounted = false;
    };
  }, []);

  const activeInvoice =
    invoices.find((x) => x.id === activeInvoiceId) ?? invoices[0];

  useEffect(() => {
    if (!salesDraftHydrated || !user?.id) return;

    const currentInvoices = latestSalesDraftRef.current?.invoices ?? [];

    const ids = [
      ...new Set(
        currentInvoices.flatMap((invoice) =>
          invoice.cart.map((item) => Number(item.variant_id)),
        ),
      ),
    ].filter((id) => Number.isSafeInteger(id) && id > 0);

    if (ids.length === 0) return;

    let cancelled = false;
    const requestedIds = new Set(ids);

    void window.api
      .getCatalogVariantSnapshots(ids)
      .then((snapshots) => {
        if (cancelled) return;

        const byId = new Map(
          snapshots.map((item) => [Number(item.variant_id), item]),
        );

        setInvoices((previous) =>
          previous.map((invoice) => ({
            ...invoice,
            cart: invoice.cart.map((item) => {
              const id = Number(item.variant_id);

              if (!requestedIds.has(id)) return item;

              const current = byId.get(id);

              if (!current) {
                return { ...item, catalog_available: false };
              }

              return {
                ...item,

                product_id: Number(current.product_id),
                product_name: current.product_name,
                category_id: current.category_id,
                category_name: current.category_name,
                barcode: current.barcode ?? '',
                size: current.size ?? '',
                color: current.color ?? '',
                min_stock: Number(current.min_stock),

                stock: editingSaleId ? item.stock : Number(current.stock),

                is_active: Number(current.is_active),

                catalog_available:
                  Number(current.is_active) === 1 &&
                  Number(current.product_is_active) === 1,

                catalog_current_price: Number(current.sell_price),

                // لا نغير sell_price أو original_sell_price
                // أو الكمية أو خصومات الفاتورة.
              };
            }),
          })),
        );
      })
      .catch((error) => {
        console.error('Failed to refresh sale cart catalog:', error);
      });

    return () => {
      cancelled = true;
    };
  }, [catalogVersion, salesDraftHydrated, editingSaleId, user?.id]);

  const effectivePromotions = editingSaleId ? [] : activePromotions;

  /*
   * subTotal = السعر الفعلي الذي سيتم البيع به
   * بعد Product Price Discount.
   */
  const subTotal = useMemo(
    () =>
      roundMoney(
        activeInvoice.cart.reduce(
          (sum, item) =>
            sum + roundMoney(item.quantity * Number(item.sell_price || 0)),
          0,
        ),
      ),
    [activeInvoice.cart],
  );

  /*
   * إجمالي أسعار الكتالوج قبل
   * تطبيق خانة "السعر بعد الخصم".
   */
  const originalSubTotal = useMemo(
    () =>
      roundMoney(
        activeInvoice.cart.reduce((sum, item) => {
          const originalPrice = Math.max(
            Number(item.sell_price || 0),
            Number(item.original_sell_price ?? item.sell_price ?? 0),
          );

          return sum + roundMoney(item.quantity * originalPrice);
        }, 0),
      ),
    [activeInvoice.cart],
  );

  /*
   * خصم المنتجات الناتج فقط عن
   * خانة "السعر بعد الخصم".
   */
  const productDiscountValue = useMemo(
    () => roundMoney(Math.max(0, originalSubTotal - subTotal)),
    [originalSubTotal, subTotal],
  );

  const promotionDiscountValue = useMemo(
    () => getPromotionsDiscountForCart(effectivePromotions, activeInvoice.cart),

    [effectivePromotions, activeInvoice.cart],
  );

  const totalAfterPromotion = roundMoney(
    Math.max(0, subTotal - promotionDiscountValue),
  );

  const normalDiscountValue = useMemo(() => {
    const discountNumber = Number(activeInvoice.discountDraft || 0);

    const value = Number.isFinite(discountNumber)
      ? Math.max(0, discountNumber)
      : 0;

    if (activeInvoice.discountType === 'percent') {
      const percent = Math.min(value, 100);

      return roundMoney(
        Math.min(totalAfterPromotion, (totalAfterPromotion * percent) / 100),
      );
    }

    return roundMoney(Math.min(totalAfterPromotion, value));
  }, [
    activeInvoice.discountDraft,
    activeInvoice.discountType,
    totalAfterPromotion,
  ]);

  const totalAfterNormalDiscount = roundMoney(
    Math.max(0, totalAfterPromotion - normalDiscountValue),
  );

  const selectedCustomerPoints = Number(
    activeInvoice.customer?.points_balance ?? 0,
  );

  const loyaltyEnabled =
    Boolean(loyaltySettings.loyalty_enabled) && Boolean(activeInvoice.customer);

  const pointValue = Math.max(
    0,
    Number(loyaltySettings.loyalty_point_value || 0),
  );

  const requestedRedeemPoints = normalizePositiveInt(
    activeInvoice.loyaltyPointsDraft,
  );

  const minRedeemPoints = Math.max(
    1,
    normalizePositiveInt(loyaltySettings.loyalty_min_redeem_points),
  );

  const maxRedeemByTotal =
    pointValue > 0 ? Math.floor(totalAfterNormalDiscount / pointValue) : 0;

  const maxRedeemPoints = loyaltyEnabled
    ? Math.max(0, Math.min(selectedCustomerPoints, maxRedeemByTotal))
    : 0;

  const redeemPoints =
    requestedRedeemPoints === 0 ||
    (requestedRedeemPoints >= minRedeemPoints &&
      requestedRedeemPoints <= maxRedeemPoints)
      ? requestedRedeemPoints
      : 0;
  const loyaltyDiscountValue = roundMoney(redeemPoints * pointValue);

  const totalDiscountValue = roundMoney(
    productDiscountValue +
      promotionDiscountValue +
      normalDiscountValue +
      loyaltyDiscountValue,
  );

  const grandTotal = roundMoney(
    Math.max(0, totalAfterNormalDiscount - loyaltyDiscountValue),
  );

  const paymentOptions = configuredPaymentOptions(
    user?.role === 'admin'
      ? ADMIN_CUSTOMER_PAYMENT_METHOD_OPTIONS
      : CUSTOMER_PAYMENT_METHOD_OPTIONS,
    paymentMethodSettings,
    {
      current: editingSaleId ? editingSaleMethods : [],
      retain: [
        activeInvoice.paymentMethod,
        ...Object.keys(splitPaymentDrafts).filter(
          (key) => Number(splitPaymentDrafts[key]) > 0,
        ),
      ],
    },
  );

  const splitPayments = paymentOptions
    .map((option) => ({
      payment_method: option.value,

      amount: Math.max(0, Number(splitPaymentDrafts[option.value] || 0)),
    }))
    .filter((payment) => Number.isFinite(payment.amount) && payment.amount > 0);

  const splitPaidReceived = roundMoney(
    splitPayments.reduce((total, payment) => total + payment.amount, 0),
  );

  const paidReceivedRaw = splitPaymentEnabled
    ? splitPaidReceived
    : activeInvoice.paidDraft.trim() === ''
      ? grandTotal
      : Number(activeInvoice.paidDraft || 0);

  const paidReceived = Number.isFinite(paidReceivedRaw)
    ? Math.max(0, paidReceivedRaw)
    : 0;

  const paidAmount = roundMoney(Math.min(paidReceived, grandTotal));

  const changeAmount = splitPaymentEnabled
    ? 0
    : roundMoney(Math.max(0, paidReceived - grandTotal));

  const remainingAmount = roundMoney(Math.max(0, grandTotal - paidReceived));

  const paymentStatus =
    remainingAmount === 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid';

  async function openPaymentModal() {
    if (!user?.id) {
      showMessage('error', 'المستخدم غير مسجل');
      return;
    }

    if (activeInvoice.cart.length === 0) {
      showMessage('error', 'لا توجد أصناف في الفاتورة');
      return;
    }

    if (requestedRedeemPoints > 0 && requestedRedeemPoints < minRedeemPoints) {
      showMessage('error', `أقل عدد نقاط للاستخدام هو ${minRedeemPoints}`);

      return;
    }

    let latestPromotions: ActivePromotion[] = editingSaleId
      ? []
      : activePromotions;

    if (!editingSaleId) {
      try {
        latestPromotions = await window.api.getActivePromotions();

        setActivePromotions(
          Array.isArray(latestPromotions) ? latestPromotions : [],
        );
      } catch (error) {
        console.error('Failed to refresh promotion:', error);
      }
    }

    const nextPromotionDiscount = getPromotionsDiscountForCart(
      latestPromotions,
      activeInvoice.cart,
    );

    const nextAfterPromotion = roundMoney(
      Math.max(0, subTotal - nextPromotionDiscount),
    );

    const discountNumber = Math.max(
      0,
      Number(activeInvoice.discountDraft || 0),
    );

    const nextNormalDiscount =
      activeInvoice.discountType === 'percent'
        ? roundMoney(
            Math.min(
              nextAfterPromotion,
              nextAfterPromotion * (Math.min(discountNumber, 100) / 100),
            ),
          )
        : roundMoney(Math.min(nextAfterPromotion, discountNumber));

    const nextAfterNormal = roundMoney(
      Math.max(0, nextAfterPromotion - nextNormalDiscount),
    );

    const nextMaxRedeemByTotal =
      pointValue > 0 ? Math.floor(nextAfterNormal / pointValue) : 0;

    const nextMaxRedeemPoints = loyaltyEnabled
      ? Math.min(selectedCustomerPoints, nextMaxRedeemByTotal)
      : 0;

    if (requestedRedeemPoints > nextMaxRedeemPoints) {
      if (requestedRedeemPoints > selectedCustomerPoints) {
        showMessage(
          'error',
          `رصيد نقاط العميل غير كافي. المتاح ${selectedCustomerPoints} نقطة`,
        );
      } else {
        showMessage(
          'error',
          `قيمة الفاتورة تسمح باستخدام ${nextMaxRedeemPoints} نقطة كحد أقصى`,
        );
      }

      return;
    }

    const nextRedeemPoints = Math.min(
      requestedRedeemPoints,
      nextMaxRedeemPoints,
    );

    const nextGrandTotal = roundMoney(
      Math.max(0, nextAfterNormal - roundMoney(nextRedeemPoints * pointValue)),
    );

    /*
     * في البيع الجديد:
     * المدفوع الافتراضي = إجمالي الفاتورة.
     *
     * في تعديل فاتورة:
     * نحافظ على بيانات الدفع الأصلية،
     * خصوصًا لو كانت متعددة الدفع.
     */
    if (editingSaleId) {
      if (!splitPaymentEnabled && activeInvoice.paidDraft.trim() === '') {
        updateActiveInvoice({
          paidDraft: String(roundMoney(nextGrandTotal)),
        });
      }
    } else {
      updateActiveInvoice({
        paidDraft: String(roundMoney(nextGrandTotal)),
      });

      setSplitPaymentEnabled(false);

      setSplitPaymentDrafts({
        cash: String(roundMoney(nextGrandTotal)),
      });
    }

    setShowPaymentModal(true);
  }

  const estimatedEarnedPoints = useMemo(() => {
    if (!loyaltyEnabled) return 0;

    const earnAmount = Math.max(
      1,
      Number(loyaltySettings.loyalty_earn_amount || 1),
    );
    const earnPoints = Math.max(
      1,
      Number(loyaltySettings.loyalty_earn_points || 1),
    );

    return Math.floor(grandTotal / earnAmount) * earnPoints;
  }, [grandTotal, loyaltyEnabled, loyaltySettings]);

  const salesGridColumns = isCompact
    ? barcodeMode
      ? '34px 150px minmax(0, 1fr) 66px 78px 86px'
      : '34px minmax(0, 1fr) 76px 90px 100px'
    : barcodeMode
      ? '34px minmax(160px, 1.2fr) minmax(0, 3fr) minmax(76px, 0.7fr) minmax(90px, 0.8fr) minmax(100px, 0.9fr)'
      : '34px minmax(0, 3fr) minmax(80px, 0.7fr) minmax(95px, 0.8fr) minmax(110px, 0.9fr)';

  const tableHeaderStyle: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: salesGridColumns,
    gap: '10px',
    padding: '14px',
    color: '#cbd5e1',
    borderBottom: '1px solid rgba(255,255,255,0.08)',
    fontWeight: 800,
    alignItems: 'center',
  };

  const tableRowStyle: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: salesGridColumns,
    gap: '10px',
    alignItems: 'center',
    padding: '10px 14px',
    borderBottom: '1px solid rgba(255,255,255,0.06)',
  };

  function updateActiveInvoice(patch: Partial<InvoiceTab>) {
    setInvoices((prev) =>
      prev.map((invoice) =>
        invoice.id === activeInvoiceId ? { ...invoice, ...patch } : invoice,
      ),
    );
  }

  function setActiveCart(cart: CartItem[]) {
    updateActiveInvoice({ cart });
  }

  function focusMainInput() {
    requestAnimationFrame(() => {
      if (
        showAddCustomerModal ||
        showPaymentModal ||
        showHoldSaleModal ||
        showHeldSalesModal ||
        creditOverride ||
        discountOverride ||
        receiptData
      ) {
        return;
      }

      if (barcodeMode) {
        barcodeInputRef.current?.focus();
        barcodeInputRef.current?.select();
      } else {
        productInputRef.current?.focus();
        productInputRef.current?.select();
      }
    });
  }

  function forceBarcodeFocus() {
    window.focus();

    setBarcodeMode(true);
    setProductResults([]);
    setDropdownRect(null);
    setCustomerDropdownOpen(false);

    const focus = () => {
      const input = barcodeInputRef.current;

      if (input) {
        input.focus();
        input.select();
      }
    };

    requestAnimationFrame(focus);
    setTimeout(focus, 0);
    setTimeout(focus, 80);
    setTimeout(focus, 180);
  }

  useEffect(() => {
    function handleSalesFocusBarcode() {
      if (
        showAddCustomerModal ||
        showPaymentModal ||
        showHoldSaleModal ||
        showHeldSalesModal ||
        creditOverride ||
        discountOverride ||
        receiptData
      ) {
        return;
      }

      forceBarcodeFocus();
    }

    window.addEventListener('sales-focus-barcode', handleSalesFocusBarcode);

    return () => {
      window.removeEventListener(
        'sales-focus-barcode',
        handleSalesFocusBarcode,
      );
    };
  }, [
    showAddCustomerModal,
    showPaymentModal,
    showHoldSaleModal,
    showHeldSalesModal,
    creditOverride,
    discountOverride,
    receiptData,
  ]);

  function handlePageMouseDown(e: ReactMouseEvent<HTMLDivElement>) {
    if (
      showAddCustomerModal ||
      showPaymentModal ||
      showHoldSaleModal ||
      showHeldSalesModal ||
      creditOverride ||
      discountOverride ||
      receiptData
    ) {
      return;
    }

    const target = e.target as HTMLElement | null;

    if (!target) return;

    const isInteractive = Boolean(
      target.closest(
        'input, textarea, select, button, a, [contenteditable="true"], .theme-popover, .theme-dropdown',
      ),
    );

    if (isInteractive) return;

    e.preventDefault();
    forceBarcodeFocus();
  }

  useEffect(() => {
    function handleGlobalPointerDown(e: PointerEvent) {
      if (
        showAddCustomerModal ||
        showPaymentModal ||
        showHoldSaleModal ||
        showHeldSalesModal ||
        creditOverride ||
        discountOverride ||
        receiptData
      ) {
        return;
      }

      const target = e.target as HTMLElement | null;

      if (!target) return;

      const isInteractive = Boolean(
        target.closest(
          'input, textarea, select, button, a, [contenteditable="true"], .theme-popover, .theme-dropdown, .theme-modal-overlay',
        ),
      );

      if (isInteractive) return;

      e.preventDefault();
      forceBarcodeFocus();
    }

    document.addEventListener('pointerdown', handleGlobalPointerDown, true);

    return () => {
      document.removeEventListener(
        'pointerdown',
        handleGlobalPointerDown,
        true,
      );
    };
  }, [
    showAddCustomerModal,
    showPaymentModal,
    showHoldSaleModal,
    showHeldSalesModal,
    creditOverride,
    discountOverride,
    receiptData,
    barcodeMode,
  ]);

  function showMessage(
    type: 'error' | 'success',
    text: string,
    focusAfterMessage = true,
  ) {
    setPageMessage({ type, text });

    if (focusAfterMessage) {
      focusMainInput();
    }

    setTimeout(() => {
      setPageMessage(null);
      if (focusAfterMessage) {
        focusMainInput();
      }
    }, 1800);
  }

  function updateDropdownPosition() {
    const el = productInputRef.current;

    if (!el) return;

    const rect = el.getBoundingClientRect();

    const gap = 6;
    const viewportPadding = 12;
    const desiredMaxHeight = 260;

    const availableViewportWidth = Math.max(
      0,
      window.innerWidth - viewportPadding * 2,
    );

    const pageRect = pageRef.current?.getBoundingClientRect();

    const leftLimit = Math.max(
      viewportPadding,
      pageRect?.left ?? viewportPadding,
    );

    const rightLimit = Math.min(
      window.innerWidth - viewportPadding,
      pageRect?.right ?? window.innerWidth - viewportPadding,
    );

    const availableWidth = Math.max(
      0,
      Math.min(availableViewportWidth, rightLimit - leftLimit),
    );

    const width = Math.min(Math.max(rect.width, 560), availableWidth);

    const left = Math.max(
      leftLimit,
      Math.min(rect.left + (rect.width - width) / 2, rightLimit - width),
    );

    const spaceBelow = Math.max(
      0,
      window.innerHeight - rect.bottom - gap - viewportPadding,
    );

    const spaceAbove = Math.max(0, rect.top - gap - viewportPadding);

    /*
     * لو المساحة تحت صغيرة
     * وفوق أكبر، نفتح القائمة لفوق.
     */
    const openAbove = spaceBelow < 180 && spaceAbove > spaceBelow;

    const availableHeight = openAbove ? spaceAbove : spaceBelow;

    setDropdownRect({
      top: openAbove ? undefined : rect.bottom + gap,

      bottom: openAbove ? window.innerHeight - rect.top + gap : undefined,

      left,
      width,

      maxHeight: Math.min(desiredMaxHeight, availableHeight),
    });
  }

  async function loadCustomers(searchValue = customerSearch) {
    const requestId = ++customerSearchRequestIdRef.current;

    setLoadingCustomers(true);

    try {
      const q = searchValue.trim();

      const data = await window.api.searchCustomers(q);

      if (requestId !== customerSearchRequestIdRef.current) {
        return;
      }

      setCustomers(Array.isArray(data) ? data.map(normalizeCustomer) : []);
    } catch (error) {
      if (requestId !== customerSearchRequestIdRef.current) {
        return;
      }

      console.error('Failed to load customers:', error);

      setCustomers([]);

      showMessage('error', 'حدث خطأ أثناء تحميل العملاء', false);
    } finally {
      if (requestId === customerSearchRequestIdRef.current) {
        setLoadingCustomers(false);
      }
    }
  }

  async function loadSalespeople() {
    setLoadingSalespeople(true);

    try {
      const data = await window.api.getActiveSalespeople();

      setSalespeople(
        Array.isArray(data)
          ? data.map((row) => ({
              id: Number(row.id),

              name: String(row.name || ''),

              is_active: Number(row.is_active || 0),
            }))
          : [],
      );
    } catch (error) {
      console.error('Failed to load salespeople:', error);

      setSalespeople([]);

      showMessage('error', 'تعذر تحميل قائمة البائعين', false);
    } finally {
      setLoadingSalespeople(false);
    }
  }

  async function loadLoyaltySettings() {
    try {
      const settings = await window.api.getLoyaltySettings();
      setLoyaltySettings(settings ?? defaultLoyaltySettings);
    } catch (error) {
      console.error('Failed to load loyalty settings:', error);
      setLoyaltySettings(defaultLoyaltySettings);
    }
  }

  async function loadHeldSales(showError = false) {
    setLoadingHeldSales(true);

    try {
      const rows = await window.api.listHeldSales();

      setHeldSales(Array.isArray(rows) ? rows : []);
    } catch (error) {
      console.error('Failed to load held sales:', error);

      setHeldSales([]);

      if (showError) {
        showMessage('error', 'تعذر تحميل الفواتير المعلقة', false);
      }
    } finally {
      setLoadingHeldSales(false);
    }
  }

  function openHoldSaleModal() {
    if (editingSaleId) {
      showMessage('error', 'لا يمكن تعليق فاتورة أثناء تعديل فاتورة محفوظة');

      return;
    }

    if (activeInvoice.cart.length === 0) {
      showMessage('error', 'لا يمكن تعليق فاتورة فارغة');

      return;
    }

    const customerName = String(activeInvoice.customer?.name || '').trim();

    setHoldTitleDraft(customerName || activeInvoice.title || 'فاتورة معلقة');

    setShowHoldSaleModal(true);

    setCustomerDropdownOpen(false);

    setProductResults([]);

    setDropdownRect(null);
  }

  async function holdActiveInvoice() {
    if (holdingSale || editingSaleId) {
      return;
    }

    if (activeInvoice.cart.length === 0) {
      showMessage('error', 'لا يمكن تعليق فاتورة فارغة', false);

      return;
    }

    const rawDiscount = Number(activeInvoice.discountDraft || 0);

    const safeDiscount = Number.isFinite(rawDiscount)
      ? Math.max(0, rawDiscount)
      : 0;

    const heldDiscount =
      activeInvoice.discountType === 'percent'
        ? Math.min(safeDiscount, 100)
        : safeDiscount;

    setHoldingSale(true);

    try {
      await window.api.holdSale({
        customer_id: activeInvoice.customer?.id ?? null,

        salesperson_id: activeInvoice.salesperson?.id ?? null,

        title: holdTitleDraft.trim() || activeInvoice.title || 'فاتورة معلقة',

        discount_type: activeInvoice.discountType,

        discount_value: heldDiscount,

        notes: activeInvoice.notesDraft.trim() || null,

        items: activeInvoice.cart.map((item) => ({
          variant_id: item.variant_id,

          quantity: item.quantity,
        })),
      });

      if (invoices.length === 1) {
        const freshInvoice = createInvoice(activeInvoiceId);

        setInvoices([freshInvoice]);

        setActiveInvoiceId(freshInvoice.id);
      } else {
        const currentIndex = invoices.findIndex(
          (invoice) => invoice.id === activeInvoiceId,
        );

        const remaining = invoices.filter(
          (invoice) => invoice.id !== activeInvoiceId,
        );

        const nextIndex = Math.min(
          Math.max(currentIndex, 0),

          remaining.length - 1,
        );

        setInvoices(remaining);

        setActiveInvoiceId(remaining[nextIndex]?.id ?? remaining[0].id);
      }

      setSplitPaymentEnabled(false);

      setSplitPaymentDrafts({});

      setProductResults([]);

      setDropdownRect(null);

      setCustomerSearch('');

      setCustomerDropdownOpen(false);

      setShowPaymentModal(false);

      setShowHoldSaleModal(false);

      setHoldTitleDraft('');

      await loadHeldSales();

      showMessage('success', 'تم تعليق الفاتورة بنجاح', false);

      setTimeout(forceBarcodeFocus, 0);
    } catch (error) {
      console.error('Failed to hold sale:', error);

      showMessage(
        'error',
        error instanceof Error ? error.message : 'تعذر تعليق الفاتورة',
        false,
      );
    } finally {
      setHoldingSale(false);
    }
  }

  async function openHeldSalesModal() {
    if (editingSaleId) {
      showMessage('error', 'أنهِ تعديل الفاتورة الحالية أولًا');

      return;
    }

    setShowHeldSalesModal(true);

    setCustomerDropdownOpen(false);

    setProductResults([]);

    setDropdownRect(null);

    await loadHeldSales(true);
  }

  async function resumeHeldSale(heldSaleId: number) {
    if (resumingHeldSaleId || editingSaleId) {
      return;
    }

    setResumingHeldSaleId(heldSaleId);

    try {
      const held = await window.api.getHeldSale(heldSaleId);

      if (!Array.isArray(held.items) || held.items.length === 0) {
        throw new Error('الفاتورة المعلقة لا تحتوي على أصناف');
      }

      const unavailable = held.items.find(
        (item) => Number(item.is_active) !== 1 || Number(item.stock || 0) <= 0,
      );

      if (unavailable) {
        throw new Error(
          `الصنف "${unavailable.product_name}" غير متاح حاليًا ولا يمكن استكمال الفاتورة`,
        );
      }

      let quantityAdjusted = false;

      const cart: CartItem[] = held.items.map((item) => {
        const stock = Math.max(0, Number(item.stock || 0));

        const savedQty = Math.max(1, Number(item.quantity || 1));

        const quantity = Math.min(savedQty, stock);

        if (quantity < savedQty) {
          quantityAdjusted = true;
        }

        return {
          variant_id: Number(item.variant_id),

          product_id: Number(item.product_id),

          product_name: String(item.product_name || ''),

          category_id:
            item.category_id == null ? null : Number(item.category_id),

          category_name: item.category_name ?? null,

          barcode: String(item.barcode || ''),

          size: String(item.size || ''),

          color: String(item.color || ''),

          sell_price: Number(item.sell_price || 0),

          original_sell_price: Number(
            item.original_sell_price ?? item.sell_price ?? 0,
          ),

          discount_price:
            item.discount_price === null || item.discount_price === undefined
              ? null
              : Number(item.discount_price),

          buy_price: Number(item.buy_price || 0),

          stock,

          min_stock: Number(item.min_stock || 0),

          is_active: Number(item.is_active ?? 1),

          quantity,
        };
      });

      const customer: CustomerOption | null = held.customer_id
        ? {
            id: Number(held.customer_id),

            name: String(held.customer_name || ''),

            phone: held.customer_phone ?? null,

            email: held.customer_email ?? null,

            address: held.customer_address ?? null,

            notes: held.customer_notes ?? null,

            points_balance: Number(held.customer_points_balance || 0),

            total_spent: Number(held.customer_total_spent || 0),

            sales_count: 0,

            last_sale_at: null,
          }
        : null;

      const heldSalesperson: SalespersonOption | null =
        held.salesperson_id && Number(held.salesperson_is_active) === 1
          ? {
              id: Number(held.salesperson_id),

              name: String(held.salesperson_name || ''),

              is_active: 1,
            }
          : null;

      const invoiceId = nextInvoiceId;

      const resumedInvoice: InvoiceTab = {
        ...createInvoice(invoiceId),

        id: invoiceId,

        title: String(held.title || `فاتورة ${invoiceId}`),

        cart,

        customer,
        salesperson: heldSalesperson,
        discountType: held.discount_type === 'percent' ? 'percent' : 'amount',

        discountDraft:
          Number(held.discount_value || 0) > 0
            ? String(held.discount_value)
            : '',

        notesDraft: String(held.notes || ''),
      };

      await window.api.deleteHeldSale({
        held_sale_id: heldSaleId,

        mode: 'resumed',
      });

      setInvoices((prev) => [...prev, resumedInvoice]);

      setActiveInvoiceId(invoiceId);

      setNextInvoiceId((prev) => Math.max(prev + 1, invoiceId + 1));

      setSplitPaymentEnabled(false);

      setSplitPaymentDrafts({});

      setCustomerSearch('');

      setCustomerDropdownOpen(false);

      setProductResults([]);

      setDropdownRect(null);

      setShowHeldSalesModal(false);

      await loadHeldSales();

      if (held.salesperson_id && !heldSalesperson) {
        showMessage(
          'error',
          'البائع المحفوظ على الفاتورة تم تعطيله. اختر بائعًا مفعلًا قبل الدفع',
          false,
        );

        setTimeout(forceBarcodeFocus, 0);

        return;
      }

      showMessage(
        'success',
        quantityAdjusted
          ? 'تم استكمال الفاتورة، وتم تخفيض بعض الكميات حسب المخزون الحالي'
          : 'تم استكمال الفاتورة المعلقة',
        false,
      );

      setTimeout(forceBarcodeFocus, 0);
    } catch (error) {
      console.error('Failed to resume held sale:', error);

      showMessage(
        'error',
        error instanceof Error
          ? error.message
          : 'تعذر استكمال الفاتورة المعلقة',
        false,
      );
    } finally {
      setResumingHeldSaleId(null);
    }
  }

  async function discardHeldSale(heldSaleId: number) {
    if (deletingHeldSaleId) {
      return;
    }

    setDeletingHeldSaleId(heldSaleId);

    try {
      await window.api.deleteHeldSale({
        held_sale_id: heldSaleId,

        mode: 'discarded',
      });

      setHeldSales((prev) =>
        prev.filter((row) => Number(row.id) !== Number(heldSaleId)),
      );

      setPendingDeleteHeldSaleId(null);

      showMessage('success', 'تم حذف الفاتورة المعلقة', false);
    } catch (error) {
      console.error('Failed to discard held sale:', error);

      showMessage(
        'error',
        error instanceof Error ? error.message : 'تعذر حذف الفاتورة المعلقة',
        false,
      );
    } finally {
      setDeletingHeldSaleId(null);
    }
  }

  function addInvoice() {
    if (editingSaleId) {
      return;
    }

    const newInvoice = createInvoice(nextInvoiceId);

    setInvoices((prev) => [...prev, newInvoice]);
    setActiveInvoiceId(newInvoice.id);
    setNextInvoiceId((prev) => prev + 1);
    setProductResults([]);
    setDropdownRect(null);
    setCustomerSearch('');

    setTimeout(focusMainInput, 0);
  }

  function closeInvoice(id: number) {
    if (editingSaleId) {
      return;
    }

    if (invoices.length === 1) {
      return;
    }

    const filtered = invoices.filter((invoice) => invoice.id !== id);

    setInvoices(filtered);

    setProductResults([]);
    setDropdownRect(null);

    if (activeInvoiceId === id) {
      setActiveInvoiceId(filtered[0].id);
    }

    setTimeout(focusMainInput, 0);
  }

  function addToCart(item: SaleVariant) {
    const existing = activeInvoice.cart.find(
      (x) => x.variant_id === item.variant_id,
    );

    const nextCart: CartItem[] = existing
      ? activeInvoice.cart.map((x) =>
          x.variant_id === item.variant_id
            ? { ...x, quantity: Math.min(x.quantity + 1, Number(x.stock)) }
            : x,
        )
      : [...activeInvoice.cart, { ...item, quantity: 1 }];

    setActiveCart(nextCart);

    if (editingSaleId) {
      updateActiveInvoice({
        barcodeDraft: '',
        productDraft: '',
      });
    } else {
      updateActiveInvoice({
        barcodeDraft: '',
        productDraft: '',
        paidDraft: '',
        discountDraft: '',
        discountType: 'amount',
        paymentMethod: 'cash',
      });
    }
    setProductResults([]);
    setDropdownRect(null);
    focusMainInput();
  }

  function updateQty(variantId: number, qty: number) {
    const nextCart = activeInvoice.cart.map((item) =>
      item.variant_id === variantId
        ? {
            ...item,
            quantity: Math.max(1, Math.min(qty, Number(item.stock))),
          }
        : item,
    );

    setActiveCart(nextCart);

    if (!editingSaleId) {
      updateActiveInvoice({
        paidDraft: '',
        discountDraft: '',
        discountType: 'amount',
        paymentMethod: 'cash',
      });
    }
  }

  function removeLine(variantId: number) {
    setActiveCart(
      activeInvoice.cart.filter((item) => item.variant_id !== variantId),
    );

    if (!editingSaleId) {
      updateActiveInvoice({
        paidDraft: '',
        discountDraft: '',
        discountType: 'amount',
        paymentMethod: 'cash',
      });
    }

    focusMainInput();
  }

  async function handleBarcodeEnter() {
    const barcode = activeInvoice.barcodeDraft.trim();
    if (!barcode) return;

    try {
      const variant = await window.api.getVariantByBarcode(barcode);

      if (!variant) {
        showMessage('error', 'الباركود غير موجود');
        return;
      }

      if (Number(variant.stock) <= 0) {
        showMessage('error', 'الصنف غير متاح في المخزون');
        return;
      }

      addToCart(variant);

      if (String(variant.barcode || '').trim() !== barcode) {
        showMessage(
          'success',
          `تم التعرف على باركود قديم. الباركود الحالي للصنف: ${variant.barcode}`,
          false,
        );
      }
    } catch (error) {
      console.error(error);
      showMessage('error', 'حدث خطأ أثناء قراءة الباركود');
    }
  }

  function selectCustomer(customer: CustomerOption) {
    updateActiveInvoice({ customer, loyaltyPointsDraft: '' });
    setCustomerSearch('');
    setCustomerDropdownOpen(false);
    forceBarcodeFocus();
  }

  function clearCustomer() {
    updateActiveInvoice({ customer: null, loyaltyPointsDraft: '' });
    setCustomerSearch('');
    setCustomerDropdownOpen(false);
    forceBarcodeFocus();
  }

  function openAddCustomerModal() {
    setNewCustomer({ name: '', phone: '' });
    setCustomerDropdownOpen(false);
    setShowAddCustomerModal(true);
  }

  async function saveNewCustomer() {
    if (savingNewCustomer) return;

    const name = newCustomer.name.trim();
    const phone = newCustomer.phone.trim();

    if (!name) {
      showMessage('error', 'اسم العميل مطلوب', false);
      return;
    }

    setSavingNewCustomer(true);

    try {
      const created = await window.api.createCustomer({
        name,
        phone: phone || null,
      });

      const createdCustomer = normalizeCustomer(created);

      setCustomers((prev) => [
        createdCustomer,
        ...prev.filter((customer) => customer.id !== createdCustomer.id),
      ]);

      updateActiveInvoice({
        customer: createdCustomer,
        loyaltyPointsDraft: '',
      });

      setShowAddCustomerModal(false);
      setCustomerSearch('');
      setCustomerDropdownOpen(false);
      showMessage('success', 'تم إضافة العميل', false);
      forceBarcodeFocus();
    } catch (error) {
      console.error('Failed to create customer:', error);
      showMessage(
        'error',
        'حدث خطأ أثناء إضافة العميل، تأكد أن رقم الهاتف غير مكرر',
        false,
      );
    } finally {
      setSavingNewCustomer(false);
    }
  }

  async function printReceipt() {
    if (!receiptData || printingReceipt) return;

    setPrintingReceipt(true);

    try {
      const saleId = Number(receiptData.sale.id);

      const [currentState, returnHistory] = await Promise.all([
        window.api.getSaleCurrentState(saleId),
        window.api.getSaleReturnHistory(saleId),
      ]);

      await printSaleReceiptHtml({
        receipt: currentState.current_receipt,
        printSource: 'sale',
        returnHistory: Array.isArray(returnHistory) ? returnHistory : [],
        onBlocked: () => showMessage('error', 'تعذر فتح نافذة الطباعة', false),
        onError: (message) =>
          showMessage('error', message || 'فشل طباعة الفاتورة', false),
      });
    } catch (error) {
      console.error('Failed to print receipt:', error);
      showMessage('error', 'حدث خطأ أثناء طباعة الفاتورة', false);
    } finally {
      setPrintingReceipt(false);
    }
  }

  async function handleOpenCashDrawer(
    reason: 'manual' | 'sale' | 'test' = 'manual',
    saleId: number | null = null,
    showSuccess = true,
  ) {
    if (reason === 'manual' && openingCashDrawer) return false;

    if (reason === 'manual') {
      setOpeningCashDrawer(true);
    }

    try {
      const result = await window.api.openCashDrawer({
        reason,
        sale_id: saleId,
      });

      if (!result.success) {
        console.warn('Cash drawer failed:', result.message);

        // مهم: في الفتح التلقائي بعد البيع مانطلعش رسالة حمراء
        if (showSuccess) {
          showMessage(
            'error',
            'تعذر فتح درج الكاشير، تأكد من توصيل الدرج والطابعة',
            false,
          );
        }

        return false;
      }

      if (showSuccess) {
        showMessage('success', 'تم إرسال أمر فتح درج الكاشير', false);
      }

      return true;
    } catch (error) {
      console.error('Failed to open cash drawer:', error);

      // مهم: في الفتح التلقائي بعد البيع مانطلعش رسالة حمراء
      if (showSuccess) {
        showMessage(
          'error',
          'تعذر فتح درج الكاشير، تأكد من توصيل الدرج والطابعة',
          false,
        );
      }

      return false;
    } finally {
      if (reason === 'manual') {
        setOpeningCashDrawer(false);
      }
    }
  }

  useEffect(() => {
    if (!showPaymentModal || user?.role === 'admin') return;

    void window.api
      .getSalesDiscountLimit()
      .then(setDiscountLimit)
      .catch(() => setDiscountLimit(null));
  }, [showPaymentModal, user?.role]);

  async function saveSale(
    creditOverrideRequested = false,
    discountApproval?: AdminCredentials,
  ) {
    if (saving) return;
    if (
      !editingSaleId &&
      (splitPaymentEnabled
        ? splitPayments.some(
            (payment) =>
              !isConfiguredPaymentMethodEnabled(
                payment.payment_method,
                paymentMethodSettings,
              ),
          )
        : !isConfiguredPaymentMethodEnabled(
            activeInvoice.paymentMethod || 'cash',
            paymentMethodSettings,
          ))
    ) {
      showMessage(
        'error',
        'وسيلة الدفع معطلة؛ اختر وسيلة أخرى أو امسح مبلغها من الدفع المتعدد',
      );
      return;
    }

    if (!user?.id) {
      showMessage('error', 'المستخدم غير مسجل');
      return;
    }

    if (activeInvoice.cart.length === 0) {
      showMessage('error', 'لا توجد أصناف في الفاتورة');
      return;
    }

    if (requestedRedeemPoints > 0 && !activeInvoice.customer) {
      showMessage('error', 'اختار عميل قبل استخدام نقاط الولاء');
      return;
    }

    if (requestedRedeemPoints > 0 && requestedRedeemPoints < minRedeemPoints) {
      showMessage('error', `أقل عدد نقاط للاستخدام هو ${minRedeemPoints}`);

      return;
    }

    if (requestedRedeemPoints > maxRedeemPoints) {
      if (requestedRedeemPoints > selectedCustomerPoints) {
        showMessage(
          'error',
          `رصيد نقاط العميل غير كافي. المتاح ${selectedCustomerPoints} نقطة`,
        );
      } else {
        showMessage(
          'error',
          `قيمة الفاتورة تسمح باستخدام ${maxRedeemPoints} نقطة كحد أقصى`,
        );
      }

      return;
    }

    if (remainingAmount > 0 && !activeInvoice.customer) {
      showMessage('error', 'لا يمكن تسجيل مديونية بدون اختيار عميل');
      return;
    }

    if (splitPaymentEnabled && splitPaidReceived > grandTotal + 0.01) {
      showMessage('error', 'إجمالي وسائل الدفع أكبر من إجمالي الفاتورة');

      return;
    }

    if (splitPaymentEnabled && splitPayments.length === 0 && grandTotal > 0) {
      if (!activeInvoice.customer) {
        showMessage('error', 'اكتب مبلغ في وسيلة دفع واحدة على الأقل');
        return;
      }
    }

    if (editingSaleId && !editReason.trim()) {
      showMessage('error', 'اكتب سبب تعديل الفاتورة');

      return;
    }

    if (creditOverrideRequested) {
      if (user.role !== 'admin' && !creditOverrideAdminUsername.trim()) {
        showMessage('error', 'اكتب اسم مستخدم المدير', false);

        return;
      }

      if (!creditOverrideAdminPassword) {
        showMessage('error', 'اكتب كلمة مرور المدير', false);

        return;
      }
    }

    setSaving(true);
    setDiscountOverrideError('');

    try {
      const latestVariants = await window.api.getCatalogVariantSnapshots(
        activeInvoice.cart.map((item) => Number(item.variant_id)),
      );

      const latestById = new Map(
        latestVariants.map((item) => [Number(item.variant_id), item]),
      );

      const changedPrices: string[] = [];

      for (const item of activeInvoice.cart) {
        const current = latestById.get(Number(item.variant_id));

        if (!current) {
          throw new Error(`الصنف "${item.product_name}" لم يعد موجودًا.`);
        }

        if (
          (Number(current.is_active) !== 1 ||
            Number(current.product_is_active) !== 1) &&
          !(editingSaleId && item.original_sale_item)
        ) {
          throw new Error(
            `الصنف "${current.product_name}" غير نشط. راجع الفاتورة قبل الحفظ.`,
          );
        }

        if (!editingSaleId && Number(item.quantity) > Number(current.stock)) {
          throw new Error(
            `المخزون غير كافي للصنف "${current.product_name}". المتاح: ${current.stock}`,
          );
        }

        if (
          roundMoney(Number(item.sell_price)) !==
          roundMoney(Number(current.sell_price))
        ) {
          changedPrices.push(
            `${current.product_name}: سعر الفاتورة ${money(item.sell_price)} / الحالي ${money(current.sell_price)}`,
          );
        }
      }

      if (
        changedPrices.length > 0 &&
        !window.confirm(
          `أسعار بعض المنتجات اتغيرت بعد إضافتها للفاتورة:\n\n${changedPrices
            .slice(0, 8)
            .join('\n')}\n\nهل تريد الاستمرار بأسعار الفاتورة المحفوظة؟`,
        )
      ) {
        return;
      }

      const salePayload = {
        customer_id: activeInvoice.customer?.id ?? null,
        salesperson_id: activeInvoice.salesperson?.id ?? null,
        promotion_id: null,

        promotion_ids: editingSaleId
          ? []
          : activePromotions.map((promotion) => Number(promotion.id)),

        sub_total: subTotal,

        discount_value: normalDiscountValue,

        grand_total: grandTotal,

        paid: paidAmount,

        remaining_amount: remainingAmount,

        payment_status: paymentStatus,

        change_amount: splitPaymentEnabled ? 0 : changeAmount,

        payment_method: splitPaymentEnabled
          ? splitPayments.length > 1
            ? 'split'
            : splitPayments[0]?.payment_method || 'cash'
          : activeInvoice.paymentMethod || 'cash',

        payments: splitPaymentEnabled ? splitPayments : undefined,

        notes: activeInvoice.notesDraft.trim() || null,

        loyalty_points_redeemed: redeemPoints,

        loyalty_discount_value: loyaltyDiscountValue,

        items: activeInvoice.cart.map((item) => ({
          variant_id: item.variant_id,

          product_name:
            latestById.get(Number(item.variant_id))?.product_name ??
            item.product_name,

          barcode:
            latestById.get(Number(item.variant_id))?.barcode ?? item.barcode,

          size: latestById.get(Number(item.variant_id))?.size ?? item.size,

          color: latestById.get(Number(item.variant_id))?.color ?? item.color,

          quantity: item.quantity,

          /*
           * السعر الفعلي الذي سيدفعه العميل.
           */
          unit_price: Number(item.sell_price),

          /*
           * Snapshot سعر الكتالوج قبل
           * خانة "السعر بعد الخصم".
           */
          list_unit_price: Number(
            item.original_sell_price ?? item.sell_price ?? 0,
          ),
        })),
      };

      const wasEditing = Boolean(editingSaleId);

      const result: SaveSaleResult = editingSaleId
        ? await window.api.updateSaleInvoice({
            ...salePayload,

            sale_id: editingSaleId,
            reason: editReason.trim(),
            discount_limit_override_requested:
              Boolean(discountApproval) ||
              (creditOverrideRequested && discountApproved) ||
              undefined,
            credit_limit_override_requested: creditOverrideRequested
              ? true
              : undefined,

            admin_username: creditOverrideRequested
              ? creditOverrideAdminUsername.trim() || undefined
              : discountApproval?.admin_username ||
                editAdminUsername ||
                undefined,

            admin_password: creditOverrideRequested
              ? creditOverrideAdminPassword || undefined
              : discountApproval?.admin_password ||
                editAdminPassword ||
                undefined,
          })
        : await window.api.createSale({
            ...salePayload,

            user_id: user.id,

            discount_limit_override_requested:
              Boolean(discountApproval) ||
              (creditOverrideRequested && discountApproved) ||
              undefined,
            credit_limit_override_requested: creditOverrideRequested
              ? true
              : undefined,

            admin_username: creditOverrideRequested
              ? creditOverrideAdminUsername.trim() || undefined
              : discountApproval?.admin_username,

            admin_password: creditOverrideRequested
              ? creditOverrideAdminPassword || undefined
              : discountApproval?.admin_password,
          });

      if (!result.success) {
        if (
          result.code === 'DISCOUNT_LIMIT_EXCEEDED' &&
          result.discount_limit
        ) {
          setDiscountOverride(result.discount_limit);

          return;
        }

        if (result.code === 'CREDIT_LIMIT_EXCEEDED' && result.credit) {
          setDiscountOverride(null);
          setDiscountApproved(Boolean(discountApproval));
          setCreditOverride(result.credit);

          setCreditOverrideAdminUsername('');

          setCreditOverrideAdminPassword('');

          return;
        }

        throw new Error(
          result.message ||
            (wasEditing ? 'تعذر تعديل الفاتورة' : 'تعذر حفظ الفاتورة'),
        );
      }

      setCreditOverride(null);
      setDiscountOverride(null);
      setDiscountApproved(false);

      setCreditOverrideAdminUsername('');

      setCreditOverrideAdminPassword('');

      if (wasEditing) {
        clearInvoiceEditState();
      }

      const savedSaleId = Number(result.saleId);
      const usesCashDrawer = splitPaymentEnabled
        ? splitPayments.some(
            (payment) =>
              payment.payment_method === 'cash' ||
              payment.payment_method === 'store_cash',
          )
        : activeInvoice.paymentMethod === 'cash';

      if (!wasEditing && usesCashDrawer && cashDrawerAutoOpen) {
        void handleOpenCashDrawer('sale', savedSaleId, false);
      }

      try {
        const savedSaleId = Number(result.saleId || editingSaleId);
        const receipt = await window.api.getSaleReceipt(Number(savedSaleId));

        setShowPaymentModal(false);
        setReceiptData(receipt);

        setReceiptWasEdit(wasEditing);
      } catch (receiptError) {
        console.error('Failed to load receipt:', receiptError);

        const earned = Number(result?.loyalty_points_earned || 0);
        const successText =
          earned > 0
            ? `تم حفظ الفاتورة رقم ${savedSaleId} وكسب العميل ${earned} نقطة`
            : `تم حفظ الفاتورة رقم ${savedSaleId}`;

        setShowPaymentModal(false);
        showMessage('success', successText);
        setSplitPaymentEnabled(false);
        setSplitPaymentDrafts({});
      }

      updateActiveInvoice({
        cart: [],
        barcodeDraft: '',
        productDraft: '',
        customer: null,
        salesperson: null,
        loyaltyPointsDraft: '',
        paidDraft: '',
        paymentMethod: 'cash',
        businessDateDraft: '',
        discountType: 'amount',
        discountDraft: '',
        notesDraft: '',
      });

      if (invoices.length === 1) {
        updateActiveInvoice({
          cart: [],
          barcodeDraft: '',
          productDraft: '',
          customer: null,
          salesperson: null,
          loyaltyPointsDraft: '',
          paidDraft: '',
          paymentMethod: 'cash',
          businessDateDraft: '',
          discountType: 'amount',
          discountDraft: '',
          notesDraft: '',
        });

        clearSalesDraftStorage();
      } else {
        const remainingInvoices = invoices.filter(
          (invoice) => invoice.id !== activeInvoiceId,
        );

        setInvoices(remainingInvoices);
        setActiveInvoiceId(remainingInvoices[0].id);
      }

      if (wasEditing) {
        const freshInvoice = createInvoice(nextInvoiceId);

        setInvoices([freshInvoice]);

        setActiveInvoiceId(freshInvoice.id);

        setNextInvoiceId((prev) => prev + 1);

        setSplitPaymentEnabled(false);

        setSplitPaymentDrafts({});

        clearSalesDraftStorage();
      }

      const licenseData = await window.api.getLicenseStatus();

      setStoreInfo({
        name: licenseData.app_name || 'اسم المحل',
        address: '',
        phone: '',
      });

      setProductResults([]);
      setDropdownRect(null);
      setCustomerSearch('');
      void loadCustomers('');
      setTimeout(focusMainInput, 0);
    } catch (error) {
      console.error(error);
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'حدث خطأ أثناء حفظ الفاتورة';
      if (discountApproval) setDiscountOverrideError(message);
      showMessage('error', message);
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    const requestId = ++productSearchRequestIdRef.current;

    const q = activeInvoice.productDraft.trim();

    if (!q) {
      setProductResults([]);
      setDropdownRect(null);

      return;
    }

    updateDropdownPosition();

    const handle = window.setTimeout(() => {
      void window.api
        .searchSaleVariants({
          query: q,

          categoryId: saleCategoryFilter,

          limit: 30,
        })
        .then((results) => {
          if (requestId !== productSearchRequestIdRef.current) {
            return;
          }

          setProductResults(Array.isArray(results) ? results : []);

          updateDropdownPosition();
        })
        .catch((error) => {
          if (requestId !== productSearchRequestIdRef.current) {
            return;
          }

          console.error('Search failed:', error);

          setProductResults([]);
          setDropdownRect(null);
        });
    }, 140);

    return () => {
      window.clearTimeout(handle);
    };
  }, [
    activeInvoice.productDraft,
    activeInvoiceId,
    saleCategoryFilter,
    catalogVersion,
  ]);

  useEffect(() => {
    function handleReposition() {
      if (productResults.length > 0) updateDropdownPosition();
    }

    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);

    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [productResults.length]);

  useEffect(() => {
    function handleEscapeDropdowns(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;

      // الـModals لها أولوية.
      if (
        showAddCustomerModal ||
        showPaymentModal ||
        showHoldSaleModal ||
        showHeldSalesModal ||
        creditOverride ||
        discountOverride ||
        receiptData
      ) {
        return;
      }

      if (!customerDropdownOpen && productResults.length === 0) {
        return;
      }

      event.preventDefault();

      setCustomerDropdownOpen(false);
      setProductResults([]);
      setDropdownRect(null);
    }

    document.addEventListener('keydown', handleEscapeDropdowns);

    return () => {
      document.removeEventListener('keydown', handleEscapeDropdowns);
    };
  }, [
    customerDropdownOpen,
    productResults.length,
    showAddCustomerModal,
    showPaymentModal,
    showHoldSaleModal,
    showHeldSalesModal,
    creditOverride,
    discountOverride,
    receiptData,
  ]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (
        document.querySelector(
          'dialog.erp-receipt-history[open], dialog.erp-tracked-receipt-dialog[open]',
        )
      )
        return;
      if (e.key === 'F12' && receiptData) {
        e.preventDefault();
        e.stopPropagation();

        if (!printingReceipt) {
          void printReceipt();
        }

        return;
      }

      // نافذة موافقة الخصم بتتعامل مع مفاتيحها بنفسها.
      if (discountOverride) return;

      if (creditOverride) {
        if (e.key === 'Escape') {
          e.preventDefault();

          closeCreditOverride();
        }

        return;
      }

      if (showHoldSaleModal) {
        if (e.key === 'Escape') {
          e.preventDefault();

          setShowHoldSaleModal(false);

          setHoldTitleDraft('');

          setTimeout(focusMainInput, 0);
        }

        return;
      }

      if (showHeldSalesModal) {
        if (e.key === 'Escape') {
          e.preventDefault();

          if (pendingResumeHeldSaleId !== null) {
            setPendingResumeHeldSaleId(null);
            return;
          }

          if (pendingDeleteHeldSaleId !== null) {
            setPendingDeleteHeldSaleId(null);

            return;
          }

          setShowHeldSalesModal(false);

          setTimeout(focusMainInput, 0);
        }

        return;
      }

      if (showAddCustomerModal || receiptData) return;

      if (e.key === 'F8') {
        e.preventDefault();

        if (!editingSaleId && !saving && !openingCashDrawer) {
          void handleOpenCashDrawer('manual', null, true);
        }

        return;
      }

      if (showPaymentModal) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setShowPaymentModal(false);
          return;
        }

        if (e.key === 'F12') {
          e.preventDefault();
          if (!saving) void saveSale();
          return;
        }

        return;
      }

      if (e.key === 'F5') {
        e.preventDefault();
        firstQtyInputRef.current?.focus();
        firstQtyInputRef.current?.select();
        return;
      }

      if (e.key === 'F6') {
        e.preventDefault();

        if (barcodeMode) {
          barcodeInputRef.current?.focus();
          barcodeInputRef.current?.select();
        } else {
          productInputRef.current?.focus();
          productInputRef.current?.select();
        }

        return;
      }

      if (e.key === 'F9') {
        e.preventDefault();

        if (!editingSaleId) {
          addInvoice();
        }

        return;
      }

      if (e.key === 'F12') {
        e.preventDefault();
        if (!saving) void openPaymentModal();
      }
    }

    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [
    activeInvoiceId,
    activeInvoice,
    subTotal,
    saving,
    barcodeMode,
    showAddCustomerModal,
    showPaymentModal,
    receiptData,
    printingReceipt,
    grandTotal,
    redeemPoints,
    loyaltyDiscountValue,
    normalDiscountValue,
    paidAmount,
    changeAmount,
    remainingAmount,
    paymentStatus,
    requestedRedeemPoints,
    maxRedeemPoints,
    openingCashDrawer,
    editingSaleId,
    showHoldSaleModal,
    showHeldSalesModal,
    pendingDeleteHeldSaleId,
    pendingResumeHeldSaleId,
    creditOverride,
    discountOverride,
  ]);

  useEffect(() => {
    if (requestedEditSaleId > 0) {
      clearSalesDraftStorage();

      setSalesDraftHydrated(true);

      return;
    }
    try {
      /*
       * Global draft القديم ممنوع
       * ينتقل بين المستخدمين.
       */
      localStorage.removeItem(SALES_DRAFT_STORAGE_BASE);

      if (!salesDraftStorageKey) {
        setSalesDraftHydrated(true);
        return;
      }

      const raw = readUserScopedDraft(
        localStorage,
        SALES_DRAFT_STORAGE_BASE,
        user?.id,
      );

      if (!raw) {
        setSalesDraftHydrated(true);
        return;
      }

      const parsed = JSON.parse(raw);
      const loadedInvoices = Array.isArray(parsed?.invoices)
        ? parsed.invoices
            .map((invoice: any, index: number) =>
              normalizeInvoiceDraft(invoice, index + 1),
            )
            .filter((invoice: InvoiceTab) => invoice.id > 0)
        : [];

      if (loadedInvoices.length > 0) {
        const validIds = loadedInvoices.map(
          (invoice: InvoiceTab) => invoice.id,
        );
        const requestedActiveId = Number(
          parsed?.activeInvoiceId || loadedInvoices[0].id,
        );
        const nextIdFromDraft = Number(parsed?.nextInvoiceId || 0);
        const maxId = Math.max(...validIds);

        setInvoices(loadedInvoices);
        setActiveInvoiceId(
          validIds.includes(requestedActiveId)
            ? requestedActiveId
            : loadedInvoices[0].id,
        );
        setNextInvoiceId(Math.max(nextIdFromDraft, maxId + 1, 2));
        setBarcodeMode(parsed?.barcodeMode === false ? false : true);
      }
    } catch (error) {
      console.error('Failed to restore sales draft:', error);
      clearSalesDraftStorage();
    } finally {
      setSalesDraftHydrated(true);
    }
  }, [requestedEditSaleId, salesDraftStorageKey, user?.id]);

  useEffect(() => {
    if (!salesDraftHydrated) return;

    if (editingSaleId) {
      clearSalesDraftStorage();

      return;
    }

    const hasDraft =
      invoices.length > 1 ||
      invoices.some(
        (invoice) =>
          invoice.cart.length > 0 ||
          invoice.customer ||
          invoice.barcodeDraft.trim() ||
          invoice.productDraft.trim(),
      );

    if (!hasDraft) {
      clearSalesDraftStorage();
      return;
    }

    if (!salesDraftStorageKey) {
      return;
    }

    const handle = window.setTimeout(() => {
      writeUserScopedDraft(
        localStorage,
        SALES_DRAFT_STORAGE_BASE,
        user?.id,
        JSON.stringify({
          version: 2,

          invoices: invoices.map(serializeInvoiceDraft),

          activeInvoiceId,

          nextInvoiceId,

          barcodeMode,

          savedAt: new Date().toISOString(),
        }),
      );
    }, 250);

    return () => {
      window.clearTimeout(handle);
    };
  }, [
    salesDraftHydrated,
    invoices,
    activeInvoiceId,
    nextInvoiceId,
    barcodeMode,
    editingSaleId,
    salesDraftStorageKey,
    user?.id,
  ]);

  useEffect(() => {
    function flushLatestSalesDraft() {
      const snapshot = latestSalesDraftRef.current;

      if (!snapshot?.hydrated) {
        return;
      }

      localStorage.removeItem(SALES_DRAFT_STORAGE_BASE);

      if (!snapshot.storageKey) {
        return;
      }

      if (snapshot.editingSaleId) {
        localStorage.removeItem(snapshot.storageKey);

        return;
      }

      const hasDraft =
        snapshot.invoices.length > 1 ||
        snapshot.invoices.some(
          (invoice) =>
            invoice.cart.length > 0 ||
            invoice.customer ||
            invoice.barcodeDraft.trim() ||
            invoice.productDraft.trim(),
        );

      if (!hasDraft) {
        localStorage.removeItem(snapshot.storageKey);

        return;
      }

      writeUserScopedDraft(
        localStorage,

        SALES_DRAFT_STORAGE_BASE,

        snapshot.userId,

        JSON.stringify({
          version: 2,

          invoices: snapshot.invoices.map(serializeInvoiceDraft),

          activeInvoiceId: snapshot.activeInvoiceId,

          nextInvoiceId: snapshot.nextInvoiceId,

          barcodeMode: snapshot.barcodeMode,

          savedAt: new Date().toISOString(),
        }),
      );
    }

    window.addEventListener('pagehide', flushLatestSalesDraft);

    return () => {
      window.removeEventListener('pagehide', flushLatestSalesDraft);

      flushLatestSalesDraft();
    };
  }, []);

  useEffect(() => {
    const timedPromotions = activePromotions.filter(
      (promotion) => promotion.ends_at != null,
    );

    if (timedPromotions.length === 0) {
      return;
    }

    const checkExpiry = async () => {
      const expired = timedPromotions.some(
        (promotion) => Number(promotion.ends_at) <= Date.now(),
      );

      if (!expired) {
        return;
      }

      try {
        const fresh = await window.api.getActivePromotions();

        setActivePromotions(Array.isArray(fresh) ? fresh : []);
      } catch {
        setActivePromotions([]);
      }

      setShowPaymentModal(false);

      showMessage(
        'error',
        'انتهت مدة أحد العروض. راجع الإجمالي وافتح الدفع مرة أخرى',
      );
    };

    void checkExpiry();

    const timer = window.setInterval(() => {
      void checkExpiry();
    }, 1000);

    window.addEventListener('focus', checkExpiry);

    return () => {
      window.clearInterval(timer);

      window.removeEventListener('focus', checkExpiry);
    };
  }, [activePromotions]);

  useEffect(() => {
    window.focus();
    void loadCustomers('');
    void loadSalespeople();
    void loadLoyaltySettings();
    void loadHeldSales();

    void window.api
      .getActivePromotions()
      .then((promotions) => {
        setActivePromotions(Array.isArray(promotions) ? promotions : []);
      })
      .catch((error) => {
        console.error('Failed to load active promotions:', error);

        setActivePromotions([]);
      });

    void window.api
      .getCategories()
      .then((data) => setCategories(Array.isArray(data) ? data : []))
      .catch((error) => {
        console.error('Failed to load categories:', error);
        setCategories([]);
      });

    setTimeout(focusMainInput, 100);
  }, []);

  useEffect(() => {
    const element = pageRef.current;

    if (!element) return;

    function updateCompact(width: number) {
      setIsCompact(width <= 980);
    }

    updateCompact(element.getBoundingClientRect().width);

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        updateCompact(entry.contentRect.width);
      }
    });

    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!customerDropdownOpen) {
      return;
    }

    const handle = window.setTimeout(() => {
      void loadCustomers(customerSearch);
    }, 160);

    return () => {
      window.clearTimeout(handle);
    };
  }, [customerSearch, customerDropdownOpen]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;

      if (
        customerWrapperRef.current &&
        !customerWrapperRef.current.contains(target)
      ) {
        setCustomerDropdownOpen(false);
      }

      if (
        salespersonWrapperRef.current &&
        !salespersonWrapperRef.current.contains(target)
      ) {
        setSalespersonDropdownOpen(false);
      }
    }

    document.addEventListener('mousedown', handleClickOutside);

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  function updateDiscountDraft(value: string) {
    const raw = Number(value || 0);
    const discountNumber = Number.isFinite(raw) ? Math.max(0, raw) : 0;

    let nextDiscountValue = 0;

    if (activeInvoice.discountType === 'percent') {
      const percent = Math.min(discountNumber, 100);
      nextDiscountValue = Math.min(
        totalAfterPromotion,
        (totalAfterPromotion * percent) / 100,
      );
    } else {
      nextDiscountValue = Math.min(totalAfterPromotion, discountNumber);
    }

    const nextGrandTotal = Math.max(
      0,
      totalAfterPromotion - nextDiscountValue - loyaltyDiscountValue,
    );

    updateActiveInvoice({
      discountDraft: value,
      paidDraft: String(roundMoney(nextGrandTotal)),
    });
  }

  function changeDiscountType(type: 'amount' | 'percent') {
    const raw = Number(activeInvoice.discountDraft || 0);
    const value = Number.isFinite(raw) ? Math.max(0, raw) : 0;

    let nextDiscountValue = 0;

    if (type === 'percent') {
      nextDiscountValue = Math.min(
        totalAfterPromotion,
        (totalAfterPromotion * Math.min(value, 100)) / 100,
      );
    } else {
      nextDiscountValue = Math.min(totalAfterPromotion, value);
    }

    const nextGrandTotal = Math.max(
      0,
      totalAfterPromotion - nextDiscountValue - loyaltyDiscountValue,
    );

    updateActiveInvoice({
      discountType: type,
      paidDraft: String(roundMoney(nextGrandTotal)),
    });
  }

  return (
    <div
      className="sales-responsive-page"
      ref={pageRef}
      onMouseDown={handlePageMouseDown}
      style={{
        display: 'grid',
        gap: '18px',
        minHeight: 0,
        width: '100%',
        maxWidth: '100%',
        overflow: 'hidden',
      }}
    >
      {pageMessage && (
        <div
          style={{
            position: 'fixed',
            top: '24px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 2147483647,
            padding: '12px 18px',
            borderRadius: '14px',
            background:
              pageMessage.type === 'error'
                ? 'rgba(239,68,68,0.95)'
                : 'rgba(16,185,129,0.95)',
            color: '#fff',
            fontWeight: 800,
            boxShadow: '0 18px 40px rgba(0,0,0,0.35)',
            pointerEvents: 'none',
          }}
        >
          {pageMessage.text}
        </div>
      )}

      {showHeldSalesModal && pendingResumeHeldSaleId !== null && (
        <div
          role="alertdialog"
          aria-labelledby="held-resume-title"
          aria-describedby="held-resume-description"
          style={{
            position: 'fixed',
            top: '24px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 100006,
            width: '460px',
            maxWidth: 'calc(100vw - 24px)',
            maxHeight: 'calc(100dvh - 48px)',
            overflowY: 'auto',
            boxSizing: 'border-box',
            padding: '16px',
            borderRadius: '14px',
            border: '1px solid rgba(245,158,11,0.55)',
            background: 'var(--bg-soft)',
            color: 'var(--text)',
            boxShadow: 'var(--shadow-lg)',
            direction: 'rtl',
            display: 'grid',
            gap: '12px',
          }}
        >
          <strong id="held-resume-title" style={{ fontSize: '15px' }}>
            {
              '\u26a0\ufe0f \u0627\u0633\u062a\u0643\u0645\u0627\u0644 \u0627\u0644\u0641\u0627\u062a\u0648\u0631\u0629 \u0627\u0644\u0645\u0639\u0644\u0642\u0629'
            }
          </strong>

          <div
            id="held-resume-description"
            style={{
              fontSize: '13px',
              color: 'var(--muted)',
              lineHeight: 1.8,
            }}
          >
            {
              '\u0633\u064a\u062a\u0645 \u0627\u0633\u062a\u062e\u062f\u0627\u0645 \u0623\u0633\u0639\u0627\u0631 \u0627\u0644\u0628\u064a\u0639 \u0648\u0627\u0644\u062e\u0635\u0648\u0645\u0627\u062a \u0627\u0644\u062d\u0627\u0644\u064a\u0629\u060c \u0648\u0642\u062f \u062a\u062e\u062a\u0644\u0641 \u0639\u0646 \u0648\u0642\u062a \u062a\u0639\u0644\u064a\u0642 \u0627\u0644\u0641\u0627\u062a\u0648\u0631\u0629.'
            }
          </div>

          <div
            style={{
              display: 'flex',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <button
              type="button"
              disabled={
                resumingHeldSaleId !== null || deletingHeldSaleId !== null
              }
              onClick={() => {
                const id = pendingResumeHeldSaleId;
                setPendingResumeHeldSaleId(null);
                void resumeHeldSale(id);
              }}
              style={{
                ...primaryButtonStyle,
                flex: '1 1 140px',
                minHeight: '44px',
              }}
            >
              {
                '\u0627\u0633\u062a\u0643\u0645\u0627\u0644 \u0627\u0644\u0641\u0627\u062a\u0648\u0631\u0629'
              }
            </button>

            <button
              type="button"
              onClick={() => setPendingResumeHeldSaleId(null)}
              style={{
                ...secondaryOutlineButtonStyle,
                minHeight: '44px',
                flex: '1 1 90px',
              }}
            >
              {'\u0625\u0644\u063a\u0627\u0621'}
            </button>
          </div>
        </div>
      )}

      {pendingDeleteHeldSale && (
        <div
          role="alertdialog"
          className="sales-held-delete-confirm"
          aria-live="assertive"
          style={{
            position: 'fixed',

            top: '82px',

            left: '50%',

            transform: 'translateX(-50%)',

            zIndex: 100005,

            width: '430px',

            maxWidth: 'calc(100vw - 24px)',

            padding: '14px 16px',

            borderRadius: '14px',

            border: '1px solid rgba(239,68,68,0.45)',

            background: 'rgba(30,41,59,0.98)',

            boxShadow: '0 18px 50px rgba(0,0,0,0.50)',

            color: '#fff',

            direction: 'rtl',

            display: 'grid',

            gap: '12px',
          }}
        >
          <div
            style={{
              display: 'grid',
              gap: '4px',
            }}
          >
            <strong
              style={{
                color: '#fca5a5',
                fontSize: '14px',
              }}
            >
              تأكيد حذف الفاتورة المعلقة
            </strong>

            <span
              style={{
                color: '#cbd5e1',
                fontSize: '12px',
              }}
            >
              هل تريد حذف
              {' "'}
              {pendingDeleteHeldSale.title}
              {'" '}
              نهائيًا؟
            </span>
          </div>

          <div
            style={{
              display: 'flex',

              gap: '8px',

              justifyContent: 'flex-start',
            }}
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void discardHeldSale(pendingDeleteHeldSale.id)}
              disabled={deletingHeldSaleId !== null}
              style={{
                ...secondaryOutlineButtonStyle,

                minWidth: '105px',

                borderColor: 'rgba(239,68,68,0.55)',

                background: 'rgba(239,68,68,0.14)',

                color: '#fecaca',

                opacity: deletingHeldSaleId !== null ? 0.6 : 1,
              }}
            >
              {deletingHeldSaleId === pendingDeleteHeldSale.id
                ? 'جاري الحذف...'
                : 'تأكيد الحذف'}
            </button>

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPendingDeleteHeldSaleId(null)}
              disabled={deletingHeldSaleId !== null}
              style={secondaryOutlineButtonStyle}
            >
              إلغاء
            </button>
          </div>
        </div>
      )}

      {editingSaleId && (
        <div
          style={{
            marginBottom: '14px',
            padding: '14px 16px',

            borderRadius: '14px',

            border: '1px solid rgba(59,130,246,0.45)',

            background: 'rgba(59,130,246,0.10)',

            display: 'flex',

            alignItems: 'center',

            justifyContent: 'space-between',

            gap: '12px',

            flexWrap: 'wrap',

            direction: 'rtl',
          }}
        >
          <div
            style={{
              display: 'grid',
              gap: '4px',
            }}
          >
            <strong
              style={{
                color: '#93c5fd',
                fontSize: '16px',
              }}
            >
              تعديل الفاتورة
              {' #'}
              {editingSaleId}
            </strong>

            <span
              style={{
                color: '#cbd5e1',
                fontSize: '12px',
              }}
            >
              سيتم الاحتفاظ بنفس رقم الفاتورة وتحديث المخزون والحسابات تلقائيًا
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              const freshInvoice = createInvoice(1);

              /*
               * مهم:
               * نصفر فاتورة التعديل نفسها قبل إنهاء edit mode،
               * عشان ما تتحفظش كـ draft بيع عادي.
               */
              setInvoices([freshInvoice]);

              setActiveInvoiceId(freshInvoice.id);

              setNextInvoiceId(2);

              setProductResults([]);
              setDropdownRect(null);
              setCustomerSearch('');

              setSplitPaymentEnabled(false);
              setSplitPaymentDrafts({});

              setShowPaymentModal(false);
              setReceiptData(null);

              clearInvoiceEditState();

              clearSalesDraftStorage();

              navigate('/invoices');
            }}
            style={{
              ...secondaryOutlineButtonStyle,

              width: 'auto',

              minWidth: '190px',

              height: '40px',

              minHeight: '40px',

              padding: '0 18px',

              whiteSpace: 'nowrap',

              flexShrink: 0,
            }}
          >
            إلغاء التعديل والعودة للسجل
          </button>
        </div>
      )}

      <div
        className="glass-card sales-invoice-toolbar"
        style={{
          borderRadius: '18px',
          padding: '14px',
          display: 'grid',
          gridTemplateColumns: isCompact ? '1fr' : 'auto minmax(0, 1fr)',
          gap: '12px',
          direction: 'ltr',
          overflow: 'hidden',
          maxWidth: '100%',
          minWidth: 0,
        }}
      >
        <div
          className="sales-toolbar-actions"
          style={{
            display: 'flex',
            gap: '10px',
            flexWrap: isCompact ? 'wrap' : 'nowrap',
            width: isCompact ? '100%' : undefined,
            justifySelf: isCompact ? 'stretch' : 'start',
          }}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={addInvoice}
            disabled={Boolean(editingSaleId)}
            title={
              editingSaleId ? 'أنهِ تعديل الفاتورة الحالية أولًا' : undefined
            }
            style={{
              ...primaryButtonStyle,
              width: isCompact ? '100%' : undefined,

              opacity: editingSaleId ? 0.45 : 1,

              cursor: editingSaleId ? 'not-allowed' : 'pointer',
            }}
          >
            {editingSaleId ? 'التعديل جارٍ...' : '+ فاتورة جديدة F9'}
          </button>

          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void openHeldSalesModal()}
            disabled={Boolean(editingSaleId) || saving}
            style={{
              ...secondaryOutlineButtonStyle,

              minWidth: isCompact ? '100%' : '165px',

              width: isCompact ? '100%' : undefined,

              borderColor: 'rgba(245,158,11,0.45)',

              color: '#fcd34d',

              opacity: editingSaleId || saving ? 0.45 : 1,

              cursor: editingSaleId || saving ? 'not-allowed' : 'pointer',
            }}
          >
            {loadingHeldSales
              ? 'جاري التحميل...'
              : `الفواتير المعلقة${
                  heldSales.length > 0 ? ` (${heldSales.length})` : ''
                }`}
          </button>

          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void handleOpenCashDrawer('manual', null, true)}
            disabled={Boolean(editingSaleId) || openingCashDrawer || saving}
            style={{
              ...secondaryOutlineButtonStyle,
              minWidth: isCompact ? '100%' : '130px',
              width: isCompact ? '100%' : undefined,
              borderColor: 'rgba(34,197,94,0.45)',
              color: '#86efac',
              opacity: editingSaleId || openingCashDrawer || saving ? 0.45 : 1,

              cursor:
                editingSaleId || openingCashDrawer || saving
                  ? 'not-allowed'
                  : 'pointer',
            }}
          >
            {editingSaleId
              ? 'فتح الدرج غير متاح أثناء التعديل'
              : openingCashDrawer
                ? 'جاري الفتح...'
                : 'فتح الدرج F8'}
          </button>
        </div>

        <div
          className="sales-invoice-tabs"
          style={{
            display: 'flex',
            gap: '8px',
            flexWrap: 'wrap',
            direction: 'rtl',
            overflowX: 'visible',
            maxWidth: '100%',
            width: '100%',
            paddingBottom: '4px',
            minWidth: 0,
          }}
        >
          {invoices.map((invoice) => {
            const active = invoice.id === activeInvoiceId;

            return (
              <div
                key={invoice.id}
                onClick={() => {
                  if (editingSaleId) {
                    return;
                  }

                  setActiveInvoiceId(invoice.id);
                  setProductResults([]);
                  setDropdownRect(null);
                  setCustomerSearch('');
                  setTimeout(focusMainInput, 0);
                }}
                style={{
                  minWidth: '130px',
                  height: '50px',
                  borderRadius: '12px',
                  border: active
                    ? '1px solid #7c3aed'
                    : '1px solid rgba(255,255,255,0.08)',
                  background: active
                    ? 'rgba(124,58,237,0.12)'
                    : 'rgba(255,255,255,0.04)',
                  color: '#fff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '0 12px',
                  cursor: 'pointer',
                  fontWeight: 700,
                }}
              >
                <span>{invoice.title}</span>

                {!editingSaleId && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeInvoice(invoice.id);
                    }}
                    style={miniCloseButtonStyle}
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div
        className="glass-card sales-invoice-panel"
        style={{
          borderRadius: '18px',
          padding: isCompact ? '14px' : '28px',
          minHeight: 0,
          width: '100%',
          maxWidth: '100%',
          overflow: 'hidden',
          boxSizing: 'border-box',
        }}
      >
        <h2 style={{ margin: '0 0 24px', textAlign: 'right' }}>فاتورة بيع</h2>

        {effectivePromotions.length > 0 && (
          <div
            style={{
              marginBottom: '16px',

              padding: '12px 14px',

              borderRadius: '12px',

              background: 'rgba(34,197,94,0.10)',

              border: '1px solid rgba(34,197,94,0.30)',

              display: 'grid',

              gap: '6px',

              direction: 'rtl',
            }}
          >
            <strong
              style={{
                color: '#86efac',
              }}
            >
              🎁 العروض الفعالة
            </strong>

            <span>
              {effectivePromotions
                .map((promotion) => promotion.name)
                .join(' • ')}
            </span>

            <span>
              {promotionDiscountValue > 0
                ? `إجمالي خصومات العروض: ${money(promotionDiscountValue)} ج.م`
                : 'العروض الحالية لا تنطبق على أصناف الفاتورة'}
            </span>
          </div>
        )}

        <div
          className="sales-customer-controls"
          style={{
            display: 'grid',
            gridTemplateColumns: isCompact
              ? '1fr'
              : 'minmax(280px, 1fr) minmax(220px, 300px) auto',
            alignItems: 'center',
            gap: '16px',
            marginBottom: '20px',
            maxWidth: '100%',
            minWidth: 0,
          }}
        >
          <div
            ref={customerWrapperRef}
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              width: isCompact ? '100%' : '420px',
              maxWidth: '100%',
              minWidth: 0,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                direction: 'ltr',
                width: '100%',
                minWidth: 0,
                height: '46px',
                borderRadius: '12px',
                border: customerDropdownOpen
                  ? '1px solid rgba(124,58,237,0.65)'
                  : '1px solid rgba(255,255,255,0.08)',
                background: 'rgba(255,255,255,0.04)',
                boxShadow: customerDropdownOpen
                  ? '0 0 0 3px rgba(124,58,237,0.16)'
                  : 'inset 0 1px 0 rgba(255,255,255,0.03)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  paddingLeft: '8px',
                  paddingRight: '6px',
                }}
              >
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={openAddCustomerModal}
                  style={roundAddButtonStyle}
                >
                  +
                </button>

                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setCustomerDropdownOpen((prev) => !prev)}
                  style={{
                    width: '22px',
                    height: '22px',
                    minWidth: '22px',
                    border: 'none',
                    background: 'transparent',
                    color: '#94a3b8',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    padding: 0,
                    transform: customerDropdownOpen
                      ? 'rotate(180deg)'
                      : 'rotate(0deg)',
                    transition: 'transform 0.18s ease',
                  }}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 20 20"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                  >
                    <path
                      className="erp-dropdown-arrow-icon"
                      d="M3 5 L17 5 L10 16 Z"
                    />
                  </svg>
                </button>
              </div>

              <div
                style={{
                  width: '1px',
                  alignSelf: 'stretch',
                  background: 'rgba(255,255,255,0.06)',
                }}
              />

              <input
                type="text"
                placeholder="اختر عميل"
                className="customer-select-input"
                value={customerSearch || activeInvoice.customer?.name || ''}
                onFocus={() => setCustomerDropdownOpen(true)}
                onChange={(e) => {
                  setCustomerSearch(e.target.value);
                  setCustomerDropdownOpen(true);
                }}
                style={{
                  flex: 1,
                  height: '100%',
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  padding: '0 14px',
                  textAlign: 'right',
                  direction: 'rtl',
                  color: '#e5e7eb',
                  fontSize: '14px',
                }}
              />

              {activeInvoice.customer && !customerSearch && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={clearCustomer}
                  title="إزالة العميل"
                  style={clearButtonStyle}
                >
                  ×
                </button>
              )}
            </div>

            {customerDropdownOpen && (
              <div
                className="theme-popover theme-dropdown"
                style={{
                  position: 'absolute',
                  top: '54px',
                  left: 0,
                  width: '100%',
                  minWidth: 0,
                  maxHeight: '260px',
                  overflowY: 'auto',
                  borderRadius: '14px',
                  border: '1px solid rgba(255,255,255,0.10)',
                  background: '#111827',
                  zIndex: 99999,
                  boxShadow: '0 22px 50px rgba(0,0,0,0.45)',
                  padding: '6px',
                }}
              >
                {loadingCustomers ? (
                  <div style={emptyDropdownStyle}>جاري تحميل العملاء...</div>
                ) : customers.length === 0 ? (
                  <div style={emptyDropdownStyle}>لا يوجد عملاء</div>
                ) : (
                  customers.map((customer) => (
                    <button
                      key={customer.id}
                      data-selected={activeInvoice.customer?.id === customer.id}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => selectCustomer(customer)}
                      style={{
                        width: '100%',
                        border: 'none',
                        borderRadius: '10px',
                        background:
                          activeInvoice.customer?.id === customer.id
                            ? 'rgba(124,58,237,0.20)'
                            : 'transparent',
                        color: '#fff',
                        padding: '12px',
                        cursor: 'pointer',
                        textAlign: 'right',
                        direction: 'rtl',
                        display: 'grid',
                        gap: '5px',
                      }}
                    >
                      <strong>{customer.name}</strong>

                      <span style={{ color: '#94a3b8', fontSize: '12px' }}>
                        {customer.phone || 'بدون رقم'} •{' '}
                        {customer.points_balance || 0} نقطة
                      </span>
                    </button>
                  ))
                )}

                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={openAddCustomerModal}
                  style={{
                    width: '100%',
                    marginTop: '6px',
                    border: '1px dashed rgba(124,58,237,0.65)',
                    borderRadius: '10px',
                    background: 'rgba(124,58,237,0.10)',
                    color: '#c4b5fd',
                    padding: '12px',
                    cursor: 'pointer',
                    fontWeight: 800,
                  }}
                >
                  + إضافة عميل جديد
                </button>
              </div>
            )}
          </div>

          <div
            ref={salespersonWrapperRef}
            style={{
              position: 'relative',
              width: '100%',
              minWidth: 0,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                direction: 'ltr',
                width: '100%',
                minWidth: 0,
                height: '46px',
                borderRadius: '12px',

                border: salespersonDropdownOpen
                  ? '1px solid rgba(124,58,237,0.65)'
                  : '1px solid rgba(255,255,255,0.08)',

                background: 'rgba(255,255,255,0.04)',

                boxShadow: salespersonDropdownOpen
                  ? '0 0 0 3px rgba(124,58,237,0.16)'
                  : 'inset 0 1px 0 rgba(255,255,255,0.03)',

                overflow: 'hidden',
                transition: 'all 0.18s ease',
              }}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setSalespersonDropdownOpen((prev) => !prev);

                  setCustomerDropdownOpen(false);
                }}
                style={{
                  width: '38px',
                  height: '100%',
                  border: 'none',
                  background: 'transparent',
                  color: '#94a3b8',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 20 20"
                  fill="none"
                  style={{
                    transform: salespersonDropdownOpen
                      ? 'rotate(180deg)'
                      : 'rotate(0deg)',

                    transition: 'transform 0.18s ease',
                  }}
                >
                  <path
                    className="erp-dropdown-arrow-icon"
                    d="M3 5 L17 5 L10 16 Z"
                  />
                </svg>
              </button>

              <div
                style={{
                  width: '1px',
                  alignSelf: 'stretch',
                  background: 'rgba(255,255,255,0.06)',
                }}
              />

              <input
                type="text"
                placeholder="اختر البائع"
                value={
                  salespersonSearch || activeInvoice.salesperson?.name || ''
                }
                onFocus={() => {
                  setSalespersonDropdownOpen(true);

                  setCustomerDropdownOpen(false);
                }}
                onChange={(e) => {
                  setSalespersonSearch(e.target.value);

                  setSalespersonDropdownOpen(true);
                }}
                style={{
                  flex: 1,
                  height: '100%',
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  padding: '0 12px',
                  textAlign: 'right',
                  direction: 'rtl',
                  color: '#e5e7eb',
                  fontSize: '14px',
                  minWidth: 0,
                }}
              />

              {activeInvoice.salesperson && !salespersonSearch && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    updateActiveInvoice({
                      salesperson: null,
                    });

                    setSalespersonSearch('');

                    setSalespersonDropdownOpen(false);
                  }}
                  title="إزالة البائع"
                  style={clearButtonStyle}
                >
                  ×
                </button>
              )}
            </div>

            {salespersonDropdownOpen && (
              <div
                className="theme-popover theme-dropdown"
                style={{
                  position: 'absolute',
                  top: '54px',
                  left: 0,
                  width: '100%',
                  minWidth: '220px',
                  maxHeight: '260px',
                  overflowY: 'auto',
                  borderRadius: '14px',

                  border: '1px solid rgba(255,255,255,0.10)',

                  background: '#111827',

                  zIndex: 99999,

                  boxShadow: '0 22px 50px rgba(0,0,0,0.45)',

                  padding: '6px',
                }}
              >
                {loadingSalespeople ? (
                  <div style={emptyDropdownStyle}>جاري تحميل البائعين...</div>
                ) : (
                  <>
                    {salespeople
                      .filter((salesperson) => {
                        const q = salespersonSearch.trim().toLowerCase();

                        if (!q) {
                          return true;
                        }

                        return salesperson.name.toLowerCase().includes(q);
                      })
                      .map((salesperson) => (
                        <button
                          key={salesperson.id}
                          data-selected={
                            activeInvoice.salesperson?.id === salesperson.id
                          }
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            updateActiveInvoice({
                              salesperson,
                            });

                            setSalespersonSearch('');

                            setSalespersonDropdownOpen(false);

                            setTimeout(focusMainInput, 0);
                          }}
                          style={{
                            width: '100%',
                            border: 'none',
                            borderRadius: '10px',

                            background:
                              activeInvoice.salesperson?.id === salesperson.id
                                ? 'rgba(124,58,237,0.20)'
                                : 'transparent',

                            color: '#fff',
                            padding: '12px',
                            cursor: 'pointer',
                            textAlign: 'right',
                            direction: 'rtl',

                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '10px',
                          }}
                        >
                          <strong>{salesperson.name}</strong>

                          {activeInvoice.salesperson?.id === salesperson.id && (
                            <span
                              style={{
                                color: '#a78bfa',
                                fontSize: '12px',
                                fontWeight: 900,
                              }}
                            >
                              ✓
                            </span>
                          )}
                        </button>
                      ))}

                    {salespeople.filter((salesperson) => {
                      const q = salespersonSearch.trim().toLowerCase();

                      if (!q) {
                        return true;
                      }

                      return salesperson.name.toLowerCase().includes(q);
                    }).length === 0 && (
                      <div style={emptyDropdownStyle}>
                        لا يوجد بائع بهذا الاسم
                      </div>
                    )}

                    {!salespersonSearch && !activeInvoice.salesperson && (
                      <div
                        style={{
                          marginTop: '6px',
                          padding: '9px 10px',
                          borderTop: '1px solid rgba(255,255,255,0.07)',

                          color: '#94a3b8',
                          fontSize: '11px',
                          textAlign: 'right',
                          direction: 'rtl',
                        }}
                      >
                        بدون اختيار = البيع يُسجل على الكاشير تلقائيًا
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              color: '#cbd5e1',
              fontWeight: 700,
              whiteSpace: 'nowrap',
            }}
          >
            <span>البيع بالباركود</span>

            <button
              type="button"
              role="switch"
              aria-checked={barcodeMode}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setBarcodeMode((prev) => !prev);
                setProductResults([]);
                setDropdownRect(null);
                setTimeout(focusMainInput, 0);
              }}
              style={{
                width: '48px',
                height: '26px',
                borderRadius: '999px',
                border: 'none',
                padding: '3px',
                cursor: 'pointer',
                background: barcodeMode ? '#2563eb' : '#64748b',
                display: 'flex',
                alignItems: 'center',
                justifyContent: barcodeMode ? 'flex-end' : 'flex-start',
                transition: 'all 0.2s ease',
              }}
            >
              <span
                style={{
                  width: '20px',
                  height: '20px',
                  borderRadius: '50%',
                  background: '#fff',
                  display: 'block',
                  boxShadow: '0 2px 6px rgba(0,0,0,0.25)',
                  transition: 'all 0.2s ease',
                }}
              />
            </button>
          </div>
        </div>

        <div
          className="sales-invoice-summary"
          style={{
            ...summaryStyle,
            display: 'grid',
            gridTemplateColumns: isCompact
              ? 'repeat(2, minmax(0, 1fr))'
              : 'repeat(4, minmax(0, 1fr))',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            عدد الأصناف | <span>{activeInvoice.cart.length}</span>
          </div>
          <div
            style={{
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            الإجمالي قبل الخصم | <span>{money(originalSubTotal)} ج.م</span>
          </div>

          <div
            style={{
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            إجمالي الخصومات | <span>{money(totalDiscountValue)} ج.م</span>
          </div>
          <div
            style={{
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            المطلوب دفعه | <span>{money(grandTotal)} ج.م</span>
          </div>
        </div>

        {activeInvoice.customer && (
          <div style={loyaltyPanelStyle}>
            <div style={{ display: 'grid', gap: '4px' }}>
              <strong>نقاط العميل: {selectedCustomerPoints}</strong>
              <span style={{ color: '#94a3b8', fontSize: '13px' }}>
                {loyaltySettings.loyalty_enabled
                  ? `متاح استخدام حتى ${maxRedeemPoints} نقطة، والعميل سيكسب تقريبًا ${estimatedEarnedPoints} نقطة بعد الحفظ.`
                  : 'نظام نقاط الولاء غير مفعل من الإعدادات.'}
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                flexWrap: 'wrap',
              }}
            >
              <input
                type="number"
                min={0}
                max={maxRedeemPoints}
                disabled={!loyaltyEnabled || maxRedeemPoints === 0}
                placeholder="استخدم نقاط"
                value={activeInvoice.loyaltyPointsDraft}
                onChange={(e) =>
                  updateActiveInvoice({ loyaltyPointsDraft: e.target.value })
                }
                style={{
                  ...tableInputStyle,
                  width: '150px',
                  textAlign: 'center',
                  opacity: !loyaltyEnabled || maxRedeemPoints === 0 ? 0.6 : 1,
                }}
              />

              <div style={{ color: '#bfdbfe', fontWeight: 800 }}>
                الخصم الحالي: {money(loyaltyDiscountValue)} ج.م
              </div>
            </div>
          </div>
        )}

        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-start',
            alignItems: 'center',
            gap: '10px',
            direction: 'rtl',
            marginBottom: '12px',
            flexWrap: 'wrap',
          }}
        >
          <span style={{ color: '#cbd5e1', fontWeight: 800 }}>
            تصنيف المنتجات
          </span>

          <select
            value={saleCategoryFilter}
            onChange={(e) => {
              setSaleCategoryFilter(e.target.value);
              setProductResults([]);
              setDropdownRect(null);
              setTimeout(focusMainInput, 0);
            }}
            style={{
              ...tableInputStyle,
              width: '220px',
              maxWidth: '100%',
            }}
          >
            <option value="all">كل التصنيفات</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>
        </div>

        <div className="sales-cart-container">
          <div className="sales-cart-grid">
            <div className="sales-cart-header" style={tableHeaderStyle}>
              <div></div>
              {barcodeMode && (
                <div style={{ textAlign: 'center' }}>باركود (F6)</div>
              )}
              <div style={{ textAlign: 'center' }}>المنتج</div>
              <div style={{ textAlign: 'center' }}>الكمية (F5)</div>
              <div style={{ textAlign: 'center' }}>السعر</div>
              <div style={{ textAlign: 'center' }}>الإجمالي</div>
            </div>

            {activeInvoice.cart.map((item, index) => (
              <div
                key={item.variant_id}
                className="sales-cart-row"
                style={tableRowStyle}
              >
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => removeLine(item.variant_id)}
                  style={removeButtonStyle}
                >
                  −
                </button>

                {barcodeMode && (
                  <input
                    className="sales-barcode-field"
                    value={item.barcode}
                    title={item.barcode}
                    dir="ltr"
                    readOnly
                    style={tableInputStyle}
                  />
                )}

                <div className="sales-product-cell" style={{ minWidth: 0 }}>
                  <SelectedProductSummary
                    name={item.product_name}
                    category={
                      item.category_name ||
                      categories.find(
                        (category) => category.id === Number(item.category_id),
                      )?.name ||
                      null
                    }
                    size={item.size}
                    color={item.color}
                    price={Number(item.sell_price)}
                    originalPrice={Number(
                      item.original_sell_price ?? item.sell_price,
                    )}
                    showPrice={false}
                  />

                  {item.catalog_available === false && (
                    <div
                      style={{
                        marginTop: '4px',
                        color: '#fca5a5',
                        fontSize: '11px',
                        fontWeight: 800,
                      }}
                    >
                      الصنف غير متاح حاليًا — راجع الفاتورة
                    </div>
                  )}

                  {!editingSaleId &&
                    item.catalog_current_price != null &&
                    roundMoney(item.catalog_current_price) !==
                      roundMoney(Number(item.sell_price)) && (
                      <div
                        style={{
                          marginTop: '4px',
                          color: '#fbbf24',
                          fontSize: '11px',
                          lineHeight: 1.5,
                        }}
                      >
                        سعر الكتالوج الآن: {money(item.catalog_current_price)}
                        {' — '}
                        سعر الفاتورة محفوظ بدون تغيير
                      </div>
                    )}

                  {!editingSaleId &&
                    Number(item.quantity) > Number(item.stock) && (
                      <div
                        style={{
                          marginTop: '4px',
                          color: '#fca5a5',
                          fontSize: '11px',
                          fontWeight: 800,
                        }}
                      >
                        الكمية المطلوبة أكبر من المخزون الحالي
                      </div>
                    )}
                </div>

                <input
                  ref={index === 0 ? firstQtyInputRef : null}
                  type="number"
                  min={1}
                  max={item.stock}
                  value={item.quantity}
                  onChange={(e) =>
                    updateQty(item.variant_id, Number(e.target.value || 1))
                  }
                  style={{
                    ...tableInputStyle,
                    color: '#f43f5e',
                    fontWeight: 800,
                    textAlign: 'center',
                  }}
                />

                <input
                  value={item.sell_price}
                  readOnly
                  style={{
                    ...tableInputStyle,
                    textAlign: 'center',
                  }}
                />

                <strong
                  style={{
                    textAlign: 'center',
                    display: 'block',
                  }}
                >
                  {money(item.quantity * Number(item.sell_price))}
                </strong>
              </div>
            ))}

            <div
              className="sales-cart-row sales-cart-entry"
              style={{
                ...tableRowStyle,
                background: 'rgba(124,58,237,0.10)',
              }}
            >
              <button
                type="button"
                disabled
                style={{
                  ...removeButtonStyle,
                  opacity: 0.4,
                  cursor: 'not-allowed',
                }}
              >
                −
              </button>

              {barcodeMode && (
                <input
                  className="sales-barcode-field"
                  dir="ltr"
                  ref={barcodeInputRef}
                  autoComplete="off"
                  value={activeInvoice.barcodeDraft}
                  onChange={(e) =>
                    updateActiveInvoice({ barcodeDraft: e.target.value })
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleBarcodeEnter();
                    }
                  }}
                  placeholder="باركود"
                  style={tableInputStyle}
                />
              )}

              <input
                ref={productInputRef}
                autoComplete="off"
                value={activeInvoice.productDraft}
                onFocus={updateDropdownPosition}
                onChange={(e) => {
                  updateActiveInvoice({ productDraft: e.target.value });
                  updateDropdownPosition();
                }}
                placeholder="اختر منتج"
                style={{
                  ...tableInputStyle,
                  direction: 'rtl',
                  textAlign: 'right',
                }}
              />

              <strong style={{ textAlign: 'center' }}>1</strong>
              <strong style={{ textAlign: 'center' }}>0.0</strong>
              <strong style={{ textAlign: 'center' }}>0.0</strong>
            </div>
          </div>
        </div>

        <div
          className="sales-bottom-actions"
          style={{
            marginTop: '24px',

            display: 'flex',

            justifyContent: 'flex-start',

            direction: 'rtl',

            maxWidth: '100%',

            gap: '10px',

            flexWrap: 'wrap',
          }}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void openPaymentModal()}
            disabled={saving || activeInvoice.cart.length === 0}
            style={{
              ...secondaryOutlineButtonStyle,

              minWidth: isCompact ? '100%' : '180px',

              width: isCompact ? '100%' : undefined,

              opacity: saving || activeInvoice.cart.length === 0 ? 0.6 : 1,

              cursor:
                saving || activeInvoice.cart.length === 0
                  ? 'not-allowed'
                  : 'pointer',
            }}
          >
            {saving
              ? editingSaleId
                ? 'جاري حفظ التعديل...'
                : 'جاري الحفظ...'
              : editingSaleId
                ? 'F12 / حفظ التعديل'
                : 'F12 / دفع'}
          </button>

          {!editingSaleId && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={openHoldSaleModal}
              disabled={
                saving || holdingSale || activeInvoice.cart.length === 0
              }
              style={{
                ...secondaryOutlineButtonStyle,

                minWidth: isCompact ? '100%' : '180px',

                width: isCompact ? '100%' : undefined,

                borderColor: 'rgba(245,158,11,0.45)',

                color: '#fcd34d',

                opacity:
                  saving || holdingSale || activeInvoice.cart.length === 0
                    ? 0.6
                    : 1,

                cursor:
                  saving || holdingSale || activeInvoice.cart.length === 0
                    ? 'not-allowed'
                    : 'pointer',
              }}
            >
              تعليق الفاتورة
            </button>
          )}
        </div>
      </div>

      {showHoldSaleModal && (
        <div
          className="theme-modal-overlay sales-extra-overlay"
          style={{
            position: 'fixed',

            inset: 0,

            background: 'rgba(0,0,0,0.68)',

            zIndex: 100000,

            display: 'flex',

            alignItems: 'center',

            justifyContent: 'center',

            padding: '20px',
          }}
        >
          <div
            className="theme-modal-card sales-extra-modal sales-hold-modal"
            style={{
              width: '460px',

              maxWidth: '100%',

              borderRadius: '18px',

              border: '1px solid rgba(245,158,11,0.28)',

              background: '#111827',

              boxShadow: '0 28px 80px rgba(0,0,0,0.58)',

              padding: '22px',

              direction: 'rtl',

              color: '#fff',

              display: 'grid',

              gap: '16px',
            }}
          >
            <div
              style={{
                display: 'grid',

                gap: '5px',
              }}
            >
              <h3
                style={{
                  margin: 0,

                  color: '#fcd34d',
                }}
              >
                تعليق الفاتورة
              </h3>

              <span
                style={{
                  color: '#94a3b8',

                  fontSize: '12px',
                }}
              >
                لن يتم خصم مخزون أو تسجيل حركة مالية حتى يتم استكمال البيع.
              </span>
            </div>

            <div
              style={{
                display: 'grid',

                gap: '7px',
              }}
            >
              <span
                style={{
                  color: '#cbd5e1',

                  fontSize: '12px',

                  fontWeight: 800,
                }}
              >
                اسم الفاتورة المعلقة
              </span>

              <input
                autoFocus
                value={holdTitleDraft}
                onChange={(e) => setHoldTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();

                    void holdActiveInvoice();
                  }
                }}
                placeholder="مثال: أحمد - راجع بعد قليل"
                style={{
                  ...tableInputStyle,

                  textAlign: 'right',

                  direction: 'rtl',
                }}
              />
            </div>

            <div
              style={{
                display: 'grid',

                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',

                gap: '8px',
              }}
            >
              <div style={receiptInfoCardStyle}>
                <span>عدد الأصناف</span>

                <strong>{activeInvoice.cart.length}</strong>
              </div>

              <div style={receiptInfoCardStyle}>
                <span>الإجمالي الحالي</span>

                <strong>{money(grandTotal)} ج.م</strong>
              </div>
            </div>

            <div
              style={{
                display: 'flex',

                gap: '10px',

                justifyContent: 'flex-start',

                flexWrap: 'wrap',
              }}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void holdActiveInvoice()}
                disabled={holdingSale}
                style={{
                  ...primaryButtonStyle,

                  opacity: holdingSale ? 0.6 : 1,
                }}
              >
                {holdingSale ? 'جاري التعليق...' : 'تأكيد التعليق'}
              </button>

              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setShowHoldSaleModal(false);

                  setHoldTitleDraft('');

                  setTimeout(focusMainInput, 0);
                }}
                disabled={holdingSale}
                style={secondaryOutlineButtonStyle}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {showHeldSalesModal && (
        <div
          className="theme-modal-overlay sales-extra-overlay"
          style={{
            position: 'fixed',

            inset: 0,

            background: 'rgba(0,0,0,0.68)',

            zIndex: 100000,

            display: 'flex',

            alignItems: 'center',

            justifyContent: 'center',

            padding: '16px',
          }}
        >
          <div
            className="theme-modal-card sales-extra-modal sales-held-modal"
            style={{
              width: '820px',

              maxWidth: 'calc(100vw - 24px)',

              maxHeight: 'calc(100vh - 24px)',

              overflowY: 'auto',

              borderRadius: '20px',

              border: '1px solid rgba(255,255,255,0.10)',

              background: '#111827',

              boxShadow: '0 30px 90px rgba(0,0,0,0.62)',

              padding: '20px',

              direction: 'rtl',

              color: '#fff',

              display: 'grid',

              gap: '16px',
            }}
          >
            <div
              style={{
                display: 'flex',

                alignItems: 'center',

                justifyContent: 'space-between',

                gap: '12px',

                flexWrap: 'wrap',
              }}
            >
              <div
                style={{
                  display: 'grid',

                  gap: '4px',
                }}
              >
                <h3
                  style={{
                    margin: 0,

                    color: '#fcd34d',
                  }}
                >
                  الفواتير المعلقة
                </h3>

                <span
                  style={{
                    color: '#94a3b8',

                    fontSize: '12px',
                  }}
                >
                  {user?.role === 'admin'
                    ? 'يمكنك مشاهدة واستكمال جميع الفواتير المعلقة.'
                    : 'يتم عرض الفواتير التي قمت بتعليقها فقط.'}
                </span>
              </div>

              <div
                style={{
                  display: 'flex',

                  gap: '8px',
                }}
              >
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void loadHeldSales(true)}
                  disabled={loadingHeldSales}
                  style={secondaryOutlineButtonStyle}
                >
                  تحديث
                </button>

                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setPendingResumeHeldSaleId(null);
                    setPendingDeleteHeldSaleId(null);

                    setShowHeldSalesModal(false);

                    setTimeout(focusMainInput, 0);
                  }}
                  style={miniCloseButtonStyle}
                >
                  ×
                </button>
              </div>
            </div>

            {loadingHeldSales ? (
              <div
                style={{
                  padding: '28px',

                  textAlign: 'center',

                  color: '#94a3b8',
                }}
              >
                جاري تحميل الفواتير المعلقة...
              </div>
            ) : heldSales.length === 0 ? (
              <div
                style={{
                  padding: '32px',

                  textAlign: 'center',

                  border: '1px dashed rgba(255,255,255,0.12)',

                  borderRadius: '14px',

                  color: '#94a3b8',
                }}
              >
                لا توجد فواتير معلقة
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',

                  gap: '10px',
                }}
              >
                {heldSales.map((held) => (
                  <div
                    key={held.id}
                    className="sales-held-item"
                    style={{
                      display: 'grid',

                      gridTemplateColumns: isCompact
                        ? '1fr'
                        : 'minmax(0, 1fr) auto',

                      gap: '12px',

                      alignItems: 'center',

                      padding: '14px',

                      borderRadius: '14px',

                      border: '1px solid rgba(255,255,255,0.08)',

                      background: 'rgba(255,255,255,0.035)',
                    }}
                  >
                    <div
                      style={{
                        display: 'grid',

                        gap: '6px',

                        minWidth: 0,
                      }}
                    >
                      <strong
                        style={{
                          fontSize: '15px',

                          color: '#f8fafc',
                        }}
                      >
                        {held.title}
                      </strong>

                      <div
                        style={{
                          display: 'flex',

                          gap: '10px',

                          flexWrap: 'wrap',

                          color: '#94a3b8',

                          fontSize: '12px',
                        }}
                      >
                        <span>العميل: {held.customer_name || 'عميل نقدي'}</span>

                        <span>الأصناف: {held.items_count}</span>

                        <span>الكمية: {Number(held.total_quantity || 0)}</span>

                        <span>
                          الإجمالي التقريبي: {money(held.estimated_sub_total)}{' '}
                          ج.م
                        </span>

                        {user?.role === 'admin' && (
                          <span>الكاشير: {held.cashier_name}</span>
                        )}
                      </div>

                      {held.notes?.trim() && (
                        <span
                          style={{
                            color: '#cbd5e1',

                            fontSize: '12px',
                          }}
                        >
                          ملاحظات: {held.notes}
                        </span>
                      )}
                    </div>

                    <div
                      style={{
                        display: 'flex',

                        gap: '8px',

                        flexWrap: 'wrap',
                      }}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setPendingDeleteHeldSaleId(null);
                          setPendingResumeHeldSaleId(held.id);
                        }}
                        disabled={
                          resumingHeldSaleId !== null ||
                          deletingHeldSaleId !== null
                        }
                        style={{
                          ...primaryButtonStyle,

                          minWidth: '110px',

                          opacity:
                            resumingHeldSaleId !== null ||
                            deletingHeldSaleId !== null
                              ? 0.6
                              : 1,
                        }}
                      >
                        {resumingHeldSaleId === held.id
                          ? 'جاري الاستكمال...'
                          : 'استكمال'}
                      </button>

                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          if (
                            deletingHeldSaleId !== null ||
                            resumingHeldSaleId !== null
                          ) {
                            return;
                          }

                          setPendingResumeHeldSaleId(null);
                          setPendingDeleteHeldSaleId(held.id);
                        }}
                        disabled={
                          resumingHeldSaleId !== null ||
                          deletingHeldSaleId !== null
                        }
                        style={{
                          ...secondaryOutlineButtonStyle,

                          minWidth: '90px',

                          borderColor: 'rgba(239,68,68,0.40)',

                          color: '#fca5a5',

                          opacity:
                            resumingHeldSaleId !== null ||
                            deletingHeldSaleId !== null
                              ? 0.6
                              : 1,
                        }}
                      >
                        {deletingHeldSaleId === held.id
                          ? 'جاري الحذف...'
                          : 'حذف'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {productResults.length > 0 && dropdownRect && (
        <div
          className="theme-popover theme-dropdown sales-product-dropdown"
          style={{
            position: 'fixed',

            top: dropdownRect.top,
            bottom: dropdownRect.bottom,

            left: dropdownRect.left,
            width: dropdownRect.width,

            background: '#111827',

            border: '1px solid rgba(255,255,255,0.10)',

            borderRadius: '12px',

            zIndex: 99998,

            maxHeight: dropdownRect.maxHeight,

            overflowY: 'auto',

            boxShadow: '0 22px 50px rgba(0,0,0,0.45)',
          }}
        >
          {productResults.map((item) => (
            <button
              key={item.variant_id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => addToCart(item)}
              style={{
                width: '100%',
                border: 'none',
                background: 'transparent',
                color: '#fff',
                padding: '13px 14px',
                textAlign: 'right',
                cursor: 'pointer',
                display: 'block',
                fontWeight: 700,
              }}
            >
              <SelectedProductSummary
                variant="dropdown"
                name={item.product_name}
                category={item.category_name}
                size={item.size}
                color={item.color}
                price={Number(item.sell_price)}
                originalPrice={Number(
                  item.original_sell_price ?? item.sell_price,
                )}
              />
            </button>
          ))}
        </div>
      )}

      {receiptData && (
        <div
          className="theme-modal-overlay sales-extra-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.58)',
            zIndex: 100000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
        >
          <div
            className="theme-modal-card sales-extra-modal sales-receipt-modal"
            style={{
              width: '760px',
              maxWidth: '100%',
              maxHeight: '90vh',
              overflowY: 'auto',
              borderRadius: '20px',
              border: '1px solid rgba(255,255,255,0.10)',
              background: '#111827',
              boxShadow: '0 28px 80px rgba(0,0,0,0.58)',
              padding: '22px',
              direction: 'rtl',
              color: '#fff',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: '14px',
                marginBottom: '18px',
              }}
            >
              <div style={{ display: 'grid', gap: '6px' }}>
                <h3 style={{ margin: 0 }}>
                  {receiptWasEdit
                    ? `تم تعديل الفاتورة #${receiptData.sale.id}`
                    : `تم حفظ الفاتورة #${receiptData.sale.id}`}
                </h3>
                <span style={{ color: '#94a3b8', fontSize: '13px' }}>
                  {formatReceiptDate(receiptData.sale.created_at)}
                </span>
              </div>

              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setReceiptData(null);
                  setReceiptWasEdit(false);
                  setTimeout(focusMainInput, 0);
                }}
                style={miniCloseButtonStyle}
              >
                ×
              </button>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: '10px',
                marginBottom: '16px',
              }}
            >
              <div style={receiptInfoCardStyle}>
                <span>العميل</span>
                <strong>{receiptData.sale.customer_name || 'عميل نقدي'}</strong>
              </div>

              <div style={receiptInfoCardStyle}>
                <span>
                  {receiptData.sale.salesperson_name &&
                  !(
                    receiptData.sale.salesperson_user_id != null &&
                    receiptData.sale.user_id != null &&
                    Number(receiptData.sale.salesperson_user_id) ===
                      Number(receiptData.sale.user_id)
                  )
                    ? 'البائع / الكاشير'
                    : receiptData.sale.salesperson_name
                      ? 'الكاشير/البائع'
                      : 'الكاشير'}
                </span>

                <strong>
                  {receiptData.sale.salesperson_name &&
                  !(
                    receiptData.sale.salesperson_user_id != null &&
                    receiptData.sale.user_id != null &&
                    Number(receiptData.sale.salesperson_user_id) ===
                      Number(receiptData.sale.user_id)
                  ) ? (
                    <>
                      {receiptData.sale.salesperson_name}
                      {' / '}
                      {receiptData.sale.cashier_name || '—'}
                    </>
                  ) : (
                    receiptData.sale.salesperson_name ||
                    receiptData.sale.cashier_name ||
                    '—'
                  )}
                </strong>
              </div>

              <div style={receiptInfoCardStyle}>
                <span>طريقة الدفع</span>

                <strong>
                  {receiptData.payments?.length &&
                  receiptData.payments.length > 1
                    ? receiptData.payments
                        .map(
                          (payment) =>
                            `${getPaymentMethodLabel(
                              payment.payment_method,
                            )}: ${money(payment.amount)} ج.م`,
                        )
                        .join(' + ')
                    : getPaymentMethodLabel(
                        receiptData.payments?.[0]?.payment_method ??
                          receiptData.sale.payment_method,
                      )}
                </strong>
              </div>
            </div>

            {receiptData.sale.notes?.trim() && (
              <div
                style={{
                  marginBottom: '16px',
                  padding: '11px 14px',

                  borderRadius: '12px',

                  border: '1px solid rgba(59,130,246,0.22)',

                  background: 'rgba(59,130,246,0.07)',

                  display: 'grid',
                  gap: '4px',
                }}
              >
                <span
                  style={{
                    color: '#94a3b8',
                    fontSize: '11px',
                    fontWeight: 800,
                  }}
                >
                  ملاحظات الفاتورة
                </span>

                <strong
                  style={{
                    color: '#e2e8f0',
                    fontSize: '13px',
                  }}
                >
                  {receiptData.sale.notes}
                </strong>
              </div>
            )}

            <div
              style={{
                borderRadius: '14px',
                border: '1px solid rgba(255,255,255,0.08)',
                overflow: 'hidden',
                marginBottom: '16px',
              }}
            >
              <div
                className="sales-receipt-table-header"
                style={receiptTableHeaderStyle}
              >
                <div>الصنف</div>
                <div>الكمية</div>
                <div>السعر</div>
                <div>الإجمالي</div>
              </div>

              {receiptData.items.map((item) => (
                <div
                  key={item.id}
                  className="sales-receipt-table-row"
                  style={receiptTableRowStyle}
                >
                  <div style={{ display: 'grid', gap: '4px' }}>
                    <strong>{item.product_name}</strong>
                    <span style={{ color: '#94a3b8', fontSize: '12px' }}>
                      {item.size || '—'} / {item.color || '—'}
                    </span>
                  </div>

                  <div>{item.quantity}</div>
                  <div>{money(item.unit_price)} ج.م</div>
                  <div>{money(item.line_total)} ج.م</div>
                </div>
              ))}
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                gap: '10px',
                marginBottom: '18px',
              }}
            >
              <div style={receiptInfoCardStyle}>
                <span>الإجمالي قبل الخصومات</span>

                <strong>
                  {money(
                    receiptData.sale.list_sub_total ??
                      receiptData.sale.sub_total,
                  )}{' '}
                  ج.م
                </strong>
              </div>

              {Number(receiptData.sale.product_discount_value || 0) > 0 && (
                <div style={receiptInfoCardStyle}>
                  <span>خصم المنتج</span>

                  <strong>
                    {money(receiptData.sale.product_discount_value)} ج.م
                  </strong>
                </div>
              )}

              {Number(receiptData.sale.discount_value || 0) > 0 && (
                <div style={receiptInfoCardStyle}>
                  <span>خصم عادي</span>

                  <strong>{money(receiptData.sale.discount_value)} ج.م</strong>
                </div>
              )}

              {Number(receiptData.sale.promotion_discount_value || 0) > 0 && (
                <div style={receiptInfoCardStyle}>
                  <span>عرض {receiptData.sale.promotion_name || ''}</span>

                  <strong>
                    {money(receiptData.sale.promotion_discount_value)} ج.م
                  </strong>
                </div>
              )}

              {Number(receiptData.sale.loyalty_discount_value || 0) > 0 && (
                <div style={receiptInfoCardStyle}>
                  <span>خصم النقاط</span>

                  <strong>
                    {money(receiptData.sale.loyalty_discount_value)} ج.م
                  </strong>
                </div>
              )}

              <div
                style={{
                  ...receiptInfoCardStyle,
                  borderColor: 'rgba(16,185,129,0.40)',
                }}
              >
                <span>الإجمالي النهائي</span>
                <strong>{money(receiptData.sale.grand_total)} ج.م</strong>
              </div>

              {(Number(receiptData.sale.loyalty_points_earned || 0) > 0 ||
                Number(receiptData.sale.loyalty_points_redeemed || 0) > 0) && (
                <div style={receiptInfoCardStyle}>
                  <span>النقاط</span>

                  <strong>
                    +{receiptData.sale.loyalty_points_earned || 0} / -
                    {receiptData.sale.loyalty_points_redeemed || 0}
                  </strong>
                </div>
              )}
            </div>

            <div
              style={{
                display: 'flex',
                gap: '10px',
                justifyContent: 'flex-start',
                flexWrap: 'wrap',
              }}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void printReceipt()}
                disabled={printingReceipt}
                style={{
                  ...primaryButtonStyle,
                  opacity: printingReceipt ? 0.65 : 1,
                }}
              >
                {printingReceipt
                  ? 'جاري الطباعة...'
                  : `طباعة الفاتورة (${receiptPrintCount}) F12`}
              </button>
              <button
                type="button"
                disabled={printingReceipt}
                onClick={() =>
                  void showReceiptPrintHistory({
                    kind: 'sale',
                    id: Number(receiptData.sale.id),
                  }).catch(() =>
                    showMessage('error', 'تعذر فتح سجل الطباعة', false),
                  )
                }
                style={secondaryOutlineButtonStyle}
              >
                سجل الطباعة
              </button>

              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setReceiptData(null);
                  forceBarcodeFocus();
                }}
                style={secondaryOutlineButtonStyle}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {showAddCustomerModal && (
        <div
          className="theme-modal-overlay sales-extra-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.55)',
            zIndex: 100000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
        >
          <div
            className="theme-modal-card sales-extra-modal sales-add-customer-modal"
            style={{
              width: '420px',
              maxWidth: '100%',
              borderRadius: '18px',
              border: '1px solid rgba(255,255,255,0.10)',
              background: '#111827',
              boxShadow: '0 24px 70px rgba(0,0,0,0.55)',
              padding: '22px',
              direction: 'rtl',
            }}
          >
            <h3 style={{ margin: '0 0 18px', color: '#fff' }}>
              إضافة عميل جديد
            </h3>

            <div style={{ display: 'grid', gap: '14px' }}>
              <input
                autoFocus
                placeholder="اسم العميل"
                value={newCustomer.name}
                onChange={(e) =>
                  setNewCustomer((prev) => ({ ...prev, name: e.target.value }))
                }
                style={{
                  ...tableInputStyle,
                  textAlign: 'right',
                  direction: 'rtl',
                }}
              />

              <input
                placeholder="رقم الهاتف"
                value={newCustomer.phone}
                onChange={(e) =>
                  setNewCustomer((prev) => ({ ...prev, phone: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void saveNewCustomer();
                  }
                }}
                style={{
                  ...tableInputStyle,
                  textAlign: 'right',
                  direction: 'rtl',
                }}
              />
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-start',
                gap: '10px',
                marginTop: '22px',
              }}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void saveNewCustomer()}
                disabled={savingNewCustomer}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void saveNewCustomer();
                  }
                }}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingNewCustomer ? 0.6 : 1,
                  cursor: savingNewCustomer ? 'not-allowed' : 'pointer',
                }}
              >
                {savingNewCustomer ? 'جاري الحفظ...' : 'حفظ العميل'}
              </button>

              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setShowAddCustomerModal(false);
                  forceBarcodeFocus();
                }}
                style={secondaryOutlineButtonStyle}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {discountOverride && (
        <DiscountLimitApprovalModal
          details={discountOverride}
          loading={saving}
          error={discountOverrideError}
          onClose={() => {
            setDiscountOverride(null);
            setDiscountOverrideError('');
          }}
          onApprove={(credentials) => void saveSale(false, credentials)}
        />
      )}

      {creditOverride && (
        <div
          className="theme-modal-overlay sales-extra-overlay"
          style={{
            position: 'fixed',

            inset: 0,

            zIndex: 100010,

            background: 'rgba(0,0,0,0.72)',

            display: 'flex',

            alignItems: 'center',

            justifyContent: 'center',

            padding: '20px',
          }}
        >
          <div
            className="theme-modal-card sales-extra-modal sales-credit-modal"
            style={{
              width: '520px',

              maxWidth: '100%',

              borderRadius: '18px',

              border: '1px solid rgba(245,158,11,0.38)',

              background: '#111827',

              boxShadow: '0 28px 80px rgba(0,0,0,0.60)',

              padding: '22px',

              direction: 'rtl',

              color: '#fff',

              display: 'grid',

              gap: '16px',
            }}
          >
            <div
              style={{
                display: 'grid',

                gap: '5px',
              }}
            >
              <h3
                style={{
                  margin: 0,

                  color: '#fbbf24',
                }}
              >
                تجاوز الحد الائتماني
              </h3>

              <span
                style={{
                  color: '#cbd5e1',

                  fontSize: '13px',
                }}
              >
                الفاتورة ستزيد مديونية العميل عن الحد المسموح، وتحتاج موافقة
                مدير.
              </span>
            </div>

            <div
              style={{
                display: 'grid',

                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',

                gap: '8px',
              }}
            >
              <div style={receiptInfoCardStyle}>
                <span>الحد الائتماني</span>

                <strong>{money(creditOverride.credit_limit)} ج.م</strong>
              </div>

              <div style={receiptInfoCardStyle}>
                <span>المديونية الحالية</span>

                <strong>{money(creditOverride.current_debt)} ج.م</strong>
              </div>

              <div style={receiptInfoCardStyle}>
                <span>مديونية الفاتورة</span>

                <strong>{money(creditOverride.additional_debt)} ج.م</strong>
              </div>

              <div
                style={{
                  ...receiptInfoCardStyle,

                  borderColor: 'rgba(239,68,68,0.45)',
                }}
              >
                <span>بعد البيع</span>

                <strong
                  style={{
                    color: '#fca5a5',
                  }}
                >
                  {money(creditOverride.projected_debt)} ج.م
                </strong>
              </div>
            </div>

            <div
              style={{
                padding: '10px 12px',

                borderRadius: '11px',

                background: 'rgba(239,68,68,0.10)',

                border: '1px solid rgba(239,68,68,0.28)',

                color: '#fca5a5',

                fontWeight: 900,

                textAlign: 'center',
              }}
            >
              قيمة التجاوز: {money(creditOverride.excess_amount)} ج.م
            </div>

            {user?.role !== 'admin' && (
              <label style={paymentLabelStyle}>
                اسم مستخدم المدير
                <input
                  autoFocus
                  value={creditOverrideAdminUsername}
                  onChange={(e) =>
                    setCreditOverrideAdminUsername(e.target.value)
                  }
                  style={paymentInputStyle}
                  placeholder="اسم مستخدم المدير"
                />
              </label>
            )}

            <label style={paymentLabelStyle}>
              كلمة مرور المدير
              <input
                autoFocus={user?.role === 'admin'}
                type="password"
                value={creditOverrideAdminPassword}
                onChange={(e) => setCreditOverrideAdminPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();

                    void saveSale(true);
                  }

                  if (e.key === 'Escape') {
                    e.preventDefault();

                    closeCreditOverride();
                  }
                }}
                style={paymentInputStyle}
                placeholder="كلمة مرور المدير"
              />
            </label>

            <div
              style={{
                display: 'grid',

                gridTemplateColumns: '1fr 1fr',

                gap: '10px',
              }}
            >
              <button
                type="button"
                onClick={closeCreditOverride}
                disabled={saving}
                style={secondaryOutlineButtonStyle}
              >
                إلغاء
              </button>

              <button
                type="button"
                onClick={() => void saveSale(true)}
                disabled={saving}
                style={{
                  ...primaryButtonStyle,

                  opacity: saving ? 0.6 : 1,
                }}
              >
                {saving ? 'جاري التحقق...' : 'موافقة وتسجيل الفاتورة'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showPaymentModal && (
        <div
          className="theme-modal-overlay sales-payment-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.68)',
            zIndex: 100000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            overflowY: 'auto',
          }}
        >
          <div
            className="theme-modal-card sales-payment-modal"
            style={{
              width: isCompact ? '100%' : '880px',
              maxWidth: 'calc(100vw - 24px)',
              maxHeight: 'calc(100vh - 24px)',
              overflowY: 'auto',
              overflowX: 'hidden',

              borderRadius: '20px',

              background:
                'linear-gradient(180deg, rgba(17,24,39,0.99), rgba(15,23,42,0.99))',

              color: '#f8fafc',

              padding: isCompact ? '14px' : '18px',

              direction: 'rtl',

              boxShadow: '0 30px 90px rgba(0,0,0,0.60)',

              border: '1px solid rgba(255,255,255,0.10)',

              display: 'grid',
              gap: '14px',

              boxSizing: 'border-box',
            }}
          >
            {/* HEADER */}
            <div
              className="sales-payment-header"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '14px',

                padding: '14px 16px',

                borderRadius: '14px',

                background: 'rgba(124,58,237,0.10)',

                border: '1px solid rgba(124,58,237,0.30)',
              }}
            >
              <div
                style={{
                  display: 'grid',
                  gap: '3px',
                }}
              >
                <strong
                  style={{
                    fontSize: '16px',
                    color: '#e9d5ff',
                  }}
                >
                  {editingSaleId
                    ? `تعديل فاتورة #${editingSaleId}`
                    : 'إتمام عملية البيع'}
                </strong>

                <span
                  style={{
                    color: '#94a3b8',
                    fontSize: '12px',
                  }}
                >
                  {editingSaleId
                    ? 'راجع البيانات ثم احفظ التعديل'
                    : 'راجع المبلغ وطريقة الدفع قبل الحفظ'}
                </span>
              </div>

              <div
                style={{
                  display: 'grid',
                  justifyItems: 'end',
                  gap: '2px',
                }}
              >
                <span
                  style={{
                    color: '#94a3b8',
                    fontSize: '12px',
                    fontWeight: 800,
                  }}
                >
                  الإجمالي
                </span>

                <strong
                  style={{
                    fontSize: isCompact ? '22px' : '26px',

                    color: '#fff',

                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {money(grandTotal)} ج.م
                </strong>
              </div>
            </div>

            {/* MAIN CONTENT */}
            <div
              className="sales-payment-body"
              style={{
                display: 'grid',

                gridTemplateColumns: isCompact
                  ? '1fr'
                  : 'minmax(0, 1.05fr) minmax(0, 0.95fr)',

                gap: '14px',

                alignItems: 'start',
              }}
            >
              {/* RIGHT COLUMN - PAYMENT */}
              <div
                className="sales-payment-column"
                style={{
                  display: 'grid',
                  gap: '12px',
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    padding: '12px',

                    borderRadius: '14px',

                    background: 'rgba(255,255,255,0.035)',

                    border: '1px solid rgba(255,255,255,0.08)',

                    display: 'grid',
                    gap: '10px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                    }}
                  >
                    <strong>الخصم</strong>

                    <div
                      style={{
                        display: 'flex',
                        gap: '6px',
                      }}
                    >
                      <button
                        type="button"
                        className={`discount-toggle-button ${
                          activeInvoice.discountType === 'amount'
                            ? 'is-active'
                            : ''
                        }`}
                        onClick={() => changeDiscountType('amount')}
                        style={{
                          ...paymentToggleButtonStyle,
                          height: '34px',
                          padding: '0 12px',
                        }}
                      >
                        جنيه
                      </button>

                      <button
                        type="button"
                        className={`discount-toggle-button ${
                          activeInvoice.discountType === 'percent'
                            ? 'is-active'
                            : ''
                        }`}
                        onClick={() => changeDiscountType('percent')}
                        style={{
                          ...paymentToggleButtonStyle,
                          height: '34px',
                          padding: '0 12px',
                        }}
                      >
                        %
                      </button>
                    </div>
                  </div>

                  <input
                    type="number"
                    min={0}
                    value={activeInvoice.discountDraft}
                    onChange={(e) => updateDiscountDraft(e.target.value)}
                    placeholder={
                      activeInvoice.discountType === 'percent'
                        ? 'مثال: 10'
                        : 'مثال: 50'
                    }
                    style={paymentInputStyle}
                  />

                  {discountLimit?.enabled && user?.role !== 'admin' && (
                    <small style={{ color: '#94a3b8' }}>
                      لحد {discountLimit.max_percent}% من غير موافقة مدير
                    </small>
                  )}

                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',

                      padding: '10px 12px',

                      borderRadius: '11px',

                      background: 'rgba(124,58,237,0.10)',

                      border: '1px solid rgba(124,58,237,0.25)',
                    }}
                  >
                    <span
                      style={{
                        color: '#c4b5fd',
                        fontWeight: 800,
                      }}
                    >
                      بعد الخصم
                    </span>

                    <strong>{money(grandTotal)} ج.م</strong>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const next = !splitPaymentEnabled;

                    setSplitPaymentEnabled(next);

                    if (next) {
                      setSplitPaymentDrafts({
                        cash: String(roundMoney(grandTotal)),
                      });
                    }
                  }}
                  style={{
                    minHeight: '42px',

                    borderRadius: '11px',

                    border: '1px dashed rgba(124,58,237,0.55)',

                    background: splitPaymentEnabled
                      ? 'rgba(124,58,237,0.16)'
                      : 'rgba(255,255,255,0.025)',

                    color: '#c4b5fd',

                    fontWeight: 850,

                    cursor: 'pointer',
                  }}
                >
                  {splitPaymentEnabled
                    ? 'إلغاء تقسيم الدفع'
                    : 'تقسيم الدفع على أكثر من وسيلة'}
                </button>

                {!splitPaymentEnabled && (
                  <>
                    <label style={paymentLabelStyle}>
                      المدفوع
                      <input
                        type="number"
                        min={0}
                        autoFocus
                        value={activeInvoice.paidDraft}
                        onChange={(e) =>
                          updateActiveInvoice({
                            paidDraft: e.target.value,
                          })
                        }
                        style={{
                          ...paymentInputStyle,
                          borderColor: 'rgba(124,58,237,0.75)',
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            void saveSale();
                          }

                          if (e.key === 'Escape') {
                            setShowPaymentModal(false);
                          }
                        }}
                      />
                    </label>

                    <label style={paymentLabelStyle}>
                      طريقة الدفع
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',

                          gap: '8px',
                        }}
                      >
                        {paymentOptions.map((option) => {
                          const active =
                            activeInvoice.paymentMethod === option.value;

                          return (
                            <button
                              key={option.value}
                              className="sales-payment-method"
                              disabled={option.disabled}
                              aria-pressed={active}
                              type="button"
                              onClick={() =>
                                updateActiveInvoice({
                                  paymentMethod: option.value,
                                })
                              }
                              style={{
                                minHeight: '48px',

                                borderRadius: '11px',

                                border: active
                                  ? '1px solid rgba(124,58,237,0.95)'
                                  : '1px solid rgba(255,255,255,0.10)',

                                background: active
                                  ? 'linear-gradient(135deg, rgba(37,99,235,0.34), rgba(124,58,237,0.42))'
                                  : 'rgba(255,255,255,0.045)',

                                color: active ? '#fff' : '#cbd5e1',

                                fontWeight: 900,

                                cursor: 'pointer',

                                display: 'grid',

                                placeItems: 'center',

                                textAlign: 'center',

                                padding: '7px 8px',

                                boxShadow: active
                                  ? '0 0 0 2px rgba(124,58,237,0.14)'
                                  : 'none',
                              }}
                            >
                              {option.label}
                            </button>
                          );
                        })}
                      </div>
                    </label>
                  </>
                )}

                {splitPaymentEnabled && (
                  <div
                    style={{
                      display: 'grid',
                      gap: '8px',

                      padding: '12px',

                      borderRadius: '14px',

                      background: 'rgba(255,255,255,0.035)',

                      border: '1px solid rgba(255,255,255,0.08)',
                    }}
                  >
                    <strong>تقسيم مبلغ الفاتورة</strong>

                    {paymentOptions.map((option) => (
                      <label
                        className="sales-split-payment-row"
                        key={option.value}
                        style={{
                          display: 'grid',

                          gridTemplateColumns: isCompact
                            ? '1fr'
                            : 'minmax(120px, 1fr) 130px',

                          gap: '8px',

                          alignItems: 'center',
                        }}
                      >
                        <span>{option.label}</span>

                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={splitPaymentDrafts[option.value] || ''}
                          onChange={(e) =>
                            setSplitPaymentDrafts((prev) => ({
                              ...prev,
                              [option.value]: e.target.value,
                            }))
                          }
                          placeholder="0.00"
                          style={{
                            ...paymentInputStyle,
                            height: '42px',
                            fontSize: '15px',
                          }}
                        />
                      </label>
                    ))}

                    <div
                      style={{
                        display: 'flex',

                        justifyContent: 'space-between',

                        padding: '9px 10px',

                        borderRadius: '10px',

                        background: 'rgba(255,255,255,0.05)',
                      }}
                    >
                      <span>إجمالي المدفوع</span>

                      <strong>{money(splitPaidReceived)} ج.م</strong>
                    </div>
                  </div>
                )}
              </div>

              {/* LEFT COLUMN - SUMMARY */}
              <div
                className="sales-payment-column"
                style={{
                  display: 'grid',
                  gap: '12px',
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    padding: '12px',

                    borderRadius: '14px',

                    background: 'rgba(255,255,255,0.035)',

                    border: '1px solid rgba(255,255,255,0.08)',

                    display: 'grid',

                    gap: '7px',
                  }}
                >
                  {[
                    {
                      label: 'الإجمالي قبل الخصومات',

                      value: money(originalSubTotal),

                      color: '#f8fafc',
                    },

                    ...(productDiscountValue > 0
                      ? [
                          {
                            label: 'خصم المنتج',

                            value: money(productDiscountValue),

                            color: '#86efac',
                          },
                        ]
                      : []),

                    ...(normalDiscountValue > 0
                      ? [
                          {
                            label: 'الخصم',

                            value: money(normalDiscountValue),

                            color: '#f8fafc',
                          },
                        ]
                      : []),

                    ...(promotionDiscountValue > 0
                      ? [
                          {
                            label: 'خصم العروض',
                            value: money(promotionDiscountValue),

                            color: '#86efac',
                          },
                        ]
                      : []),

                    ...(loyaltyDiscountValue > 0
                      ? [
                          {
                            label: 'خصم النقاط',

                            value: money(loyaltyDiscountValue),

                            color: '#f8fafc',
                          },
                        ]
                      : []),

                    {
                      label: 'المطلوب',

                      value: money(grandTotal),

                      color: '#c4b5fd',
                    },

                    ...(changeAmount > 0
                      ? [
                          {
                            label: 'الباقي للعميل',

                            value: money(changeAmount),

                            color: '#22c55e',
                          },
                        ]
                      : []),

                    ...(remainingAmount > 0
                      ? [
                          {
                            label: 'مديونية على العميل',

                            value: money(remainingAmount),

                            color: '#f97316',
                          },
                        ]
                      : []),
                  ].map((row) => (
                    <div
                      key={row.label}
                      className="sales-payment-total-row"
                      style={{
                        display: 'flex',

                        alignItems: 'center',

                        justifyContent: 'space-between',

                        gap: '12px',

                        minHeight: '24px',
                      }}
                    >
                      <span
                        style={{
                          color: '#cbd5e1',

                          fontSize: '13px',

                          fontWeight: 700,
                        }}
                      >
                        {row.label}
                      </span>

                      <strong
                        style={{
                          color: row.color,

                          fontSize: '14px',

                          fontWeight: 900,

                          whiteSpace: 'nowrap',

                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {row.value} ج.م
                      </strong>
                    </div>
                  ))}
                </div>

                {remainingAmount > 0 && !activeInvoice.customer && (
                  <div
                    style={{
                      padding: '10px 12px',

                      borderRadius: '11px',

                      background: 'rgba(239,68,68,0.10)',

                      border: '1px solid rgba(239,68,68,0.24)',

                      color: '#fca5a5',

                      fontWeight: 800,

                      fontSize: '13px',

                      textAlign: 'center',
                    }}
                  >
                    لازم تختار عميل لتسجيل المديونية.
                  </div>
                )}

                {editingSaleId && (
                  <div
                    style={{
                      display: 'grid',
                      gap: '10px',

                      padding: '12px',

                      borderRadius: '14px',

                      background: 'rgba(59,130,246,0.07)',

                      border: '1px solid rgba(59,130,246,0.20)',
                    }}
                  >
                    <strong
                      style={{
                        color: '#93c5fd',

                        fontSize: '13px',
                      }}
                    >
                      بيانات التعديل
                    </strong>

                    <label style={paymentLabelStyle}>
                      سبب التعديل
                      <input
                        value={editReason}
                        onChange={(e) => setEditReason(e.target.value)}
                        placeholder="مثال: تعديل كمية أو طريقة دفع"
                        style={{
                          ...paymentInputStyle,
                          height: '42px',
                          fontSize: '15px',
                        }}
                      />
                    </label>

                    {user?.role !== 'admin' && (
                      <label style={paymentLabelStyle}>
                        اسم مستخدم المدير
                        <input
                          value={editAdminUsername}
                          onChange={(e) => setEditAdminUsername(e.target.value)}
                          placeholder="عند الحاجة فقط"
                          style={{
                            ...paymentInputStyle,

                            height: '42px',

                            fontSize: '15px',
                          }}
                        />
                      </label>
                    )}

                    <label style={paymentLabelStyle}>
                      كلمة مرور المدير
                      <input
                        type="password"
                        value={editAdminPassword}
                        onChange={(e) => setEditAdminPassword(e.target.value)}
                        placeholder="عند الحاجة فقط"
                        style={{
                          ...paymentInputStyle,
                          height: '42px',
                          fontSize: '15px',
                        }}
                      />
                    </label>
                  </div>
                )}

                <label
                  style={{
                    ...paymentLabelStyle,
                    gap: '6px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',

                      alignItems: 'center',

                      justifyContent: 'space-between',
                    }}
                  >
                    <span>ملاحظات الفاتورة</span>

                    <span
                      style={{
                        color: '#64748b',

                        fontSize: '11px',

                        fontWeight: 700,
                      }}
                    >
                      اختياري
                    </span>
                  </div>

                  <input
                    type="text"
                    value={activeInvoice.notesDraft}
                    onChange={(e) =>
                      updateActiveInvoice({
                        notesDraft: e.target.value,
                      })
                    }
                    placeholder="مثال: العميل سيستلم الطلب مساءً"
                    style={{
                      ...paymentInputStyle,
                      height: '42px',
                      fontSize: '15px',
                    }}
                  />
                </label>
              </div>
            </div>

            {/* ACTIONS */}
            <div
              className="sales-payment-actions"
              style={{
                display: 'grid',

                gridTemplateColumns: isCompact ? '1fr' : '1fr 1fr',

                gap: '10px',

                paddingTop: '4px',
              }}
            >
              <button
                type="button"
                onClick={() => void saveSale()}
                disabled={
                  saving || (remainingAmount > 0 && !activeInvoice.customer)
                }
                style={{
                  height: '48px',

                  borderRadius: '12px',

                  border: 'none',

                  background: 'linear-gradient(135deg, #6d5dfc, #7c3aed)',

                  color: '#fff',

                  fontWeight: 900,

                  fontSize: '15px',

                  cursor:
                    saving || (remainingAmount > 0 && !activeInvoice.customer)
                      ? 'not-allowed'
                      : 'pointer',

                  opacity:
                    saving || (remainingAmount > 0 && !activeInvoice.customer)
                      ? 0.6
                      : 1,
                }}
              >
                {saving
                  ? editingSaleId
                    ? 'جاري حفظ التعديل...'
                    : 'جاري الدفع...'
                  : editingSaleId
                    ? 'F12 / حفظ التعديل'
                    : 'F12 / دفع الفاتورة'}
              </button>

              <button
                type="button"
                onClick={() => setShowPaymentModal(false)}
                style={{
                  height: '48px',

                  borderRadius: '12px',

                  border: '1px solid rgba(124,58,237,0.55)',

                  background: 'rgba(255,255,255,0.035)',

                  color: '#c4b5fd',

                  fontWeight: 900,

                  cursor: 'pointer',
                }}
              >
                ESC / إلغاء
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const tableInputStyle: CSSProperties = {
  width: '100%',
  height: '42px',
  borderRadius: '8px',
  border: '1px solid rgba(255,255,255,0.10)',
  background: 'rgba(255,255,255,0.05)',
  color: '#fff',
  padding: '0 10px',
  outline: 'none',
  boxSizing: 'border-box',
};

const primaryButtonStyle: CSSProperties = {
  border: 'none',
  height: '52px',
  borderRadius: '12px',
  background: 'linear-gradient(135deg, #6d5dfc, #7c3aed)',
  color: '#fff',
  fontWeight: 800,
  padding: '0 20px',
  cursor: 'pointer',
};

const secondaryOutlineButtonStyle: CSSProperties = {
  border: '1px solid #7c3aed',
  height: '50px',
  borderRadius: '8px',
  background: 'transparent',
  color: '#a78bfa',
  fontWeight: 800,
  padding: '0 24px',
  cursor: 'pointer',
};

const miniCloseButtonStyle: CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: '#cbd5e1',
  fontSize: '16px',
  cursor: 'pointer',
};

const removeButtonStyle: CSSProperties = {
  width: '32px',
  height: '32px',
  borderRadius: '50%',
  border: '1px solid #f43f5e',
  background: 'transparent',
  color: '#f43f5e',
  fontSize: '20px',
  cursor: 'pointer',
};

const roundAddButtonStyle: CSSProperties = {
  width: '24px',
  height: '24px',
  minWidth: '24px',
  borderRadius: '999px',
  border: 'none',
  background: '#5b3df5',
  color: '#fff',
  fontSize: '16px',
  fontWeight: 700,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  lineHeight: 1,
};

const clearButtonStyle: CSSProperties = {
  width: '28px',
  height: '100%',
  border: 'none',
  background: 'transparent',
  color: '#94a3b8',
  cursor: 'pointer',
  fontSize: '18px',
};

const emptyDropdownStyle: CSSProperties = {
  padding: '14px',
  textAlign: 'center',
  color: '#94a3b8',
  fontWeight: 700,
};

const summaryStyle: CSSProperties = {
  background: 'rgba(255,255,255,0.03)',
  borderRadius: '14px',
  padding: '18px',
  marginBottom: '16px',
  fontSize: '18px',
  fontWeight: 800,
  gap: '12px',
  direction: 'rtl',
};

const receiptInfoCardStyle: CSSProperties = {
  borderRadius: '12px',
  padding: '12px',
  background: 'rgba(255,255,255,0.04)',
  border: '1px solid rgba(255,255,255,0.08)',
  display: 'grid',
  gap: '6px',
  color: '#cbd5e1',
};

const receiptTableHeaderStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 90px 110px 120px',
  gap: '10px',
  padding: '12px',
  background: 'rgba(255,255,255,0.05)',
  color: '#cbd5e1',
  fontWeight: 800,
};

const receiptTableRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 90px 110px 120px',
  gap: '10px',
  padding: '12px',
  borderTop: '1px solid rgba(255,255,255,0.06)',
  alignItems: 'center',
  color: '#e5e7eb',
};

const loyaltyPanelStyle: CSSProperties = {
  borderRadius: '14px',
  padding: '14px',
  marginBottom: '22px',
  background: 'rgba(37,99,235,0.10)',
  border: '1px solid rgba(37,99,235,0.25)',
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: '14px',
  flexWrap: 'wrap',
  direction: 'rtl',
};

const paymentInputStyle: React.CSSProperties = {
  height: '48px',
  borderRadius: '10px',
  border: '1px solid rgba(255,255,255,0.12)',
  background: 'rgba(255,255,255,0.06)',
  color: '#f8fafc',
  outline: 'none',
  padding: '0 12px',
  textAlign: 'right',
  fontSize: '18px',
  fontWeight: 900,
  boxSizing: 'border-box',
  colorScheme: 'dark',
};

const paymentLabelStyle: React.CSSProperties = {
  display: 'grid',
  gap: '6px',
  color: '#cbd5e1',
  fontWeight: 900,
};

const paymentToggleButtonStyle: React.CSSProperties = {
  height: '38px',
  borderRadius: '999px',
  border: '1px solid #e5e7eb',
  padding: '0 14px',
  color: '#111827',
  fontWeight: 900,
  cursor: 'pointer',
};
