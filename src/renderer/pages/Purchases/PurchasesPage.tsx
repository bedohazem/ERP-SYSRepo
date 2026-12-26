import { useFinancialAccountOptions } from '../../utils/use-payment-method-settings';
import SupplierTransferFeeField from '../../components/SupplierTransferFeeField';
import { transferFeeFromDraft } from '../../../shared/transfer-fee-rules';
import { usePaymentMethodSettings } from '../../utils/use-payment-method-settings';
import { configuredPaymentOptions } from '../../../shared/payment-method-settings';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { useAuthStore } from '../../store/auth.store';
import { hasUserPermission } from '../../utils/permissions';

import { useNavigate, useSearchParams } from 'react-router-dom';
import PurchaseOrdersPanel from './PurchaseOrdersPanel';
import {
  calculatePurchaseFinancials,
  purchaseUnitPrice,
} from '../../../shared/purchase-financials';
import { calculatePurchasePaymentPreview } from '../../../shared/purchase-payment-preview';
import {
  hasUnsafeStoredPurchaseDiscount,
  UNSAFE_LEGACY_PURCHASE_MESSAGE,
} from '../../../shared/purchase-legacy-guard';
import { printPurchaseInvoiceBarcodes } from '../../utils/purchase-barcode-print';
import {
  formatPreciseMoney,
  truncateForDisplay,
  preservePrecision,
  roundMoney,
  formatSignedPreciseMoney,
  preciseAdd,
} from '../../../shared/money';
import {
  getUserScopedDraftKey,
  readUserScopedDraft,
  writeUserScopedDraft,
  PURCHASE_DRAFT_STORAGE_BASE,
} from '../../utils/draft-storage';

import { useCatalogVersion } from '../../utils/use-catalog-version';
import { getPurchaseEffectiveSellingPrice } from '../../../shared/purchase-selling-price';

type Supplier = {
  id: number;
  name: string;
  phone?: string | null;
  balance: number;
};

type Category = {
  id: number;
  name: string;
  description?: string | null;
};

type VariantRow = {
  variant_id: number;
  product_id?: number;
  product_name: string;
  barcode?: string | null;
  size?: string | null;
  color?: string | null;
  buy_price: number;
  sell_price: number;
  discount_price?: number | null;
  stock: number;
};

type ProductOption = {
  id: number;
  name: string;
  category_name?: string | null;
  variants_count?: number;
  active_variants_count?: number;
};

type QuickProductMode = 'newProduct' | 'newVariant';

type PurchaseLine = VariantRow & {
  quantity: number;
  unit_cost: number;
  supplier_price?: number | null;
  price_units?: number | null;
  catalog_available?: boolean;
  original_purchase_item?: boolean;
};

function generateBarcodeValue() {
  const timestampPart = Date.now().toString().slice(-10);
  const randomPart = Math.floor(Math.random() * 100)
    .toString()
    .padStart(2, '0');

  return `2${timestampPart}${randomPart}`;
}

