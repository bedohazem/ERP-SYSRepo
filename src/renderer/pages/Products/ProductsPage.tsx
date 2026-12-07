import { useEffect, useMemo, useRef, useState } from 'react';
import BarcodePreview from '../../components/products/BarcodePreview';
import PaginationBar, {
  SYSTEM_PAGE_SIZE,
} from '../../components/PaginationBar';
import JsBarcode from 'jsbarcode';
import { truncateForDisplay } from '../../../shared/money';

import { useCatalogVersion } from '../../utils/use-catalog-version';

type Category = {
  id: number;
  name: string;
  description: string | null;
  is_active?: number;
};

type Product = {
  id: number;
  name: string;
  category_id: number | null;
  category_name: string | null;
  image_path: string | null;
  description: string | null;
  is_active: number;
  created_at: string;
  variants_count: number;
  active_variants_count: number;
};

type ProductVariant = {
  id: number;
  product_id: number;
  barcode: string;
  size: string;
  color: string;
  buy_price: number;
  sell_price: number;
  discount_price: number | null;
  min_stock: number;
  is_active: number;
  stock: number;
};

type VariantForm = {
  barcode: string;
  size: string;
  color: string;
  buy_price: string;
  sell_price: string;
  discount_price: string;
  min_stock: string;
  opening_qty: string;
};

const emptyVariant = (): VariantForm => ({
  barcode: '',
  size: '',
  color: '',
  buy_price: '',
  sell_price: '',
  discount_price: '',
  min_stock: '5',
  opening_qty: '0',
});

type BarcodeItemPosition =
  | 'top'
  | 'top-left'
  | 'top-right'
  | 'above_barcode'
  | 'below_barcode'
  | 'bottom'
  | 'bottom-left'
  | 'bottom-right'
  | 'hidden';

type BarcodeItemAlign = 'left' | 'center' | 'right';

type BarcodePrintSettings = {
  barcode_label_width_mm: number;
  barcode_label_height_mm: number;
  barcode_copies: number;
  barcode_auto_print_after_save: boolean;

  barcode_content_offset_x_mm: number;
  barcode_content_offset_y_mm: number;
  barcode_store_name_font_size: number;
  barcode_store_name_position: BarcodeItemPosition;
  barcode_store_name_align: BarcodeItemAlign;
  barcode_name_font_size: number;
  barcode_name_position: BarcodeItemPosition;
  barcode_name_align: BarcodeItemAlign;

  barcode_price_font_size: number;
  barcode_price_position: BarcodeItemPosition;
  barcode_price_align: BarcodeItemAlign;

  barcode_size_font_size: number;
  barcode_size_position: BarcodeItemPosition;
  barcode_size_align: BarcodeItemAlign;

  barcode_color_font_size: number;
  barcode_color_position: BarcodeItemPosition;
  barcode_color_align: BarcodeItemAlign;

  barcode_value_font_size: number;
  barcode_value_position: BarcodeItemPosition;
  barcode_value_align: BarcodeItemAlign;

  barcode_svg_height: number;
};

function escapeHtml(value: string) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function money(value: unknown) {
  return truncateForDisplay(value);
}

function purchasePrice(value: unknown) {
  const amount = Number(value ?? 0);

  return Number.isFinite(amount) ? String(amount) : '0';
}

type ProductsTab = 'list' | 'create' | 'edit';
type ProductEditMode = 'edit' | 'addVariant';

