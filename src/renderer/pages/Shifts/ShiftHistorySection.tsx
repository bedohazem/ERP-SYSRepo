import { usePaymentMethodSettings } from '../../utils/use-payment-method-settings';
import { useEffect, useState } from 'react';
import RecordExecutionTime from '../../components/RecordExecutionTime';
import {
  formatCalendarDate,
  formatStoreExecutionTime as formatDate,
} from '../../utils/store-time-display';
import { useReceiptPrintCounts } from '../../utils/receipt-print-counts';
import { showReceiptPrintHistory } from '../../utils/receipt-print-history-dialog';
import {
  getStoredShiftCloseReceiptData,
  printShiftCloseReceipt,
} from '../../utils/shiftReceiptPrint';
import { formatMoney, roundFinancial } from '../../../shared/money';
import {
  formatCashShiftDuration,
  getCashShiftStatusLabel,
  getCashShiftVarianceKindLabel,
  getCashShiftVarianceStageLabel,
  getCashShiftVarianceStatusLabel,
} from '../../utils/cash-shifts';
import PaginationBar, {
  SYSTEM_PAGE_SIZE,
} from '../../components/PaginationBar';
import { getPaymentMethodLabel } from '../../utils/payment-method';
import {
  loadReceiptPrintSettings,
  openReceiptPrintWindow,
} from '../../utils/receiptPrint';
import {
  formatActivityDetails,
  getActivityActionLabel,
} from '../../utils/activity-log';

type ShiftRow = {
  id: number;

  status: 'open' | 'closed';

  opened_by_name?: string | null;
  opened_at: string;
  business_date: string;
  opening_counted_amount: number;

  opening_difference: number;

  expected_closing_amount?: number | null;

  closing_counted_amount?: number | null;

  closing_difference?: number | null;

  left_for_next_shift?: number | null;

  safe_transfer_amount?: number | null;

  closed_by_name?: string | null;

  closed_at?: string | null;

  duration_minutes: number;

  cash_in: number;
  cash_out: number;

  variance_count: number;

  pending_variance_count: number;
};

type ShiftDetails = {
  shift: ShiftRow & {
    close_reason?: string | null;
  };

  preview: {
    cash_in: number;
    cash_out: number;

    expected_closing_amount: number;

    breakdown: Array<{
      type: string;
      direction: 'in' | 'out';
      total: number;
    }>;
  };

  sales: Array<{
    id: number;

    grand_total: number;

    paid_amount: number;

    remaining_amount: number;

    payment_status: string;

    payment_method: string;

    discount_total: number;

    cancelled_at?: string | null;

    cancel_reason?: string | null;

    created_at: string;

    customer_name?: string | null;

    created_by_name?: string | null;
  }>;

  sales_summary: {
    invoices_count: number;

    active_invoices_count: number;

    cancelled_invoices_count: number;

    invoice_sales: number;
    net_sales: number;
    discounts_total: number;

    paid_total: number;

    remaining_total: number;
  };

  operations_summary: {
    customer_payments_count: number;

    customer_payments_total: number;

    expenses_count: number;

    expenses_total: number;

    returns_count: number;

    returns_total: number;

    returns_cash_refund: number;

    returns_debt_reduction: number;

    exchanges_count: number;

    exchange_cash_collection: number;

    exchange_cash_refund: number;

    exchange_debt_reduction: number;
    cancelled_customer_payments_count: number;

    cancelled_expenses_count: number;

    cancelled_returns_count: number;

    cancelled_exchanges_count: number;

    exchange_difference: number;
  };

  timeline: Array<{
    id: number;

    action: string;

    entity: string;

    entity_id: number | null;

    user_name?: string | null;

    approved_by_name?: string | null;

    created_at: string;

    details: Record<string, any>;
  }>;

  movements: Array<{
    id: number;

    type: string;

    amount: number;

    direction: 'in' | 'out';

    payment_method: string;

    notes?: string | null;

    created_by_name?: string | null;

    created_at: string;

    reference_type?: string | null;
  }>;

  variances: Array<{
    id: number;

    stage: 'opening' | 'closing';

    kind: 'shortage' | 'surplus';

    amount: number;

    status: 'pending' | 'resolved';

    resolution_notes?: string | null;
  }>;
};

type ShiftUserOption = {
  id: number;
  name: string;
  role: string;
};

type Props = {
  users: ShiftUserOption[];
};

