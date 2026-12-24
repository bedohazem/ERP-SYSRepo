import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuthStore } from '../../store/auth.store';
import { useCatalogVersion } from '../../utils/use-catalog-version';
import { formatMoney } from '../../../shared/money';
import { getPurchaseEffectiveSellingPrice } from '../../../shared/purchase-selling-price';
import {
  validateCatalogPrices,
  type PriceCommand,
  type PricePreview,
  type PriceRow,
} from '../../../shared/price-management';
import './prices-page.css';

// ERP_PRICE_MANAGEMENT_V17
const PAGE_SIZE = 25;
type Edit = { row: PriceRow; sell: string; discount: string };
type Bulk = Extract<PriceCommand, { kind: 'bulk' }>;

function errorText(error: unknown): string {
  const message =
    error instanceof Error
      ? error.message
      : String(error || 'تعذر تنفيذ العملية');
  return message.replace(/^Error invoking remote method '[^']+': Error: /, '');
}

function money(amount: number) {
  return formatMoney(amount);
}

function getEditPrices(edit: Edit) {
  if (!edit.sell.trim()) return null;
  try {
    return validateCatalogPrices({
      sell_price: Number(edit.sell),
      discount_price: edit.discount.trim() ? Number(edit.discount) : null,
    });
  } catch {
    return null;
  }
}

function PriceValue({
  original,
  discount,
}: {
  original: number;
  discount: number | null;
}) {
  const effective = getPurchaseEffectiveSellingPrice({
    sell_price: original,
    discount_price: discount,
  });
  return (
    <span className="erp-price-value">
      <strong>{money(effective)}</strong>
      {effective < original && <del>{money(original)}</del>}
    </span>
  );
}

