import { usePaymentMethodSettings } from '../../utils/use-payment-method-settings';
import { useEffect, useState } from 'react';
import {
  getStoreDateKey,
  getCalendarMonthRange,
} from '../../../shared/business-time';
import { formatCalendarDate } from '../../utils/store-time-display';
import { useCatalogVersion } from '../../utils/use-catalog-version';

import { getPaymentMethodLabel } from '../../utils/payment-method';
import { buildReportsCsv, buildReportsPdfHtml } from './report-export';
import {
  formatPreciseMoney,
  formatSignedPreciseMoney,
} from '../../../shared/money';

import PaginationBar from '../../components/PaginationBar';

type ReportsData = {
  summary: {
    sales_count: number;
    returns_count: number;
    gross_sales: number;
    total_returns: number;
    loyalty_discounts: number;
    exchange_discounts: number;
    net_sales: number;
    gross_profit_before_discounts: number;
    net_profit_after_discounts: number;
    total_expenses: number;
    total_liability_payments: number;
    total_purchase_invoices: number;
    total_purchase_exact_amount: number;
    purchase_rounding_increase: number;
    purchase_rounding_decrease: number;
    purchase_rounding_net: number;
    purchase_return_cost_adjustment: number;
    inventory_reversal_cost_adjustment: number;
    total_manual_deposits: number;
    total_manual_withdrawals: number;
    final_net_profit: number;
    normal_discounts: number;
    promotion_discounts: number;
    total_discounts: number;
    exchange_count: number;
    exchange_adjustment: number;
    exchange_cash_collection: number;
    exchange_cash_refund: number;
    exchange_debt_reduction: number;
    exchange_discount_adjustment: number;
    approved_closing_surplus: number;
    approved_closing_shortage: number;
    approved_opening_surplus: number;
    approved_opening_shortage: number;
    product_discounts: number;
  };
  cashAccounts: Array<{
    payment_method: string;
    label: string;
    total_in: number;
    total_out: number;
    balance: number;
  }>;
  cashAccountsTotalBalance: number;
  topProducts: any[];
  dailySales: any[];
  paymentMethods: any[];
  cashierSales: Array<{
    user_id: number | null;

    cashier_name: string;

    sales_count: number;
    sales_total: number;

    returns_count: number;
    returns_total: number;

    exchange_count: number;

    exchange_adjustment: number;

    net_sales: number;
  }>;
  salespersonSales: Array<{
    salesperson_id: number | null;

    salesperson_name: string;

    sales_count: number;
    sales_total: number;

    returns_count: number;
    returns_total: number;

    exchange_count: number;
    exchange_adjustment: number;

    net_sales: number;
  }>;
  lowStock: any[];
  topCustomers: any[];
};

const emptyReports: ReportsData = {
  summary: {
    sales_count: 0,
    returns_count: 0,
    gross_sales: 0,
    total_returns: 0,
    loyalty_discounts: 0,
    exchange_discounts: 0,
    net_sales: 0,
    gross_profit_before_discounts: 0,
    net_profit_after_discounts: 0,
    total_expenses: 0,
    total_liability_payments: 0,
    total_purchase_invoices: 0,
    total_purchase_exact_amount: 0,
    purchase_rounding_increase: 0,
    purchase_rounding_decrease: 0,
    purchase_rounding_net: 0,
    purchase_return_cost_adjustment: 0,
    inventory_reversal_cost_adjustment: 0,
    total_manual_deposits: 0,
    total_manual_withdrawals: 0,
    final_net_profit: 0,
    normal_discounts: 0,
    promotion_discounts: 0,
    total_discounts: 0,
    exchange_count: 0,
    exchange_adjustment: 0,
    exchange_cash_collection: 0,
    exchange_cash_refund: 0,
    exchange_debt_reduction: 0,
    exchange_discount_adjustment: 0,
    approved_closing_surplus: 0,
    approved_closing_shortage: 0,
    approved_opening_surplus: 0,
    approved_opening_shortage: 0,
    product_discounts: 0,
  },
  cashAccounts: [],
  cashAccountsTotalBalance: 0,
  topProducts: [],
  dailySales: [],
  paymentMethods: [],
  cashierSales: [],
  salespersonSales: [],
  lowStock: [],
  topCustomers: [],
};

function getMonthRange(value: string) {
  return getCalendarMonthRange(value);
}