export default function ShiftHistorySection({ users }: Props) {
  usePaymentMethodSettings();

  const [rows, setRows] = useState<ShiftRow[]>([]);

  const [total, setTotal] = useState(0);

  const [page, setPage] = useState(1);

  const [userId, setUserId] = useState('');

  const [status, setStatus] = useState<'all' | 'open' | 'closed'>('all');

  const [dateFrom, setDateFrom] = useState('');

  const [dateTo, setDateTo] = useState('');

  const [loading, setLoading] = useState(false);

  const [details, setDetails] = useState<ShiftDetails | null>(null);

  const [detailsLoading, setDetailsLoading] = useState(false);

  const [error, setError] = useState('');

  async function loadHistory(targetPage = page) {
    setLoading(true);
    setError('');

    const safePage = Math.max(1, Number(targetPage || 1));

    try {
      const result = await window.api.getCashShifts({
        status,

        user_id: userId ? Number(userId) : undefined,

        date_from: dateFrom || undefined,

        date_to: dateTo || undefined,

        limit: SYSTEM_PAGE_SIZE,

        offset: (safePage - 1) * SYSTEM_PAGE_SIZE,
      });

      setRows(Array.isArray(result.rows) ? result.rows : []);

      setTotal(Number(result.total || 0));

      setPage(safePage);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل سجل الشفتات');
    } finally {
      setLoading(false);
    }
  }

  async function openDetails(shiftId: number) {
    setDetailsLoading(true);
    setError('');

    try {
      const result = await window.api.getCashShiftDetails(shiftId);

      setDetails(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل تفاصيل الشفت');
    } finally {
      setDetailsLoading(false);
    }
  }

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setPage(1);
      void loadHistory(1);
    }, 150);

    return () => {
      window.clearTimeout(handle);
    };
  }, [status, userId, dateFrom, dateTo]);

  const hasShiftHistoryFilters =
    status !== 'all' || Boolean(userId) || Boolean(dateFrom) || Boolean(dateTo);

  return (
    <>
      <section
        className="glass-card shift-history-section"
        style={{
          padding: '16px',
          borderRadius: '20px',
          display: 'grid',
          gap: '14px',
        }}
      >
        <details className="stock-sessions-collapse shift-history-collapse">
          <summary className="stock-sessions-toggle">
            <span>سجل الشفتات</span>
            <span className="stock-sessions-chevron" aria-hidden="true">
              {'\u2304'}
            </span>
          </summary>

          <div className="shift-history-collapse-content">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'end',
                gap: '12px',
                flexWrap: 'wrap',
                direction: 'rtl',
              }}
            >
              <div>
                <div
                  style={{
                    color: '#94a3b8',
                    fontSize: '13px',
                    fontWeight: 700,
                  }}
                >
                  كل الشفتات السابقة والحالية وتفاصيل التسليم والجرد
                </div>
              </div>

              <div
                className="shift-history-filters execution-filter-layout"
                style={{
                  display: 'flex',
                  gap: '8px',
                  flexWrap: 'wrap',
                  alignItems: 'end',
                }}
              >
                <Field label="الحالة">
                  <select
                    value={status}
                    onChange={(e) =>
                      setStatus(e.target.value as 'all' | 'open' | 'closed')
                    }
                    style={inputStyle}
                  >
                    <option value="all">الكل</option>

                    <option value="open">مفتوح</option>

                    <option value="closed">مغلق</option>
                  </select>
                </Field>

                <Field label="المستخدم">
                  <select
                    value={userId}
                    onChange={(e) => setUserId(e.target.value)}
                    style={inputStyle}
                  >
                    <option value="">كل المستخدمين</option>

                    {users.map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.name}
                        {user.role === 'admin' ? ' — مدير' : ' — كاشير'}
                      </option>
                    ))}
                  </select>
                </Field>

                <div className="execution-date-range">
                  <Field label="فتح من تاريخ">
                    <input
                      type="date"
                      value={dateFrom}
                      onChange={(e) => setDateFrom(e.target.value)}
                      style={inputStyle}
                    />
                  </Field>

                  <Field label="فتح إلى تاريخ">
                    <input
                      type="date"
                      value={dateTo}
                      onChange={(e) => setDateTo(e.target.value)}
                      style={inputStyle}
                    />
                  </Field>
                </div>

                {hasShiftHistoryFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setStatus('all');
                      setUserId('');
                      setDateFrom('');
                      setDateTo('');
                      setPage(1);
                    }}
                    style={secondaryButtonStyle}
                  >
                    مسح الفلتر
                  </button>
                )}
              </div>
            </div>

            {error ? (
              <div
                style={{
                  color: '#fca5a5',
                  fontWeight: 800,
                }}
              >
                {error}
              </div>
            ) : null}

            <div
              className="shift-history-table-wrap"
              style={{
                width: '100%',
                maxWidth: '100%',
                overflow: 'hidden',
                border: '1px solid rgba(255,255,255,0.08)',
                borderRadius: '14px',
              }}
            >
              <table
                className="shift-responsive-table shift-history-table"
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  direction: 'rtl',
                  tableLayout: 'fixed',
                }}
              >
                <thead>
                  <tr>
                    <th data-column="shift" style={thStyle}>
                      الشفت
                    </th>
                    <th data-column="cashier" style={thStyle}>
                      الكاشير
                    </th>
                    <th data-column="status" style={thStyle}>
                      الحالة
                    </th>
                    <th data-column="time" style={thStyle}>
                      وقت الشفت
                    </th>
                    <th data-column="opening" style={thStyle}>
                      الافتتاح
                    </th>
                    <th data-column="drawer" style={thStyle}>
                      حركة الدرج
                    </th>
                    <th data-column="count" style={thStyle}>
                      الجرد
                    </th>
                    <th data-column="delivery" style={thStyle}>
                      التسليم
                    </th>
                    <th data-column="variance" style={thStyle}>
                      الفروق والمراجعة
                    </th>
                    <th data-column="actions" style={thStyle}>
                      إجراء
                    </th>
                  </tr>
                </thead>

                <tbody>
                  {loading ? (
                    <tr>
                      <td
                        colSpan={10}
                        style={{
                          ...tdStyle,
                          textAlign: 'center',
                          padding: '28px',
                        }}
                      >
                        جاري التحميل...
                      </td>
                    </tr>
                  ) : null}

                  {!loading &&
                    rows.map((row) => (
                      <tr
                        key={row.id}
                        style={{
                          borderTop: '1px solid rgba(255,255,255,0.06)',
                        }}
                      >
                        <td
                          data-column="shift"
                          data-label="الشفت"
                          style={tdStyle}
                        >
                          <strong>#{row.id}</strong>
                        </td>

                        <td
                          data-column="cashier"
                          data-label="الكاشير"
                          style={tdStyle}
                        >
                          {row.opened_by_name || '—'}
                        </td>

                        <td
                          data-column="status"
                          data-label="الحالة"
                          style={tdStyle}
                        >
                          <strong
                            style={{
                              color:
                                row.status === 'open' ? '#34d399' : '#94a3b8',
                            }}
                          >
                            {getCashShiftStatusLabel(row.status)}
                          </strong>
                        </td>

                        <td
                          data-column="time"
                          data-label="وقت الشفت"
                          style={tdStyle}
                        >
                          <div className="shift-history-time-details">
                            <RecordExecutionTime
                              label="وقت الفتح"
                              value={row.opened_at}
                            />

                            {row.closed_at ? (
                              <RecordExecutionTime
                                label="وقت الإغلاق"
                                value={row.closed_at}
                              />
                            ) : (
                              <span className="shift-history-open-label">
                                الشفت مفتوح
                              </span>
                            )}

                            <div className="shift-history-accounting-date">
                              <span>يوم العمل</span>
                              <bdi dir="ltr">
                                {formatCalendarDate(row.business_date)}
                              </bdi>
                            </div>

                            <span className="shift-history-duration">
                              المدة:{' '}
                              {formatCashShiftDuration(row.duration_minutes)}
                            </span>
                          </div>
                        </td>

                        <td
                          data-column="opening"
                          data-label="الافتتاح"
                          style={tdStyle}
                        >
                          <div style={stackStyle}>
                            <strong>
                              {tableMoney(row.opening_counted_amount)}
                            </strong>

                            {Number(row.opening_difference || 0) !== 0 ? (
                              <span
                                style={{
                                  fontSize: '9px',
                                  fontWeight: 800,
                                  color:
                                    Number(row.opening_difference) < 0
                                      ? '#f87171'
                                      : '#fbbf24',
                                }}
                              >
                                {Number(row.opening_difference) < 0
                                  ? `عجز ${tableMoney(
                                      Math.abs(Number(row.opening_difference)),
                                    )}`
                                  : `زيادة ${tableMoney(
                                      Number(row.opening_difference),
                                    )}`}
                              </span>
                            ) : (
                              <span style={secondaryTextStyle}>بدون فرق</span>
                            )}
                          </div>
                        </td>

                        <td
                          data-column="drawer"
                          data-label="حركة الدرج"
                          style={tdStyle}
                        >
                          <div style={stackStyle}>
                            <span>
                              <span style={labelStyle}>داخل:</span>{' '}
                              <strong
                                style={{
                                  color: '#34d399',
                                }}
                              >
                                {tableMoney(row.cash_in)}
                              </strong>
                            </span>

                            <span>
                              <span style={labelStyle}>خارج:</span>{' '}
                              <strong
                                style={{
                                  color: '#f87171',
                                }}
                              >
                                {tableMoney(row.cash_out)}
                              </strong>
                            </span>
                          </div>
                        </td>

                        <td
                          data-column="count"
                          data-label="الجرد"
                          style={tdStyle}
                        >
                          <div style={stackStyle}>
                            <span>
                              <span style={labelStyle}>المتوقع:</span>{' '}
                              <strong>
                                {row.expected_closing_amount == null
                                  ? '—'
                                  : tableMoney(row.expected_closing_amount)}
                              </strong>
                            </span>

                            <span>
                              <span style={labelStyle}>الفعلي:</span>{' '}
                              <strong>
                                {row.closing_counted_amount == null
                                  ? '—'
                                  : tableMoney(row.closing_counted_amount)}
                              </strong>
                            </span>

                            <span>
                              <span style={labelStyle}>الفرق:</span>{' '}
                              <strong
                                style={{
                                  color:
                                    row.closing_difference == null
                                      ? '#94a3b8'
                                      : Number(row.closing_difference) < 0
                                        ? '#f87171'
                                        : Number(row.closing_difference) > 0
                                          ? '#fbbf24'
                                          : '#34d399',
                                }}
                              >
                                {row.closing_difference == null
                                  ? '—'
                                  : tableMoney(row.closing_difference)}
                              </strong>
                            </span>
                          </div>
                        </td>

                        <td
                          data-column="delivery"
                          data-label="التسليم"
                          style={tdStyle}
                        >
                          <div style={stackStyle}>
                            <span>
                              <span style={labelStyle}>التالي:</span>{' '}
                              <strong>
                                {row.left_for_next_shift == null
                                  ? '—'
                                  : tableMoney(row.left_for_next_shift)}
                              </strong>
                            </span>

                            <span>
                              <span style={labelStyle}>الآمنة:</span>{' '}
                              <strong>
                                {row.safe_transfer_amount == null
                                  ? '—'
                                  : tableMoney(row.safe_transfer_amount)}
                              </strong>
                            </span>
                          </div>
                        </td>

                        <td
                          data-column="variance"
                          data-label="الفروق والمراجعة"
                          style={tdStyle}
                        >
                          <div style={stackStyle}>
                            <span
                              style={{
                                color:
                                  row.pending_variance_count > 0
                                    ? '#fbbf24'
                                    : '#94a3b8',
                                fontWeight: 900,
                              }}
                            >
                              {row.variance_count}
                              {row.pending_variance_count > 0
                                ? ` (${row.pending_variance_count} معلقة)`
                                : ''}
                            </span>

                            {Number(row.opening_difference || 0) !== 0 ? (
                              <span
                                style={{
                                  fontSize: '9px',
                                  fontWeight: 800,
                                  color:
                                    Number(row.opening_difference) < 0
                                      ? '#f87171'
                                      : '#fbbf24',
                                }}
                              >
                                افتتاح:{' '}
                                {Number(row.opening_difference) < 0
                                  ? `عجز ${tableMoney(
                                      Math.abs(Number(row.opening_difference)),
                                    )}`
                                  : `زيادة ${tableMoney(
                                      Number(row.opening_difference),
                                    )}`}
                              </span>
                            ) : null}

                            {row.closing_difference != null &&
                            Number(row.closing_difference) !== 0 ? (
                              <span
                                style={{
                                  fontSize: '9px',
                                  fontWeight: 800,
                                  color:
                                    Number(row.closing_difference) < 0
                                      ? '#f87171'
                                      : '#fbbf24',
                                }}
                              >
                                إغلاق:{' '}
                                {Number(row.closing_difference) < 0
                                  ? `عجز ${tableMoney(
                                      Math.abs(Number(row.closing_difference)),
                                    )}`
                                  : `زيادة ${tableMoney(
                                      Number(row.closing_difference),
                                    )}`}
                              </span>
                            ) : null}

                            {Number(row.opening_difference || 0) === 0 &&
                            (row.closing_difference == null ||
                              Number(row.closing_difference) === 0) ? (
                              <span style={secondaryTextStyle}>
                                لا يوجد فرق مالي
                              </span>
                            ) : null}
                          </div>
                        </td>

                        <td
                          data-column="actions"
                          data-label="إجراء"
                          style={tdStyle}
                        >
                          <button
                            type="button"
                            disabled={detailsLoading}
                            onClick={() => void openDetails(row.id)}
                            style={smallButtonStyle}
                          >
                            تفاصيل
                          </button>
                        </td>
                      </tr>
                    ))}

                  {!loading && rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={10}
                        style={{
                          ...tdStyle,
                          textAlign: 'center',
                          padding: '30px',
                          color: '#94a3b8',
                        }}
                      >
                        لا توجد شفتات مطابقة للفلتر
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            <PaginationBar
              page={page}
              totalItems={total}
              loading={loading}
              onPageChange={(nextPage) => {
                void loadHistory(nextPage);
              }}
            />
          </div>
        </details>
      </section>

      {details && (
        <ShiftDetailsModal details={details} onClose={() => setDetails(null)} />
      )}
    </>
  );
}