export default function PurchasesPage() {
  const { CASH_ACCOUNT_OPTIONS } = useFinancialAccountOptions();

  const paymentMethodSettings = usePaymentMethodSettings();
  const currentUser = useAuthStore((s) => s.user);
  const currentUserId = currentUser?.id;
  const purchaseDraftStorageKey = getUserScopedDraftKey(
    PURCHASE_DRAFT_STORAGE_BASE,
    currentUser?.id,
  );

  function clearPurchaseDraftStorage() {
    localStorage.removeItem(PURCHASE_DRAFT_STORAGE_BASE);

    if (purchaseDraftStorageKey) {
      localStorage.removeItem(purchaseDraftStorageKey);
    }
  }
  const navigate = useNavigate();

  const catalogVersion = useCatalogVersion();

  const isAdmin = currentUser?.role === 'admin';

  const canManageProducts = hasUserPermission(currentUser, 'products.manage');
  const [searchParams] = useSearchParams();

  const editPurchaseId = Number(searchParams.get('edit') || 0);

  const isEditing = Number.isInteger(editPurchaseId) && editPurchaseId > 0;

  const [editLoading, setEditLoading] = useState(false);

  const [editReason, setEditReason] = useState('');

  const [editAdminPassword, setEditAdminPassword] = useState('');
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [supplierId, setSupplierId] = useState<number | ''>('');
  const [supplierSearch, setSupplierSearch] = useState('');

  const [supplierCreditSnapshot, setSupplierCreditSnapshot] = useState<{
    supplierId: number;
    availableCredit: number;
    earlierDebt: number;
  } | null>(null);

  useEffect(() => {
    let active = true;

    setSupplierCreditSnapshot(null);

    if (!supplierId) {
      return;
    }

    const selectedId = Number(supplierId);

    async function refreshSupplierCredit() {
      try {
        const statement = await window.api.getSupplierStatement(selectedId);

        if (!active) return;

        const availableCredit = Number(
          statement.summary?.aging?.supplier_credit,
        );

        if (!Number.isFinite(availableCredit)) {
          throw new Error('Invalid supplier credit snapshot');
        }

        // Invoice edits allocate credit to older debt first.
        const earlierDebt = isEditing
          ? (statement.purchases || [])
              .filter(
                (purchase: any) =>
                  Number(purchase.id) < editPurchaseId &&
                  purchase.status !== 'cancelled' &&
                  Number(purchase.remaining_amount || 0) > 0,
              )
              .reduce(
                (total: number, purchase: any) =>
                  preciseAdd(total, Number(purchase.remaining_amount || 0)),
                0,
              )
          : 0;

        setSupplierCreditSnapshot({
          supplierId: selectedId,
          availableCredit: Math.max(0, availableCredit),
          earlierDebt,
        });
      } catch (error) {
        if (active) {
          setSupplierCreditSnapshot(null);
        }

        console.error('Supplier credit preview failed:', error);
      }
    }

    void refreshSupplierCredit();

    window.addEventListener('focus', refreshSupplierCredit);

    return () => {
      active = false;
      window.removeEventListener('focus', refreshSupplierCredit);
    };
  }, [supplierId, isEditing, editPurchaseId]);

  const [productSearch, setProductSearch] = useState('');
  const [productResults, setProductResults] = useState<VariantRow[]>([]);
  const [lines, setLines] = useState<PurchaseLine[]>([]);
  const [defaultPriceUnits, setDefaultPriceUnits] = useState(1);

  const purchaseLinesRef = useRef(lines);
  purchaseLinesRef.current = lines;

  const productSearchRef = useRef<HTMLInputElement | null>(null);

  const [paidAmount, setPaidAmount] = useState('');
  const [settleFullInvoice, setSettleFullInvoice] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState('store_cash');
  const [originalPaymentMethod, setOriginalPaymentMethod] = useState('');
  const [purchaseFee, setPurchaseFee] = useState('');
  const [notes, setNotes] = useState('');

  const [discountType, setDiscountType] = useState<'amount' | 'percent'>(
    'amount',
  );
  const [discountDraft, setDiscountDraft] = useState('');

  const [saving, setSaving] = useState(false);
  const [barcodePurchaseId, setBarcodePurchaseId] = useState<number | null>(
    null,
  );
  const [barcodePrinting, setBarcodePrinting] = useState(false);
  const [barcodePurchaseCopies, setBarcodePurchaseCopies] = useState(0);
  const [message, setMessage] = useState('');
  const [purchaseOrdersOpen, setPurchaseOrdersOpen] = useState(false);
  const [draftHydrated, setDraftHydrated] = useState(false);

  const [quickProductOpen, setQuickProductOpen] = useState(false);
  const [quickProductSaving, setQuickProductSaving] = useState(false);
  const [quickMode, setQuickMode] = useState<QuickProductMode>('newProduct');
  const [quickProductSearch, setQuickProductSearch] = useState('');
  const [quickExistingProducts, setQuickExistingProducts] = useState<
    ProductOption[]
  >([]);
  const [quickExistingProductId, setQuickExistingProductId] = useState<
    number | ''
  >('');

  const [quickProductName, setQuickProductName] = useState('');
  const [quickBarcode, setQuickBarcode] = useState('');
  const [quickSize, setQuickSize] = useState('');
  const [quickColor, setQuickColor] = useState('');
  const [quickBuyPrice, setQuickBuyPrice] = useState('');
  const [quickSellPrice, setQuickSellPrice] = useState('');
  const [quickDiscountPrice, setQuickDiscountPrice] = useState('');
  const [quickMinStock, setQuickMinStock] = useState('5');
  const [quickCategoryId, setQuickCategoryId] = useState<number | ''>('');
  const [quickQuantity, setQuickQuantity] = useState('1');

  useEffect(() => {
    if ((!draftHydrated && !isEditing) || (isEditing && editLoading)) {
      return;
    }

    const ids = [
      ...new Set(
        purchaseLinesRef.current.map((line) => Number(line.variant_id)),
      ),
    ].filter((id) => Number.isSafeInteger(id) && id > 0);

    if (!ids.length) return;

    let cancelled = false;
    const requestedIds = new Set(ids);

    void window.api
      .getCatalogVariantSnapshots(ids)
      .then((snapshots) => {
        if (cancelled) return;

        const byId = new Map(
          snapshots.map((item) => [Number(item.variant_id), item]),
        );

        setLines((previous) =>
          previous.map((line) => {
            const id = Number(line.variant_id);

            if (!requestedIds.has(id)) return line;

            const current = byId.get(id);

            if (!current) {
              return {
                ...line,
                catalog_available: false,
              };
            }

            return {
              ...line,

              product_name: current.product_name,
              barcode: current.barcode,
              size: current.size,
              color: current.color,
              stock: Number(current.stock),
              sell_price: Number(current.original_sell_price),
              discount_price:
                current.discount_price == null
                  ? null
                  : Number(current.discount_price),

              catalog_available:
                Number(current.is_active) === 1 &&
                Number(current.product_is_active) === 1,

              // لا نغير unit_cost أو quantity أو buy_price.
            };
          }),
        );
      })
      .catch((error) => {
        console.error('Failed to refresh purchase lines:', error);
      });

    return () => {
      cancelled = true;
    };
  }, [catalogVersion, draftHydrated, editLoading, isEditing, currentUser?.id]);

  const purchaseFinancials = useMemo(() => {
    try {
      return calculatePurchaseFinancials(
        lines.map((line) => ({
          variantId: Number(line.variant_id),
          quantity: Number(line.quantity || 0),
          unitCost: Number(line.unit_cost || 0),
          supplierPrice: line.supplier_price,
          priceUnits: line.price_units,
        })),
        discountType,
        Number(discountDraft || 0),
      );
    } catch {
      return null;
    }
  }, [lines, discountType, discountDraft]);

  const subTotal = purchaseFinancials?.subTotal ?? 0;
  const discountValue = purchaseFinancials?.discountValue ?? 0;
  const exactTotalAmount = purchaseFinancials?.totalAmount ?? 0;

  const totalAmount = exactTotalAmount;

  const selectedCreditSnapshot =
    supplierCreditSnapshot?.supplierId === Number(supplierId)
      ? supplierCreditSnapshot
      : null;

  const paymentPreview = calculatePurchasePaymentPreview({
    totalAmount,
    paidAmount: Number(paidAmount || 0),
    availableCredit: selectedCreditSnapshot?.availableCredit ?? null,
    earlierDebt: selectedCreditSnapshot?.earlierDebt ?? 0,
    settleFullInvoice,
    isEditing,
  });

  const {
    creditPreviewReady,
    paymentPreviewReady,
    availableSupplierCredit,
    supplierCreditApplied,
    cashPaidAmount,
    purchaseOverpayment,
    paid,
    remaining,
    roundingAdjustment,
  } = paymentPreview;

  const purchaseLineFinancials = useMemo(
    () =>
      new Map(
        (purchaseFinancials?.lines ?? []).map((line) => [
          line.variantId,
          {
            grossTotal: line.grossTotal,
            discount: line.discount,
            netTotal: line.netTotal,
            unitCost: line.effectiveUnitCost,
          },
        ]),
      ),
    [purchaseFinancials],
  );

  function getPurchaseLineFinancial(line: PurchaseLine) {
    return (
      purchaseLineFinancials.get(line.variant_id) ?? {
        grossTotal: 0,
        discount: 0,
        netTotal: 0,
        unitCost: 0,
      }
    );
  }

  async function loadSuppliers(searchValue = supplierSearch) {
    const result = await window.api.listSuppliers({
      search: searchValue.trim() || undefined,
      limit: 30,
      offset: 0,
    });

    setSuppliers(Array.isArray(result?.rows) ? result.rows : []);
  }

  useEffect(() => {
    if (isEditing) {
      setDraftHydrated(true);
      return;
    }

    /*
     * الـDraft القديم كان Global.
     * نمسحه حتى لا ينتقل
     * من مستخدم لمستخدم آخر.
     */
    localStorage.removeItem(PURCHASE_DRAFT_STORAGE_BASE);

    if (!purchaseDraftStorageKey) {
      setDraftHydrated(true);
      return;
    }

    const rawDraft = readUserScopedDraft(
      localStorage,
      PURCHASE_DRAFT_STORAGE_BASE,
      currentUser?.id,
    );

    if (!rawDraft) {
      setDraftHydrated(true);
      return;
    }

    try {
      const draft = JSON.parse(rawDraft) as {
        supplierId?: number | '';
        supplierSearch?: string;
        productSearch?: string;
        lines?: PurchaseLine[];
        paidAmount?: string;
        paymentMethod?: string;
        purchaseFee?: string;
        notes?: string;
        discountType?: 'amount' | 'percent';
        discountDraft?: string;
      };

      if (draft.supplierId !== undefined) {
        setSupplierId(draft.supplierId === '' ? '' : Number(draft.supplierId));
      }

      if (typeof draft.supplierSearch === 'string') {
        setSupplierSearch(draft.supplierSearch);
      }

      if (typeof draft.productSearch === 'string') {
        setProductSearch(draft.productSearch);
      }

      if (Array.isArray(draft.lines)) {
        setLines(draft.lines);
      }

      if (typeof draft.paidAmount === 'string') {
        setPaidAmount(draft.paidAmount);
      }

      if (typeof draft.paymentMethod === 'string') {
        setPaymentMethod(draft.paymentMethod);
      }

      if (typeof draft.purchaseFee === 'string')
        setPurchaseFee(draft.purchaseFee);

      if (typeof draft.notes === 'string') {
        setNotes(draft.notes);
      }

      if (draft.discountType === 'amount' || draft.discountType === 'percent') {
        setDiscountType(draft.discountType);
      }

      if (typeof draft.discountDraft === 'string') {
        setDiscountDraft(draft.discountDraft);
      }
    } catch (error) {
      console.error('Failed to load purchase draft:', error);

      localStorage.removeItem(purchaseDraftStorageKey);
    } finally {
      setDraftHydrated(true);
    }
  }, [isEditing, purchaseDraftStorageKey, currentUser?.id]);

  useEffect(() => {
    if (!draftHydrated) return;

    if (isEditing) return;

    if (!purchaseDraftStorageKey) {
      return;
    }

    const hasDraftData = Boolean(
      supplierId ||
      supplierSearch.trim() ||
      productSearch.trim() ||
      lines.length > 0 ||
      paidAmount.trim() ||
      paymentMethod !== 'store_cash' ||
      purchaseFee.trim() ||
      notes.trim() ||
      discountType !== 'amount' ||
      discountDraft.trim(),
    );

    if (!hasDraftData) {
      localStorage.removeItem(purchaseDraftStorageKey);

      return;
    }

    writeUserScopedDraft(
      localStorage,
      PURCHASE_DRAFT_STORAGE_BASE,
      currentUser?.id,
      JSON.stringify({
        supplierId,
        supplierSearch,
        productSearch,
        lines,
        paidAmount,
        paymentMethod,
        purchaseFee,
        notes,
        discountType,
        discountDraft,
      }),
    );
  }, [
    draftHydrated,
    supplierId,
    supplierSearch,
    productSearch,
    lines,
    paidAmount,
    paymentMethod,
    purchaseFee,
    notes,
    discountType,
    discountDraft,
    isEditing,
    purchaseDraftStorageKey,
    currentUser?.id,
  ]);

  useEffect(() => {
    if (!isEditing) {
      setEditLoading(false);
      return;
    }

    if (!currentUserId) {
      return;
    }

    /*
     * تصحيح فاتورة شراء
     * True Admin Only.
     */
    if (!isAdmin) {
      setEditLoading(false);

      navigate('/purchase-history', {
        replace: true,
      });

      return;
    }

    let mounted = true;

    setEditLoading(true);

    window.api
      .getPurchaseInvoice(editPurchaseId)
      .then((data) => {
        if (!mounted) return;

        const purchase = data.purchase;

        if (
          purchase.status === 'cancelled' ||
          purchase.payment_status === 'cancelled'
        ) {
          throw new Error('لا يمكن تعديل فاتورة شراء ملغاة');
        }

        if (hasUnsafeStoredPurchaseDiscount(purchase, data.items ?? [])) {
          throw new Error(UNSAFE_LEGACY_PURCHASE_MESSAGE);
        }

        const nextLines: PurchaseLine[] = (data.items ?? []).map((item) => {
          /*
           * unit_cost الآن له معنى واحد فقط:
           * سعر الشراء الأصلي الذي أدخله المستخدم.
           */
          const originalUnitCost = Number(item.unit_cost || 0);

          return {
            variant_id: Number(item.variant_id),
            original_purchase_item: true,

            product_name: item.product_name,

            barcode: item.barcode ?? null,

            size: item.size ?? null,

            color: item.color ?? null,

            buy_price: Number(item.current_buy_price ?? originalUnitCost),

            sell_price: Number(item.sell_price || 0),
            discount_price:
              item.discount_price == null ? null : Number(item.discount_price),

            stock: Number(item.stock || 0),

            quantity: Number(item.quantity || 0),

            unit_cost: originalUnitCost,
            supplier_price: item.supplier_price ?? null,
            price_units: item.price_units ?? null,
          };
        });

        const nextDiscountType =
          purchase.discount_type === 'percent' ? 'percent' : 'amount';

        const nextDiscountInput = Number(purchase.discount_input || 0);

        setSupplierId(Number(purchase.supplier_id));

        setSupplierSearch(purchase.supplier_name || '');

        setLines(nextLines);

        const storedPaid = preservePrecision(Number(purchase.paid_amount || 0));

        const storedAdjustment = preservePrecision(
          Number(purchase.rounding_adjustment || 0),
        );

        const hadSettlement = Boolean(
          Number(purchase.settle_full_balance || 0),
        );

        setSettleFullInvoice(hadSettlement);

        setPaidAmount(
          String(
            hadSettlement
              ? preciseAdd(storedPaid, storedAdjustment)
              : storedPaid,
          ),
        );

        setPaymentMethod(purchase.payment_method || 'store_cash');
        setOriginalPaymentMethod(purchase.payment_method || 'store_cash');

        setPurchaseFee(
          storedPaid > 0 || hadSettlement
            ? Number(
                data.transfer_fee && !data.transfer_fee.cancelled_at
                  ? data.transfer_fee.amount
                  : 0,
              ).toFixed(2)
            : '',
        );

        setNotes(purchase.notes || '');

        setDiscountType(nextDiscountType);

        setDiscountDraft(
          nextDiscountInput > 0
            ? String(nextDiscountInput)
            : nextDiscountType === 'amount' &&
                Number(purchase.discount_value || 0) > 0
              ? String(Number(purchase.discount_value))
              : '',
        );

        setEditReason('');
        setEditAdminPassword('');
      })
      .catch((error) => {
        console.error('Failed to load purchase for editing:', error);

        showMessage(getErrorMessage(error, 'تعذر فتح فاتورة الشراء للتعديل'));
      })
      .finally(() => {
        if (mounted) {
          setEditLoading(false);
        }
      });

    return () => {
      mounted = false;
    };
  }, [currentUserId, editPurchaseId, isAdmin, isEditing, navigate]);

  useEffect(() => {
    const handle = setTimeout(() => {
      void loadSuppliers(supplierSearch);
    }, 250);

    return () => clearTimeout(handle);
  }, [supplierSearch]);

  useEffect(() => {
    if (!quickProductOpen || quickMode !== 'newVariant') {
      return;
    }

    const q = quickProductSearch.trim();

    if (!q) {
      setQuickExistingProducts([]);
      setQuickExistingProductId('');
      return;
    }

    const handle = setTimeout(async () => {
      try {
        const result = await window.api.getProductsPage({
          search: q,
          includeInactive: false,
          limit: 20,
          offset: 0,
        });

        const rows = Array.isArray(result?.rows) ? result.rows : [];
        setQuickExistingProducts(rows);

        if (rows.length === 1) {
          setQuickExistingProductId(Number(rows[0].id));
        }
      } catch (error) {
        console.error(error);
        setQuickExistingProducts([]);
      }
    }, 250);

    return () => clearTimeout(handle);
  }, [quickProductOpen, quickMode, quickProductSearch]);

  useEffect(() => {
    const q = productSearch.trim();

    if (!q) {
      setProductResults([]);
      return;
    }

    const handle = setTimeout(async () => {
      try {
        const result = await window.api.getInventoryPage({
          search: q,
          statuses: ['available', 'low', 'out'],
          categoryId: categoryFilter,
          limit: 20,
          offset: 0,
        });

        setProductResults(Array.isArray(result?.rows) ? result.rows : []);
      } catch (error) {
        console.error(error);
        setProductResults([]);
      }
    }, 250);

    return () => clearTimeout(handle);
  }, [productSearch, categoryFilter, catalogVersion]);

  useEffect(() => {
    function handleEscapeDropdown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return;

      // الـModal الرئيسي هيتعامل معاه AppShell.
      if (quickProductOpen) return;

      if (productResults.length === 0) return;

      event.preventDefault();

      setProductResults([]);

      requestAnimationFrame(() => {
        productSearchRef.current?.focus();
      });
    }

    document.addEventListener('keydown', handleEscapeDropdown);

    return () => {
      document.removeEventListener('keydown', handleEscapeDropdown);
    };
  }, [quickProductOpen, productResults.length]);

  useEffect(() => {
    let mounted = true;

    window.api
      .getCategories()
      .then((data) => {
        if (!mounted) return;
        setCategories(Array.isArray(data) ? data : []);
      })
      .catch((error) => {
        console.error('Failed to load categories:', error);
        setCategories([]);
      });

    return () => {
      mounted = false;
    };
  }, []);

  function showMessage(text: string) {
    setMessage(text);
    setTimeout(() => setMessage(''), 1800);
  }

  function addLine(item: VariantRow) {
    addLineWithValues(item, 1, Number(item.buy_price || 0));
  }

  function addLineWithValues(
    item: VariantRow,
    quantityValue = 1,
    unitCostValue?: number,
  ) {
    const quantity = Math.max(1, Number(quantityValue || 1));
    const unitCost = Math.max(0, Number(unitCostValue ?? item.buy_price ?? 0));

    const exists = lines.find((x) => x.variant_id === item.variant_id);

    if (exists) {
      setLines((prev) =>
        prev.map((x) =>
          x.variant_id === item.variant_id
            ? {
                ...x,
                quantity: Number(x.quantity || 0) + quantity,
              }
            : x,
        ),
      );
    } else {
      setLines((prev) => [
        ...prev,
        {
          ...item,
          quantity,
          unit_cost: unitCost,
          supplier_price: unitCost * defaultPriceUnits,
          price_units: defaultPriceUnits,
        },
      ]);
    }

    setProductSearch('');
    setProductResults([]);

    setTimeout(() => {
      productSearchRef.current?.focus();
    }, 0);
  }

  function openQuickProductModal(searchValue = productSearch) {
    const cleanValue = searchValue.trim();

    const looksLikeBarcode =
      Boolean(cleanValue) &&
      /^[0-9A-Za-z_.-]+$/.test(cleanValue) &&
      /\d/.test(cleanValue);

    setQuickMode('newProduct');
    setQuickBarcode(looksLikeBarcode ? cleanValue : '');
    setQuickProductName(looksLikeBarcode ? '' : cleanValue);
    setQuickProductSearch(looksLikeBarcode ? '' : cleanValue);
    setQuickExistingProducts([]);
    setQuickExistingProductId('');

    setQuickSize('');
    setQuickColor('');
    setQuickBuyPrice('');
    setQuickSellPrice('');
    setQuickDiscountPrice('');
    setQuickMinStock('5');
    setQuickCategoryId('');
    setQuickQuantity('1');
    setQuickProductOpen(true);
  }

  async function saveQuickProductFromPurchase() {
    const name = quickProductName.trim();
    const barcode = quickBarcode.trim();
    const size = quickSize.trim();
    const color = quickColor.trim();
    const buyPrice = Number(quickBuyPrice || 0);
    const sellPrice = Number(quickSellPrice || 0);
    const discountPrice =
      quickDiscountPrice.trim() === '' ? null : Number(quickDiscountPrice);

    const minStock = Number(quickMinStock || 0);

    const categoryId = quickCategoryId === '' ? null : Number(quickCategoryId);
    const quantity = Math.max(1, Number(quickQuantity || 1));

    if (quickMode === 'newProduct' && !name) {
      showMessage('اكتب اسم المنتج');
      return;
    }

    if (quickMode === 'newVariant' && !quickExistingProductId) {
      showMessage('اختار المنتج الموجود الذي سيتم إضافة الصنف عليه');
      return;
    }

    if (!barcode) {
      showMessage('اكتب الباركود');
      return;
    }

    if (!Number.isFinite(buyPrice) || buyPrice < 0) {
      showMessage('سعر الشراء غير صحيح');
      return;
    }

    if (!Number.isFinite(sellPrice) || sellPrice < 0) {
      showMessage('سعر البيع غير صحيح');
      return;
    }

    if (
      discountPrice !== null &&
      (!Number.isFinite(discountPrice) || discountPrice <= 0)
    ) {
      showMessage('السعر بعد الخصم غير صحيح');
      return;
    }

    if (discountPrice !== null && discountPrice >= sellPrice) {
      showMessage('السعر بعد الخصم يجب أن يكون أقل من سعر البيع');
      return;
    }

    if (!Number.isFinite(minStock) || minStock < 0) {
      showMessage('حد المخزون غير صحيح');
      return;
    }

    setQuickProductSaving(true);

    try {
      const result =
        quickMode === 'newVariant'
          ? await window.api.addProductVariant({
              product_id: Number(quickExistingProductId),
              barcode,
              size,
              color,
              buy_price: buyPrice,
              sell_price: sellPrice,
              discount_price: discountPrice,
              min_stock: minStock,

              // مهم: فاتورة الشراء هي اللي هتزود المخزون
              opening_qty: 0,
            })
          : await window.api.createProduct({
              name,
              category_id: categoryId,
              image_path: null,
              description: null,
              variants: [
                {
                  barcode,
                  size,
                  color,
                  buy_price: buyPrice,
                  sell_price: sellPrice,
                  discount_price: discountPrice,
                  min_stock: minStock,

                  // مهم: فاتورة الشراء هي اللي هتزود المخزون
                  opening_qty: 0,
                },
              ],
            });

      if (!result?.success) {
        showMessage(
          result?.message ||
            (quickMode === 'newVariant'
              ? 'فشل إضافة الصنف للمنتج'
              : 'فشل إنشاء المنتج'),
        );
        return;
      }

      const inventoryResult = await window.api.getInventoryPage({
        search: barcode,
        status: 'all',
        limit: 20,
        offset: 0,
      });

      const inventoryRows = Array.isArray(inventoryResult?.rows)
        ? inventoryResult.rows
        : [];

      const createdVariant = Array.isArray(inventoryRows)
        ? inventoryRows.find(
            (item: VariantRow) => String(item.barcode || '').trim() === barcode,
          )
        : null;

      if (!createdVariant) {
        showMessage(
          'تم الحفظ لكن لم يتم العثور على الصنف في المخزون، ابحث عنه بالباركود',
        );
        return;
      }

      addLineWithValues(createdVariant, quantity, buyPrice);

      setQuickProductOpen(false);
      setQuickMode('newProduct');
      setQuickProductSearch('');
      setQuickExistingProducts([]);
      setQuickExistingProductId('');
      showMessage(
        quickMode === 'newVariant'
          ? 'تم إضافة الصنف للمنتج وإضافته للفاتورة'
          : 'تم إنشاء المنتج وإضافته للفاتورة',
      );
    } catch (error) {
      console.error(error);
      showMessage(
        getErrorMessage(
          error,
          quickMode === 'newVariant'
            ? 'حدث خطأ أثناء إضافة الصنف للمنتج'
            : 'حدث خطأ أثناء إنشاء المنتج',
        ),
      );
    } finally {
      setQuickProductSaving(false);
    }
  }

  function handleProductSearchKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return;

    e.preventDefault();

    const q = productSearch.trim();

    if (!q) return;

    const exactBarcode = productResults.find(
      (item) => String(item.barcode || '').trim() === q,
    );

    if (exactBarcode) {
      addLine(exactBarcode);
      return;
    }

    if (productResults.length === 1) {
      addLine(productResults[0]);
      return;
    }

    if (productResults.length > 1) {
      addLine(productResults[0]);
    }
  }

  function updateLine(variantId: number, patch: Partial<PurchaseLine>) {
    setLines((prev) =>
      prev.map((line) =>
        line.variant_id === variantId ? { ...line, ...patch } : line,
      ),
    );
  }

  function updatePriceBasis(line: PurchaseLine, units: number, price: number) {
    if (!Number.isSafeInteger(units) || units < 1 || units > 10000) return;
    if (!Number.isFinite(price) || price < 0) return;
    updateLine(line.variant_id, {
      supplier_price: price,
      price_units: units,
      unit_cost: purchaseUnitPrice(price, units),
    });
  }

  function removeLine(variantId: number) {
    setLines((prev) => prev.filter((line) => line.variant_id !== variantId));
  }

  async function printSavedPurchaseBarcodes() {
    if (barcodePurchaseId === null || barcodePrinting) return;

    const savedId = barcodePurchaseId;
    setBarcodePrinting(true);
    try {
      const result = await printPurchaseInvoiceBarcodes(savedId);
      if (result.ok) {
        setBarcodePurchaseId(null);
        showMessage(
          `تم إرسال ${result.total} ملصق باركود للطباعة لفاتورة #${savedId}`,
        );
      } else if (!result.canceled) {
        showMessage(result.message || 'تعذر طباعة باركود المشتريات');
      }
    } catch (error) {
      console.error('Purchase barcode printing failed:', error);
      showMessage(getErrorMessage(error, 'تعذر طباعة باركود المشتريات'));
    } finally {
      setBarcodePrinting(false);
    }
  }

  async function savePurchase() {
    if (saving) return;

    if (!purchaseFinancials) {
      showMessage(
        '\u0631\u0627\u062c\u0639 \u0642\u064a\u0645 \u0627\u0644\u0641\u0627\u062a\u0648\u0631\u0629',
      );
      return;
    }

    if (!supplierId) {
      showMessage('اختار المورد');
      return;
    }

    if (lines.length === 0) {
      showMessage('أضف أصناف للفاتورة');
      return;
    }

    if (!isEditing && purchaseOverpayment > 0 && totalAmount <= 0) {
      showMessage(
        'الفاتورة قيمتها صفر؛ سجل المبلغ كدفعة مقدمة من شاشة الموردين',
      );
      return;
    }

    if (isEditing && !editReason.trim()) {
      showMessage('اكتب سبب تعديل الفاتورة');
      return;
    }

    if (isEditing && !editAdminPassword.trim()) {
      showMessage('اكتب كلمة مرور المدير');
      return;
    }

    setSaving(true);

    try {
      const latestVariants = await window.api.getCatalogVariantSnapshots(
        lines.map((line) => Number(line.variant_id)),
      );

      const latestById = new Map(
        latestVariants.map((item) => [Number(item.variant_id), item]),
      );

      for (const line of lines) {
        const current = latestById.get(Number(line.variant_id));

        if (!current) {
          throw new Error(`الصنف "${line.product_name}" لم يعد موجودًا.`);
        }

        if (
          (Number(current.is_active) !== 1 ||
            Number(current.product_is_active) !== 1) &&
          !(isEditing && line.original_purchase_item)
        ) {
          throw new Error(
            `الصنف "${current.product_name}" غير نشط. راجع الفاتورة قبل الحفظ.`,
          );
        }
      }

      const purchaseInput = {
        supplier_id: Number(supplierId),

        sub_total: subTotal,

        discount_type: discountType,

        discount_input: Number(discountDraft || 0),

        discount_value: discountValue,

        /*
         * نرسل الكاش الفعلي،
         * والـBackend يحدد الجزء
         * المحاسبي المسدد.
         */
        paid_amount: cashPaidAmount,
        transfer_fee: transferFeeFromDraft(
          paymentMethodSettings,
          paymentMethod,
          cashPaidAmount,
          cashPaidAmount > 0 ? purchaseFee : '',
        ),
        overpayment_to_credit: purchaseOverpayment > 0,
        payment_method: paymentMethod,

        notes: notes.trim() || null,

        items: lines.map((line) => ({
          variant_id: line.variant_id,

          quantity: Number(line.quantity || 0),

          unit_cost: Number(line.unit_cost || 0),
          supplier_price: line.supplier_price ?? undefined,
          price_units: line.price_units ?? undefined,
        })),
      };

      const result = isEditing
        ? await window.api.updatePurchaseInvoice({
            ...purchaseInput,

            settle_full_balance: settleFullInvoice,
            purchase_id: editPurchaseId,

            reason: editReason.trim(),

            admin_password: editAdminPassword,
          })
        : await window.api.createPurchaseInvoice({
            ...purchaseInput,

            settle_full_balance: settleFullInvoice,
          });

      if (isEditing) {
        showMessage(`تم تعديل فاتورة الشراء #${editPurchaseId}`);

        navigate('/purchase-history');

        return;
      }

      showMessage(
        result.remaining_amount > 0
          ? `تم حفظ فاتورة الشراء، المتبقي ${money(result.remaining_amount)}`
          : 'تم حفظ فاتورة الشراء مدفوعة بالكامل',
      );

      setBarcodePurchaseId(
        Number('purchaseId' in result ? result.purchaseId : editPurchaseId),
      );
      setBarcodePurchaseCopies(
        lines.reduce((total, line) => total + Number(line.quantity || 0), 0),
      );
      clearPurchaseDraftStorage();

      setSupplierId('');
      setSupplierSearch('');
      setLines([]);
      setPaidAmount('');
      setNotes('');
      setProductSearch('');
      setProductResults([]);
      setPaymentMethod('store_cash');
      setPurchaseFee('');
      setSettleFullInvoice(false);
      setDiscountType('amount');
      setDiscountDraft('');
    } catch (error) {
      console.error('Failed to save purchase:', error);
      showMessage(getErrorMessage(error, 'حدث خطأ أثناء حفظ فاتورة الشراء'));
    } finally {
      setSaving(false);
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

  return (
    <>
      <div
        className="purchase-hidden-scroll purchase-responsive-page"
        style={{
          display: 'grid',
          gap: '18px',
          height: '100%',
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          alignContent: 'start',
          paddingBottom: '24px',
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

        <div className="glass-card" style={cardStyle}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '10px',
              flexWrap: 'wrap',
              direction: 'rtl',
            }}
          >
            <h2
              style={{
                margin: 0,
                textAlign: 'right',
              }}
            >
              {isEditing
                ? `تعديل فاتورة شراء #${editPurchaseId}`
                : 'فاتورة شراء'}
            </h2>

            {!isEditing && (
              <button
                type="button"
                onClick={() => setPurchaseOrdersOpen(true)}
                style={{
                  ...primaryButtonStyle,

                  background: 'linear-gradient(135deg, #0f766e, #2563eb)',
                }}
              >
                إعادة الطلب وأوامر الشراء
              </button>
            )}
          </div>

          {isEditing && (
            <div
              style={{
                color: '#fbbf24',
                fontWeight: 800,
                fontSize: '13px',
                textAlign: 'right',
              }}
            >
              سيتم الاحتفاظ برقم الفاتورة وتاريخ إنشائها، وسيتم تسجيل التعديل في
              سجل العمليات.
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns:
                'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
              gap: '12px',
              direction: 'rtl',
            }}
          >
            <div style={{ display: 'grid', gap: '8px' }}>
              <label style={labelStyle}>بحث المورد</label>
              <input
                placeholder="اسم أو هاتف المورد"
                value={supplierSearch}
                onChange={(e) => setSupplierSearch(e.target.value)}
                style={inputStyle}
              />
            </div>

            <div style={{ display: 'grid', gap: '8px' }}>
              <label style={labelStyle}>اختيار المورد</label>
              <select
                value={supplierId}
                onChange={(e) =>
                  setSupplierId(e.target.value ? Number(e.target.value) : '')
                }
                style={inputStyle}
              >
                <option value="">اختار مورد</option>
                {suppliers.map((supplier) => (
                  <option key={supplier.id} value={supplier.id}>
                    {supplier.name} - رصيد:{' '}
                    {formatPreciseMoney(supplier.balance)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div
          className="glass-card"
          style={{
            ...cardStyle,
            overflow: 'visible',
            position: 'relative',
            zIndex: productResults.length > 0 ? 60 : undefined,
          }}
        >
          <div
            className="purchase-search-toolbar"
            style={{
              display: 'grid',
              gap: '12px',
              position: 'sticky',
              top: 0,
              zIndex: 50,
              background: 'var(--panel-2)',
              paddingBottom: '12px',
              borderRadius: '14px',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '10px',
                flexWrap: 'wrap',
                direction: 'rtl',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '10px',
                  flexWrap: 'wrap',
                  direction: 'rtl',
                }}
              >
                <h3 style={{ margin: 0, textAlign: 'right' }}>إضافة أصناف</h3>
                <select
                  aria-label="طريقة تسعير الأصناف الجديدة"
                  title="للأصناف الجديدة فقط — لا يغير الأصناف الموجودة"
                  value={defaultPriceUnits}
                  onChange={(e) => setDefaultPriceUnits(Number(e.target.value))}
                  style={{ ...inputStyle, width: 'auto', maxWidth: '100%' }}
                >
                  <option value={1}>الجديد: بالقطعة</option>
                  <option value={12}>الجديد: بالدستة</option>
                  <option value={6}>الجديد: عبوة 6 قطع</option>
                </select>

                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  style={{
                    ...inputStyle,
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

              {!isEditing && canManageProducts && (
                <button
                  type="button"
                  onClick={() => openQuickProductModal(productSearch)}
                  style={quickAddSmallButtonStyle}
                >
                  + إضافة سريع
                </button>
              )}
            </div>

            <div
              style={{
                position: 'relative',
                direction: 'rtl',
              }}
            >
              <input
                ref={productSearchRef}
                placeholder="بحث عن منتج / باركود / مقاس / لون"
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                onKeyDown={handleProductSearchKeyDown}
                style={{ ...inputStyle, width: '100%' }}
              />

              {productResults.length > 0 && (
                <div
                  className="theme-popover theme-dropdown purchase-product-dropdown purchase-hidden-scroll"
                  style={{
                    position: 'absolute',
                    top: 'calc(100% + 6px)',
                    right: 0,
                    left: 0,
                    zIndex: 9999,
                    background: '#111827',
                    border: '1px solid rgba(255,255,255,0.10)',
                    borderRadius: '12px',
                    maxHeight: '260px',
                    overflowY: 'auto',
                    overflowX: 'hidden',
                    boxShadow: '0 20px 50px rgba(0,0,0,0.45)',
                  }}
                >
                  {productResults.map((item) => (
                    <button
                      key={item.variant_id}
                      className="purchase-product-dropdown-item"
                      type="button"
                      onClick={() => addLine(item)}
                      style={{
                        width: '100%',
                        border: 'none',
                        background: 'transparent',
                        color: '#fff',
                        padding: '12px',
                        textAlign: 'right',
                        cursor: 'pointer',
                        display: 'grid',
                        gap: '4px',
                      }}
                    >
                      <strong>{item.product_name}</strong>
                      <span style={{ color: '#94a3b8', fontSize: '12px' }}>
                        {item.barcode || '—'} | {item.size || '—'} |{' '}
                        {item.color || '—'} | شراء: {money(item.buy_price)} |
                        بيع فعلي:{' '}
                        {money(getPurchaseEffectiveSellingPrice(item))}
                        {getPurchaseEffectiveSellingPrice(item) <
                          Number(item.sell_price) && (
                          <> (قبل الخصم: {money(item.sell_price)})</>
                        )}{' '}
                        | المخزون الحالي: {item.stock}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div
            className="purchase-lines-container"
            style={{
              overflowX: 'visible',
              overflowY: 'visible',
              maxWidth: '100%',
            }}
          >
            <table
              className="purchase-lines-table"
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
                    الكمية
                  </th>
                  <th data-column="price" style={thStyle}>
                    سعر المورد / طريقة التسعير
                  </th>
                  <th data-column="cost" style={thStyle}>
                    تكلفة الوحدة
                  </th>
                  <th data-column="total" style={thStyle}>
                    الإجمالي
                  </th>
                  <th data-column="remove" style={thStyle}>
                    حذف
                  </th>
                </tr>
              </thead>

              <tbody>
                {lines.map((line) => (
                  <tr
                    key={line.variant_id}
                    style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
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
                        <strong>{line.product_name}</strong>

                        {line.barcode && (
                          <span className="purchase-line-barcode">
                            {line.barcode}
                          </span>
                        )}

                        {line.catalog_available === false && (
                          <span
                            style={{
                              color: '#fca5a5',
                              fontSize: '11px',
                              fontWeight: 800,
                            }}
                          >
                            الصنف غير متاح حاليًا — راجع الفاتورة
                          </span>
                        )}

                        <span style={{ color: '#94a3b8', fontSize: '12px' }}>
                          {line.size || '—'} / {line.color || '—'} / مخزون:{' '}
                          {line.stock}
                        </span>

                        <span
                          style={{
                            color: '#22c55e',
                            fontSize: '12px',
                            fontWeight: 900,
                          }}
                        >
                          سعر البيع الفعلي:{' '}
                          {money(getPurchaseEffectiveSellingPrice(line))}
                          {getPurchaseEffectiveSellingPrice(line) <
                            Number(line.sell_price) && (
                            <small
                              style={{
                                color: '#94a3b8',
                                fontSize: '11px',
                                textDecoration: 'line-through',
                                marginRight: 8,
                              }}
                            >
                              {money(line.sell_price)}
                            </small>
                          )}
                        </span>
                      </div>
                    </td>

                    <td
                      data-column="quantity"
                      data-label="الكمية"
                      style={tdStyle}
                    >
                      <input
                        type="number"
                        min={1}
                        value={line.quantity}
                        onChange={(e) =>
                          updateLine(line.variant_id, {
                            quantity: Math.max(1, Number(e.target.value || 1)),
                          })
                        }
                        style={{
                          ...inputStyle,
                          width: '100%',
                          textAlign: 'center',
                        }}
                      />
                    </td>

                    <td
                      data-column="price"
                      data-label="سعر المورد / طريقة التسعير"
                      style={tdStyle}
                    >
                      <div style={{ display: 'grid', gap: 5, minWidth: 0 }}>
                        <select
                          aria-label={'طريقة تسعير ' + line.product_name}
                          value={
                            line.price_units === 12
                              ? 12
                              : (line.price_units ?? 1) === 1
                                ? 1
                                : 0
                          }
                          onChange={(e) => {
                            const units = Number(e.target.value) || 6;
                            updatePriceBasis(
                              line,
                              units,
                              ((line.supplier_price ?? line.unit_cost) /
                                (line.price_units ?? 1)) *
                                units,
                            );
                          }}
                          style={{ ...inputStyle, width: '100%', minWidth: 0 }}
                        >
                          <option value={1}>بالقطعة</option>
                          <option value={12}>بالدستة (12)</option>
                          <option value={0}>بالعبوة</option>
                        </select>
                        {(line.price_units ?? 1) > 1 &&
                          line.price_units !== 12 && (
                            <input
                              aria-label="عدد قطع العبوة"
                              type="number"
                              min={2}
                              max={10000}
                              step={1}
                              key={line.price_units}
                              defaultValue={line.price_units ?? 6}
                              onBlur={(e) => {
                                const units = Number(e.currentTarget.value);
                                if (
                                  !Number.isSafeInteger(units) ||
                                  units < 2 ||
                                  units > 10000
                                ) {
                                  e.currentTarget.value = String(
                                    line.price_units ?? 6,
                                  );
                                  return;
                                }
                                updatePriceBasis(
                                  line,
                                  units,
                                  line.supplier_price ?? line.unit_cost,
                                );
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  e.currentTarget.blur();
                                }
                              }}
                              style={{
                                ...inputStyle,
                                width: '100%',
                                textAlign: 'center',
                              }}
                            />
                          )}
                        <input
                          aria-label={'سعر المورد ' + line.product_name}
                          type="number"
                          min={0}
                          step="any"
                          value={line.supplier_price ?? line.unit_cost}
                          onChange={(e) =>
                            updatePriceBasis(
                              line,
                              line.price_units ?? 1,
                              Math.max(0, Number(e.target.value || 0)),
                            )
                          }
                          style={{
                            ...inputStyle,
                            width: '100%',
                            textAlign: 'center',
                          }}
                        />
                        {(line.price_units ?? 1) > 1 && (
                          <small
                            style={{
                              color: 'var(--muted)',
                              textAlign: 'center',
                              overflowWrap: 'anywhere',
                            }}
                          >
                            القطعة قبل الخصم:{' '}
                            {truncateForDisplay(line.unit_cost, 6)} ج.م
                          </small>
                        )}
                      </div>
                    </td>

                    <td
                      data-column="cost"
                      data-label="تكلفة الوحدة"
                      style={{ ...tdStyle, fontWeight: 900, color: '#6ee7b7' }}
                    >
                      <span
                        title={String(getPurchaseLineFinancial(line).unitCost)}
                        style={{ whiteSpace: 'nowrap' }}
                      >
                        {truncateForDisplay(
                          getPurchaseLineFinancial(line).unitCost,
                          6,
                        )}
                        {' ج.م'}
                      </span>
                    </td>

                    <td
                      data-column="total"
                      data-label="الإجمالي"
                      style={{ ...tdStyle, fontWeight: 900 }}
                    >
                      {money(getPurchaseLineFinancial(line).netTotal)}
                    </td>

                    <td data-column="remove" data-label="حذف" style={tdStyle}>
                      <button
                        type="button"
                        onClick={() => removeLine(line.variant_id)}
                        style={dangerButtonStyle}
                      >
                        حذف
                      </button>
                    </td>
                  </tr>
                ))}

                {lines.length === 0 && (
                  <tr>
                    <td
                      colSpan={6}
                      style={{
                        ...tdStyle,
                        textAlign: 'center',
                        color: '#94a3b8',
                        padding: '26px',
                      }}
                    >
                      لا توجد أصناف
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="glass-card" style={cardStyle}>
          <h3 style={{ margin: 0, textAlign: 'right' }}>الدفع والحساب</h3>

          <div className="purchase-finance-heading">ملخص الفاتورة</div>

          <div className="purchase-finance-grid purchase-invoice-summary">
            <div style={fieldStyle}>
              <label style={labelStyle}>الإجمالي قبل الخصم</label>
              <input
                value={money(subTotal)}
                readOnly
                style={{ ...inputStyle, opacity: 0.7 }}
              />
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>نوع الخصم</label>
              <select
                value={discountType}
                onChange={(e) =>
                  setDiscountType(e.target.value as 'amount' | 'percent')
                }
                style={inputStyle}
              >
                <option value="amount">خصم جنيه</option>
                <option value="percent">خصم %</option>
              </select>
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>الخصم</label>
              <input
                type="number"
                min={0}
                value={discountDraft}
                onChange={(e) => setDiscountDraft(e.target.value)}
                placeholder={
                  discountType === 'percent' ? 'مثال: 5' : 'مثال: 100'
                }
                style={inputStyle}
              />
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>قيمة الخصم المحاسبي</label>
              <input
                value={money(discountValue)}
                title={
                  purchaseFinancials
                    ? '\u0627\u0644\u062e\u0635\u0645 \u0642\u0628\u0644 \u0642\u0635 \u0627\u0644\u0643\u0633\u0648\u0631: ' +
                      purchaseFinancials.rawDiscount
                    : undefined
                }
                readOnly
                style={{ ...inputStyle, opacity: 0.7 }}
              />
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>الإجمالي الفعلي بعد الخصم</label>
              <input
                value={money(exactTotalAmount)}
                readOnly
                style={{ ...inputStyle, opacity: 0.7 }}
              />
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>فرق التقريب</label>

              <input
                value={formatSignedPreciseMoney(roundingAdjustment)}
                readOnly
                style={{
                  ...inputStyle,
                  opacity: 0.7,
                }}
              />
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>إجمالي الفاتورة</label>

              <input
                value={money(totalAmount)}
                readOnly
                style={{
                  ...inputStyle,
                  opacity: 0.7,
                }}
              />
            </div>
          </div>

          <div className="purchase-finance-heading">تفاصيل السداد</div>

          <div className="purchase-finance-grid purchase-settlement-grid">
            <div style={{ ...fieldStyle, minWidth: 0 }}>
              <label style={labelStyle}>المدفوع الآن</label>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 115px)',
                  alignItems: 'center',
                  gap: '8px',
                  minWidth: 0,
                }}
              >
                <input
                  type="number"
                  min={0}
                  step={1}
                  readOnly={settleFullInvoice}
                  value={
                    settleFullInvoice ? String(cashPaidAmount) : paidAmount
                  }
                  onChange={(e) => setPaidAmount(e.target.value)}
                  style={{
                    ...inputStyle,
                    minWidth: 0,
                    width: '100%',
                    boxSizing: 'border-box',
                  }}
                />

                <select
                  aria-label="طريقة سداد فاتورة الشراء"
                  value={settleFullInvoice ? 'full' : 'manual'}
                  onChange={(e) => {
                    const checked = e.target.value === 'full';

                    setSettleFullInvoice(checked);

                    if (checked) {
                      setPaidAmount(String(roundMoney(totalAmount)));
                    }
                  }}
                  style={{
                    ...inputStyle,
                    minWidth: 0,
                    width: '100%',
                    boxSizing: 'border-box',
                    fontSize: '12px',
                    fontWeight: 700,
                    padding: '0 6px',
                    color: settleFullInvoice ? '#6ee7b7' : '#cbd5e1',
                    borderColor: settleFullInvoice
                      ? 'rgba(110,231,183,0.35)'
                      : 'rgba(148,163,184,0.18)',
                    cursor: 'pointer',
                  }}
                >
                  <option value="manual">دفع عادي</option>
                  <option value="full">تسوية كاملة</option>
                </select>
              </div>

              {settleFullInvoice && (
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '3px 10px',
                    marginTop: '4px',
                    fontSize: '11px',
                    lineHeight: 1.6,
                    color: '#94a3b8',
                  }}
                >
                  <span>إقفال: {formatPreciseMoney(totalAmount)}</span>

                  <span>
                    فرق التسوية:{' '}
                    <strong style={{ color: '#fbbf24' }}>
                      {formatPreciseMoney(roundingAdjustment)}
                    </strong>
                  </span>
                </div>
              )}

              {purchaseOverpayment > 0 && (
                <div
                  style={{
                    color: '#6ee7b7',
                    fontSize: '13px',
                    fontWeight: 800,
                    marginTop: '8px',
                  }}
                >
                  سيتم ترحيل {formatPreciseMoney(purchaseOverpayment)} رصيدًا
                  لصالحنا عند المورد.
                </div>
              )}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>المتبقي للمورد</label>
              <input
                value={paymentPreviewReady ? money(remaining) : '---'}
                readOnly
                style={{ ...inputStyle, opacity: 0.7 }}
              />

              {supplierId && !paymentPreviewReady && (
                <small style={{ color: '#fbbf24' }}>
                  {'لم يتم تحديث الرصيد الدائن بعد'}
                </small>
              )}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>{'الرصيد الدائن المتاح'}</label>
              <input
                value={
                  creditPreviewReady ? money(availableSupplierCredit) : '---'
                }
                readOnly
                style={{ ...inputStyle, opacity: 0.7 }}
              />
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>{'المسدد من الرصيد الدائن'}</label>
              <input
                value={
                  paymentPreviewReady ? money(supplierCreditApplied) : '---'
                }
                readOnly
                style={{
                  ...inputStyle,
                  color: '#6ee7b7',
                  opacity: 0.85,
                }}
              />
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>{'إجمالي المسدد'}</label>
              <input
                value={paymentPreviewReady ? money(paid) : '---'}
                readOnly
                style={{
                  ...inputStyle,
                  color: '#6ee7b7',
                  opacity: 0.85,
                }}
              />
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>الحساب المالي</label>
              <select
                value={paymentMethod}
                onChange={(e) => {
                  setPaymentMethod(e.target.value);
                  setPurchaseFee('');
                }}
                style={inputStyle}
              >
                {configuredPaymentOptions(
                  CASH_ACCOUNT_OPTIONS,
                  paymentMethodSettings,
                  {
                    retain: [paymentMethod],
                    current: isEditing ? [originalPaymentMethod] : [],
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
              method={paymentMethod}
              value={purchaseFee}
              onChange={setPurchaseFee}
              amount={String(cashPaidAmount)}
              inputStyle={inputStyle}
            />
          </div>

          <div style={fieldStyle}>
            <label style={labelStyle}>ملاحظات</label>
            <input
              placeholder="أي ملاحظات على فاتورة الشراء"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              style={inputStyle}
            />
          </div>

          {isEditing && (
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
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="مثال: تصحيح كمية أو سعر شراء"
                  style={inputStyle}
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>كلمة مرور المدير</label>

                <input
                  type="password"
                  value={editAdminPassword}
                  onChange={(e) => setEditAdminPassword(e.target.value)}
                  style={inputStyle}
                />
              </div>
            </div>
          )}

          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-start',
              gap: '10px',
              flexWrap: 'wrap',
            }}
          >
            <button
              type="button"
              onClick={savePurchase}
              disabled={
                saving || lines.length === 0 || !supplierId || editLoading
              }
              style={{
                ...primaryButtonStyle,
                opacity:
                  saving || lines.length === 0 || !supplierId || editLoading
                    ? 0.6
                    : 1,

                cursor:
                  saving || lines.length === 0 || !supplierId || editLoading
                    ? 'not-allowed'
                    : 'pointer',
              }}
            >
              {saving
                ? 'جاري الحفظ...'
                : isEditing
                  ? 'حفظ تعديل الفاتورة'
                  : 'حفظ فاتورة الشراء'}
            </button>

            {isEditing && (
              <button
                type="button"
                onClick={() => navigate('/purchase-history')}
                disabled={saving}
                style={dangerButtonStyle}
              >
                إلغاء التعديل
              </button>
            )}
          </div>
        </div>
      </div>

      {barcodePurchaseId !== null && (
        <div
          className="theme-modal-overlay purchase-entry-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="طباعة باركود المشتريات بعد الحفظ"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 100001,
            background: 'rgba(0,0,0,0.70)',
            display: 'grid',
            placeItems: 'center',
            padding: '18px',
            direction: 'rtl',
          }}
        >
          <div
            className="theme-modal-card purchase-entry-dialog purchase-barcode-dialog"
            style={{
              width: 'min(520px, 100%)',
              padding: '24px',
              borderRadius: '18px',
              display: 'grid',
              gap: '14px',
              background: '#111827',
              border: '1px solid rgba(255,255,255,0.12)',
            }}
          >
            <h3 style={{ margin: 0, color: '#86efac' }}>
              تم حفظ فاتورة الشراء #{barcodePurchaseId}
            </h3>
            <p style={{ margin: 0, color: '#cbd5e1', lineHeight: 1.8 }}>
              هل تريد طباعة باركود الأصناف المشتراة؟ كل قطعة لها ملصق واحد حسب
              الكمية المحفوظة في الفاتورة.
            </p>
            <strong style={{ color: '#93c5fd' }}>
              إجمالي الملصقات: {barcodePurchaseCopies}
            </strong>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
              <button
                type="button"
                disabled={barcodePrinting}
                onClick={() => void printSavedPurchaseBarcodes()}
                style={{
                  ...primaryButtonStyle,
                  opacity: barcodePrinting ? 0.6 : 1,
                }}
              >
                {barcodePrinting
                  ? 'جاري تجهيز الطباعة...'
                  : 'طباعة باركود المشتريات'}
              </button>
              <button
                type="button"
                disabled={barcodePrinting}
                onClick={() => setBarcodePurchaseId(null)}
                style={{
                  padding: '10px 16px',
                  borderRadius: '10px',
                  border: '1px solid rgba(255,255,255,0.20)',
                  background: 'rgba(255,255,255,0.06)',
                  color: '#fff',
                  cursor: 'pointer',
                  fontWeight: 800,
                }}
              >
                تخطي الطباعة
              </button>
            </div>
          </div>
        </div>
      )}

      <PurchaseOrdersPanel
        open={purchaseOrdersOpen}
        onClose={() => setPurchaseOrdersOpen(false)}
        onPurchaseReceived={() => {
          void loadSuppliers(supplierSearch);
        }}
      />

      {quickProductOpen && canManageProducts && (
        <div
          className="theme-modal-overlay purchase-entry-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 100000,
            background: 'rgba(0,0,0,0.65)',
            display: 'grid',
            placeItems: 'center',
            padding: '18px',
          }}
        >
          <div
            className="glass-card purchase-entry-dialog purchase-quick-dialog"
            style={{
              width: 'min(760px, 100%)',
              borderRadius: '18px',
              padding: '18px',
              display: 'grid',
              gap: '14px',
              direction: 'rtl',
            }}
          >
            <h3 style={{ margin: 0 }}>إضافة سريع للفاتورة</h3>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setQuickMode('newProduct')}
                style={quickModeButtonStyle(quickMode === 'newProduct')}
              >
                منتج جديد
              </button>

              <button
                type="button"
                onClick={() => {
                  setQuickMode('newVariant');
                  setQuickProductSearch(
                    quickProductSearch || quickProductName || productSearch,
                  );
                }}
                style={quickModeButtonStyle(quickMode === 'newVariant')}
              >
                صنف لمنتج موجود
              </button>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  'repeat(auto-fit, minmax(min(100%, 180px), 1fr))',
                gap: '12px',
              }}
            >
              {quickMode === 'newProduct' ? (
                <div style={fieldStyle}>
                  <label style={labelStyle}>اسم المنتج</label>
                  <input
                    value={quickProductName}
                    onChange={(e) => setQuickProductName(e.target.value)}
                    style={inputStyle}
                    autoFocus
                  />
                </div>
              ) : (
                <div style={{ ...fieldStyle, gridColumn: '1 / -1' }}>
                  <label style={labelStyle}>اختيار المنتج الموجود</label>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns:
                        'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
                      gap: '8px',
                    }}
                  >
                    <input
                      placeholder="اكتب اسم المنتج الموجود"
                      value={quickProductSearch}
                      onChange={(e) => {
                        setQuickProductSearch(e.target.value);
                        setQuickExistingProductId('');
                      }}
                      style={inputStyle}
                      autoFocus
                    />

                    <select
                      value={quickExistingProductId}
                      onChange={(e) =>
                        setQuickExistingProductId(
                          e.target.value ? Number(e.target.value) : '',
                        )
                      }
                      style={inputStyle}
                    >
                      <option value="">اختار المنتج</option>
                      {quickExistingProducts.map((product) => (
                        <option key={product.id} value={product.id}>
                          {product.name} - أصناف:{' '}
                          {Number(
                            product.active_variants_count ??
                              product.variants_count ??
                              0,
                          )}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {quickMode === 'newProduct' && (
                <div style={fieldStyle}>
                  <label style={labelStyle}>التصنيف</label>

                  <select
                    value={quickCategoryId}
                    onChange={(e) =>
                      setQuickCategoryId(
                        e.target.value ? Number(e.target.value) : '',
                      )
                    }
                    style={inputStyle}
                  >
                    <option value="">بدون تصنيف</option>

                    {categories.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div style={fieldStyle}>
                <label style={labelStyle}>الباركود</label>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1fr) auto',
                    gap: '8px',
                  }}
                >
                  <input
                    value={quickBarcode}
                    onChange={(e) => setQuickBarcode(e.target.value)}
                    style={inputStyle}
                  />

                  <button
                    type="button"
                    onClick={() => setQuickBarcode(generateBarcodeValue())}
                    style={smallButtonStyle}
                  >
                    توليد
                  </button>
                </div>
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>المقاس</label>
                <input
                  value={quickSize}
                  onChange={(e) => setQuickSize(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>اللون</label>
                <input
                  value={quickColor}
                  onChange={(e) => setQuickColor(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>سعر الشراء</label>
                <input
                  type="number"
                  min={0}
                  value={quickBuyPrice}
                  onChange={(e) => setQuickBuyPrice(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>سعر البيع</label>
                <input
                  type="number"
                  min={0}
                  value={quickSellPrice}
                  onChange={(e) => setQuickSellPrice(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>السعر بعد الخصم</label>
                <input
                  type="number"
                  min={0}
                  value={quickDiscountPrice}
                  onChange={(e) => setQuickDiscountPrice(e.target.value)}
                  placeholder="اختياري"
                  style={inputStyle}
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>حد المخزون</label>
                <input
                  type="number"
                  min={0}
                  value={quickMinStock}
                  onChange={(e) => setQuickMinStock(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>الكمية في الفاتورة</label>
                <input
                  type="number"
                  min={1}
                  value={quickQuantity}
                  onChange={(e) => setQuickQuantity(e.target.value)}
                  style={inputStyle}
                />
              </div>
            </div>

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => void saveQuickProductFromPurchase()}
                disabled={quickProductSaving}
                style={{
                  ...primaryButtonStyle,
                  opacity: quickProductSaving ? 0.6 : 1,
                }}
              >
                {quickProductSaving
                  ? 'جاري الحفظ...'
                  : quickMode === 'newVariant'
                    ? 'حفظ الصنف وإضافته للفاتورة'
                    : 'حفظ المنتج وإضافته للفاتورة'}
              </button>

              <button
                type="button"
                onClick={() => setQuickProductOpen(false)}
                style={{
                  ...dangerButtonStyle,
                  height: '44px',
                }}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function money(value: unknown) {
  return formatPreciseMoney(value);
}

const cardStyle: CSSProperties = {
  padding: '18px',
  borderRadius: '18px',
  display: 'grid',
  gap: '14px',
};

const fieldStyle: CSSProperties = {
  display: 'grid',
  gap: '8px',
};

const labelStyle: CSSProperties = {
  color: '#cbd5e1',
  fontWeight: 800,
};

const inputStyle: CSSProperties = {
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

const primaryButtonStyle: CSSProperties = {
  border: 'none',
  height: '44px',
  borderRadius: '10px',
  background: 'linear-gradient(135deg, #6d5dfc, #7c3aed)',
  color: '#fff',
  fontWeight: 800,
  padding: '0 18px',
  cursor: 'pointer',
};

const quickAddSmallButtonStyle: CSSProperties = {
  border: 'none',
  height: '34px',
  borderRadius: '9px',
  background: 'linear-gradient(135deg, #16a34a, #22c55e)',
  color: '#fff',
  fontWeight: 900,
  padding: '0 12px',
  cursor: 'pointer',
  fontSize: '12px',
  whiteSpace: 'nowrap',
};

const smallButtonStyle: CSSProperties = {
  border: '1px solid rgba(255,255,255,0.10)',
  height: '44px',
  minWidth: '82px',
  borderRadius: '10px',
  background: 'rgba(255,255,255,0.06)',
  color: '#fff',
  fontWeight: 900,
  padding: '0 12px',
  cursor: 'pointer',
};

function quickModeButtonStyle(active: boolean): CSSProperties {
  return {
    border: active
      ? '1px solid rgba(34,197,94,0.70)'
      : '1px solid rgba(255,255,255,0.10)',
    height: '38px',
    borderRadius: '10px',
    background: active ? 'rgba(34,197,94,0.20)' : 'rgba(255,255,255,0.05)',
    color: active ? '#bbf7d0' : '#fff',
    fontWeight: 900,
    padding: '0 14px',
    cursor: 'pointer',
  };
}

const dangerButtonStyle: CSSProperties = {
  border: '1px solid #ef4444',
  height: '36px',
  borderRadius: '8px',
  background: 'rgba(239,68,68,0.10)',
  color: '#fca5a5',
  fontWeight: 800,
  padding: '0 12px',
  cursor: 'pointer',
};

const thStyle: CSSProperties = {
  padding: '10px 8px',
  fontWeight: 800,
  whiteSpace: 'nowrap',
  fontSize: '13px',
};

const tdStyle: CSSProperties = {
  padding: '10px 8px',
  color: '#e5e7eb',
  whiteSpace: 'nowrap',
  fontSize: '13px',
  verticalAlign: 'middle',
};