export default function ProductsPage() {
  const pageRef = useRef<HTMLDivElement | null>(null);
  const productsRequestIdRef = useRef(0);
  const [isCompact, setIsCompact] = useState(false);
  const [pageWidth, setPageWidth] = useState(
    typeof window !== 'undefined' ? window.innerWidth : 1200,
  );

  const isNarrowDesktop = pageWidth < 1200;
  const isWideDesktop = pageWidth >= 1200;
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [categoryRows, setCategoryRows] = useState<Category[]>([]);
  const [categoryDraft, setCategoryDraft] = useState('');
  const [editingCategoryId, setEditingCategoryId] = useState<number | null>(
    null,
  );
  const [editingCategoryName, setEditingCategoryName] = useState('');
  const [savingCategory, setSavingCategory] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [productsTotal, setProductsTotal] = useState(0);
  const [productPage, setProductPage] = useState(1);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [showCreate, setShowCreate] = useState(false);
  const [activeTab, setActiveTab] = useState<ProductsTab>('list');
  const [loading, setLoading] = useState(false);
  const [pageMessage, setPageMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [description, setDescription] = useState('');
  const [variants, setVariants] = useState<VariantForm[]>([emptyVariant()]);
  const [newEditVariant, setNewEditVariant] =
    useState<VariantForm>(emptyVariant());
  const [addingVariant, setAddingVariant] = useState(false);
  const [productEditMode, setProductEditMode] =
    useState<ProductEditMode>('edit');
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [variantsMap, setVariantsMap] = useState<
    Record<number, ProductVariant[]>
  >({});
  const [loadingVariants, setLoadingVariants] = useState<number | null>(null);

  const [printSettings, setPrintSettings] =
    useState<BarcodePrintSettings | null>(null);
  const [barcodeStoreName, setBarcodeStoreName] = useState('ERP Store');
  const [editingProductId, setEditingProductId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editCategoryId, setEditCategoryId] = useState('');
  const [editDescription, setEditDescription] = useState('');

  const [editVariants, setEditVariants] = useState<
    Array<{
      id: number;
      barcode: string;
      size: string;
      color: string;
      buy_price: string;
      sell_price: string;
      discount_price: string;
      min_stock: string;
      is_active: number;
    }>
  >([]);
  const [savingEdit, setSavingEdit] = useState(false);

  const [includeInactive, setIncludeInactive] = useState(false);
  const [includeInactiveVariants, setIncludeInactiveVariants] = useState(false);

  const [deactivateConfirm, setDeactivateConfirm] = useState<
    | {
        type: 'product';
        productId: number;
      }
    | {
        type: 'variant';
        productId: number;
        variantId: number;
      }
    | null
  >(null);

  const [confirmingDeactivate, setConfirmingDeactivate] = useState(false);

  const canSave = useMemo(() => {
    if (!name.trim()) return false;
    if (variants.length === 0) return false;

    return variants.every(
      (v) => v.barcode.trim() && v.buy_price.trim() && v.sell_price.trim(),
    );
  }, [name, variants]);

  function showMessage(
    type: 'success' | 'error',

    text: string,

    duration = type === 'error' ? 4500 : 1800,
  ) {
    setPageMessage({
      type,
      text,
    });

    setTimeout(() => {
      setPageMessage(null);
    }, duration);
  }

  async function reloadActiveCategories() {
    const data = await window.api.getCategories();
    setCategories(Array.isArray(data) ? data : []);
  }

  async function loadCategoryManager() {
    const data = await window.api.getCategories({ includeInactive: true });
    setCategoryRows(Array.isArray(data) ? data : []);
  }

  function openCategoryManager() {
    setCategoryModalOpen(true);
    setCategoryDraft('');
    setEditingCategoryId(null);
    setEditingCategoryName('');
    void loadCategoryManager();
  }

  async function saveCategory() {
    const name = categoryDraft.trim();

    if (!name) {
      showMessage('error', 'اكتب اسم التصنيف');
      return;
    }

    setSavingCategory(true);

    try {
      const result = await window.api.createCategory({
        name,
        description: null,
      });

      if (!result?.success) {
        showMessage('error', result?.message || 'فشل حفظ التصنيف');
        return;
      }

      setCategoryDraft('');
      await reloadActiveCategories();
      await loadCategoryManager();
      showMessage('success', 'تم حفظ التصنيف');
    } catch (error) {
      console.error(error);
      showMessage('error', 'حدث خطأ أثناء حفظ التصنيف');
    } finally {
      setSavingCategory(false);
    }
  }

  async function saveCategoryRename(categoryId: number) {
    const name = editingCategoryName.trim();

    if (!name) {
      showMessage('error', 'اكتب اسم التصنيف');
      return;
    }

    setSavingCategory(true);

    try {
      const result = await window.api.updateCategory({
        id: categoryId,
        name,
        description: null,
      });

      if (!result?.success) {
        showMessage('error', result?.message || 'فشل تعديل التصنيف');
        return;
      }

      setEditingCategoryId(null);
      setEditingCategoryName('');
      await reloadActiveCategories();
      await loadCategoryManager();
      showMessage('success', 'تم تعديل التصنيف');
    } catch (error) {
      console.error(error);
      showMessage('error', 'حدث خطأ أثناء تعديل التصنيف');
    } finally {
      setSavingCategory(false);
    }
  }

  async function toggleCategory(category: Category) {
    setSavingCategory(true);

    try {
      const nextActive = Number(category.is_active || 0) ? 0 : 1;

      const result = await window.api.toggleCategoryActive(
        category.id,
        nextActive,
      );

      if (!result?.success) {
        showMessage('error', result?.message || 'فشل تحديث التصنيف');
        return;
      }

      if (categoryFilter === String(category.id) && nextActive === 0) {
        setCategoryFilter('all');
      }

      await reloadActiveCategories();
      await loadCategoryManager();
      showMessage(
        'success',
        nextActive ? 'تم تفعيل التصنيف' : 'تم إخفاء التصنيف',
      );
    } catch (error) {
      console.error(error);
      showMessage('error', 'حدث خطأ أثناء تحديث التصنيف');
    } finally {
      setSavingCategory(false);
    }
  }

  async function loadStaticData() {
    try {
      const cachedLicenseStatus = window.__APP_LICENSE_STATUS__;

      const [cats, barcodeSettings, storeStatus] = await Promise.all([
        window.api.getCategories(),

        window.api.getBarcodePrintSettings(),

        cachedLicenseStatus
          ? Promise.resolve(cachedLicenseStatus)
          : window.api.getLicenseStatus(),
      ]);

      setCategories(Array.isArray(cats) ? cats : []);

      setPrintSettings(barcodeSettings);

      setBarcodeStoreName(
        String(storeStatus?.app_name || 'ERP Store').trim() || 'ERP Store',
      );
    } catch (error) {
      console.error('Failed to load products static data:', error);
    }
  }

  async function loadData(page = productPage) {
    const requestId = ++productsRequestIdRef.current;

    setLoading(true);

    try {
      const safePage = Math.max(1, Number(page || 1));

      const productResult = await window.api.getProductsPage({
        search: debouncedSearch,

        includeInactive,

        categoryId: categoryFilter,

        limit: SYSTEM_PAGE_SIZE,

        offset: (safePage - 1) * SYSTEM_PAGE_SIZE,
      });

      /*
       * لو المستخدم غيّر الفلتر بسرعة
       * لا نسمح لنتيجة طلب أقدم
       * إنها تغطي نتيجة الطلب الأحدث.
       */
      if (requestId !== productsRequestIdRef.current) {
        return;
      }

      setProducts(Array.isArray(productResult.rows) ? productResult.rows : []);

      setProductsTotal(Number(productResult.total || 0));

      setProductPage(safePage);
    } catch (error) {
      if (requestId !== productsRequestIdRef.current) {
        return;
      }

      console.error('Failed to load products page data:', error);

      showMessage('error', 'حدث خطأ أثناء تحميل المنتجات');
    } finally {
      if (requestId === productsRequestIdRef.current) {
        setLoading(false);
      }
    }
  }

  function updateNewEditVariant(key: keyof VariantForm, value: string) {
    setNewEditVariant((prev) => ({
      ...prev,
      [key]: value,
    }));
  }

  async function addVariantToEditingProduct() {
    if (!editingProductId) return;
    if (addingVariant) return;

    if (!newEditVariant.barcode.trim()) {
      showMessage('error', 'الباركود مطلوب');
      return;
    }

    if (!newEditVariant.buy_price.trim() || !newEditVariant.sell_price.trim()) {
      showMessage('error', 'سعر الشراء وسعر البيع مطلوبين');
      return;
    }

    const buyPrice = Number(newEditVariant.buy_price);
    const sellPrice = Number(newEditVariant.sell_price);
    const minStock = Number(newEditVariant.min_stock || 5);
    const openingQty = Number(newEditVariant.opening_qty || 0);

    if (!Number.isFinite(buyPrice) || buyPrice < 0) {
      showMessage('error', 'سعر الشراء غير صحيح');
      return;
    }

    if (!Number.isFinite(sellPrice) || sellPrice < 0) {
      showMessage('error', 'سعر البيع غير صحيح');
      return;
    }

    if (!Number.isFinite(minStock) || minStock < 0) {
      showMessage('error', 'حد المخزون غير صحيح');
      return;
    }

    if (!Number.isFinite(openingQty) || openingQty < 0) {
      showMessage('error', 'الرصيد الافتتاحي غير صحيح');
      return;
    }

    setAddingVariant(true);

    try {
      const result = await window.api.addProductVariant({
        product_id: editingProductId,
        barcode: newEditVariant.barcode.trim(),
        size: newEditVariant.size.trim(),
        color: newEditVariant.color.trim(),
        buy_price: buyPrice,
        sell_price: sellPrice,
        discount_price: newEditVariant.discount_price.trim()
          ? Number(newEditVariant.discount_price)
          : null,
        min_stock: minStock,
        opening_qty: openingQty,
      });

      if (!result.success) {
        showMessage('error', result.message || 'فشل إضافة الصنف');
        return;
      }

      const refreshed = await window.api.getProductVariants({
        productId: editingProductId,
        includeInactive: true,
      });

      const normalizedVariants = (
        Array.isArray(refreshed) ? refreshed : []
      ).map((v: ProductVariant) => ({
        id: v.id,
        barcode: v.barcode ?? '',
        size: v.size ?? '',
        color: v.color ?? '',
        buy_price: String(v.buy_price ?? 0),
        sell_price: String(v.sell_price ?? 0),
        discount_price:
          v.discount_price === null || v.discount_price === undefined
            ? ''
            : String(v.discount_price),
        min_stock: String(v.min_stock ?? 5),
        is_active: v.is_active ?? 1,
      }));

      setEditVariants(normalizedVariants);

      setVariantsMap((prev) => ({
        ...prev,
        [editingProductId]: Array.isArray(refreshed) ? refreshed : [],
      }));

      await loadData(productPage);

      setNewEditVariant(emptyVariant());
      showMessage('success', 'تم إضافة الصنف بنجاح');
    } catch (error) {
      console.error('Failed to add variant:', error);
      showMessage('error', 'حدث خطأ أثناء إضافة الصنف');
    } finally {
      setAddingVariant(false);
    }
  }

  useEffect(() => {
    const element = pageRef.current;

    if (!element) return;

    function updateCompact(width: number) {
      const safeWidth = width || window.innerWidth;

      setPageWidth(safeWidth);
      setIsCompact(safeWidth <= 900);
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
    void loadStaticData();
  }, []);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, 150);

    return () => {
      window.clearTimeout(handle);
    };
  }, [search]);

  useEffect(() => {
    setProductPage(1);
    void loadData(1);
  }, [debouncedSearch, includeInactive, categoryFilter]);

  const catalogVersion = useCatalogVersion();

  useEffect(() => {
    if (catalogVersion === 0) return;

    void loadData(productPage);
  }, [catalogVersion]);

  useEffect(() => {
    setVariantsMap({});
    setExpandedId(null);
  }, [includeInactiveVariants]);

  function updateVariant(index: number, key: keyof VariantForm, value: string) {
    setVariants((prev) =>
      prev.map((item, i) => (i === index ? { ...item, [key]: value } : item)),
    );
  }

  function addVariant() {
    setVariants((prev) => [...prev, emptyVariant()]);
  }

  function removeVariant(index: number) {
    setVariants((prev) => prev.filter((_, i) => i !== index));
  }

  function resetCreateForm() {
    setName('');
    setCategoryId('');
    setDescription('');
    setVariants([emptyVariant()]);
  }

  function openCreateTab() {
    setShowCreate(true);
    setActiveTab('create');

    setEditingProductId(null);
    setEditName('');
    setEditCategoryId('');
    setEditDescription('');
    setEditVariants([]);
  }

  async function handleSave() {
    if (!canSave || loading) return;

    setLoading(true);

    try {
      const result = await window.api.createProduct({
        name: name.trim(),
        category_id: categoryId ? Number(categoryId) : null,
        description: null,
        image_path: null,
        variants: variants.map((v) => ({
          barcode: v.barcode.trim(),
          size: v.size.trim(),
          color: v.color.trim(),
          buy_price: Number(v.buy_price),
          sell_price: Number(v.sell_price),

          discount_price: v.discount_price.trim()
            ? Number(v.discount_price)
            : null,

          min_stock: Number(v.min_stock || 5),
          opening_qty: Number(v.opening_qty || 0),
        })),
      });

      if (!result.success) {
        showMessage('error', result.message || 'فشل حفظ المنتج');
        return;
      }

      resetCreateForm();
      setShowCreate(false);
      setActiveTab('list');

      await reloadPrintSettings();
      await loadData(productPage);
      showMessage('success', 'تم حفظ المنتج بنجاح');
    } catch (error) {
      console.error('Failed to save product:', error);
      showMessage('error', 'حدث خطأ أثناء حفظ المنتج');
    } finally {
      setLoading(false);
    }
  }

  async function toggleExpand(productId: number) {
    if (expandedId === productId) {
      setExpandedId(null);
      return;
    }

    setExpandedId(productId);

    if (!variantsMap[productId]) {
      setLoadingVariants(productId);

      try {
        const data = await window.api.getProductVariants({
          productId,
          includeInactive: includeInactiveVariants,
        });

        setVariantsMap((prev) => ({
          ...prev,
          [productId]: Array.isArray(data) ? data : [],
        }));
      } catch (error) {
        console.error('Failed to load product variants:', error);
        showMessage('error', 'حدث خطأ أثناء تحميل الاصناف');
      } finally {
        setLoadingVariants(null);
      }
    }
  }

  function generateBarcodeValue(): string {
    const now = Date.now().toString().slice(-8);
    const random = Math.floor(1000 + Math.random() * 9000).toString();

    return `29${now}${random}`;
  }

  async function reloadPrintSettings() {
    try {
      const data = await window.api.getBarcodePrintSettings();
      setPrintSettings(data);
    } catch (error) {
      console.error('Failed to reload print settings:', error);
    }
  }

  async function printBarcodeLabel(input: {
    productName: string;
    barcode: string;
    size: string;
    color: string;

    originalPrice: number;
    discountPrice?: number | null;
  }) {
    if (!input.barcode?.trim()) {
      showMessage('error', 'لا يوجد باركود للطباعة');
      return;
    }

    if (!printSettings) {
      showMessage('error', 'إعدادات الطباعة غير جاهزة');
      return;
    }

    const widthMm = Number(printSettings.barcode_label_width_mm || 35);
    const heightMm = Number(printSettings.barcode_label_height_mm || 25);
    const copies = Math.max(1, Number(printSettings.barcode_copies || 1));
    const svgHeight = Math.max(
      10,
      Number(printSettings.barcode_svg_height || 22),
    );
    let barcodeSvg = '';

    try {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');

      svg.setAttribute('class', 'barcode');

      JsBarcode(svg, input.barcode, {
        format: 'CODE128',
        displayValue: false,
        width: 1.05,
        height: svgHeight,
        margin: 0,
      });

      barcodeSvg = svg.outerHTML;
    } catch (error) {
      console.error('Barcode print render failed:', error);
      showMessage('error', 'تعذر إنشاء الباركود للطباعة');
      return;
    }
    const contentOffsetX = Number(
      printSettings.barcode_content_offset_x_mm || 0,
    );
    const contentOffsetY = Number(
      printSettings.barcode_content_offset_y_mm || 0,
    );

    const originalPrice = Number(input.originalPrice || 0);

    const discountPrice =
      input.discountPrice === null || input.discountPrice === undefined
        ? null
        : Number(input.discountPrice);

    const hasDiscountPrice =
      discountPrice !== null &&
      Number.isFinite(discountPrice) &&
      discountPrice > 0 &&
      discountPrice < originalPrice;

    const priceHtml = hasDiscountPrice
      ? `
        <div class="price-pair">

          <div class="old-price">
            ${escapeHtml(money(originalPrice))}
          </div>

          <div class="discount-price">
            <span class="discount-label">
              بعد الخصم:
            </span>

            <span class="discount-value">
              ${escapeHtml(money(discountPrice))} ج.م
            </span>
          </div>

        </div>
      `
      : '';

    const itemDefs: Array<{
      key: string;
      value: string;
      html?: string;
      fontSize: number;
      position: BarcodeItemPosition;
      align: BarcodeItemAlign;
      className: string;
    }> = [
      {
        key: 'store-name',
        value: barcodeStoreName,
        fontSize: printSettings.barcode_store_name_font_size,
        position: printSettings.barcode_store_name_position,
        align: printSettings.barcode_store_name_align,
        className: 'store-name-item',
      },
      {
        key: 'name',
        value: input.productName,
        fontSize: printSettings.barcode_name_font_size,
        position: printSettings.barcode_name_position,
        align: printSettings.barcode_name_align,
        className: 'name-item',
      },
      {
        key: 'price',

        value: `${money(originalPrice)} ج.م`,

        html: hasDiscountPrice ? priceHtml : undefined,
        fontSize: printSettings.barcode_price_font_size,
        position: printSettings.barcode_price_position,
        align: printSettings.barcode_price_align,
        className: 'price-item',
      },
      {
        key: 'size',
        value: `المقاس: ${input.size || '—'}`,
        fontSize: printSettings.barcode_size_font_size,
        position: printSettings.barcode_size_position,
        align: printSettings.barcode_size_align,
        className: 'size-item',
      },
      {
        key: 'color',
        value: `اللون: ${input.color || '—'}`,
        fontSize: printSettings.barcode_color_font_size,
        position: printSettings.barcode_color_position,
        align: printSettings.barcode_color_align,
        className: 'color-item',
      },
    ].filter((item) => item.position !== 'hidden');

    const valuePosition = printSettings.barcode_value_position;
    const valueAlign = printSettings.barcode_value_align;
    const valueFontSize = printSettings.barcode_value_font_size;

    function alignToCss(
      position: BarcodeItemPosition,
      align: BarcodeItemAlign,
    ) {
      if (position.endsWith('-left')) return 'left';
      if (position.endsWith('-right')) return 'right';

      return align;
    }

    function renderItems(position: BarcodeItemPosition) {
      return itemDefs
        .filter((item) => item.position === position)
        .map(
          (item) => `
            <div
              class="text-item ${item.className}"
              style="
                font-size:${Number(item.fontSize)}px;
                text-align:${alignToCss(item.position, item.align)};
              "
            >
              ${item.html ? item.html : escapeHtml(item.value)}
            </div>
          `,
        )
        .join('');
    }

    function renderBarcodeValue(position: BarcodeItemPosition) {
      if (valuePosition !== position || valuePosition === 'hidden') return '';

      return `
        <div
          class="barcode-value"
          style="
            font-size:${Number(valueFontSize)}px;
            text-align:${alignToCss(valuePosition, valueAlign)};
          "
        >
          ${escapeHtml(input.barcode)}
        </div>
      `;
    }

    const renderSingleZone = (position: BarcodeItemPosition) => {
      const textHtml = renderItems(position) + renderBarcodeValue(position);

      if (!textHtml) return '';

      return `
        <div class="zone zone-${position}">
          ${textHtml}
        </div>
      `;
    };

    const renderTripleRow = (
      leftPos: BarcodeItemPosition,
      centerPos: BarcodeItemPosition,
      rightPos: BarcodeItemPosition,
      rowClass: string,
    ) => {
      const leftHtml = renderItems(leftPos) + renderBarcodeValue(leftPos);
      const centerHtml = renderItems(centerPos) + renderBarcodeValue(centerPos);
      const rightHtml = renderItems(rightPos) + renderBarcodeValue(rightPos);

      if (!leftHtml && !centerHtml && !rightHtml) return '';

      return `
        <div class="triple-row ${rowClass}">
          <div class="triple-cell left">${leftHtml}</div>
          <div class="triple-cell center">${centerHtml}</div>
          <div class="triple-cell right">${rightHtml}</div>
        </div>
      `;
    };

    const labelsHtml = Array.from({ length: copies })
      .map(
        () => `
          <div class="label">
            <div class="label-content">
              ${renderTripleRow('top-left', 'top', 'top-right', 'row-top')}
              ${renderSingleZone('above_barcode')}

              <div class="barcode-zone">
                ${barcodeSvg}
              </div>

              ${renderSingleZone('below_barcode')}
              ${renderTripleRow('bottom-left', 'bottom', 'bottom-right', 'row-bottom')}
            </div>
          </div>
        `,
      )
      .join('');

    const content = `
      <html dir="ltr">
        <head>
          <title>طباعة باركود</title>
          <style>
            @page {
              size: ${widthMm}mm ${heightMm}mm;
              margin: 0;
            }

            html, body {
              margin: 0;
              padding: 0;
              width: 100%;
              background: white;
              font-family: Arial, sans-serif;
            }

            body {
              display: flex;
              flex-direction: column;
              align-items: center;
            }

            .label {
              width: ${widthMm}mm;
              height: ${heightMm}mm;
              box-sizing: border-box;
              page-break-after: always;
              overflow: hidden;
              position: relative;
            }
            .label-content {
              width: 100%;
              height: 100%;
              box-sizing: border-box;
              padding: 1.5mm;
              display: grid;
              grid-template-rows: auto auto auto auto;
              gap: 0.4mm;
              transform: translate(${contentOffsetX}mm, ${contentOffsetY}mm);
            }

            .label:last-child {
              page-break-after: auto;
            }

            .zone {
              width: 100%;
            }

            .zone-top,
            .zone-above_barcode,
            .zone-below_barcode,
            .zone-bottom {
              text-align: center;
            }

            .zone-top-left,
            .zone-bottom-left {
              text-align: left;
            }

            .zone-top-right,
            .zone-bottom-right {
              text-align: right;
            }

            .triple-row {
              width: 100%;
              display: grid;
              grid-template-columns: 1fr 1fr 1fr;
              align-items: center;
              gap: 1mm;
            }

            .triple-cell {
              min-width: 0;
            }

            .triple-cell.left {
              text-align: left;
            }

            .triple-cell.center {
              text-align: center;
            }

            .triple-cell.right {
              text-align: right;
            }

            .text-item,
            .barcode-value {
              line-height: 1.1;
              white-space: nowrap;
              overflow: hidden;
              text-overflow: ellipsis;
            }

            .store-name-item,
            .price-item,
            .name-item {
              font-weight: bold;
            }

            .store-name-item {
              unicode-bidi: plaintext;
              overflow: visible;
              text-overflow: clip;
              position: relative;
              z-index: 2;
            }

            .price-pair {
              width: 100%;
              display: block;
              line-height: 1;
            }

            .old-price {
              position: relative;
              display: inline-block;
              width: fit-content;
              font-size: 0.85em;
              font-weight: 700;
              direction: ltr;
              line-height: 1;
              margin-bottom: 0.4mm;
            }

            .old-price::after {
              content: "";
              position: absolute;
              left: -6%;
              right: -6%;
              top: 50%;
              height: 1.2px;
              background: #000;
              transform: rotate(-14deg);
              transform-origin: center;
            }

            .discount-price {
              display: inline-flex;
              align-items: center;
              gap: 1mm;
              white-space: nowrap;
              direction: rtl;
              line-height: 1;
            }

            .discount-label {
              font-size: 0.78em;
              font-weight: 700;
            }

            .discount-value {
              font-size: 1.1em;
              font-weight: 900;
              direction: ltr;
            }

            .barcode-zone {
              display: flex;
              align-items: center;
              justify-content: center;
              min-height: ${svgHeight}px;
            }

            .barcode {
              width: ${Math.max(widthMm - 4, 20)}mm;
              height: ${svgHeight}px;
              display: block;
            }
          </style>
        </head>

        <body>
          ${labelsHtml}
        </body>
      </html>
    `;

    try {
      const result = await window.api.printHtmlWithDialog({
        html: content,
        previewWidth: 500,
        previewHeight: 700,
      });

      if (!result.ok && !result.canceled) {
        showMessage('error', result.message || 'تعذر فتح نافذة طباعة الباركود');
      }
    } catch (error) {
      console.error('Failed to print barcode:', error);
      showMessage('error', 'تعذر فتح نافذة طباعة الباركود');
    }
  }

  async function openEditProduct(
    product: Product,
    mode: ProductEditMode = 'edit',
  ) {
    setShowCreate(false);
    setActiveTab('edit');
    setProductEditMode(mode);

    if (mode === 'addVariant') {
      setNewEditVariant(emptyVariant());
    }

    setEditingProductId(product.id);
    setEditName(product.name);
    setEditCategoryId(product.category_id ? String(product.category_id) : '');
    setEditDescription(product.description || '');

    try {
      const data = await window.api.getProductVariants({
        productId: product.id,
        includeInactive: true,
      });

      setEditVariants(
        (Array.isArray(data) ? data : [])
          .filter((v: ProductVariant) => Number(v.is_active ?? 1) === 1)
          .map((v: ProductVariant) => ({
            id: v.id,
            barcode: v.barcode ?? '',
            size: v.size ?? '',
            color: v.color ?? '',
            buy_price: String(v.buy_price ?? 0),
            sell_price: String(v.sell_price ?? 0),
            discount_price:
              v.discount_price === null || v.discount_price === undefined
                ? ''
                : String(v.discount_price),
            min_stock: String(v.min_stock ?? 5),
            is_active: v.is_active ?? 1,
          })),
      );
    } catch (error) {
      console.error('Failed to load edit variants:', error);
      showMessage('error', 'حدث خطأ أثناء تحميل بيانات المنتج');
    }
  }

  function closeEditProduct() {
    setEditingProductId(null);
    setEditName('');
    setEditCategoryId('');
    setEditDescription('');
    setEditVariants([]);
    setProductEditMode('edit');
    setActiveTab('list');
  }

  function updateEditVariant(
    index: number,
    key:
      | 'barcode'
      | 'size'
      | 'color'
      | 'buy_price'
      | 'sell_price'
      | 'discount_price'
      | 'min_stock',
    value: string,
  ) {
    setEditVariants((prev) =>
      prev.map((item, i) => (i === index ? { ...item, [key]: value } : item)),
    );
  }

  async function handleSaveEdit() {
    if (!editingProductId) return;

    if (!editName.trim()) {
      showMessage('error', 'اسم المنتج مطلوب');
      return;
    }

    setSavingEdit(true);

    try {
      const productResult = await window.api.updateProduct({
        id: editingProductId,
        name: editName.trim(),
        category_id: editCategoryId ? Number(editCategoryId) : null,
        description: null,
        image_path: null,
        variants: editVariants.map((variant) => ({
          id: variant.id,
          barcode: variant.barcode.trim(),
          size: variant.size.trim(),
          color: variant.color.trim(),

          buy_price: Number(variant.buy_price),
          sell_price: Number(variant.sell_price),

          discount_price: variant.discount_price.trim()
            ? Number(variant.discount_price)
            : null,

          min_stock: Number(variant.min_stock || 5),
          is_active: variant.is_active,
        })),
      });

      if (!productResult.success) {
        showMessage('error', productResult.message || 'فشل تعديل المنتج');
        return;
      }

      await loadData(productPage);

      if (expandedId === editingProductId) {
        const refreshed = await window.api.getProductVariants({
          productId: editingProductId,
          includeInactive: includeInactiveVariants,
        });

        setVariantsMap((prev) => ({
          ...prev,
          [editingProductId]: Array.isArray(refreshed) ? refreshed : [],
        }));
      }

      closeEditProduct();
    } catch (error) {
      console.error('Failed to save edit product:', error);
      showMessage('error', 'حدث خطأ أثناء حفظ التعديلات');
    } finally {
      setSavingEdit(false);
    }
  }

  async function applyProductActive(productId: number, nextActive: number) {
    try {
      const result = await window.api.toggleProductActive(
        productId,
        nextActive,
      );

      if (result?.success === false) {
        showMessage('error', result.message || 'تعذر تحديث حالة المنتج');
        return;
      }

      await loadData(productPage);

      if (expandedId === productId) {
        setExpandedId(null);
      }

      showMessage(
        'success',
        nextActive ? 'تم تفعيل المنتج' : 'تم تعطيل المنتج',
      );
    } catch (error) {
      console.error('Failed to toggle product active state:', error);

      showMessage('error', 'حدث خطأ أثناء تحديث حالة المنتج');
    }
  }

  function handleToggleProductActive(productId: number, currentState: number) {
    if (currentState) {
      setDeactivateConfirm({
        type: 'product',
        productId,
      });

      return;
    }

    void applyProductActive(productId, 1);
  }

  async function applyVariantActive(
    productId: number,
    variantId: number,
    nextActive: number,
  ) {
    try {
      const result = await window.api.toggleVariantActive(
        variantId,
        nextActive,
      );

      if (result?.success === false) {
        showMessage('error', result.message || 'تعذر تحديث حالة الصنف');
        return;
      }

      const refreshed = await window.api.getProductVariants({
        productId,
        includeInactive: includeInactiveVariants,
      });

      setVariantsMap((prev) => ({
        ...prev,

        [productId]: Array.isArray(refreshed) ? refreshed : [],
      }));

      await loadData(productPage);

      showMessage('success', nextActive ? 'تم تفعيل الصنف' : 'تم تعطيل الصنف');
    } catch (error) {
      console.error('Failed to toggle variant active state:', error);

      showMessage('error', 'حدث خطأ أثناء تحديث حالة الصنف');
    }
  }

  function handleToggleVariantActive(
    productId: number,
    variantId: number,
    currentState: number,
  ) {
    if (currentState) {
      setDeactivateConfirm({
        type: 'variant',
        productId,
        variantId,
      });

      return;
    }

    void applyVariantActive(productId, variantId, 1);
  }

  async function confirmDeactivate() {
    if (!deactivateConfirm || confirmingDeactivate) {
      return;
    }

    const target = deactivateConfirm;

    setConfirmingDeactivate(true);

    try {
      if (target.type === 'product') {
        await applyProductActive(target.productId, 0);
      } else {
        await applyVariantActive(target.productId, target.variantId, 0);
      }

      setDeactivateConfirm(null);
    } finally {
      setConfirmingDeactivate(false);
    }
  }

  const productGridMinWidth = '100%';

  const variantGridColumns =
    'minmax(140px, 1.6fr) minmax(0, 0.8fr) minmax(0, 0.9fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 0.7fr) minmax(0, 0.9fr)';

  return (
    <div
      className="products-responsive-page"
      ref={pageRef}
      style={{
        display: 'grid',
        gap: '16px',
        width: '100%',
        maxWidth: '100%',
        height: '100%',
        minHeight: 0,
        overflow: 'hidden',
        gridTemplateRows:
          activeTab === 'list'
            ? 'auto auto minmax(0, 1fr)'
            : 'auto minmax(0, 1fr)',
        alignContent: 'stretch',
      }}
    >
      {pageMessage && (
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

      {deactivateConfirm && (
        <div
          className="theme-modal-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 999999,
            background: 'rgba(2,6,23,0.78)',
            display: 'grid',
            placeItems: 'center',
            padding: '20px',
          }}
        >
          <div
            className="theme-modal-card products-dialog"
            role="dialog"
            aria-modal="true"
            style={{
              width: '420px',
              maxWidth: '95vw',
              borderRadius: '18px',
              padding: '22px',
              background: 'var(--bg-soft)',
              border: '1px solid var(--border)',
              boxShadow: '0 24px 70px rgba(0,0,0,0.45)',
              direction: 'rtl',
              display: 'grid',
              gap: '16px',
            }}
          >
            <div>
              <h3
                style={{
                  margin: '0 0 8px',
                  color: '#f8fafc',
                }}
              >
                تأكيد التعطيل
              </h3>

              <div
                style={{
                  color: '#cbd5e1',
                  lineHeight: 1.8,
                }}
              >
                {deactivateConfirm.type === 'product'
                  ? 'هل أنت متأكد من تعطيل هذا المنتج؟ لن يظهر في العمليات الجديدة حتى يتم تفعيله مرة أخرى.'
                  : 'هل أنت متأكد من تعطيل هذا الصنف؟ لن يظهر في العمليات الجديدة حتى يتم تفعيله مرة أخرى.'}
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                gap: '10px',
              }}
            >
              <button
                type="button"
                onClick={() => void confirmDeactivate()}
                disabled={confirmingDeactivate}
                style={{
                  flex: 1,
                  height: '42px',
                  borderRadius: '10px',
                  border: '1px solid rgba(239,68,68,0.35)',
                  background: 'rgba(239,68,68,0.14)',
                  color: '#fca5a5',
                  fontWeight: 900,
                  cursor: 'pointer',
                  opacity: confirmingDeactivate ? 0.6 : 1,
                }}
              >
                {confirmingDeactivate ? 'جاري التعطيل...' : 'نعم، تعطيل'}
              </button>

              <button
                type="button"
                onClick={() => setDeactivateConfirm(null)}
                disabled={confirmingDeactivate}
                style={{
                  flex: 1,
                  height: '42px',
                  borderRadius: '10px',
                  border: '1px solid rgba(148,163,184,0.25)',
                  background: 'rgba(148,163,184,0.08)',
                  color: '#cbd5e1',
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'list' && (
        <div
          className="glass-card products-filter-card"
          style={{
            borderRadius: '24px',
            padding: isNarrowDesktop ? '16px' : '20px',
            display: 'grid',
            gap: '12px',
            maxWidth: '100%',
            overflow: 'hidden',
          }}
        >
          <div
            className="products-filter-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: isCompact
                ? '1fr'
                : 'minmax(260px, 1fr) minmax(190px, 260px) auto auto',
              alignItems: 'center',
              gap: '12px',
              maxWidth: '100%',
            }}
          >
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ابحث باسم المنتج أو التصنيف أو الباركود أو المقاس أو اللون..."
              style={inputStyle}
            />

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              style={inputStyle}
            >
              <option value="all">كل التصنيفات</option>

              <option value="uncategorized">بدون تصنيف</option>

              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={openCategoryManager}
              style={{
                ...secondaryButtonStyle,
                width: undefined,
                whiteSpace: 'nowrap',
              }}
            >
              إدارة التصنيفات
            </button>

            <button
              type="button"
              onClick={openCreateTab}
              style={{
                ...primaryButtonStyle,
                width: undefined,
              }}
            >
              + إضافة منتج
            </button>
          </div>

          <div
            style={{
              display: 'flex',
              gap: '12px',
              flexWrap: 'wrap',
              color: '#cbd5e1',
              direction: 'rtl',
            }}
          >
            <label style={checkboxLabelStyle}>
              <input
                type="checkbox"
                checked={includeInactive}
                onChange={(e) => setIncludeInactive(e.target.checked)}
              />
              <span>عرض المنتجات الموقوفة</span>
            </label>

            <label style={checkboxLabelStyle}>
              <input
                type="checkbox"
                checked={includeInactiveVariants}
                onChange={(e) => setIncludeInactiveVariants(e.target.checked)}
              />
              <span>عرض الاصناف الموقوفة</span>
            </label>
            <div
              style={{
                marginInlineStart: 'auto',

                display: 'flex',
                alignItems: 'center',

                padding: '7px 12px',

                borderRadius: '10px',

                border: '1px solid rgba(56,189,248,0.22)',

                background: 'rgba(56,189,248,0.08)',

                color: '#7dd3fc',

                fontSize: '13px',
                fontWeight: 900,

                whiteSpace: 'nowrap',
              }}
            >
              عدد المنتجات: {productsTotal}
            </div>
          </div>
        </div>
      )}
      <div
        className="glass-card products-tab-bar"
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
          onClick={() => setActiveTab('list')}
          style={tabButtonStyle(activeTab === 'list')}
        >
          قائمة المنتجات
        </button>

        <button
          type="button"
          onClick={openCreateTab}
          style={tabButtonStyle(activeTab === 'create')}
        >
          إضافة منتج
        </button>

        <button
          type="button"
          disabled={!editingProductId}
          onClick={() => {
            if (editingProductId) setActiveTab('edit');
          }}
          style={{
            ...tabButtonStyle(activeTab === 'edit'),
            opacity: editingProductId ? 1 : 0.45,
            cursor: editingProductId ? 'pointer' : 'not-allowed',
          }}
        >
          تعديل المنتج
        </button>
      </div>
      {activeTab === 'list' && (
        <div
          className="glass-card fixed-table-card list-scroll products-list"
          style={{
            borderRadius: '24px',
            padding: isNarrowDesktop ? '16px' : '20px',
            maxWidth: '100%',
          }}
        >
          <div
            style={{ fontSize: '20px', fontWeight: 700, marginBottom: '16px' }}
          >
            المنتجات
          </div>

          <div style={{ display: 'grid', gap: '12px', maxWidth: '100%' }}>
            {products.length === 0 ? (
              <div style={{ color: '#94a3b8' }}>لا توجد منتجات حتى الآن</div>
            ) : (
              products.map((product) => {
                const isOpen = expandedId === product.id;
                const searchValue = search.trim().toLowerCase();

                const productMatchesSearch =
                  !searchValue ||
                  product.name?.toLowerCase().includes(searchValue) ||
                  product.category_name?.toLowerCase().includes(searchValue);

                const productVariants = (variantsMap[product.id] || []).filter(
                  (variant) => {
                    if (!searchValue) return true;

                    // لو البحث باسم المنتج أو التصنيف، اعرض كل أصناف المنتج
                    if (productMatchesSearch) return true;

                    // لو البحث بباركود / مقاس / لون
                    return (
                      String(variant.barcode || '')
                        .toLowerCase()
                        .includes(searchValue) ||
                      String(variant.size || '')
                        .toLowerCase()
                        .includes(searchValue) ||
                      String(variant.color || '')
                        .toLowerCase()
                        .includes(searchValue)
                    );
                  },
                );

                return (
                  <div
                    key={product.id}
                    className="soft-card product-list-card"
                    style={{
                      borderRadius: '18px',
                      padding: isCompact ? '12px' : '16px',
                      display: 'grid',
                      gap: '12px',
                      maxWidth: '100%',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      className="product-list-card-header"
                      onClick={() => void toggleExpand(product.id)}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: isCompact
                          ? '1fr'
                          : 'minmax(0, 1fr) auto',
                        alignItems: 'center',
                        gap: '12px',
                        cursor: 'pointer',
                        minWidth: 0,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontWeight: 700,
                            fontSize: '16px',
                            whiteSpace: 'normal',
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {product.name}
                        </div>

                        <div
                          className={`product-status-text ${product.is_active ? 'is-active' : 'is-inactive'}`}
                          style={{
                            fontSize: '12px',
                            marginTop: '6px',
                            fontWeight: 900,
                          }}
                        >
                          {product.is_active ? 'نشط' : 'موقوف'}
                        </div>

                        <div
                          style={{
                            color: '#94a3b8',
                            fontSize: '13px',
                            marginTop: '6px',
                          }}
                        >
                          التصنيف: {product.category_name || '—'}
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            gap: '8px',
                            flexWrap: 'wrap',
                            marginTop: '8px',
                          }}
                        >
                          <span
                            style={{
                              padding: '5px 10px',
                              borderRadius: '999px',
                              background: 'rgba(37,99,235,0.14)',
                              border: '1px solid rgba(37,99,235,0.25)',
                              color: '#bfdbfe',
                              fontSize: '12px',
                              fontWeight: 800,
                            }}
                          >
                            الأصناف: {Number(product.variants_count || 0)}
                          </span>

                          <span
                            style={{
                              padding: '5px 10px',
                              borderRadius: '999px',
                              background: 'rgba(16,185,129,0.12)',
                              border: '1px solid rgba(16,185,129,0.25)',
                              color: '#86efac',
                              fontSize: '12px',
                              fontWeight: 800,
                            }}
                          >
                            النشطة: {Number(product.active_variants_count || 0)}
                          </span>
                        </div>
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '10px',
                          flexWrap: 'wrap',
                          justifyContent: isCompact ? 'flex-start' : 'flex-end',
                        }}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void openEditProduct(product, 'edit');
                          }}
                          style={secondarySmallButtonStyle}
                        >
                          تعديل
                        </button>
                        <button
                          type="button"
                          className="product-action-button add-variant"
                          onClick={(e) => {
                            e.stopPropagation();
                            void openEditProduct(product, 'addVariant');
                          }}
                          style={{
                            ...secondarySmallButtonStyle,
                            color: '#6ee7b7',
                            border: '1px solid rgba(16,185,129,0.28)',
                            background: 'rgba(16,185,129,0.10)',
                          }}
                        >
                          + صنف
                        </button>
                        <button
                          type="button"
                          className={`product-action-button ${product.is_active ? 'deactivate-product' : 'activate-product'}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleProductActive(
                              product.id,
                              product.is_active,
                            );
                          }}
                          style={{
                            ...dangerButtonStyle,
                            height: '40px',
                            padding: '0 12px',
                            color: product.is_active ? '#fca5a5' : '#86efac',
                            border: product.is_active
                              ? '1px solid rgba(239,68,68,0.25)'
                              : '1px solid rgba(34,197,94,0.25)',
                            background: product.is_active
                              ? 'rgba(239,68,68,0.12)'
                              : 'rgba(34,197,94,0.12)',
                          }}
                        >
                          {product.is_active ? 'تعطيل' : 'تفعيل'}
                        </button>

                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '12px',
                            color: '#60a5fa',
                            fontWeight: 600,
                          }}
                        >
                          <span>#{product.id}</span>
                          <span>{isOpen ? '▲' : '▼'}</span>
                        </div>
                      </div>
                    </div>

                    {isOpen && (
                      <div
                        style={{
                          marginTop: '4px',
                          borderTop: '1px solid rgba(255,255,255,0.08)',
                          paddingTop: '12px',
                          maxWidth: '100%',
                          overflow: 'hidden',
                        }}
                      >
                        {loadingVariants === product.id ? (
                          <div style={{ color: '#94a3b8' }}>
                            جاري تحميل الاصناف...
                          </div>
                        ) : productVariants.length === 0 ? (
                          <div style={{ color: '#94a3b8' }}>
                            لا توجد variants لهذا المنتج
                          </div>
                        ) : (
                          <div
                            className="product-variants-container"
                            style={{
                              overflowX: 'visible',
                              maxWidth: '100%',
                              direction: 'rtl',
                            }}
                          >
                            <div
                              style={{
                                display: 'grid',
                                gap: '10px',
                                minWidth: productGridMinWidth,
                              }}
                            >
                              <div
                                className="product-variant-header"
                                style={{
                                  display: 'grid',
                                  gridTemplateColumns: variantGridColumns,
                                  gap: '10px',
                                  padding: '10px 12px',
                                  borderRadius: '12px',
                                  background: 'rgba(37,99,235,0.10)',
                                  fontSize: '13px',
                                  fontWeight: 700,
                                  color: '#cbd5e1',
                                  minWidth: 0,
                                  alignItems: 'center',
                                }}
                              >
                                <div>الباركود</div>
                                <div>المقاس</div>
                                <div>اللون</div>
                                <div>سعر الشراء</div>
                                <div>سعر البيع</div>
                                <div>المخزون</div>

                                <div>الحالة</div>
                              </div>

                              {productVariants.map((variant) => {
                                const isLowStock =
                                  Number(variant.stock) <=
                                  Number(variant.min_stock);

                                return (
                                  <div
                                    key={variant.id}
                                    className="product-variant-card"
                                    style={{
                                      display: 'grid',
                                      gap: '12px',
                                      padding: '12px',
                                      borderRadius: '14px',
                                      background: 'rgba(255,255,255,0.03)',
                                      border:
                                        '1px solid rgba(255,255,255,0.06)',
                                    }}
                                  >
                                    <div
                                      className="product-variant-row"
                                      style={{
                                        display: 'grid',
                                        gridTemplateColumns: variantGridColumns,
                                        gap: '10px',
                                        fontSize: '13px',
                                        alignItems: 'center',
                                        minWidth: 0,
                                      }}
                                    >
                                      <div>{variant.barcode || '—'}</div>
                                      <div>{variant.size || '—'}</div>
                                      <div>{variant.color || '—'}</div>
                                      <div>
                                        {purchasePrice(variant.buy_price)} ج
                                      </div>
                                      <div
                                        style={{
                                          display: 'grid',
                                          gap: '2px',
                                        }}
                                      >
                                        {Number(variant.discount_price || 0) >
                                          0 &&
                                        Number(variant.discount_price) <
                                          Number(variant.sell_price) ? (
                                          <>
                                            <span
                                              style={{
                                                color: '#94a3b8',
                                                textDecoration: 'line-through',
                                                fontSize: '11px',
                                              }}
                                            >
                                              {money(variant.sell_price)} ج
                                            </span>

                                            <span
                                              style={{
                                                color: '#34d399',
                                                fontWeight: 900,
                                              }}
                                            >
                                              {money(variant.discount_price)} ج
                                            </span>
                                          </>
                                        ) : (
                                          <span>
                                            {money(variant.sell_price)} ج
                                          </span>
                                        )}
                                      </div>
                                      <div
                                        style={{
                                          color: isLowStock
                                            ? '#f87171'
                                            : '#34d399',
                                          fontWeight: 700,
                                        }}
                                      >
                                        {variant.stock}
                                      </div>

                                      <div
                                        className={`product-status-text ${variant.is_active ? 'is-active' : 'is-inactive'}`}
                                        style={{
                                          fontSize: '12px',
                                          fontWeight: 700,
                                        }}
                                      >
                                        {variant.is_active ? 'نشط' : 'موقوف'}
                                      </div>
                                    </div>

                                    <div
                                      className="product-variant-footer"
                                      style={{
                                        borderTop:
                                          '1px solid rgba(255,255,255,0.08)',
                                        paddingTop: '12px',
                                        display: 'grid',
                                        gridTemplateColumns: isCompact
                                          ? '1fr'
                                          : 'minmax(220px, 1fr) auto',
                                        gap: '12px',
                                        alignItems: 'center',
                                        direction: 'rtl',
                                        maxWidth: '100%',
                                        overflow: 'hidden',
                                      }}
                                    >
                                      <div
                                        className="product-barcode-preview"
                                        style={{
                                          minWidth: 0,
                                          overflowX: 'visible',
                                          display: 'flex',
                                          justifyContent: isCompact
                                            ? 'center'
                                            : 'flex-start',
                                        }}
                                      >
                                        <BarcodePreview
                                          value={variant.barcode}
                                        />
                                      </div>

                                      <div className="product-variant-actions">
                                        <button
                                          type="button"
                                          disabled={!printSettings}
                                          onClick={() =>
                                            void printBarcodeLabel({
                                              productName: product.name,
                                              barcode: variant.barcode,
                                              size: variant.size,
                                              color: variant.color,
                                              originalPrice: variant.sell_price,

                                              discountPrice:
                                                variant.discount_price,
                                            })
                                          }
                                          style={{
                                            ...secondaryButtonStyle,
                                            opacity: printSettings ? 1 : 0.6,
                                            width: undefined,
                                            whiteSpace: 'nowrap',
                                          }}
                                        >
                                          طباعة الباركود
                                        </button>
                                        <button
                                          type="button"
                                          className={`product-action-button ${variant.is_active ? 'deactivate-product' : 'activate-product'}`}
                                          onClick={() =>
                                            void handleToggleVariantActive(
                                              product.id,
                                              variant.id,
                                              variant.is_active,
                                            )
                                          }
                                          style={{
                                            ...dangerButtonStyle,
                                            height: '38px',
                                            padding: '0 10px',
                                            color: variant.is_active
                                              ? '#fca5a5'
                                              : '#86efac',
                                            border: variant.is_active
                                              ? '1px solid rgba(239,68,68,0.25)'
                                              : '1px solid rgba(34,197,94,0.25)',
                                            background: variant.is_active
                                              ? 'rgba(239,68,68,0.12)'
                                              : 'rgba(34,197,94,0.12)',
                                          }}
                                        >
                                          {variant.is_active
                                            ? 'تعطيل'
                                            : 'تفعيل'}
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
          <PaginationBar
            page={productPage}
            totalItems={productsTotal}
            loading={loading}
            onPageChange={(page) => {
              setExpandedId(null);
              setVariantsMap({});
              void loadData(page);
            }}
          />
        </div>
      )}

      {activeTab === 'create' && (
        <div className="product-editor-screen">
          <div
            className="glass-card product-editor-head"
            style={{
              borderRadius: '24px',
              padding: isNarrowDesktop ? '16px' : '20px',
              display: 'grid',
              gap: '16px',
              boxSizing: 'border-box',
              maxWidth: '100%',
              alignContent: 'start',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ fontSize: '20px', fontWeight: 700 }}>
                إضافة منتج جديد
              </div>

              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={!canSave || loading}
                  style={{
                    ...primaryButtonStyle,
                    opacity: !canSave || loading ? 0.6 : 1,
                  }}
                >
                  {loading ? 'جاري الحفظ...' : 'حفظ المنتج'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    resetCreateForm();
                    setShowCreate(false);
                    setActiveTab('list');
                  }}
                  style={secondaryButtonStyle}
                >
                  إلغاء
                </button>
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: '14px',
              }}
            >
              <div>
                <label style={labelStyle}>اسم المنتج</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>التصنيف</label>
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  style={inputStyle}
                >
                  <option value="">بدون تصنيف</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="product-editor-body-scroll">
            <div
              className="glass-card product-editor-body"
              style={{
                borderRadius: '24px',
                padding: isNarrowDesktop ? '16px' : '20px',
              }}
            >
              <div style={{ fontSize: '18px', fontWeight: 700 }}>الاصناف</div>

              <div style={{ display: 'grid', gap: '14px' }}>
                {variants.map((variant, index) => (
                  <div
                    key={index}
                    className="soft-card"
                    style={{
                      borderRadius: '18px',
                      padding: isCompact ? '12px' : '16px',
                      display: 'grid',
                      gap: '14px',
                      overflow: 'visible',
                    }}
                  >
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns:
                          'repeat(auto-fit, minmax(190px, 1fr))',
                        gap: '12px',
                      }}
                    >
                      <div>
                        <label style={labelStyle}>الباركود</label>

                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: isCompact
                              ? '1fr'
                              : 'minmax(0, 1fr) auto',
                            gap: '8px',
                          }}
                        >
                          <input
                            value={variant.barcode}
                            onChange={(e) =>
                              updateVariant(index, 'barcode', e.target.value)
                            }
                            style={inputStyle}
                          />

                          <button
                            type="button"
                            onClick={() =>
                              updateVariant(
                                index,
                                'barcode',
                                generateBarcodeValue(),
                              )
                            }
                            style={secondarySmallButtonStyle}
                          >
                            توليد
                          </button>
                        </div>
                      </div>

                      <div>
                        <label style={labelStyle}>المقاس</label>
                        <input
                          value={variant.size}
                          onChange={(e) =>
                            updateVariant(index, 'size', e.target.value)
                          }
                          style={inputStyle}
                        />
                      </div>

                      <div>
                        <label style={labelStyle}>اللون</label>
                        <input
                          value={variant.color}
                          onChange={(e) =>
                            updateVariant(index, 'color', e.target.value)
                          }
                          style={inputStyle}
                        />
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns:
                          'repeat(auto-fit, minmax(160px, 1fr))',
                        gap: '12px',
                      }}
                    >
                      <div>
                        <label style={labelStyle}>سعر الشراء</label>
                        <input
                          type="number"
                          value={variant.buy_price}
                          onChange={(e) =>
                            updateVariant(index, 'buy_price', e.target.value)
                          }
                          style={inputStyle}
                        />
                      </div>

                      <div>
                        <label style={labelStyle}>سعر البيع</label>
                        <input
                          type="number"
                          value={variant.sell_price}
                          onChange={(e) =>
                            updateVariant(index, 'sell_price', e.target.value)
                          }
                          style={inputStyle}
                        />
                      </div>

                      <div>
                        <label style={labelStyle}>السعر بعد الخصم</label>

                        <input
                          type="number"
                          min={0}
                          value={variant.discount_price}
                          onChange={(e) =>
                            updateVariant(
                              index,
                              'discount_price',
                              e.target.value,
                            )
                          }
                          placeholder="اختياري"
                          style={inputStyle}
                        />
                      </div>

                      <div>
                        <label style={labelStyle}>حد المخزون</label>
                        <input
                          type="number"
                          value={variant.min_stock}
                          onChange={(e) =>
                            updateVariant(index, 'min_stock', e.target.value)
                          }
                          style={inputStyle}
                        />
                      </div>

                      <div>
                        <label style={labelStyle}>الرصيد الافتتاحي</label>
                        <input
                          type="number"
                          value={variant.opening_qty}
                          onChange={(e) =>
                            updateVariant(index, 'opening_qty', e.target.value)
                          }
                          style={inputStyle}
                        />
                      </div>
                    </div>

                    {variants.length > 1 && (
                      <div>
                        <button
                          type="button"
                          onClick={() => removeVariant(index)}
                          style={dangerButtonStyle}
                        >
                          حذف هذا الـ variant
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={addVariant}
                  style={secondaryButtonStyle}
                >
                  + إضافة الصنف
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'edit' && editingProductId && (
        <div className="product-editor-screen">
          <div
            className="glass-card product-editor-head"
            style={{
              borderRadius: '24px',
              padding: isNarrowDesktop ? '16px' : '20px',
              display: 'grid',
              gap: '16px',
              boxSizing: 'border-box',
              maxWidth: '100%',
              alignContent: 'start',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ fontSize: '20px', fontWeight: 700 }}>
                {productEditMode === 'addVariant'
                  ? 'إضافة صنف للمنتج'
                  : 'تعديل المنتج'}
              </div>

              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => void handleSaveEdit()}
                  disabled={savingEdit}
                  style={{
                    ...primaryButtonStyle,
                    opacity: savingEdit ? 0.6 : 1,
                  }}
                >
                  {savingEdit ? 'جاري حفظ التعديلات...' : 'حفظ التعديلات'}
                </button>

                <button
                  type="button"
                  onClick={closeEditProduct}
                  style={secondaryButtonStyle}
                >
                  إلغاء
                </button>
              </div>
            </div>

            {productEditMode === 'addVariant' && (
              <div style={{ color: '#94a3b8', fontWeight: 700 }}>
                المنتج: {editName || '—'}
              </div>
            )}

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: '14px',
              }}
            >
              <div>
                <label style={labelStyle}>اسم المنتج</label>
                <input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>التصنيف</label>
                <select
                  value={editCategoryId}
                  onChange={(e) => setEditCategoryId(e.target.value)}
                  style={inputStyle}
                >
                  <option value="">بدون تصنيف</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="product-editor-body-scroll">
            <div
              className="glass-card product-editor-body"
              style={{
                borderRadius: '24px',
                padding: isNarrowDesktop ? '16px' : '20px',
              }}
            >
              <div
                className="soft-card"
                style={{
                  borderRadius: '18px',
                  padding: '16px',
                  display: 'grid',
                  gap: '14px',
                  overflow: 'visible',
                }}
              >
                <div>
                  <h3 style={{ margin: '0 0 6px' }}>إضافة صنف جديد للمنتج</h3>
                  <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
                    أضف مقاس أو لون جديد لنفس المنتج بدون إنشاء منتج جديد.
                  </p>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                    gap: '12px',
                  }}
                >
                  <div>
                    <label style={labelStyle}>الباركود</label>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'minmax(0, 1fr) auto',
                        gap: '8px',
                      }}
                    >
                      <input
                        value={newEditVariant.barcode}
                        onChange={(e) =>
                          updateNewEditVariant('barcode', e.target.value)
                        }
                        style={inputStyle}
                      />

                      <button
                        type="button"
                        onClick={() =>
                          updateNewEditVariant(
                            'barcode',
                            generateBarcodeValue(),
                          )
                        }
                        style={secondarySmallButtonStyle}
                      >
                        توليد
                      </button>
                    </div>
                  </div>

                  <div>
                    <label style={labelStyle}>المقاس</label>
                    <input
                      value={newEditVariant.size}
                      onChange={(e) =>
                        updateNewEditVariant('size', e.target.value)
                      }
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <label style={labelStyle}>اللون</label>
                    <input
                      value={newEditVariant.color}
                      onChange={(e) =>
                        updateNewEditVariant('color', e.target.value)
                      }
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <label style={labelStyle}>سعر الشراء</label>
                    <input
                      type="number"
                      value={newEditVariant.buy_price}
                      onChange={(e) =>
                        updateNewEditVariant('buy_price', e.target.value)
                      }
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <label style={labelStyle}>سعر البيع</label>
                    <input
                      type="number"
                      value={newEditVariant.sell_price}
                      onChange={(e) =>
                        updateNewEditVariant('sell_price', e.target.value)
                      }
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <label style={labelStyle}>السعر بعد الخصم</label>

                    <input
                      type="number"
                      min={0}
                      value={newEditVariant.discount_price}
                      onChange={(e) =>
                        updateNewEditVariant('discount_price', e.target.value)
                      }
                      placeholder="اختياري"
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <label style={labelStyle}>حد المخزون</label>
                    <input
                      type="number"
                      value={newEditVariant.min_stock}
                      onChange={(e) =>
                        updateNewEditVariant('min_stock', e.target.value)
                      }
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <label style={labelStyle}>الرصيد الافتتاحي</label>
                    <input
                      type="number"
                      value={newEditVariant.opening_qty}
                      onChange={(e) =>
                        updateNewEditVariant('opening_qty', e.target.value)
                      }
                      style={inputStyle}
                    />
                  </div>
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => void addVariantToEditingProduct()}
                    disabled={addingVariant}
                    style={{
                      ...primaryButtonStyle,
                      opacity: addingVariant ? 0.6 : 1,
                      cursor: addingVariant ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {addingVariant ? 'جاري الإضافة...' : '+ إضافة الصنف للمنتج'}
                  </button>
                </div>
              </div>

              <div style={{ fontSize: '18px', fontWeight: 700 }}>
                تعديل الاصناف
              </div>

              <div style={{ display: 'grid', gap: '14px' }}>
                {editVariants.map((variant, index) => (
                  <div
                    key={variant.id}
                    className="soft-card"
                    style={{
                      borderRadius: '18px',
                      padding: isCompact ? '12px' : '16px',
                      display: 'grid',
                      gap: '14px',
                      overflow: 'visible',
                    }}
                  >
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns:
                          'repeat(auto-fit, minmax(190px, 1fr))',
                        gap: '12px',
                      }}
                    >
                      <div>
                        <label style={labelStyle}>الباركود</label>
                        <input
                          value={variant.barcode}
                          onChange={(e) =>
                            updateEditVariant(index, 'barcode', e.target.value)
                          }
                          style={inputStyle}
                        />
                      </div>

                      <div>
                        <label style={labelStyle}>المقاس</label>
                        <input
                          value={variant.size}
                          onChange={(e) =>
                            updateEditVariant(index, 'size', e.target.value)
                          }
                          style={inputStyle}
                        />
                      </div>

                      <div>
                        <label style={labelStyle}>اللون</label>
                        <input
                          value={variant.color}
                          onChange={(e) =>
                            updateEditVariant(index, 'color', e.target.value)
                          }
                          style={inputStyle}
                        />
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns:
                          'repeat(auto-fit, minmax(160px, 1fr))',
                        gap: '12px',
                      }}
                    >
                      <div>
                        <label style={labelStyle}>سعر الشراء</label>
                        <input
                          type="number"
                          value={variant.buy_price}
                          onChange={(e) =>
                            updateEditVariant(
                              index,
                              'buy_price',
                              e.target.value,
                            )
                          }
                          style={inputStyle}
                        />
                      </div>

                      <div>
                        <label style={labelStyle}>سعر البيع</label>
                        <input
                          type="number"
                          value={variant.sell_price}
                          onChange={(e) =>
                            updateEditVariant(
                              index,
                              'sell_price',
                              e.target.value,
                            )
                          }
                          style={inputStyle}
                        />
                      </div>

                      <div>
                        <label style={labelStyle}>السعر بعد الخصم</label>

                        <input
                          type="number"
                          min={0}
                          value={variant.discount_price}
                          onChange={(e) =>
                            updateEditVariant(
                              index,
                              'discount_price',
                              e.target.value,
                            )
                          }
                          placeholder="اختياري"
                          style={inputStyle}
                        />
                      </div>

                      <div>
                        <label style={labelStyle}>حد المخزون</label>
                        <input
                          type="number"
                          value={variant.min_stock}
                          onChange={(e) =>
                            updateEditVariant(
                              index,
                              'min_stock',
                              e.target.value,
                            )
                          }
                          style={inputStyle}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {categoryModalOpen && (
        <div
          className="theme-modal-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 100000,
            background: 'rgba(0,0,0,0.62)',
            display: 'grid',
            placeItems: 'center',
            padding: '18px',
          }}
        >
          <div
            className="theme-modal-card glass-card products-dialog products-category-dialog"
            style={{
              width: 'min(680px, 100%)',
              maxHeight: '86vh',
              overflowY: 'auto',
              borderRadius: '18px',
              padding: '18px',
              display: 'grid',
              gap: '14px',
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
              <h3 style={{ margin: 0 }}>إدارة التصنيفات</h3>

              <button
                type="button"
                onClick={() => setCategoryModalOpen(false)}
                style={dangerButtonStyle}
              >
                ×
              </button>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(220px, 1fr) auto',
                gap: '10px',
              }}
            >
              <input
                value={categoryDraft}
                onChange={(e) => setCategoryDraft(e.target.value)}
                placeholder="اسم تصنيف جديد"
                style={inputStyle}
              />

              <button
                type="button"
                onClick={() => void saveCategory()}
                disabled={savingCategory}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingCategory ? 0.6 : 1,
                }}
              >
                + إضافة
              </button>
            </div>

            <div style={{ display: 'grid', gap: '8px' }}>
              {categoryRows.map((cat) => {
                const active = Number(cat.is_active || 0) === 1;
                const editing = editingCategoryId === cat.id;

                return (
                  <div
                    key={cat.id}
                    className="soft-card"
                    style={{
                      padding: '12px',
                      borderRadius: '12px',
                      display: 'grid',
                      gridTemplateColumns: 'minmax(180px, 1fr) auto',
                      gap: '10px',
                      alignItems: 'center',
                      opacity: active ? 1 : 0.55,
                    }}
                  >
                    {editing ? (
                      <input
                        value={editingCategoryName}
                        onChange={(e) => setEditingCategoryName(e.target.value)}
                        style={inputStyle}
                        autoFocus
                      />
                    ) : (
                      <div style={{ display: 'grid', gap: '4px' }}>
                        <strong>{cat.name}</strong>
                        <span
                          style={{
                            color: active ? '#86efac' : '#fca5a5',
                            fontSize: '12px',
                          }}
                        >
                          {active ? 'نشط' : 'مخفي'}
                        </span>
                      </div>
                    )}

                    <div
                      style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}
                    >
                      {editing ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void saveCategoryRename(cat.id)}
                            disabled={savingCategory}
                            style={secondarySmallButtonStyle}
                          >
                            حفظ
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setEditingCategoryId(null);
                              setEditingCategoryName('');
                            }}
                            style={secondarySmallButtonStyle}
                          >
                            إلغاء
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingCategoryId(cat.id);
                              setEditingCategoryName(cat.name);
                            }}
                            style={secondarySmallButtonStyle}
                          >
                            تعديل
                          </button>

                          <button
                            type="button"
                            onClick={() => void toggleCategory(cat)}
                            disabled={savingCategory}
                            style={{
                              ...dangerButtonStyle,
                              height: '36px',
                              padding: '0 12px',
                              color: active ? '#fca5a5' : '#86efac',
                              border: active
                                ? '1px solid rgba(239,68,68,0.25)'
                                : '1px solid rgba(34,197,94,0.25)',
                              background: active
                                ? 'rgba(239,68,68,0.12)'
                                : 'rgba(34,197,94,0.12)',
                            }}
                          >
                            {active ? 'إخفاء' : 'تفعيل'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}

              {categoryRows.length === 0 && (
                <div
                  style={{
                    color: '#94a3b8',
                    textAlign: 'center',
                    padding: '16px',
                  }}
                >
                  لا توجد تصنيفات
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const labelStyle: React.CSSProperties = {
  display: 'block',
  marginBottom: '8px',
  color: '#cbd5e1',
  fontSize: '14px',
};

const checkboxLabelStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  color: '#cbd5e1',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  height: '48px',
  borderRadius: '14px',
  border: '1px solid rgba(255,255,255,0.08)',
  background: 'rgba(255,255,255,0.04)',
  color: '#fff',
  padding: '0 14px',
  outline: 'none',
  boxSizing: 'border-box',
  minWidth: 0,
};

const primaryButtonStyle: React.CSSProperties = {
  border: 'none',
  height: '48px',
  borderRadius: '14px',
  background: 'linear-gradient(135deg, #2563eb, #3b82f6)',
  color: '#fff',
  fontWeight: 700,
  padding: '0 18px',
  cursor: 'pointer',
};

const secondaryButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(255,255,255,0.08)',
  height: '48px',
  borderRadius: '14px',
  background: 'rgba(255,255,255,0.04)',
  color: '#fff',
  fontWeight: 600,
  padding: '0 18px',
  cursor: 'pointer',
};

const dangerButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(239,68,68,0.25)',
  height: '42px',
  borderRadius: '12px',
  background: 'rgba(239,68,68,0.12)',
  color: '#fca5a5',
  fontWeight: 600,
  padding: '0 14px',
  cursor: 'pointer',
};

const secondarySmallButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(255,255,255,0.08)',
  height: '40px',
  minWidth: '88px',
  borderRadius: '12px',
  background: 'rgba(255,255,255,0.04)',
  color: '#fff',
  fontWeight: 600,
  padding: '0 14px',
  cursor: 'pointer',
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
