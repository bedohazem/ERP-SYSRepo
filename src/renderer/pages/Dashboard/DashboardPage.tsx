import { usePaymentMethodSettings } from '../../utils/use-payment-method-settings';
import { useEffect, useRef, useState } from 'react';
import {
  formatStoreTime,
  getStoreDateKey,
  isValidBusinessDate,
  keepLeftToRight,
  parseStoredUtcTimestamp,
} from '../../../shared/business-time';
import { formatCalendarDate } from '../../utils/store-time-display';
import type { CSSProperties, ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { getPaymentMethodLabel } from '../../utils/payment-method';
import { useAuthStore } from '../../store/auth.store';
import { formatMoney, roundCost, roundFinancial } from '../../../shared/money';
import { useCatalogVersion } from '../../utils/use-catalog-version';
import {
  filterDailyProducts,
  paginateDailyProducts,
  summarizeDailyProducts,
} from './daily-products-model';
import type { DailyProductRow } from './daily-products-model';
import { DailyProductsTable } from './DailyProductsTable';

import PaginationBar, {
  SYSTEM_PAGE_SIZE,
} from '../../components/PaginationBar';

type ReportsData = {
  summary: {
    sales_count: number;
    returns_count: number;
    gross_sales: number;
    total_returns: number;
    product_discounts: number;
    normal_discounts: number;
    promotion_discounts: number;
    loyalty_discounts: number;
    exchange_discounts: number;
    total_discounts: number;
    net_sales: number;
    gross_profit_before_discounts: number;
    net_profit_after_discounts: number;
    total_expenses: number;
    total_liability_payments: number;
    final_net_profit: number;
    cancelled_sales_count: number;
    cancelled_returns_count: number;
    exchange_count: number;
    exchange_adjustment: number;
    exchange_cash_collection: number;
    exchange_cash_refund: number;
    exchange_debt_reduction: number;
    exchange_discount_adjustment: number;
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
  lowStock: any[];
  topCustomers: any[];
};

type DashboardState = {
  today: ReportsData;
  month: ReportsData;
  overview: ReportsData;
};

type DashboardDueSummary = {
  overdue: number;
  due_today: number;
  due_soon: number;
  without_due_date: number;
  total_open: number;
};

type AdminCashFlowAlerts = {
  customers: DashboardDueSummary;

  suppliers: DashboardDueSummary;

  near_term: {
    customer_receivables: number;
    supplier_payables: number;
    net: number;
  };
};

type CashierDashboardSummary = {
  date: string;

  shift: {
    id: number;

    status: 'open' | 'closed';

    opening_counted_amount: number;

    opened_at: string;

    closed_at: string | null;
  } | null;

  sales: {
    invoices_count: number;
    cancelled_invoices_count: number;
    cross_shift_cancelled_invoices_count: number;

    cross_shift_cancelled_sales_total: number;

    cross_shift_cancelled_refund_total: number;

    cross_shift_cancelled_debt_reduction_total: number;
    invoice_sales: number;
    paid_sales_total: number;
    outstanding_debt_total: number;
    outstanding_debt_invoices_count: number;
    returns_count: number;
    cancelled_returns_count: number;
    cross_shift_cancelled_returns_total: number;
    cross_shift_cancelled_returns_debt_restored: number;
    returns_total: number;
    return_cash_refund: number;
    return_debt_reduction: number;
    exchanges_count: number;
    cancelled_exchanges_count: number;
    cross_shift_cancelled_exchanges_cash_in_total: number;
    cross_shift_cancelled_exchanges_cash_out_total: number;
    cross_shift_cancelled_exchanges_debt_restored: number;
    exchange_adjustment: number;
    exchange_cash_collection: number;
    exchange_cash_refund: number;

    exchange_cash_difference: number;

    exchange_debt_reduction: number;
    net_sales: number;
  };

  discounts: {
    product: number;
    normal: number;
    promotion: number;
    loyalty: number;
    exchange: number;
    total: number;
  };

  operations: {
    customer_payments_count: number;
    customer_payments_total: number;
    cancelled_customer_payments_count: number;

    expenses_count: number;
    cancelled_expenses_count: number;
    expenses_total: number;

    stock_count_sessions_count: number;
  };
};

const emptyCashierDashboard: CashierDashboardSummary = {
  date: '',
  shift: null,
  sales: {
    invoices_count: 0,
    cancelled_invoices_count: 0,
    cross_shift_cancelled_invoices_count: 0,

    cross_shift_cancelled_sales_total: 0,

    cross_shift_cancelled_refund_total: 0,

    cross_shift_cancelled_debt_reduction_total: 0,
    invoice_sales: 0,
    paid_sales_total: 0,
    outstanding_debt_total: 0,
    outstanding_debt_invoices_count: 0,
    returns_count: 0,
    cancelled_returns_count: 0,
    cross_shift_cancelled_returns_total: 0,
    cross_shift_cancelled_returns_debt_restored: 0,
    returns_total: 0,
    return_cash_refund: 0,
    return_debt_reduction: 0,
    exchanges_count: 0,
    cancelled_exchanges_count: 0,
    cross_shift_cancelled_exchanges_cash_in_total: 0,
    cross_shift_cancelled_exchanges_cash_out_total: 0,
    cross_shift_cancelled_exchanges_debt_restored: 0,
    exchange_adjustment: 0,
    exchange_cash_collection: 0,
    exchange_cash_refund: 0,

    exchange_cash_difference: 0,

    exchange_debt_reduction: 0,
    net_sales: 0,
  },

  discounts: {
    product: 0,
    normal: 0,
    promotion: 0,
    loyalty: 0,
    exchange: 0,
    total: 0,
  },

  operations: {
    customer_payments_count: 0,
    customer_payments_total: 0,
    cancelled_customer_payments_count: 0,

    expenses_count: 0,
    cancelled_expenses_count: 0,
    expenses_total: 0,

    stock_count_sessions_count: 0,
  },
};

const emptyReports: ReportsData = {
  summary: {
    sales_count: 0,
    returns_count: 0,
    gross_sales: 0,
    total_returns: 0,
    product_discounts: 0,
    normal_discounts: 0,
    promotion_discounts: 0,
    loyalty_discounts: 0,
    exchange_discounts: 0,
    total_discounts: 0,
    net_sales: 0,
    gross_profit_before_discounts: 0,
    net_profit_after_discounts: 0,
    total_expenses: 0,
    total_liability_payments: 0,
    final_net_profit: 0,
    cancelled_sales_count: 0,
    cancelled_returns_count: 0,
    exchange_count: 0,
    exchange_adjustment: 0,
    exchange_cash_collection: 0,
    exchange_cash_refund: 0,
    exchange_debt_reduction: 0,
    exchange_discount_adjustment: 0,
  },
  cashAccounts: [],
  cashAccountsTotalBalance: 0,
  topProducts: [],
  dailySales: [],
  paymentMethods: [],
  lowStock: [],
  topCustomers: [],
};

const emptyDashboard: DashboardState = {
  today: emptyReports,
  month: emptyReports,
  overview: emptyReports,
};

const emptyDueSummary: DashboardDueSummary = {
  overdue: 0,
  due_today: 0,
  due_soon: 0,
  without_due_date: 0,
  total_open: 0,
};

const emptyAdminCashFlowAlerts: AdminCashFlowAlerts = {
  customers: {
    ...emptyDueSummary,
  },

  suppliers: {
    ...emptyDueSummary,
  },

  near_term: {
    customer_receivables: 0,
    supplier_payables: 0,
    net: 0,
  },
};

export default function DashboardPage() {
  usePaymentMethodSettings();

  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const catalogVersion = useCatalogVersion();
  const isCashier = user?.role !== 'admin';
  const [data, setData] = useState<DashboardState>(emptyDashboard);

  const [cashFlowAlerts, setCashFlowAlerts] = useState<AdminCashFlowAlerts>(
    emptyAdminCashFlowAlerts,
  );
  const [loading, setLoading] = useState(false);
  const dashboardLoadInFlightRef = useRef(false);
  const [message, setMessage] = useState('');
  const [lastUpdated, setLastUpdated] = useState('');

  const [showDailyProducts, setShowDailyProducts] = useState(false);

  const [cashierSummary, setCashierSummary] = useState<CashierDashboardSummary>(
    emptyCashierDashboard,
  );

  const [todayKey, setTodayKey] = useState(() => getLocalDateKey(new Date()));

  const monthStartKey = todayKey.slice(0, 7) + '-01';

  async function loadDashboard(silent = false) {
    if (dashboardLoadInFlightRef.current) {
      return;
    }

    dashboardLoadInFlightRef.current = true;
    if (!silent) {
      setLoading(true);
    }
    setMessage('');

    try {
      if (isCashier) {
        const result = await window.api.getCashierDashboardSummary();

        setCashierSummary(result);
      } else {
        const [todaySummary, month, alerts] = await Promise.all([
          window.api.getAdminDashboardTodaySummary({
            business_date: todayKey,
          }),

          window.api.getReportsSummary({
            date_from: monthStartKey,

            date_to: todayKey,
          }),

          window.api.getAdminCashFlowAlerts(),
        ]);

        setData({
          today: {
            ...emptyReports,

            summary: {
              ...emptyReports.summary,

              sales_count: Number(todaySummary.sales_count || 0),

              net_sales: Number(todaySummary.net_sales || 0),
            },
          },

          month,

          /*
           * cashAccounts و lowStock
           * مستقلان عن فلتر التاريخ
           * داخل getReportsSummary،
           * لذلك لا نحتاج تقريرًا ثالثًا.
           */
          overview: month,
        });

        setCashFlowAlerts(alerts);
      }

      setLastUpdated(keepLeftToRight(formatStoreTime(Date.now())));
    } catch (error) {
      console.error('Failed to load dashboard:', error);

      if (isCashier) {
        setCashierSummary(emptyCashierDashboard);
      } else {
        setData(emptyDashboard);

        setCashFlowAlerts(emptyAdminCashFlowAlerts);
      }

      setMessage('حدث خطأ أثناء تحميل لوحة التحكم');
    } finally {
      dashboardLoadInFlightRef.current = false;

      if (!silent) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    function refreshCalendarDate() {
      setTodayKey(getStoreDateKey());
    }

    const timer = window.setInterval(refreshCalendarDate, 15_000);

    window.addEventListener('focus', refreshCalendarDate);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshCalendarDate);
    };
  }, []);

  useEffect(() => {
    if (!user?.id || !isCashier) {
      return;
    }

    void loadDashboard();

    function refreshDashboard() {
      if (document.visibilityState !== 'visible') {
        return;
      }

      void loadDashboard(true);
    }

    const timer = window.setInterval(refreshDashboard, 15_000);

    window.addEventListener('focus', refreshDashboard);

    return () => {
      window.clearInterval(timer);

      window.removeEventListener('focus', refreshDashboard);
    };
  }, [user?.id, isCashier]);

  useEffect(() => {
    if (!user?.id || isCashier) return;

    if (!dashboardLoadInFlightRef.current) {
      void loadDashboard();
      return;
    }

    const retry = window.setInterval(() => {
      if (dashboardLoadInFlightRef.current) {
        return;
      }

      window.clearInterval(retry);
      void loadDashboard();
    }, 250);

    return () => window.clearInterval(retry);
  }, [user?.id, isCashier, todayKey]);

  useEffect(() => {
    if (catalogVersion === 0 || !user?.id) return;

    void loadDashboard(true);
  }, [catalogVersion]);

  const bestProduct = data.month.topProducts[0];
  const bestCustomer = data.month.topCustomers[0];
  const lowStockCount = data.overview.lowStock.length;

  if (isCashier) {
    return (
      <CashierRevenueView
        cashierName={user?.name || user?.username || 'الكاشير'}
        summary={cashierSummary}
        lastUpdated={lastUpdated}
        loading={loading}
        onNewSale={() => navigate('/sales')}
        onInvoices={() => navigate('/invoices')}
        onCustomers={() => navigate('/customers')}
        onExpenses={() => navigate('/expenses')}
        onStockCount={() => navigate('/stock-count')}
      />
    );
  }

  return (
    <div
      className="fade-slide-in admin-dashboard"
      style={{ display: 'grid', gap: 'var(--dashboard-gap, 18px)' }}
    >
      {message ? <Toast>{message}</Toast> : null}

      {showDailyProducts && (
        <DailyProductsModal onClose={() => setShowDailyProducts(false)} />
      )}

      <section className="glass-card admin-dashboard-hero" style={heroStyle}>
        <div style={{ display: 'grid', gap: '8px' }}>
          <div style={{ color: '#93c5fd', fontWeight: 900 }}>نظرة عامة</div>

          <h2
            className="dashboard-hero-title"
            style={{ margin: 0, fontSize: '30px' }}
          >
            أداء المحل حسب يوم العمل والشهر الحالي
          </h2>

          <p
            style={{
              margin: 0,
              color: '#94a3b8',
              fontWeight: 700,
              lineHeight: 1.8,
            }}
          >
            ملخص المبيعات والأرباح والمرتجعات حسب أيام العمل المحاسبية. العمليات
            التابعة لشفت بدأ في يوم سابق تحتسب ضمن يوم عمله.
          </p>

          <div style={{ color: '#64748b', fontSize: '13px', fontWeight: 700 }}>
            {lastUpdated
              ? `آخر تحديث: ${lastUpdated}`
              : 'يتم تحميل البيانات الآن...'}
          </div>
        </div>

        <div style={heroActionsStyle}>
          <button
            type="button"
            onClick={() => {
              void loadDashboard();
            }}
            style={primaryButtonStyle}
          >
            {loading ? 'جاري التحديث...' : 'تحديث البيانات'}
          </button>

          <button
            type="button"
            onClick={() => setShowDailyProducts(true)}
            style={secondaryButtonStyle}
          >
            📦 ملخص حركة المنتجات
          </button>

          <button
            type="button"
            onClick={() => navigate('/sales')}
            style={secondaryButtonStyle}
          >
            فاتورة بيع جديدة
          </button>
        </div>
      </section>

      <section className="dashboard-stats-grid" style={statsGridStyle}>
        <StatCard
          icon="🏦"
          title="إجمالي الأرصدة المالية"
          value={money(data.overview.cashAccountsTotalBalance)}
          subtitle="مجموع أرصدة الحسابات المالية الحالية"
          tone="amber"
        />
        <StatCard
          icon="☀️"
          title="مبيعات يوم العمل"
          value={money(data.today.summary.net_sales)}
          subtitle={`${data.today.summary.sales_count} فاتورة • ${formatCalendarDate(todayKey)}`}
          tone="blue"
        />

        <StatCard
          icon="📅"
          title="مبيعات الشهر"
          value={money(data.month.summary.net_sales)}
          subtitle={`${data.month.summary.sales_count} فاتورة منذ بداية الشهر المحاسبي`}
          tone="violet"
        />

        <StatCard
          icon="💰"
          title="صافي الربح النهائي"
          value={preciseMoney(data.month.summary.final_net_profit)}
          subtitle="بعد الخصومات والمرتجعات والاستبدالات والمصروفات"
          tone="green"
        />

        <StatCard
          icon="💳"
          title="مصروفات الشهر"
          value={money(data.month.summary.total_expenses)}
          subtitle="إجمالي المصروفات المسجلة"
          tone="red"
        />

        <StatCard
          icon="📌"
          title="دفعات الالتزامات"
          value={money(data.month.summary.total_liability_payments)}
          subtitle="سداد ديون والتزامات المحل"
          tone="amber"
        />

        <StatCard
          icon="↩️"
          title="مرتجعات الشهر"
          value={money(data.month.summary.total_returns)}
          subtitle={`${data.month.summary.returns_count} عملية مرتجع`}
          tone="red"
        />

        <StatCard
          icon="🔄"
          title="استبدالات الشهر"
          value={String(data.month.summary.exchange_count || 0)}
          subtitle={`صافي الفروق: ${money(
            data.month.summary.exchange_adjustment || 0,
          )}`}
          tone="violet"
        />

        <StatCard
          icon="⚠️"
          title="تنبيهات المخزون"
          value={String(lowStockCount)}
          subtitle="منتجات وصلت للحد الأدنى أو أقل"
          tone={lowStockCount > 0 ? 'amber' : 'green'}
        />

        <StatCard
          icon="🏷️"
          title="إجمالي الخصومات"
          value={money(data.month.summary.total_discounts)}
          subtitle={`منتج: ${money(
            data.month.summary.product_discounts,
          )} • عادي: ${money(
            data.month.summary.normal_discounts,
          )} • عروض: ${money(
            data.month.summary.promotion_discounts,
          )} • نقاط: ${money(data.month.summary.loyalty_discounts)}`}
          tone="slate"
        />
      </section>

      <section className="glass-card" style={cardStyle}>
        <SectionHeader
          title="تنبيهات التدفق النقدي"
          subtitle="المتأخر منفصل عن توقعات التدفق؛ صافي التدفق القريب يحسب اليوم + الـ7 أيام القادمة"
        />

        <div
          className="dashboard-stats-grid"
          style={{
            ...statsGridStyle,
            marginTop: '16px',
          }}
        >
          <StatCard
            icon="📥"
            title="مستحق لنا من العملاء اليوم"
            value={money(cashFlowAlerts.customers.due_today)}
            subtitle="اضغط لفتح صفحة العملاء"
            tone={cashFlowAlerts.customers.due_today > 0 ? 'blue' : 'green'}
            onClick={() => navigate('/customers')}
          />

          <StatCard
            icon="⏰"
            title="متأخر عند العملاء"
            value={money(cashFlowAlerts.customers.overdue)}
            subtitle="مبالغ تجاوزت موعد الاستحقاق"
            tone={cashFlowAlerts.customers.overdue > 0 ? 'red' : 'green'}
            onClick={() => navigate('/customers')}
          />

          <StatCard
            icon="📆"
            title="مستحق لنا من العملاء خلال 7 أيام"
            value={money(cashFlowAlerts.customers.due_soon)}
            subtitle="تحصيلات متوقعة بعد اليوم وحتى 7 أيام"
            tone={cashFlowAlerts.customers.due_soon > 0 ? 'violet' : 'green'}
            onClick={() => navigate('/customers')}
          />

          <StatCard
            icon="📤"
            title="علينا للموردين اليوم"
            value={money(cashFlowAlerts.suppliers.due_today)}
            subtitle="اضغط لفتح صفحة الموردين"
            tone={cashFlowAlerts.suppliers.due_today > 0 ? 'amber' : 'green'}
            onClick={() => navigate('/suppliers')}
          />

          <StatCard
            icon="🚨"
            title="متأخر سداد للموردين"
            value={money(cashFlowAlerts.suppliers.overdue)}
            subtitle="مبالغ تجاوزت موعد السداد"
            tone={cashFlowAlerts.suppliers.overdue > 0 ? 'red' : 'green'}
            onClick={() => navigate('/suppliers')}
          />

          <StatCard
            icon="🗓️"
            title="علينا للموردين خلال 7 أيام"
            value={money(cashFlowAlerts.suppliers.due_soon)}
            subtitle="مدفوعات متوقعة بعد اليوم وحتى 7 أيام"
            tone={cashFlowAlerts.suppliers.due_soon > 0 ? 'amber' : 'green'}
            onClick={() => navigate('/suppliers')}
          />

          <StatCard
            icon="⚖️"
            title="صافي التدفق القريب"
            value={money(cashFlowAlerts.near_term.net)}
            subtitle={`تحصيلات: ${money(
              cashFlowAlerts.near_term.customer_receivables,
            )} • مدفوعات: ${money(cashFlowAlerts.near_term.supplier_payables)}`}
            tone={
              cashFlowAlerts.near_term.net > 0
                ? 'green'
                : cashFlowAlerts.near_term.net < 0
                  ? 'red'
                  : 'slate'
            }
          />
        </div>
      </section>

      <section className="dashboard-main-grid" style={mainGridStyle}>
        <div className="glass-card" style={cardStyle}>
          <SectionHeader
            title="مبيعات آخر الأيام"
            subtitle="صافي المبيعات اليومية خلال الشهر الحالي"
            action={
              <button
                type="button"
                onClick={() => navigate('/reports')}
                style={ghostButtonStyle}
              >
                التقارير
              </button>
            }
          />

          <DailySalesChart rows={data.month.dailySales} />
        </div>

        <div className="glass-card" style={cardStyle}>
          <SectionHeader
            title="أهم المؤشرات"
            subtitle="أفضل منتج وعميل خلال الشهر"
          />

          <InsightCard
            icon="🏆"
            title="أفضل منتج"
            value={bestProduct?.product_name || 'لا توجد مبيعات بعد'}
            meta={
              bestProduct
                ? `${Number(bestProduct.net_quantity || 0)} قطعة • ${money(bestProduct.net_total)}`
                : 'ابدأ بتسجيل فواتير البيع لظهور البيانات'
            }
          />

          <InsightCard
            icon="👤"
            title="أفضل عميل"
            value={bestCustomer?.name || 'لا توجد بيانات عملاء'}
            meta={
              bestCustomer
                ? `${bestCustomer.sales_count} فاتورة • ${money(bestCustomer.total_spent)}`
                : 'اربط الفواتير بالعملاء لعرض أفضل العملاء'
            }
          />

          <PaymentBreakdown rows={data.month.paymentMethods} />
        </div>
      </section>

      <section className="dashboard-bottom-grid" style={bottomGridStyle}>
        <DashboardTable
          title="أرصدة الحسابات المالية"
          emptyText="لا توجد حركات مالية"
          columns={['الحساب المالي', 'الرصيد الحالي']}
          rows={data.overview.cashAccounts.map((account) => [
            account.label || getPaymentMethodLabel(account.payment_method),
            money(account.balance),
          ])}
          actionLabel="فتح الخزنة"
          onAction={() => navigate('/cash')}
        />
        <DashboardTable
          title="منتجات تحتاج متابعة"
          emptyText="المخزون تمام، لا توجد تنبيهات حالياً"
          columns={[
            'المنتج',
            'باركود',
            'المقاس',
            'اللون',
            'المخزون',
            'الحد الأدنى',
          ]}
          rows={data.overview.lowStock
            .slice(0, 8)
            .map((item) => [
              item.product_name,
              item.barcode || '—',
              item.size || '—',
              item.color || '—',
              Number(item.stock || 0),
              Number(item.min_stock || 0),
            ])}
          actionLabel="فتح المخزون"
          onAction={() => navigate('/inventory')}
        />

        <div className="glass-card" style={cardStyle}>
          <SectionHeader
            title="اختصارات سريعة"
            subtitle="أكثر العمليات استخدامًا"
          />

          <div style={{ display: 'grid', gap: '10px' }}>
            <QuickAction
              icon="🧾"
              title="بيع جديد"
              subtitle="إنشاء فاتورة بيع"
              onClick={() => navigate('/sales')}
            />

            <QuickAction
              icon="👕"
              title="إضافة أو تعديل منتج"
              subtitle="إدارة المنتجات والباركود"
              onClick={() => navigate('/products')}
            />

            <QuickAction
              icon="🛒"
              title="فاتورة شراء"
              subtitle="تسجيل مشتريات من مورد"
              onClick={() => navigate('/purchases')}
            />

            <QuickAction
              icon="📌"
              title="التزامات المحل"
              subtitle="إضافة التزام أو تسجيل دفعة"
              onClick={() => navigate('/liabilities')}
            />

            <QuickAction
              icon="📊"
              title="تحليل مفصل"
              subtitle="فتح صفحة التقارير الكاملة"
              onClick={() => navigate('/reports')}
            />
          </div>
        </div>
      </section>
    </div>
  );
}

