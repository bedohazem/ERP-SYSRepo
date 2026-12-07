import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import PaginationBar, {
  SYSTEM_PAGE_SIZE,
} from '../../components/PaginationBar';
import { useAuthStore } from '../../store/auth.store';
import { hasUserPermission } from '../../utils/permissions';
import { formatMoney } from '../../../shared/money';

import { useCatalogVersion } from '../../utils/use-catalog-version';
import {
  clearStockCountDrafts,
  getStockCountDraftKey,
  normalizeActualDraft,
  readStockCountDrafts,
  writeStockCountDrafts,
} from '../../utils/stock-count-drafts';

type StockCountSession = {
  id: number;
  title: string;
  notes?: string | null;
  category_id?: number | null;
  status: 'open' | 'approved' | 'canceled';
  created_by?: number | null;
  approved_by?: number | null;
  created_at: string;
  approved_at?: string | null;
  canceled_at?: string | null;
  created_by_name?: string | null;
  approved_by_name?: string | null;
  items_count: number;
  counted_count: number;
  matched_count?: number | null;
  shortage_count?: number | null;
  surplus_count?: number | null;
  buy_difference_value?: number | null;
  sell_difference_value?: number | null;
};

type StockCountItem = {
  id: number;
  session_id: number;
  variant_id: number;
  system_stock?: number | null;
  actual_stock?: number | null;
  notes?: string | null;
  product_name: string;
  category_id?: number | null;
  category_name?: string | null;
  barcode?: string | null;
  size?: string | null;
  color?: string | null;
  buy_price: number;
  sell_price: number;
  difference?: number | null;
  buy_difference_value?: number | null;
  sell_difference_value?: number | null;
};

type Category = {
  id: number;
  name: string;
  description?: string | null;
};

type StockCountDetails = {
  session: StockCountSession;
  items: StockCountItem[];
};