function formatMonthLabel(value: string) {
  const range = getCalendarMonthRange(value);

  if (!range) return '';

  return new Intl.DateTimeFormat('ar-EG', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  }).format(new Date(range.from + 'T00:00:00Z'));
}

export default function ReportsPage() {
  usePaymentMethodSettings();

  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [monthFilter, setMonthFilter] = useState('');
  const [data, setData] = useState<ReportsData>(emptyReports);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [exporting, setExporting] = useState<'pdf' | 'csv' | null>(null);

  const [messageType, setMessageType] = useState<'success' | 'error'>('error');

  function showMessage(
    type: 'success' | 'error',

    text: string,

    duration = 3200,
  ) {
    setMessageType(type);

    setMessage(text);

    window.setTimeout(
      () => {
        setMessage('');
      },

      duration,
    );
  }

  function getPeriodLabel() {
    if (monthFilter) {
      return formatMonthLabel(monthFilter);
    }

    if (dateFrom && dateTo) {
      return `${dateFrom} إلى ${dateTo}`;
    }

    if (dateFrom) {
      return `من ${dateFrom}`;
    }

    if (dateTo) {
      return `حتى ${dateTo}`;
    }

    return 'كل الفترات';
  }

  function getExportFileSuffix() {
    if (monthFilter) {
      return monthFilter;
    }

    if (dateFrom || dateTo) {
      return `${dateFrom || 'start'}_${dateTo || 'end'}`;
    }

    return getStoreDateKey();
  }

  async function exportPdf() {
    if (exporting) {
      return;
    }

    setExporting('pdf');

    try {
      const html = buildReportsPdfHtml(
        data,

        'حسب يوم العمل: ' + getPeriodLabel(),
      );

      const result = await window.api.saveReportPdfFromHtml({
        html,

        defaultFileName: `erp-report-${getExportFileSuffix()}.pdf`,

        landscape: true,
      });

      if (result?.canceled) {
        return;
      }

      showMessage(
        'success',

        'تم حفظ تقرير PDF بنجاح',
      );
    } catch (error) {
      console.error('Failed to export report PDF:', error);

      showMessage(
        'error',

        error instanceof Error && error.message
          ? error.message
          : 'تعذر تصدير تقرير PDF',

        4500,
      );
    } finally {
      setExporting(null);
    }
  }

  async function exportCsv() {
    if (exporting) {
      return;
    }

    setExporting('csv');

    try {
      const text = buildReportsCsv(
        data,

        'حسب يوم العمل: ' + getPeriodLabel(),
      );

      const result = await window.api.saveReportCsvText({
        text,

        defaultFileName: `erp-report-${getExportFileSuffix()}.csv`,
      });

      if (result?.canceled) {
        return;
      }

      showMessage(
        'success',

        'تم حفظ تقرير CSV بنجاح',
      );
    } catch (error) {
      console.error('Failed to export report CSV:', error);

      showMessage(
        'error',

        error instanceof Error && error.message
          ? error.message
          : 'تعذر تصدير تقرير CSV',

        4500,
      );
    } finally {
      setExporting(null);
    }
  }

  async function loadReports() {
    setLoading(true);

    try {
      const result = await window.api.getReportsSummary({
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
      });

      setData(result);
    } catch (error) {
      console.error('Failed to load reports:', error);
      showMessage(
        'error',

        'حدث خطأ أثناء تحميل التقارير',

        4500,
      );
      setData(emptyReports);
    } finally {
      setLoading(false);
    }
  }

  const catalogVersion = useCatalogVersion();

  useEffect(() => {
    void loadReports();
  }, [dateFrom, dateTo, catalogVersion]);

  const hasReportFilters =
    Boolean(monthFilter) || Boolean(dateFrom) || Boolean(dateTo);

  return (
    <div
      className="reports-responsive-page"
      style={{
        display: 'grid',
        gap: '12px',
        height: '100%',
        minHeight: 0,
        overflow: 'hidden',
        gridTemplateRows: 'auto auto minmax(0, 1fr)',
      }}
    >
      <style>
        {`
          .reports-body-scroll {
            scrollbar-width: none;
            -ms-overflow-style: none;
          }

          .reports-body-scroll::-webkit-scrollbar {
            width: 0;
            height: 0;
            display: none;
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
            zIndex: 2147483647,
            padding: '12px 18px',
            borderRadius: '14px',
            background:
              messageType === 'success'
                ? 'rgba(16,185,129,0.96)'
                : 'rgba(239,68,68,0.95)',
            color: '#fff',
            fontWeight: 800,
            boxShadow: '0 18px 40px rgba(0,0,0,0.35)',
            pointerEvents: 'none',
          }}
        >
          {message}
        </div>
      )}

      <div className="glass-card reports-header-card" style={cardStyle}>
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
            <h2 style={{ margin: '0 0 6px' }}>التقارير</h2>
            <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
              ملخص الحسابات والأرباح حسب يوم العمل المحاسبي. أرصدة الحسابات
              الحالية لا تتغير بتغيير الفترة.
            </p>
          </div>

          <div
            className="reports-filter-actions"
            style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}
          >
            <input
              type="month"
              value={monthFilter}
              onChange={(e) => {
                const value = e.target.value;

                setMonthFilter(value);

                if (!value) {
                  setDateFrom('');
                  setDateTo('');
                  return;
                }

                const range = getMonthRange(value);

                if (!range) {
                  return;
                }

                setDateFrom(range.from);
                setDateTo(range.to);
              }}
              title="اختيار شهر كامل"
              style={inputStyle}
            />

            <button
              type="button"
              onClick={() => void exportPdf()}
              disabled={loading || exporting !== null}
              style={{
                border: 'none',

                borderRadius: '10px',

                padding: '9px 14px',

                background: 'linear-gradient(135deg, #dc2626, #b91c1c)',

                color: '#fff',

                fontWeight: 900,

                cursor:
                  loading || exporting !== null ? 'not-allowed' : 'pointer',

                opacity: loading || exporting !== null ? 0.55 : 1,
              }}
            >
              {exporting === 'pdf' ? 'جاري إنشاء PDF...' : 'تصدير PDF'}
            </button>

            <button
              type="button"
              onClick={() => void exportCsv()}
              disabled={loading || exporting !== null}
              style={{
                border: 'none',

                borderRadius: '10px',

                padding: '9px 14px',

                background: 'linear-gradient(135deg, #059669, #047857)',

                color: '#fff',

                fontWeight: 900,

                cursor:
                  loading || exporting !== null ? 'not-allowed' : 'pointer',

                opacity: loading || exporting !== null ? 0.55 : 1,
              }}
            >
              {exporting === 'csv' ? 'جاري إنشاء CSV...' : 'تصدير CSV'}
            </button>

            <div className="execution-date-range reports-accounting-range">
              <label className="execution-date-field">
                <span>من يوم عمل</span>
                <input
                  type="date"
                  aria-label="من يوم عمل"
                  max={dateTo || undefined}
                  value={dateFrom}
                  onChange={(e) => {
                    setMonthFilter('');

                    setDateFrom(e.target.value);
                  }}
                  style={inputStyle}
                />
              </label>

              <label className="execution-date-field">
                <span>إلى يوم عمل</span>
                <input
                  type="date"
                  aria-label="إلى يوم عمل"
                  min={dateFrom || undefined}
                  value={dateTo}
                  onChange={(e) => {
                    setMonthFilter('');

                    setDateTo(e.target.value);
                  }}
                  style={inputStyle}
                />
              </label>
            </div>
            {hasReportFilters && (
              <button
                type="button"
                onClick={() => {
                  setMonthFilter('');
                  setDateFrom('');
                  setDateTo('');
                }}
                style={{
                  border: '1px solid rgba(148,163,184,0.25)',
                  borderRadius: '10px',
                  padding: '9px 14px',
                  background: 'rgba(148,163,184,0.12)',
                  color: '#cbd5e1',
                  fontWeight: 900,
                  cursor: 'pointer',
                }}
              >
                مسح الفلتر
              </button>
            )}
          </div>
        </div>
      </div>

      <div
        className="reports-stat-grid"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: '10px',
          minHeight: 0,
        }}
      >
        <StatCard
          title="إجمالي أرصدة الحسابات المالية المتاحة"
          value={money(data.cashAccountsTotalBalance)}
          highlight
        />

        <StatCard
          title="صافي المبيعات"
          value={money(data.summary.net_sales)}
          highlight
        />

        <StatCard
          title="صافي الربح النهائي"
          value={money(data.summary.final_net_profit)}
          success
        />

        <StatCard
          title="المصروفات"
          value={money(data.summary.total_expenses)}
          danger
        />

        <StatCard
          title="زيادة إغلاق معتمدة"
          value={money(data.summary.approved_closing_surplus)}
          success
        />

        <StatCard
          title="عجز إغلاق معتمد"
          value={money(data.summary.approved_closing_shortage)}
          danger
        />

        <StatCard
          title="زيادة افتتاح معتمدة"
          value={money(data.summary.approved_opening_surplus)}
          success
        />

        <StatCard
          title="عجز افتتاح معتمد"
          value={money(data.summary.approved_opening_shortage)}
          danger
        />

        <StatCard
          title="خروج نقدي للالتزامات"
          value={money(data.summary.total_liability_payments)}
          danger
        />

        <StatCard
          title="إجمالي المرتجعات"
          value={money(data.summary.total_returns)}
          danger
        />
        <StatCard
          title="عدد الاستبدالات"
          value={String(data.summary.exchange_count || 0)}
        />

        <StatCard
          title="صافي فروق الاستبدال"
          value={money(data.summary.exchange_adjustment || 0)}
          success={Number(data.summary.exchange_adjustment || 0) > 0}
          danger={Number(data.summary.exchange_adjustment || 0) < 0}
        />
        <StatCard
          title="عدد الفواتير"
          value={String(data.summary.sales_count)}
        />
        <StatCard
          title="عدد المرتجعات"
          value={String(data.summary.returns_count)}
        />
        <StatCard
          title="خصومات النقاط"
          value={money(data.summary.loyalty_discounts)}
        />
        <StatCard
          title="خصومات المنتجات"
          value={money(data.summary.product_discounts)}
        />
        <StatCard
          title="خصومات عادية"
          value={money(data.summary.normal_discounts)}
        />
        <StatCard
          title="خصومات العروض"
          value={money(data.summary.promotion_discounts)}
        />
        {Number(data.summary.exchange_discounts || 0) !== 0 && (
          <StatCard
            title="خصومات الاستبدال"
            value={money(data.summary.exchange_discounts)}
          />
        )}
        <StatCard
          title="إجمالي الخصومات"
          value={money(data.summary.total_discounts)}
        />
        <StatCard
          title="إجمالي فواتير الشراء (قبل المرتجعات)"
          value={money(data.summary.total_purchase_invoices)}
        />

        <StatCard
          title="تكلفة المشتريات الدقيقة (قبل المرتجعات)"
          value={money(data.summary.total_purchase_exact_amount)}
        />

        <StatCard
          title="زيادة تكلفة تسويات الموردين"
          value={money(data.summary.purchase_rounding_increase)}
          danger={Number(data.summary.purchase_rounding_increase) > 0}
        />

        <StatCard
          title="وفر تسويات الموردين"
          value={money(data.summary.purchase_rounding_decrease)}
          success={Number(data.summary.purchase_rounding_decrease) > 0}
        />

        <StatCard
          title="صافي فرق تسويات الموردين"
          value={formatSignedPreciseMoney(data.summary.purchase_rounding_net)}
          danger={Number(data.summary.purchase_rounding_net) > 0}
          success={Number(data.summary.purchase_rounding_net) < 0}
        />

        <StatCard
          title="صافي فرق تكلفة مرتجعات الشراء"
          value={formatSignedPreciseMoney(
            data.summary.purchase_return_cost_adjustment,
          )}
          danger={data.summary.purchase_return_cost_adjustment < 0}
          success={data.summary.purchase_return_cost_adjustment > 0}
        />

        <StatCard
          title="صافي فروق عكس تكلفة المخزون"
          value={formatSignedPreciseMoney(
            data.summary.inventory_reversal_cost_adjustment,
          )}
          danger={data.summary.inventory_reversal_cost_adjustment < 0}
          success={data.summary.inventory_reversal_cost_adjustment > 0}
        />

        <StatCard
          title="إجمالي الإيداعات اليدوية"
          value={money(data.summary.total_manual_deposits)}
          success
        />

        <StatCard
          title="إجمالي السحب اليدوي"
          value={money(data.summary.total_manual_withdrawals)}
          danger
        />
      </div>

      <div
        className="reports-body-scroll"
        style={{
          display: 'grid',
          gap: '14px',
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          alignContent: 'start',
          paddingBottom: '24px',
        }}
      >
        <div
          className="reports-content-grid reports-primary-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(320px, 1.3fr) minmax(300px, 1fr)',
            gap: '14px',
          }}
        >
          <ReportTable
            title={
              monthFilter
                ? `مبيعات الكاشير / البائع — ${formatMonthLabel(monthFilter)}`
                : 'مبيعات الكاشير / البائع حسب الفترة المحددة'
            }
            emptyText="لا توجد مبيعات للكاشير / البائع في الفترة المحددة"
            columns={[
              'الكاشير / البائع',
              'عدد الفواتير',
              'مبيعات الفواتير',
              'المرتجعات',
              'فروق الاستبدال',
              'صافي المبيعات',
            ]}
            rows={data.salespersonSales.map((x) => [
              x.salesperson_name,

              x.sales_count,

              money(x.sales_total),

              `${x.returns_count} — ${money(x.returns_total)}`,

              `${x.exchange_count} — ${money(x.exchange_adjustment)}`,

              money(x.net_sales),
            ])}
          />

          <ReportTable
            title="أرصدة الحسابات المالية المتاحة حاليًا"
            emptyText="لا توجد حركات مالية"
            columns={[
              'الحساب المالي',
              'إجمالي الداخل',
              'إجمالي الخارج',
              'الرصيد الحالي',
            ]}
            rows={data.cashAccounts.map((x) => [
              x.label || getPaymentMethodLabel(x.payment_method),
              money(x.total_in),
              money(x.total_out),
              money(x.balance),
            ])}
          />
          <ReportTable
            title="المنتجات حسب المبيعات"
            emptyText="لا توجد منتجات مباعة"
            columns={['المنتج', 'المقاس', 'اللون', 'الكمية', 'الإجمالي']}
            rows={data.topProducts.map((x) => [
              x.product_name,
              x.size || '—',
              x.color || '—',
              Number(x.net_quantity || 0),
              money(x.net_total),
            ])}
          />

          <ReportTable
            title="صافي التحصيل الفعلي حسب طريقة الدفع"
            emptyText="لا توجد بيانات"
            columns={[
              'طريقة الدفع',
              'عدد الحركات المالية',
              'صافي التحصيل الفعلي',
            ]}
            rows={data.paymentMethods.map((x) => [
              getPaymentMethodLabel(x.payment_method),
              x.count,
              money(x.total),
            ])}
          />
        </div>

        <div
          className="reports-content-grid reports-secondary-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(320px, 1fr) minmax(320px, 1fr)',
            gap: '14px',
          }}
        >
          <ReportTable
            title="مخزون منخفض / نافد"
            emptyText="لا يوجد مخزون منخفض"
            columns={[
              'المنتج',
              'باركود',
              'المقاس',
              'اللون',
              'المخزون',
              'الحد الأدنى',
            ]}
            rows={data.lowStock.map((x) => [
              x.product_name,
              x.barcode || '—',
              x.size || '—',
              x.color || '—',
              Number(x.stock || 0),
              Number(x.min_stock || 0),
            ])}
          />

          <ReportTable
            title="العملاء حسب إجمالي الشراء"
            emptyText="لا توجد بيانات عملاء"
            columns={['العميل', 'الهاتف', 'عدد الفواتير', 'إجمالي الشراء']}
            rows={data.topCustomers.map((x) => [
              x.name,
              x.phone || '—',
              x.sales_count,
              money(x.total_spent),
            ])}
          />
        </div>

        <DailySalesBars
          rows={[...data.dailySales].sort((a, b) =>
            String(b.day).localeCompare(String(a.day)),
          )}
        />
      </div>
    </div>
  );
}

function StatCard({
  title,
  value,
  highlight,
  success,
  danger,
}: {
  title: string;
  value: string;
  highlight?: boolean;
  success?: boolean;
  danger?: boolean;
}) {
  const color = danger
    ? '#fca5a5'
    : success
      ? '#6ee7b7'
      : highlight
        ? '#bfdbfe'
        : '#e5e7eb';

  return (
    <div className="glass-card reports-stat-card" style={statCardStyle}>
      <div style={{ color: '#94a3b8', fontWeight: 800 }}>{title}</div>
      <strong style={{ color, fontSize: '24px' }}>{value}</strong>
    </div>
  );
}

function DailySalesBars({ rows }: { rows: any[] }) {
  const maxValue = Math.max(...rows.map((row) => Number(row.total || 0)), 0);

  return (
    <div className="glass-card reports-daily-card" style={cardStyle}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '10px',
          flexWrap: 'wrap',
          direction: 'rtl',
          marginBottom: '16px',
        }}
      >
        <div>
          <h3 style={{ margin: 0 }}>مبيعات الأيام</h3>

          <div
            style={{
              marginTop: '5px',
              color: '#94a3b8',
              fontSize: '12px',
              fontWeight: 700,
            }}
          >
            صافي المبيعات لكل يوم في الفترة المحددة
          </div>
        </div>

        {rows.length > 0 && (
          <span
            style={{
              color: '#94a3b8',
              fontSize: '12px',
              fontWeight: 800,
            }}
          >
            {rows.length} يوم
          </span>
        )}
      </div>

      {rows.length === 0 ? (
        <div
          style={{
            padding: '28px',
            textAlign: 'center',
            color: '#94a3b8',
            fontWeight: 800,
          }}
        >
          لا توجد مبيعات في الفترة
        </div>
      ) : (
        <div
          className="reports-daily-list"
          style={{
            display: 'grid',
            gap: '12px',
            maxHeight: '460px',
            overflowY: 'auto',
            paddingLeft: '4px',
          }}
        >
          {rows.map((row) => {
            const total = Number(row.total || 0);

            const width =
              maxValue > 0 ? Math.max((total / maxValue) * 100, 4) : 4;

            return (
              <div
                className="reports-daily-row"
                key={row.day}
                style={{
                  display: 'grid',
                  gap: '7px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '12px',
                    direction: 'rtl',
                    fontWeight: 800,
                  }}
                >
                  <span>{formatDateOnly(row.day)}</span>

                  <span style={{ color: '#bfdbfe' }}>{money(total)}</span>
                </div>

                <div
                  style={{
                    height: '12px',
                    borderRadius: '999px',
                    background: 'rgba(255,255,255,0.06)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${width}%`,
                      height: '100%',
                      borderRadius: '999px',
                      background: 'linear-gradient(90deg, #2563eb, #8b5cf6)',
                      transition: 'width 0.25s ease',
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ReportTable({
  title,
  columns,
  rows,
  emptyText,
  pageSize = 10,
}: {
  title: string;
  columns: string[];
  rows: any[][];
  emptyText: string;
  pageSize?: number;
}) {
  const [page, setPage] = useState(1);

  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));

  const safePage = Math.min(Math.max(page, 1), totalPages);

  const visibleRows = rows.slice(
    (safePage - 1) * pageSize,
    safePage * pageSize,
  );

  useEffect(() => {
    setPage(1);
  }, [rows]);

  const startItem = rows.length > 0 ? (safePage - 1) * pageSize + 1 : 0;

  const endItem = Math.min(safePage * pageSize, rows.length);

  return (
    <div className="glass-card reports-table-card" style={cardStyle}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '10px',
          flexWrap: 'wrap',
          direction: 'rtl',
          marginBottom: '14px',
        }}
      >
        <h3 style={{ margin: 0, textAlign: 'right' }}>{title}</h3>

        {rows.length > 0 && (
          <span
            style={{
              color: '#94a3b8',
              fontSize: '12px',
              fontWeight: 800,
            }}
          >
            {startItem} - {endItem} من {rows.length}
          </span>
        )}
      </div>

      <div className="reports-table-wrap">
        <table
          className="reports-responsive-table"
          data-columns={columns.length}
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
              {columns.map((column) => (
                <th key={column} style={thStyle}>
                  {column}
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={columns.length}
                  style={{
                    ...tdStyle,
                    textAlign: 'center',
                    color: '#94a3b8',
                    padding: '24px',
                  }}
                >
                  {emptyText}
                </td>
              </tr>
            )}

            {visibleRows.map((row, index) => (
              <tr
                key={`${safePage}-${index}`}
                style={{
                  borderTop: '1px solid rgba(255,255,255,0.06)',
                }}
              >
                {row.map((cell, cellIndex) => (
                  <td
                    key={cellIndex}
                    data-label={columns[cellIndex]}
                    style={tdStyle}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <PaginationBar
          page={safePage}
          totalItems={rows.length}
          pageSize={pageSize}
          onPageChange={setPage}
        />
      )}
    </div>
  );
}

function money(value: unknown) {
  return formatPreciseMoney(value);
}

function formatDateOnly(value?: string) {
  return formatCalendarDate(value);
}

const cardStyle: React.CSSProperties = {
  padding: '14px',
  borderRadius: '16px',
  display: 'grid',
  gap: '10px',
};

const statCardStyle: React.CSSProperties = {
  padding: '14px',
  borderRadius: '16px',
  display: 'grid',
  gap: '8px',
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