function DailyProductsModal({ onClose }: { onClose: () => void }) {
  const [date, setDate] = useState(() => getLocalDateKey(new Date()));
  const catalogVersion = useCatalogVersion();
  const [rows, setRows] = useState<DailyProductRow[]>([]);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const tableRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');

    void window.api
      .getDailyProductSummary({ business_date: date })
      .then((result) => {
        if (!active) return;
        setRows(result);
        setPage(1);
        tableRef.current?.scrollTo({ top: 0, behavior: 'auto' });
      })
      .catch((err) => {
        if (!active) return;
        console.error('Failed to load daily products:', err);
        setRows([]);
        setError('تعذر تحميل ملخص منتجات اليوم');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [date, catalogVersion]);

  const filteredRows = filterDailyProducts(rows, search);
  const visibleRows = paginateDailyProducts(
    filteredRows,
    page,
    SYSTEM_PAGE_SIZE,
  );
  const totals = summarizeDailyProducts(rows);

  return (
    <div
      className="dashboard-daily-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0,0,0,0.7)',
        padding: '16px',
      }}
    >
      <div
        className="dashboard-daily-modal"
        role="dialog"
        aria-modal="true"
        aria-label="ملخص حركة المنتجات حسب التاريخ"
        style={{
          width: '1100px',
          maxWidth: '100%',
          height: 'calc(100vh - 32px)',
          maxHeight: '800px',
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
          overflow: 'hidden',
          padding: '20px',
          boxSizing: 'border-box',
          borderRadius: '20px',
          background: '#111827',
          border: '1px solid rgba(255,255,255,0.12)',
          color: '#fff',
          direction: 'rtl',
        }}
      >
        <div
          className="dashboard-daily-header"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px',
            flexShrink: 0,
          }}
        >
          <div>
            <h3 style={{ margin: 0 }}>📦 ملخص حركة المنتجات</h3>
            <p
              style={{ color: '#94a3b8', margin: '6px 0 0', fontSize: '13px' }}
            >
              اختر أي تاريخ مالي لعرض حركات المنتجات فيه
            </p>
            <p
              style={{ color: '#94a3b8', margin: '4px 0 0', fontSize: '12px' }}
            >
              الباركود وسعر البيع من بيانات الصنف الحالية، وليسا سعر الفاتورة
              القديمة
            </p>
          </div>
          <div
            style={{
              display: 'flex',
              gap: '10px',
              alignItems: 'center',
              flexWrap: 'wrap',
            }}
          >
            <label
              htmlFor="daily-products-business-date"
              style={{ fontWeight: 800 }}
            >
              التاريخ المالي
            </label>
            <input
              id="daily-products-business-date"
              aria-label="تاريخ ملخص حركة المنتجات"
              type="date"
              value={date}
              onChange={(event) => {
                const nextDate = event.target.value;
                if (!nextDate || nextDate === date) return;
                setRows([]);
                setDate(nextDate);
                setPage(1);
                tableRef.current?.scrollTo({ top: 0, behavior: 'auto' });
              }}
              style={{
                background: '#1e293b',
                color: '#fff',
                colorScheme: 'dark',
                border: '1px solid rgba(148,163,184,0.4)',
                borderRadius: '10px',
                padding: '10px 12px',
                minHeight: '42px',
                boxSizing: 'border-box',
              }}
            />
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق ملخص المنتجات"
              style={secondaryButtonStyle}
            >
              ✕
            </button>
          </div>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns:
              'repeat(auto-fit, minmax(min(100%, 125px), 1fr))',
            gap: '10px',
            flexShrink: 0,
          }}
        >
          {(
            [
              ['مباع', totals.sold],
              ['مرتجع', totals.returned],
              ['صافي الاستبدال', totals.exchanged],
              ['تأثير الإلغاءات', totals.cancelled],
              ['صافي القطع', totals.net],
            ] as const
          ).map(([label, value]) => (
            <div
              key={label}
              style={{
                background: 'rgba(59,130,246,0.08)',
                border: '1px solid rgba(59,130,246,0.20)',
                padding: '12px',
                borderRadius: '12px',
                textAlign: 'center',
              }}
            >
              <div style={{ color: '#94a3b8', fontSize: '12px' }}>{label}</div>
              <strong style={{ fontSize: '22px' }}>{value}</strong>
            </div>
          ))}
        </div>

        <input
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
            tableRef.current?.scrollTo({ top: 0, behavior: 'auto' });
          }}
          placeholder="بحث باسم المنتج أو الباركود أو المقاس أو اللون أو سعر البيع"
          aria-label="بحث في ملخص منتجات اليوم"
          style={{
            width: '100%',
            minHeight: '44px',
            flexShrink: 0,
            boxSizing: 'border-box',
            padding: '0 14px',
            borderRadius: '12px',
            border: '1px solid rgba(148,163,184,0.3)',
            background: 'rgba(255,255,255,0.06)',
            color: '#fff',
          }}
        />

        <div
          className="dashboard-daily-table"
          ref={tableRef}
          style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}
        >
          <DailyProductsTable
            rows={visibleRows}
            empty={!loading && !error && visibleRows.length === 0}
          />
          {loading && (
            <p style={{ textAlign: 'center' }}>جاري تحميل المنتجات...</p>
          )}
          {error && (
            <p style={{ textAlign: 'center', color: '#fca5a5' }}>{error}</p>
          )}
        </div>

        <div style={{ flexShrink: 0 }}>
          <PaginationBar
            page={page}
            totalItems={filteredRows.length}
            loading={loading}
            onPageChange={(nextPage) => {
              setPage(nextPage);
              tableRef.current?.scrollTo({ top: 0, behavior: 'auto' });
            }}
          />
        </div>
      </div>
    </div>
  );
}