export default function StockCountPage() {
  const currentUser = useAuthStore((s) => s.user);
  const catalogVersion = useCatalogVersion();
  const isAdmin = currentUser?.role === 'admin';
  const canCountStock = hasUserPermission(currentUser, 'stock_count.count');
  const [sessions, setSessions] = useState<StockCountSession[]>([]);
  const [sessionPage, setSessionPage] = useState(1);

  const selectedSessionRef = useRef<HTMLElement>(null);
  const [sessionScrollRequest, setSessionScrollRequest] = useState(0);

  useEffect(() => {
    if (!sessionScrollRequest) return;

    const frame = requestAnimationFrame(() => {
      selectedSessionRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
        inline: 'nearest',
      });
    });

    return () => cancelAnimationFrame(frame);
  }, [sessionScrollRequest]);
  const [selected, setSelected] = useState<StockCountDetails | null>(null);
  const [countItemsPage, setCountItemsPage] = useState(1);

  const [loadingDetails, setLoadingDetails] = useState(false);

  const [newTitle, setNewTitle] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [newSessionCategoryId, setNewSessionCategoryId] = useState('all');
  const [countCategoryFilter, setCountCategoryFilter] = useState('all');
  const [creating, setCreating] = useState(false);

  const [barcode, setBarcode] = useState('');
  const [scanMessage, setScanMessage] = useState('');
  const [savingItemId, setSavingItemId] = useState<number | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<
    'all' | 'uncounted' | 'matched' | 'shortage' | 'surplus'
  >('all');

  // نخزن الرقم أثناء الكتابة بدون اعتبار المنتج مجرودًا قبل الحفظ.
  const [actualDrafts, setActualDrafts] = useState<Record<number, string>>({});
  const [noteDrafts, setNoteDrafts] = useState<Record<number, string>>({});
  const [draftScope, setDraftScope] = useState<string | null>(null);
  const [draftStorageFailed, setDraftStorageFailed] = useState(false);

  const [message, setMessage] = useState('');
  const [confirmAction, setConfirmAction] = useState<
    null | 'approve' | 'cancel'
  >(null);

  const [pendingRefresh, setPendingRefresh] = useState<{
    sessionId: number;
    savedIds: number[];
  } | null>(null);

  const [refreshingDetails, setRefreshingDetails] = useState(false);
  const [scanning, setScanning] = useState(false);
  const refreshInFlight = useRef(false);

  const refreshBlocked = refreshingDetails || pendingRefresh !== null;

  const stockWriteBusy =
    savingAll ||
    savingItemId !== null ||
    scanning ||
    refreshingDetails ||
    loadingDetails ||
    actionLoading ||
    creating;

  const summary = useMemo(() => {
    const items = selected?.items || [];

    const counted = items.filter(
      (item) => item.actual_stock !== null && item.actual_stock !== undefined,
    );

    const uncounted = items.filter(
      (item) => item.actual_stock === null || item.actual_stock === undefined,
    );

    /*
     * الكاشير يعرف فقط
     * ما الذي تم عده وما لم يتم عده.
     */
    if (!isAdmin) {
      return {
        total: items.length,

        counted: counted.length,

        uncounted: uncounted.length,

        matched: 0,
        shortage: 0,
        surplus: 0,

        buyDiff: 0,
        sellDiff: 0,
      };
    }

    const matched = counted.filter(
      (item) => Number(item.actual_stock) === Number(item.system_stock),
    );

    const shortage = counted.filter(
      (item) => Number(item.actual_stock) < Number(item.system_stock),
    );

    const surplus = counted.filter(
      (item) => Number(item.actual_stock) > Number(item.system_stock),
    );

    const buyDiff = counted.reduce(
      (sum, item) =>
        sum +
        (Number(item.actual_stock || 0) - Number(item.system_stock || 0)) *
          Number(item.buy_price || 0),
      0,
    );

    const sellDiff = counted.reduce(
      (sum, item) =>
        sum +
        (Number(item.actual_stock || 0) - Number(item.system_stock || 0)) *
          Number(item.sell_price || 0),
      0,
    );

    return {
      total: items.length,

      counted: counted.length,

      uncounted: uncounted.length,

      matched: matched.length,

      shortage: shortage.length,

      surplus: surplus.length,

      buyDiff,
      sellDiff,
    };
  }, [selected, isAdmin]);

  const visibleItems = useMemo(() => {
    const items = selected?.items || [];
    const q = search.trim().toLowerCase();

    return items.filter((item) => {
      const actual = item.actual_stock;
      const diff =
        isAdmin &&
        actual !== null &&
        actual !== undefined &&
        item.system_stock !== null &&
        item.system_stock !== undefined
          ? Number(actual) - Number(item.system_stock)
          : null;

      if (!isAdmin && filter !== 'all' && filter !== 'uncounted') {
        return false;
      }

      if (filter === 'uncounted' && actual !== null && actual !== undefined)
        return false;
      if (filter === 'matched' && diff !== 0) return false;
      if (filter === 'shortage' && !(diff !== null && diff < 0)) return false;
      if (filter === 'surplus' && !(diff !== null && diff > 0)) return false;

      if (
        countCategoryFilter !== 'all' &&
        Number(item.category_id || 0) !== Number(countCategoryFilter)
      ) {
        return false;
      }

      if (!q) return true;

      return [
        item.product_name,
        item.category_name,
        item.barcode,
        item.size,
        item.color,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [selected, isAdmin, search, filter, countCategoryFilter]);

  const pagedSessions = useMemo(() => {
    const start = (sessionPage - 1) * SYSTEM_PAGE_SIZE;

    return sessions.slice(start, start + SYSTEM_PAGE_SIZE);
  }, [sessions, sessionPage]);

  const pagedVisibleItems = useMemo(() => {
    const start = (countItemsPage - 1) * SYSTEM_PAGE_SIZE;

    return visibleItems.slice(start, start + SYSTEM_PAGE_SIZE);
  }, [visibleItems, countItemsPage]);

  useEffect(() => {
    setCountItemsPage(1);
  }, [search, filter, countCategoryFilter, selected?.session?.id]);

  useEffect(() => {
    const totalPages = Math.max(
      1,
      Math.ceil(visibleItems.length / SYSTEM_PAGE_SIZE),
    );

    setCountItemsPage((current) => Math.min(current, totalPages));
  }, [visibleItems.length]);

  useEffect(() => {
    const totalPages = Math.max(
      1,
      Math.ceil(sessions.length / SYSTEM_PAGE_SIZE),
    );

    setSessionPage((current) => Math.min(current, totalPages));
  }, [sessions.length]);

  useEffect(() => {
    void loadSessions();
  }, []);

  useEffect(() => {
    if (catalogVersion === 0) return;

    let cancelled = false;

    void loadSessions();

    const sessionId = Number(selected?.session?.id || 0);

    if (sessionId > 0) {
      void window.api
        .getStockCountSession(sessionId)
        .then((result) => {
          if (cancelled) return;

          setSelected((previous) =>
            Number(previous?.session?.id) === sessionId ? result : previous,
          );
        })
        .catch((error) => {
          console.error('Stock count catalog refresh failed:', error);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [catalogVersion]);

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

  // Persistent drafts are separate from saved stock-count values.
  useEffect(() => {
    if (
      !selected ||
      !currentUser?.id ||
      !canCountStock ||
      selected.session.status !== 'open'
    )
      return;

    const scope = getStockCountDraftKey(currentUser.id, selected.session.id);
    if (draftScope !== scope) return;

    setDraftStorageFailed(
      !writeStockCountDrafts(scope, {
        actual: actualDrafts,
        notes: noteDrafts,
      }),
    );
  }, [
    actualDrafts,
    noteDrafts,
    draftScope,
    currentUser?.id,
    canCountStock,
    selected?.session.id,
    selected?.session.status,
  ]);

  function showMessage(text: string, duration = 1800) {
    setMessage(text);

    setTimeout(() => setMessage(''), duration);
  }

  async function loadSessions() {
    try {
      const data = await window.api.getStockCountSessions();
      setSessions(Array.isArray(data) ? data : []);
    } catch (error) {
      console.error('Failed to load stock count sessions:', error);
      showMessage('حدث خطأ أثناء تحميل جلسات الجرد');
    }
  }

  async function openSession(
    sessionId: number,
    resetView = true,
    scrollToDetails = false,
  ) {
    if (resetView) {
      setLoadingDetails(true);
    }

    try {
      const data = await window.api.getStockCountSession(sessionId);
      const scope = currentUser?.id
        ? getStockCountDraftKey(currentUser.id, sessionId)
        : null;

      if (scope && data.session.status !== 'open') {
        clearStockCountDrafts(scope);
      }

      if (resetView || draftScope !== scope) {
        const restored =
          scope && data.session.status === 'open' && canCountStock
            ? readStockCountDrafts(scope, data.items)
            : { actual: {}, notes: {} };

        setActualDrafts(restored.actual);
        setNoteDrafts(restored.notes);
        setDraftScope(scope);
      }

      setSelected(data);

      if (scrollToDetails) {
        setSessionScrollRequest((current) => current + 1);
      }

      if (resetView) {
        setPendingRefresh(null);
        setSearch('');
        setFilter('all');
        setCountCategoryFilter('all');
        setBarcode('');
        setScanMessage('');
      }
      return true;
    } catch (error) {
      console.error('Failed to load stock count session:', error);
      if (resetView) {
        showMessage('حدث خطأ أثناء فتح جلسة الجرد');
      }
      return false;
    } finally {
      if (resetView) {
        setLoadingDetails(false);
      }
    }
  }

  async function refreshSavedSession(
    sessionId: number,
    savedIds: number[] = [],
  ) {
    if (refreshInFlight.current) return false;

    refreshInFlight.current = true;
    setRefreshingDetails(true);

    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) {
          await new Promise<void>((resolve) => {
            window.setTimeout(resolve, attempt * 300);
          });
        }

        if (await openSession(sessionId, false)) {
          if (savedIds.length > 0) {
            setActualDrafts((previous) => {
              const next = { ...previous };

              for (const id of savedIds) delete next[id];

              return next;
            });

            setNoteDrafts((previous) => {
              const next = { ...previous };

              for (const id of savedIds) delete next[id];

              return next;
            });
          }

          setPendingRefresh(null);
          return true;
        }
      }

      setPendingRefresh({ sessionId, savedIds });
      return false;
    } finally {
      refreshInFlight.current = false;
      setRefreshingDetails(false);
    }
  }

  async function createSession() {
    if (!isAdmin) {
      showMessage('إنشاء الجرد متاح للمدير فقط');
      return;
    }

    if (!newTitle.trim()) {
      showMessage('اكتب اسم جلسة الجرد');
      return;
    }

    if (creating) return;

    setCreating(true);

    try {
      const result = await window.api.createStockCountSession({
        title: newTitle.trim(),
        notes: newNotes.trim() || null,
        categoryId: newSessionCategoryId,
      });

      if (result?.success === false) {
        showMessage(result.message || 'فشل إنشاء جلسة الجرد');
        return;
      }

      setNewTitle('');
      setNewNotes('');
      setNewSessionCategoryId('all');
      showMessage('تم إنشاء جلسة الجرد');
      await loadSessions();

      if (result?.id) {
        await openSession(result.id);
      }
    } catch (error) {
      console.error('Failed to create stock count session:', error);
      showMessage('حدث خطأ أثناء إنشاء جلسة الجرد');
    } finally {
      setCreating(false);
    }
  }

  function updateLocalActual(itemId: number, value: string) {
    const item = selected?.items.find((row) => row.id === itemId);
    if (!item) return;

    const draft = normalizeActualDraft(value, item.actual_stock);
    const next = { ...actualDrafts };
    if (draft === null) delete next[itemId];
    else next[itemId] = draft;
    setActualDrafts(next);

    // Synchronous write so even an immediate window close keeps the last edit.
    if (draftScope) {
      setDraftStorageFailed(
        !writeStockCountDrafts(draftScope, {
          actual: next,
          notes: noteDrafts,
        }),
      );
    }
  }

  function updateLocalNotes(itemId: number, value: string) {
    const item = selected?.items.find((row) => row.id === itemId);
    if (!item) return;

    const next = { ...noteDrafts };
    if (value === (item.notes ?? '')) delete next[itemId];
    else next[itemId] = value;
    setNoteDrafts(next);

    if (draftScope) {
      setDraftStorageFailed(
        !writeStockCountDrafts(draftScope, {
          actual: actualDrafts,
          notes: next,
        }),
      );
    }
  }

  async function saveItem(item: StockCountItem) {
    if (!selected || stockWriteBusy || refreshBlocked) {
      return false;
    }

    const rawActual = Object.prototype.hasOwnProperty.call(
      actualDrafts,
      item.id,
    )
      ? actualDrafts[item.id]
      : item.actual_stock;

    const actualStock = Number(rawActual);

    if (
      rawActual === '' ||
      rawActual === null ||
      rawActual === undefined ||
      !Number.isFinite(actualStock) ||
      actualStock < 0
    ) {
      showMessage('اكتب كمية فعلية صحيحة');

      return false;
    }

    setSavingItemId(item.id);

    try {
      const result = await window.api.updateStockCountItem({
        session_id: selected.session.id,

        item_id: item.id,

        actual_stock: actualStock,

        notes: (noteDrafts[item.id] ?? item.notes ?? '').trim() || null,
      });

      if (result?.success === false) {
        showMessage(result.message || 'فشل حفظ الكمية');

        return false;
      }

      if (!(await refreshSavedSession(selected.session.id, [item.id]))) {
        return false;
      }

      showMessage('تم حفظ الكمية');

      return true;
    } catch (error) {
      console.error('Failed to save stock count item:', error);

      showMessage('حدث خطأ أثناء حفظ الكمية');

      return false;
    } finally {
      setSavingItemId(null);
    }
  }

  function focusStockCountInput(itemId: number) {
    const focus = () => {
      const input = document.querySelector<HTMLInputElement>(
        `input[data-stock-count-item-id="${itemId}"]`,
      );

      if (!input) {
        return;
      }

      input.focus();
      input.select();
    };

    requestAnimationFrame(focus);

    setTimeout(focus, 0);
    setTimeout(focus, 80);
  }

  async function saveItemAndMoveToNext(item: StockCountItem) {
    if (savingItemId !== null || savingAll) {
      return;
    }

    const currentIndex = visibleItems.findIndex(
      (row) => Number(row.id) === Number(item.id),
    );

    const nextItem =
      currentIndex >= 0 ? visibleItems[currentIndex + 1] : undefined;

    const saved = await saveItem(item);

    if (!saved || !nextItem) {
      return;
    }

    /*
     * في فلتر غير المجرود:
     * السطر الحالي سيختفي بعد الحفظ،
     * لذلك الصنف التالي يأخذ مكانه.
     */
    const nextVisibleIndex =
      filter === 'uncounted' ? currentIndex : currentIndex + 1;

    const nextPage =
      Math.floor(Math.max(0, nextVisibleIndex) / SYSTEM_PAGE_SIZE) + 1;

    setCountItemsPage(nextPage);

    focusStockCountInput(nextItem.id);
  }

  async function saveAllItems() {
    if (!selected || stockWriteBusy || refreshBlocked) return;

    const draftIds = [
      ...new Set([...Object.keys(actualDrafts), ...Object.keys(noteDrafts)]),
    ];

    if (draftIds.length === 0) {
      showMessage('لا توجد كميات جديدة للحفظ');
      return;
    }

    const itemsToSave = draftIds.map((itemId) => {
      const id = Number(itemId);
      const item = selected.items.find((row) => row.id === id);
      const rawValue = Object.prototype.hasOwnProperty.call(actualDrafts, id)
        ? actualDrafts[id]
        : item?.actual_stock;

      return { item, rawValue, actualStock: Number(rawValue) };
    });

    const invalidItem = itemsToSave.find(
      ({ item, rawValue, actualStock }) =>
        !item ||
        rawValue === '' ||
        rawValue === null ||
        rawValue === undefined ||
        !Number.isFinite(actualStock) ||
        actualStock < 0,
    );

    if (invalidItem) {
      showMessage('يوجد صنف بكمية غير صحيحة');
      return;
    }

    setSavingAll(true);

    const savedIds: number[] = [];
    let failedCount = 0;

    try {
      for (const row of itemsToSave) {
        if (!row.item) {
          failedCount += 1;
          continue;
        }

        try {
          const result = await window.api.updateStockCountItem({
            session_id: selected.session.id,
            item_id: row.item.id,
            actual_stock: row.actualStock,
            notes:
              (noteDrafts[row.item.id] ?? row.item.notes ?? '').trim() || null,
          });

          if (result?.success === false) {
            failedCount += 1;
            continue;
          }

          savedIds.push(row.item.id);
        } catch (error) {
          console.error(
            `Failed to save stock count item ${row.item.id}:`,
            error,
          );

          failedCount += 1;
        }
      }

      // Keep failed items available for retry, including their notes.
      await refreshSavedSession(selected.session.id, savedIds);

      if (failedCount > 0) {
        showMessage(
          `تم حفظ ${savedIds.length} صنف، وفشل حفظ ${failedCount} صنف`,
        );
      } else {
        showMessage(`تم حفظ ${savedIds.length} صنف بنجاح`);
      }
    } finally {
      setSavingAll(false);
    }
  }

  async function scanBarcode() {
    if (!selected || stockWriteBusy || refreshBlocked) return;

    const cleanBarcode = barcode.trim();

    if (!cleanBarcode) {
      setScanMessage('امسح أو اكتب الباركود');
      return;
    }

    setScanning(true);

    try {
      const result = await window.api.scanStockCountBarcode({
        session_id: selected.session.id,
        barcode: cleanBarcode,
        quantity: 1,
      });

      if (result?.success === false) {
        setScanMessage(result.message || 'فشل قراءة الباركود');
        return;
      }

      setScanMessage(
        `تم عد ${result.product_name || ''} - الكمية الحالية: ${result.actual_stock}`,
      );

      setBarcode('');
      await refreshSavedSession(selected.session.id);
    } catch (error) {
      console.error('Failed to scan stock count barcode:', error);
      setScanMessage('حدث خطأ أثناء قراءة الباركود');
    } finally {
      setScanning(false);
    }
  }

  async function approveSession() {
    if (!selected || !isAdmin || stockWriteBusy || refreshBlocked) return;

    setActionLoading(true);

    try {
      const result = await window.api.approveStockCountSession({
        session_id: selected.session.id,
      });

      if (result?.success === false) {
        showMessage(
          result.message || 'فشل اعتماد الجرد. لم يتم تطبيق أي تغييرات.',
          4500,
        );

        return;
      }

      setConfirmAction(null);
      if (currentUser?.id) {
        clearStockCountDrafts(
          getStockCountDraftKey(currentUser.id, selected.session.id),
        );
      }
      setActualDrafts({});
      setNoteDrafts({});
      showMessage('تم اعتماد الجرد وتحديث المخزون');
      await loadSessions();
      await openSession(selected.session.id);
    } catch (error) {
      console.error('Failed to approve stock count session:', error);

      showMessage('حدث خطأ أثناء اعتماد الجرد. لم يتم تطبيق أي تغييرات.', 4500);
    } finally {
      setActionLoading(false);
    }
  }

  async function cancelSession() {
    if (!selected || !isAdmin || stockWriteBusy || refreshBlocked) return;

    setActionLoading(true);

    try {
      const result = await window.api.cancelStockCountSession({
        session_id: selected.session.id,
      });

      if (result?.success === false) {
        showMessage(
          result.message || 'فشل إلغاء الجرد. لم يتم تطبيق أي تغييرات.',
          4500,
        );

        return;
      }

      setConfirmAction(null);
      if (currentUser?.id) {
        clearStockCountDrafts(
          getStockCountDraftKey(currentUser.id, selected.session.id),
        );
      }
      setActualDrafts({});
      setNoteDrafts({});
      setDraftScope(null);
      showMessage('تم إلغاء جلسة الجرد');
      setSelected(null);
      await loadSessions();
    } catch (error) {
      console.error('Failed to cancel stock count session:', error);

      showMessage('حدث خطأ أثناء إلغاء الجرد. لم يتم تطبيق أي تغييرات.', 4500);
    } finally {
      setActionLoading(false);
    }
  }

  const isOpen = selected?.session?.status === 'open';

  const hasCountFilters =
    Boolean(search.trim()) || filter !== 'all' || countCategoryFilter !== 'all';

  const pendingDraftCount = new Set([
    ...Object.keys(actualDrafts),
    ...Object.keys(noteDrafts),
  ]).size;

  return (
    <div
      className="stock-count-responsive-page"
      style={{ display: 'grid', gap: '18px' }}
    >
      {message && <div style={toastStyle}>{message}</div>}

      {pendingRefresh && selected?.session.id === pendingRefresh.sessionId && (
        <div className="stock-refresh-error" role="alert">
          <div className="stock-refresh-error-text">
            <strong>تعذر تحديث بيانات الجرد</strong>
            <span>أعد تحديث البيانات قبل متابعة الجرد.</span>
          </div>

          <button
            type="button"
            disabled={refreshingDetails}
            onClick={() =>
              void refreshSavedSession(
                pendingRefresh.sessionId,
                pendingRefresh.savedIds,
              )
            }
            style={primaryButtonStyle}
          >
            {refreshingDetails ? 'جاري التحديث...' : 'إعادة تحديث البيانات'}
          </button>
        </div>
      )}
      {draftStorageFailed && (
        <div role="alert" style={{ color: '#fca5a5', fontWeight: 800 }}>
          تعذر حفظ مسودة الجرد على هذا الجهاز. لا تغلق البرنامج قبل حفظ الكميات.
        </div>
      )}

      <section className="glass-card stock-create-card" style={cardStyle}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            gap: '14px',
            alignItems: 'center',
            flexWrap: 'wrap',
          }}
        >
          <div>
            <h2 style={{ margin: '0 0 6px' }}>الجرد</h2>
            <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
              إنشاء جلسات جرد، عد الأصناف بالباركود، واعتماد التسويات على
              المخزون.
            </p>
          </div>
        </div>

        {isAdmin && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns:
                'repeat(auto-fit, minmax(min(100%, 200px), 1fr))',
              gap: '10px',
              alignItems: 'end',
            }}
          >
            <Field label="اسم جلسة الجرد">
              <input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="مثال: جرد آخر الشهر"
                style={inputStyle}
              />
            </Field>

            <Field label="تصنيف الجرد">
              <StockFilterSelect
                label="كل التصنيفات"
                value={newSessionCategoryId}
                onChange={setNewSessionCategoryId}
                options={[
                  { value: 'all', label: 'كل التصنيفات' },
                  ...categories.map((cat) => ({
                    value: String(cat.id),
                    label: cat.name,
                  })),
                ]}
              />
            </Field>

            <Field label="ملاحظات">
              <input
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                placeholder="اختياري"
                style={inputStyle}
              />
            </Field>

            <button
              type="button"
              onClick={createSession}
              disabled={stockWriteBusy}
              style={{
                ...primaryButtonStyle,
                opacity: creating ? 0.6 : 1,
              }}
            >
              {creating ? 'جاري الإنشاء...' : 'إنشاء جرد'}
            </button>
          </div>
        )}
      </section>

      <section className="glass-card stock-sessions-card" style={cardStyle}>
        <details className="stock-sessions-collapse">
          <summary className="stock-sessions-toggle">
            <span>جلسات الجرد</span>
            <span className="stock-sessions-chevron" aria-hidden="true">
              ⌄
            </span>
          </summary>

          <div className="stock-count-table-container">
            <table
              className="stock-count-table stock-sessions-table"
              data-admin={isAdmin}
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
                    #
                  </th>
                  <th data-column="title" style={thStyle}>
                    الاسم
                  </th>
                  <th data-column="status" style={thStyle}>
                    الحالة
                  </th>
                  <th data-column="items" style={thStyle}>
                    الأصناف
                  </th>
                  <th data-column="counted" style={thStyle}>
                    تم جرده
                  </th>

                  {isAdmin && (
                    <>
                      <th data-column="shortage" style={thStyle}>
                        عجز
                      </th>

                      <th data-column="surplus" style={thStyle}>
                        زيادة
                      </th>

                      <th data-column="buydiff" style={thStyle}>
                        فرق الشراء
                      </th>
                    </>
                  )}

                  <th data-column="creator" style={thStyle}>
                    المنشئ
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
                {pagedSessions.map((session) => (
                  <tr
                    key={session.id}
                    style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                  >
                    <td data-column="id" data-label="#" style={tdStyle}>
                      {session.id}
                    </td>
                    <td data-column="title" data-label="الاسم" style={tdStyle}>
                      {session.title}
                    </td>
                    <td
                      data-column="status"
                      data-label="الحالة"
                      style={tdStyle}
                    >
                      <StatusBadge status={session.status} />
                    </td>
                    <td
                      data-column="items"
                      data-label="الأصناف"
                      style={tdStyle}
                    >
                      {session.items_count || 0}
                    </td>
                    <td
                      data-column="counted"
                      data-label="تم جرده"
                      style={tdStyle}
                    >
                      {session.counted_count || 0}
                    </td>
                    {isAdmin && (
                      <>
                        <td
                          data-column="shortage"
                          data-label="عجز"
                          style={tdStyle}
                        >
                          {session.shortage_count || 0}
                        </td>

                        <td
                          data-column="surplus"
                          data-label="زيادة"
                          style={tdStyle}
                        >
                          {session.surplus_count || 0}
                        </td>

                        <td
                          data-column="buydiff"
                          data-label="فرق الشراء"
                          style={tdStyle}
                        >
                          {money(session.buy_difference_value || 0)}
                        </td>
                      </>
                    )}
                    <td
                      data-column="creator"
                      data-label="المنشئ"
                      style={tdStyle}
                    >
                      {session.created_by_name || '—'}
                    </td>
                    <td data-column="date" data-label="التاريخ" style={tdStyle}>
                      {formatDate(session.created_at)}
                    </td>
                    <td
                      data-column="actions"
                      data-label="إجراءات"
                      style={tdStyle}
                    >
                      <button
                        type="button"
                        onClick={() => openSession(session.id, true, true)}
                        disabled={stockWriteBusy}
                        style={smallButtonStyle}
                      >
                        فتح
                      </button>
                    </td>
                  </tr>
                ))}

                {sessions.length === 0 && (
                  <tr>
                    <td
                      colSpan={isAdmin ? 11 : 8}
                      style={{
                        ...tdStyle,
                        textAlign: 'center',
                        color: '#94a3b8',
                        padding: '26px',
                      }}
                    >
                      لا توجد جلسات جرد
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={sessionPage}
            totalItems={sessions.length}
            onPageChange={setSessionPage}
          />
        </details>
      </section>

      {selected && (
        <section
          ref={selectedSessionRef}
          className="glass-card stock-selected-card"
          style={{ ...cardStyle, scrollMarginTop: '8px' }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: '14px',
              alignItems: 'center',
              flexWrap: 'wrap',
            }}
          >
            <div>
              <h3 style={{ margin: '0 0 6px' }}>
                جلسة #{selected.session.id}: {selected.session.title}
              </h3>
              <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
                الحالة: {statusName(selected.session.status)}
              </p>
            </div>

            <div
              className="stock-session-actions"
              style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}
            >
              {isOpen && canCountStock && (
                <button
                  type="button"
                  onClick={saveAllItems}
                  disabled={
                    stockWriteBusy || refreshBlocked || pendingDraftCount === 0
                  }
                  style={{
                    ...primaryButtonStyle,
                    opacity: savingAll || pendingDraftCount === 0 ? 0.6 : 1,
                  }}
                >
                  {savingAll
                    ? 'جاري حفظ الكل...'
                    : `حفظ الكل${
                        pendingDraftCount > 0 ? ` (${pendingDraftCount})` : ''
                      }`}
                </button>
              )}

              {isAdmin && isOpen && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      if (pendingDraftCount > 0) {
                        showMessage('اضغط حفظ الكل قبل اعتماد الجرد');
                        return;
                      }

                      setConfirmAction('approve');
                    }}
                    disabled={stockWriteBusy || refreshBlocked}
                    style={successButtonStyle}
                  >
                    اعتماد الجرد
                  </button>

                  <button
                    type="button"
                    onClick={() => setConfirmAction('cancel')}
                    disabled={stockWriteBusy || refreshBlocked}
                    style={dangerButtonStyle}
                  >
                    إلغاء الجرد
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={stockWriteBusy}
                onClick={() => {
                  if (pendingDraftCount > 0 && currentUser?.id) {
                    const scope = getStockCountDraftKey(
                      currentUser.id,
                      selected.session.id,
                    );
                    if (
                      !writeStockCountDrafts(scope, {
                        actual: actualDrafts,
                        notes: noteDrafts,
                      })
                    ) {
                      showMessage('تعذر حفظ المسودة. احفظ الكميات أولًا.');
                      return;
                    }
                  }

                  setSelected(null);
                  setPendingRefresh(null);
                  setDraftScope(null);
                  setActualDrafts({});
                  setNoteDrafts({});
                }}
                style={secondaryButtonStyle}
              >
                إغلاق الجلسة
              </button>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns:
                'repeat(auto-fit, minmax(min(100%, 140px), 1fr))',
              gap: '12px',
            }}
          >
            <InfoCard title="إجمالي الأصناف" value={String(summary.total)} />
            <InfoCard title="تم جرده" value={String(summary.counted)} />
            <InfoCard title="غير مجرود" value={String(summary.uncounted)} />
            {isAdmin && (
              <>
                <InfoCard title="مطابق" value={String(summary.matched)} />

                <InfoCard title="عجز" value={String(summary.shortage)} />

                <InfoCard title="زيادة" value={String(summary.surplus)} />

                <InfoCard title="فرق الشراء" value={money(summary.buyDiff)} />

                <InfoCard title="فرق البيع" value={money(summary.sellDiff)} />
              </>
            )}
          </div>

          {isOpen && canCountStock && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) auto',
                gap: '10px',
                alignItems: 'end',
              }}
            >
              <Field label="باركود الصنف">
                <input
                  value={barcode}
                  readOnly={pendingRefresh !== null}
                  onChange={(e) => setBarcode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      void scanBarcode();
                    }
                  }}
                  placeholder="امسح أو اكتب الباركود"
                  style={{
                    ...inputStyle,
                    direction: 'ltr',
                    textAlign: 'center',
                  }}
                  autoFocus
                />
              </Field>

              <button
                type="button"
                onClick={scanBarcode}
                disabled={stockWriteBusy || refreshBlocked}
                style={primaryButtonStyle}
              >
                إضافة للجرد
              </button>

              {scanMessage && (
                <div
                  style={{
                    gridColumn: '1 / -1',
                    color: '#bfdbfe',
                    fontWeight: 800,
                  }}
                >
                  {scanMessage}
                </div>
              )}
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns:
                'repeat(auto-fit, minmax(min(100%, 180px), 1fr))',
              gap: '10px',
            }}
          >
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث بالمنتج / الباركود / المقاس / اللون"
              style={inputStyle}
            />

            <StockFilterSelect
              label="حالة الجرد"
              value={filter}
              onChange={(value) => setFilter(value as typeof filter)}
              options={[
                { value: 'all', label: 'كل الأصناف' },
                { value: 'uncounted', label: 'غير مجرود' },
                ...(isAdmin
                  ? [
                      { value: 'matched', label: 'مطابق' },
                      { value: 'shortage', label: 'عجز' },
                      { value: 'surplus', label: 'زيادة' },
                    ]
                  : []),
              ]}
            />

            <StockFilterSelect
              label="كل التصنيفات"
              value={countCategoryFilter}
              onChange={setCountCategoryFilter}
              options={[
                { value: 'all', label: 'كل التصنيفات' },
                ...categories.map((cat) => ({
                  value: String(cat.id),
                  label: cat.name,
                })),
              ]}
            />

            {hasCountFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setFilter('all');
                  setCountCategoryFilter('all');
                  setCountItemsPage(1);
                }}
                style={secondaryButtonStyle}
              >
                مسح الفلتر
              </button>
            )}
          </div>

          <div className="stock-count-table-container">
            <table
              className="stock-count-table stock-items-table"
              data-admin={isAdmin}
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
                    المنتج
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

                  <th data-column="price" style={thStyle}>
                    سعر البيع
                  </th>

                  {isAdmin && (
                    <th data-column="system" style={thStyle}>
                      النظام
                    </th>
                  )}

                  <th data-column="actual" style={thStyle}>
                    الكمية المعدودة
                  </th>

                  {isAdmin && (
                    <>
                      <th data-column="diff" style={thStyle}>
                        الفرق
                      </th>

                      <th data-column="buydiff" style={thStyle}>
                        فرق الشراء
                      </th>
                    </>
                  )}

                  <th data-column="notes" style={thStyle}>
                    ملاحظات
                  </th>

                  <th data-column="actions" style={thStyle}>
                    إجراءات
                  </th>
                </tr>
              </thead>

              <tbody>
                {loadingDetails && (
                  <tr>
                    <td
                      colSpan={isAdmin ? 11 : 8}
                      style={{ ...tdStyle, textAlign: 'center' }}
                    >
                      جاري التحميل...
                    </td>
                  </tr>
                )}

                {!loadingDetails &&
                  pagedVisibleItems.map((item) => {
                    const draftActual = actualDrafts[item.id];

                    const actual =
                      draftActual !== undefined
                        ? draftActual === ''
                          ? null
                          : Number(draftActual)
                        : item.actual_stock;

                    const counted =
                      actual !== null &&
                      actual !== undefined &&
                      Number.isFinite(Number(actual));

                    const diff =
                      isAdmin &&
                      counted &&
                      item.system_stock !== null &&
                      item.system_stock !== undefined
                        ? Number(actual) - Number(item.system_stock)
                        : null;

                    const hasDraft = Object.prototype.hasOwnProperty.call(
                      actualDrafts,
                      item.id,
                    );

                    const rawDraft = hasDraft ? actualDrafts[item.id] : '';
                    const draftNumber = Number(rawDraft);

                    const hasValidDraft =
                      hasDraft &&
                      rawDraft !== '' &&
                      Number.isFinite(draftNumber) &&
                      draftNumber >= 0;

                    const hasNoteDraft = Object.prototype.hasOwnProperty.call(
                      noteDrafts,
                      item.id,
                    );

                    const isSaved =
                      item.actual_stock !== null &&
                      item.actual_stock !== undefined &&
                      !hasDraft &&
                      !hasNoteDraft;

                    const canSaveNotes =
                      hasNoteDraft &&
                      item.actual_stock !== null &&
                      item.actual_stock !== undefined;

                    const saveButtonDisabled =
                      savingItemId === item.id ||
                      savingAll ||
                      !(hasValidDraft || canSaveNotes);

                    return (
                      <tr
                        key={item.id}
                        style={{
                          borderTop: '1px solid rgba(255,255,255,0.06)',
                        }}
                      >
                        <td
                          data-column="product"
                          data-label="المنتج"
                          style={tdStyle}
                        >
                          <div style={{ display: 'grid', gap: '4px' }}>
                            <strong>{item.product_name}</strong>
                            <span
                              style={{
                                color: '#38bdf8',
                                fontSize: '12px',
                                fontWeight: 800,
                              }}
                            >
                              {item.category_name || 'بدون تصنيف'}
                            </span>
                          </div>
                        </td>
                        <td
                          data-column="barcode"
                          data-label="باركود"
                          style={tdStyle}
                        >
                          {item.barcode || '—'}
                        </td>
                        <td
                          data-column="size"
                          data-label="المقاس"
                          style={tdStyle}
                        >
                          {item.size || '—'}
                        </td>
                        <td
                          data-column="color"
                          data-label="اللون"
                          style={tdStyle}
                        >
                          {item.color || '—'}
                        </td>
                        <td
                          data-column="price"
                          data-label="سعر البيع"
                          style={tdStyle}
                        >
                          {money(Number(item.sell_price || 0))}
                        </td>
                        {isAdmin && (
                          <td
                            data-column="system"
                            data-label="النظام"
                            style={tdStyle}
                          >
                            {Number(item.system_stock || 0)}
                          </td>
                        )}

                        <td
                          data-column="actual"
                          data-label="الكمية المعدودة"
                          style={tdStyle}
                        >
                          {isOpen && canCountStock ? (
                            <input
                              type="number"

                              min={0}

                              data-stock-count-item-id={item.id}

                              value={
                                actualDrafts[item.id] ?? item.actual_stock ?? ''
                              }

                              onChange={(e) =>
                                updateLocalActual(item.id, e.target.value)
                              }
                              disabled={stockWriteBusy || refreshBlocked}

                              onKeyDown={(e) => {
                                if (e.key !== 'Enter') {
                                  return;
                                }

                                e.preventDefault();

                                void saveItemAndMoveToNext(item);
                              }}

                              style={{
                                ...inputStyle,

                                width: '100%',

                                padding: '8px 10px',
                              }}
                            />
                          ) : item.actual_stock === null ||
                            item.actual_stock === undefined ? (
                            '—'
                          ) : (
                            Number(item.actual_stock)
                          )}
                        </td>

                        {isAdmin && (
                          <>
                            <td
                              data-column="diff"
                              data-label="الفرق"
                              style={{
                                ...tdStyle,

                                fontWeight: 900,

                                color:
                                  diff === null
                                    ? '#94a3b8'
                                    : diff > 0
                                      ? '#6ee7b7'
                                      : diff < 0
                                        ? '#fca5a5'
                                        : '#cbd5e1',
                              }}
                            >
                              {diff === null ? '—' : diff}
                            </td>

                            <td
                              data-column="buydiff"
                              data-label="فرق الشراء"
                              style={tdStyle}
                            >
                              {diff === null
                                ? '—'
                                : money(diff * Number(item.buy_price || 0))}
                            </td>
                          </>
                        )}

                        <td
                          data-column="notes"
                          data-label="ملاحظات"
                          style={tdStyle}
                        >
                          {isOpen && canCountStock ? (
                            <input
                              value={noteDrafts[item.id] ?? item.notes ?? ''}
                              onChange={(e) =>
                                updateLocalNotes(item.id, e.target.value)
                              }
                              disabled={stockWriteBusy || refreshBlocked}
                              placeholder="ملاحظة"
                              style={{
                                ...inputStyle,
                                minWidth: 0,
                                padding: '8px 10px',
                              }}
                            />
                          ) : (
                            item.notes || '—'
                          )}
                        </td>

                        <td
                          data-column="actions"
                          data-label="إجراءات"
                          style={tdStyle}
                        >
                          {isOpen && canCountStock ? (
                            <button
                              type="button"
                              onClick={() => saveItem(item)}
                              disabled={
                                saveButtonDisabled ||
                                stockWriteBusy ||
                                refreshBlocked
                              }
                              style={{
                                ...smallButtonStyle,

                                ...(isSaved
                                  ? {
                                      background: 'rgba(34, 197, 94, 0.14)',
                                      border:
                                        '1px solid rgba(34, 197, 94, 0.35)',
                                      color: '#86efac',
                                    }
                                  : {}),

                                opacity: saveButtonDisabled ? 0.55 : 1,
                                cursor: saveButtonDisabled
                                  ? 'not-allowed'
                                  : 'pointer',
                              }}
                            >
                              {savingItemId === item.id
                                ? 'حفظ...'
                                : hasValidDraft || canSaveNotes
                                  ? 'حفظ'
                                  : isSaved
                                    ? '✓ محفوظ'
                                    : 'اكتب الكمية'}
                            </button>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    );
                  })}

                {!loadingDetails && visibleItems.length === 0 && (
                  <tr>
                    <td
                      colSpan={isAdmin ? 11 : 8}
                      style={{
                        ...tdStyle,
                        textAlign: 'center',
                        color: '#94a3b8',
                        padding: '26px',
                      }}
                    >
                      لا توجد أصناف مطابقة
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={countItemsPage}
            totalItems={visibleItems.length}
            onPageChange={setCountItemsPage}
          />
        </section>
      )}

      {confirmAction && (
        <div
          className="theme-modal-overlay stock-count-confirm-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card stock-confirm-modal"
            style={modalStyle}
          >
            <h3
              className={`stock-confirm-title ${
                confirmAction === 'approve' ? 'approve' : 'cancel'
              }`}
              style={{ margin: 0 }}
            >
              {confirmAction === 'approve'
                ? 'تأكيد اعتماد الجرد'
                : 'تأكيد إلغاء الجرد'}
            </h3>

            <p
              style={{
                margin: 0,
                color: '#cbd5e1',
                lineHeight: 1.8,
                fontWeight: 700,
              }}
            >
              {confirmAction === 'approve'
                ? 'اعتماد الجرد سيقوم بإنشاء تسويات مخزون تلقائيًا بناءً على الفرق بين الكمية المسجلة والكمية الفعلية.'
                : 'إلغاء جلسة الجرد سيمنع تعديلها أو اعتمادها لاحقًا.'}
            </p>

            <div
              style={{
                display: 'flex',
                gap: '10px',
                justifyContent: 'flex-start',
              }}
            >
              <button
                type="button"
                className={`stock-confirm-action ${
                  confirmAction === 'approve' ? 'approve' : 'cancel'
                }`}
                onClick={() => {
                  if (confirmAction === 'approve') {
                    void approveSession();
                  } else {
                    void cancelSession();
                  }
                }}
                disabled={stockWriteBusy || refreshBlocked}
                style={
                  confirmAction === 'approve'
                    ? successButtonStyle
                    : dangerButtonStyle
                }
              >
                {actionLoading
                  ? 'جاري التنفيذ...'
                  : confirmAction === 'approve'
                    ? 'تأكيد الاعتماد'
                    : 'تأكيد الإلغاء'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                disabled={stockWriteBusy || refreshBlocked}
                style={secondaryButtonStyle}
              >
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type StockFilterOption = {
  value: string;
  label: string;
};

function StockFilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: StockFilterOption[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<React.CSSProperties | null>(null);

  const open = position !== null;

  function openMenu() {
    const rect = triggerRef.current?.getBoundingClientRect();

    if (!rect) return;

    const padding = 8;
    const gap = 6;
    const width = Math.min(rect.width, window.innerWidth - padding * 2);

    const left = Math.max(
      padding,
      Math.min(
        rect.left + (rect.width - width) / 2,
        window.innerWidth - padding - width,
      ),
    );

    const below = window.innerHeight - rect.bottom - gap - padding;

    const above = rect.top - gap - padding;

    const opensUp = below < 220 && above > below;

    setPosition({
      width,
      left,
      maxHeight: Math.max(0, Math.min(300, opensUp ? above : below)),
      ...(opensUp
        ? { bottom: window.innerHeight - rect.top + gap }
        : { top: rect.bottom + gap }),
    });
  }

  function closeMenu(restoreFocus = false) {
    setPosition(null);

    if (restoreFocus) {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }

  useEffect(() => {
    if (!open) return;

    const menu = menuRef.current;

    const selectedOption =
      menu?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ||
      menu?.querySelector<HTMLButtonElement>('button');

    selectedOption?.focus({ preventScroll: true });

    if (menu && selectedOption) {
      menu.scrollTop = Math.max(
        0,
        selectedOption.offsetTop - menu.clientHeight / 2,
      );
    }

    function onOutside(event: PointerEvent) {
      const target = event.target;

      if (!(target instanceof Node)) return;

      if (
        !menuRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        setPosition(null);
      }
    }

    function onScroll(event: Event) {
      if (
        event.target instanceof Node &&
        menuRef.current?.contains(event.target)
      ) {
        return;
      }

      setPosition(null);
    }

    function onResize() {
      setPosition(null);
    }

    document.addEventListener('pointerdown', onOutside);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);

    return () => {
      document.removeEventListener('pointerdown', onOutside);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const selectedLabel =
    options.find((option) => option.value === value)?.label || label;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="stock-filter-trigger"
        style={inputStyle}
        aria-label={label + ': ' + selectedLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          if (open) closeMenu();
          else openMenu();
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) openMenu();
          }
        }}
      >
        <span>{selectedLabel}</span>
        <span className="stock-filter-chevron" aria-hidden="true">
          ⌄
        </span>
      </button>

      {position &&
        createPortal(
          <div
            id={id}
            ref={menuRef}
            role="listbox"
            aria-label={label}
            className="stock-filter-menu"
            style={position}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                closeMenu(true);
                return;
              }

              if (event.key === 'Tab') {
                closeMenu(true);
                return;
              }

              const buttons = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  'button',
                ),
              );

              if (!buttons.length) return;

              const index = buttons.indexOf(
                document.activeElement as HTMLButtonElement,
              );

              let next = index;

              if (event.key === 'ArrowDown') {
                next = (index + 1) % buttons.length;
              } else if (event.key === 'ArrowUp') {
                next = (index - 1 + buttons.length) % buttons.length;
              } else if (event.key === 'Home') {
                next = 0;
              } else if (event.key === 'End') {
                next = buttons.length - 1;
              } else {
                return;
              }

              event.preventDefault();
              buttons[next]?.focus();
            }}
          >
            {options.map((option) => (
              <button
                key={option.value}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={option.value === value}
                onClick={() => {
                  onChange(option.value);
                  closeMenu(true);
                }}
              >
                <span>{option.label}</span>
                {option.value === value && <span aria-hidden="true">✓</span>}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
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
    <label style={{ display: 'grid', gap: '8px' }}>
      <span style={{ color: '#cbd5e1', fontWeight: 800 }}>{label}</span>
      {children}
    </label>
  );
}

function InfoCard({ title, value }: { title: string; value: string }) {
  return (
    <div
      className="stock-count-info-card"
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

function StatusBadge({ status }: { status: string }) {
  const color =
    status === 'approved'
      ? '#6ee7b7'
      : status === 'canceled'
        ? '#fca5a5'
        : '#fdba74';

  return (
    <span
      style={{
        display: 'inline-flex',
        padding: '5px 10px',
        borderRadius: '999px',
        background: 'rgba(255,255,255,0.06)',
        border: '1px solid rgba(255,255,255,0.10)',
        color,
        fontWeight: 900,
      }}
    >
      {statusName(status)}
    </span>
  );
}

function statusName(status: string) {
  if (status === 'open') return 'مفتوح';
  if (status === 'approved') return 'معتمد';
  if (status === 'canceled') return 'ملغي';
  return status;
}

function money(value: unknown) {
  return formatMoney(value);
}

function formatDate(value?: string | null) {
  if (!value) return '—';

  try {
    const raw = String(value);
    const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T') + 'Z';

    return new Date(normalized).toLocaleString('ar-EG', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return value;
  }
}

const cardStyle: React.CSSProperties = {
  padding: '18px',
  borderRadius: '18px',
  display: 'grid',
  gap: '16px',
  direction: 'rtl',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  border: '1px solid rgba(255,255,255,0.12)',
  background: 'rgba(255,255,255,0.06)',
  color: '#fff',
  borderRadius: '12px',
  padding: '11px 12px',
  outline: 'none',
  boxSizing: 'border-box',
};

const thStyle: React.CSSProperties = {
  padding: '12px',
  borderBottom: '1px solid rgba(255,255,255,0.10)',
  whiteSpace: 'nowrap',
};

const tdStyle: React.CSSProperties = {
  padding: '10px 12px',
  color: '#e5e7eb',
  verticalAlign: 'middle',
  whiteSpace: 'nowrap',
};

const primaryButtonStyle: React.CSSProperties = {
  border: 'none',
  borderRadius: '12px',
  padding: '11px 16px',
  background: 'linear-gradient(135deg, #2563eb, #7c3aed)',
  color: '#fff',
  fontWeight: 900,
  cursor: 'pointer',
};

const secondaryButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(255,255,255,0.12)',
  borderRadius: '12px',
  padding: '11px 16px',
  background: 'rgba(255,255,255,0.06)',
  color: '#fff',
  fontWeight: 900,
  cursor: 'pointer',
};

const successButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(34,197,94,0.35)',
  borderRadius: '12px',
  padding: '11px 16px',
  background: 'rgba(34,197,94,0.14)',
  color: '#86efac',
  fontWeight: 900,
  cursor: 'pointer',
};

const dangerButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(239,68,68,0.35)',
  borderRadius: '12px',
  padding: '11px 16px',
  background: 'rgba(239,68,68,0.12)',
  color: '#fca5a5',
  fontWeight: 900,
  cursor: 'pointer',
};

const smallButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(255,255,255,0.12)',
  borderRadius: '10px',
  padding: '7px 10px',
  background: 'rgba(255,255,255,0.06)',
  color: '#bfdbfe',
  fontWeight: 800,
  cursor: 'pointer',
};

const toastStyle: React.CSSProperties = {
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
};

const modalOverlayStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 999999,
  background: 'rgba(0,0,0,0.65)',
  display: 'grid',
  placeItems: 'center',
  padding: '20px',
};

const modalStyle: React.CSSProperties = {
  width: 'min(520px, 100%)',
  borderRadius: '22px',
  background: '#111827',
  border: '1px solid rgba(255,255,255,0.12)',
  padding: '22px',
  direction: 'rtl',
  display: 'grid',
  gap: '16px',
  boxShadow: '0 24px 80px rgba(0,0,0,0.45)',
};