function ShiftDetailsModal({
  details,
  onClose,
}: {
  details: ShiftDetails;
  onClose: () => void;
}) {
  const shift = details.shift;

  const [printingCloseReceipt, setPrintingCloseReceipt] = useState(false);

  const [closeReceiptMessage, setCloseReceiptMessage] = useState('');

  const storedCloseReceipt = getStoredShiftCloseReceiptData(shift);
  const receiptCounts = useReceiptPrintCounts(
    storedCloseReceipt ? [{ kind: 'shift', id: Number(shift.id) }] : [],
  );
  const closeReceiptCount =
    receiptCounts['shift:' + shift.id]?.successful ?? '…';

  async function reprintCloseReceipt() {
    if (!storedCloseReceipt || printingCloseReceipt) {
      return;
    }

    setPrintingCloseReceipt(true);
    setCloseReceiptMessage('');

    try {
      const result = await printShiftCloseReceipt(
        storedCloseReceipt,
        'history',
      );

      if (result.canceled) {
        setCloseReceiptMessage('');
      } else if (result.ok) {
        setCloseReceiptMessage('تمت طباعة إيصال الإغلاق');
      } else {
        setCloseReceiptMessage(result.message || 'تعذر طباعة إيصال الإغلاق');
      }
    } catch {
      setCloseReceiptMessage('تعذر طباعة إيصال الإغلاق');
    } finally {
      setPrintingCloseReceipt(false);
    }
  }

  async function printReport() {
    try {
      const printSettings = await loadReceiptPrintSettings();

      const movementsHtml = details.movements
        .map(
          (movement) => `
            <tr>
              <td>
                ${escapeHtml(getMovementTypeLabel(movement.type))}
              </td>

              <td>
                ${movement.direction === 'in' ? 'داخل' : 'خارج'}
              </td>

              <td>
                ${money(movement.amount)}
              </td>

              <td>
                ${escapeHtml(getPaymentMethodLabel(movement.payment_method))}
              </td>

              <td>
                ${escapeHtml(movement.notes || '—')}
              </td>

              <td>
                ${escapeHtml(movement.created_by_name || '—')}
              </td>
            </tr>
          `,
        )
        .join('');

      const salesHtml = details.sales
        .map((sale) => {
          const remaining = Number(sale.remaining_amount || 0);

          const status = sale.cancelled_at
            ? 'ملغاة'
            : remaining > 0
              ? Number(sale.paid_amount || 0) > 0
                ? 'جزئي / آجل'
                : 'آجل'
              : 'مسددة';

          return `
            <div class="detail-row">
              <div class="detail-title">
                فاتورة #${sale.id}
                • ${escapeHtml(status)}
              </div>

              <div class="detail-meta">
                العميل:
                ${escapeHtml(sale.customer_name || 'عميل نقدي')}
              </div>

              <div class="detail-meta">
                الإجمالي ${money(sale.grand_total)}
                • الخصم ${money(sale.discount_total)}
              </div>

              <div class="detail-meta">
                المدفوع ${money(sale.paid_amount)}
                • الباقي ${money(sale.remaining_amount)}
              </div>

              <div class="detail-meta">
                ${escapeHtml(getPaymentMethodLabel(sale.payment_method))}
                • ${escapeHtml(sale.created_by_name || '—')}
                • ${escapeHtml(formatDate(sale.created_at))}
              </div>
            </div>
          `;
        })
        .join('');

      const timelineHtml = details.timeline
        .map(
          (item) => `
            <div class="detail-row">
              <div class="detail-title">
                ${escapeHtml(getActivityActionLabel(item.action))}
              </div>

              <div class="detail-meta">
                ${escapeHtml(getShiftTimelineSummary(item))}
              </div>

              <div class="detail-meta">
                بواسطة:
                ${escapeHtml(item.user_name || '—')}
                •
                ${escapeHtml(formatDate(item.created_at))}
              </div>

              ${
                item.approved_by_name
                  ? `
                    <div class="detail-meta">
                      موافقة المدير:
                      ${escapeHtml(item.approved_by_name)}
                    </div>
                  `
                  : ''
              }
            </div>
          `,
        )
        .join('');

      const html = `
      <!doctype html>

      <html lang="ar" dir="rtl">

      <head>
        <meta charset="UTF-8" />

        <title>
          تقرير الشفت #${shift.id}
        </title>

        <style>
          * {
            box-sizing: border-box;
          }

          body {
            margin: 0;
            padding: 10px;
            background: #fff;
            color: #111;
            font-family:
              Arial,
              Tahoma,
              sans-serif;

            font-size:
              ${printSettings.receipt_font_size_px}px;
          }

          .receipt {
            width: 280px;
            margin: 0 auto;
          }

          .title {
            text-align: center;

            font-size: 17px;
            font-weight: 900;

            padding: 7px 0;

            border-bottom:
              1px dashed #999;
          }

          .shift-number {
            text-align: center;

            margin-top: 6px;

            font-size: 11px;
            font-weight: 800;
          }

          .summary {
            display: grid;

            grid-template-columns:
              repeat(2, 1fr);

            gap: 6px;

            margin:
              10px 0 12px;
          }

          .card {
            border:
              1px solid #aaa;

            border-radius: 6px;

            padding: 6px 4px;

            text-align: center;

            min-width: 0;
          }

          .card-label {
            display: block;

            color: #555;

            font-size: 8.5px;

            margin-bottom: 4px;
          }

          .card-value {
            display: block;

            font-size: 10px;
            font-weight: 900;

            overflow-wrap: anywhere;
          }

          .section-title {
            margin:
              10px 0 5px;

            padding-top: 7px;

            border-top:
              1px dashed #999;

            text-align: center;

            font-size: 11px;
            font-weight: 900;
          }

          table {
            width: 100%;

            border-collapse:
              collapse;

            table-layout:
              fixed;

            font-size: 7.5px;
          }

          th,
          td {
            border-bottom:
              1px dotted #bbb;

            padding: 4px 2px;

            text-align: center;

            vertical-align: middle;

            overflow-wrap: anywhere;
          }

          th {
            border-top:
              1px solid #555;

            border-bottom:
              1px solid #555;

            font-size: 7.5px;
            font-weight: 900;
          }

          th:nth-child(1),
          td:nth-child(1) {
            width: 18%;
          }

          th:nth-child(2),
          td:nth-child(2) {
            width: 11%;
          }

          th:nth-child(3),
          td:nth-child(3) {
            width: 17%;
          }

          th:nth-child(4),
          td:nth-child(4) {
            width: 17%;
          }

          th:nth-child(5),
          td:nth-child(5) {
            width: 20%;
          }

          th:nth-child(6),
          td:nth-child(6) {
            width: 17%;
          }

          .detail-list {
            display: grid;
            gap: 5px;
          }

          .detail-row {
            border-bottom: 1px dotted #bbb;
            padding: 6px 2px;
          }

          .detail-title {
            font-size: 9px;
            font-weight: 900;
            margin-bottom: 3px;
          }

          .detail-meta {
            font-size: 8px;
            line-height: 1.6;
            overflow-wrap: anywhere;
          }

          @media print {
            body {
              margin: 0;

              padding:
                ${printSettings.receipt_padding_top_px}px
                ${printSettings.receipt_padding_right_px}px
                ${printSettings.receipt_padding_bottom_px}px
                ${printSettings.receipt_padding_left_px}px;

              background: #fff;
            }

            .receipt {
              width:
                ${printSettings.receipt_width_px}px;

              margin: 0 auto;
            }
          }
        </style>
      </head>

      <body>

        <div class="receipt">

          <div class="title">
            تقرير الشفت
          </div>

          <div class="shift-number">
            #${shift.id}
          </div>

          <div class="summary">

            <div class="card">
              <span class="card-label">
                الكاشير
              </span>

              <strong class="card-value">
                ${escapeHtml(shift.opened_by_name || '—')}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">
                رصيد الافتتاح
              </span>

              <strong class="card-value">
                ${money(shift.opening_counted_amount)}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">
                داخل الدرج
              </span>

              <strong class="card-value">
                ${money(details.preview.cash_in)}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">
                خارج الدرج
              </span>

              <strong class="card-value">
                ${money(details.preview.cash_out)}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">
                المتوقع
              </span>

              <strong class="card-value">
                ${money(details.preview.expected_closing_amount)}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">
                الجرد الفعلي
              </span>

              <strong class="card-value">
                ${
                  shift.closing_counted_amount == null
                    ? '—'
                    : money(shift.closing_counted_amount)
                }
              </strong>
            </div>

            <div class="card">
              <span class="card-label">
                المتروك للشفت التالي
              </span>

              <strong class="card-value">
                ${
                  shift.left_for_next_shift == null
                    ? '—'
                    : money(shift.left_for_next_shift)
                }
              </strong>
            </div>

            <div class="card">
              <span class="card-label">
                توريد الخزنة الآمنة
              </span>

              <strong class="card-value">
                ${
                  shift.safe_transfer_amount == null
                    ? '—'
                    : money(shift.safe_transfer_amount)
                }
              </strong>
            </div>

            <div class="card">
              <span class="card-label">عدد الفواتير</span>
              <strong class="card-value">
                ${details.sales_summary.invoices_count}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">مبيعات الفواتير</span>
              <strong class="card-value">
                ${money(details.sales_summary.invoice_sales)}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">الخصومات</span>
              <strong class="card-value">
                ${money(details.sales_summary.discounts_total)}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">المحصل</span>
              <strong class="card-value">
                ${money(details.sales_summary.paid_total)}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">الآجل / المتبقي</span>
              <strong class="card-value">
                ${money(details.sales_summary.remaining_total)}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">دفعات العملاء</span>
              <strong class="card-value">
                ${money(details.operations_summary.customer_payments_total)}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">المصروفات</span>
              <strong class="card-value">
                ${money(details.operations_summary.expenses_total)}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">المرتجعات</span>
              <strong class="card-value">
                ${money(details.operations_summary.returns_total)}
              </strong>
            </div>

            <div class="card">
              <span class="card-label">الاستبدالات</span>
              <strong class="card-value">
                ${details.operations_summary.exchanges_count}
              </strong>
            </div>

          </div>

          <div class="section-title">
            فواتير الشفت
          </div>

          <div class="detail-list">
            ${
              salesHtml ||
              `
                <div class="detail-row">
                  لا توجد فواتير مرتبطة بالشفت
                </div>
              `
            }
          </div>

          <div class="section-title">
            سجل أحداث الشفت
          </div>

          <div class="detail-list">
            ${
              timelineHtml ||
              `
                <div class="detail-row">
                  لا توجد أحداث مسجلة
                </div>
              `
            }
          </div>

          <div class="section-title">
            حركات الشفت
          </div>

          <table>

            <thead>
              <tr>
                <th>النوع</th>
                <th>اتجاه</th>
                <th>المبلغ</th>
                <th>الحساب</th>
                <th>ملاحظات</th>
                <th>المستخدم</th>
              </tr>
            </thead>

            <tbody>
              ${
                movementsHtml ||
                `
                  <tr>
                    <td
                      colspan="6"
                      style="
                        text-align:center;
                        padding:12px;
                      "
                    >
                      لا توجد حركات
                    </td>
                  </tr>
                `
              }
            </tbody>

          </table>

        </div>

      </body>

      </html>
    `;

      const printed = await openReceiptPrintWindow(html);

      if (!printed) {
        console.error('Failed to print shift report');
      }
    } catch (error) {
      console.error('Failed to print shift report:', error);
    }
  }

  return (
    <div
      className="theme-modal-overlay shift-details-overlay"
      style={modalOverlayStyle}
    >
      <div
        className="theme-modal-card shift-details-dialog"
        style={{
          ...modalCardStyle,
          width: '1050px',
          maxHeight: '90vh',
          overflow: 'auto',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
            marginBottom: '16px',
          }}
        >
          <div>
            <h3
              style={{
                margin: '0 0 5px',
              }}
            >
              تفاصيل الشفت #{shift.id}
            </h3>

            <div
              style={{
                color: '#94a3b8',
              }}
            >
              {shift.opened_by_name || '—'}

              {' • '}

              {formatDate(shift.opened_at)}
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            {storedCloseReceipt && (
              <>
                <button
                  type="button"
                  onClick={() => void reprintCloseReceipt()}
                  disabled={printingCloseReceipt}
                  style={secondaryButtonStyle}
                >
                  {printingCloseReceipt
                    ? 'جاري الطباعة...'
                    : `طباعة إيصال الإغلاق (${closeReceiptCount})`}
                </button>
                <button
                  type="button"
                  disabled={printingCloseReceipt}
                  onClick={() =>
                    void showReceiptPrintHistory({
                      kind: 'shift',
                      id: Number(shift.id),
                    }).catch(() =>
                      setCloseReceiptMessage('تعذر فتح سجل الطباعة'),
                    )
                  }
                  style={secondaryButtonStyle}
                >
                  سجل الطباعة
                </button>
              </>
            )}

            <button
              type="button"
              disabled={printingCloseReceipt}
              onClick={() => void printReport()}
              style={primaryButtonStyle}
            >
              طباعة التقرير
            </button>

            <button
              type="button"
              onClick={onClose}
              style={secondaryButtonStyle}
            >
              إغلاق
            </button>
          </div>
        </div>

        {closeReceiptMessage && (
          <div
            role="status"
            style={{
              marginBottom: '12px',
              fontWeight: 700,
              overflowWrap: 'anywhere',
            }}
          >
            {closeReceiptMessage}
          </div>
        )}

        <div
          className="shift-details-summary-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
            gap: '10px',
            marginBottom: '18px',
          }}
        >
          <InfoCard
            title="الفواتير الفعالة"
            value={String(details.sales_summary.active_invoices_count)}
          />

          <InfoCard
            title="الفواتير الملغاة"
            value={String(details.sales_summary.cancelled_invoices_count)}
          />

          <InfoCard
            title="مبيعات الفواتير"
            value={money(details.sales_summary.invoice_sales)}
          />

          <InfoCard
            title="صافي المبيعات"
            value={money(details.sales_summary.net_sales)}
          />

          <InfoCard
            title="إجمالي الخصومات"
            value={money(details.sales_summary.discounts_total)}
          />

          <InfoCard
            title="المحصل من الفواتير"
            value={money(details.sales_summary.paid_total)}
          />

          <InfoCard
            title="البيع الآجل / المتبقي"
            value={money(details.sales_summary.remaining_total)}
          />

          <InfoCard
            title="رصيد الافتتاح"
            value={money(shift.opening_counted_amount)}
          />
          <InfoCard
            title="يوم العمل"
            value={formatCalendarDate(shift.business_date)}
          />

          <InfoCard
            title="وقت الفتح الفعلي"
            value={formatDate(shift.opened_at)}
          />

          <InfoCard
            title="وقت الإغلاق الفعلي"
            value={
              shift.closed_at ? formatDate(shift.closed_at) : 'لم يغلق بعد'
            }
          />

          <InfoCard title="داخل الدرج" value={money(details.preview.cash_in)} />

          <InfoCard
            title="خارج الدرج"
            value={money(details.preview.cash_out)}
          />

          <InfoCard
            title="الإغلاق المتوقع"
            value={money(details.preview.expected_closing_amount)}
          />

          <InfoCard
            title="الجرد الفعلي"
            value={
              shift.closing_counted_amount == null
                ? '—'
                : money(shift.closing_counted_amount)
            }
          />

          <InfoCard
            title="فرق الإغلاق"
            value={
              shift.closing_difference == null
                ? '—'
                : money(shift.closing_difference)
            }
          />

          <InfoCard
            title="المتبقي للشفت التالي"
            value={
              shift.left_for_next_shift == null
                ? '—'
                : money(shift.left_for_next_shift)
            }
          />

          <InfoCard
            title="توريد الخزنة الآمنة"
            value={
              shift.safe_transfer_amount == null
                ? '—'
                : money(shift.safe_transfer_amount)
            }
          />
        </div>

        <h4
          style={{
            margin: '4px 0 10px',
          }}
        >
          ملخص عمليات الشفت
        </h4>

        <div
          className="shift-details-summary-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
            gap: '10px',
            marginBottom: '20px',
          }}
        >
          <InfoCard
            title="دفعات العملاء"
            value={`${money(
              details.operations_summary.customer_payments_total,
            )} • ${details.operations_summary.customer_payments_count} عملية`}
          />

          <InfoCard
            title="المصروفات"
            value={`${money(
              details.operations_summary.expenses_total,
            )} • ${details.operations_summary.expenses_count} عملية`}
          />

          <InfoCard
            title="مرتجعات البيع"
            value={`${money(
              details.operations_summary.returns_total,
            )} • ${details.operations_summary.returns_count} عملية`}
          />

          <InfoCard
            title="رد نقدي للمرتجعات"
            value={money(details.operations_summary.returns_cash_refund)}
          />

          <InfoCard
            title="خفض مديونية بالمرتجعات"
            value={money(details.operations_summary.returns_debt_reduction)}
          />

          <InfoCard
            title="عمليات الاستبدال"
            value={`${details.operations_summary.exchanges_count} عملية`}
          />

          <InfoCard
            title="تحصيل فرق استبدال"
            value={money(details.operations_summary.exchange_cash_collection)}
          />

          <InfoCard
            title="رد فرق استبدال"
            value={money(details.operations_summary.exchange_cash_refund)}
          />

          <InfoCard
            title="خفض مديونية بالاستبدال"
            value={money(details.operations_summary.exchange_debt_reduction)}
          />

          <InfoCard
            title="صافي فرق الاستبدالات"
            value={money(details.operations_summary.exchange_difference)}
          />

          <InfoCard
            title="دفعات عملاء ملغاة"
            value={`${details.operations_summary.cancelled_customer_payments_count} عملية`}
          />

          <InfoCard
            title="مصروفات ملغاة"
            value={`${details.operations_summary.cancelled_expenses_count} عملية`}
          />

          <InfoCard
            title="مرتجعات ملغاة"
            value={`${details.operations_summary.cancelled_returns_count} عملية`}
          />

          <InfoCard
            title="استبدالات ملغاة"
            value={`${details.operations_summary.cancelled_exchanges_count} عملية`}
          />
        </div>

        {shift.close_reason?.trim() && (
          <div
            style={{
              marginBottom: '18px',
              padding: '12px 14px',
              borderRadius: '12px',
              background: 'rgba(245,158,11,0.08)',
              border: '1px solid rgba(245,158,11,0.24)',
              display: 'grid',
              gap: '6px',
            }}
          >
            <span
              style={{
                color: '#fbbf24',
                fontSize: '12px',
                fontWeight: 900,
              }}
            >
              سبب إغلاق الشفت
            </span>

            <div
              style={{
                color: '#e2e8f0',
                lineHeight: 1.7,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {shift.close_reason}
            </div>
          </div>
        )}

        <h4>فواتير الشفت</h4>

        <div
          className="shift-sales-table-wrap"
          style={{
            overflow: 'auto',
            marginBottom: '18px',
          }}
        >
          <table
            className="shift-responsive-table shift-sales-table"
            style={{
              width: '100%',
              minWidth: 0,
              borderCollapse: 'collapse',
            }}
          >
            <thead>
              <tr>
                <th data-column="invoice" style={thStyle}>
                  الفاتورة
                </th>
                <th data-column="customer" style={thStyle}>
                  العميل
                </th>
                <th data-column="total" style={thStyle}>
                  الإجمالي
                </th>
                <th data-column="discount" style={thStyle}>
                  الخصم
                </th>
                <th data-column="paid" style={thStyle}>
                  المدفوع
                </th>
                <th data-column="remaining" style={thStyle}>
                  الباقي
                </th>
                <th data-column="status" style={thStyle}>
                  الحالة
                </th>
                <th data-column="method" style={thStyle}>
                  طريقة الدفع
                </th>
                <th data-column="user" style={thStyle}>
                  المستخدم
                </th>
                <th data-column="time" style={thStyle}>
                  الوقت
                </th>
              </tr>
            </thead>

            <tbody>
              {details.sales.map((sale) => {
                const remaining = Number(sale.remaining_amount || 0);

                const statusLabel = sale.cancelled_at
                  ? 'ملغاة'
                  : remaining > 0
                    ? Number(sale.paid_amount || 0) > 0
                      ? 'جزئي / آجل'
                      : 'آجل'
                    : 'مسددة';

                return (
                  <tr
                    key={sale.id}
                    style={{
                      opacity: sale.cancelled_at ? 0.6 : 1,
                    }}
                  >
                    <td
                      data-column="invoice"
                      data-label="الفاتورة"
                      style={tdStyle}
                    >
                      <strong>#{sale.id}</strong>
                    </td>

                    <td
                      data-column="customer"
                      data-label="العميل"
                      style={tdStyle}
                    >
                      {sale.customer_name || 'عميل نقدي'}
                    </td>

                    <td
                      data-column="total"
                      data-label="الإجمالي"
                      style={tdStyle}
                    >
                      {money(sale.grand_total)}
                    </td>

                    <td
                      data-column="discount"
                      data-label="الخصم"
                      style={tdStyle}
                    >
                      {money(sale.discount_total)}
                    </td>

                    <td data-column="paid" data-label="المدفوع" style={tdStyle}>
                      {money(sale.paid_amount)}
                    </td>

                    <td
                      data-column="remaining"
                      data-label="الباقي"
                      style={tdStyle}
                    >
                      <strong
                        style={{
                          color: remaining > 0 ? '#fbbf24' : '#86efac',
                        }}
                      >
                        {money(remaining)}
                      </strong>
                    </td>

                    <td
                      data-column="status"
                      data-label="الحالة"
                      style={tdStyle}
                    >
                      <strong
                        style={{
                          color: sale.cancelled_at
                            ? '#f87171'
                            : remaining > 0
                              ? '#fbbf24'
                              : '#86efac',
                        }}
                      >
                        {statusLabel}
                      </strong>
                    </td>

                    <td
                      data-column="method"
                      data-label="طريقة الدفع"
                      style={tdStyle}
                    >
                      {getPaymentMethodLabel(sale.payment_method)}
                    </td>

                    <td
                      data-column="user"
                      data-label="المستخدم"
                      style={tdStyle}
                    >
                      {sale.created_by_name || '—'}
                    </td>

                    <td data-column="time" data-label="الوقت" style={tdStyle}>
                      {formatDate(sale.created_at)}
                    </td>
                  </tr>
                );
              })}

              {details.sales.length === 0 && (
                <tr>
                  <td
                    colSpan={10}
                    style={{
                      ...tdStyle,
                      textAlign: 'center',
                      padding: '24px',
                      color: '#94a3b8',
                    }}
                  >
                    لا توجد فواتير مرتبطة بهذا الشفت
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <h4>سجل أحداث الشفت</h4>

        <div
          className="shift-timeline-table-wrap"
          style={{
            overflow: 'auto',
            marginBottom: '20px',
          }}
        >
          <table
            className="shift-responsive-table shift-timeline-table"
            style={{
              width: '100%',
              minWidth: 0,
              borderCollapse: 'collapse',
            }}
          >
            <thead>
              <tr>
                <th data-column="time" style={thStyle}>
                  الوقت
                </th>
                <th data-column="operation" style={thStyle}>
                  العملية
                </th>
                <th data-column="details" style={thStyle}>
                  التفاصيل
                </th>
                <th data-column="user" style={thStyle}>
                  المستخدم
                </th>
                <th data-column="approval" style={thStyle}>
                  موافقة المدير
                </th>
              </tr>
            </thead>

            <tbody>
              {details.timeline.map((item) => (
                <tr key={item.id}>
                  <td data-column="time" data-label="الوقت" style={tdStyle}>
                    {formatDate(item.created_at)}
                  </td>

                  <td
                    data-column="operation"
                    data-label="العملية"
                    style={tdStyle}
                  >
                    <strong>{getActivityActionLabel(item.action)}</strong>
                  </td>

                  <td
                    data-column="details"
                    data-label="التفاصيل"
                    style={{
                      ...tdStyle,
                      minWidth: 0,
                      lineHeight: 1.8,
                    }}
                  >
                    {getShiftTimelineSummary(item)}
                  </td>

                  <td data-column="user" data-label="المستخدم" style={tdStyle}>
                    {item.user_name || '—'}
                  </td>

                  <td
                    data-column="approval"
                    data-label="موافقة المدير"
                    style={tdStyle}
                  >
                    {item.approved_by_name || '—'}
                  </td>
                </tr>
              ))}

              {details.timeline.length === 0 && (
                <tr>
                  <td
                    colSpan={5}
                    style={{
                      ...tdStyle,
                      textAlign: 'center',
                      padding: '24px',
                      color: '#94a3b8',
                    }}
                  >
                    لا توجد أحداث مسجلة لهذا الشفت
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <h4>حركات الشفت</h4>

        <div
          className="shift-movements-table-wrap"
          style={{
            overflow: 'auto',
          }}
        >
          <table
            className="shift-responsive-table shift-movements-table"
            style={{
              width: '100%',
              minWidth: 0,
              borderCollapse: 'collapse',
            }}
          >
            <thead>
              <tr>
                <th data-column="type" style={thStyle}>
                  النوع
                </th>

                <th data-column="direction" style={thStyle}>
                  الاتجاه
                </th>

                <th data-column="amount" style={thStyle}>
                  المبلغ
                </th>

                <th data-column="account" style={thStyle}>
                  الحساب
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
              </tr>
            </thead>

            <tbody>
              {details.movements.map((movement) => (
                <tr key={movement.id}>
                  <td data-column="type" data-label="النوع" style={tdStyle}>
                    {getMovementTypeLabel(movement.type)}
                  </td>

                  <td
                    data-column="direction"
                    data-label="الاتجاه"
                    style={tdStyle}
                  >
                    {movement.direction === 'in' ? 'داخل' : 'خارج'}
                  </td>

                  <td data-column="amount" data-label="المبلغ" style={tdStyle}>
                    {money(movement.amount)}
                  </td>

                  <td data-column="account" data-label="الحساب" style={tdStyle}>
                    {getPaymentMethodLabel(movement.payment_method)}
                  </td>

                  <td data-column="user" data-label="المستخدم" style={tdStyle}>
                    {movement.created_by_name || '—'}
                  </td>

                  <td data-column="date" data-label="التاريخ" style={tdStyle}>
                    {formatDate(movement.created_at)}
                  </td>

                  <td data-column="notes" data-label="ملاحظات" style={tdStyle}>
                    {movement.notes || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {details.variances.length > 0 ? (
          <>
            <h4>فروق الشفت</h4>

            <div
              style={{
                display: 'grid',
                gap: '8px',
              }}
            >
              {details.variances.map((variance) => (
                <div
                  key={variance.id}
                  style={{
                    padding: '12px',
                    borderRadius: '12px',
                    background: 'rgba(255,255,255,0.04)',
                  }}
                >
                  {getCashShiftVarianceStageLabel(variance.stage)}

                  {' — '}

                  {getCashShiftVarianceKindLabel(variance.kind)}

                  {' — '}

                  {money(variance.amount)}

                  {' — '}

                  {getCashShiftVarianceStatusLabel(variance.status)}

                  {variance.resolution_notes
                    ? ` — ${variance.resolution_notes}`
                    : ''}
                </div>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

function getShiftTimelineSummary(item: ShiftDetails['timeline'][number]) {
  const details = item.details || {};

  const reference = item.entity_id == null ? '—' : `#${item.entity_id}`;

  switch (item.action) {
    case 'sale_created': {
      const total = Number(details.grand_total || 0);

      const paid = Number(details.paid || 0);

      const remaining = Math.max(0, total - paid);

      const paymentState =
        remaining <= 0 ? 'مسددة' : paid > 0 ? 'جزئي / آجل' : 'آجل بالكامل';

      return (
        `فاتورة ${reference}` +
        ` • الإجمالي ${money(total)}` +
        ` • المدفوع ${money(paid)}` +
        ` • الباقي ${money(remaining)}` +
        ` • ${paymentState}` +
        (details.payment_method
          ? ` • ${getPaymentMethodLabel(details.payment_method)}`
          : '')
      );
    }

    case 'sale_updated': {
      const before = details.before?.sale || {};

      const after = details.after?.sale || {};

      return (
        `فاتورة ${reference}` +
        ` • السبب: ${details.reason || '—'}` +
        ` • الإجمالي ${money(before.grand_total || 0)} ← ${money(
          after.grand_total || 0,
        )}` +
        ` • المدفوع ${money(before.paid || 0)} ← ${money(after.paid || 0)}` +
        ` • الباقي ${money(before.remaining_amount || 0)} ← ${money(
          after.remaining_amount || 0,
        )}`
      );
    }

    case 'sale_cancelled':
      return (
        `إلغاء فاتورة ${reference}` +
        ` • السبب: ${details.reason || '—'}` +
        ` • المبلغ المردود ${money(details.refunded_amount || 0)}` +
        ` • المديونية الملغاة ${money(details.removed_debt || 0)}`
      );

    case 'customer_payment_created':
      return (
        `دفعة عميل ${reference}` +
        ` • ${money(details.amount || 0)}` +
        (details.payment_method
          ? ` • ${getPaymentMethodLabel(details.payment_method)}`
          : '') +
        (Array.isArray(details.allocations)
          ? ` • موزعة على ${details.allocations.length} فاتورة`
          : '')
      );

    case 'customer_payment_updated':
      return (
        `تعديل دفعة عميل ${reference}` +
        ` • ${money(details.old_amount || 0)} ← ${money(
          details.new_amount || 0,
        )}` +
        (details.payment_method
          ? ` • ${getPaymentMethodLabel(details.payment_method)}`
          : '')
      );

    case 'customer_payment_cancelled':
      return (
        `إلغاء دفعة عميل ${reference}` +
        ` • ${money(details.amount || 0)}` +
        ` • السبب: ${details.reason || '—'}`
      );

    case 'expense_created':
      return (
        `${details.title || `مصروف ${reference}`}` +
        ` • ${money(details.amount || 0)}` +
        (details.payment_method
          ? ` • ${getPaymentMethodLabel(details.payment_method)}`
          : '') +
        (details.category ? ` • ${details.category}` : '')
      );

    case 'expense_updated':
      return (
        `تعديل مصروف ${reference}` +
        ` • ${details.before?.title || '—'}` +
        ` • ${money(details.before?.amount || 0)} ← ${money(
          details.after?.amount || 0,
        )}`
      );

    case 'expense_cancelled':
      return (
        `إلغاء مصروف ${reference}` +
        ` • ${details.title || '—'}` +
        ` • ${money(details.amount || 0)}` +
        ` • السبب: ${details.reason || '—'}`
      );

    case 'sale_return_created':
      return (
        `${details.return_code || `مرتجع ${reference}`}` +
        ` • فاتورة #${details.original_sale_id || '—'}` +
        ` • قيمة مردودة ${money(details.refund_amount || 0)}` +
        ` • السبب: ${details.reason || '—'}`
      );

    case 'sale_exchange_created':
      return (
        `${details.exchange_code || `استبدال ${reference}`}` +
        ` • فاتورة #${details.original_sale_id || '—'}` +
        ` • فرق الفاتورة ${money(details.difference_amount || 0)}` +
        ` • تحصيل ${money(details.amount_to_collect || 0)}` +
        ` • رد ${money(details.amount_to_refund || 0)}` +
        ` • تخفيض مديونية ${money(details.debt_reduction_amount || 0)}`
      );

    case 'cash_in':
    case 'cash_out':
      return (
        `${details.direction === 'out' ? 'خروج' : 'دخول'} ` +
        `${money(details.amount || 0)}` +
        (details.payment_method
          ? ` • ${getPaymentMethodLabel(details.payment_method)}`
          : '') +
        (details.notes ? ` • ${details.notes}` : '')
      );

    default:
      return formatActivityDetails(JSON.stringify(details));
  }
}

function getMovementTypeLabel(type: string) {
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

    case 'purchase_return':
      return 'مرتجع شراء';

    case 'expense':
      return 'مصروف';

    case 'liability_payment':
      return 'دفعة التزام';

    case 'deposit':
      return 'إيداع';

    case 'withdraw':
      return 'سحب';

    case 'transfer':
      return 'تحويل';

    case 'shift_adjustment':
      return 'تسوية شفت';

    default:
      return type;
  }
}

function money(value: unknown) {
  return formatMoney(value);
}

function tableMoney(value?: number | null) {
  return String(roundFinancial(value));
}

function escapeHtml(value: string) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label
      style={{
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
        {label}
      </span>

      {children}
    </label>
  );
}

function InfoCard({ title, value }: { title: string; value: string }) {
  return (
    <div
      className="shift-detail-metric"
      style={{
        padding: '12px',
        borderRadius: '12px',
        background: 'rgba(255,255,255,0.04)',
        display: 'grid',
        gap: '5px',
      }}
    >
      <span
        style={{
          color: '#94a3b8',
          fontSize: '11px',
          fontWeight: 800,
        }}
      >
        {title}
      </span>

      <strong>{value}</strong>
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  minWidth: '150px',
  height: '38px',
  borderRadius: '10px',
  border: '1px solid rgba(255,255,255,0.10)',
  background: 'rgba(255,255,255,0.05)',
  color: '#fff',
  padding: '0 10px',
};

const primaryButtonStyle: React.CSSProperties = {
  minHeight: '38px',
  border: 'none',
  borderRadius: '10px',
  background: 'linear-gradient(135deg, #2563eb, #7c3aed)',
  color: '#fff',
  fontWeight: 900,
  padding: '0 14px',
  cursor: 'pointer',
};

const secondaryButtonStyle: React.CSSProperties = {
  minHeight: '38px',
  borderRadius: '10px',
  border: '1px solid rgba(255,255,255,0.12)',
  background: 'rgba(255,255,255,0.06)',
  color: '#fff',
  fontWeight: 900,
  padding: '0 14px',
  cursor: 'pointer',
};

const smallButtonStyle: React.CSSProperties = {
  ...primaryButtonStyle,
  minHeight: '28px',
  padding: '0 7px',
  fontSize: '10px',
};

const thStyle: React.CSSProperties = {
  padding: '9px 5px',
  color: '#cbd5e1',
  fontWeight: 900,
  fontSize: '11px',
  lineHeight: 1.2,
  textAlign: 'center',
  verticalAlign: 'middle',
};

const tdStyle: React.CSSProperties = {
  padding: '9px 5px',
  color: '#e5e7eb',
  fontSize: '11px',
  lineHeight: 1.3,
  textAlign: 'center',
  verticalAlign: 'middle',
  overflow: 'hidden',
};

const stackStyle: React.CSSProperties = {
  display: 'grid',
  gap: '3px',
  alignItems: 'center',
  justifyItems: 'center',
};

const labelStyle: React.CSSProperties = {
  color: '#94a3b8',
  fontSize: '9px',
  fontWeight: 700,
};

const secondaryTextStyle: React.CSSProperties = {
  color: '#94a3b8',
  fontSize: '9px',
  fontWeight: 700,
};

const modalOverlayStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 1000000,
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
  padding: '20px',
  background: 'rgba(2,6,23,0.84)',
};

const modalCardStyle: React.CSSProperties = {
  maxWidth: '100%',
  padding: '18px',
  borderRadius: '20px',
  background: 'var(--bg-soft)',
  border: '1px solid var(--border)',
  color: 'var(--text)',
  direction: 'rtl',
  boxShadow: '0 30px 100px rgba(0,0,0,0.75)',
};