function StatCard({
  icon,
  title,
  value,
  subtitle,
  tone,
  onClick,
}: {
  icon: string;
  title: string;
  value: string;
  subtitle: string;
  tone: 'blue' | 'violet' | 'green' | 'red' | 'amber' | 'slate';
  onClick?: () => void;
}) {
  const toneStyle = toneStyles[tone];

  return (
    <div
      className="glass-card hover-lift dashboard-stat-card"
      style={{
        ...statCardStyle,
        cursor: onClick ? 'pointer' : undefined,
      }}
      onClick={onClick}
      onKeyDown={
        onClick
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();

                onClick();
              }
            }
          : undefined
      }
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
    >
      <div
        style={{
          ...iconBoxStyle,
          background: toneStyle.background,
          color: toneStyle.color,
        }}
      >
        {icon}
      </div>

      <div className="dashboard-stat-label">{title}</div>

      <strong className="dashboard-stat-value">{value}</strong>

      <div className="dashboard-stat-caption">{subtitle}</div>
    </div>
  );
}

function SectionHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '12px',
        flexWrap: 'wrap',
      }}
    >
      <div>
        <h3
          className="dashboard-section-title"
          style={{ margin: '0 0 6px', fontSize: '20px' }}
        >
          {title}
        </h3>

        {subtitle ? (
          <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
            {subtitle}
          </p>
        ) : null}
      </div>

      {action}
    </div>
  );
}