export default function PricesPage() {
  const isAdmin = useAuthStore((state) => state.user?.role === 'admin');
  const version = useCatalogVersion();
  const [rows, setRows] = useState<PriceRow[]>([]);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  // ERP_PRICE_MANAGEMENT_V18: bulk scope is independent of search and pagination.
  const [bulkCategory, setBulkCategory] = useState('all');
  const listTableRef = useRef<HTMLDivElement>(null);
  const previewTableRef = useRef<HTMLDivElement>(null);
  const pendingScroll = useRef<'list' | 'preview' | null>(null);
  const [direction, setDirection] = useState<Bulk['direction']>('increase');
  const [unit, setUnit] = useState<Bulk['unit']>('percent');
  const [amount, setAmount] = useState('');
  const [review, setReview] = useState<{
    command: Bulk;
    data: PricePreview;
  } | null>(null);
  const [previewPage, setPreviewPage] = useState(1);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    let alive = true;
    // Defer the request so the old effect cannot update a newer page.
    const timer = window.setTimeout(() => {
      setLoading(true);
      void window.api
        .listActiveProductPrices()
        .then((data) => {
          if (alive) setRows(data);
        })
        .catch((cause) => {
          if (alive) {
            setRows([]);
            setError(errorText(cause));
          }
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, 0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [version, reload]);

  const categories = useMemo(() => {
    const result = new Map<string, string>();
    for (const row of rows)
      result.set(
        row.category_id === null ? 'uncategorized' : String(row.category_id),
        row.category_name || 'بدون تصنيف',
      );
    return [...result].sort((a, b) => a[1].localeCompare(b[1], 'ar'));
  }, [rows]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(
      (row) =>
        (category === 'all' ||
          category ===
            (row.category_id === null
              ? 'uncategorized'
              : String(row.category_id))) &&
        (!q ||
          [
            row.product_name,
            row.barcode,
            row.size,
            row.color,
            row.category_name,
          ].some((value) =>
            String(value || '')
              .toLowerCase()
              .includes(q),
          )),
    );
  }, [rows, search, category]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visible = filtered.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE,
  );
  const discounted = rows.filter(
    (row) => getPurchaseEffectiveSellingPrice(row) < row.sell_price,
  ).length;

  const bulkScopeLabel =
    bulkCategory === 'all'
      ? 'كل التصنيفات'
      : (categories.find(([id]) => id === bulkCategory)?.[1] ??
        'تصنيف غير متاح');
  const bulkScopeCount = rows.filter(
    (row) =>
      bulkCategory === 'all' ||
      bulkCategory ===
        (row.category_id === null ? 'uncategorized' : String(row.category_id)),
  ).length;

  useLayoutEffect(() => {
    const target = pendingScroll.current;
    pendingScroll.current = null;
    const table =
      target === 'list'
        ? listTableRef.current
        : target === 'preview'
          ? previewTableRef.current
          : null;
    if (!table) return;
    table.scrollTop = 0;
    table.scrollIntoView({
      block: 'start',
      inline: 'nearest',
      behavior: 'auto',
    });
  }, [currentPage, previewPage]);

  function movePage(next: number, target: 'list' | 'preview') {
    pendingScroll.current = target;
    if (target === 'list') setPage(next);
    else setPreviewPage(next);
  }

  function clearReview() {
    setReview(null);
    setConfirmed(false);
    setPreviewPage(1);
  }
  function refresh() {
    setEdit(null);
    clearReview();
    setReload((value) => value + 1);
  }
  function startEdit(row: PriceRow) {
    setEdit({
      row,
      sell: String(row.sell_price),
      discount: row.discount_price === null ? '' : String(row.discount_price),
    });
    setError('');
    setMessage('');
    clearReview();
    setBulkOpen(false);
  }
  async function saveSingle() {
    if (!edit || busy || loading) return;
    setError('');
    setMessage('');
    if (!edit.sell.trim()) {
      setError('اكتب سعر البيع');
      return;
    }
    const command: PriceCommand = {
      kind: 'single',
      variant_id: edit.row.variant_id,
      expected: {
        sell_price: edit.row.sell_price,
        discount_price: edit.row.discount_price,
      },
      next: {
        sell_price: Number(edit.sell),
        discount_price: edit.discount.trim() ? Number(edit.discount) : null,
      },
    };
    setBusy(true);
    try {
      const preview = await window.api.previewProductPrices(command);
      if (!preview.changes.length) {
        setEdit(null);
        setMessage('لا يوجد تغيير في السعر');
        return;
      }
      await window.api.applyProductPrices({ command, token: preview.token });
      setMessage('تم حفظ سعر الصنف بنجاح');
      refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  async function previewBulk() {
    if (busy || loading) return;
    setError('');
    setMessage('');
    clearReview();
    if (!amount.trim()) {
      setError('اكتب قيمة الزيادة أو النقص');
      return;
    }
    if (
      bulkCategory !== 'all' &&
      !categories.some(([id]) => id === bulkCategory)
    ) {
      setError('اختار تصنيف متاح للتعديل');
      return;
    }
    const command: Bulk = {
      kind: 'bulk',
      direction,
      unit,
      amount: Number(amount),
      ...(bulkCategory === 'all'
        ? {}
        : {
            category_id:
              bulkCategory === 'uncategorized' ? null : Number(bulkCategory),
          }),
    };
    setBusy(true);
    try {
      const data = await window.api.previewProductPrices(command);
      setReview({ command, data });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  async function applyBulk() {
    if (!review || !confirmed || busy || loading || !review.data.changes.length)
      return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await window.api.applyProductPrices({
        command: review.command,
        token: review.data.token,
      });
      setMessage(`تم تعديل أسعار ${result.changes.length} صنف بنجاح`);
      setBulkOpen(false);
      setAmount('');
      refresh();
    } catch (cause) {
      clearReview();
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const previewPages = Math.max(
    1,
    Math.ceil((review?.data.changes.length || 0) / PAGE_SIZE),
  );

  return (
    <div className="erp-prices-page" dir="rtl">
      <div className="erp-prices-heading">
        <div>
          <h2>إدارة أسعار البيع</h2>
          <p>تعديل الأسعار بسرعة لجميع الأصناف النشطة فقط.</p>
        </div>
        <div className="erp-price-actions">
          <button type="button" disabled={busy || loading} onClick={refresh}>
            تحديث البيانات
          </button>
          {isAdmin && (
            <button
              type="button"
              className="erp-price-primary"
              disabled={busy || loading}
              onClick={() => {
                if (!bulkOpen) setBulkCategory(category);
                setBulkOpen(!bulkOpen);
                setEdit(null);
                clearReview();
                setError('');
                setMessage('');
              }}
            >
              تعديل جماعي للأسعار
            </button>
          )}
        </div>
      </div>
      <div className="erp-price-stats">
        <div>
          <span>الأصناف النشطة</span>
          <strong>{rows.length}</strong>
        </div>
        <div>
          <span>أصناف عليها خصم</span>
          <strong>{discounted}</strong>
        </div>
        <div>
          <span>نتائج البحث</span>
          <strong>{filtered.length}</strong>
        </div>
      </div>
      {error && (
        <div className="erp-price-feedback erp-price-error" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="erp-price-feedback erp-price-success" role="status">
          {message}
        </div>
      )}
      {isAdmin && bulkOpen && (
        <section
          className="erp-price-card erp-price-bulk"
          aria-label="تعديل جماعي للأسعار"
        >
          <div className="erp-prices-heading">
            <div>
              <h3>تعديل جماعي للأسعار</h3>
              <p>
                اختار كل التصنيفات أو تصنيف معين. التعديل يشمل الأصناف النشطة
                داخل النطاق المحدد في كل الصفحات، بغض النظر عن البحث. السعر
                الأصلي والسعر بعد الخصم يتغيران بنفس القاعدة.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBulkOpen(false);
                clearReview();
              }}
            >
              إغلاق
            </button>
          </div>
          <div className="erp-price-controls">
            <label>
              نطاق التعديل
              <select
                disabled={busy || loading}
                value={bulkCategory}
                onChange={(e) => {
                  setBulkCategory(e.target.value);
                  clearReview();
                }}
              >
                <option value="all">كل التصنيفات</option>
                {bulkCategory !== 'all' &&
                  !categories.some(([id]) => id === bulkCategory) && (
                    <option value={bulkCategory} disabled>
                      تصنيف غير متاح
                    </option>
                  )}
                {categories.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              العملية
              <select
                disabled={busy}
                value={direction}
                onChange={(e) => {
                  setDirection(e.target.value as Bulk['direction']);
                  clearReview();
                }}
              >
                <option value="increase">زيادة</option>
                <option value="decrease">نقص</option>
              </select>
            </label>
            <label>
              طريقة التعديل
              <select
                disabled={busy}
                value={unit}
                onChange={(e) => {
                  setUnit(e.target.value as Bulk['unit']);
                  clearReview();
                }}
              >
                <option value="percent">نسبة %</option>
                <option value="amount">مبلغ بالجنيه</option>
              </select>
            </label>
            <label>
              القيمة
              <input
                type="number"
                min="0"
                step="any"
                disabled={busy}
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  clearReview();
                }}
                placeholder="مثال: 10"
              />
            </label>
            <button
              type="button"
              className="erp-price-primary"
              disabled={busy || loading || bulkScopeCount === 0}
              onClick={() => void previewBulk()}
            >
              {busy && !review ? 'جاري الحساب...' : 'معاينة قبل الحفظ'}
            </button>
          </div>
          <p>
            نطاق التعديل: <strong>{bulkScopeLabel}</strong> — {bulkScopeCount}{' '}
            صنف نشط.
          </p>
          {review && (
            <div className="erp-price-preview">
              <strong>
                هيتم تعديل {review.data.changes.length} من {review.data.total}{' '}
                صنف نشط في نطاق {bulkScopeLabel}.
              </strong>
              <p>
                الأسعار النهائية مقربة للجنيه طبقًا لنظام التسعير الحالي. مفيش
                أي تعديل محفوظ لحد الآن.
              </p>
              {review.data.changes.length > 0 && (
                <>
                  <div ref={previewTableRef} className="erp-price-table-wrap">
                    <table className="erp-price-table">
                      <thead>
                        <tr>
                          <th>الصنف</th>
                          <th>السعر الأصلي قبل ← بعد</th>
                          <th>السعر الفعلي قبل</th>
                          <th>السعر الفعلي بعد</th>
                        </tr>
                      </thead>
                      <tbody>
                        {review.data.changes
                          .slice(
                            (previewPage - 1) * PAGE_SIZE,
                            previewPage * PAGE_SIZE,
                          )
                          .map(({ row, after }) => (
                            <tr key={row.variant_id}>
                              <td>
                                <strong>{row.product_name}</strong>
                                <small>
                                  {row.barcode || '—'} · {row.size || '—'} /{' '}
                                  {row.color || '—'}
                                </small>
                              </td>
                              <td>
                                {money(row.sell_price)} ←{' '}
                                {money(after.sell_price)}
                              </td>
                              <td>
                                <PriceValue
                                  original={row.sell_price}
                                  discount={row.discount_price}
                                />
                              </td>
                              <td>
                                <PriceValue
                                  original={after.sell_price}
                                  discount={after.discount_price}
                                />
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="erp-price-pagination">
                    <button
                      type="button"
                      disabled={previewPage <= 1 || busy}
                      onClick={() => movePage(previewPage - 1, 'preview')}
                    >
                      السابق
                    </button>
                    <span>
                      {previewPage} / {previewPages}
                    </span>
                    <button
                      type="button"
                      disabled={previewPage >= previewPages || busy}
                      onClick={() => movePage(previewPage + 1, 'preview')}
                    >
                      التالي
                    </button>
                  </div>
                  <div className="erp-price-confirm">
                    <label>
                      <input
                        type="checkbox"
                        checked={confirmed}
                        disabled={busy}
                        onChange={(e) => setConfirmed(e.target.checked)}
                      />{' '}
                      أؤكد تعديل أسعار كل الأصناف الموضحة في المعاينة
                    </label>
                    <button
                      type="button"
                      className="erp-price-primary"
                      disabled={!confirmed || busy || loading}
                      onClick={() => void applyBulk()}
                    >
                      {busy
                        ? 'جاري الحفظ...'
                        : `حفظ ${review.data.changes.length} سعر`}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </section>
      )}
      <section className="erp-price-card">
        <div className="erp-price-filters">
          <label>
            البحث
            <input
              value={search}
              disabled={busy}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="اسم المنتج / باركود / مقاس / لون"
            />
          </label>
          <label>
            التصنيف
            <select
              disabled={busy}
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">كل التصنيفات</option>
              {categories.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div ref={listTableRef} className="erp-price-table-wrap">
          <table className="erp-price-table">
            <thead>
              <tr>
                <th>المنتج / الصنف</th>
                <th>التصنيف</th>
                <th>سعر البيع الأصلي</th>
                <th>السعر بعد الخصم</th>
                <th>السعر الفعلي</th>
                <th>إجراء</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const editing = edit?.row.variant_id === row.variant_id;
                const editedPrices =
                  editing && edit ? getEditPrices(edit) : null;
                return (
                  <tr key={row.variant_id}>
                    <td>
                      <strong>{row.product_name}</strong>
                      <small>{row.barcode || '—'}</small>
                      <small>
                        {row.size || '—'} / {row.color || '—'}
                      </small>
                    </td>
                    <td>{row.category_name || 'بدون تصنيف'}</td>
                    <td>
                      {editing && edit ? (
                        <input
                          aria-label="سعر البيع الأصلي"
                          type="number"
                          min="0"
                          step="any"
                          value={edit.sell}
                          disabled={busy}
                          onChange={(e) =>
                            setEdit({ ...edit, sell: e.target.value })
                          }
                        />
                      ) : (
                        money(row.sell_price)
                      )}
                    </td>
                    <td>
                      {editing && edit ? (
                        <input
                          aria-label="السعر بعد الخصم"
                          type="number"
                          min="0"
                          step="any"
                          value={edit.discount}
                          disabled={busy}
                          placeholder="بدون خصم"
                          onChange={(e) =>
                            setEdit({ ...edit, discount: e.target.value })
                          }
                        />
                      ) : row.discount_price === null ? (
                        '—'
                      ) : (
                        money(row.discount_price)
                      )}
                    </td>
                    <td>
                      {editing ? (
                        editedPrices ? (
                          <PriceValue
                            original={editedPrices.sell_price}
                            discount={editedPrices.discount_price}
                          />
                        ) : (
                          <small>راجع السعر</small>
                        )
                      ) : (
                        <PriceValue
                          original={row.sell_price}
                          discount={row.discount_price}
                        />
                      )}
                    </td>
                    <td>
                      {editing ? (
                        <div className="erp-price-actions">
                          <button
                            type="button"
                            className="erp-price-primary"
                            disabled={busy || loading || !editedPrices}
                            onClick={() => void saveSingle()}
                          >
                            حفظ
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setEdit(null)}
                          >
                            إلغاء
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busy || loading}
                          onClick={() => startEdit(row)}
                        >
                          تعديل سريع
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!visible.length && (
                <tr>
                  <td colSpan={6} className="erp-price-empty">
                    {loading
                      ? 'جاري تحميل الأسعار...'
                      : 'لا توجد أصناف نشطة مطابقة'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="erp-price-pagination">
          <span>{filtered.length} صنف</span>
          <button
            type="button"
            disabled={currentPage <= 1 || busy}
            onClick={() => movePage(currentPage - 1, 'list')}
          >
            السابق
          </button>
          <span>
            {currentPage} / {pageCount}
          </span>
          <button
            type="button"
            disabled={currentPage >= pageCount || busy}
            onClick={() => movePage(currentPage + 1, 'list')}
          >
            التالي
          </button>
        </div>
      </section>
    </div>
  );
}