function DailySalesChart({ rows }: { rows: any[] }) {
  const visibleRows = rows.slice(-14);
  const maxValue = Math.max(
    ...visibleRows.map((row) => Number(row.total || 0)),
    0,
  );

  if (!visibleRows.length) {
    return <EmptyState text="لا توجد مبيعات مسجلة خلال الشهر الحالي" />;
  }

  return (
    <div style={{ display: 'grid', gap: '12px' }}>
      {visibleRows.map((row) => {
        const total = Number(row.total || 0);
        const width = maxValue > 0 ? Math.max((total / maxValue) * 100, 4) : 4;

        return (
          <div key={row.day} style={{ display: 'grid', gap: '7px' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '12px',
                color: '#cbd5e1',
                fontWeight: 800,
                fontSize: '13px',
              }}
            >
              <span>{formatDateOnly(row.day)}</span>
              <span>{money(total)}</span>
            </div>

            <div style={barTrackStyle}>
              <div style={{ ...barFillStyle, width: `${width}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function InsightCard({
  icon,
  title,
  value,
  meta,
}: {
  icon: string;
  title: string;
  value: string;
  meta: string;
}) {
  return (
    <div style={insightStyle}>
      <div style={smallIconStyle}>{icon}</div>

      <div style={{ minWidth: 0 }}>
        <div style={{ color: '#94a3b8', fontWeight: 800, marginBottom: '4px' }}>
          {title}
        </div>

        <div
          style={{
            color: '#f8fafc',
            fontWeight: 900,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {value}
        </div>

        <div
          style={{
            color: '#64748b',
            fontSize: '13px',
            fontWeight: 700,
            marginTop: '4px',
          }}
        >
          {meta}
        </div>
      </div>
    </div>
  );
}

function PaymentBreakdown({ rows }: { rows: any[] }) {
  if (!rows.length) {
    return <EmptyState text="لا توجد بيانات طرق دفع حتى الآن" />;
  }

  const total = rows.reduce((sum, row) => sum + Number(row.total || 0), 0);

  return (
    <div style={{ display: 'grid', gap: '10px' }}>
      <h4 style={{ margin: '8px 0 0', color: '#cbd5e1' }}>
        طرق الدفع هذا الشهر
      </h4>

      {rows.map((row) => {
        const rowTotal = Number(row.total || 0);
        const percent = total > 0 ? Math.round((rowTotal / total) * 100) : 0;

        return (
          <div key={row.payment_method} style={paymentRowStyle}>
            <span>{getPaymentMethodLabel(row.payment_method)}</span>
            <strong>{money(rowTotal)}</strong>
            <span style={{ color: '#94a3b8' }}>{percent}%</span>
          </div>
        );
      })}
    </div>
  );
}

function DashboardTable({
  title,
  columns,
  rows,
  emptyText,
  actionLabel,
  onAction,
}: {
  title: string;
  columns: string[];
  rows: any[][];
  emptyText: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="glass-card" style={cardStyle}>
      <SectionHeader
        title={title}
        action={
          actionLabel && onAction ? (
            <button type="button" onClick={onAction} style={ghostButtonStyle}>
              {actionLabel}
            </button>
          ) : undefined
        }
      />

      <div className="dashboard-table-scroll" style={{ overflowX: 'auto' }}>
        <table
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            direction: 'rtl',
          }}
        >
          <thead>
            <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
              {columns.map((column) => (
                <th key={column} style={thStyle}>
                  {column}
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {rows.length === 0 ? (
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
            ) : (
              rows.map((row, index) => (
                <tr
                  key={index}
                  style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                >
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} style={tdStyle}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function QuickAction({
  icon,
  title,
  subtitle,
  onClick,
}: {
  icon: string;
  title: string;
  subtitle: string;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} style={quickActionStyle}>
      <span style={smallIconStyle}>{icon}</span>

      <span style={{ display: 'grid', gap: '4px', textAlign: 'right' }}>
        <strong style={{ color: '#f8fafc' }}>{title}</strong>
        <span style={{ color: '#94a3b8', fontWeight: 700, fontSize: '13px' }}>
          {subtitle}
        </span>
      </span>
    </button>
  );
}

function Toast({ children }: { children: ReactNode }) {
  return <div style={toastStyle}>{children}</div>;
}

function EmptyState({ text }: { text: string }) {
  return (
    <div
      style={{
        padding: '26px',
        textAlign: 'center',
        color: '#94a3b8',
        fontWeight: 800,
      }}
    >
      {text}
    </div>
  );
}

function money(value: unknown) {
  return formatMoney(value);
}

function preciseMoney(value: unknown) {
  return `${roundCost(value)} ج.م`;
}

function formatShiftTime(value?: string | null) {
  const timestamp = parseStoredUtcTimestamp(value);

  if (timestamp === null) {
    return '—';
  }

  return keepLeftToRight(formatStoreTime(timestamp));
}

function formatDateOnly(value?: string) {
  if (!isValidBusinessDate(value)) {
    return '—';
  }

  return new Intl.DateTimeFormat('ar-EG', {
    timeZone: 'UTC',
    month: 'short',
    day: '2-digit',
  }).format(new Date(value + 'T00:00:00Z'));
}

function getLocalDateKey(date: Date) {
  return getStoreDateKey(date.getTime());
}

const toneStyles = {
  blue: { background: 'rgba(59,130,246,0.16)', color: '#93c5fd' },
  violet: { background: 'rgba(139,92,246,0.16)', color: '#c4b5fd' },
  green: { background: 'rgba(16,185,129,0.16)', color: '#6ee7b7' },
  red: { background: 'rgba(239,68,68,0.16)', color: '#fca5a5' },
  amber: { background: 'rgba(245,158,11,0.16)', color: '#fcd34d' },
  slate: { background: 'rgba(148,163,184,0.12)', color: '#cbd5e1' },
};

const heroStyle: CSSProperties = {
  padding: '22px',
  borderRadius: '24px',
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
  gap: '18px',
  alignItems: 'center',
  background:
    'linear-gradient(135deg, rgba(37,99,235,0.22), rgba(139,92,246,0.12)), rgba(17,24,39,0.78)',
};

const heroActionsStyle: CSSProperties = {
  display: 'flex',
  gap: '10px',
  flexWrap: 'wrap',
  justifyContent: 'flex-end',
};

const statsGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
  gap: '14px',
};

const mainGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
  gap: '18px',
};

const bottomGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
  gap: '18px',
};

const cardStyle: CSSProperties = {
  padding: '18px',
  borderRadius: '20px',
  display: 'grid',
  gap: '16px',
};

const statCardStyle: CSSProperties = {
  padding: '18px',
  borderRadius: '20px',
  display: 'grid',
  gap: '9px',
  minHeight: '154px',
};

const iconBoxStyle: CSSProperties = {
  width: '42px',
  height: '42px',
  borderRadius: '14px',
  display: 'grid',
  placeItems: 'center',
  fontSize: '20px',
};

const smallIconStyle: CSSProperties = {
  width: '42px',
  height: '42px',
  borderRadius: '14px',
  display: 'grid',
  placeItems: 'center',
  background: 'rgba(255,255,255,0.06)',
  border: '1px solid rgba(255,255,255,0.08)',
  flexShrink: 0,
};

const primaryButtonStyle: CSSProperties = {
  border: 'none',
  minHeight: '44px',
  borderRadius: '12px',
  background: 'linear-gradient(135deg, #2563eb, #7c3aed)',
  color: '#fff',
  fontWeight: 900,
  padding: '0 18px',
  cursor: 'pointer',
};

const secondaryButtonStyle: CSSProperties = {
  border: '1px solid rgba(255,255,255,0.12)',
  minHeight: '44px',
  borderRadius: '12px',
  background: 'rgba(255,255,255,0.06)',
  color: '#fff',
  fontWeight: 900,
  padding: '0 18px',
  cursor: 'pointer',
};

const ghostButtonStyle: CSSProperties = {
  border: '1px solid rgba(96,165,250,0.28)',
  minHeight: '38px',
  borderRadius: '10px',
  background: 'rgba(37,99,235,0.12)',
  color: '#93c5fd',
  fontWeight: 900,
  padding: '0 14px',
  cursor: 'pointer',
};

const insightStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '42px minmax(0, 1fr)',
  gap: '12px',
  alignItems: 'center',
  padding: '14px',
  borderRadius: '16px',
  background: 'rgba(255,255,255,0.04)',
  border: '1px solid rgba(255,255,255,0.06)',
};

const paymentRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr auto 46px',
  gap: '10px',
  alignItems: 'center',
  padding: '12px',
  borderRadius: '14px',
  background: 'rgba(255,255,255,0.04)',
  border: '1px solid rgba(255,255,255,0.06)',
  fontWeight: 800,
};

const quickActionStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '42px minmax(0, 1fr)',
  alignItems: 'center',
  gap: '12px',
  width: '100%',
  padding: '13px',
  borderRadius: '16px',
  border: '1px solid rgba(255,255,255,0.08)',
  background: 'rgba(255,255,255,0.04)',
  color: '#fff',
  cursor: 'pointer',
};

const barTrackStyle: CSSProperties = {
  height: '12px',
  borderRadius: '999px',
  background: 'rgba(255,255,255,0.06)',
  overflow: 'hidden',
};

const barFillStyle: CSSProperties = {
  height: '100%',
  borderRadius: '999px',
  background: 'linear-gradient(90deg, #2563eb, #8b5cf6)',
  transition: 'width 0.25s ease',
};

const thStyle: CSSProperties = {
  padding: '12px',
  fontWeight: 900,
  whiteSpace: 'nowrap',
};

const tdStyle: CSSProperties = {
  padding: '12px',
  color: '#e5e7eb',
  whiteSpace: 'nowrap',
};

const toastStyle: CSSProperties = {
  position: 'fixed',
  top: '24px',
  left: '50%',
  transform: 'translateX(-50%)',
  zIndex: 1000001,
  padding: '12px 18px',
  borderRadius: '14px',
  background: 'rgba(239,68,68,0.95)',
  color: '#fff',
  fontWeight: 900,
  boxShadow: '0 18px 40px rgba(0,0,0,0.35)',
  pointerEvents: 'none',
};

function CashierRevenueView({
  cashierName,
  summary,
  lastUpdated,
  loading,
  onNewSale,
  onInvoices,
  onCustomers,
  onExpenses,
  onStockCount,
}: {
  cashierName: string;

  summary: CashierDashboardSummary;

  lastUpdated: string;
  loading: boolean;

  onNewSale: () => void;
  onInvoices: () => void;
  onCustomers: () => void;
  onExpenses: () => void;
  onStockCount: () => void;
}) {
  const hasSalesNotes = [
    summary.sales.paid_sales_total,

    Math.max(
      0,
      summary.sales.cross_shift_cancelled_returns_total -
        summary.sales.cross_shift_cancelled_returns_debt_restored,
    ),

    summary.sales.cross_shift_cancelled_returns_debt_restored,

    summary.sales.cross_shift_cancelled_exchanges_cash_in_total,

    summary.sales.cross_shift_cancelled_exchanges_cash_out_total,

    summary.sales.cross_shift_cancelled_exchanges_debt_restored,

    summary.sales.outstanding_debt_total,
  ].some((amount) => roundFinancial(amount) > 0);

  return (
    <div
      className="cashier-dashboard"
      style={{
        display: 'grid',
        gap: '18px',
      }}
    >
      <section
        className="glass-card cashier-dashboard-hero"
        style={{
          padding: '22px',
          borderRadius: '22px',
          display: 'grid',
          gap: '18px',
          direction: 'rtl',
        }}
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
            <div
              style={{
                color: '#93c5fd',

                fontWeight: 900,

                marginBottom: '6px',
              }}
            >
              ملخص عمل الكاشير
            </div>

            <h2
              className="cashier-dashboard-name"
              style={{
                margin: 0,

                fontSize: '28px',
              }}
            >
              {cashierName}
            </h2>

            <div
              style={{
                display: 'flex',

                alignItems: 'center',

                gap: '8px',

                marginTop: '10px',

                flexWrap: 'wrap',
              }}
            >
              <span
                style={{
                  display: 'inline-flex',

                  alignItems: 'center',

                  gap: '7px',

                  padding: '7px 12px',

                  borderRadius: '999px',

                  background: summary.shift
                    ? 'rgba(34,197,94,0.10)'
                    : 'rgba(239,68,68,0.10)',

                  border: summary.shift
                    ? '1px solid rgba(34,197,94,0.28)'
                    : '1px solid rgba(239,68,68,0.28)',

                  color: summary.shift ? '#86efac' : '#fca5a5',

                  fontWeight: 900,

                  fontSize: '13px',
                }}
              >
                <span>{summary.shift ? '●' : '○'}</span>

                {summary.shift
                  ? `الشفت المفتوح #${summary.shift.id}`
                  : 'لا يوجد شفت مفتوح'}
              </span>

              {summary.shift && (
                <span
                  style={{
                    color: '#94a3b8',

                    fontWeight: 800,

                    fontSize: '13px',
                  }}
                >
                  بدأ الساعة {formatShiftTime(summary.shift.opened_at)}
                </span>
              )}
            </div>

            {summary.shift && summary.date && (
              <div
                style={{
                  marginTop: '8px',
                  color: '#94a3b8',
                  fontWeight: 800,
                  fontSize: '13px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span>
                  {
                    '\u062a\u0627\u0631\u064a\u062e \u0627\u0644\u0634\u0641\u062a:'
                  }
                </span>
                <span dir="ltr">
                  {summary.date.split('-').reverse().join('/')}
                </span>
              </div>
            )}

            <p
              style={{
                margin: '6px 0 0',

                color: '#64748b',

                fontWeight: 700,
              }}
            >
              {lastUpdated
                ? `آخر تحديث: ${lastUpdated}`
                : 'يتم تحميل البيانات...'}
            </p>
          </div>

          <div
            style={{
              display: 'flex',

              gap: '10px',

              flexWrap: 'wrap',

              alignItems: 'flex-end',
            }}
          >
            <button
              type="button"
              onClick={onNewSale}
              style={primaryButtonStyle}
            >
              فاتورة جديدة
            </button>
          </div>
        </div>

        <div
          className="cashier-net-sales"
          style={{
            padding: '22px',

            borderRadius: '22px',

            background:
              'linear-gradient(135deg, rgba(34,197,94,0.20), rgba(37,99,235,0.12))',

            border: '1px solid rgba(34,197,94,0.24)',

            display: 'grid',

            gap: '18px',
          }}
        >
          <div
            style={{
              textAlign: 'center',
            }}
          >
            <div
              style={{
                color: '#bbf7d0',

                fontWeight: 900,

                marginBottom: '8px',
              }}
            >
              صافي المبيعات
            </div>

            <strong
              className="cashier-net-sales-value"
              style={{
                display: 'block',

                fontSize: '42px',

                color: '#fff',
              }}
            >
              {money(summary.sales.net_sales)}
            </strong>
          </div>

          <div
            className="cashier-reconciliation-grid"
            style={{
              display: 'grid',

              gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',

              gap: '10px',
            }}
          >
            <ReconciliationCard
              title="قيمة الفواتير"
              value={money(summary.sales.invoice_sales)}
            />

            <ReconciliationCard
              title="تعديل قيمة المبيعات بالاستبدال"
              value={signedMoney(summary.sales.exchange_adjustment)}
            />

            <ReconciliationCard
              title="المرتجعات"
              value={money(-summary.sales.returns_total)}
            />

            <ReconciliationCard
              title="الناتج"
              value={money(summary.sales.net_sales)}
              strong
            />
          </div>

          <div
            style={{
              color: '#94a3b8',

              fontWeight: 800,

              textAlign: 'center',

              fontSize: '13px',
            }}
          >
            قيمة الفواتير
            {' + '}
            تعديل الاستبدالات
            {' - '}
            المرتجعات
            {' = '}
            صافي المبيعات
          </div>
        </div>
      </section>

      <section>
        <div className="cashier-stats-grid" style={statsGridStyle}>
          <CashierMiniCard
            title="رصيد بداية الشفت"
            value={
              summary.shift ? money(summary.shift.opening_counted_amount) : '—'
            }
            subtitle={
              summary.shift
                ? `شفت #${summary.shift.id} • ${
                    summary.shift.status === 'open' ? 'مفتوح حاليًا' : 'مغلق'
                  }`
                : 'لا يوجد شفت مفتوح'
            }
            tone="blue"
          />

          <CashierMiniCard
            title="فواتير البيع"
            value={String(summary.sales.invoices_count)}
            subtitle={
              summary.sales.cancelled_invoices_count > 0
                ? `ملغاة: ${summary.sales.cancelled_invoices_count}`
                : ''
            }
            tone="blue"
          />

          <CashierMiniCard
            title="إجمالي المبيعات"
            value={money(summary.sales.net_sales)}
            subtitle={
              hasSalesNotes ? (
                <div style={{ display: 'grid', gap: '8px' }}>
                  {summary.sales.paid_sales_total > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '7px',
                        color: '#94a3b8',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span style={{ color: '#86efac' }}>✓</span>

                      <span>
                        محصل من فواتير الشيفت:{' '}
                        {money(summary.sales.paid_sales_total)}
                      </span>
                    </div>
                  )}

                  {summary.sales.cross_shift_cancelled_returns_total >
                    summary.sales
                      .cross_shift_cancelled_returns_debt_restored && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '6px',
                        color: '#86efac',
                      }}
                    >
                      <span>↩ فلوس رجعت للحساب (إلغاء مرتجع)</span>

                      <strong style={{ color: '#86efac' }}>
                        {money(
                          Math.max(
                            0,
                            roundFinancial(
                              summary.sales
                                .cross_shift_cancelled_returns_total -
                                summary.sales
                                  .cross_shift_cancelled_returns_debt_restored,
                            ),
                          ),
                        )}
                      </strong>
                    </div>
                  )}

                  {summary.sales.cross_shift_cancelled_returns_debt_restored >
                    0 && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '6px',
                        color: '#fbbf24',
                      }}
                    >
                      <span>⚠ زيادة مديونية (إلغاء مرتجع)</span>

                      <strong style={{ color: '#fbbf24' }}>
                        {money(
                          summary.sales
                            .cross_shift_cancelled_returns_debt_restored,
                        )}
                      </strong>
                    </div>
                  )}

                  {summary.sales.cross_shift_cancelled_exchanges_cash_in_total >
                    0 && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '6px',
                        color: '#86efac',
                      }}
                    >
                      <span>↩ فلوس رجعت للحساب (إلغاء استبدال)</span>

                      <strong style={{ color: '#86efac' }}>
                        {money(
                          summary.sales
                            .cross_shift_cancelled_exchanges_cash_in_total,
                        )}
                      </strong>
                    </div>
                  )}

                  {summary.sales
                    .cross_shift_cancelled_exchanges_cash_out_total > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '6px',
                        color: '#fca5a5',
                      }}
                    >
                      <span>↪ رد للعميل بسبب إلغاء استبدال</span>

                      <strong style={{ color: '#fca5a5' }}>
                        {money(
                          summary.sales
                            .cross_shift_cancelled_exchanges_cash_out_total,
                        )}
                      </strong>
                    </div>
                  )}

                  {summary.sales.cross_shift_cancelled_exchanges_debt_restored >
                    0 && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '6px',
                        color: '#fbbf24',
                      }}
                    >
                      <span>⚠ زيادة مديونية (إلغاء استبدال)</span>

                      <strong style={{ color: '#fbbf24' }}>
                        {money(
                          summary.sales
                            .cross_shift_cancelled_exchanges_debt_restored,
                        )}
                      </strong>
                    </div>
                  )}

                  {summary.sales.outstanding_debt_total > 0 && (
                    <div style={{ color: '#fbbf24' }}>
                      ⚠ باقي على فواتير الشفت:{' '}
                      {money(summary.sales.outstanding_debt_total)}
                    </div>
                  )}
                </div>
              ) : null
            }
            tone="green"
          />

          <CashierMiniCard
            title="المرتجعات"
            value={money(summary.sales.returns_total)}
            subtitle={[
              summary.sales.returns_count > 0
                ? `${summary.sales.returns_count} عملية`
                : null,

              summary.sales.return_cash_refund > 0
                ? `رد نقدي: ${money(summary.sales.return_cash_refund)}`
                : null,

              summary.sales.return_debt_reduction > 0
                ? `خفض مديونية: ${money(summary.sales.return_debt_reduction)}`
                : null,

              summary.sales.cancelled_returns_count > 0
                ? `ملغاة: ${summary.sales.cancelled_returns_count}`
                : null,
            ]
              .filter(Boolean)
              .join(' • ')}
            tone="red"
          />

          <CashierMiniCard
            title="فرق الاستبدال النقدي"
            value={signedMoney(summary.sales.exchange_cash_difference)}
            subtitle={[
              summary.sales.exchanges_count > 0
                ? `${summary.sales.exchanges_count} عملية`
                : null,

              summary.sales.exchange_cash_collection > 0
                ? `تحصيل فرق: ${money(summary.sales.exchange_cash_collection)}`
                : null,

              summary.sales.exchange_cash_refund > 0
                ? `رد فرق: ${money(summary.sales.exchange_cash_refund)}`
                : null,

              summary.sales.exchange_debt_reduction > 0
                ? `خفض مديونية: ${money(summary.sales.exchange_debt_reduction)}`
                : null,

              summary.sales.exchange_adjustment !== 0
                ? `تعديل قيمة البيع: ${signedMoney(
                    summary.sales.exchange_adjustment,
                  )}`
                : null,

              summary.sales.cancelled_exchanges_count > 0
                ? `ملغاة: ${summary.sales.cancelled_exchanges_count}`
                : null,
            ]
              .filter(Boolean)
              .join(' • ')}
            tone="violet"
          />

          <CashierMiniCard
            title="الخصومات الفعلية"
            value={money(summary.discounts.total)}
            subtitle={[
              summary.discounts.product !== 0
                ? summary.discounts.product > 0
                  ? `منتجات: ${money(summary.discounts.product)}`
                  : `عكس خصم منتجات: ${money(Math.abs(summary.discounts.product))}`
                : null,

              summary.discounts.normal !== 0
                ? summary.discounts.normal > 0
                  ? `خصم عادي: ${money(summary.discounts.normal)}`
                  : `عكس خصم عادي: ${money(Math.abs(summary.discounts.normal))}`
                : null,

              summary.discounts.promotion !== 0
                ? summary.discounts.promotion > 0
                  ? `عروض: ${money(summary.discounts.promotion)}`
                  : `عكس خصم عروض: ${money(Math.abs(summary.discounts.promotion))}`
                : null,

              summary.discounts.loyalty !== 0
                ? summary.discounts.loyalty > 0
                  ? `نقاط: ${money(summary.discounts.loyalty)}`
                  : `عكس خصم نقاط: ${money(Math.abs(summary.discounts.loyalty))}`
                : null,

              summary.discounts.exchange !== 0
                ? summary.discounts.exchange > 0
                  ? `خصم استبدال: ${money(summary.discounts.exchange)}`
                  : `عكس خصم استبدال: ${money(Math.abs(summary.discounts.exchange))}`
                : null,
            ]
              .filter(Boolean)
              .join(' • ')}
            tone="amber"
          />

          <CashierMiniCard
            title="المصروفات المسجلة"
            value={money(summary.operations.expenses_total)}
            subtitle={[
              summary.operations.expenses_count > 0
                ? `${summary.operations.expenses_count} عملية`
                : null,

              summary.operations.cancelled_expenses_count > 0
                ? `ملغاة: ${summary.operations.cancelled_expenses_count}`
                : null,
            ]
              .filter(Boolean)
              .join(' • ')}
            tone="blue"
          />

          <CashierMiniCard
            title="دفعات العملاء"
            value={money(summary.operations.customer_payments_total)}
            subtitle={[
              summary.operations.customer_payments_count > 0
                ? `${summary.operations.customer_payments_count} دفعة`
                : null,

              summary.operations.cancelled_customer_payments_count > 0
                ? `ملغاة: ${
                    summary.operations.cancelled_customer_payments_count
                  }`
                : null,
            ]
              .filter(Boolean)
              .join(' • ')}
            tone="blue"
          />

          <CashierMiniCard
            title="جلسات الجرد"
            value={String(summary.operations.stock_count_sessions_count)}
            subtitle={
              summary.operations.stock_count_sessions_count > 0
                ? 'جلسات الجرد التي عملت عليها خلال الشفت'
                : ''
            }
            tone="blue"
          />
        </div>
      </section>

      <section className="glass-card" style={cardStyle}>
        <SectionHeader
          title="اختصارات الكاشير"
          subtitle="كل العمليات المتاحة لك من مكان واحد"
        />

        <div
          className="cashier-shortcuts-grid"
          style={{
            display: 'grid',

            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',

            gap: '10px',
          }}
        >
          <QuickAction
            icon="🧾"
            title="فاتورة جديدة"
            subtitle="إنشاء فاتورة بيع"
            onClick={onNewSale}
          />

          <QuickAction
            icon="📄"
            title="سجل الفواتير"
            subtitle="مرتجع أو استبدال أو إلغاء"
            onClick={onInvoices}
          />

          <QuickAction
            icon="👤"
            title="العملاء"
            subtitle="دفعة عميل وكشف الحساب"
            onClick={onCustomers}
          />

          <QuickAction
            icon="💳"
            title="المصروفات"
            subtitle="إضافة ومراجعة مصروفاتك"
            onClick={onExpenses}
          />

          <QuickAction
            icon="🧮"
            title="الجرد"
            subtitle="بدء أو استكمال جلسة جرد"
            onClick={onStockCount}
          />
        </div>
      </section>
    </div>
  );
}

function ReconciliationCard({
  title,
  value,
  strong,
}: {
  title: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div
      className="cashier-reconciliation-card"
      style={{
        padding: '14px',

        borderRadius: '14px',

        background: strong ? 'rgba(34,197,94,0.12)' : 'rgba(255,255,255,0.045)',

        border: strong
          ? '1px solid rgba(34,197,94,0.28)'
          : '1px solid rgba(255,255,255,0.07)',

        display: 'grid',

        gap: '6px',

        textAlign: 'center',
      }}
    >
      <span
        style={{
          color: '#94a3b8',

          fontWeight: 800,

          fontSize: '12px',
        }}
      >
        {title}
      </span>

      <strong
        style={{
          color: strong ? '#86efac' : '#f8fafc',

          fontSize: '18px',
        }}
      >
        {value}
      </strong>
    </div>
  );
}

function signedMoney(value: unknown) {
  const amount = roundFinancial(value);

  return `${amount > 0 ? '+' : ''}${amount} ج.م`;
}

function CashierMiniCard({
  title,
  value,
  subtitle,
  tone = 'blue',
}: {
  title: string;
  value: string;
  subtitle: ReactNode;
  tone?: 'green' | 'red' | 'violet' | 'amber' | 'blue';
}) {
  const tones = {
    green: {
      background: 'rgba(34,197,94,0.08)',
      border: 'rgba(34,197,94,0.25)',
      value: '#86efac',
    },

    red: {
      background: 'rgba(239,68,68,0.08)',
      border: 'rgba(239,68,68,0.25)',
      value: '#fca5a5',
    },

    violet: {
      background: 'rgba(139,92,246,0.09)',
      border: 'rgba(139,92,246,0.28)',
      value: '#c4b5fd',
    },

    amber: {
      background: 'rgba(245,158,11,0.08)',
      border: 'rgba(245,158,11,0.28)',
      value: '#fcd34d',
    },

    blue: {
      background: 'rgba(59,130,246,0.08)',
      border: 'rgba(59,130,246,0.25)',
      value: '#93c5fd',
    },
  };

  const selected = tones[tone];

  return (
    <div
      className="glass-card cashier-mini-card"
      data-tone={tone}
      style={{
        padding: '16px',

        borderRadius: '16px',

        display: 'grid',

        gap: '8px',

        textAlign: 'right',

        background: selected.background,

        border: `1px solid ${selected.border}`,
      }}
    >
      <div
        style={{
          color: '#94a3b8',
          fontWeight: 800,
        }}
      >
        {title}
      </div>

      <strong
        className="cashier-mini-value"
        style={{
          color: selected.value,

          fontSize: '22px',
        }}
      >
        {value}
      </strong>

      {Boolean(subtitle) && (
        <div
          className="cashier-mini-caption"
          style={{
            color: '#64748b',
            fontSize: '13px',
            fontWeight: 700,
            lineHeight: 1.6,
            overflowWrap: 'anywhere',
          }}
        >
          {subtitle}
        </div>
      )}
    </div>
  );
}
